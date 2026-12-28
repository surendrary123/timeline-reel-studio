import {
  AudioBufferSource,
  BufferTarget,
  canEncodeAudio,
  canEncodeVideo,
  CanvasSource,
  Mp4OutputFormat,
  Output,
  Quality,
  QUALITY_MEDIUM,
  WebMOutputFormat,
} from 'mediabunny';
import { ASPECT_RATIOS, MAP_STYLES } from '../config/styles';
import type {
  AudioTrackInfo,
  CompressionPreset,
  ExportFormat,
  ReelSettings,
  ResolutionTier,
  Trip,
} from '../types/timeline';
import { buildGeoJson, buildGpx, triggerBlobDownload } from '../utils/gisExport';
import { formatYearsLabel } from '../utils/geo';
import { buildTimelinePlan, getPrefetchCameras, renderReelFrame } from './reelRenderer';
import { LandmarkService } from './landmarkService';
import { PlaceNameService } from './placeNameService';
import { TileEngine } from './tileEngine';

export interface ExportProgressUpdate {
  phase: 'preparing' | 'rendering' | 'encoding' | 'done';
  progress: number; // 0..100
  detail: string;
}

export interface ExportResult {
  format: ExportFormat;
  actualExtension: string;
  engine: 'webcodecs-mediabunny' | 'mediarecorder-fallback' | 'gif-worker' | 'canvas-poster' | 'gis';
  fileName: string;
  fileSizeBytes: number;
  usedWebmFallback?: boolean;
}

export interface ExportJobParams {
  format: ExportFormat;
  trips: Trip[];
  settings: ReelSettings;
  tileEngine: TileEngine;
  landmarkService?: LandmarkService;
  placeNameService?: PlaceNameService;
  isDemo: boolean;
  audioTrack: AudioTrackInfo | null;
  signal: AbortSignal;
  onProgress: (update: ExportProgressUpdate) => void;
}

function sanitizeFileBase(raw: string): string {
  return raw
    .trim()
    .replace(/\.[a-z0-9]{2,7}$/i, '') // strip accidental extension typed by user
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 64);
}

function makeBaseFileName(settings: ReelSettings, isDemo: boolean): string {
  const custom = sanitizeFileBase(settings.exportFileName ?? '');
  if (custom) return custom;
  const ratioSlug = settings.aspectRatio.replace(':', 'x');
  const tag = isDemo ? 'demo' : 'timeline';
  const yearSlug = formatYearsLabel(settings.selectedYears, '-').replace(/,\s*/g, '-');
  return `timeline-reel-${tag}-${yearSlug}-${ratioSlug}`;
}

/** Trim/loop audio buffer to target duration and apply smooth 2s fade-out locally via Web Audio */
async function prepareAudioBufferWithFade(
  source: AudioBuffer,
  targetDurationSec: number
): Promise<AudioBuffer> {
  const sampleRate = source.sampleRate;
  const channels = Math.min(2, source.numberOfChannels);
  const totalSamples = Math.max(1, Math.floor(targetDurationSec * sampleRate));
  const ctx = new OfflineAudioContext(channels, totalSamples, sampleRate);

  const srcNode = ctx.createBufferSource();
  srcNode.buffer = source;
  srcNode.loop = source.duration < targetDurationSec;

  const gain = ctx.createGain();
  const fadeDur = Math.min(2.2, targetDurationSec * 0.25);
  const fadeStart = Math.max(0, targetDurationSec - fadeDur);

  gain.gain.setValueAtTime(0.85, 0);
  gain.gain.setValueAtTime(0.85, fadeStart);
  gain.gain.linearRampToValueAtTime(0.001, targetDurationSec);

  srcNode.connect(gain);
  gain.connect(ctx.destination);
  srcNode.start(0);

  return ctx.startRendering();
}

/**
 * Crisp, social-media-optimized VBR target bitrates (bits/sec).
 * Replaces mediabunny's huge unbounded QUALITY_HIGH (~45 Mbps -> 250 MB for 45s!)
 * with clean H.264/VP9 bitrates (~10–25 MB for 45s 1080p with razor-sharp clarity).
 */
