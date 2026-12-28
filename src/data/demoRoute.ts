import type { ActivityKind, GeoPoint, ParsedTimelineResult, Trip } from '../types/timeline';
import { buildCumulativeDistances, haversineKm } from '../utils/geo';

interface DemoLegSpec {
  label: string;
  month: number; // 0-indexed
  day: number;
  durationHours: number;
  activity: ActivityKind;
  waypoints: Array<[number, number]>; // [lat, lng] public regional corridors
  arcLift?: number;
}

/**
 * Completely fictional multi-city European grand tour using approximate
 * public city-center / regional corridor coordinates solely for live preview.
 */
const DEMO_LEGS: DemoLegSpec[] = [
  {
    label: 'Atlantic Coast Start',
    month: 0,
    day: 14,
    durationHours: 6,
    activity: 'DRIVE',
    waypoints: [
      [38.72, -9.14],
      [39.55, -8.35],
      [40.15, -6.92],
      [40.42, -3.7],
    ],
    arcLift: 0,
  },
  {
    label: 'Iberian High-Speed',
    month: 1,
    day: 21,
    durationHours: 4,
    activity: 'TRAIN',
    waypoints: [
      [40.42, -3.7],
      [41.05, -1.65],
      [41.65, -0.88],
      [41.39, 2.17],
    ],
    arcLift: 0,
  },
  {
    label: 'Mediterranean Drift',
    month: 3,
    day: 6,
    durationHours: 7,
    activity: 'DRIVE',
    waypoints: [
      [41.39, 2.17], // Barcelona
      [41.98, 2.82], // Girona (inland!)
      [42.69, 2.89], // Perpignan
      [43.18, 3.0], // Narbonne
      [43.34, 3.21], // Béziers
      [43.61, 3.88], // Montpellier
      [43.84, 4.36], // Nîmes
      [43.53, 5.45], // Aix-en-Provence (on land!)
      [43.47, 6.13], // Brignoles
      [43.71, 7.26], // Nice
    ],
    arcLift: 0,
  },
  {
    label: 'Riviera to Alps',
    month: 4,
    day: 18,
    durationHours: 5,
    activity: 'DRIVE',
    waypoints: [
      [43.71, 7.26], // Nice
      [44.39, 7.54], // Cuneo (land pass!)
      [45.07, 7.69], // Turin
      [45.46, 9.19], // Milan
      [46.01, 8.95], // Lugano
      [47.37, 8.54], // Zurich
    ],
    arcLift: 0,
  },
  {
    label: 'Alpine Crossing',
    month: 6,
    day: 9,
    durationHours: 6,
    activity: 'TRAIN',
    waypoints: [
      [47.37, 8.54],
      [47.66, 9.18],
      [48.14, 11.58],
      [48.21, 16.37],
    ],
    arcLift: 0.04,
  },
  {
    label: 'Bohemian Loop',
    month: 7,
    day: 24,
    durationHours: 5,
    activity: 'DRIVE',
    waypoints: [
      [48.21, 16.37],
      [49.19, 16.61],
      [50.08, 14.44],
      [51.05, 13.74],
      [52.52, 13.4],
    ],
    arcLift: -0.02,
  },
  {
    label: 'Baltic Air Hop',
    month: 8,
    day: 15,
    durationHours: 2,
    activity: 'FLIGHT',
    waypoints: [
      [52.52, 13.4],
      [55.68, 12.57],
    ],
    arcLift: 0.14,
  },
  {
    label: 'North Sea Return',
    month: 10,
    day: 3,
    durationHours: 7,
    activity: 'DRIVE',
    waypoints: [
      [55.68, 12.57], // Copenhagen
      [55.4, 10.4], // Odense (land bridge!)
      [54.79, 9.43], // Flensburg
      [53.55, 9.99], // Hamburg
      [53.08, 8.8], // Bremen
      [52.37, 4.9], // Amsterdam
    ],
    arcLift: 0,
  },
  {
    label: 'Channel Finale',
    month: 11,
    day: 12,
    durationHours: 5,
    activity: 'TRAIN',
    waypoints: [
      [52.37, 4.9],
      [51.21, 4.4],
      [50.85, 4.35],
      [48.86, 2.35],
    ],
    arcLift: 0,
  },
];

function densifyWaypoints(
  waypoints: Array<[number, number]>,
  startMs: number,
  endMs: number,
  arcLift = 0.03
): GeoPoint[] {
  const result: GeoPoint[] = [];
  const totalSegs = waypoints.length - 1;
  const samplesPerSeg = 18;

  for (let s = 0; s < totalSegs; s++) {
    const [aLat, aLng] = waypoints[s];
    const [bLat, bLng] = waypoints[s + 1];
    const dLat = bLat - aLat;
    const dLng = bLng - aLng;
    const len = Math.hypot(dLat, dLng) || 1;
    const nx = -dLng / len;
    const ny = dLat / len;
    const sign = s % 2 === 0 ? 1 : -1;
    const bulge = len * arcLift * (waypoints.length === 2 ? 1 : sign * 0.55);

    const startIdx = s === 0 ? 0 : 1;
    for (let i = startIdx; i <= samplesPerSeg; i++) {
      const localT = i / samplesPerSeg;
      const globalT = (s + localT) / totalSegs;
      const offset = Math.sin(Math.PI * localT) * bulge;
      result.push({
        lat: aLat + dLat * localT + nx * offset,
        lng: aLng + dLng * localT + ny * offset,
        time: Math.round(startMs + (endMs - startMs) * globalT),
      });
    }
  }
  return result;
}

export function createSyntheticDemoData(year = 2026): ParsedTimelineResult {
  const trips: Trip[] = DEMO_LEGS.map((leg, idx) => {
    const startMs = Date.UTC(year, leg.month, leg.day, 8, 30);
    const endMs = startMs + leg.durationHours * 3600 * 1000;
    const points = densifyWaypoints(leg.waypoints, startMs, endMs, leg.arcLift ?? 0);
    const cumDistKm = buildCumulativeDistances(points);
    const distanceKm = cumDistKm[cumDistKm.length - 1] ?? 0;

    return {
      id: `demo-${idx + 1}`,
      year,
      startTime: startMs,
      endTime: endMs,
      distanceKm,
      points,
      cumDistKm,
      activity: leg.activity,
      hasExplicitMode: true,
      label: leg.label,
      colorIndex: idx,
      isDemo: true,
    };
  });

  // Ensure every leg calculates cleanly
  const totalPoints = trips.reduce((acc, t) => acc + t.points.length, 0);

  return {
    trips,
    stats: {
      fileName: 'Synthetic Demo Route (Fictional)',
      fileSizeBytes: 0,
      schema: 'demo',
      totalPointsRead: totalPoints,
      totalTripsExtracted: trips.length,
      years: [year],
      parseDurationMs: 0,
    },
  };
}

/** Utility for generating a tiny realistic sample Timeline.json payload in tests */
export function buildSampleTestDistance(points: GeoPoint[]): number {
  let d = 0;
  for (let i = 1; i < points.length; i++) {
    d += haversineKm(points[i - 1].lat, points[i - 1].lng, points[i].lat, points[i].lng);
  }
  return d;
}
