import type { Trip } from '../types/timeline';

/**
 * Export filtered (and privacy-masked) trips as standard GeoJSON FeatureCollection.
 * Runs 100% locally in browser memory.
 */
export function buildGeoJson(trips: Trip[], year: number): string {
  const features = trips.map((trip) => ({
    type: 'Feature' as const,
    properties: {
      id: trip.id,
      year: trip.year,
      activity: trip.activity,
      distanceKm: Number(trip.distanceKm.toFixed(2)),
      startTime: new Date(trip.startTime).toISOString(),
      endTime: new Date(trip.endTime).toISOString(),
      ...(trip.label ? { label: trip.label } : {}),
    },
    geometry: {
      type: 'LineString' as const,
      coordinates: trip.points.map((p) => [
        Number(p.lng.toFixed(5)),
        Number(p.lat.toFixed(5)),
      ]),
    },
  }));

  return JSON.stringify(
    {
      type: 'FeatureCollection',
      metadata: {
        generator: 'Timeline Reel Studio (100% Local)',
        year,
        tripCount: trips.length,
      },
      features,
    },
    null,
    2
  );
}

function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Export filtered (and privacy-masked) trips as standard GPX 1.1 XML.
 * Runs 100% locally in browser memory.
 */
export function buildGpx(trips: Trip[], year: number): string {
  const tracks = trips
    .map((trip, i) => {
      const name = escapeXml(trip.label ?? `Trip ${i + 1} (${trip.activity})`);
      const trkpts = trip.points
        .map(
          (p) =>
            `      <trkpt lat="${p.lat.toFixed(5)}" lon="${p.lng.toFixed(5)}"><time>${new Date(p.time).toISOString()}</time></trkpt>`
        )
        .join('\n');
      return `  <trk>\n    <name>${name}</name>\n    <type>${escapeXml(trip.activity)}</type>\n    <trkseg>\n${trkpts}\n    </trkseg>\n  </trk>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Timeline Reel Studio" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata>
    <name>Timeline Reel ${year}</name>
    <desc>Exported locally with zero server uploads.</desc>
  </metadata>
${tracks}
</gpx>
`;
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    a.remove();
    URL.revokeObjectURL(url);
  }, 5000);
}
