import type { ActivityKind, GeoPoint, Trip } from '../types/timeline';
import {
  buildCumulativeDistances,
  haversineKm,
  interpolateArcPoints,
  simplifyPointsByDistance,
} from '../utils/geo';

interface OsrmRouteResponse {
  code?: string;
  routes?: Array<{
    distance?: number;
    geometry?: {
      coordinates?: Array<[number, number]>; // [lng, lat]
    };
  }>;
}

/**
 * Free, keyless, CORS-safe on-land routing service powered by OSRM public API
 * (OpenStreetMap road network).
 *
 * Ensures land trips (DRIVE, MOTORCYCLE, TRAIN, TRANSIT, CYCLE, WALK) follow
 * REAL coastlines, highways, and land corridors instead of drawing fake arcs
 * across oceans or seas (e.g. Goa -> Kochi hugs NH-66 on land, NOT the Arabian Sea!).
 *
 * Only FLIGHT and FERRY remain curved great-circle arcs over water.
 * All routes are cached purely in browser RAM and wiped on Clear RAM / tab close.
 */
export class RoutingService {
  private cache = new Map<string, Array<{ lat: number; lng: number }> | null>();

  private getProfile(activity: ActivityKind): 'driving' | 'cycling' | 'foot' {
    if (activity === 'CYCLE') return 'cycling';
    if (activity === 'WALK') return 'foot';
    return 'driving';
  }

  private getKey(
    from: { lat: number; lng: number },
    to: { lat: number; lng: number },
    profile: string
  ): string {
    return `${profile}:${from.lat.toFixed(3)},${from.lng.toFixed(3)}->${to.lat.toFixed(3)},${to.lng.toFixed(3)}`;
  }

  public isWaterAllowed(activity: ActivityKind): boolean {
    return activity === 'FLIGHT' || activity === 'FERRY';
  }

  /**
   * Fetch real on-land geometry between two points.
   * Returns timestamped GeoPoints + real distanceKm, or straight chord fallback if offline.
   */
  public async buildRoutePoints(
    from: { lat: number; lng: number },
    to: { lat: number; lng: number },
    startMs: number,
    endMs: number,
    activity: ActivityKind
  ): Promise<{
    points: GeoPoint[];
    cumDistKm: number[];
    distanceKm: number;
    usedRealRoad: boolean;
  }> {
    if (this.isWaterAllowed(activity)) {
      const points = interpolateArcPoints(
        { lat: from.lat, lng: from.lng, time: startMs },
        { lat: to.lat, lng: to.lng, time: endMs },
        28,
        activity === 'FLIGHT' ? 0.14 : 0.05
      );
      const cumDistKm = buildCumulativeDistances(points);
      return {
        points,
        cumDistKm,
        distanceKm: cumDistKm[cumDistKm.length - 1] ?? 0,
        usedRealRoad: true,
      };
    }

    const profile = this.getProfile(activity);
    const key = this.getKey(from, to, profile);
    let coords = this.cache.get(key);

    if (coords === undefined) {
      coords = await this.fetchOsrmCoords(from, to, profile);
      this.cache.set(key, coords);
    }

    if (coords && coords.length >= 2) {
      const total = coords.length;
      const rawPoints: GeoPoint[] = coords.map((c, idx) => ({
        lat: c.lat,
        lng: c.lng,
        time: Math.round(startMs + (endMs - startMs) * (idx / (total - 1))),
      }));
      const points = simplifyPointsByDistance(rawPoints, 160);
      const cumDistKm = buildCumulativeDistances(points);
      return {
        points,
        cumDistKm,
        distanceKm: cumDistKm[cumDistKm.length - 1] ?? 0,
        usedRealRoad: true,
      };
    }

    // Safe fallback if offline: straight chord (arcLift = 0) so we don't bend westward into open sea!
    const fallbackPts = interpolateArcPoints(
      { lat: from.lat, lng: from.lng, time: startMs },
      { lat: to.lat, lng: to.lng, time: endMs },
      20,
      0
    );
    const cumDistKm = buildCumulativeDistances(fallbackPts);
    return {
      points: fallbackPts,
      cumDistKm,
      distanceKm: cumDistKm[cumDistKm.length - 1] ?? 0,
      usedRealRoad: false,
    };
  }

  private async fetchOsrmCoords(
    from: { lat: number; lng: number },
    to: { lat: number; lng: number },
    profile: 'driving' | 'cycling' | 'foot'
  ): Promise<Array<{ lat: number; lng: number }> | null> {
    const attempts: Array<'full' | 'simplified'> = ['full', 'simplified'];
    for (let i = 0; i < attempts.length; i++) {
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 9000);
      try {
        const url =
          `https://router.project-osrm.org/route/v1/${profile}/` +
          `${from.lng.toFixed(5)},${from.lat.toFixed(5)};${to.lng.toFixed(5)},${to.lat.toFixed(5)}` +
          `?overview=${attempts[i]}&geometries=geojson`;
        const res = await fetch(url, { signal: controller.signal, referrerPolicy: 'no-referrer' });
        if (!res.ok) continue;
        const data = (await res.json()) as OsrmRouteResponse;
        const raw = data.routes?.[0]?.geometry?.coordinates;
        if (data.code === 'Ok' && raw && raw.length >= 2) {
          return raw.map(([lng, lat]) => ({ lat, lng }));
        }
      } catch {
        // Retry once with simplified overview on transient timeout/network hiccup
      } finally {
        window.clearTimeout(timer);
      }
      if (i === 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, 350));
      }
    }
    return null;
  }

  /**
   * Detect sparse synthetic-arc / 2-point land trips from Google Timeline `activity` segments
   * where Google omitted intermediate road GPS points (which can draw straight lines over bays/seas).
   */
  public needsRoadEnrichment(trip: Trip): boolean {
    if (trip.isDemo || this.isWaterAllowed(trip.activity)) return false;
    if (trip.points.length < 2 || trip.distanceKm < 2 || trip.distanceKm > 2800) return false;
    // Already dense real GPS trace? Leave untouched!
    if (trip.points.length >= 26) return false;
    // Straight/sparse segment (e.g. 2 endpoints or 16-pt synthetic arc)
    const start = trip.points[0];
    const end = trip.points[trip.points.length - 1];
    const straight = haversineKm(start.lat, start.lng, end.lat, end.lng);
    if (straight < 1.5) return false;
    const ratio = trip.distanceKm / Math.max(0.1, straight);
    // If total length is nearly identical to straight-line distance, it's likely an un-routed chord!
    return ratio < 1.06;
  }

  public clear(): void {
    this.cache.clear();
  }
}
