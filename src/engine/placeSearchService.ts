export interface PlaceSearchResult {
  id: string;
  name: string;
  subtitle: string;
  displayLabel: string;
  lat: number;
  lng: number;
}

interface PhotonFeature {
  geometry?: {
    coordinates?: [number, number]; // [lng, lat]
  };
  properties?: {
    osm_id?: number;
    osm_type?: string;
    name?: string;
    locality?: string;
    district?: string;
    county?: string;
    city?: string;
    state?: string;
    country?: string;
    osm_value?: string;
  };
}

interface PhotonResponse {
  features?: PhotonFeature[];
}

/**
 * Free, keyless, CORS-safe global place search powered by Photon (OpenStreetMap).
 * Searches millions of villages, mandals, taluks, towns, suburbs, cities, and landmarks.
 * Zero API keys, $0 cost, Access-Control-Allow-Origin: *.
 */
export async function searchPlacesWorldwide(
  query: string,
  limit = 7,
  signal?: AbortSignal
): Promise<PlaceSearchResult[]> {
  const q = query.trim();
  if (q.length < 2) return [];

  const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=${limit}&lang=en`;
  try {
    const res = await fetch(url, { signal, referrerPolicy: 'no-referrer' });
    if (!res.ok) return [];
    const data = (await res.json()) as PhotonResponse;
    const features = data.features ?? [];

    const out: PlaceSearchResult[] = [];
    const seen = new Set<string>();

    for (const f of features) {
      const coords = f.geometry?.coordinates;
      const p = f.properties;
      if (!coords || coords.length < 2 || !p) continue;
      const [lng, lat] = coords;
      const name = (p.name || p.city || p.locality || '').trim();
      if (!name || !Number.isFinite(lat) || !Number.isFinite(lng)) continue;

      const subParts = [p.county || p.district || p.city, p.state, p.country]
        .filter((s): s is string => Boolean(s && s.trim() && s.trim().toLowerCase() !== name.toLowerCase()))
        .map((s) => s.trim());
      const uniqueSub = Array.from(new Set(subParts)).slice(0, 3);
      const subtitle = uniqueSub.join(', ');
      const displayLabel = p.state ? `${name}, ${p.state}` : p.country ? `${name}, ${p.country}` : name;

      const dedupeKey = `${name.toLowerCase()}|${subtitle.toLowerCase()}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      out.push({
        id: `${p.osm_type ?? 'n'}-${p.osm_id ?? `${lat.toFixed(4)},${lng.toFixed(4)}`}`,
        name,
        subtitle,
        displayLabel,
        lat,
        lng,
      });
    }

    return out;
  } catch {
    return [];
  }
}
