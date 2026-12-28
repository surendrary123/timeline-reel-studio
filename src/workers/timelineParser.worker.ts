/// <reference lib="webworker" />
import type {
  ActivityKind,
  GeoPoint,
  SchemaKind,
  Trip,
  WorkerRequestMessage,
  WorkerResponseMessage,
} from '../types/timeline';
import {
  buildCumulativeDistances,
  haversineKm,
  interpolateArcPoints,
  isValidLatLng,
  simplifyPointsByDistance,
} from '../utils/geo';

function post(msg: WorkerResponseMessage) {
  self.postMessage(msg);
}

/** Parse Google coordinate strings like "37.7749°, -122.4194°" or "geo:37.7749,-122.4194" */
function parseLatLngString(raw: unknown): { lat: number; lng: number } | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw
    .trim()
    .replace(/^geo:/i, '')
    .replace(/°/g, '')
    .replace(/\s+/g, '');
  const parts = cleaned.split(',');
  if (parts.length < 2) return null;
  const lat = Number.parseFloat(parts[0]);
  const lng = Number.parseFloat(parts[1]);
  if (!isValidLatLng(lat, lng)) return null;
  return { lat, lng };
}

function parseE7Location(obj: unknown): { lat: number; lng: number } | null {
  if (!obj || typeof obj !== 'object') return null;
  const rec = obj as Record<string, unknown>;
  if (typeof rec.latitudeE7 === 'number' && typeof rec.longitudeE7 === 'number') {
    const lat = rec.latitudeE7 / 1e7;
    const lng = rec.longitudeE7 / 1e7;
    return isValidLatLng(lat, lng) ? { lat, lng } : null;
  }
  if (typeof rec.latE7 === 'number' && typeof rec.lngE7 === 'number') {
    const lat = rec.latE7 / 1e7;
    const lng = rec.lngE7 / 1e7;
    return isValidLatLng(lat, lng) ? { lat, lng } : null;
  }
  if (typeof rec.lat === 'number' && typeof rec.lng === 'number') {
    return isValidLatLng(rec.lat, rec.lng) ? { lat: rec.lat, lng: rec.lng } : null;
  }
  if (typeof rec.latitude === 'number' && typeof rec.longitude === 'number') {
    return isValidLatLng(rec.latitude, rec.longitude)
      ? { lat: rec.latitude, lng: rec.longitude }
      : null;
  }
  if (typeof rec.latLng === 'string') {
    return parseLatLngString(rec.latLng);
  }
  return null;
}

