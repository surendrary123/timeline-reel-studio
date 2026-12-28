import type { GeoPoint, Trip } from '../types/timeline';

const EARTH_RADIUS_KM = 6371;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

export function haversineKm(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const dLat = (bLat - aLat) * DEG_TO_RAD;
  const dLng = (bLng - aLng) * DEG_TO_RAD;
  const lat1 = aLat * DEG_TO_RAD;
  const lat2 = bLat * DEG_TO_RAD;

  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLng * sinLng;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function buildCumulativeDistances(points: GeoPoint[]): number[] {
  const cum: number[] = new Array(points.length);
  if (points.length === 0) return cum;
  cum[0] = 0;
  for (let i = 1; i < points.length; i++) {
    cum[i] =
      cum[i - 1] +
      haversineKm(points[i - 1].lat, points[i - 1].lng, points[i].lat, points[i].lng);
  }
  return cum;
}

export function isValidLatLng(lat: number, lng: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -85.0511 &&
    lat <= 85.0511 &&
    lng >= -180 &&
    lng <= 180 &&
    !(Math.abs(lat) < 0.0001 && Math.abs(lng) < 0.0001)
  );
}

/** Clamp latitude to Web Mercator limits */
export function clampLat(lat: number): number {
  return Math.max(-85.05112878, Math.min(85.05112878, lat));
}

/** Convert lat/lng to normalized Web Mercator world coordinates in [0, 1] */
export function latLngToWorld(lat: number, lng: number): { x: number; y: number } {
  const clamped = clampLat(lat);
  const x = (lng + 180) / 360;
  const sinLat = Math.sin(clamped * DEG_TO_RAD);
  const y = 0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI);
  return { x, y };
}

/** Convert normalized Web Mercator world coordinates back to lat/lng */
export function worldToLatLng(x: number, y: number): { lat: number; lng: number } {
  const lng = x * 360 - 180;
  const n = Math.PI - 2 * Math.PI * y;
  const lat = RAD_TO_DEG * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
  return { lat, lng };
}

export interface WorldBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

export function computeWorldBounds(points: Array<{ lat: number; lng: number }>): WorldBounds {
  if (points.length === 0) {
    return { minX: 0.45, maxX: 0.55, minY: 0.3, maxY: 0.45 };
  }
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  for (const p of points) {
    const w = latLngToWorld(p.lat, p.lng);
    if (w.x < minX) minX = w.x;
    if (w.x > maxX) maxX = w.x;
    if (w.y < minY) minY = w.y;
    if (w.y > maxY) maxY = w.y;
  }

  return { minX, maxX, minY, maxY };
}

export function computeTripsWorldBounds(trips: Trip[]): WorldBounds {
  if (trips.length === 0) {
    return { minX: 0.45, maxX: 0.55, minY: 0.3, maxY: 0.45 };
  }
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  for (const trip of trips) {
    for (const p of trip.points) {
      const w = latLngToWorld(p.lat, p.lng);
      if (w.x < minX) minX = w.x;
      if (w.x > maxX) maxX = w.x;
      if (w.y < minY) minY = w.y;
      if (w.y > maxY) maxY = w.y;
    }
  }
  return { minX, maxX, minY, maxY };
}

/** Calculate camera center (world) & zoom level to fit bounds cleanly inside safe viewport rect */
export function fitBoundsToCamera(
  bounds: WorldBounds,
  safeWidth: number,
  safeHeight: number,
  minZoom = 2.2,
  maxZoom = 12.2,
  tileSize = 256
): { x: number; y: number; zoom: number } {
  const spanX = Math.max(bounds.maxX - bounds.minX, 1e-5);
  const spanY = Math.max(bounds.maxY - bounds.minY, 1e-5);

  const zoomX = Math.log2(safeWidth / (spanX * tileSize));
  const zoomY = Math.log2(safeHeight / (spanY * tileSize));
  const zoom = Math.max(minZoom, Math.min(maxZoom, Math.min(zoomX, zoomY)));

  return {
    x: (bounds.minX + bounds.maxX) / 2,
    y: (bounds.minY + bounds.maxY) / 2,
    zoom,
  };
}

/** Smoothly downsample a dense array of GeoPoints preserving endpoints and significant shape */
export function simplifyPointsByDistance(points: GeoPoint[], maxPoints = 220): GeoPoint[] {
  if (points.length <= maxPoints) return points;
  const result: GeoPoint[] = [points[0]];
  const step = (points.length - 1) / (maxPoints - 1);
  for (let i = 1; i < maxPoints - 1; i++) {
    result.push(points[Math.round(i * step)]);
  }
  result.push(points[points.length - 1]);
  return result;
}

/** Generate a curved great-circle-like arc between two lat/lng points for long gaps/flights */
export function interpolateArcPoints(
  start: GeoPoint,
  end: GeoPoint,
  segments = 20,
  arcLift = 0.08
): GeoPoint[] {
  const out: GeoPoint[] = [];
  const dLat = end.lat - start.lat;
  const dLng = end.lng - start.lng;
  const dist = Math.hypot(dLat, dLng);
  // Perpendicular vector for subtle visual arc
  const nx = dist > 0 ? -dLng / dist : 0;
  const ny = dist > 0 ? dLat / dist : 0;
  const lift = dist * arcLift;

  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    const bulge = Math.sin(Math.PI * t) * lift;
    out.push({
      lat: clampLat(start.lat + dLat * t + nx * bulge),
      lng: start.lng + dLng * t + ny * bulge,
      time: start.time + (end.time - start.time) * t,
    });
  }
  return out;
}

export function formatMonthDay(epochMs: number): string {
  const d = new Date(epochMs);
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }).toUpperCase();
}

export function formatMonthYear(epochMs: number): string {
  const d = new Date(epochMs);
  return d.toLocaleDateString('en-US', { month: 'short', year: 'numeric' }).toUpperCase();
}

export function formatKm(km: number): string {
  if (km >= 1000) {
    return Math.round(km).toLocaleString(undefined);
  }
  if (km >= 100) {
    return Math.round(km).toString();
  }
  return km.toFixed(1);
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Format selected years cleanly for titles & filenames (e.g. "2026", "2024–2026", "2024, 2026") */
export function formatYearsLabel(years: number[], separator = '–'): string {
  if (years.length === 0) return String(new Date().getFullYear());
  const sorted = Array.from(new Set(years)).sort((a, b) => a - b);
  if (sorted.length === 1) return String(sorted[0]);
  const isContiguous = sorted.every((y, i) => i === 0 || y === sorted[i - 1] + 1);
  if (isContiguous) return `${sorted[0]}${separator}${sorted[sorted.length - 1]}`;
  if (sorted.length <= 3) return sorted.join(', ');
  return `${sorted[0]}${separator}${sorted[sorted.length - 1]}`;
}