export function computeTargetBitrateBps(
  resolution: ResolutionTier,
  fps: number,
  compression: CompressionPreset,
  format: 'mp4' | 'webm' = 'mp4'
): number {
  let base = 3_200_000; // 1080p @ 30fps balanced = 3.2 Mbps (~18 MB for 45s)
  if (resolution === '720p') {
    base = fps >= 60 ? 2_500_000 : 1_700_000;
  } else if (resolution === '1080p') {
    base = fps >= 120 ? 6_500_000 : fps >= 60 ? 4_600_000 : 3_200_000;
  } else {
    // 4K
    base = fps >= 60 ? 12_500_000 : 9_000_000;
  }

  const mult = compression === 'compact' ? 0.62 : compression === 'high' ? 1.55 : 1.0;
  // VP9 achieves equivalent visual clarity at ~25% lower bitrate than H.264
  const codecMult = format === 'webm' ? 0.75 : 1.0;
  return Math.round(base * mult * codecMult);
}

export function estimateVideoSizeMb(
  durationSec: number,
  resolution: ResolutionTier,
  fps: number,
  compression: CompressionPreset,
  format: 'mp4' | 'webm'
): number {
  const bps = computeTargetBitrateBps(resolution, fps, compression, format);
  // VBR on map graphics typically uses ~75–85% of target average bitrate
  return (bps * 0.82 * durationSec) / 8 / (1024 * 1024);
}

function ensureEven(n: number): number {
  return n % 2 === 0 ? n : n - 1;
}

