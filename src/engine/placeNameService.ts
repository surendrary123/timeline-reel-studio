import type { HomeMaskConfig, Trip } from '../types/timeline';
import { haversineKm } from '../utils/geo';

export interface ResolvedPlace {
  name: string;
  region: string;
  displayShort: string;
}

interface BigDataCloudResponse {
  locality?: string;
  city?: string;
  principalSubdivision?: string;
  countryName?: string;
}

/**
 * Free, keyless, CORS-safe client-side reverse geocoder via BigDataCloud.
 * - Zero API keys, $0 cost, Access-Control-Allow-Origin: *.
 * - Rounds coordinates to 0.05° (~5.5 km town/village level) before calling.
 * - Never queries inside the user's Home Privacy Mask.
 * - Stored strictly in RAM; wiped on Clear RAM or page unload.
 */
export class PlaceNameService {
  private cache = new Map<string, ResolvedPlace | null>();
  private inFlight = new Map<string, Promise<ResolvedPlace | null>>();
  private onUpdate?: () => void;

  constructor(onUpdate?: () => void) {
    this.onUpdate = onUpdate;
  }

  private getKey(lat: number, lng: number): string {
    const rLat = (Math.round(lat * 20) / 20).toFixed(2);
    const rLng = (Math.round(lng * 20) / 20).toFixed(2);
    return `${rLat},${rLng}`;
  }

  public getCachedPoint(lat: number, lng: number): ResolvedPlace | null {
    return this.cache.get(this.getKey(lat, lng)) ?? null;
  }

  public getRouteDisplay(trip: Trip): string | null {
    if (trip.label) return trip.label;
    if (trip.points.length === 0) return null;
    const start = trip.points[0];
    const end = trip.points[trip.points.length - 1];
    const startPlace = this.getCachedPoint(start.lat, start.lng);
    const endPlace = this.getCachedPoint(end.lat, end.lng);

    if (startPlace && endPlace) {
      if (startPlace.name.toLowerCase() === endPlace.name.toLowerCase()) {
        return endPlace.displayShort;
      }
      return `${startPlace.name} → ${endPlace.name}`;
    }
    return endPlace?.displayShort ?? startPlace?.displayShort ?? null;
  }

  public getDestinationName(trip: Trip): string | null {
    if (trip.label) {
      const arrowParts = trip.label.split('→');
      return arrowParts[arrowParts.length - 1].trim();
    }
    const end = trip.points[trip.points.length - 1] ?? trip.points[0];
    if (!end) return null;
    return this.getCachedPoint(end.lat, end.lng)?.name ?? null;
  }

  public requestPoint(
    lat: number,
    lng: number,
    homeMask: HomeMaskConfig
  ): Promise<ResolvedPlace | null> {
    const key = this.getKey(lat, lng);
    if (this.cache.has(key)) return Promise.resolve(this.cache.get(key) ?? null);
    const existing = this.inFlight.get(key);
    if (existing) return existing;

    // Never query coordinates inside Home Privacy Mask
    if (homeMask.enabled && homeMask.center && homeMask.radiusKm > 0) {
      if (haversineKm(homeMask.center.lat, homeMask.center.lng, lat, lng) <= homeMask.radiusKm + 1.5) {
        this.cache.set(key, null);
        return Promise.resolve(null);
      }
    }

    const rLat = Math.round(lat * 20) / 20;
    const rLng = Math.round(lng * 20) / 20;
    const url = `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${rLat}&longitude=${rLng}&localityLanguage=en`;

    const p = fetch(url, { referrerPolicy: 'no-referrer' })
      .then(async (res) => {
        if (!res.ok) return null;
        const data = (await res.json()) as BigDataCloudResponse;
        const name = (data.locality || data.city || '').trim();
        const region = (data.principalSubdivision || data.countryName || '').trim();
        if (!name && !region) return null;
        const place: ResolvedPlace = {
          name: name || region,
          region,
          displayShort: name && region && name !== region ? `${name}, ${region}` : name || region,
        };
        this.cache.set(key, place);
        this.onUpdate?.();
        return place;
      })
      .catch(() => {
        this.cache.set(key, null);
        return null;
      })
      .finally(() => {
        this.inFlight.delete(key);
      });

    this.inFlight.set(key, p);
    return p;
  }

  public async prefetchTrips(trips: Trip[], homeMask: HomeMaskConfig, limit = 24): Promise<void> {
    const coords: Array<{ lat: number; lng: number }> = [];
    const seen = new Set<string>();

    for (const trip of trips.slice(0, limit)) {
      if (trip.points.length === 0) continue;
      for (const pt of [trip.points[0], trip.points[trip.points.length - 1]]) {
        const key = this.getKey(pt.lat, pt.lng);
        if (seen.has(key) || this.cache.has(key)) continue;
        seen.add(key);
        coords.push({ lat: pt.lat, lng: pt.lng });
      }
    }

    const batchSize = 3;
    for (let i = 0; i < coords.length; i += batchSize) {
      await Promise.allSettled(
        coords.slice(i, i + batchSize).map((c) => this.requestPoint(c.lat, c.lng, homeMask))
      );
      if (i + batchSize < coords.length) {
        await new Promise<void>((r) => setTimeout(r, 80));
      }
    }
  }

  public getLoadedCount(): number {
    let n = 0;
    for (const v of this.cache.values()) {
      if (v) n++;
    }
    return n;
  }

  public clear(): void {
    this.cache.clear();
    this.inFlight.clear();
  }
}
