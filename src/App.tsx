import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ClipboardPaste,
  Crosshair,
  Database,
  Download,
  EyeOff,
  FileJson,
  Film,
  HelpCircle,
  Image as ImageIcon,
  ListChecks,
  Lock,
  Map as MapIcon,
  Music,
  Palette,
  Pause,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { ExportGuideModal, PrivacyModal } from './components/Modals';
import { PlaceSearchInput } from './components/PlaceSearchInput';
import {
  ASPECT_RATIOS,
  ASPECT_RATIO_LIST,
  getTripColor,
  MAP_STYLE_LIST,
  PALETTE_LIST,
  TRANSPORT_MODE_COLORS,
  TRANSPORT_MODE_LABELS,
} from './config/styles';
import { createSyntheticDemoData } from './data/demoRoute';
import { POPULAR_CITIES } from './data/popularCities';
import {
  estimateVideoSizeMb,
  runExportJob,
  type ExportProgressUpdate,
  type ExportResult,
} from './engine/exportEngine';
import {
  buildTimelinePlan,
  evaluateFrameState,
  renderReelFrame,
  screenPointToLatLng,
} from './engine/reelRenderer';
import { LandmarkService } from './engine/landmarkService';
import { PlaceNameService } from './engine/placeNameService';
import { RoutingService } from './engine/routingService';
import { TileEngine } from './engine/tileEngine';
import type {
  ActivityKind,
  AudioTrackInfo,
  CompressionPreset,
  ExportFormat,
  ParsedTimelineResult,
  ReelSettings,
  ResolutionTier,
  Trip,
  WorkerResponseMessage,
} from './types/timeline';
import { trackExportCompleted, trackTimelineLoaded } from './utils/analytics';
import { formatBytes, formatKm, formatMonthDay, formatYearsLabel } from './utils/geo';
import { applyHomeMask, detectMostVisitedCoord } from './utils/privacy';

type InspectorTab = 'data' | 'style' | 'privacy' | 'trips' | 'export';

const INITIAL_DEMO = createSyntheticDemoData(2026);

const DEFAULT_SETTINGS: ReelSettings = {
  selectedYears: [INITIAL_DEMO.stats.years[0]],
  customTitle: '',
  exportFileName: '',
  dateFrom: '',
  dateTo: '',
  minDistanceKm: 1,
  durationSec: 28,
  fps: 30,
  resolution: '1080p',
  compression: 'balanced',
  aspectRatio: '9:16',
  mapStyle: 'dark-matter',
  colorMode: 'per-trip',
  palette: 'neon',
  gradientStart: '#00f5d4',
  gradientEnd: '#ff4d9d',
  lineWidth: 1.1,
  zoomBoost: 1.4,
  showGlow: true,
  showLeadingMarker: true,
  showLabels: true,
  showLandmarks: true,
  showTimelineList: true,
  showSafeZoneGuide: false,
  showOutroCard: true,
  cameraMode: 'follow',
  homeMask: {
    enabled: false,
    radiusKm: 3,
    center: null,
    autoDetected: false,
  },
};