/** Primary WebCodecs + mediabunny hardware-accelerated MP4/WebM export */
async function exportWithMediabunny(
  params: ExportJobParams,
  width: number,
  height: number,
  targetFormat: 'mp4' | 'webm'
): Promise<ExportResult | null> {
  if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') {
    return null;
  }

  const desiredCodec = targetFormat === 'mp4' ? 'avc' : 'vp9';
  let supported = await canEncodeVideo(desiredCodec, { width, height }).catch(() => false);
  if (!supported && targetFormat === 'mp4') {
    supported = await canEncodeVideo('avc', { width, height }).catch(() => false);
  }
  if (!supported) {
    return null;
  }

  const { trips, settings, tileEngine, landmarkService, placeNameService, isDemo, audioTrack, signal, onProgress } = params;
  const offscreen = document.createElement('canvas');
  offscreen.width = width;
  offscreen.height = height;
  // Do NOT set desynchronized: true — it triggers severe GPU->CPU readback stalls with WebCodecs on Windows!
  const ctx = offscreen.getContext('2d', { alpha: false });
  if (!ctx) return null;

  const plan = buildTimelinePlan(trips, width, height, settings);
  const style = MAP_STYLES[settings.mapStyle];

  onProgress({
    phase: 'preparing',
    progress: 6,
    detail: 'Caching map tiles, place names & landmark photos…',
  });
  await Promise.all([
    tileEngine.prefetchViewport(
      style,
      width,
      height,
      getPrefetchCameras(plan, width, height, settings),
      4200
    ),
    settings.showLandmarks && placeNameService
      ? placeNameService.prefetchTrips(trips, settings.homeMask, 24)
      : Promise.resolve(),
  ]);
  if (settings.showLandmarks && landmarkService) {
    await landmarkService.prefetchTrips(trips, settings.homeMask, 16, (t) =>
      placeNameService ? placeNameService.getDestinationName(t) : null
    );
  }
  if (signal.aborted) throw new DOMException('Export cancelled', 'AbortError');

  const target = new BufferTarget();
  const output = new Output({
    format:
      targetFormat === 'mp4'
        ? new Mp4OutputFormat({ fastStart: 'in-memory' })
        : new WebMOutputFormat(),
    target,
  });

  // Auto-select safe frame rate for hardware encoders (4K or non-120fps GPUs cap gracefully to 60fps)
  let fps: number = settings.fps;
  if (fps === 120 && settings.resolution === '4k') {
    fps = 60;
  }

  const targetBitrate = computeTargetBitrateBps(
    settings.resolution,
    fps,
    settings.compression,
    targetFormat
  );

  const videoSource = new CanvasSource(offscreen, {
    codec: desiredCodec,
    quality: new Quality({
      bitrate: targetBitrate,
      bitrateMode: 'variable',
    }),
    // Let browser pick the fastest working encoder (GPU or OpenH264) without stalling buggy drivers
    hardwareAcceleration: 'no-preference',
    keyFrameInterval: 4,
  });
  output.addVideoTrack(videoSource);

  let audioSource: AudioBufferSource | null = null;
  let preparedAudio: AudioBuffer | null = null;
  if (audioTrack) {
    const audioCodec = targetFormat === 'mp4' ? 'aac' : 'opus';
    const audioOk = await canEncodeAudio(audioCodec).catch(() => false);
    if (audioOk) {
      preparedAudio = await prepareAudioBufferWithFade(audioTrack.buffer, settings.durationSec);
      audioSource = new AudioBufferSource({
        codec: audioCodec,
        quality: QUALITY_MEDIUM,
      });
      output.addAudioTrack(audioSource);
    }
  }

  await output.start();

  const totalFrames = Math.max(30, Math.round(settings.durationSec * fps));
  const frameDuration = 1 / fps;

  // Unclamped micro-yield via MessageChannel (avoids setTimeout's 4ms browser floor!)
  const fastYield = () =>
    new Promise<void>((resolve) => {
      const ch = new MessageChannel();
      ch.port1.onmessage = () => resolve();
      ch.port2.postMessage(null);
    });

  const encodeStartMs = performance.now();
  let lastUiUpdateMs = encodeStartMs;

  try {
    for (let i = 0; i < totalFrames; i++) {
      if (signal.aborted) {
        await output.cancel().catch(() => undefined);
        throw new DOMException('Export cancelled', 'AbortError');
      }

      const tSec = i * frameDuration;
      const progress = totalFrames > 1 ? i / (totalFrames - 1) : 1;

      renderReelFrame({
        ctx,
        width,
        height,
        tileEngine,
        landmarkService,
        placeNameService,
        plan,
        settings,
        progress,
        elapsedSec: tSec,
        isDemo,
        isExport: true,
      });

      await videoSource.add(tSec, frameDuration);

      // Yield to UI every ~100ms + detect severe WebCodecs driver stalls (< 3 fps after 12 frames)
      const now = performance.now();
      if (i === 11) {
        const checkElapsed = (now - encodeStartMs) / 1000;
        const earlyFps = 12 / Math.max(0.05, checkElapsed);
        if (earlyFps < 3.0) {
          // Hardware encoder stalled on this device — fall back automatically to fast MediaRecorder!
          await output.cancel().catch(() => undefined);
          return null;
        }
      }

      if (now - lastUiUpdateMs >= 100 || i === totalFrames - 1) {
        lastUiUpdateMs = now;
        const doneFrames = i + 1;
        const elapsedSec = Math.max(0.05, (now - encodeStartMs) / 1000);
        const speedFps = doneFrames / elapsedSec;
        const remainingSec = Math.max(0, Math.round((totalFrames - doneFrames) / Math.max(0.5, speedFps)));
        const pct = 10 + Math.round((doneFrames / totalFrames) * 80);
        onProgress({
          phase: 'rendering',
          progress: pct,
          detail: `Encoding ${doneFrames}/${totalFrames} · ${speedFps.toFixed(speedFps < 10 ? 1 : 0)} fps · ~${remainingSec}s left`,
        });
        await fastYield();
      }
    }

    videoSource.close();

    if (audioSource && preparedAudio) {
      onProgress({
        phase: 'encoding',
        progress: 92,
        detail: 'Muxing local audio track with fade-out…',
      });
      await audioSource.add(preparedAudio);
      audioSource.close();
    }

    onProgress({
      phase: 'encoding',
      progress: 96,
      detail: `Finalizing ${targetFormat.toUpperCase()} container…`,
    });
    await output.finalize();

    const buffer = target.buffer;
    if (!buffer || buffer.byteLength === 0) {
      throw new Error('Output buffer was empty after encoding.');
    }

    const mime = targetFormat === 'mp4' ? 'video/mp4' : 'video/webm';
    const blob = new Blob([buffer], { type: mime });
    const fileName = `${makeBaseFileName(settings, isDemo)}.${targetFormat}`;
    triggerBlobDownload(blob, fileName);

    onProgress({ phase: 'done', progress: 100, detail: `Saved ${fileName}` });

    return {
      format: targetFormat,
      actualExtension: targetFormat,
      engine: 'webcodecs-mediabunny',
      fileName,
      fileSizeBytes: blob.size,
      usedWebmFallback: false,
    };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    await output.cancel().catch(() => undefined);
    // Allow seamless fallback to MediaRecorder
    return null;
  }
}

