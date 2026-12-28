import {
  getTripColor,
  interpolateHex,
  MAP_STYLES,
  TRANSPORT_MODE_COLORS,
  TRANSPORT_MODE_LABELS,
} from '../config/styles';
import type {
  ActivityKind,
  LandmarkCardData,
  ReelSettings,
  Trip,
  YearSummaryStats,
} from '../types/timeline';
import {
  computeTripsWorldBounds,
  computeWorldBounds,
  fitBoundsToCamera,
  formatKm,
  formatMonthDay,
  formatYearsLabel,
  haversineKm,
  latLngToWorld,
} from '../utils/geo';
import { computeYearSummary } from '../utils/privacy';
import { LandmarkService } from './landmarkService';
import { PlaceNameService } from './placeNameService';
import { TileEngine } from './tileEngine';

export interface TripScheduleEntry {
  trip: Trip;
  index: number;
  startFrac: number; // 0..travelEndFrac
  endFrac: number;
  color: string;
}

export interface TimelinePlan {
  entries: TripScheduleEntry[];
  travelEndFrac: number;
  overviewEndFrac: number;
  overviewCamera: { x: number; y: number; zoom: number };
  summary: YearSummaryStats;
  totalKm: number;
}

export interface FrameState {
  progress: number; // 0..1
  camera: { x: number; y: number; zoom: number };
  activeEntryIndex: number;
  activeTripProgress: number; // 0..1
  cumulativeKm: number;
  currentDateMs: number;
  currentTripNumber: number;
  inZoomOut: boolean;
  outroAlpha: number; // 0..1 for final stats card
  activeActivity: ActivityKind;
  /** True only when Timeline JSON explicitly named the mode (or user set it manually) */
  activeHasMode: boolean;
}

function easeInOutSine(t: number): number {
  return -(Math.cos(Math.PI * t) - 1) / 2;
}

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

function resolveTripColor(
  trip: Trip,
  index: number,
  total: number,
  settings: ReelSettings
): string {
  if (settings.colorMode === 'transport-mode') {
    return TRANSPORT_MODE_COLORS[trip.activity] ?? '#00f5d4';
  }
  if (settings.colorMode === 'gradient') {
    const t = total > 1 ? index / (total - 1) : 0;
    return interpolateHex(settings.gradientStart, settings.gradientEnd, t);
  }
  return getTripColor(settings.palette, trip.colorIndex);
}

/** Adaptive safe area margins for each aspect ratio so routes never hide behind HUD */
function getSafeRect(width: number, height: number, aspectRatio: ReelSettings['aspectRatio']) {
  if (aspectRatio === '9:16') {
    return {
      left: width * 0.08,
      right: width * 0.14, // Reels right icons
      top: height * 0.16,
      bottom: height * 0.27, // Reels caption + HUD
    };
  }
  if (aspectRatio === '4:5') {
    return {
      left: width * 0.08,
      right: width * 0.08,
      top: height * 0.14,
      bottom: height * 0.2,
    };
  }
  if (aspectRatio === '1:1') {
    return {
      left: width * 0.08,
      right: width * 0.08,
      top: height * 0.15,
      bottom: height * 0.2,
    };
  }
  if (aspectRatio === '21:9') {
    return {
      left: width * 0.07,
      right: width * 0.07,
      top: height * 0.16,
      bottom: height * 0.18,
    };
  }
  // 16:9 widescreen
  return {
    left: width * 0.07,
    right: width * 0.07,
    top: height * 0.16,
    bottom: height * 0.18,
  };
}

export function buildTimelinePlan(
  trips: Trip[],
  width: number,
  height: number,
  settings: ReelSettings
): TimelinePlan {
  const safe = getSafeRect(width, height, settings.aspectRatio);
  const safeW = Math.max(200, width - safe.left - safe.right);
  const safeH = Math.max(200, height - safe.top - safe.bottom);

  const summary = computeYearSummary(trips, settings.selectedYears[0] ?? new Date().getFullYear());

  // Outlier-resistant bounds: use 5th–95th percentile when enough points exist
  // so a stray GPS spike or rare intercontinental flight doesn't zoom the whole year out to space!
  let overviewBounds = computeTripsWorldBounds(trips);
  if (trips.length >= 5) {
    const xs: number[] = [];
    const ys: number[] = [];
    for (const t of trips) {
      for (const p of t.points) {
        const w = latLngToWorld(p.lat, p.lng);
        xs.push(w.x);
        ys.push(w.y);
      }
    }
    if (xs.length >= 20) {
      xs.sort((a, b) => a - b);
      ys.sort((a, b) => a - b);
      const lo = Math.floor(xs.length * 0.04);
      const hi = Math.min(xs.length - 1, Math.ceil(xs.length * 0.96));
      overviewBounds = { minX: xs[lo], maxX: xs[hi], minY: ys[lo], maxY: ys[hi] };
    }
  }

  // Clamp zoom to keep labels crisp, and avoid sub-pixel rounding jitter during smooth pan
  const effectivePad = settings.aspectRatio === '9:16' ? 0.04 : 0.035;
  const padX = Math.max((overviewBounds.maxX - overviewBounds.minX) * effectivePad, 0.00045);
  const padY = Math.max((overviewBounds.maxY - overviewBounds.minY) * effectivePad, 0.00045);
  const paddedBounds = {
    minX: overviewBounds.minX - padX,
    maxX: overviewBounds.maxX + padX,
    minY: overviewBounds.minY - padY,
    maxY: overviewBounds.maxY + padY,
  };
  const overviewCamera = fitBoundsToCamera(paddedBounds, safeW, safeH, 4.2, 15.0);

  // Reserve ~2.5s at end for zoom-out + optional stats outro card
  const outroDurSec = settings.showOutroCard ? 3.2 : 2.3;
  const outroFrac = Math.min(0.26, Math.max(0.08, outroDurSec / Math.max(10, settings.durationSec)));
  const travelEndFrac = 1 - outroFrac;
  const overviewEndFrac = settings.showOutroCard ? 1 - outroFrac * 0.56 : 1;

  if (trips.length === 0) {
    return {
      entries: [],
      travelEndFrac,
      overviewEndFrac,
      overviewCamera,
      summary,
      totalKm: 0,
    };
  }

  // Smooth balanced trip weights so short trips never flash by in a split second!
  const weights = trips.map((t) => Math.max(0.85, Math.min(2.2, Math.sqrt(Math.max(1, t.distanceKm)) / 14)));
  const weightSum = weights.reduce((a, b) => a + b, 0) || 1;

  let cursor = 0;
  const entries: TripScheduleEntry[] = trips.map((trip, i) => {
    const share = (weights[i] / weightSum) * travelEndFrac;
    const startFrac = cursor;
    const endFrac = i === trips.length - 1 ? travelEndFrac : cursor + share;
    cursor = endFrac;
    return {
      trip,
      index: i,
      startFrac,
      endFrac,
      color: resolveTripColor(trip, i, trips.length, settings),
    };
  });

  return {
    entries,
    travelEndFrac,
    overviewEndFrac,
    overviewCamera,
    summary,
    totalKm: summary.totalKm,
  };
}

/** Sample a point along a trip at fractional progress [0, 1] by distance */
function sampleTripAtProgress(
  trip: Trip,
  frac: number
): { lat: number; lng: number; distKm: number; time: number; segIndex: number } {
  const clamped = Math.max(0, Math.min(1, frac));
  const total = trip.distanceKm;
  if (trip.points.length === 0) {
    return { lat: 0, lng: 0, distKm: 0, time: trip.startTime, segIndex: 0 };
  }
  if (trip.points.length === 1 || total <= 0) {
    const p = trip.points[0];
    return { lat: p.lat, lng: p.lng, distKm: 0, time: p.time, segIndex: 0 };
  }
  const targetDist = clamped * total;
  const cum = trip.cumDistKm;

  let idx = 0;
  while (idx < cum.length - 2 && cum[idx + 1] < targetDist) {
    idx++;
  }
  const d0 = cum[idx];
  const d1 = cum[idx + 1];
  const segT = d1 > d0 ? (targetDist - d0) / (d1 - d0) : 0;
  const p0 = trip.points[idx];
  const p1 = trip.points[idx + 1];

  return {
    lat: p0.lat + (p1.lat - p0.lat) * segT,
    lng: p0.lng + (p1.lng - p0.lng) * segT,
    distKm: targetDist,
    time: p0.time + (p1.time - p0.time) * segT,
    segIndex: idx,
  };
}

function getTripFocusCamera(
  trip: Trip,
  width: number,
  height: number,
  aspectRatio: ReelSettings['aspectRatio'],
  zoomBoost = 1.1
): { x: number; y: number; zoom: number } {
  const safe = getSafeRect(width, height, aspectRatio);
  const safeW = Math.max(200, width - safe.left - safe.right);
  const safeH = Math.max(200, height - safe.top - safe.bottom);
  const bounds = computeWorldBounds(trip.points);
  const padX = Math.max((bounds.maxX - bounds.minX) * 0.06, 0.0003);
  const padY = Math.max((bounds.maxY - bounds.minY) * 0.06, 0.0003);
  const cam = fitBoundsToCamera(
    {
      minX: bounds.minX - padX,
      maxX: bounds.maxX + padX,
      minY: bounds.minY - padY,
      maxY: bounds.maxY + padY,
    },
    safeW,
    safeH,
    5.5,
    16.0
  );
  return { ...cam, zoom: Math.max(4.0, Math.min(16.0, cam.zoom + zoomBoost)) };
}