function parseTimestamp(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw > 1e11 ? raw : raw * 1000;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (/^\d+$/.test(trimmed)) {
      const n = Number(trimmed);
      if (Number.isFinite(n)) return n > 1e11 ? n : n * 1000;
    }
    const parsed = Date.parse(trimmed);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function normalizeActivityKind(raw: unknown): { kind: ActivityKind; explicit: boolean } {
  if (typeof raw !== 'string') return { kind: 'TRIP', explicit: false };
  const upper = raw.toUpperCase();
  if (upper.includes('UNKNOWN') || upper.includes('STILL')) {
    return { kind: 'TRIP', explicit: false };
  }
  if (upper.includes('FLY') || upper.includes('FLIGHT') || upper.includes('AIR')) {
    return { kind: 'FLIGHT', explicit: true };
  }
  if (upper.includes('MOTORCYCLE')) {
    return { kind: 'MOTORCYCLE', explicit: true };
  }
  if (upper.includes('TRAIN') || upper.includes('RAIL') || upper.includes('SUBWAY')) {
    return { kind: 'TRAIN', explicit: true };
  }
  if (upper.includes('FERRY') || upper.includes('BOAT') || upper.includes('SHIP')) {
    return { kind: 'FERRY', explicit: true };
  }
  if (upper.includes('CYCL') || upper.includes('BIK')) {
    return { kind: 'CYCLE', explicit: true };
  }
  if (upper.includes('WALK') || upper.includes('RUN') || upper.includes('HIK')) {
    return { kind: 'WALK', explicit: true };
  }
  if (upper.includes('BUS') || upper.includes('TRAM') || upper.includes('TRANSIT')) {
    return { kind: 'TRANSIT', explicit: true };
  }
  if (upper.includes('DRIV') || upper.includes('VEHICLE') || upper.includes('CAR')) {
    return { kind: 'DRIVE', explicit: true };
  }
  return { kind: 'TRIP', explicit: false };
}

interface RawSegment {
  points: GeoPoint[];
  startTime: number;
  endTime: number;
  activity: ActivityKind;
  hasExplicitMode: boolean;
  distanceHintKm?: number;
  label?: string;
}

function sanitizePoints(points: GeoPoint[], activity: ActivityKind): GeoPoint[] {
  if (points.length <= 1) return points;
  const sorted = points
    .filter((p) => isValidLatLng(p.lat, p.lng) && Number.isFinite(p.time))
    .sort((a, b) => a.time - b.time);

  if (sorted.length <= 1) return sorted;

  const out: GeoPoint[] = [sorted[0]];
  const maxSpeedKmh = activity === 'FLIGHT' ? 1400 : 420;

  for (let i = 1; i < sorted.length; i++) {
    const prev = out[out.length - 1];
    const curr = sorted[i];
    const dist = haversineKm(prev.lat, prev.lng, curr.lat, curr.lng);
    if (dist < 0.02) continue; // ignore tiny GPS jitter (<20m)

    const dtHours = Math.max((curr.time - prev.time) / 3_600_000, 1 / 3600);
    const speedKmh = dist / dtHours;

    // Filter single obvious teleportation glitches unless points are far apart in time
    if (speedKmh > maxSpeedKmh && dtHours < 0.5 && dist < 300) {
      continue;
    }

    out.push(curr);
  }

  return out;
}

function extractSemanticSegments(
  segments: unknown[],
  outSegments: RawSegment[],
  onProgress: (ratio: number) => void
): number {
  let pointsRead = 0;
  const total = segments.length || 1;
  const reportEvery = Math.max(1, Math.floor(total / 30));

  for (let i = 0; i < segments.length; i++) {
    if (i % reportEvery === 0) onProgress(i / total);
    const seg = segments[i];
    if (!seg || typeof seg !== 'object') continue;
    const rec = seg as Record<string, unknown>;

    const segStart = parseTimestamp(rec.startTime) ?? 0;
    const segEnd = parseTimestamp(rec.endTime) ?? segStart;

    // 1. timelinePath
    if (Array.isArray(rec.timelinePath) && rec.timelinePath.length > 0) {
      const pts: GeoPoint[] = [];
      for (const item of rec.timelinePath) {
        if (!item || typeof item !== 'object') continue;
        const pRec = item as Record<string, unknown>;
        const coord = parseLatLngString(pRec.point) ?? parseE7Location(pRec);
        const t = parseTimestamp(pRec.time) ?? segStart;
        if (coord) {
          pts.push({ lat: coord.lat, lng: coord.lng, time: t });
          pointsRead++;
        }
      }
      if (pts.length >= 2) {
        outSegments.push({
          points: pts,
          startTime: pts[0].time || segStart,
          endTime: pts[pts.length - 1].time || segEnd,
          activity: 'TRIP',
          hasExplicitMode: false,
        });
      }
    }

    // 2. activity
    if (rec.activity && typeof rec.activity === 'object') {
      const act = rec.activity as Record<string, unknown>;
      const startObj = act.start as Record<string, unknown> | undefined;
      const endObj = act.end as Record<string, unknown> | undefined;
      const startCoord = startObj ? parseLatLngString(startObj.latLng) ?? parseE7Location(startObj) : null;
      const endCoord = endObj ? parseLatLngString(endObj.latLng) ?? parseE7Location(endObj) : null;
      const topCandidate = act.topCandidate as Record<string, unknown> | undefined;
      const { kind, explicit } = normalizeActivityKind(topCandidate?.type);
      const distanceMeters = typeof act.distanceMeters === 'number' ? act.distanceMeters : undefined;

      if (startCoord && endCoord && segStart > 0) {
        const startPt: GeoPoint = { lat: startCoord.lat, lng: startCoord.lng, time: segStart };
        const endPt: GeoPoint = {
          lat: endCoord.lat,
          lng: endCoord.lng,
          time: segEnd >= segStart ? segEnd : segStart + 60_000,
        };
        const straightDist = haversineKm(startPt.lat, startPt.lng, endPt.lat, endPt.lng);
        pointsRead += 2;
        if (straightDist > 0.15) {
          const pts =
            kind === 'FLIGHT' || kind === 'FERRY'
              ? interpolateArcPoints(startPt, endPt, 18, kind === 'FLIGHT' ? 0.12 : 0.04)
              : [startPt, endPt];
          outSegments.push({
            points: pts,
            startTime: startPt.time,
            endTime: endPt.time,
            activity: kind,
            hasExplicitMode: explicit,
            distanceHintKm: distanceMeters ? distanceMeters / 1000 : undefined,
          });
        }
      }
    }

    // 3. visit (extract single anchor point only for sparse files)
    if (rec.visit && typeof rec.visit === 'object') {
      const visit = rec.visit as Record<string, unknown>;
      const tc = visit.topCandidate as Record<string, unknown> | undefined;
      const loc = tc?.placeLocation as Record<string, unknown> | undefined;
      const coord = loc ? parseLatLngString(loc.latLng) ?? parseE7Location(loc) : null;
      if (coord && segStart > 0) {
        pointsRead++;
      }
    }
  }

  return pointsRead;
}

function extractTimelineObjects(
  items: unknown[],
  outSegments: RawSegment[],
  onProgress: (ratio: number) => void
): number {
  let pointsRead = 0;
  const total = items.length || 1;
  const reportEvery = Math.max(1, Math.floor(total / 30));

  for (let i = 0; i < items.length; i++) {
    if (i % reportEvery === 0) onProgress(i / total);
    const obj = items[i];
    if (!obj || typeof obj !== 'object') continue;
    const rec = obj as Record<string, unknown>;

    if (rec.activitySegment && typeof rec.activitySegment === 'object') {
      const act = rec.activitySegment as Record<string, unknown>;
      const duration = act.duration as Record<string, unknown> | undefined;
      const startTime = parseTimestamp(duration?.startTimestamp ?? duration?.startTimestampMs) ?? 0;
      const endTime = parseTimestamp(duration?.endTimestamp ?? duration?.endTimestampMs) ?? startTime;
      const { kind, explicit } = normalizeActivityKind(act.activityType);
      const distanceMeters = typeof act.distance === 'number' ? act.distance : undefined;

      const pts: GeoPoint[] = [];
      const startCoord = parseE7Location(act.startLocation);
      const endCoord = parseE7Location(act.endLocation);

      if (startCoord && startTime > 0) {
        pts.push({ lat: startCoord.lat, lng: startCoord.lng, time: startTime });
        pointsRead++;
      }

      // Prefer simplifiedRawPath if present, otherwise waypointPath
      const rawPath = act.simplifiedRawPath as Record<string, unknown> | undefined;
      if (Array.isArray(rawPath?.points) && rawPath.points.length > 0) {
        for (const p of rawPath.points) {
          const coord = parseE7Location(p);
          const pRec = p as Record<string, unknown>;
          const t = parseTimestamp(pRec.timestamp ?? pRec.timestampMs) ?? startTime;
          if (coord) {
            pts.push({ lat: coord.lat, lng: coord.lng, time: t });
            pointsRead++;
          }
        }
      } else {
        const wp = act.waypointPath as Record<string, unknown> | undefined;
        if (Array.isArray(wp?.waypoints) && wp.waypoints.length > 0) {
          const wpLen = wp.waypoints.length;
          for (let w = 0; w < wpLen; w++) {
            const coord = parseE7Location(wp.waypoints[w]);
            if (coord) {
              const frac = (w + 1) / (wpLen + 1);
              pts.push({
                lat: coord.lat,
                lng: coord.lng,
                time: Math.round(startTime + (endTime - startTime) * frac),
              });
              pointsRead++;
            }
          }
        }
      }

      if (endCoord && endTime >= startTime && startTime > 0) {
        pts.push({ lat: endCoord.lat, lng: endCoord.lng, time: endTime });
        pointsRead++;
      }

      if (pts.length >= 2) {
        const finalPts =
          pts.length === 2 && (kind === 'FLIGHT' || kind === 'FERRY')
            ? interpolateArcPoints(pts[0], pts[1], 18, kind === 'FLIGHT' ? 0.12 : 0.04)
            : pts;

        outSegments.push({
          points: finalPts,
          startTime: finalPts[0].time,
          endTime: finalPts[finalPts.length - 1].time,
          activity: kind,
          hasExplicitMode: explicit,
          distanceHintKm: distanceMeters ? distanceMeters / 1000 : undefined,
        });
      }
    } else if (rec.placeVisit && typeof rec.placeVisit === 'object') {
      const visit = rec.placeVisit as Record<string, unknown>;
      const loc = parseE7Location(visit.location);
      if (loc) pointsRead++;
    }
  }

  return pointsRead;
}

function extractRawLocations(
  locations: unknown[],
  outSegments: RawSegment[],
  onProgress: (ratio: number) => void
): number {
  const rawPts: GeoPoint[] = [];
  const total = locations.length || 1;
  const reportEvery = Math.max(1, Math.floor(total / 30));

  for (let i = 0; i < locations.length; i++) {
    if (i % reportEvery === 0) onProgress(i / total);
    const loc = locations[i];
    const coord = parseE7Location(loc);
    if (!coord || !loc || typeof loc !== 'object') continue;
    const rec = loc as Record<string, unknown>;
    const t = parseTimestamp(rec.timestamp ?? rec.timestampMs);
    if (t === null) continue;
    rawPts.push({ lat: coord.lat, lng: coord.lng, time: t });
  }

  if (rawPts.length < 2) return rawPts.length;
  rawPts.sort((a, b) => a.time - b.time);

  // Split raw points into trips on > 4h time gap or year change
  const GAP_MS = 4 * 3600 * 1000;
  let bucket: GeoPoint[] = [rawPts[0]];

  const flushBucket = () => {
    if (bucket.length >= 2) {
      outSegments.push({
        points: bucket,
        startTime: bucket[0].time,
        endTime: bucket[bucket.length - 1].time,
        activity: 'TRIP',
        hasExplicitMode: false,
      });
    }
    bucket = [];
  };

  for (let i = 1; i < rawPts.length; i++) {
    const prev = bucket[bucket.length - 1];
    const curr = rawPts[i];
    const dt = curr.time - prev.time;
    const dist = haversineKm(prev.lat, prev.lng, curr.lat, curr.lng);
    const yearChanged =
      new Date(prev.time).getFullYear() !== new Date(curr.time).getFullYear();

    if (dt > GAP_MS || yearChanged) {
      flushBucket();
      bucket.push(curr);
      continue;
    }

    // Ignore micro-jitter (<50m)
    if (dist < 0.05) continue;

    // Ignore impossible spike (>1400 km/h)
    const dtHours = Math.max(dt / 3_600_000, 1 / 3600);
    if (dist / dtHours > 1400 && dtHours < 0.5) continue;

    bucket.push(curr);
  }
  flushBucket();

  return rawPts.length;
}

/** Merge chronologically close segments into cohesive multi-stop trips for cleaner reels */
function groupIntoTrips(rawSegments: RawSegment[]): Trip[] {
  const valid = rawSegments
    .map((s) => ({ ...s, points: sanitizePoints(s.points, s.activity) }))
    .filter((s) => s.points.length >= 2 && s.startTime > 0)
    .sort((a, b) => a.startTime - b.startTime);

  if (valid.length === 0) return [];

  const MERGE_GAP_MS = 5 * 3600 * 1000; // 5h gap splits into a new colored trip
  const MAX_STITCH_KM = 80; // avoid merging across huge teleport gaps

  const merged: Array<{
    points: GeoPoint[];
    startTime: number;
    endTime: number;
    activity: ActivityKind;
    hasExplicitMode: boolean;
    year: number;
  }> = [];

  for (const seg of valid) {
    // Split into a new trip if the year changes within the merged segment (keeps every year intact!)
    const segYear = new Date(seg.startTime).getFullYear();
    const last = merged[merged.length - 1];

    if (last && last.year === segYear) {
      const gapMs = seg.startTime - last.endTime;
      const lastPt = last.points[last.points.length - 1];
      const firstPt = seg.points[0];
      const stitchKm = haversineKm(lastPt.lat, lastPt.lng, firstPt.lat, firstPt.lng);

      // Avoid merging flights into drives to preserve crisp distinct flight arcs
      const isFlightBoundary = seg.activity === 'FLIGHT' || last.activity === 'FLIGHT';

      if (gapMs >= -60_000 && gapMs <= MERGE_GAP_MS && stitchKm <= MAX_STITCH_KM && !isFlightBoundary) {
        // Deduplicate very close overlap points
        for (const p of seg.points) {
          const tail = last.points[last.points.length - 1];
          if (haversineKm(tail.lat, tail.lng, p.lat, p.lng) >= 0.03) {
            last.points.push(p);
          }
        }
        last.endTime = Math.max(last.endTime, seg.endTime);
        if (!last.hasExplicitMode && seg.hasExplicitMode) {
          last.activity = seg.activity;
          last.hasExplicitMode = true;
        }
        continue;
      }
    }

    merged.push({
      points: [...seg.points],
      startTime: seg.startTime,
      endTime: seg.endTime,
      activity: seg.activity,
      hasExplicitMode: seg.hasExplicitMode,
      year: segYear,
    });
  }

  // Finalize trips with simplified geometry, cumulative distances, and stable color indices per year
  const yearColorCounter = new Map<number, number>();
  const trips: Trip[] = [];

  for (let i = 0; i < merged.length; i++) {
    const m = merged[i];
    const simplified = simplifyPointsByDistance(m.points, 220);
    if (simplified.length < 2) continue;

    const cumDistKm = buildCumulativeDistances(simplified);
    const totalKm = cumDistKm[cumDistKm.length - 1] ?? 0;
    if (totalKm < 0.2) continue;

    const cIdx = yearColorCounter.get(m.year) ?? 0;
    yearColorCounter.set(m.year, cIdx + 1);

    trips.push({
      id: `trip-${m.year}-${i}`,
      year: m.year,
      startTime: simplified[0].time,
      endTime: simplified[simplified.length - 1].time,
      distanceKm: totalKm,
      points: simplified,
      cumDistKm,
      activity: m.activity,
      hasExplicitMode: m.hasExplicitMode,
      colorIndex: cIdx,
    });
  }

  return trips;
}

async function readFileWithProgress(file: File): Promise<string> {
  const totalBytes = file.size || 1;
  // Use streaming read when available so large 50-150 MB files show smooth progress
  if (typeof file.stream === 'function') {
    const reader = file.stream().getReader();
    const decoder = new TextDecoder('utf-8');
    const chunks: string[] = [];
    let loaded = 0;
    let lastReport = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        loaded += value.byteLength;
        chunks.push(decoder.decode(value, { stream: true }));
        const now = performance.now();
        if (now - lastReport > 60 || loaded >= totalBytes) {
          lastReport = now;
          const pct = Math.min(40, Math.round((loaded / totalBytes) * 40));
          post({
            type: 'PROGRESS',
            phase: 'reading',
            progress: pct,
            detail: `Reading locally… ${(loaded / (1024 * 1024)).toFixed(1)} / ${(totalBytes / (1024 * 1024)).toFixed(1)} MB`,
          });
        }
      }
    }
    chunks.push(decoder.decode());
    return chunks.join('');
  }

  post({
    type: 'PROGRESS',
    phase: 'reading',
    progress: 20,
    detail: 'Reading file in memory…',
  });
  return file.text();
}