function pickMediaRecorderMime(preferMp4: boolean): { mime: string; ext: 'mp4' | 'webm' } {
  const candidates: Array<{ mime: string; ext: 'mp4' | 'webm' }> = preferMp4
    ? [
        { mime: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', ext: 'mp4' },
        { mime: 'video/mp4;codecs=avc1', ext: 'mp4' },
        { mime: 'video/mp4', ext: 'mp4' },
        { mime: 'video/webm;codecs=vp9', ext: 'webm' },
        { mime: 'video/webm;codecs=vp8', ext: 'webm' },
        { mime: 'video/webm', ext: 'webm' },
      ]
    : [
        { mime: 'video/webm;codecs=vp9', ext: 'webm' },
        { mime: 'video/webm;codecs=vp8', ext: 'webm' },
        { mime: 'video/webm', ext: 'webm' },
      ];

  for (const c of candidates) {
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(c.mime)) {
      return c;
    }
  }
  return { mime: 'video/webm', ext: 'webm' };
}

/** Fallback real-time canvas recording via MediaRecorder */
async function exportWithMediaRecorder(
  params: ExportJobParams,
  width: number,
  height: number,
  preferMp4: boolean
): Promise<ExportResult> {
  const { trips, settings, tileEngine, landmarkService, placeNameService, isDemo, signal, onProgress } = params;
  if (typeof MediaRecorder === 'undefined') {
    throw new Error('This browser supports neither WebCodecs nor MediaRecorder video export.');
  }

  const offscreen = document.createElement('canvas');
  offscreen.width = width;
  offscreen.height = height;
  const ctx = offscreen.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('Unable to initialize export canvas.');

  const plan = buildTimelinePlan(trips, width, height, settings);
  const style = MAP_STYLES[settings.mapStyle];

  onProgress({
    phase: 'preparing',
    progress: 6,
    detail: 'Caching map tiles before recording…',
  });
  await tileEngine.prefetchViewport(
    style,
    width,
    height,
    getPrefetchCameras(plan, width, height, settings),
    3500
  );
  if (signal.aborted) throw new DOMException('Export cancelled', 'AbortError');

  const chosen = pickMediaRecorderMime(preferMp4);
  const captureFps = Math.min(60, settings.fps); // MediaRecorder tops out cleanly at 60fps
  const stream = offscreen.captureStream(captureFps);
  const recorder = new MediaRecorder(stream, {
    mimeType: chosen.mime,
    videoBitsPerSecond: computeTargetBitrateBps(
      settings.resolution,
      captureFps,
      settings.compression,
      chosen.ext
    ),
  });

  const chunks: BlobPart[] = [];
  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) chunks.push(ev.data);
  };

  const stopped = new Promise<Blob>((resolve, reject) => {
    recorder.onstop = () => resolve(new Blob(chunks, { type: chosen.mime }));
    recorder.onerror = () => reject(new Error('MediaRecorder encountered an encoding error.'));
  });

  const durationMs = settings.durationSec * 1000;
  recorder.start(250);
  const startTime = performance.now();

  await new Promise<void>((resolve, reject) => {
    const tick = () => {
      if (signal.aborted) {
        recorder.stop();
        reject(new DOMException('Export cancelled', 'AbortError'));
        return;
      }
      const elapsed = performance.now() - startTime;
      const progress = Math.min(1, elapsed / durationMs);

      renderReelFrame({
        ctx,
        width,
        height,
        tileEngine,
        landmarkService,
        placeNameService,
        plan,
        settings,
        progress,
        elapsedSec: elapsed / 1000,
        isDemo,
        isExport: true,
      });

      onProgress({
        phase: 'rendering',
        progress: 10 + Math.round(progress * 85),
        detail: `Recording ${chosen.ext.toUpperCase()} fallback (${Math.round(progress * 100)}%)…`,
      });

      if (progress >= 1) {
        recorder.stop();
        resolve();
      } else {
        requestAnimationFrame(tick);
      }
    };
    requestAnimationFrame(tick);
  });

  const blob = await stopped;
  stream.getTracks().forEach((t) => t.stop());

  const fileName = `${makeBaseFileName(settings, isDemo)}.${chosen.ext}`;
  triggerBlobDownload(blob, fileName);

  onProgress({ phase: 'done', progress: 100, detail: `Saved ${fileName}` });

  return {
    format: params.format,
    actualExtension: chosen.ext,
    engine: 'mediarecorder-fallback',
    fileName,
    fileSizeBytes: blob.size,
    usedWebmFallback: preferMp4 && chosen.ext === 'webm',
  };
}