export function evaluateFrameState(
  plan: TimelinePlan,
  progress: number,
  width: number,
  height: number,
  settings: ReelSettings
): FrameState {
  const p = Math.max(0, Math.min(1, progress));
  const { entries, travelEndFrac, overviewEndFrac, overviewCamera } = plan;

  if (entries.length === 0) {
    return {
      progress: p,
      camera: overviewCamera,
      activeEntryIndex: -1,
      activeTripProgress: 0,
      cumulativeKm: 0,
      currentDateMs: Date.UTC(settings.selectedYears[0] ?? new Date().getFullYear(), 0, 1),
      currentTripNumber: 0,
      inZoomOut: false,
      outroAlpha: 0,
      activeActivity: 'TRIP',
      activeHasMode: false,
    };
  }

  // Outro stats card fade-in
  let outroAlpha = 0;
  if (settings.showOutroCard && p > overviewEndFrac) {
    const t = Math.min(1, (p - overviewEndFrac) / Math.max(0.01, (1 - overviewEndFrac) * 0.35));
    outroAlpha = easeOutCubic(t);
  }

  // In final zoom-out finale
  if (p >= travelEndFrac) {
    const zoomOutSpan = Math.max(0.01, (settings.showOutroCard ? overviewEndFrac : 1) - travelEndFrac);
    const zT = Math.min(1, (p - travelEndFrac) / zoomOutSpan);
    const eased = easeOutCubic(zT);

    const lastEntry = entries[entries.length - 1];
    const startCam =
      settings.cameraMode === 'overview'
        ? overviewCamera
        : getTripFocusCamera(lastEntry.trip, width, height, settings.aspectRatio, settings.zoomBoost);

    return {
      progress: p,
      camera: {
        x: startCam.x + (overviewCamera.x - startCam.x) * eased,
        y: startCam.y + (overviewCamera.y - startCam.y) * eased,
        zoom: startCam.zoom + (overviewCamera.zoom - startCam.zoom) * eased,
      },
      activeEntryIndex: entries.length - 1,
      activeTripProgress: 1,
      cumulativeKm: plan.totalKm,
      currentDateMs: lastEntry.trip.endTime,
      currentTripNumber: entries.length,
      inZoomOut: true,
      outroAlpha,
      activeActivity: lastEntry.trip.activity,
      activeHasMode: Boolean(lastEntry.trip.hasExplicitMode && lastEntry.trip.activity !== 'TRIP'),
    };
  }

  // Find active trip entry
  let activeIdx = entries.findIndex((e) => p >= e.startFrac && p <= e.endFrac);
  if (activeIdx === -1) activeIdx = entries.length - 1;
  const entry = entries[activeIdx];
  const localFrac = Math.max(0, Math.min(1, (p - entry.startFrac) / Math.max(1e-5, entry.endFrac - entry.startFrac)));

  let completedKm = 0;
  for (let i = 0; i < activeIdx; i++) {
    completedKm += entries[i].trip.distanceKm;
  }
  const sampled = sampleTripAtProgress(entry.trip, localFrac);

  let camera = overviewCamera;
  if (settings.cameraMode === 'follow') {
    const computeBlendedCam = (idx: number, frac: number) => {
      const e = entries[idx];
      const base = getTripFocusCamera(e.trip, width, height, settings.aspectRatio, settings.zoomBoost);
      const pt = sampleTripAtProgress(e.trip, frac);
      const lw = latLngToWorld(pt.lat, pt.lng);
      return {
        x: base.x * 0.58 + lw.x * 0.42,
        y: base.y * 0.58 + lw.y * 0.42,
        zoom: base.zoom,
      };
    };

    const targetCam = computeBlendedCam(activeIdx, localFrac);
    if (activeIdx > 0) {
      // Blend directly from the PREVIOUS trip's EXACT final camera -> ZERO teleport jump!
      const prevEndCam = computeBlendedCam(activeIdx - 1, 1);
      const blendWindow = 0.36;
      const blend = Math.min(1, localFrac / blendWindow);
      const eased = easeInOutSine(blend);
      camera = {
        x: prevEndCam.x + (targetCam.x - prevEndCam.x) * eased,
        y: prevEndCam.y + (targetCam.y - prevEndCam.y) * eased,
        zoom: prevEndCam.zoom + (targetCam.zoom - prevEndCam.zoom) * eased,
      };
    } else {
      const blend = Math.min(1, localFrac / 0.28);
      const eased = easeInOutSine(blend);
      camera = {
        x: overviewCamera.x + (targetCam.x - overviewCamera.x) * eased,
        y: overviewCamera.y + (targetCam.y - overviewCamera.y) * eased,
        zoom: overviewCamera.zoom + (targetCam.zoom - overviewCamera.zoom) * eased,
      };
    }
  }

  return {
    progress: p,
    camera,
    activeEntryIndex: activeIdx,
    activeTripProgress: localFrac,
    cumulativeKm: completedKm + sampled.distKm,
    currentDateMs: sampled.time,
    currentTripNumber: activeIdx + 1,
    inZoomOut: false,
    outroAlpha: 0,
    activeActivity: entry.trip.activity,
    activeHasMode: Boolean(entry.trip.hasExplicitMode && entry.trip.activity !== 'TRIP'),
  };
}

/** Collect representative camera positions for smooth pre-export tile prefetching */
export function getPrefetchCameras(
  plan: TimelinePlan,
  width: number,
  height: number,
  settings: ReelSettings
): Array<{ x: number; y: number; zoom: number }> {
  const cams: Array<{ x: number; y: number; zoom: number }> = [plan.overviewCamera];
  if (settings.cameraMode === 'follow') {
    const step = Math.max(1, Math.floor(plan.entries.length / 8));
    for (let i = 0; i < plan.entries.length; i += step) {
      cams.push(getTripFocusCamera(plan.entries[i].trip, width, height, settings.aspectRatio, settings.zoomBoost));
    }
  }
  return cams;
}