self.onmessage = async (event: MessageEvent<WorkerRequestMessage>) => {
  const msg = event.data;
  if (msg.type !== 'PARSE_FILE') return;

  const t0 = performance.now();
  const { file } = msg;

  try {
    const text = await readFileWithProgress(file);

    post({
      type: 'PROGRESS',
      phase: 'parsing',
      progress: 48,
      detail: 'Parsing JSON locally inside Web Worker…',
    });

    let root: unknown;
    try {
      root = JSON.parse(text);
    } catch {
      throw new Error(
        'Could not parse JSON. Make sure you selected an uncompressed Timeline.json or Location History JSON file.'
      );
    }

    post({
      type: 'PROGRESS',
      phase: 'extracting',
      progress: 60,
      detail: 'Detecting Google Timeline schema…',
    });

    const rawSegments: RawSegment[] = [];
    let totalPointsRead = 0;
    let schemasFound = 0;
    let detectedSchema: SchemaKind = 'unknown';

    if (Array.isArray(root)) {
      // Some exports are a bare array of semanticSegments or timelineObjects
      const sample = root[0] as Record<string, unknown> | undefined;
      if (sample && ('timelinePath' in sample || 'activity' in sample || 'visit' in sample)) {
        detectedSchema = 'semanticSegments';
        totalPointsRead += extractSemanticSegments(root, rawSegments, (r) =>
          post({
            type: 'PROGRESS',
            phase: 'extracting',
            progress: 60 + Math.round(r * 25),
            detail: `Reading semanticSegments (${Math.round(r * 100)}%)…`,
          })
        );
      } else if (sample && ('activitySegment' in sample || 'placeVisit' in sample)) {
        detectedSchema = 'timelineObjects';
        totalPointsRead += extractTimelineObjects(root, rawSegments, (r) =>
          post({
            type: 'PROGRESS',
            phase: 'extracting',
            progress: 60 + Math.round(r * 25),
            detail: `Reading timelineObjects (${Math.round(r * 100)}%)…`,
          })
        );
      } else {
        detectedSchema = 'rawLocations';
        totalPointsRead += extractRawLocations(root, rawSegments, (r) =>
          post({
            type: 'PROGRESS',
            phase: 'extracting',
            progress: 60 + Math.round(r * 25),
            detail: `Reading location records (${Math.round(r * 100)}%)…`,
          })
        );
      }
    } else if (root && typeof root === 'object') {
      const obj = root as Record<string, unknown>;

      if (Array.isArray(obj.semanticSegments)) {
        schemasFound++;
        detectedSchema = 'semanticSegments';
        totalPointsRead += extractSemanticSegments(obj.semanticSegments, rawSegments, (r) =>
          post({
            type: 'PROGRESS',
            phase: 'extracting',
            progress: 60 + Math.round(r * 25),
            detail: `Extracting semanticSegments (${Math.round(r * 100)}%)…`,
          })
        );
      }

      if (Array.isArray(obj.timelineObjects)) {
        schemasFound++;
        detectedSchema = schemasFound > 1 ? 'mixed' : 'timelineObjects';
        totalPointsRead += extractTimelineObjects(obj.timelineObjects, rawSegments, (r) =>
          post({
            type: 'PROGRESS',
            phase: 'extracting',
            progress: 60 + Math.round(r * 25),
            detail: `Extracting timelineObjects (${Math.round(r * 100)}%)…`,
          })
        );
      }

      if (Array.isArray(obj.locations)) {
        schemasFound++;
        detectedSchema = schemasFound > 1 ? 'mixed' : 'rawLocations';
        totalPointsRead += extractRawLocations(obj.locations, rawSegments, (r) =>
          post({
            type: 'PROGRESS',
            phase: 'extracting',
            progress: 60 + Math.round(r * 25),
            detail: `Extracting raw locations (${Math.round(r * 100)}%)…`,
          })
        );
      }
    }

    // Release parsed JSON reference promptly for GC
    root = null;

    post({
      type: 'PROGRESS',
      phase: 'grouping',
      progress: 89,
      detail: 'Grouping trips & filtering GPS jitter…',
    });

    const trips = groupIntoTrips(rawSegments);
    if (trips.length === 0) {
      throw new Error(
        'No travel paths were found in this file. Supported schemas: modern semanticSegments, legacy timelineObjects, and raw locations.'
      );
    }

    const years = Array.from(new Set(trips.map((t) => t.year))).sort((a, b) => b - a);

    post({
      type: 'PROGRESS',
      phase: 'done',
      progress: 100,
      detail: `Ready — ${trips.length} trips across ${years.length} year${years.length === 1 ? '' : 's'}`,
    });

    post({
      type: 'RESULT',
      payload: {
        trips,
        stats: {
          fileName: file.name,
          fileSizeBytes: file.size,
          schema: detectedSchema,
          totalPointsRead,
          totalTripsExtracted: trips.length,
          years,
          parseDurationMs: Math.round(performance.now() - t0),
        },
      },
    });
  } catch (err) {
    post({
      type: 'ERROR',
      message: err instanceof Error ? err.message : 'Unexpected error while parsing file.',
    });
  }
};