/** Fast looping Animated GIF export using gifenc inside a Web Worker */
async function exportAnimatedGif(params: ExportJobParams): Promise<ExportResult> {
  const { trips, settings, tileEngine, landmarkService, placeNameService, isDemo, signal, onProgress } = params;
  const baseDims = ASPECT_RATIOS[settings.aspectRatio].dimensionsByTier['1080p'];

  // Scale down cleanly to keep GIF file sizes snappy & shareable (~480–640px wide)
  const targetMaxEdge = settings.resolution === '720p' ? 480 : 640;
  const scale = Math.min(1, targetMaxEdge / Math.max(baseDims.width, baseDims.height));
  const width = Math.max(240, ensureEven(Math.round(baseDims.width * scale)));
  const height = Math.max(240, ensureEven(Math.round(baseDims.height * scale)));

  const offscreen = document.createElement('canvas');
  offscreen.width = width;
  offscreen.height = height;
  const ctx = offscreen.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Unable to initialize GIF canvas.');

  const plan = buildTimelinePlan(trips, width, height, settings);
  const style = MAP_STYLES[settings.mapStyle];

  onProgress({
    phase: 'preparing',
    progress: 8,
    detail: 'Caching map tiles & landmark photos for looping GIF…',
  });
  await Promise.all([
    tileEngine.prefetchViewport(
      style,
      width,
      height,
      getPrefetchCameras(plan, width, height, settings),
      3500
    ),
    settings.showLandmarks && landmarkService
      ? landmarkService.prefetchTrips(trips, settings.homeMask, 14)
      : Promise.resolve(),
  ]);
  if (signal.aborted) throw new DOMException('Export cancelled', 'AbortError');

  const worker = new Worker(new URL('../workers/gifEncoder.worker.ts', import.meta.url), {
    type: 'module',
  });

  const gifFps = 10;
  const gifDurationSec = Math.min(10, Math.max(5, settings.durationSec * 0.45));
  const totalFrames = Math.round(gifDurationSec * gifFps);
  const delayMs = Math.round(1000 / gifFps);

  try {
    const donePromise = new Promise<Uint8Array>((resolve, reject) => {
      worker.onmessage = (ev: MessageEvent<{ type: string; bytes?: Uint8Array; message?: string }>) => {
        if (ev.data.type === 'DONE' && ev.data.bytes) {
          resolve(ev.data.bytes);
        } else if (ev.data.type === 'ERROR') {
          reject(new Error(ev.data.message ?? 'GIF encoding error'));
        }
      };
      worker.onerror = () => reject(new Error('GIF encoder worker failed.'));
    });

    worker.postMessage({ type: 'INIT', width, height });

    for (let i = 0; i < totalFrames; i++) {
      if (signal.aborted) {
        throw new DOMException('Export cancelled', 'AbortError');
      }
      const progress = totalFrames > 1 ? i / (totalFrames - 1) : 1;
      renderReelFrame({
        ctx,
        width,
        height,
        tileEngine,
        landmarkService,
        placeNameService,
        plan,
        settings,
        progress,
        elapsedSec: i / gifFps,
        isDemo,
        isExport: true,
      });

      const imageData = ctx.getImageData(0, 0, width, height);
      worker.postMessage(
        { type: 'FRAME', rgba: imageData.data, delayMs },
        [imageData.data.buffer]
      );

      onProgress({
        phase: 'rendering',
        progress: 12 + Math.round((i / totalFrames) * 78),
        detail: `Quantizing GIF frame ${i + 1} / ${totalFrames} (${width}×${height})…`,
      });
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }

    onProgress({ phase: 'encoding', progress: 94, detail: 'Assembling GIF file…' });
    worker.postMessage({ type: 'FINISH' });
    const bytes = await donePromise;

    const blob = new Blob([bytes.buffer as ArrayBuffer], { type: 'image/gif' });
    const fileName = `${makeBaseFileName(settings, isDemo)}.gif`;
    triggerBlobDownload(blob, fileName);

    onProgress({ phase: 'done', progress: 100, detail: `Saved ${fileName}` });

    return {
      format: 'gif',
      actualExtension: 'gif',
      engine: 'gif-worker',
      fileName,
      fileSizeBytes: blob.size,
    };
  } finally {
    worker.terminate();
  }
}