function worldToScreen(
  wx: number,
  wy: number,
  cam: { x: number; y: number; zoom: number },
  width: number,
  height: number
): { sx: number; sy: number } {
  const worldPx = 256 * Math.pow(2, cam.zoom);
  return {
    sx: (wx - cam.x) * worldPx + width / 2,
    sy: (wy - cam.y) * worldPx + height / 2,
  };
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function drawPolyline(
  ctx: CanvasRenderingContext2D,
  points: Array<{ sx: number; sy: number }>,
  color: string,
  baseWidth: number,
  alpha: number,
  showGlow: boolean,
  isFlight: boolean
) {
  if (points.length < 2) return;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  const trace = () => {
    ctx.beginPath();
    ctx.moveTo(points[0].sx, points[0].sy);
    for (let i = 1; i < points.length; i++) {
      ctx.lineTo(points[i].sx, points[i].sy);
    }
  };

  if (isFlight) {
    ctx.setLineDash([baseWidth * 2.6, baseWidth * 2.0]);
  }

  // Crisp contrast casing underneath route so paths stay super visible on Satellite & Light maps
  ctx.globalAlpha = alpha * 0.65;
  ctx.strokeStyle = 'rgba(4, 7, 14, 0.85)';
  ctx.lineWidth = baseWidth * 1.95;
  trace();
  ctx.stroke();

  if (showGlow) {
    // Fast layered neon bloom (zero expensive CPU shadowBlur — ~6× faster export!)
    ctx.globalAlpha = alpha * 0.14;
    ctx.strokeStyle = color;
    ctx.lineWidth = baseWidth * 5.2;
    trace();
    ctx.stroke();

    ctx.globalAlpha = alpha * 0.28;
    ctx.lineWidth = baseWidth * 3.1;
    trace();
    ctx.stroke();

    ctx.globalAlpha = alpha * 0.52;
    ctx.lineWidth = baseWidth * 1.9;
    trace();
    ctx.stroke();
  }

  // Crisp colored stroke
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = color;
  ctx.lineWidth = baseWidth;
  trace();
  ctx.stroke();

  // Bright inner core for vibrant glow feel
  ctx.setLineDash([]);
  ctx.globalAlpha = alpha * (showGlow ? 0.72 : 0.35);
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = Math.max(1, baseWidth * 0.34);
  trace();
  ctx.stroke();

  ctx.restore();
}

function drawLeadingMarker(
  ctx: CanvasRenderingContext2D,
  sx: number,
  sy: number,
  color: string,
  scaleUnit: number,
  elapsedSec: number,
  activity: ActivityKind
) {
  const pulse = (elapsedSec * 1.9) % 1;
  const outerR = scaleUnit * (11 + pulse * 24);
  const outerAlpha = (1 - pulse) * 0.65;

  ctx.save();
  // Expanding pulse ring
  ctx.beginPath();
  ctx.arc(sx, sy, outerR, 0, Math.PI * 2);
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(1.5, scaleUnit * 2.4);
  ctx.globalAlpha = outerAlpha;
  ctx.stroke();

  // Soft radial glow
  const grad = ctx.createRadialGradient(sx, sy, 0, sx, sy, scaleUnit * 20);
  grad.addColorStop(0, color);
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.globalAlpha = 0.65;
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(sx, sy, scaleUnit * 20, 0, Math.PI * 2);
  ctx.fill();

  // Crisp badge dot
  ctx.globalAlpha = 1;
  ctx.beginPath();
  ctx.arc(sx, sy, Math.max(4, scaleUnit * 8.5), 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.lineWidth = Math.max(1.5, scaleUnit * 2.5);
  ctx.strokeStyle = '#ffffff';
  ctx.stroke();

  // Inner plane/dot accent
  if (activity === 'FLIGHT') {
    ctx.beginPath();
    ctx.arc(sx, sy, Math.max(2, scaleUnit * 3), 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
  }
  ctx.restore();
}

function drawHomeMaskIndicator(
  ctx: CanvasRenderingContext2D,
  settings: ReelSettings,
  cam: { x: number; y: number; zoom: number },
  width: number,
  height: number,
  scaleUnit: number
) {
  const { homeMask } = settings;
  if (!homeMask.enabled || !homeMask.center || homeMask.radiusKm <= 0) return;

  const centerWorld = latLngToWorld(homeMask.center.lat, homeMask.center.lng);
  const centerScreen = worldToScreen(centerWorld.x, centerWorld.y, cam, width, height);

  // Convert radiusKm to approximate screen pixels at this latitude & zoom
  const metersPerPx =
    (156543.03392 * Math.cos((homeMask.center.lat * Math.PI) / 180)) / Math.pow(2, cam.zoom);
  const rawPx = (homeMask.radiusKm * 1000) / Math.max(1, metersPerPx);
  const radiusPx = Math.max(scaleUnit * 12, rawPx);

  ctx.save();
  ctx.beginPath();
  ctx.arc(centerScreen.sx, centerScreen.sy, radiusPx, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(244, 63, 94, 0.14)';
  ctx.fill();
  ctx.setLineDash([scaleUnit * 6, scaleUnit * 5]);
  ctx.strokeStyle = 'rgba(251, 113, 133, 0.72)';
  ctx.lineWidth = Math.max(1.5, scaleUnit * 2);
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.font = `700 ${Math.round(scaleUnit * 12)}px system-ui, -apple-system, sans-serif`;
  ctx.fillStyle = '#fda4af';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(`PRIVACY MASK · ${homeMask.radiusKm} KM`, centerScreen.sx, centerScreen.sy - radiusPx - scaleUnit * 12);
  ctx.restore();
}

function drawSafeZoneGuide(ctx: CanvasRenderingContext2D, width: number, height: number) {
  ctx.save();
  ctx.strokeStyle = 'rgba(250, 204, 21, 0.45)';
  ctx.fillStyle = 'rgba(250, 204, 21, 0.08)';
  ctx.lineWidth = 2;
  ctx.setLineDash([10, 8]);

  // Top safe area (status + Reels header)
  const topH = height * 0.08;
  ctx.fillRect(0, 0, width, topH);
  ctx.strokeRect(0, 0, width, topH);

  // Right UI buttons zone
  const rightW = width * 0.13;
  const rightTop = height * 0.42;
  const rightH = height * 0.44;
  ctx.fillRect(width - rightW, rightTop, rightW, rightH);
  ctx.strokeRect(width - rightW, rightTop, rightW, rightH);

  // Bottom caption & progress bar zone
  const bottomH = height * 0.17;
  ctx.fillRect(0, height - bottomH, width, bottomH);
  ctx.strokeRect(0, height - bottomH, width, bottomH);

  ctx.setLineDash([]);
  ctx.font = `700 ${Math.round(width * 0.022)}px system-ui, -apple-system, sans-serif`;
  ctx.fillStyle = 'rgba(250, 204, 21, 0.85)';
  ctx.textAlign = 'center';
  ctx.fillText('REELS / SHORTS SAFE-ZONE PREVIEW (HIDDEN ON EXPORT)', width / 2, topH + width * 0.032);
  ctx.restore();
}

function drawModeIcon(
  ctx: CanvasRenderingContext2D,
  activity: ActivityKind,
  cx: number,
  cy: number,
  r: number,
  color: string
) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = Math.max(1.5, r * 0.22);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (activity === 'FLIGHT') {
    // Crisp tilted airplane vector
    ctx.rotate(-0.45);
    ctx.beginPath();
    ctx.moveTo(-r * 0.95, 0);
    ctx.lineTo(r * 0.95, 0);
    ctx.moveTo(-r * 0.05, 0);
    ctx.lineTo(-r * 0.45, -r * 0.78);
    ctx.lineTo(-r * 0.15, -r * 0.78);
    ctx.lineTo(r * 0.35, 0);
    ctx.moveTo(-r * 0.05, 0);
    ctx.lineTo(-r * 0.45, r * 0.78);
    ctx.lineTo(-r * 0.15, r * 0.78);
    ctx.lineTo(r * 0.35, 0);
    ctx.moveTo(-r * 0.65, 0);
    ctx.lineTo(-r * 0.95, -r * 0.42);
    ctx.moveTo(-r * 0.65, 0);
    ctx.lineTo(-r * 0.95, r * 0.42);
    ctx.stroke();
  } else if (activity === 'TRAIN') {
    // Front train silhouette
    roundRectPath(ctx, -r * 0.58, -r * 0.78, r * 1.16, r * 1.25, r * 0.28);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(-r * 0.35, -r * 0.22);
    ctx.lineTo(r * 0.35, -r * 0.22);
    ctx.moveTo(-r * 0.38, r * 0.47);
    ctx.lineTo(-r * 0.6, r * 0.82);
    ctx.moveTo(r * 0.38, r * 0.47);
    ctx.lineTo(r * 0.6, r * 0.82);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(-r * 0.24, r * 0.18, r * 0.12, 0, Math.PI * 2);
    ctx.arc(r * 0.24, r * 0.18, r * 0.12, 0, Math.PI * 2);
    ctx.fill();
  } else if (activity === 'DRIVE' || activity === 'TRANSIT') {
    // Car silhouette
    ctx.beginPath();
    ctx.moveTo(-r * 0.82, r * 0.25);
    ctx.lineTo(-r * 0.6, -r * 0.38);
    ctx.lineTo(r * 0.48, -r * 0.38);
    ctx.lineTo(r * 0.82, r * 0.1);
    ctx.lineTo(r * 0.82, r * 0.45);
    ctx.lineTo(-r * 0.82, r * 0.45);
    ctx.closePath();
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(-r * 0.44, r * 0.52, r * 0.18, 0, Math.PI * 2);
    ctx.arc(r * 0.44, r * 0.52, r * 0.18, 0, Math.PI * 2);
    ctx.fill();
  } else if (activity === 'CYCLE' || activity === 'MOTORCYCLE') {
    // Two wheels + frame
    ctx.beginPath();
    ctx.arc(-r * 0.5, r * 0.32, r * 0.34, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(r * 0.5, r * 0.32, r * 0.34, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(-r * 0.5, r * 0.32);
    ctx.lineTo(0, -r * 0.22);
    ctx.lineTo(r * 0.5, r * 0.32);
    ctx.moveTo(0, -r * 0.22);
    ctx.lineTo(r * 0.32, -r * 0.55);
    ctx.stroke();
  } else if (activity === 'WALK') {
    // Walking person icon
    ctx.beginPath();
    ctx.arc(0, -r * 0.55, r * 0.22, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(0, -r * 0.28);
    ctx.lineTo(0, r * 0.25);
    ctx.moveTo(-r * 0.42, r * 0.05);
    ctx.lineTo(0, -r * 0.18);
    ctx.lineTo(r * 0.42, r * 0.12);
    ctx.moveTo(0, r * 0.25);
    ctx.lineTo(-r * 0.38, r * 0.8);
    ctx.moveTo(0, r * 0.25);
    ctx.lineTo(r * 0.38, r * 0.8);
    ctx.stroke();
  } else {
    // Compass / ferry / general journey dot ring
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.72, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(-r * 0.22, r * 0.22);
    ctx.lineTo(r * 0.32, -r * 0.32);
    ctx.lineTo(r * 0.12, r * 0.12);
    ctx.closePath();
    ctx.fill();
  }

  ctx.restore();
}

interface TimelineStopRow {
  name: string;
  color: string;
  isCurrent: boolean;
}

/**
 * Build chronological sequence of visited places INCLUDING return visits
 * (e.g. Location 1 -> Location 2 -> Location 1 -> Location 3 -> Location 1).
 * Only collapses immediately consecutive identical entries (A, A -> A).
 */
function buildVisitedTimelineRows(
  plan: TimelinePlan,
  state: FrameState,
  placeNameService?: PlaceNameService
): TimelineStopRow[] {
  const rows: TimelineStopRow[] = [];
  if (plan.entries.length === 0 || state.activeEntryIndex < 0) return rows;

  const lastIdx = state.inZoomOut ? plan.entries.length - 1 : state.activeEntryIndex;

  const pushPlace = (name: string, color: string, isCurrent: boolean) => {
    const clean = name.trim();
    if (!clean) return;
    const prev = rows[rows.length - 1];
    if (prev && prev.name.toLowerCase() === clean.toLowerCase()) {
      prev.isCurrent = isCurrent;
      prev.color = color;
      return;
    }
    rows.push({ name: clean, color, isCurrent });
  };

  for (let i = 0; i <= lastIdx; i++) {
    const entry = plan.entries[i];
    const trip = entry.trip;
    const isActiveTrip = !state.inZoomOut && i === state.activeEntryIndex;

    let startName = '';
    let endName = '';

    if (trip.label && trip.label.includes('→')) {
      const parts = trip.label.split('→');
      startName = parts[0]?.trim() ?? '';
      endName = parts[parts.length - 1]?.trim() ?? '';
    } else if (placeNameService && trip.points.length > 0) {
      startName = placeNameService.getCachedPoint(trip.points[0].lat, trip.points[0].lng)?.name ?? '';
      endName =
        placeNameService.getCachedPoint(
          trip.points[trip.points.length - 1].lat,
          trip.points[trip.points.length - 1].lng
        )?.name ?? '';
    }

    if (!startName && !endName) {
      // Never show generic placeholders like "STOP 1", "STOP 2" — only show real place names!
      if (trip.label) {
        pushPlace(trip.label, entry.color, isActiveTrip);
      }
      continue;
    }

    if (startName) {
      pushPlace(startName, entry.color, isActiveTrip && state.activeTripProgress < 0.45);
    }
    // Show destination as the active dot crosses 30% of the leg (or always for completed legs)
    if (endName && (!isActiveTrip || state.activeTripProgress >= 0.3)) {
      pushPlace(endName, entry.color, isActiveTrip && state.activeTripProgress >= 0.3);
    }
  }

  return rows;
}

function drawVisitedTimelinePanel(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  settings: ReelSettings,
  plan: TimelinePlan,
  state: FrameState,
  placeNameService?: PlaceNameService
) {
  const rows = buildVisitedTimelineRows(plan, state, placeNameService);
  if (rows.length === 0) return;

  const style = MAP_STYLES[settings.mapStyle];
  const scale = Math.min(width, height) / 1080;
  const isVertical = settings.aspectRatio === '9:16';

  // Keep compact & sleek on the left edge between Year badge and bottom HUD card
  const maxVisible = isVertical ? 9 : 7;
  const visible = rows.slice(-maxVisible);
  const hasMoreAbove = rows.length > maxVisible;

  const padX = isVertical ? Math.round(width * 0.058) : Math.round(width * 0.038);
  const topY = isVertical ? Math.round(height * 0.086) + scale * 144 : Math.round(height * 0.052) + scale * 120;
  const rowH = scale * (isVertical ? 42 : 34);
  const headerH = scale * (isVertical ? 34 : 28);
  const panelW = Math.round(scale * (isVertical ? 300 : 258));
  const panelH = headerH + visible.length * rowH + scale * 16;

  // Never collide with the bottom HUD card
  const maxAllowedBottom = isVertical ? height * 0.66 : height * 0.72;
  if (topY + panelH > maxAllowedBottom) return;

  const cardBg = style.isDark ? 'rgba(9, 13, 22, 0.78)' : 'rgba(255, 255, 255, 0.86)';
  const cardBorder = style.isDark ? 'rgba(255, 255, 255, 0.14)' : 'rgba(15, 23, 42, 0.14)';
  const textPrimary = style.isDark ? '#f8fafc' : '#0f172a';
  const textMuted = style.isDark ? 'rgba(203, 213, 225, 0.72)' : 'rgba(51, 65, 85, 0.76)';

  ctx.save();
  roundRectPath(ctx, padX, topY, panelW, panelH, scale * 18);
  ctx.fillStyle = cardBg;
  ctx.fill();
  ctx.strokeStyle = cardBorder;
  ctx.lineWidth = Math.max(1, scale * 1.6);
  ctx.stroke();

  // Header
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#00f5d4';
  ctx.font = `800 ${Math.round(scale * (isVertical ? 16 : 13.5))}px system-ui, -apple-system, sans-serif`;
  ctx.fillText(
    hasMoreAbove ? `TIMELINE · ${rows.length} STOPS` : 'PLACES TIMELINE',
    padX + scale * 18,
    topY + headerH * 0.55
  );

  // Connecting vertical rail line
  const dotX = padX + scale * 26;
  const firstY = topY + headerH + rowH * 0.5;
  const lastY = firstY + (visible.length - 1) * rowH;
  if (visible.length >= 2) {
    ctx.strokeStyle = style.isDark ? 'rgba(255,255,255,0.22)' : 'rgba(15,23,42,0.22)';
    ctx.lineWidth = Math.max(1.5, scale * 2.2);
    ctx.beginPath();
    ctx.moveTo(dotX, firstY);
    ctx.lineTo(dotX, lastY);
    ctx.stroke();
  }

  visible.forEach((row, idx) => {
    const cy = firstY + idx * rowH;
    // Glow ring on current active stop
    if (row.isCurrent) {
      ctx.beginPath();
      ctx.arc(dotX, cy, scale * 10, 0, Math.PI * 2);
      ctx.fillStyle = row.color;
      ctx.globalAlpha = 0.28;
      ctx.fill();
      ctx.globalAlpha = 1;
    }

    ctx.beginPath();
    ctx.arc(dotX, cy, scale * (row.isCurrent ? 6.2 : 4.6), 0, Math.PI * 2);
    ctx.fillStyle = row.color;
    ctx.fill();
    if (row.isCurrent) {
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = Math.max(1.2, scale * 1.8);
      ctx.stroke();
    }

    ctx.fillStyle = row.isCurrent ? textPrimary : textMuted;
    ctx.font = `${row.isCurrent ? '800' : '600'} ${Math.round(scale * (isVertical ? 20 : 16))}px system-ui, -apple-system, sans-serif`;
    ctx.fillText(row.name.toUpperCase(), dotX + scale * 18, cy + 0.5, panelW - scale * 58);
  });

  ctx.restore();
}

function drawHud(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  settings: ReelSettings,
  plan: TimelinePlan,
  state: FrameState,
  isDemo: boolean,
  activePlaceText?: string | null
) {
  const style = MAP_STYLES[settings.mapStyle];
  const minDim = Math.min(width, height);
  const scale = minDim / 1080; // Normalized design unit!
  const isVertical = settings.aspectRatio === '9:16';

  const padX = isVertical ? Math.round(width * 0.058) : Math.round(width * 0.038);
  const topY = isVertical ? Math.round(height * 0.086) : Math.round(height * 0.052);
  const bottomAnchorY = isVertical ? Math.round(height * 0.815) : Math.round(height * 0.945);

  const cardBg = style.isDark ? 'rgba(9, 13, 22, 0.72)' : 'rgba(255, 255, 255, 0.82)';
  const cardBorder = style.isDark ? 'rgba(255, 255, 255, 0.14)' : 'rgba(15, 23, 42, 0.14)';
  const textPrimary = style.isDark ? '#f8fafc' : '#0f172a';
  const textMuted = style.isDark ? 'rgba(226, 232, 240, 0.72)' : 'rgba(15, 23, 42, 0.65)';
  const accentColor =
    state.activeEntryIndex >= 0 && plan.entries[state.activeEntryIndex]
      ? plan.entries[state.activeEntryIndex].color
      : '#00f5d4';

  ctx.save();

  // --- TOP-LEFT: Year Title Pill (Bold & Easy to Read) ---
  const titleFontSize = Math.round(scale * (isVertical ? 68 : 54));
  const eyebrowSize = Math.round(scale * (isVertical ? 24 : 19));
  ctx.font = `800 ${titleFontSize}px system-ui, -apple-system, 'Segoe UI', sans-serif`;
  const yearText = formatYearsLabel(settings.selectedYears);

  ctx.font = `800 ${eyebrowSize}px system-ui, -apple-system, 'Segoe UI', sans-serif`;
  const trimmedCustom = settings.customTitle.trim();
  const eyebrowText = trimmedCustom
    ? trimmedCustom.toUpperCase().slice(0, 32)
    : isDemo
      ? 'DEMO · FICTIONAL ROUTE'
      : 'TIMELINE REEL';
  const eyebrowW = ctx.measureText(eyebrowText).width;
  const headerCardW = Math.max(scale * (isVertical ? 260 : 240), eyebrowW + scale * 58);
  const headerCardH = scale * (isVertical ? 126 : 104);

  roundRectPath(ctx, padX, topY, headerCardW, headerCardH, scale * 24);
  ctx.fillStyle = cardBg;
  ctx.fill();
  ctx.strokeStyle = cardBorder;
  ctx.lineWidth = Math.max(1.5, scale * 2);
  ctx.stroke();

  // Accent bar
  roundRectPath(ctx, padX + scale * 18, topY + scale * 20, scale * 7, headerCardH - scale * 40, scale * 4);
  ctx.fillStyle = accentColor;
  ctx.fill();

  ctx.fillStyle = accentColor;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.font = `800 ${eyebrowSize}px system-ui, -apple-system, 'Segoe UI', sans-serif`;
  ctx.fillText(eyebrowText, padX + scale * 38, topY + scale * 20);

  ctx.fillStyle = textPrimary;
  ctx.font = `800 ${titleFontSize}px system-ui, -apple-system, 'Segoe UI', sans-serif`;
  ctx.fillText(yearText, padX + scale * 38, topY + scale * (isVertical ? 48 : 42));

  // --- TOP-RIGHT: Travel Mode Vector Icon + Label Pill ---
  // Strictly shown ONLY when the timeline explicitly mentions a travel mode (or in All Trips overview).
  // Hidden automatically whenever a trip has no travel mode recorded!
  if (state.inZoomOut || state.activeHasMode) {
    const modeLabel = state.inZoomOut
      ? 'ALL TRIPS'
      : TRANSPORT_MODE_LABELS[state.activeActivity].toUpperCase();
    const pillFontSize = Math.round(scale * (isVertical ? 28 : 22));
    ctx.font = `800 ${pillFontSize}px system-ui, -apple-system, sans-serif`;
    const mw = ctx.measureText(modeLabel).width;
    const iconBox = scale * (isVertical ? 40 : 32);
    const pillW = mw + iconBox + scale * (isVertical ? 50 : 42);
    const pillH = scale * (isVertical ? 70 : 56);
    const pillX = width - padX - pillW;
    const pillY = topY + (isVertical ? (headerCardH - pillH) / 2 : 0);

    roundRectPath(ctx, pillX, pillY, pillW, pillH, pillH / 2);
    ctx.fillStyle = cardBg;
    ctx.fill();
    ctx.strokeStyle = accentColor;
    ctx.lineWidth = Math.max(1.5, scale * 2);
    ctx.stroke();

    drawModeIcon(
      ctx,
      state.inZoomOut ? 'TRIP' : state.activeActivity,
      pillX + scale * (isVertical ? 36 : 30),
      pillY + pillH / 2,
      scale * (isVertical ? 16 : 13),
      accentColor
    );

    ctx.textAlign = 'left';
    ctx.fillStyle = textPrimary;
    ctx.textBaseline = 'middle';
    ctx.fillText(modeLabel, pillX + iconBox + scale * (isVertical ? 28 : 24), pillY + pillH / 2 + 0.5);
  }

  // --- BOTTOM-LEFT HUD: Large, Clear Odometer, Route/Village Name, Date & Trip Counter ---
  const hudW = Math.min(width - padX * 2 - (isVertical ? width * 0.08 : 0), scale * (isVertical ? 690 : 620));
  const hasPlaceLine = Boolean(activePlaceText && !state.inZoomOut);
  const hudH = scale * (isVertical ? (hasPlaceLine ? 216 : 182) : hasPlaceLine ? 182 : 152);
  const hudY = bottomAnchorY - hudH - scale * 38;

  roundRectPath(ctx, padX, hudY, hudW, hudH, scale * 28);
  ctx.fillStyle = cardBg;
  ctx.fill();
  ctx.strokeStyle = cardBorder;
  ctx.lineWidth = Math.max(1.5, scale * 2);
  ctx.stroke();

  const innerX = padX + scale * 30;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';

  let contentOffsetY = 0;
  if (hasPlaceLine && activePlaceText) {
    ctx.fillStyle = accentColor;
    ctx.font = `800 ${Math.round(scale * (isVertical ? 28 : 23))}px system-ui, -apple-system, sans-serif`;
    ctx.fillText(activePlaceText.toUpperCase(), innerX, hudY + scale * 18, hudW - scale * 60);
    contentOffsetY = scale * (isVertical ? 36 : 31);
  }

  // Odometer label
  ctx.fillStyle = textMuted;
  ctx.font = `700 ${Math.round(scale * (isVertical ? 20 : 18))}px system-ui, -apple-system, sans-serif`;
  ctx.fillText('TOTAL DISTANCE', innerX, hudY + scale * 20 + contentOffsetY);

  // Live odometer number (big & punchy!)
  const kmText = formatKm(state.cumulativeKm);
  ctx.fillStyle = textPrimary;
  ctx.font = `800 ${Math.round(scale * (isVertical ? 76 : 62))}px ui-monospace, SFMono-Regular, 'Cascadia Mono', Consolas, monospace`;
  ctx.fillText(kmText, innerX, hudY + scale * (isVertical ? 46 : 42) + contentOffsetY);
  const numW = ctx.measureText(kmText).width;
  ctx.fillStyle = accentColor;
  ctx.font = `800 ${Math.round(scale * (isVertical ? 36 : 30))}px system-ui, -apple-system, sans-serif`;
  ctx.fillText('KM', innerX + numW + scale * 12, hudY + scale * (isVertical ? 76 : 64) + contentOffsetY);

  // Right column inside HUD: Date & Trip Counter
  const rightColX = padX + hudW - scale * 30;
  ctx.textAlign = 'right';
  ctx.fillStyle = textPrimary;
  ctx.font = `800 ${Math.round(scale * (isVertical ? 30 : 25))}px system-ui, -apple-system, sans-serif`;
  ctx.fillText(
    state.inZoomOut ? 'ALL TRIPS' : formatMonthDay(state.currentDateMs),
    rightColX,
    hudY + scale * 28 + contentOffsetY
  );

  ctx.fillStyle = textMuted;
  ctx.font = `700 ${Math.round(scale * (isVertical ? 24 : 20))}px ui-monospace, SFMono-Regular, Consolas, monospace`;
  const tripCounter = `${String(state.currentTripNumber).padStart(2, '0')} / ${String(plan.entries.length).padStart(2, '0')} TRIPS`;
  ctx.fillText(tripCounter, rightColX, hudY + scale * (isVertical ? 72 : 62) + contentOffsetY);

  // Sleek neon progress bar inside HUD
  const barX = innerX;
  const barY = hudY + hudH - scale * 24;
  const barW = hudW - scale * 52;
  const barH = Math.max(4, scale * 7);
  roundRectPath(ctx, barX, barY, barW, barH, barH / 2);
  ctx.fillStyle = style.isDark ? 'rgba(255,255,255,0.12)' : 'rgba(15,23,42,0.12)';
  ctx.fill();

  const fillW = Math.max(barH, barW * Math.max(0.02, state.progress));
  roundRectPath(ctx, barX, barY, fillW, barH, barH / 2);
  ctx.fillStyle = accentColor;
  ctx.fill();

  // --- MANDATORY VISIBLE MAP ATTRIBUTION (always rendered on preview + exports) ---
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.font = `600 ${Math.round(scale * (isVertical ? 17 : 14))}px system-ui, -apple-system, sans-serif`;
  const attrText = style.attribution;
  const attrW = ctx.measureText(attrText).width;
  const attrPillW = Math.min(width - padX * 2, attrW + scale * 24);
  const attrPillH = scale * (isVertical ? 30 : 26);
  const attrY = hudY + hudH + scale * 10;

  roundRectPath(ctx, padX, attrY, attrPillW, attrPillH, attrPillH / 2);
  ctx.fillStyle = style.isDark ? 'rgba(7, 10, 18, 0.7)' : 'rgba(255, 255, 255, 0.78)';
  ctx.fill();
  ctx.fillStyle = style.isDark ? 'rgba(226, 232, 240, 0.78)' : 'rgba(15, 23, 42, 0.76)';
  ctx.fillText(attrText, padX + scale * 12, attrY + attrPillH / 2 + 0.5, attrPillW - scale * 20);

  // Always display clean brand name on ALL aspect ratios (including 9:16, 4:5, 1:1, 16:9, 21:9)
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  ctx.font = `700 ${Math.round(scale * (isVertical ? 18 : 16))}px system-ui, -apple-system, sans-serif`;
  ctx.fillStyle = style.isDark ? 'rgba(241, 245, 249, 0.78)' : 'rgba(15, 23, 42, 0.74)';
  ctx.fillText(
    'Timeline Reel Studio',
    width - padX,
    isVertical ? topY + headerCardH + scale * 24 : attrY + attrPillH / 2 + 0.5
  );

  ctx.restore();
}

function drawOutroStatsCard(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  summary: YearSummaryStats,
  alpha: number,
  isDark: boolean,
  isDemo: boolean,
  topPlaces: string[],
  yearsLabel: string
) {
  if (alpha <= 0.01) return;
  const minDim = Math.min(width, height);
  const scale = minDim / 1080;

  ctx.save();
  ctx.globalAlpha = alpha;

  // Gentle scrim so stats card feels cinematic while trails glow behind it
  ctx.fillStyle = isDark ? 'rgba(5, 8, 16, 0.58)' : 'rgba(241, 245, 249, 0.62)';
  ctx.fillRect(0, 0, width, height);

  const hasPlaces = topPlaces.length > 0;
  const cardW = Math.min(width * 0.86, scale * 800);
  const cardH = Math.min(height * 0.68, scale * (hasPlaces ? 650 : 580));
  const cardX = (width - cardW) / 2;
  const cardY = (height - cardH) / 2;

  roundRectPath(ctx, cardX, cardY, cardW, cardH, scale * 32);
  ctx.fillStyle = isDark ? 'rgba(10, 15, 28, 0.92)' : 'rgba(255, 255, 255, 0.94)';
  ctx.fill();
  ctx.strokeStyle = isDark ? 'rgba(0, 245, 212, 0.4)' : 'rgba(15, 23, 42, 0.2)';
  ctx.lineWidth = Math.max(2, scale * 2.5);
  ctx.stroke();

  const textPrimary = isDark ? '#f8fafc' : '#0f172a';
  const textMuted = isDark ? 'rgba(203, 213, 225, 0.72)' : 'rgba(51, 65, 85, 0.78)';
  const cx = width / 2;
  const pad = scale * 44;

  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.fillStyle = '#00f5d4';
  ctx.font = `800 ${Math.round(scale * 20)}px system-ui, -apple-system, sans-serif`;
  ctx.fillText(isDemo ? `${yearsLabel} DEMO WRAPPED` : `${yearsLabel} YEAR WRAPPED`, cx, cardY + pad);

  ctx.fillStyle = textPrimary;
  ctx.font = `800 ${Math.round(scale * 76)}px ui-monospace, SFMono-Regular, Consolas, monospace`;
  ctx.fillText(`${formatKm(summary.totalKm)} km`, cx, cardY + pad + scale * 36);

  ctx.fillStyle = textMuted;
  ctx.font = `600 ${Math.round(scale * 20)}px system-ui, -apple-system, sans-serif`;
  ctx.fillText(
    `TOTAL DISTANCE · ${formatDistanceComparison(summary.totalKm).toUpperCase()}`,
    cx,
    cardY + pad + scale * 124
  );

  // 3-column stat grid
  const statY = cardY + pad + scale * 184;
  const colW = (cardW - pad * 2) / 3;
  const stats = [
    { label: 'TRIPS', value: String(summary.tripCount) },
    { label: 'ACTIVE DAYS', value: String(summary.activeDays) },
    { label: 'LONGEST TRIP', value: `${formatKm(summary.longestTripKm)} km` },
  ];

  stats.forEach((item, i) => {
    const sx = cardX + pad + colW * i + colW / 2;
    ctx.fillStyle = textPrimary;
    ctx.font = `800 ${Math.round(scale * 34)}px ui-monospace, SFMono-Regular, Consolas, monospace`;
    ctx.fillText(item.value, sx, statY);
    ctx.fillStyle = textMuted;
    ctx.font = `700 ${Math.round(scale * 15)}px system-ui, -apple-system, sans-serif`;
    ctx.fillText(item.label, sx, statY + scale * 44);
  });

  // Transport breakdown stacked bar
  const barX = cardX + pad;
  const barW = cardW - pad * 2;
  const barY = statY + scale * 102;
  const barH = scale * 20;

  roundRectPath(ctx, barX, barY, barW, barH, barH / 2);
  ctx.save();
  ctx.clip();
  let curX = barX;
  for (const seg of summary.breakdown) {
    const sw = Math.max(4, (seg.pct / 100) * barW);
    ctx.fillStyle = seg.color;
    ctx.fillRect(curX, barY, sw + 1, barH);
    curX += sw;
  }
  ctx.restore();

  // Legend row
  const legendItems = summary.breakdown.slice(0, 4);
  const legendY = barY + scale * 38;
  const itemW = barW / Math.max(1, legendItems.length);
  legendItems.forEach((seg, i) => {
    const lx = barX + itemW * i + itemW / 2;
    ctx.fillStyle = seg.color;
    ctx.beginPath();
    ctx.arc(lx - scale * 48, legendY + scale * 10, scale * 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.textAlign = 'left';
    ctx.fillStyle = textPrimary;
    ctx.font = `700 ${Math.round(scale * 16)}px system-ui, -apple-system, sans-serif`;
    ctx.fillText(`${TRANSPORT_MODE_LABELS[seg.activity]} ${Math.round(seg.pct)}%`, lx - scale * 36, legendY);
  });

  // Places visited summary chips (real towns/cities or trip labels!)
  if (hasPlaces) {
    const placeLineY = legendY + scale * 46;
    ctx.textAlign = 'center';
    ctx.fillStyle = textMuted;
    ctx.font = `700 ${Math.round(scale * 13)}px system-ui, -apple-system, sans-serif`;
    ctx.fillText('PLACES VISITED', cx, placeLineY);
    ctx.fillStyle = '#00f5d4';
    ctx.font = `700 ${Math.round(scale * 16.5)}px system-ui, -apple-system, sans-serif`;
    ctx.fillText(topPlaces.slice(0, 5).join(' · '), cx, placeLineY + scale * 22, cardW - pad * 2);
  }

  // Footer
  ctx.textAlign = 'center';
  ctx.fillStyle = textMuted;
  ctx.font = `600 ${Math.round(scale * 16)}px system-ui, -apple-system, sans-serif`;
  ctx.fillText('Generated 100% locally in Timeline Reel Studio · Zero uploads', cx, cardY + cardH - scale * 40);

  ctx.restore();
}

function formatDistanceComparison(totalKm: number): string {
  if (totalKm <= 0) return 'Start your next journey';
  if (totalKm < 120) {
    const marathons = (totalKm / 42.195).toFixed(1);
    return `≈ ${marathons}× full marathons`;
  }
  if (totalKm < 3200) {
    const mumbaiDelhi = (totalKm / 1150).toFixed(1);
    return `≈ ${mumbaiDelhi}× Mumbai ↔ Delhi`;
  }
  const earthPct = ((totalKm / 40075) * 100).toFixed(1);
  return `≈ ${earthPct}% around the Earth`;
}

function drawCoverImage(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  dx: number,
  dy: number,
  dw: number,
  dh: number
) {
  const iw = img.naturalWidth;
  const ih = img.naturalHeight;
  if (!iw || !ih) return;
  const srcRatio = iw / ih;
  const dstRatio = dw / dh;
  let sx = 0;
  let sy = 0;
  let sw = iw;
  let sh = ih;
  if (srcRatio > dstRatio) {
    sw = ih * dstRatio;
    sx = (iw - sw) / 2;
  } else {
    sh = iw / dstRatio;
    sy = (ih - sh) / 2;
  }
  ctx.drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh);
}

/**
 * Draw a sleek floating Landmark / Place Photo Card near the active route dot.
 * Always displays the Wikimedia Commons license + creator credit inside the card
 * so exported videos, GIFs, and posters remain 100% copyright-compliant.
 */
function drawLandmarkCard(
  ctx: CanvasRenderingContext2D,
  card: LandmarkCardData,
  anchorX: number,
  anchorY: number,
  accentColor: string,
  width: number,
  height: number,
  isDark: boolean,
  isVertical: boolean,
  alpha: number
) {
  if (alpha <= 0.02 || card.status !== 'loaded') return;
  const minDim = Math.min(width, height);
  const scale = minDim / 1080;

  const cardW = Math.round(scale * (isVertical ? 268 : 244));
  const imgH = Math.round(scale * (isVertical ? 148 : 132));
  const metaH = Math.round(scale * 76);
  const cardH = imgH + metaH;

  // Smart placement: prefer above-right of dot, flip if close to canvas/HUD edges
  const marginX = isVertical ? Math.round(width * 0.058) : Math.round(width * 0.04);
  const safeTop = isVertical ? Math.round(height * 0.175) : Math.round(height * 0.16);
  const safeBottom = isVertical ? Math.round(height * 0.67) : Math.round(height * 0.78);
  const rightSafe = isVertical ? width - marginX - Math.round(width * 0.06) : width - marginX;

  let cardX = anchorX + scale * 28;
  if (cardX + cardW > rightSafe) {
    cardX = anchorX - cardW - scale * 28;
  }
  cardX = Math.max(marginX, Math.min(rightSafe - cardW, cardX));

  let cardY = anchorY - cardH - scale * 26;
  if (cardY < safeTop) {
    cardY = anchorY + scale * 28;
  }
  cardY = Math.max(safeTop, Math.min(safeBottom - cardH, cardY));

  ctx.save();
  ctx.globalAlpha = alpha;

  // Subtle leader connector line from dot to card corner
  const targetX = Math.max(cardX + scale * 18, Math.min(cardX + cardW - scale * 18, anchorX));
  const targetY = cardY < anchorY ? cardY + cardH : cardY;
  ctx.strokeStyle = accentColor;
  ctx.lineWidth = Math.max(1.5, scale * 2.2);
  ctx.beginPath();
  ctx.moveTo(anchorX, anchorY);
  ctx.lineTo(targetX, targetY);
  ctx.stroke();

  // Elevated card container (clean border halo without slow CPU shadowBlur)
  roundRectPath(ctx, cardX - scale * 2, cardY + scale * 4, cardW + scale * 4, cardH + scale * 4, scale * 20);
  ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
  ctx.fill();
  roundRectPath(ctx, cardX, cardY, cardW, cardH, scale * 18);
  ctx.fillStyle = isDark ? 'rgba(9, 13, 22, 0.92)' : 'rgba(255, 255, 255, 0.95)';
  ctx.fill();

  // Clipped photo thumbnail at top
  ctx.save();
  roundRectPath(ctx, cardX, cardY, cardW, imgH, scale * 18);
  ctx.clip();
  // Square off bottom corners of the photo inside the card
  ctx.fillStyle = isDark ? '#0b101b' : '#e2e8f0';
  ctx.fillRect(cardX, cardY + imgH - scale * 18, cardW, scale * 18);
  drawCoverImage(ctx, card.img, cardX, cardY, cardW, imgH);
  // Subtle bottom gradient inside photo for crisp separation
  const shade = ctx.createLinearGradient(0, cardY + imgH * 0.55, 0, cardY + imgH);
  shade.addColorStop(0, 'rgba(0,0,0,0)');
  shade.addColorStop(1, 'rgba(7,10,18,0.52)');
  ctx.fillStyle = shade;
  ctx.fillRect(cardX, cardY + imgH * 0.55, cardW, imgH * 0.45);
  ctx.restore();

  // Crisp glowing border around card
  roundRectPath(ctx, cardX, cardY, cardW, cardH, scale * 18);
  ctx.strokeStyle = accentColor;
  ctx.lineWidth = Math.max(1.5, scale * 2.2);
  ctx.stroke();

  // Place title, short subtitle, and compliant license credit
  const textX = cardX + scale * 13;
  const maxTextW = cardW - scale * 26;
  const textPrimary = isDark ? '#f8fafc' : '#0f172a';
  const textMuted = isDark ? 'rgba(203, 213, 225, 0.78)' : 'rgba(51, 65, 85, 0.8)';
  const creditColor = isDark ? 'rgba(148, 163, 184, 0.82)' : 'rgba(71, 85, 105, 0.82)';

  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillStyle = textPrimary;
  ctx.font = `800 ${Math.round(scale * 17)}px system-ui, -apple-system, sans-serif`;
  ctx.fillText(card.title, textX, cardY + imgH + scale * 10, maxTextW);

  if (card.description) {
    ctx.fillStyle = textMuted;
    ctx.font = `500 ${Math.round(scale * 12.5)}px system-ui, -apple-system, sans-serif`;
    ctx.fillText(card.description, textX, cardY + imgH + scale * 32, maxTextW);
  }

  // Mandatory CC / Public Domain photo credit (or private local indicator)
  const creditText = card.isUserPhoto
    ? `${card.artist} · ${card.license}`
    : `© ${card.artist} · ${card.license}`;
  ctx.fillStyle = creditColor;
  ctx.font = `600 ${Math.round(scale * 10.5)}px system-ui, -apple-system, sans-serif`;
  ctx.fillText(creditText, textX, cardY + imgH + scale * 52, maxTextW);

  ctx.restore();
}

export interface RenderOptions {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  tileEngine: TileEngine;
  landmarkService?: LandmarkService;
  placeNameService?: PlaceNameService;
  plan: TimelinePlan;
  settings: ReelSettings;
  progress: number;
  elapsedSec: number;
  isDemo: boolean;
  /** When true, hide editing overlays like safe-zone guide and mask warning ring */
  isExport?: boolean;
  /** When true, render a crisp static summary poster layout */
  isPoster?: boolean;
}

export function renderReelFrame(opts: RenderOptions): FrameState {
  const {
    ctx,
    width,
    height,
    tileEngine,
    landmarkService,
    placeNameService,
    plan,
    settings,
    progress,
    elapsedSec,
    isDemo,
    isExport = false,
    isPoster = false,
  } = opts;

  const style = MAP_STYLES[settings.mapStyle];
  const scale = Math.min(width, height) / 1080;

  const effectiveProgress = isPoster ? 0.99 : progress;
  const state = evaluateFrameState(plan, effectiveProgress, width, height, settings);
  if (isPoster) {
    state.camera = plan.overviewCamera;
    state.inZoomOut = true;
    state.outroAlpha = 0;
    state.cumulativeKm = plan.totalKm;
    state.currentTripNumber = plan.entries.length;
    state.progress = 1;
  }

  // 1. Base Map Tiles
  tileEngine.drawMap(ctx, width, height, style, state.camera.x, state.camera.y, state.camera.zoom);

  // 2. Home Privacy Mask visual ring (shown during preview only, NOT in export!)
  if (!isExport) {
    drawHomeMaskIndicator(ctx, settings, state.camera, width, height, scale);
  }

  // 3. Draw Routes
  const baseLineW = Math.max(2.2, scale * 5.2 * settings.lineWidth);
  let activeLandmarkToDraw: {
    card: LandmarkCardData;
    sx: number;
    sy: number;
    color: string;
    alpha: number;
  } | null = null;

  for (let i = 0; i < plan.entries.length; i++) {
    const entry = plan.entries[i];
    if (!state.inZoomOut && i > state.activeEntryIndex) break;

    const isActive = !state.inZoomOut && i === state.activeEntryIndex;
    const isFlight = entry.trip.activity === 'FLIGHT';

    let drawPts: Array<{ sx: number; sy: number }> = [];
    let headScreen: { sx: number; sy: number } | null = null;

    if (isActive) {
      const sample = sampleTripAtProgress(entry.trip, state.activeTripProgress);
      for (let k = 0; k <= sample.segIndex; k++) {
        const w = latLngToWorld(entry.trip.points[k].lat, entry.trip.points[k].lng);
        drawPts.push(worldToScreen(w.x, w.y, state.camera, width, height));
      }
      const headW = latLngToWorld(sample.lat, sample.lng);
      headScreen = worldToScreen(headW.x, headW.y, state.camera, width, height);
      drawPts.push(headScreen);
    } else {
      drawPts = entry.trip.points.map((pt) => {
        const w = latLngToWorld(pt.lat, pt.lng);
        return worldToScreen(w.x, w.y, state.camera, width, height);
      });
    }

    const alpha = state.inZoomOut ? 0.94 : isActive ? 1 : 0.62;
    const lineW = isActive ? baseLineW * 1.15 : baseLineW * 0.92;
    drawPolyline(ctx, drawPts, entry.color, lineW, alpha, settings.showGlow, isFlight);

    // Highlight visited places clearly after each path finishes (and brighter in finale zoom-out!)
    if (drawPts.length > 0) {
      const isCompletedOrFinale = state.inZoomOut || !isActive;
      const startPt = drawPts[0];
      const endPt = drawPts[drawPts.length - 1];

      const drawVisitedPin = (pt: { sx: number; sy: number }, isEnd: boolean) => {
        ctx.save();
        if (isCompletedOrFinale) {
          // Soft outer highlight halo
          ctx.beginPath();
          ctx.arc(pt.sx, pt.sy, Math.max(6, scale * 14), 0, Math.PI * 2);
          ctx.fillStyle = entry.color;
          ctx.globalAlpha = state.inZoomOut ? 0.34 : 0.22;
          ctx.fill();

          // Crisp highlighted ring
          ctx.globalAlpha = state.inZoomOut ? 1 : 0.85;
          ctx.beginPath();
          ctx.arc(pt.sx, pt.sy, Math.max(4, scale * (isEnd ? 7.5 : 6)), 0, Math.PI * 2);
          ctx.fillStyle = entry.color;
          ctx.fill();
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = Math.max(1.4, scale * 2);
          ctx.stroke();
        } else {
          ctx.beginPath();
          ctx.arc(pt.sx, pt.sy, Math.max(3, scale * 5), 0, Math.PI * 2);
          ctx.fillStyle = entry.color;
          ctx.globalAlpha = 0.8;
          ctx.fill();
        }
        ctx.restore();
      };

      drawVisitedPin(startPt, false);
      if (isCompletedOrFinale && drawPts.length > 1) {
        drawVisitedPin(endPt, true);
      }
    }

    // Draw crisp resolved local area / town / village stop pins & labels along the active route
    const localStops =
      settings.showLabels && (isActive || isPoster) && placeNameService
        ? placeNameService.getLocalStops(entry.trip)
        : [];
    if (localStops.length > 0) {
      const placedBoxes: Array<{ x: number; y: number; w: number; h: number }> = [];
      const stopFontSize = Math.round(scale * (isPoster ? 18 : 22));
      ctx.save();
      ctx.font = `800 ${stopFontSize}px system-ui, -apple-system, sans-serif`;

      for (const stop of localStops) {
        const w = latLngToWorld(stop.lat, stop.lng);
        const s = worldToScreen(w.x, w.y, state.camera, width, height);
        if (s.sx < 24 || s.sx > width - 24 || s.sy < 60 || s.sy > height - 80) continue;

        const label = stop.name.toUpperCase();
        const lw = ctx.measureText(label).width;
        const bx = Math.max(18, Math.min(width - lw - 34, s.sx + scale * 12));
        const by = Math.max(68, Math.min(height - 108, s.sy - scale * 16));
        const bw = lw + scale * 20;
        const bh = scale * 32;

        // Avoid overlapping stop labels
        const overlaps = placedBoxes.some(
          (b) => bx < b.x + b.w + 6 && bx + bw + 6 > b.x && by < b.y + b.h + 4 && by + bh + 4 > b.y
        );
        if (overlaps) continue;
        placedBoxes.push({ x: bx, y: by, w: bw, h: bh });

        // Pin dot
        ctx.beginPath();
        ctx.arc(s.sx, s.sy, Math.max(3, scale * 5), 0, Math.PI * 2);
        ctx.fillStyle = '#ffffff';
        ctx.fill();
        ctx.lineWidth = Math.max(1.5, scale * 2);
        ctx.strokeStyle = entry.color;
        ctx.stroke();

        // Compact dark/light pill label
        roundRectPath(ctx, bx, by, bw, bh, bh / 2);
        ctx.fillStyle = style.isDark ? 'rgba(7, 10, 18, 0.82)' : 'rgba(255, 255, 255, 0.88)';
        ctx.fill();
        ctx.strokeStyle = entry.color;
        ctx.lineWidth = Math.max(1, scale * 1.2);
        ctx.stroke();

        ctx.fillStyle = style.isDark ? '#f1f5f9' : '#0f172a';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, bx + scale * 7, by + bh / 2 + 0.5);
      }
      ctx.restore();
    }

    // Fallback trip label near origin when local area stops aren't yet resolved
    const displayLabel =
      entry.trip.label ?? (placeNameService ? placeNameService.getRouteDisplay(entry.trip) : null);
    if (settings.showLabels && (isActive || isPoster) && displayLabel && drawPts.length > 0 && localStops.length === 0) {
      const anchor = drawPts[Math.floor(drawPts.length * (isPoster ? 0.5 : 0.0))];
      ctx.save();
      ctx.font = `700 ${Math.round(scale * 16)}px system-ui, -apple-system, sans-serif`;
      const labelText = displayLabel.toUpperCase();
      const lw = ctx.measureText(labelText).width;
      const lx = Math.max(24, Math.min(width - lw - 44, anchor.sx - lw / 2));
      const ly = Math.max(24, Math.min(height - 48, anchor.sy - scale * 28));
      roundRectPath(ctx, lx - scale * 10, ly - scale * 10, lw + scale * 20, scale * 28, scale * 14);
      ctx.fillStyle = style.isDark ? 'rgba(9, 13, 22, 0.76)' : 'rgba(255,255,255,0.84)';
      ctx.fill();
      ctx.fillStyle = entry.color;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(labelText, lx, ly + scale * 4);
      ctx.restore();
    }

    // Pulsing leading marker on active trip
    if (isActive && headScreen && settings.showLeadingMarker) {
      drawLeadingMarker(ctx, headScreen.sx, headScreen.sy, entry.color, scale, elapsedSec, entry.trip.activity);
    }

    // Queue user's local photo OR copyright-cleared Wikimedia Landmark Photo Card near active route dot
    if (isActive && headScreen && landmarkService && !isPoster) {
      const card = landmarkService.getCached(entry.trip);
      const allowed = card && card.status === 'loaded' && (card.isUserPhoto || settings.showLandmarks);
      if (allowed && card) {
        // Smooth fade in during first 15%, hold, smooth fade out in last 14%
        const fadeIn = Math.min(1, state.activeTripProgress / 0.16);
        const fadeOut = Math.min(1, (1 - state.activeTripProgress) / 0.14);
        const cardAlpha = Math.max(0, Math.min(1, Math.min(fadeIn, fadeOut)));
        activeLandmarkToDraw = {
          card,
          sx: headScreen.sx,
          sy: headScreen.sy,
          color: entry.color,
          alpha: cardAlpha,
        };
      }
    }
  }

  // 3b. Draw floating Landmark Photo Card cleanly above routes & below HUD
  if (activeLandmarkToDraw) {
    drawLandmarkCard(
      ctx,
      activeLandmarkToDraw.card,
      activeLandmarkToDraw.sx,
      activeLandmarkToDraw.sy,
      activeLandmarkToDraw.color,
      width,
      height,
      style.isDark,
      settings.aspectRatio === '9:16',
      activeLandmarkToDraw.alpha
    );
  }

  // 4. Optional Reels Safe-Zone Guide (preview only, NEVER exported)
  if (!isExport && !isPoster && settings.showSafeZoneGuide && settings.aspectRatio === '9:16') {
    drawSafeZoneGuide(ctx, width, height);
  }

  // 5. HUD, Chronological Side Timeline Window & Mandatory Attribution
  const activeEntry =
    state.activeEntryIndex >= 0 && plan.entries[state.activeEntryIndex]
      ? plan.entries[state.activeEntryIndex]
      : null;
  const activePlaceText = activeEntry
    ? activeEntry.trip.label ??
      (placeNameService ? placeNameService.getRouteDisplay(activeEntry.trip) : null)
    : null;
  drawHud(ctx, width, height, settings, plan, state, isDemo, activePlaceText);

  if (settings.showTimelineList && !isPoster && state.outroAlpha < 0.35) {
    drawVisitedTimelinePanel(ctx, width, height, settings, plan, state, placeNameService);
  }

  // 6. Optional Year Wrapped Outro Stats Card (with unique places visited!)
  if (state.outroAlpha > 0 && !isPoster) {
    const placeSet = new Set<string>();
    for (const e of plan.entries) {
      const pName =
        (placeNameService ? placeNameService.getDestinationName(e.trip) : null) ?? e.trip.label;
      if (pName) {
        const clean = pName.split('→').pop()?.split(',')[0]?.trim();
        if (clean) placeSet.add(clean);
      }
      if (placeSet.size >= 6) break;
    }
    drawOutroStatsCard(
      ctx,
      width,
      height,
      plan.summary,
      state.outroAlpha,
      style.isDark,
      isDemo,
      Array.from(placeSet),
      formatYearsLabel(settings.selectedYears)
    );
  }

  // 7. Static Poster Summary Banner (clean top-right badge for posters)
  if (isPoster) {
    const padX = Math.round(width * 0.045);
    const topY = Math.round(height * 0.052);
    const boxW = Math.min(width * 0.44, scale * 440);
    const boxH = scale * 136;
    const boxX = width - padX - boxW;
    roundRectPath(ctx, boxX, topY, boxW, boxH, scale * 22);
    ctx.fillStyle = style.isDark ? 'rgba(9, 13, 22, 0.78)' : 'rgba(255,255,255,0.86)';
    ctx.fill();
    ctx.strokeStyle = style.isDark ? 'rgba(255,255,255,0.16)' : 'rgba(15,23,42,0.16)';
    ctx.stroke();

    ctx.save();
    const cols = [
      { label: 'ACTIVE DAYS', value: String(plan.summary.activeDays) },
      { label: 'LONGEST', value: `${formatKm(plan.summary.longestTripKm)} km` },
      { label: 'TOP MODE', value: TRANSPORT_MODE_LABELS[plan.summary.topActivity] },
    ];
    cols.forEach((c, idx) => {
      const cx = boxX + (boxW / 3) * idx + boxW / 6;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillStyle = style.isDark ? '#f8fafc' : '#0f172a';
      ctx.font = `800 ${Math.round(scale * 24)}px ui-monospace, SFMono-Regular, Consolas, monospace`;
      ctx.fillText(c.value, cx, topY + scale * 36);
      ctx.fillStyle = style.isDark ? 'rgba(203,213,225,0.72)' : 'rgba(51,65,85,0.75)';
      ctx.font = `700 ${Math.round(scale * 13)}px system-ui, -apple-system, sans-serif`;
      ctx.fillText(c.label, cx, topY + scale * 78);
    });
    ctx.restore();
  }

  return state;
}

/** Convert screen click pixel coordinates to lat/lng for Home Privacy Mask picking */
export function screenPointToLatLng(
  clientX: number,
  clientY: number,
  canvas: HTMLCanvasElement,
  cam: { x: number; y: number; zoom: number }
): { lat: number; lng: number } {
  const rect = canvas.getBoundingClientRect();
  const px = ((clientX - rect.left) / rect.width) * canvas.width;
  const py = ((clientY - rect.top) / rect.height) * canvas.height;
  const worldPx = 256 * Math.pow(2, cam.zoom);
  const wx = (px - canvas.width / 2) / worldPx + cam.x;
  const wy = (py - canvas.height / 2) / worldPx + cam.y;

  const lng = wx * 360 - 180;
  const n = Math.PI - 2 * Math.PI * wy;
  const lat = (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
  return { lat, lng };
}

export { haversineKm };