export function App() {
  const [timelineData, setTimelineData] = useState<ParsedTimelineResult>(INITIAL_DEMO);
  const [isDemo, setIsDemo] = useState(true);
  const [settings, setSettings] = useState<ReelSettings>(DEFAULT_SETTINGS);
  const [excludedTripIds, setExcludedTripIds] = useState<Set<string>>(() => new Set());
  const [tripLabelOverrides, setTripLabelOverrides] = useState<Record<string, string>>({});
  const [editingTripId, setEditingTripId] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<InspectorTab>('data');
  const [showPrivacyModal, setShowPrivacyModal] = useState(false);
  const [showGuideModal, setShowGuideModal] = useState(false);
  const [isPickingHome, setIsPickingHome] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);

  // Alternative import methods (Paste JSON / Manual Trip Builder with global village/town search)
  const [importMode, setImportMode] = useState<'none' | 'paste' | 'manual'>('none');
  const [pastedJson, setPastedJson] = useState('');
  const [manualFrom, setManualFrom] = useState<{ name: string; lat: number; lng: number }>({
    name: POPULAR_CITIES[0].name,
    lat: POPULAR_CITIES[0].lat,
    lng: POPULAR_CITIES[0].lng,
  });
  const [manualTo, setManualTo] = useState<{ name: string; lat: number; lng: number }>({
    name: POPULAR_CITIES[1].name,
    lat: POPULAR_CITIES[1].lat,
    lng: POPULAR_CITIES[1].lng,
  });
  const [manualDate, setManualDate] = useState('2026-05-15');
  const [manualMode, setManualMode] = useState<ActivityKind>('DRIVE');
  const [manualLabel, setManualLabel] = useState('');
  const [isAddingManual, setIsAddingManual] = useState(false);
  const [uploadSuccessBanner, setUploadSuccessBanner] = useState<string | null>(null);
  const stageRef = useRef<HTMLElement | null>(null);

  // Worker parsing state
  const [isParsing, setIsParsing] = useState(false);
  const [parseProgress, setParseProgress] = useState(0);
  const [parseDetail, setParseDetail] = useState('');
  const [parseError, setParseError] = useState<string | null>(null);
  const workerRef = useRef<Worker | null>(null);

  // Playback state
  const [isPlaying, setIsPlaying] = useState(true);
  const [progress, setProgress] = useState(0);
  const progressRef = useRef(0);
  const isPlayingRef = useRef(true);
  const elapsedRef = useRef(0);

  // Export state
  const [selectedFormat, setSelectedFormat] = useState<ExportFormat>('mp4');
  const [isExporting, setIsExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState<ExportProgressUpdate | null>(null);
  const [exportResult, setExportResult] = useState<ExportResult | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const exportAbortRef = useRef<AbortController | null>(null);

  // Local optional audio track (never uploaded)
  const [audioTrack, setAudioTrack] = useState<AudioTrackInfo | null>(null);
  const [audioError, setAudioError] = useState<string | null>(null);

  // Canvas & tile engine refs
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const audioInputRef = useRef<HTMLInputElement | null>(null);
  const tripPhotoInputRef = useRef<HTMLInputElement | null>(null);
  const pendingPhotoTripRef = useRef<typeof activeTrips[number] | null>(null);
  const tileRedrawFlagRef = useRef(false);
  const [landmarksLoadedCount, setLandmarksLoadedCount] = useState(0);
  const [placesLoadedCount, setPlacesLoadedCount] = useState(0);
  const [toast, setToast] = useState<{ kind: 'success' | 'info' | 'error'; text: string } | null>(
    null
  );
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((text: string, kind: 'success' | 'info' | 'error' = 'success') => {
    setToast({ kind, text });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 6500);
  }, []);

  const tileEngine = useMemo(
    () =>
      new TileEngine(() => {
        tileRedrawFlagRef.current = true;
      }),
    []
  );

  const placeNameService = useMemo(
    () =>
      new PlaceNameService(() => {
        setPlacesLoadedCount((prev) => prev + 1);
      }),
    []
  );

  const landmarkService = useMemo(
    () =>
      new LandmarkService(() => {
        setLandmarksLoadedCount((prev) => prev + 1);
      }),
    []
  );

  const routingService = useMemo(() => new RoutingService(), []);
  const enrichedIdsRef = useRef<Set<string>>(new Set());

  // Fire anonymous demo event once on mount if analytics configured
  useEffect(() => {
    trackTimelineLoaded('demo');
  }, []);

  // Zero-data-retention cleanup on page unload / close
  useEffect(() => {
    const clearMemoryOnUnload = () => {
      workerRef.current?.terminate();
      workerRef.current = null;
      exportAbortRef.current?.abort();
      tileEngine.clear();
      landmarkService.clear();
      placeNameService.clear();
      routingService.clear();
      enrichedIdsRef.current.clear();
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    };
    window.addEventListener('beforeunload', clearMemoryOnUnload);
    window.addEventListener('pagehide', clearMemoryOnUnload);
    return () => {
      window.removeEventListener('beforeunload', clearMemoryOnUnload);
      window.removeEventListener('pagehide', clearMemoryOnUnload);
      clearMemoryOnUnload();
    };
  }, [landmarkService, placeNameService, routingService, tileEngine]);

  // Filter trips by selected year(s), date range, and min distance
  const yearFilteredTrips = useMemo(() => {
    const fromMs = settings.dateFrom ? Date.parse(`${settings.dateFrom}T00:00:00Z`) : -Infinity;
    const toMs = settings.dateTo ? Date.parse(`${settings.dateTo}T23:59:59Z`) : Infinity;
    const selectedSet = new Set(settings.selectedYears);
    return timelineData.trips.filter(
      (t) =>
        selectedSet.has(t.year) &&
        t.distanceKm >= settings.minDistanceKm &&
        t.endTime >= fromMs &&
        t.startTime <= toMs
    );
  }, [timelineData.trips, settings.selectedYears, settings.minDistanceKm, settings.dateFrom, settings.dateTo]);

  // Apply Home Privacy Mask BEFORE previewing or exporting
  const maskedOutput = useMemo(
    () => applyHomeMask(yearFilteredTrips, settings.homeMask),
    [yearFilteredTrips, settings.homeMask]
  );

  // Active trips after user's Trip Manager checkboxes + custom inline names
  const activeTrips = useMemo(
    () =>
      maskedOutput.trips
        .filter((t) => !excludedTripIds.has(t.id))
        .map((t) => {
          const override = tripLabelOverrides[t.id]?.trim();
          return override ? { ...t, label: override } : t;
        }),
    [maskedOutput.trips, excludedTripIds, tripLabelOverrides]
  );

  const previewDims = useMemo(() => {
    const preset = ASPECT_RATIOS[settings.aspectRatio];
    // Cap preview backing buffer cleanly at ~1080p for silky 60fps preview regardless of 4K export setting
    const base = preset.dimensionsByTier['1080p'];
    return { width: base.width, height: base.height };
  }, [settings.aspectRatio]);

  const exportDims = useMemo(
    () => ASPECT_RATIOS[settings.aspectRatio].dimensionsByTier[settings.resolution],
    [settings.aspectRatio, settings.resolution]
  );

  const plan = useMemo(
    () => buildTimelinePlan(activeTrips, previewDims.width, previewDims.height, settings),
    [activeTrips, previewDims.width, previewDims.height, settings]
  );

  const [isUpdatingPreview, setIsUpdatingPreview] = useState(false);
  const updatingTimerRef = useRef<number | null>(null);
  const isFirstRenderRef = useRef(true);

  // Refs keep the preview animation loop running smoothly without restarting on every slider drag!
  const planRef = useRef(plan);
  const settingsRef = useRef(settings);
  const previewDimsRef = useRef(previewDims);
  const isDemoRef = useRef(isDemo);
  const activeCountRef = useRef(activeTrips.length);

  // Keep refs synced for animation loop
  useEffect(() => {
    isPlayingRef.current = isPlaying;
  }, [isPlaying]);

  useEffect(() => {
    progressRef.current = progress;
  }, [progress]);

  useEffect(() => {
    planRef.current = plan;
    settingsRef.current = settings;
    previewDimsRef.current = previewDims;
    isDemoRef.current = isDemo;
    activeCountRef.current = activeTrips.length;
  }, [plan, settings, previewDims, isDemo, activeTrips.length]);

  // Show a crisp "Updating preview…" spinner briefly whenever major settings change
  useEffect(() => {
    if (isFirstRenderRef.current) {
      isFirstRenderRef.current = false;
      return;
    }
    setIsUpdatingPreview(true);
    if (updatingTimerRef.current) window.clearTimeout(updatingTimerRef.current);
    updatingTimerRef.current = window.setTimeout(() => {
      setIsUpdatingPreview(false);
    }, 420);
    return () => {
      if (updatingTimerRef.current) window.clearTimeout(updatingTimerRef.current);
    };
  }, [
    settings.aspectRatio,
    settings.mapStyle,
    settings.durationSec,
    settings.zoomBoost,
    settings.minDistanceKm,
    settings.selectedYears,
    settings.cameraMode,
    settings.colorMode,
    settings.homeMask,
    settings.showLandmarks,
  ]);

  // Politely enrich sparse 2-point Google Timeline land segments onto real OSRM road paths
  useEffect(() => {
    if (!settings.showLandmarks || isDemo || activeTrips.length === 0) return;
    const candidates = activeTrips
      .filter((t) => !enrichedIdsRef.current.has(t.id) && routingService.needsRoadEnrichment(t))
      .slice(0, 8);
    if (candidates.length === 0) return;

    let cancelled = false;
    void (async () => {
      const updates = new Map<string, { points: Trip['points']; cumDistKm: number[]; distanceKm: number }>();
      for (const trip of candidates) {
        if (cancelled) return;
        enrichedIdsRef.current.add(trip.id);
        const start = trip.points[0];
        const end = trip.points[trip.points.length - 1];
        const routed = await routingService.buildRoutePoints(
          { lat: start.lat, lng: start.lng },
          { lat: end.lat, lng: end.lng },
          trip.startTime,
          trip.endTime,
          trip.activity
        );
        if (routed.usedRealRoad && routed.points.length > trip.points.length) {
          updates.set(trip.id, {
            points: routed.points,
            cumDistKm: routed.cumDistKm,
            distanceKm: routed.distanceKm,
          });
        }
      }
      if (!cancelled && updates.size > 0) {
        setTimelineData((prev) => ({
          ...prev,
          trips: prev.trips.map((t) => {
            const u = updates.get(t.id);
            return u ? { ...t, ...u } : t;
          }),
        }));
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activeTrips, isDemo, routingService, settings.showLandmarks]);

  // Politely prefetch town/village/local area names + copyright-cleared Wikimedia landmark photos when enabled
  useEffect(() => {
    if (!settings.showLandmarks || activeTrips.length === 0) return;
    let cancelled = false;
    void (async () => {
      await placeNameService.prefetchTrips(activeTrips, settings.homeMask, 24);
      if (cancelled) return;
      setPlacesLoadedCount(placeNameService.getLoadedCount());
      await landmarkService.prefetchTrips(activeTrips, settings.homeMask, 16, (t) =>
        placeNameService.getDestinationName(t)
      );
      if (cancelled) return;
      setLandmarksLoadedCount(landmarkService.getLoadedCount());
    })();
    return () => {
      cancelled = true;
    };
  }, [activeTrips, landmarkService, placeNameService, settings.homeMask, settings.showLandmarks]);

  // Latest frame state ref for click-to-pick Home Mask coordinate
  const lastCamRef = useRef(plan.overviewCamera);

  // Main preview animation loop (reads from refs so dragging sliders NEVER freezes or restarts playback!)
  useEffect(() => {
    if (isExporting) return;
    let rafId = 0;
    let lastTs = performance.now();
    let lastUiSync = 0;

    const frame = (ts: number) => {
      const dt = Math.min(0.05, (ts - lastTs) / 1000);
      lastTs = ts;
      elapsedRef.current += dt;

      const curSettings = settingsRef.current;
      const curDims = previewDimsRef.current;

      if (isPlayingRef.current && activeCountRef.current > 0) {
        const next = progressRef.current + dt / Math.max(5, curSettings.durationSec);
        progressRef.current = next >= 1 ? 0 : next;
        if (ts - lastUiSync > 90) {
          lastUiSync = ts;
          setProgress(progressRef.current);
        }
      }

      const canvas = canvasRef.current;
      if (canvas) {
        if (canvas.width !== curDims.width || canvas.height !== curDims.height) {
          canvas.width = curDims.width;
          canvas.height = curDims.height;
        }
        const ctx = canvas.getContext('2d', { alpha: false });
        if (ctx) {
          const state = renderReelFrame({
            ctx,
            width: curDims.width,
            height: curDims.height,
            tileEngine,
            landmarkService,
            placeNameService,
            plan: planRef.current,
            settings: curSettings,
            progress: progressRef.current,
            elapsedSec: elapsedRef.current,
            isDemo: isDemoRef.current,
            isExport: false,
          });
          lastCamRef.current = state.camera;
          tileRedrawFlagRef.current = false;
        }
      }

      rafId = requestAnimationFrame(frame);
    };

    rafId = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(rafId);
  }, [isExporting, landmarkService, placeNameService, tileEngine]);

  const handleResetAll = useCallback(() => {
    workerRef.current?.terminate();
    workerRef.current = null;
    exportAbortRef.current?.abort();
    tileEngine.clear();
    landmarkService.clear();
    placeNameService.clear();
    routingService.clear();
    enrichedIdsRef.current.clear();
    setLandmarksLoadedCount(0);
    setPlacesLoadedCount(0);
    showToast('Cleared all timeline data from browser RAM.', 'info');

    const freshDemo = createSyntheticDemoData(2026);
    setTimelineData(freshDemo);
    setIsDemo(true);
    setExcludedTripIds(new Set());
    setTripLabelOverrides({});
    setEditingTripId(null);
    setAudioTrack(null);
    setParseError(null);
    setExportResult(null);
    setExportError(null);
    setExportProgress(null);
    setIsPickingHome(false);
    setUploadSuccessBanner(null);
    setSettings({
      ...DEFAULT_SETTINGS,
      selectedYears: [freshDemo.stats.years[0]],
    });
    progressRef.current = 0;
    setProgress(0);
    setIsPlaying(true);
    if (fileInputRef.current) fileInputRef.current.value = '';
  }, [landmarkService, placeNameService, routingService, showToast, tileEngine]);

  const parseSingleFileAsync = useCallback((file: File, labelPrefix?: string): Promise<ParsedTimelineResult> => {
    return new Promise((resolve, reject) => {
      const worker = new Worker(new URL('./workers/timelineParser.worker.ts', import.meta.url), {
        type: 'module',
      });
      workerRef.current = worker;

      worker.onmessage = (ev: MessageEvent<WorkerResponseMessage>) => {
        const msg = ev.data;
        if (msg.type === 'PROGRESS') {
          setParseProgress(msg.progress);
          setParseDetail(labelPrefix ? `${labelPrefix}: ${msg.detail}` : msg.detail);
        } else if (msg.type === 'RESULT') {
          worker.terminate();
          if (workerRef.current === worker) workerRef.current = null;
          resolve(msg.payload);
        } else if (msg.type === 'ERROR') {
          worker.terminate();
          if (workerRef.current === worker) workerRef.current = null;
          reject(new Error(msg.message));
        }
      };

      worker.onerror = () => {
        worker.terminate();
        if (workerRef.current === worker) workerRef.current = null;
        reject(new Error('Web Worker failed to initialize. Please try a different browser or file.'));
      };

      worker.postMessage({ type: 'PARSE_FILE', file });
    });
  }, []);

  const applyParsedTimeline = useCallback(
    (payload: ParsedTimelineResult) => {
      setTimelineData(payload);
      setIsDemo(false);
      setExcludedTripIds(new Set());
      setTripLabelOverrides({});
      setEditingTripId(null);

      const bestYear = payload.stats.years[0] ?? new Date().getFullYear();
      const yearTrips = payload.trips.filter((t) => t.year === bestYear);
      const autoHome = detectMostVisitedCoord(yearTrips);

      // Smart pacing: if a personal year has dozens of trips, auto-raise minDistanceKm
      // so the reel highlights meaningful journeys at a calm, readable pace instead of flickering!
      let smartMinKm = 1;
      if (yearTrips.length > 28) {
        const sortedDists = yearTrips.map((t) => t.distanceKm).sort((a, b) => b - a);
        const targetIdx = Math.min(sortedDists.length - 1, 20);
        smartMinKm = Math.max(2, Math.min(100, Math.round(sortedDists[targetIdx])));
      }
      const shownCount = yearTrips.filter((t) => t.distanceKm >= smartMinKm).length;
      const smartDuration = Math.min(60, Math.max(28, Math.round(shownCount * 2.2)));

      setSettings((prev) => ({
        ...prev,
        selectedYears: [bestYear],
        minDistanceKm: smartMinKm,
        durationSec: smartDuration,
        dateFrom: '',
        dateTo: '',
        // Privacy-first default: keep external lookups OFF for personal files until user clicks Enable
        showLandmarks: false,
        homeMask: {
          ...prev.homeMask,
          center: prev.homeMask.center ?? autoHome,
          autoDetected: Boolean(autoHome && !prev.homeMask.center),
        },
      }));
      progressRef.current = 0;
      setProgress(0);
      setIsPlaying(true);
      trackTimelineLoaded('user_file');
      const bannerMsg = `Timeline loaded! (${yearTrips.length} trips for ${bestYear}, showing ${shownCount} ≥ ${smartMinKm} km at ${smartDuration}s). Check the video player — tap "Enable Village, Town & City Names" above the map for real place names & photos!`;
      setUploadSuccessBanner(bannerMsg);
      showToast(bannerMsg);
    },
    [showToast]
  );

  const handleParseFiles = useCallback(
    async (files: FileList | File[]) => {
      const list = Array.from(files);
      if (list.length === 0) return;

      setParseError(null);
      setExportResult(null);
      setExportError(null);
      setIsParsing(true);
      setParseProgress(2);
      setParseDetail(
        list.length === 1
          ? `Starting local worker for ${list[0].name}…`
          : `Merging ${list.length} timeline files locally…`
      );

      workerRef.current?.terminate();
      workerRef.current = null;

      try {
        if (list.length === 1) {
          const result = await parseSingleFileAsync(list[0]);
          applyParsedTimeline(result);
        } else {
          const allTrips: Trip[] = [];
          let totalBytes = 0;
          let totalPoints = 0;
          let totalDurationMs = 0;

          for (let i = 0; i < list.length; i++) {
            const f = list[i];
            const res = await parseSingleFileAsync(f, `File ${i + 1}/${list.length}`);
            allTrips.push(...res.trips.map((t, idx) => ({ ...t, id: `m${i}-${idx}-${t.id}` })));
            totalBytes += res.stats.fileSizeBytes;
            totalPoints += res.stats.totalPointsRead;
            totalDurationMs += res.stats.parseDurationMs;
          }

          allTrips.sort((a, b) => a.startTime - b.startTime);
          const yearCounter = new Map<number, number>();
          const recolored = allTrips.map((t) => {
            const c = yearCounter.get(t.year) ?? 0;
            yearCounter.set(t.year, c + 1);
            return { ...t, colorIndex: c };
          });
          const years = Array.from(new Set(recolored.map((t) => t.year))).sort((a, b) => b - a);

          applyParsedTimeline({
            trips: recolored,
            stats: {
              fileName: `${list.length} merged JSON files`,
              fileSizeBytes: totalBytes,
              schema: 'mixed',
              totalPointsRead: totalPoints,
              totalTripsExtracted: recolored.length,
              years,
              parseDurationMs: totalDurationMs,
            },
          });
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Could not parse file(s).';
        setParseError(msg);
        showToast(msg, 'error');
      } finally {
        setIsParsing(false);
      }
    },
    [applyParsedTimeline, parseSingleFileAsync]
  );

  const handleLoadPastedJson = useCallback(() => {
    const trimmed = pastedJson.trim();
    if (!trimmed) {
      setParseError('Paste valid Timeline JSON text first.');
      return;
    }
    const blob = new Blob([trimmed], { type: 'application/json' });
    const file = new File([blob], 'pasted-timeline.json', { type: 'application/json' });
    void handleParseFiles([file]);
    setPastedJson('');
    setImportMode('none');
  }, [handleParseFiles, pastedJson]);

  const handleAddManualTrip = useCallback(async () => {
    const fromCity = manualFrom;
    const toCity = manualTo;
    if (
      !fromCity ||
      !toCity ||
      (Math.abs(fromCity.lat - toCity.lat) < 0.001 && Math.abs(fromCity.lng - toCity.lng) < 0.001)
    ) {
      const msg = 'Choose two different villages, towns, or cities for your manual trip.';
      setParseError(msg);
      showToast(msg, 'error');
      return;
    }
    setParseError(null);
    setIsAddingManual(true);
    const startMs = Date.parse(`${manualDate}T09:00:00`) || Date.now();
    const endMs = startMs + 4 * 3600 * 1000;
    const year = new Date(startMs).getFullYear();
    const tripTitle =
      manualLabel.trim() || `${fromCity.name.split(',')[0]} → ${toCity.name.split(',')[0]}`;

    if (!routingService.isWaterAllowed(manualMode)) {
      showToast(`Calculating exact road route for ${tripTitle}…`, 'info');
    }

    try {
      const routed = await routingService.buildRoutePoints(
        { lat: fromCity.lat, lng: fromCity.lng },
        { lat: toCity.lat, lng: toCity.lng },
        startMs,
        endMs,
        manualMode
      );

      const baseTrips = isDemo ? [] : timelineData.trips;
      const newTrip: Trip = {
        id: `manual-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        year,
        startTime: startMs,
        endTime: endMs,
        distanceKm: routed.distanceKm,
        points: routed.points,
        cumDistKm: routed.cumDistKm,
        activity: manualMode,
        hasExplicitMode: true,
        label: tripTitle,
        colorIndex: baseTrips.length,
        isDemo: false,
      };
      const merged = [...baseTrips, newTrip].sort((a, b) => a.startTime - b.startTime);
      const yearTrips = merged.filter((t) => t.year === year);
      const insertedIdx = yearTrips.findIndex((t) => t.id === newTrip.id);
      const totalCount = yearTrips.length;
      const newTripPositionRatio =
        yearTrips.length > 1 ? Math.max(0, (insertedIdx / yearTrips.length) * 0.82) : 0;
      const years = Array.from(new Set(merged.map((t) => t.year))).sort((a, b) => b - a);

      setTimelineData({
        trips: merged,
        stats: {
          fileName: 'Manual Route Builder',
          fileSizeBytes: 0,
          schema: 'mixed',
          totalPointsRead: merged.reduce((s, t) => s + t.points.length, 0),
          totalTripsExtracted: merged.length,
          years,
          parseDurationMs: 0,
        },
      });

      setIsDemo(false);
      setManualLabel('');
      // Auto-chain next leg: From = exact previous To village/town/city!
      setManualFrom(toCity);

      // Advance date slightly so multiple manual trips stay chronologically ordered
      const nextDateObj = new Date(startMs + 7 * 24 * 3600 * 1000);
      setManualDate(nextDateObj.toISOString().slice(0, 10));

      setSettings((prev) => ({
        ...prev,
        selectedYears: prev.selectedYears.includes(year) ? prev.selectedYears : [...prev.selectedYears, year],
        minDistanceKm: 0,
        dateFrom: '',
        dateTo: '',
        showLandmarks: true,
      }));

      progressRef.current = newTripPositionRatio;
      setProgress(newTripPositionRatio);
      setIsPlaying(true);

      const routeTag = routingService.isWaterAllowed(manualMode)
        ? 'arc'
        : routed.usedRealRoad
          ? 'road route'
          : 'direct fallback';
      showToast(
        `Added Trip #${totalCount}: ${tripTitle} (${formatKm(routed.distanceKm)} km · ${routeTag})`
      );
    } finally {
      setIsAddingManual(false);
    }
  }, [
    isDemo,
    manualDate,
    manualFrom,
    manualLabel,
    manualMode,
    manualTo,
    routingService,
    showToast,
    timelineData.trips,
  ]);

  const handleRemoveTrip = useCallback(
    (tripId: string) => {
      setTimelineData((prev) => {
        const next = prev.trips.filter((t) => t.id !== tripId);
        if (next.length === 0) {
          return createSyntheticDemoData(2026);
        }
        const years = Array.from(new Set(next.map((t) => t.year))).sort((a, b) => b - a);
        return {
          trips: next,
          stats: {
            ...prev.stats,
            totalTripsExtracted: next.length,
            years,
          },
        };
      });
      landmarkService.removeUserPhoto(tripId);
      showToast('Removed trip from timeline.', 'info');
    },
    [landmarkService, showToast]
  );

  const handleAudioFile = useCallback(async (file: File) => {
    setAudioError(null);
    try {
      const arrayBuf = await file.arrayBuffer();
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioCtx();
      const buffer = await ctx.decodeAudioData(arrayBuf.slice(0));
      await ctx.close();
      setAudioTrack({
        name: file.name,
        durationSec: buffer.duration,
        buffer,
      });
    } catch {
      setAudioError('Could not decode audio file. Please pick a standard .mp3, .wav, or .m4a file.');
    }
  }, []);

  const handleCanvasClick = useCallback(
    (e: React.MouseEvent<HTMLCanvasElement>) => {
      if (!isPickingHome || !canvasRef.current) return;
      const picked = screenPointToLatLng(e.clientX, e.clientY, canvasRef.current, lastCamRef.current);
      setSettings((prev) => ({
        ...prev,
        homeMask: {
          ...prev.homeMask,
          enabled: true,
          radiusKm: prev.homeMask.radiusKm === 0 ? 3 : prev.homeMask.radiusKm,
          center: picked,
          autoDetected: false,
        },
      }));
      setIsPickingHome(false);
    },
    [isPickingHome]
  );

  const handleAutoDetectHome = useCallback(() => {
    const detected = detectMostVisitedCoord(yearFilteredTrips);
    if (!detected) return;
    setSettings((prev) => ({
      ...prev,
      homeMask: {
        ...prev.homeMask,
        enabled: true,
        radiusKm: prev.homeMask.radiusKm === 0 ? 3 : prev.homeMask.radiusKm,
        center: detected,
        autoDetected: true,
      },
    }));
  }, [yearFilteredTrips]);

  const handleStartExport = useCallback(async () => {
    if (activeTrips.length === 0) {
      setExportError('No trips match the current filters. Adjust year, distance, or trip checkboxes.');
      return;
    }

    const controller = new AbortController();
    exportAbortRef.current = controller;
    setIsExporting(true);
    setExportError(null);
    setExportResult(null);
    setExportProgress({ phase: 'preparing', progress: 2, detail: 'Initializing local encoder…' });

    try {
      const result = await runExportJob({
        format: selectedFormat,
        trips: activeTrips,
        settings,
        tileEngine,
        landmarkService,
        placeNameService,
        isDemo,
        audioTrack,
        signal: controller.signal,
        onProgress: (upd) => setExportProgress(upd),
      });
      setExportResult(result);
      showToast(`Downloaded ${result.fileName} (${formatBytes(result.fileSizeBytes)})`);
      if (
        result.format === 'mp4' ||
        result.format === 'webm' ||
        result.format === 'gif' ||
        result.format === 'png' ||
        result.format === 'jpg'
      ) {
        trackExportCompleted(result.format, settings.aspectRatio);
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setExportError('Export cancelled.');
      } else {
        setExportError(err instanceof Error ? err.message : 'Export failed unexpectedly.');
      }
      setExportProgress(null);
    } finally {
      setIsExporting(false);
      exportAbortRef.current = null;
    }
  }, [activeTrips, audioTrack, isDemo, landmarkService, placeNameService, selectedFormat, settings, showToast, tileEngine]);

  const handleCancelExport = useCallback(() => {
    exportAbortRef.current?.abort();
  }, []);

  const toggleTrip = useCallback((id: string) => {
    setExcludedTripIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const currentSec = progress * settings.durationSec;
  const formatTime = (s: number) => {
    const clamped = Math.max(0, Math.floor(s));
    const m = Math.floor(clamped / 60);
    const rem = clamped % 60;
    return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  };

  // Compute CSS aspect ratio & max dimensions for crisp framing
  const aspectCss =
    settings.aspectRatio === '9:16'
      ? '9 / 16'
      : settings.aspectRatio === '16:9'
        ? '16 / 9'
        : settings.aspectRatio === '4:5'
          ? '4 / 5'
          : settings.aspectRatio === '1:1'
            ? '1 / 1'
            : '21 / 9';

  const currentSummary = evaluateFrameState(plan, 1, previewDims.width, previewDims.height, settings);
  const allShownSelected =
    maskedOutput.trips.length > 0 && maskedOutput.trips.every((t) => !excludedTripIds.has(t.id));

  return (
    <div className="studio-shell">
      {/* ---------- TOP BAR ---------- */}
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">
            <MapIcon size={18} />
          </div>
          <div>
            <div className="brand-title">Timeline Reel Studio</div>
            <div className="brand-sub">Private travel video, GIF &amp; poster generator</div>
          </div>
        </div>

        <div className={`topbar-actions ${isExporting ? 'export-locked' : ''}`}>
          <span className="trust-pill" title="All processing runs in local browser RAM">
            <ShieldCheck size={13} /> 100% Local · Zero Uploads
          </span>
          <button className="btn btn-sm" disabled={isExporting} onClick={() => setShowGuideModal(true)}>
            <HelpCircle size={13} /> Export Guide
          </button>
          <button className="btn btn-sm" disabled={isExporting} onClick={() => setShowPrivacyModal(true)}>
            <Lock size={13} /> Verify Privacy
          </button>
          <button
            className="btn btn-sm btn-danger"
            disabled={isExporting}
            onClick={handleResetAll}
            title="Clear all parsed location data from memory"
          >
            <Trash2 size={13} /> Clear RAM
          </button>
        </div>
      </header>

      {/* ---------- MAIN WORKSPACE ---------- */}
      <main className="studio-body">
        {/* CENTER STAGE */}
        <section className="stage-column" ref={stageRef}>
          {isExporting && (
            <div className="export-lock-banner">
              <Lock size={13} /> Exporting in progress — all settings are locked until complete or
              cancelled.
            </div>
          )}
          <div className={`stage-toolbar ${isExporting ? 'export-locked' : ''}`}>
            <div className="ratio-strip" role="tablist" aria-label="Aspect Ratio">
              {ASPECT_RATIO_LIST.map((preset) => (
                <button
                  key={preset.id}
                  role="tab"
                  aria-selected={settings.aspectRatio === preset.id}
                  className={`ratio-chip ${settings.aspectRatio === preset.id ? 'active' : ''}`}
                  onClick={() => setSettings((p) => ({ ...p, aspectRatio: preset.id }))}
                  title={preset.platformHint}
                >
                  {preset.id}
                </button>
              ))}
            </div>

            <div className="stage-meta">
              <span>
                {exportDims.width}×{exportDims.height} · {settings.fps} FPS
              </span>
              {settings.aspectRatio === '9:16' && (
                <button
                  className={`btn btn-sm ${settings.showSafeZoneGuide ? 'btn-primary' : ''}`}
                  onClick={() =>
                    setSettings((p) => ({ ...p, showSafeZoneGuide: !p.showSafeZoneGuide }))
                  }
                >
                  Safe Zone
                </button>
              )}
            </div>
          </div>

          {!isDemo && !settings.showLandmarks && !isPickingHome && !isExporting && (
            <div style={{ display: 'flex', justifyContent: 'center' }}>
              <button
                type="button"
                className="btn btn-sm"
                style={{
                  borderColor: 'rgba(0, 245, 212, 0.5)',
                  background: 'rgba(0, 245, 212, 0.1)',
                  color: '#00f5d4',
                }}
                onClick={() => {
                  setSettings((p) => ({ ...p, showLandmarks: true }));
                  showToast('Loading village, town & city names + free CC photos…', 'info');
                }}
              >
                <Sparkles size={13} /> Enable Village, Town &amp; City Names + Free Photos
              </button>
            </div>
          )}

          <div className="stage-viewport">
            <div
              className={`canvas-frame ${isPickingHome ? 'picking' : ''}`}
              style={{
                aspectRatio: aspectCss,
                height: settings.aspectRatio === '9:16' || settings.aspectRatio === '4:5' ? '100%' : 'auto',
                width:
                  settings.aspectRatio === '16:9' || settings.aspectRatio === '21:9'
                    ? '100%'
                    : 'auto',
                maxHeight: '100%',
                maxWidth: '100%',
              }}
            >
              {isPickingHome && (
                <div className="pick-banner">
                  Click anywhere on the map to place your Home Privacy Mask
                </div>
              )}
              {isUpdatingPreview && !isExporting && !isPickingHome && (
                <div className="updating-pill" role="status" aria-live="polite">
                  <span className="spinner-ring" /> Updating preview…
                </div>
              )}
              <canvas
                ref={canvasRef}
                className="preview-canvas"
                onClick={handleCanvasClick}
                aria-label="Timeline Reel Preview Stage"
              />
            </div>
          </div>

          {/* PLAYBACK SCRUBBER */}
          <div className={`transport-bar ${isExporting ? 'export-locked' : ''}`}>
            <button
              className="btn btn-sm"
              onClick={() => setIsPlaying((v) => !v)}
              aria-label={isPlaying ? 'Pause preview' : 'Play preview'}
            >
              {isPlaying ? <Pause size={14} /> : <Play size={14} />}
            </button>
            <button
              className="btn btn-sm"
              onClick={() => {
                progressRef.current = 0;
                setProgress(0);
                setIsPlaying(true);
              }}
              aria-label="Restart preview"
            >
              <RotateCcw size={14} />
            </button>
            <div className="transport-scrubber">
              <input
                type="range"
                min={0}
                max={1000}
                value={Math.round(progress * 1000)}
                className="scrubber-input"
                aria-label="Timeline progress scrubber"
                onChange={(e) => {
                  const p = Number(e.target.value) / 1000;
                  progressRef.current = p;
                  setProgress(p);
                }}
              />
              <span className="time-readout">
                {formatTime(currentSec)} / {formatTime(settings.durationSec)}
              </span>
            </div>
          </div>
        </section>

        {/* RIGHT STUDIO INSPECTOR */}
        <aside className="inspector">
          <nav className={`inspector-tabs ${isExporting ? 'export-locked' : ''}`} aria-label="Studio Controls">
            <button
              className={`tab-btn ${activeTab === 'data' ? 'active' : ''}`}
              onClick={() => setActiveTab('data')}
            >
              <Database size={15} /> Data
            </button>
            <button
              className={`tab-btn ${activeTab === 'style' ? 'active' : ''}`}
              onClick={() => setActiveTab('style')}
            >
              <Palette size={15} /> Style
            </button>
            <button
              className={`tab-btn ${activeTab === 'privacy' ? 'active' : ''}`}
              onClick={() => setActiveTab('privacy')}
            >
              <EyeOff size={15} /> Mask
            </button>
            <button
              className={`tab-btn ${activeTab === 'trips' ? 'active' : ''}`}
              onClick={() => setActiveTab('trips')}
            >
              <ListChecks size={15} /> Trips
            </button>
            <button
              className={`tab-btn ${activeTab === 'export' ? 'active' : ''}`}
              onClick={() => setActiveTab('export')}
            >
              <Download size={15} /> Export
            </button>
          </nav>

          <div className="inspector-content">
            {/* ---------- TAB: DATA ---------- */}
            {activeTab === 'data' && (
              <>
                <div
                  className={`dropzone ${isDragOver ? 'dragover' : ''}`}
                  onClick={() => fileInputRef.current?.click()}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setIsDragOver(true);
                  }}
                  onDragLeave={() => setIsDragOver(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setIsDragOver(false);
                    if (e.dataTransfer.files.length > 0) {
                      void handleParseFiles(e.dataTransfer.files);
                    }
                  }}
                >
                  <Upload size={22} color="#00f5d4" />
                  <div className="dropzone-title">Drop Google Timeline.json file(s) here</div>
                  <div className="dropzone-sub">
                    Supports single or <strong>multiple monthly Takeout files</strong>{' '}
                    (<code>semanticSegments</code>, <code>timelineObjects</code>, raw{' '}
                    <code>locations</code>).
                  </div>
                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    accept=".json,application/json"
                    className="hidden-input"
                    onChange={(e) => {
                      if (e.target.files && e.target.files.length > 0) {
                        void handleParseFiles(e.target.files);
                      }
                    }}
                  />
                </div>

                <div className="grid-2">
                  <button
                    type="button"
                    className={`btn btn-sm ${importMode === 'paste' ? 'btn-primary' : ''}`}
                    onClick={() => setImportMode(importMode === 'paste' ? 'none' : 'paste')}
                  >
                    <ClipboardPaste size={13} /> Paste JSON
                  </button>
                  <button
                    type="button"
                    className={`btn btn-sm ${importMode === 'manual' ? 'btn-primary' : ''}`}
                    onClick={() => setImportMode(importMode === 'manual' ? 'none' : 'manual')}
                  >
                    <Plus size={13} /> Manual Trip
                  </button>
                </div>

                {importMode === 'paste' && (
                  <div className="section-card">
                    <div className="section-title">Paste Timeline JSON</div>
                    <textarea
                      className="text-input"
                      rows={4}
                      placeholder='Paste {"semanticSegments": [...]} or {"timelineObjects": [...]} here'
                      value={pastedJson}
                      onChange={(e) => setPastedJson(e.target.value)}
                      style={{ resize: 'vertical', fontFamily: 'var(--font-mono)', fontSize: 11 }}
                    />
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={handleLoadPastedJson}
                    >
                      Load Pasted JSON Locally
                    </button>
                  </div>
                )}

                {importMode === 'manual' && (
                  <div className="section-card">
                    <div className="section-title">Manual Trip Builder (Any Village / Town / City)</div>
                    <PlaceSearchInput
                      id="manual-from-search"
                      label="From (search any village, town, mandal, or city)"
                      selectedName={manualFrom.name}
                      onSelect={(p) =>
                        setManualFrom({ name: p.displayLabel, lat: p.lat, lng: p.lng })
                      }
                    />
                    <PlaceSearchInput
                      id="manual-to-search"
                      label="To (search any village, town, mandal, or city)"
                      selectedName={manualTo.name}
                      onSelect={(p) =>
                        setManualTo({ name: p.displayLabel, lat: p.lat, lng: p.lng })
                      }
                    />
                    <div className="field-group">
                      <span className="field-label">
                        Popular shortcuts (or search ANY village, town, or city worldwide above)
                      </span>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                        {POPULAR_CITIES.slice(0, 10).map((c) => (
                          <button
                            key={c.name}
                            type="button"
                            className="btn btn-sm"
                            style={{ padding: '3px 7px', fontSize: 10 }}
                            onClick={() =>
                              setManualTo({ name: c.name, lat: c.lat, lng: c.lng })
                            }
                          >
                            {c.name.split(',')[0]}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="grid-2">
                      <div className="field-group">
                        <label className="field-label" htmlFor="manual-date">Date</label>
                        <input
                          id="manual-date"
                          type="date"
                          className="text-input"
                          value={manualDate}
                          onChange={(e) => setManualDate(e.target.value)}
                        />
                      </div>
                      <div className="field-group">
                        <label className="field-label" htmlFor="manual-mode">Travel Mode</label>
                        <select
                          id="manual-mode"
                          className="select-input"
                          value={manualMode}
                          onChange={(e) => setManualMode(e.target.value as ActivityKind)}
                        >
                          {(['TRAIN', 'DRIVE', 'FLIGHT', 'MOTORCYCLE', 'CYCLE', 'WALK', 'FERRY'] as const).map(
                            (k) => (
                              <option key={k} value={k}>
                                {TRANSPORT_MODE_LABELS[k]}
                              </option>
                            )
                          )}
                        </select>
                      </div>
                    </div>
                    <input
                      type="text"
                      className="text-input"
                      maxLength={36}
                      placeholder="Optional trip name (e.g. Weekend Escape)"
                      value={manualLabel}
                      onChange={(e) => setManualLabel(e.target.value)}
                    />
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={isAddingManual}
                      onClick={() => void handleAddManualTrip()}
                    >
                      <Plus size={13} /> {isAddingManual ? 'Finding Land Route…' : 'Add Trip to Reel'}
                    </button>
                    {!isDemo && timelineData.stats.fileName === 'Manual Route Builder' && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 5, marginTop: 4 }}>
                        <div className="field-label">
                          Your Manual Trips ({timelineData.trips.length}):
                        </div>
                        {timelineData.trips.map((t, idx) => (
                          <div
                            key={t.id}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: 6,
                              padding: '5px 8px',
                              borderRadius: 6,
                              background: 'var(--bg-panel)',
                              border: '1px solid var(--border-subtle)',
                              fontSize: 11,
                            }}
                          >
                            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              #{idx + 1} {t.label} ({formatKm(t.distanceKm)} km)
                            </span>
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              style={{ padding: '2px 4px' }}
                              title="Remove trip"
                              onClick={() => handleRemoveTrip(t.id)}
                            >
                              <X size={11} />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                <div className="privacy-badge-box">
                  <ShieldCheck size={15} style={{ flexShrink: 0, marginTop: 1 }} />
                  <div>
                    <strong>100% Local Processing</strong> — Your <code>Timeline.json</code> never
                    leaves your device.{' '}
                    <button
                      style={{
                        background: 'none',
                        border: 'none',
                        padding: 0,
                        color: '#4ade80',
                        textDecoration: 'underline',
                        cursor: 'pointer',
                        fontSize: 11,
                        fontWeight: 700,
                      }}
                      onClick={() => setShowPrivacyModal(true)}
                    >
                      Verify zero uploads
                    </button>
                  </div>
                </div>

                {isParsing && (
                  <div className="section-card">
                    <div className="field-row">
                      <span className="field-label">Parsing in Web Worker…</span>
                      <span className="field-value">{parseProgress}%</span>
                    </div>
                    <div className="progress-track">
                      <div className="progress-fill" style={{ width: `${parseProgress}%` }} />
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{parseDetail}</div>
                  </div>
                )}

                {parseError && <div className="notice-box error">{parseError}</div>}

                {uploadSuccessBanner && (
                  <div className="notice-box success" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div>
                      <strong>Ready!</strong> {uploadSuccessBanner}
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => stageRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
                      >
                        Go to Video Player
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => setUploadSuccessBanner(null)}
                      >
                        Dismiss
                      </button>
                    </div>
                  </div>
                )}

                <div className="section-card">
                  <div className="section-title">
                    <span>{isDemo ? 'Active Demo Dataset' : 'Loaded Timeline File'}</span>
                    <button
                      className="btn btn-ghost btn-sm"
                      onClick={() => setShowGuideModal(true)}
                    >
                      How to export?
                    </button>
                  </div>

                  <div style={{ fontSize: 12, fontWeight: 700, wordBreak: 'break-word' }}>
                    {timelineData.stats.fileName}
                  </div>
                  <div className="stats-mini-grid">
                    <div className="stat-box">
                      <div className="stat-val">{activeTrips.length}</div>
                      <div className="stat-lbl">Active Trips</div>
                    </div>
                    <div className="stat-box">
                      <div className="stat-val">{formatKm(currentSummary.cumulativeKm)} km</div>
                      <div className="stat-lbl">Total Distance</div>
                    </div>
                    <div className="stat-box">
                      <div className="stat-val">{timelineData.stats.schema}</div>
                      <div className="stat-lbl">Schema Detected</div>
                    </div>
                    <div className="stat-box">
                      <div className="stat-val">
                        {timelineData.stats.fileSizeBytes > 0
                          ? formatBytes(timelineData.stats.fileSizeBytes)
                          : 'Built-in'}
                      </div>
                      <div className="stat-lbl">Source Size</div>
                    </div>
                  </div>
                </div>

                <div className="section-card">
                  <div className="section-title">Place Names &amp; Landmark Photos</div>
                  <label className="toggle-row">
                    <span>Show Town Names &amp; Free CC Photos</span>
                    <input
                      type="checkbox"
                      checked={settings.showLandmarks}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setSettings((p) => ({ ...p, showLandmarks: checked }));
                        if (checked) {
                          showToast('Fetching town/village names & free CC landmark photos…', 'info');
                        }
                      }}
                    />
                  </label>
                  {!settings.showLandmarks && !isDemo && (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => {
                        setSettings((p) => ({ ...p, showLandmarks: true }));
                        showToast('Fetching town/village names & free CC landmark photos…', 'info');
                      }}
                    >
                      <Sparkles size={13} /> Enable Place Names &amp; Photos
                    </button>
                  )}
                  <div style={{ fontSize: 10.5, color: 'var(--text-secondary)', lineHeight: 1.4 }}>
                    {settings.showLandmarks
                      ? `${placesLoadedCount} town/place name(s) & ${landmarkService.getLoadedCount()} copyright-cleared photo(s) ready. `
                      : 'Optional & free ($0). Off by default on personal files — tap Enable to show real town/village names & Wikimedia photos (Home Mask skipped).'}
                    {!settings.showLandmarks && ' You can also attach your own local trip photos privately in the Trips tab.'}
                  </div>
                </div>

                <div className="section-card">
                  <div className="section-title">Filters</div>

                  <div className="field-group">
                    <div className="field-row">
                      <span className="field-label">
                        Year(s) — click to select multiple
                      </span>
                      {timelineData.stats.years.length > 1 && (
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          style={{ padding: '2px 6px', fontSize: 10 }}
                          onClick={() => {
                            const allSelected =
                              settings.selectedYears.length === timelineData.stats.years.length;
                            setExcludedTripIds(new Set());
                            setSettings((p) => ({
                              ...p,
                              selectedYears: allSelected
                                ? [timelineData.stats.years[0]]
                                : [...timelineData.stats.years],
                              dateFrom: '',
                              dateTo: '',
                            }));
                            progressRef.current = 0;
                            setProgress(0);
                          }}
                        >
                          {settings.selectedYears.length === timelineData.stats.years.length
                            ? 'Latest Only'
                            : 'Select All'}
                        </button>
                      )}
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                      {timelineData.stats.years.map((y) => {
                        const active = settings.selectedYears.includes(y);
                        const yearCount = timelineData.trips.filter((t) => t.year === y).length;
                        return (
                          <button
                            key={y}
                            type="button"
                            className={`ratio-chip ${active ? 'active' : ''}`}
                            aria-pressed={active}
                            onClick={() => {
                              setExcludedTripIds(new Set());
                              setSettings((p) => {
                                const exists = p.selectedYears.includes(y);
                                let next = exists
                                  ? p.selectedYears.filter((v) => v !== y)
                                  : [...p.selectedYears, y];
                                if (next.length === 0) next = [y]; // keep at least 1 year selected
                                return { ...p, selectedYears: next.sort((a, b) => b - a), dateFrom: '', dateTo: '' };
                              });
                              progressRef.current = 0;
                              setProgress(0);
                            }}
                          >
                            {y} ({yearCount})
                          </button>
                        );
                      })}
                    </div>
                    {timelineData.stats.years.length === 1 && (
                      <div style={{ fontSize: 10, color: 'var(--text-muted)', lineHeight: 1.35 }}>
                        Only {timelineData.stats.years[0]} was found in this{' '}
                        {isDemo ? 'demo' : 'file'}. To combine multiple years, upload multiple
                        monthly/yearly JSON files together above or add trips in Manual Trip.
                      </div>
                    )}
                  </div>

                  <div className="grid-2">
                    <div className="field-group">
                      <label className="field-label" htmlFor="date-from">
                        From Date
                      </label>
                      <input
                        id="date-from"
                        type="date"
                        className="text-input"
                        value={settings.dateFrom}
                        onChange={(e) => setSettings((p) => ({ ...p, dateFrom: e.target.value }))}
                      />
                    </div>
                    <div className="field-group">
                      <label className="field-label" htmlFor="date-to">
                        To Date
                      </label>
                      <input
                        id="date-to"
                        type="date"
                        className="text-input"
                        value={settings.dateTo}
                        onChange={(e) => setSettings((p) => ({ ...p, dateTo: e.target.value }))}
                      />
                    </div>
                  </div>

                  <div className="field-group">
                    <div className="field-row">
                      <label className="field-label" htmlFor="min-dist">
                        Minimum Trip Distance
                      </label>
                      <span className="field-value">{settings.minDistanceKm} km</span>
                    </div>
                    <input
                      id="min-dist"
                      type="range"
                      min={0}
                      max={200}
                      step={1}
                      value={settings.minDistanceKm}
                      className="range-input"
                      onChange={(e) =>
                        setSettings((p) => ({ ...p, minDistanceKm: Number(e.target.value) }))
                      }
                    />
                  </div>
                </div>
              </>
            )}

            {/* ---------- TAB: STYLE ---------- */}
            {activeTab === 'style' && (
              <>
                <div className="section-card">
                  <div className="section-title">Custom Title</div>
                  <input
                    type="text"
                    className="text-input"
                    maxLength={32}
                    placeholder={isDemo ? 'e.g. My 2026 Road Trips' : 'e.g. India Travel Wrapped'}
                    value={settings.customTitle}
                    onChange={(e) => setSettings((p) => ({ ...p, customTitle: e.target.value }))}
                    aria-label="Custom reel title"
                  />
                </div>

                <div className="section-card">
                  <div className="section-title">Free Map Theme</div>
                  <div className="grid-2">
                    {MAP_STYLE_LIST.map((m) => (
                      <button
                        key={m.id}
                        className={`option-tile ${settings.mapStyle === m.id ? 'active' : ''}`}
                        onClick={() => setSettings((p) => ({ ...p, mapStyle: m.id }))}
                      >
                        <span>{m.name}</span>
                        <span className="option-sub">
                          {m.id === 'satellite'
                            ? 'No border lines'
                            : m.isDark
                              ? 'Dark Base'
                              : 'Light Base'}
                        </span>
                      </button>
                    ))}
                  </div>
                  <div style={{ fontSize: 10, color: 'var(--text-muted)', lineHeight: 1.35 }}>
                    Tip for public India posts: <strong>Satellite Cinematic</strong> displays
                    natural terrain without political border overlays.
                  </div>
                </div>

                <div className="section-card">
                  <div className="section-title">Route Color Mode</div>
                  <div className="grid-3">
                    <button
                      className={`option-tile ${settings.colorMode === 'per-trip' ? 'active' : ''}`}
                      onClick={() => setSettings((p) => ({ ...p, colorMode: 'per-trip' }))}
                    >
                      Neon Trip
                    </button>
                    <button
                      className={`option-tile ${settings.colorMode === 'transport-mode' ? 'active' : ''}`}
                      onClick={() => setSettings((p) => ({ ...p, colorMode: 'transport-mode' }))}
                    >
                      By Mode
                    </button>
                    <button
                      className={`option-tile ${settings.colorMode === 'gradient' ? 'active' : ''}`}
                      onClick={() => setSettings((p) => ({ ...p, colorMode: 'gradient' }))}
                    >
                      Gradient
                    </button>
                  </div>

                  {settings.colorMode === 'per-trip' && (
                    <div className="grid-3">
                      {PALETTE_LIST.map((pal) => (
                        <button
                          key={pal.id}
                          className={`option-tile ${settings.palette === pal.id ? 'active' : ''}`}
                          onClick={() => setSettings((p) => ({ ...p, palette: pal.id }))}
                        >
                          <span>{pal.name.split(' ')[0]}</span>
                          <div className="palette-dots">
                            {pal.colors.slice(0, 4).map((c) => (
                              <span
                                key={c}
                                className="palette-dot"
                                style={{ backgroundColor: c }}
                              />
                            ))}
                          </div>
                        </button>
                      ))}
                    </div>
                  )}

                  {settings.colorMode === 'gradient' && (
                    <div className="grid-2">
                      <label className="color-input-wrap">
                        <input
                          type="color"
                          className="color-input"
                          value={settings.gradientStart}
                          onChange={(e) =>
                            setSettings((p) => ({ ...p, gradientStart: e.target.value }))
                          }
                        />
                        <span className="field-label">Start</span>
                      </label>
                      <label className="color-input-wrap">
                        <input
                          type="color"
                          className="color-input"
                          value={settings.gradientEnd}
                          onChange={(e) =>
                            setSettings((p) => ({ ...p, gradientEnd: e.target.value }))
                          }
                        />
                        <span className="field-label">End</span>
                      </label>
                    </div>
                  )}

                  {settings.colorMode === 'transport-mode' && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                      {(['FLIGHT', 'TRAIN', 'DRIVE', 'CYCLE', 'WALK'] as const).map((k) => (
                        <span
                          key={k}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 5,
                            fontSize: 10,
                            padding: '3px 8px',
                            borderRadius: 999,
                            background: 'var(--bg-panel)',
                            border: '1px solid var(--border-subtle)',
                          }}
                        >
                          <span
                            style={{
                              width: 7,
                              height: 7,
                              borderRadius: '50%',
                              background: TRANSPORT_MODE_COLORS[k],
                            }}
                          />
                          {TRANSPORT_MODE_LABELS[k]}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                <div className="section-card">
                  <div className="section-title">Animation &amp; Camera</div>

                  <div className="grid-2">
                    <button
                      className={`option-tile ${settings.cameraMode === 'follow' ? 'active' : ''}`}
                      onClick={() => setSettings((p) => ({ ...p, cameraMode: 'follow' }))}
                    >
                      Dynamic Follow
                      <span className="option-sub">Cinematic pan &amp; zoom</span>
                    </button>
                    <button
                      className={`option-tile ${settings.cameraMode === 'overview' ? 'active' : ''}`}
                      onClick={() => setSettings((p) => ({ ...p, cameraMode: 'overview' }))}
                    >
                      Fixed Overview
                      <span className="option-sub">Full region framing</span>
                    </button>
                  </div>

                  <div className="field-group">
                    <div className="field-row">
                      <label className="field-label" htmlFor="duration-slider">
                        Animation Duration (Path Speed)
                      </label>
                      <span className="field-value">
                        {settings.durationSec}s (≈{' '}
                        {activeTrips.length > 0
                          ? ((settings.durationSec * 0.85) / activeTrips.length).toFixed(1)
                          : '0'}
                        s / trip)
                      </span>
                    </div>
                    <input
                      id="duration-slider"
                      type="range"
                      min={10}
                      max={240}
                      step={2}
                      value={settings.durationSec}
                      className="range-input"
                      onChange={(e) =>
                        setSettings((p) => ({ ...p, durationSec: Number(e.target.value) }))
                      }
                    />
                    <div className="grid-3">
                      <button
                        type="button"
                        className={`option-tile ${settings.durationSec >= 90 ? 'active' : ''}`}
                        onClick={() =>
                          setSettings((p) => ({
                            ...p,
                            durationSec: Math.min(240, Math.max(90, activeTrips.length * 7)),
                          }))
                        }
                      >
                        Slow
                        <span className="option-sub">~7s / trip</span>
                      </button>
                      <button
                        type="button"
                        className={`option-tile ${settings.durationSec >= 40 && settings.durationSec < 90 ? 'active' : ''}`}
                        onClick={() =>
                          setSettings((p) => ({
                            ...p,
                            durationSec: Math.min(180, Math.max(45, activeTrips.length * 4.5)),
                          }))
                        }
                      >
                        Normal
                        <span className="option-sub">~4.5s / trip</span>
                      </button>
                      <button
                        type="button"
                        className={`option-tile ${settings.durationSec < 40 ? 'active' : ''}`}
                        onClick={() =>
                          setSettings((p) => ({
                            ...p,
                            durationSec: Math.max(20, Math.min(38, Math.round(activeTrips.length * 2.5))),
                          }))
                        }
                      >
                        Fast
                        <span className="option-sub">~2.5s / trip</span>
                      </button>
                    </div>
                  </div>

                  <div className="field-group">
                    <div className="field-row">
                      <label className="field-label" htmlFor="zoom-slider">
                        Camera Zoom Level
                      </label>
                      <span className="field-value">
                        {settings.zoomBoost >= 0 ? `+${settings.zoomBoost.toFixed(1)}` : settings.zoomBoost.toFixed(1)}
                      </span>
                    </div>
                    <input
                      id="zoom-slider"
                      type="range"
                      min={-2}
                      max={3}
                      step={0.2}
                      value={settings.zoomBoost}
                      className="range-input"
                      onChange={(e) =>
                        setSettings((p) => ({ ...p, zoomBoost: Number(e.target.value) }))
                      }
                    />
                  </div>

                  <div className="field-group">
                    <div className="field-row">
                      <label className="field-label" htmlFor="thickness-slider">
                        Line Thickness
                      </label>
                      <span className="field-value">{settings.lineWidth.toFixed(1)}×</span>
                    </div>
                    <input
                      id="thickness-slider"
                      type="range"
                      min={0.6}
                      max={2.2}
                      step={0.1}
                      value={settings.lineWidth}
                      className="range-input"
                      onChange={(e) =>
                        setSettings((p) => ({ ...p, lineWidth: Number(e.target.value) }))
                      }
                    />
                  </div>

                  <label className="toggle-row">
                    <span>Route Neon Glow Effect</span>
                    <input
                      type="checkbox"
                      checked={settings.showGlow}
                      onChange={(e) => setSettings((p) => ({ ...p, showGlow: e.target.checked }))}
                    />
                  </label>
                  <label className="toggle-row">
                    <span>Pulsing Leading Marker</span>
                    <input
                      type="checkbox"
                      checked={settings.showLeadingMarker}
                      onChange={(e) =>
                        setSettings((p) => ({ ...p, showLeadingMarker: e.target.checked }))
                      }
                    />
                  </label>
                  <label className="toggle-row">
                    <span>Trip Labels</span>
                    <input
                      type="checkbox"
                      checked={settings.showLabels}
                      onChange={(e) =>
                        setSettings((p) => ({ ...p, showLabels: e.target.checked }))
                      }
                    />
                  </label>
                  <label className="toggle-row">
                    <span>Famous Landmark Photos (Free CC)</span>
                    <input
                      type="checkbox"
                      checked={settings.showLandmarks}
                      onChange={(e) =>
                        setSettings((p) => ({ ...p, showLandmarks: e.target.checked }))
                      }
                    />
                  </label>
                  {settings.showLandmarks ? (
                    <div style={{ fontSize: 10, color: 'var(--text-secondary)', lineHeight: 1.4 }}>
                      {landmarksLoadedCount > 0
                        ? `${landmarkService.getLoadedCount()} copyright-cleared Wikimedia photo(s) ready with author credit. `
                        : 'Looking up Public Domain / CC photos via Wikimedia… '}
                      {!isDemo && 'Uses rounded ~11 km city-level coordinates only (skips Home Mask).'}
                    </div>
                  ) : (
                    !isDemo && (
                      <div style={{ fontSize: 10, color: 'var(--text-muted)', lineHeight: 1.4 }}>
                        Off by default for personal files. Enable to fetch free CC landmark photos
                        using rounded ~11 km city coordinates (Home Mask skipped).
                      </div>
                    )
                  )}
                  <label className="toggle-row">
                    <span>Places Timeline Side Window</span>
                    <input
                      type="checkbox"
                      checked={settings.showTimelineList}
                      onChange={(e) =>
                        setSettings((p) => ({ ...p, showTimelineList: e.target.checked }))
                      }
                    />
                  </label>
                  <label className="toggle-row">
                    <span>&ldquo;Year Wrapped&rdquo; Outro Stats Card</span>
                    <input
                      type="checkbox"
                      checked={settings.showOutroCard}
                      onChange={(e) =>
                        setSettings((p) => ({ ...p, showOutroCard: e.target.checked }))
                      }
                    />
                  </label>
                </div>
              </>
            )}

            {/* ---------- TAB: PRIVACY / HOME MASK ---------- */}
            {activeTab === 'privacy' && (
              <>
                <div className="section-card">
                  <div className="section-title">
                    <span>Home Radius Privacy Mask</span>
                    <ShieldAlert size={14} color="#fb7185" />
                  </div>
                  <p style={{ margin: 0, fontSize: 11, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                    Automatically clip and hide every GPS point inside a chosen radius around your
                    home before exporting videos, GIFs, posters, or GeoJSON/GPX files.
                  </p>

                  <label className="toggle-row">
                    <span>Enable Home Privacy Mask</span>
                    <input
                      type="checkbox"
                      checked={settings.homeMask.enabled}
                      onChange={(e) => {
                        const enabled = e.target.checked;
                        const autoCenter =
                          enabled && !settings.homeMask.center
                            ? detectMostVisitedCoord(yearFilteredTrips)
                            : settings.homeMask.center;
                        setSettings((p) => ({
                          ...p,
                          homeMask: {
                            ...p.homeMask,
                            enabled,
                            center: autoCenter,
                            autoDetected: Boolean(enabled && !p.homeMask.center && autoCenter),
                          },
                        }));
                      }}
                    />
                  </label>

                  <div className="field-group">
                    <span className="field-label">Mask Radius</span>
                    <div className="grid-4">
                      {([0, 1, 3, 5] as const).map((km) => (
                        <button
                          key={km}
                          className={`option-tile ${settings.homeMask.radiusKm === km ? 'active' : ''}`}
                          onClick={() =>
                            setSettings((p) => ({
                              ...p,
                              homeMask: {
                                ...p.homeMask,
                                radiusKm: km,
                                enabled: km > 0 ? true : false,
                                center:
                                  km > 0 && !p.homeMask.center
                                    ? detectMostVisitedCoord(yearFilteredTrips)
                                    : p.homeMask.center,
                              },
                            }))
                          }
                        >
                          {km} km
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="grid-2">
                    <button className="btn btn-sm" onClick={handleAutoDetectHome}>
                      <Sparkles size={13} /> Auto-Detect
                    </button>
                    <button
                      className={`btn btn-sm ${isPickingHome ? 'btn-danger' : ''}`}
                      onClick={() => setIsPickingHome((v) => !v)}
                    >
                      <Crosshair size={13} /> {isPickingHome ? 'Cancel Pick' : 'Pick on Map'}
                    </button>
                  </div>

                  {settings.homeMask.center && (
                    <div className="notice-box success">
                      <strong>Mask center set</strong> ({settings.homeMask.autoDetected ? 'auto-detected most visited' : 'manual pick'}) —{' '}
                      {settings.homeMask.center.lat.toFixed(2)}°,{' '}
                      {settings.homeMask.center.lng.toFixed(2)}°.{' '}
                      <br />
                      <strong>{maskedOutput.maskedPointsCount}</strong> route point
                      {maskedOutput.maskedPointsCount === 1 ? '' : 's'} currently clipped inside{' '}
                      {settings.homeMask.radiusKm} km.
                    </div>
                  )}
                </div>

                <div className="notice-box">
                  The red dashed privacy ring is shown <strong>only in the live preview</strong> to
                  help you verify coverage. It is automatically hidden in every exported video,
                  GIF, and poster.
                </div>
              </>
            )}

            {/* ---------- TAB: TRIPS MANAGER ---------- */}
            {activeTab === 'trips' && (
              <div className="section-card">
                <div className="section-title">
                  <span>
                    Detected Trips ({activeTrips.length}/{maskedOutput.trips.length})
                  </span>
                  <button
                    className="btn btn-ghost btn-sm"
                    onClick={() => {
                      if (allShownSelected) {
                        setExcludedTripIds(new Set(maskedOutput.trips.map((t) => t.id)));
                      } else {
                        setExcludedTripIds(new Set());
                      }
                    }}
                  >
                    {allShownSelected ? 'Uncheck All' : 'Select All'}
                  </button>
                </div>

                {maskedOutput.trips.length === 0 ? (
                  <div className="notice-box warn">
                    No trips left after your filters / Home Privacy Mask.
                  </div>
                ) : (
                  <>
                    <div style={{ fontSize: 10.5, color: 'var(--text-secondary)', lineHeight: 1.35 }}>
                      Attach your own local photo to any trip (100% private RAM, never uploaded) to
                      display it near the dot instead of a Wikimedia landmark card.
                    </div>
                    <input
                      ref={tripPhotoInputRef}
                      type="file"
                      accept="image/*"
                      className="hidden-input"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        const targetTrip = pendingPhotoTripRef.current;
                        if (file && targetTrip) {
                          void landmarkService.setUserPhoto(targetTrip, file);
                        }
                        if (tripPhotoInputRef.current) tripPhotoInputRef.current.value = '';
                      }}
                    />
                    <div className="trip-list">
                      {maskedOutput.trips.map((trip, i) => {
                        const excluded = excludedTripIds.has(trip.id);
                        const hasCustomPhoto = landmarkService.hasUserPhoto(trip.id);
                        const displayLabel =
                          tripLabelOverrides[trip.id]?.trim() ||
                          trip.label ||
                          `Trip ${i + 1} · ${TRANSPORT_MODE_LABELS[trip.activity]}`;
                        const isEditing = editingTripId === trip.id;
                        const color =
                          settings.colorMode === 'transport-mode'
                            ? TRANSPORT_MODE_COLORS[trip.activity]
                            : settings.colorMode === 'gradient'
                              ? settings.gradientStart
                              : getTripColor(settings.palette, trip.colorIndex);
                        return (
                          <div
                            key={trip.id}
                            className={`trip-item ${excluded ? 'excluded' : ''}`}
                          >
                            <input
                              type="checkbox"
                              checked={!excluded}
                              onChange={() => toggleTrip(trip.id)}
                              aria-label={`Include ${displayLabel}`}
                            />
                            <span className="trip-swatch" style={{ backgroundColor: color }} />
                            <div className="trip-info">
                              {isEditing ? (
                                <input
                                  type="text"
                                  className="text-input"
                                  autoFocus
                                  maxLength={36}
                                  style={{ padding: '3px 6px', fontSize: 11 }}
                                  value={tripLabelOverrides[trip.id] ?? trip.label ?? ''}
                                  placeholder={`Trip ${i + 1} · ${TRANSPORT_MODE_LABELS[trip.activity]}`}
                                  onChange={(e) =>
                                    setTripLabelOverrides((prev) => ({
                                      ...prev,
                                      [trip.id]: e.target.value,
                                    }))
                                  }
                                  onBlur={() => setEditingTripId(null)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter' || e.key === 'Escape') {
                                      setEditingTripId(null);
                                    }
                                  }}
                                />
                              ) : (
                                <div
                                  className="trip-title"
                                  onClick={() => toggleTrip(trip.id)}
                                  style={{ cursor: 'pointer' }}
                                >
                                  {displayLabel}
                                </div>
                              )}
                              <div className="trip-sub">
                                {formatMonthDay(trip.startTime)} · {formatKm(trip.distanceKm)} km ·{' '}
                                {trip.activity}
                              </div>
                            </div>
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              style={{ padding: '4px 5px' }}
                              title="Rename trip"
                              aria-label={`Rename ${displayLabel}`}
                              onClick={() => setEditingTripId(isEditing ? null : trip.id)}
                            >
                              <Pencil size={11} />
                            </button>
                            {hasCustomPhoto ? (
                              <button
                                type="button"
                                className="btn btn-ghost btn-sm"
                                title="Remove your local photo"
                                onClick={() => landmarkService.removeUserPhoto(trip.id)}
                              >
                                <X size={12} />
                              </button>
                            ) : (
                              <button
                                type="button"
                                className="btn btn-sm"
                                style={{ padding: '4px 7px', fontSize: 10 }}
                                title="Attach your own local photo to this trip"
                                onClick={() => {
                                  pendingPhotoTripRef.current = trip;
                                  tripPhotoInputRef.current?.click();
                                }}
                              >
                                <ImageIcon size={11} /> Photo
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </>
                )}
              </div>
            )}

            {/* ---------- TAB: EXPORT ---------- */}
            {activeTab === 'export' && (
              <>
                <div className={`section-card ${isExporting ? 'export-locked' : ''}`}>
                  <div className="section-title">1-Click Platform Presets</div>
                  <div className="grid-3">
                    <button
                      type="button"
                      className="option-tile"
                      onClick={() => {
                        setSelectedFormat('mp4');
                        setSettings((p) => ({
                          ...p,
                          aspectRatio: '9:16',
                          resolution: '720p',
                          fps: 60,
                          compression: 'compact',
                          durationSec: 28,
                        }));
                      }}
                    >
                      WhatsApp
                      <span className="option-sub">9:16 · 720p · 28s</span>
                    </button>
                    <button
                      type="button"
                      className="option-tile"
                      onClick={() => {
                        setSelectedFormat('mp4');
                        setSettings((p) => ({
                          ...p,
                          aspectRatio: '9:16',
                          resolution: '1080p',
                          fps: 60,
                          durationSec: 28,
                        }));
                      }}
                    >
                      IG Reel
                      <span className="option-sub">9:16 · 1080p · 28s</span>
                    </button>
                    <button
                      type="button"
                      className="option-tile"
                      onClick={() => {
                        setSelectedFormat('mp4');
                        setSettings((p) => ({
                          ...p,
                          aspectRatio: '16:9',
                          resolution: '1080p',
                          fps: 60,
                          durationSec: 35,
                        }));
                      }}
                    >
                      YouTube
                      <span className="option-sub">16:9 · 1080p · 60fps</span>
                    </button>
                  </div>
                </div>

                <div className={`section-card ${isExporting ? 'export-locked' : ''}`}>
                  <div className="section-title">Export Format</div>
                  <div className="grid-2">
                    {(
                      [
                        { id: 'mp4', name: 'MP4 (H.264)', desc: 'Primary · WebCodecs', icon: Film },
                        { id: 'webm', name: 'WebM (VP9)', desc: '~25% smaller file', icon: Film },
                        { id: 'gif', name: 'Animated GIF', desc: 'Looping preview', icon: Sparkles },
                        { id: 'png', name: 'Poster PNG', desc: 'Lossless summary', icon: ImageIcon },
                        { id: 'jpg', name: 'Poster JPG', desc: 'Compact image', icon: ImageIcon },
                        { id: 'geojson', name: 'GeoJSON', desc: 'GIS route data', icon: FileJson },
                        { id: 'gpx', name: 'GPX Track', desc: 'Fitness/map apps', icon: FileJson },
                      ] as const
                    ).map((fmt) => {
                      const Icon = fmt.icon;
                      return (
                        <button
                          key={fmt.id}
                          className={`export-format-btn ${selectedFormat === fmt.id ? 'active' : ''}`}
                          onClick={() => {
                            setSelectedFormat(fmt.id);
                            setExportResult(null);
                            setExportError(null);
                          }}
                        >
                          <Icon size={15} color={selectedFormat === fmt.id ? '#00f5d4' : '#94a3b8'} />
                          <div>
                            <div className="export-format-name">{fmt.name}</div>
                            <div className="export-format-desc">{fmt.desc}</div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {(selectedFormat === 'mp4' ||
                  selectedFormat === 'webm' ||
                  selectedFormat === 'png' ||
                  selectedFormat === 'jpg' ||
                  selectedFormat === 'gif') && (
                  <div className={`section-card ${isExporting ? 'export-locked' : ''}`}>
                    <div className="section-title">Quality Settings</div>

                    <div className="field-group">
                      <span className="field-label">Resolution Tier</span>
                      <div className="grid-3">
                        {(['720p', '1080p', '4k'] as ResolutionTier[]).map((tier) => {
                          const d = ASPECT_RATIOS[settings.aspectRatio].dimensionsByTier[tier];
                          return (
                            <button
                              key={tier}
                              className={`option-tile ${settings.resolution === tier ? 'active' : ''}`}
                              onClick={() =>
                                setSettings((p) => ({
                                  ...p,
                                  resolution: tier,
                                  // Auto-pick best suited FPS: 60fps default, cap 120fps down on 4K
                                  fps: tier === '4k' && p.fps === 120 ? 60 : p.fps < 60 ? 60 : p.fps,
                                }))
                              }
                            >
                              {tier.toUpperCase()}
                              <span className="option-sub">
                                {d.width}×{d.height}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {(selectedFormat === 'mp4' || selectedFormat === 'webm') && (
                      <>
                        <div className="field-group">
                          <span className="field-label">Compression &amp; File Size (Smart VBR)</span>
                          <div className="grid-3">
                            {(
                              [
                                { id: 'compact', label: 'Compact', sub: 'Smallest & fast' },
                                { id: 'balanced', label: 'Balanced HD', sub: 'Recommended' },
                                { id: 'high', label: 'High Clarity', sub: 'Sharpest' },
                              ] as Array<{ id: CompressionPreset; label: string; sub: string }>
                            ).map((c) => (
                              <button
                                key={c.id}
                                type="button"
                                className={`option-tile ${settings.compression === c.id ? 'active' : ''}`}
                                onClick={() => setSettings((p) => ({ ...p, compression: c.id }))}
                              >
                                {c.label}
                                <span className="option-sub">{c.sub}</span>
                              </button>
                            ))}
                          </div>
                        </div>

                        <div className="field-group">
                          <span className="field-label">Framerate (Auto-matched to resolution)</span>
                          <div className="grid-3">
                            {([30, 60, 120] as const).map((fps) => (
                              <button
                                key={fps}
                                disabled={fps === 120 && settings.resolution === '4k'}
                                className={`option-tile ${settings.fps === fps ? 'active' : ''}`}
                                onClick={() => setSettings((p) => ({ ...p, fps }))}
                              >
                                {fps} FPS
                                <span className="option-sub">
                                  {fps === 30
                                    ? '2× Faster Export'
                                    : fps === 60
                                      ? 'Smooth (Default)'
                                      : settings.resolution === '4k'
                                        ? '720p/1080p'
                                        : 'Ultra-Fluid'}
                                </span>
                              </button>
                            ))}
                          </div>
                          <div style={{ fontSize: 10.5, color: 'var(--text-secondary)', lineHeight: 1.4 }}>
                            Est. file size:{' '}
                            <strong style={{ color: 'var(--accent)' }}>
                              ~
                              {estimateVideoSizeMb(
                                settings.durationSec,
                                settings.resolution,
                                settings.fps,
                                settings.compression,
                                selectedFormat
                              ).toFixed(1)}{' '}
                              MB
                            </strong>{' '}
                            ·{' '}
                            <strong>
                              {Math.round(settings.durationSec * settings.fps).toLocaleString()}
                            </strong>{' '}
                            frames
                            {settings.durationSec * settings.fps > 1800 && (
                              <div style={{ marginTop: 6 }}>
                                <button
                                  type="button"
                                  className="btn btn-sm"
                                  style={{
                                    borderColor: 'rgba(0, 245, 212, 0.5)',
                                    background: 'rgba(0, 245, 212, 0.1)',
                                    color: '#00f5d4',
                                    width: '100%',
                                  }}
                                  onClick={() =>
                                    setSettings((p) => ({
                                      ...p,
                                      fps: 30,
                                      durationSec: Math.min(p.durationSec, 30),
                                      resolution: p.resolution === '4k' ? '1080p' : p.resolution,
                                    }))
                                  }
                                >
                                  ⚡ Switch to Fast Export (30 FPS · ≤30s · ~6× faster)
                                </button>
                              </div>
                            )}
                          </div>
                        </div>
                      </>
                    )}
                  </div>
                )}

                {(selectedFormat === 'mp4' || selectedFormat === 'webm') && (
                  <div className={`section-card ${isExporting ? 'export-locked' : ''}`}>
                    <div className="section-title">
                      <span>Background Audio (Optional)</span>
                      <Music size={13} />
                    </div>
                    {audioTrack ? (
                      <div className="audio-pill">
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {audioTrack.name} ({Math.round(audioTrack.durationSec)}s)
                        </span>
                        <button
                          className="btn btn-ghost btn-sm"
                          onClick={() => setAudioTrack(null)}
                          aria-label="Remove audio"
                        >
                          <X size={13} />
                        </button>
                      </div>
                    ) : (
                      <button
                        className="btn btn-sm"
                        onClick={() => audioInputRef.current?.click()}
                      >
                        <Music size={13} /> Add Local .mp3 / .wav Track
                      </button>
                    )}
                    <input
                      ref={audioInputRef}
                      type="file"
                      accept="audio/*,.mp3,.wav,.m4a"
                      className="hidden-input"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) handleAudioFile(f);
                      }}
                    />
                    <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                      Muxed locally with WebCodecs + automatic 2s fade-out. Never uploaded.
                    </div>
                    {audioError && <div className="notice-box error">{audioError}</div>}
                  </div>
                )}

                <div className={`section-card ${isExporting ? 'export-locked' : ''}`}>
                  <div className="section-title">Output File Name</div>
                  <div className="field-group">
                    <input
                      type="text"
                      className="text-input"
                      maxLength={64}
                      placeholder={`timeline-reel-${isDemo ? 'demo' : 'timeline'}-${formatYearsLabel(settings.selectedYears, '-').replace(/,\s*/g, '-')}-${settings.aspectRatio.replace(':', 'x')}`}
                      value={settings.exportFileName}
                      onChange={(e) =>
                        setSettings((p) => ({ ...p, exportFileName: e.target.value }))
                      }
                      aria-label="Output export file name"
                    />
                    <div style={{ fontSize: 10, color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
                      Downloads as:{' '}
                      {(settings.exportFileName.trim()
                        ? settings.exportFileName
                            .trim()
                            .replace(/\.[a-z0-9]{2,7}$/i, '')
                            .replace(/[<>:"/\\|?*\x00-\x1f]/g, '')
                            .replace(/\s+/g, '-')
                        : `timeline-reel-${isDemo ? 'demo' : 'timeline'}-${formatYearsLabel(settings.selectedYears, '-').replace(/,\s*/g, '-')}-${settings.aspectRatio.replace(':', 'x')}`)}
                      .{selectedFormat}
                    </div>
                  </div>
                </div>

                <div className="section-card">
                  {!isExporting ? (
                    <button
                      className="btn btn-primary"
                      style={{ width: '100%', padding: '12px 16px', fontSize: 13 }}
                      onClick={handleStartExport}
                      disabled={activeTrips.length === 0}
                    >
                      <Download size={16} /> Export {selectedFormat.toUpperCase()} Locally
                    </button>
                  ) : (
                    <>
                      <div className="field-row">
                        <span className="field-label">
                          {exportProgress?.detail ?? 'Exporting…'}
                        </span>
                        <span className="field-value">{exportProgress?.progress ?? 0}%</span>
                      </div>
                      <div className="progress-track">
                        <div
                          className="progress-fill"
                          style={{ width: `${exportProgress?.progress ?? 0}%` }}
                        />
                      </div>
                      <button className="btn btn-danger btn-sm" onClick={handleCancelExport}>
                        <X size={13} /> Cancel Export
                      </button>
                    </>
                  )}

                  {exportError && <div className="notice-box error">{exportError}</div>}

                  {exportResult && (
                    <div className="notice-box success">
                      <strong>Downloaded {exportResult.fileName}</strong> (
                      {formatBytes(exportResult.fileSizeBytes)}) via{' '}
                      <code>{exportResult.engine}</code>.
                    </div>
                  )}

                  {exportResult?.usedWebmFallback && (
                    <div className="notice-box warn">
                      Your browser&apos;s WebCodecs H.264 encoder wasn&apos;t available, so we
                      exported a crisp <code>.webm</code> file instead. You can upload it directly
                      to YouTube or convert to MP4 locally with HandBrake / FFmpeg.
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </aside>
      </main>

      <PrivacyModal open={showPrivacyModal} onClose={() => setShowPrivacyModal(false)} />
      <ExportGuideModal open={showGuideModal} onClose={() => setShowGuideModal(false)} />

      {toast && (
        <div className="toast-container" role="status" aria-live="polite">
          <div className={`toast ${toast.kind}`}>
            <span>{toast.text}</span>
            <button
              type="button"
              style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', color: 'inherit', display: 'grid' }}
              onClick={() => setToast(null)}
              aria-label="Dismiss notification"
            >
              <X size={13} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
