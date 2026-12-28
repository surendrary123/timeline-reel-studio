import type { ActivityKind, GeoPoint, HomeMaskConfig, Trip, YearSummaryStats } from '../types/timeline';
import { TRANSPORT_MODE_COLORS } from '../config/styles';
import { buildCumulativeDistances, haversineKm } from './geo';

/**
 * Automatically detect the most-visited coordinate cluster (likely "home")
 * using trip start/end endpoints binned into ~1.1 km grid cells.
 * Runs 100% locally in memory; never persisted or logged.
 */
export function detectMostVisitedCoord(trips: Trip[]): { lat: number; lng: number } | null {
  if (trips.length === 0) return null;

  const cellCounts = new Map<string, { count: number; latSum: number; lngSum: number }>();

  const addPoint = (p: GeoPoint) => {
    const keyLat = Math.round(p.lat * 100); // ~1.1 km bins
    const keyLng = Math.round(p.lng * 100);
    const key = `${keyLat}:${keyLng}`;
    const existing = cellCounts.get(key);
    if (existing) {
      existing.count++;
      existing.latSum += p.lat;
      existing.lngSum += p.lng;
    } else {
      cellCounts.set(key, { count: 1, latSum: p.lat, lngSum: p.lng });
    }
  };

  for (const trip of trips) {
    if (trip.points.length > 0) {
      addPoint(trip.points[0]);
      addPoint(trip.points[trip.points.length - 1]);
    }
  }

  let best: { count: number; latSum: number; lngSum: number } | null = null;
  for (const cell of cellCounts.values()) {
    if (!best || cell.count > best.count) {
      best = cell;
    }
  }

  if (!best) return null;
  return {
    lat: best.latSum / best.count,
    lng: best.lngSum / best.count,
  };
}

/**
 * Clip/remove all route points inside the configured home mask radius.
 * Splits trips cleanly or trims leading/trailing home-neighborhood segments
 * so no coordinates within `radiusKm` of `center` appear in preview or exports.
 */
export function applyHomeMask(trips: Trip[], mask: HomeMaskConfig): {
  trips: Trip[];
  maskedPointsCount: number;
} {
  if (!mask.enabled || !mask.center || mask.radiusKm <= 0) {
    return { trips, maskedPointsCount: 0 };
  }

  const { lat: cLat, lng: cLng } = mask.center;
  const radius = mask.radiusKm;
  let maskedPointsCount = 0;
  const result: Trip[] = [];

  for (const trip of trips) {
    // Keep only contiguous runs of points outside the privacy radius
    const keptRuns: GeoPoint[][] = [];
    let currentRun: GeoPoint[] = [];

    for (const p of trip.points) {
      const dist = haversineKm(cLat, cLng, p.lat, p.lng);
      if (dist <= radius) {
        maskedPointsCount++;
        if (currentRun.length >= 2) {
          keptRuns.push(currentRun);
        }
        currentRun = [];
      } else {
        currentRun.push(p);
      }
    }
    if (currentRun.length >= 2) {
      keptRuns.push(currentRun);
    }

    if (keptRuns.length === 0) continue;

    // Preserve longest contiguous run or keep sub-runs with unique ids
    if (keptRuns.length === 1) {
      const pts = keptRuns[0];
      const cumDistKm = buildCumulativeDistances(pts);
      const distanceKm = cumDistKm[cumDistKm.length - 1] ?? 0;
      if (distanceKm > 0.05) {
        result.push({
          ...trip,
          points: pts,
          cumDistKm,
          distanceKm,
          startTime: pts[0].time,
          endTime: pts[pts.length - 1].time,
        });
      }
    } else {
      keptRuns.forEach((pts, idx) => {
        const cumDistKm = buildCumulativeDistances(pts);
        const distanceKm = cumDistKm[cumDistKm.length - 1] ?? 0;
        if (distanceKm > 0.05) {
          result.push({
            ...trip,
            id: `${trip.id}-m${idx}`,
            points: pts,
            cumDistKm,
            distanceKm,
            startTime: pts[0].time,
            endTime: pts[pts.length - 1].time,
          });
        }
      });
    }
  }

  return { trips: result, maskedPointsCount };
}

export function computeYearSummary(trips: Trip[], year: number): YearSummaryStats {
  let totalKm = 0;
  let longestTripKm = 0;
  let longestTripLabel = '';
  const activeDaySet = new Set<string>();
  const modeTotals = new Map<ActivityKind, number>();

  for (const trip of trips) {
    totalKm += trip.distanceKm;
    if (trip.distanceKm > longestTripKm) {
      longestTripKm = trip.distanceKm;
      longestTripLabel = trip.label ?? new Date(trip.startTime).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    }
    const startDay = new Date(trip.startTime).toISOString().slice(0, 10);
    const endDay = new Date(trip.endTime).toISOString().slice(0, 10);
    activeDaySet.add(startDay);
    activeDaySet.add(endDay);
    modeTotals.set(trip.activity, (modeTotals.get(trip.activity) ?? 0) + trip.distanceKm);
  }

  const breakdown = Array.from(modeTotals.entries())
    .map(([activity, km]) => ({
      activity,
      km,
      pct: totalKm > 0 ? (km / totalKm) * 100 : 0,
      color: TRANSPORT_MODE_COLORS[activity] ?? '#00f5d4',
    }))
    .sort((a, b) => b.km - a.km);

  return {
    year,
    totalKm,
    tripCount: trips.length,
    activeDays: activeDaySet.size,
    longestTripKm,
    longestTripLabel,
    topActivity: breakdown[0]?.activity ?? 'TRIP',
    breakdown,
  };
}