/** High-resolution static travel summary poster (.png / .jpg) */
async function exportPoster(
  params: ExportJobParams,
  ext: 'png' | 'jpg'
): Promise<ExportResult> {
  const { trips, settings, tileEngine, placeNameService, isDemo, onProgress } = params;
  const dims = ASPECT_RATIOS[settings.aspectRatio].dimensionsByTier[settings.resolution];
  const width = ensureEven(dims.width);
  const height = ensureEven(dims.height);

  const offscreen = document.createElement('canvas');
  offscreen.width = width;
  offscreen.height = height;
  const ctx = offscreen.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('Unable to initialize poster canvas.');

  const plan = buildTimelinePlan(trips, width, height, settings);
  const style = MAP_STYLES[settings.mapStyle];

  onProgress({
    phase: 'preparing',
    progress: 35,
    detail: `Loading high-res map tiles (${width}×${height})…`,
  });
  await tileEngine.prefetchViewport(style, width, height, [plan.overviewCamera], 4500);

  onProgress({ phase: 'rendering', progress: 80, detail: `Rendering ${ext.toUpperCase()} poster…` });
  renderReelFrame({
    ctx,
    width,
    height,
    tileEngine,
    placeNameService,
    plan,
    settings,
    progress: 1,
    elapsedSec: 0,
    isDemo,
    isExport: true,
    isPoster: true,
  });

  const mime = ext === 'png' ? 'image/png' : 'image/jpeg';
  const blob = await new Promise<Blob>((resolve, reject) => {
    offscreen.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('Failed to encode poster image.'))),
      mime,
      0.92
    );
  });

  const fileName = `${makeBaseFileName(settings, isDemo)}-poster.${ext}`;
  triggerBlobDownload(blob, fileName);

  onProgress({ phase: 'done', progress: 100, detail: `Saved ${fileName}` });

  return {
    format: ext,
    actualExtension: ext,
    engine: 'canvas-poster',
    fileName,
    fileSizeBytes: blob.size,
  };
}

/** Main entry point for every export format */
export async function runExportJob(params: ExportJobParams): Promise<ExportResult> {
  const { format, trips, settings, isDemo, onProgress } = params;

  if (format === 'geojson') {
    const content = buildGeoJson(trips, settings.selectedYears[0] ?? new Date().getFullYear());
    const blob = new Blob([content], { type: 'application/geo+json' });
    const fileName = `${makeBaseFileName(settings, isDemo)}.geojson`;
    triggerBlobDownload(blob, fileName);
    onProgress({ phase: 'done', progress: 100, detail: `Saved ${fileName}` });
    return { format, actualExtension: 'geojson', engine: 'gis', fileName, fileSizeBytes: blob.size };
  }

  if (format === 'gpx') {
    const content = buildGpx(trips, settings.selectedYears[0] ?? new Date().getFullYear());
    const blob = new Blob([content], { type: 'application/gpx+xml' });
    const fileName = `${makeBaseFileName(settings, isDemo)}.gpx`;
    triggerBlobDownload(blob, fileName);
    onProgress({ phase: 'done', progress: 100, detail: `Saved ${fileName}` });
    return { format, actualExtension: 'gpx', engine: 'gis', fileName, fileSizeBytes: blob.size };
  }

  if (format === 'png' || format === 'jpg') {
    return exportPoster(params, format);
  }

  if (format === 'gif') {
    return exportAnimatedGif(params);
  }

  const dims = ASPECT_RATIOS[settings.aspectRatio].dimensionsByTier[settings.resolution];
  const width = ensureEven(dims.width);
  const height = ensureEven(dims.height);

  // Try hardware-accelerated WebCodecs + mediabunny first
  const mbResult = await exportWithMediabunny(params, width, height, format);
  if (mbResult) return mbResult;

  // Fallback gracefully to MediaRecorder
  return exportWithMediaRecorder(params, width, height, format === 'mp4');
}
