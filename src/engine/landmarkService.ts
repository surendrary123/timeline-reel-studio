import type { HomeMaskConfig, LandmarkCardData, Trip } from '../types/timeline';
import { haversineKm } from '../utils/geo';

interface WikiPage {
  pageid?: number;
  title?: string;
  description?: string;
  length?: number;
  pageimage?: string;
  thumbnail?: { source?: string; width?: number; height?: number };
}

interface CommonsImageInfo {
  extmetadata?: {
    LicenseShortName?: { value?: string };
    Artist?: { value?: string };
    LicenseUrl?: { value?: string };
  };
}

/** Allowed free/open licenses with zero copyright risk (excludes NC, ND, Fair Use, unknown). */
const ALLOWED_LICENSE_RE =
  /^(public\s*domain|pd([-\s]|$)|cc0|cc[-\s]?zero|cc[-\s]?by(\s|$|[-\d.])|cc[-\s]?by[-\s]?sa(\s|$|[-\d.])|fal|copyrighted\s+free\s+use|free\s+art)/i;
const FORBIDDEN_LICENSE_RE = /(non[-\s]?commercial|no[-\s]?deriv|\bnc\b|\bnd\b|fair\s*use|all\s*rights\s*reserved)/i;

const LANDMARK_BOOST_RE =
  /(tower|cathedral|basilica|palace|castle|bridge|museum|monument|memorial|gate|plaza|square|temple|mandir|masjid|mosque|gurudwara|stupa|ghat|haveli|qila|charminar|minar|baori|stepwell|ashram|dargah|vihara|chaitya|caves|gopuram|taj|mahal|shrine|citadel|fort|statue|opera|abbey|amphitheat|colosseum|duomo|sagrada|eiffel|pyramids|acropolis|alhambra|dome|observatory|lighthouse|arch|landmark|gardens?|park|sanctuary|harbou?r|bay|falls|beach|lake|peak|pass)/i;

const NOISE_PENALTY_RE =
  /(station|metro|subway|bus\s+stop|bus\s+depot|school|col·?legi|elementary|high\s+school|college|university|medical|clinic|hospital|company|ltd\.?|inc\.?|parking|supermarket|apartment|road|street|avenue|motorway|highway|district\s+of|constituency|lok\s+sabha|vidhan\s+sabha|assembly|division|municipality|municipal|ward|tehsil|taluk|colony|suburb|neighbourhood|neighborhood|administrative|secretariat|high\s+court|stadium|bhavan|x\s+roads)/i;

function stripHtml(raw: string | undefined): string {
  if (!raw) return '';
  return raw
    .replace(/<[^>]*>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isAllowedLicense(rawLicense: string | undefined): boolean {
  if (!rawLicense) return false;
  const cleaned = rawLicense.trim();
  if (!cleaned) return false;
  if (FORBIDDEN_LICENSE_RE.test(cleaned)) return false;
  return ALLOWED_LICENSE_RE.test(cleaned);
}

/** Map famous city-corridor demo trip labels to public landmark Wikipedia titles */
const DEMO_LANDMARK_TITLES: Record<string, string> = {
  'Lisbon → Madrid': 'Belém Tower',
  'Madrid → Barcelona': 'Royal Palace of Madrid',
  'Barcelona → Nice': 'Sagrada Família',
  'Nice → Zurich': 'Promenade des Anglais',
  'Zurich → Vienna': 'Grossmünster',
  'Vienna → Berlin': "St. Stephen's Cathedral, Vienna",
  'Berlin → Copenhagen': 'Brandenburg Gate',
  'Copenhagen → Amsterdam': 'The Little Mermaid (statue)',
  'Amsterdam → Paris': 'Eiffel Tower',
};

/**
 * In-memory, privacy-respecting, strictly copyright-cleared Landmark Photo Service.
 *
 * Privacy guarantees:
 *  - Never queries coordinates inside the user's Home Privacy Mask.
 *  - Rounds all personal coordinates to 0.1° (~11 km city level) before calling Wikipedia.
 *  - Caches only in RAM; wiped completely on Clear RAM or page unload.
 *
 * Copyright guarantees:
 *  - Queries Wikimedia Commons `imageinfo` metadata for EVERY photo.
 *  - Accepts ONLY Public Domain / CC0 / CC BY / CC BY-SA / FAL images.
 *  - Always provides cleaned author & license strings for on-canvas credit.
 *  - Loads thumbnails with crossOrigin="anonymous" so exported MP4/GIF/PNG never taint.
 */
export class LandmarkService {
  private cache = new Map<string, LandmarkCardData | null>();
  private userCards = new Map<string, LandmarkCardData>();
  private inFlight = new Map<string, Promise<LandmarkCardData | null>>();
  private onUpdate?: () => void;

  constructor(onUpdate?: () => void) {
    this.onUpdate = onUpdate;
  }

  /**
   * Attach a user's own local photo directly to a trip (100% RAM-only, never uploaded,
   * takes priority over Wikimedia lookups so ordinary personal travel memories shine).
   */
  public setUserPhoto(trip: Trip, file: File): Promise<LandmarkCardData | null> {
    return new Promise((resolve) => {
      const existing = this.userCards.get(trip.id);
      if (existing && existing.imageUrl.startsWith('blob:')) {
        URL.revokeObjectURL(existing.imageUrl);
      }

      const blobUrl = URL.createObjectURL(file);
      const img = new Image();
      const card: LandmarkCardData = {
        key: `user:${trip.id}`,
        title: trip.label ?? file.name.replace(/\.[^.]+$/, '').slice(0, 32),
        description: new Date(trip.startTime).toLocaleDateString('en-US', {
          month: 'short',
          day: 'numeric',
          year: 'numeric',
        }),
        imageUrl: blobUrl,
        img,
        status: 'loading',
        artist: 'Your Local Photo',
        license: 'Private RAM',
        isUserPhoto: true,
      };

      this.userCards.set(trip.id, card);

      img.onload = () => {
        card.status = 'loaded';
        this.onUpdate?.();
        resolve(card);
      };
      img.onerror = () => {
        card.status = 'error';
        URL.revokeObjectURL(blobUrl);
        this.userCards.delete(trip.id);
        resolve(null);
      };
      img.src = blobUrl;
    });
  }

  public removeUserPhoto(tripId: string): void {
    const existing = this.userCards.get(tripId);
    if (existing && existing.imageUrl.startsWith('blob:')) {
      URL.revokeObjectURL(existing.imageUrl);
    }
    this.userCards.delete(tripId);
    this.onUpdate?.();
  }

  public hasUserPhoto(tripId: string): boolean {
    return this.userCards.has(tripId);
  }

  public getKeyForTrip(trip: Trip): string {
    if (trip.isDemo && trip.label && DEMO_LANDMARK_TITLES[trip.label]) {
      return `demo:${DEMO_LANDMARK_TITLES[trip.label]}`;
    }
    const anchor = trip.points[trip.points.length - 1] ?? trip.points[0];
    if (!anchor) return `trip:${trip.id}`;
    // Round strictly to 0.1° (~11 km) so exact street addresses are NEVER transmitted
    const rLat = (Math.round(anchor.lat * 10) / 10).toFixed(1);
    const rLng = (Math.round(anchor.lng * 10) / 10).toFixed(1);
    return `geo:${rLat},${rLng}`;
  }

  public getCached(trip: Trip): LandmarkCardData | null {
    const userCard = this.userCards.get(trip.id);
    if (userCard && userCard.status === 'loaded') return userCard;
    return this.cache.get(this.getKeyForTrip(trip)) ?? null;
  }

  public requestForTrip(
    trip: Trip,
    homeMask: HomeMaskConfig,
    placeNameHint?: string | null
  ): Promise<LandmarkCardData | null> {
    const key = this.getKeyForTrip(trip);
    if (this.cache.has(key)) {
      return Promise.resolve(this.cache.get(key) ?? null);
    }
    const existing = this.inFlight.get(key);
    if (existing) return existing;

    const anchor = trip.points[trip.points.length - 1] ?? trip.points[0];
    if (!anchor) return Promise.resolve(null);

    // Never look up locations inside the user's Home Privacy Mask
    if (homeMask.enabled && homeMask.center && homeMask.radiusKm > 0) {
      const dist = haversineKm(homeMask.center.lat, homeMask.center.lng, anchor.lat, anchor.lng);
      if (dist <= homeMask.radiusKm + 2) {
        this.cache.set(key, null);
        return Promise.resolve(null);
      }
    }

    const promise = this.fetchCardForTrip(trip, key, placeNameHint).finally(() => {
      this.inFlight.delete(key);
    });
    this.inFlight.set(key, promise);
    return promise;
  }

  public async prefetchTrips(
    trips: Trip[],
    homeMask: HomeMaskConfig,
    limit = 16,
    placeNameResolver?: (trip: Trip) => string | null
  ): Promise<void> {
    // Deduplicate keys and fetch in gentle batches of 2 to respect Wikimedia's free rate limits
    const unique: Trip[] = [];
    const seen = new Set<string>();
    for (const trip of trips) {
      const key = this.getKeyForTrip(trip);
      if (seen.has(key)) continue;
      seen.add(key);
      unique.push(trip);
      if (unique.length >= limit) break;
    }

    const batchSize = 2;
    for (let i = 0; i < unique.length; i += batchSize) {
      const slice = unique.slice(i, i + batchSize);
      await Promise.allSettled(
        slice.map(async (trip) => {
          const hint = placeNameResolver?.(trip) ?? null;
          const card = await this.requestForTrip(trip, homeMask, hint);
          if (card && card.status === 'loading') {
            await new Promise<void>((resolve) => {
              const done = () => resolve();
              card.img.addEventListener('load', done, { once: true });
              card.img.addEventListener('error', done, { once: true });
              setTimeout(done, 3000);
            });
          }
        })
      );
      if (i + batchSize < unique.length) {
        await new Promise<void>((resolve) => setTimeout(resolve, 120));
      }
    }
  }

  private async fetchCardForTrip(
    trip: Trip,
    key: string,
    placeNameHint?: string | null
  ): Promise<LandmarkCardData | null> {
    try {
      let candidates: WikiPage[] = [];

      if (key.startsWith('demo:')) {
        const title = key.slice(5);
        candidates = await this.fetchByTitle(title);
      } else {
        const anchor = trip.points[trip.points.length - 1] ?? trip.points[0];
        const rLat = Math.round(anchor.lat * 10) / 10;
        const rLng = Math.round(anchor.lng * 10) / 10;
        candidates = await this.fetchByGeo(rLat, rLng, 12000);
        // If no famous landmark found within 12 km, widen to 25 km
        if (candidates.length === 0) {
          candidates = await this.fetchByGeo(rLat, rLng, 25000);
        }
        // Final fallback: direct Wikipedia lookup by resolved town/village/city name!
        if (candidates.length === 0 && placeNameHint) {
          const cleaned = placeNameHint.split('→').pop()?.split(',')[0]?.trim();
          if (cleaned) {
            candidates = await this.fetchByTitle(cleaned);
          }
        }
      }

      if (candidates.length === 0) {
        this.cache.set(key, null);
        return null;
      }

      // Check top candidates for a strictly copyright-safe Wikimedia Commons license
      const top = candidates.slice(0, 6);
      const licenses = await this.fetchCommonsLicenses(
        top.map((c) => c.pageimage).filter((v): v is string => Boolean(v))
      );

      for (const page of top) {
        const thumbUrl = page.thumbnail?.source;
        const fileName = page.pageimage;
        if (!thumbUrl || !fileName || !page.title) continue;

        const meta = licenses.get(this.normalizeFileName(fileName));
        if (!meta || !isAllowedLicense(meta.license)) continue;

        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.decoding = 'async';

        const card: LandmarkCardData = {
          key,
          title: page.title,
          description: (page.description ?? '').slice(0, 48),
          imageUrl: thumbUrl,
          img,
          status: 'loading',
          artist: meta.artist.slice(0, 28) || 'Wikimedia Commons',
          license: meta.license,
          licenseUrl: meta.licenseUrl,
        };

        this.cache.set(key, card);

        img.onload = () => {
          card.status = 'loaded';
          this.onUpdate?.();
        };
        img.onerror = () => {
          card.status = 'error';
        };
        img.src = thumbUrl;

        return card;
      }

      this.cache.set(key, null);
      return null;
    } catch {
      this.cache.set(key, null);
      return null;
    }
  }

  private normalizeFileName(name: string): string {
    return name.replace(/_/g, ' ').trim().toLowerCase();
  }

  private async fetchByTitle(title: string): Promise<WikiPage[]> {
    const url =
      `https://en.wikipedia.org/w/api.php?action=query` +
      `&titles=${encodeURIComponent(title)}` +
      `&prop=pageimages|description|info` +
      `&piprop=thumbnail|name&pithumbsize=320&redirects=1&format=json&origin=*`;
    const res = await fetch(url, { referrerPolicy: 'no-referrer' });
    if (!res.ok) return [];
    const data = (await res.json()) as { query?: { pages?: Record<string, WikiPage> } };
    const pages = Object.values(data.query?.pages ?? {});
    return pages.filter((p) => p.thumbnail?.source && p.pageimage);
  }

  private async fetchByGeo(lat: number, lng: number, radiusMeters = 10000): Promise<WikiPage[]> {
    const url =
      `https://en.wikipedia.org/w/api.php?action=query` +
      `&generator=geosearch&ggscoord=${lat}|${lng}` +
      `&ggsradius=${radiusMeters}&ggslimit=30` +
      `&prop=pageimages|description|info` +
      `&piprop=thumbnail|name&pithumbsize=320&format=json&origin=*`;
    const res = await fetch(url, { referrerPolicy: 'no-referrer' });
    if (!res.ok) return [];
    const data = (await res.json()) as { query?: { pages?: Record<string, WikiPage> } };
    const pages = Object.values(data.query?.pages ?? {}).filter(
      (p) => p.thumbnail?.source && p.pageimage && p.title
    );

    // Rank famous landmarks first (article length + landmark keywords), deprioritizing schools/streets
    return pages.sort((a, b) => this.scorePage(b) - this.scorePage(a));
  }

  private scorePage(p: WikiPage): number {
    const text = `${p.title ?? ''} ${p.description ?? ''}`;
    let score = Math.min(25000, p.length ?? 0) / 100;
    if (LANDMARK_BOOST_RE.test(text)) score += 160;
    if (NOISE_PENALTY_RE.test(text)) score -= 140;
    return score;
  }

  private async fetchCommonsLicenses(
    fileNames: string[]
  ): Promise<Map<string, { artist: string; license: string; licenseUrl?: string }>> {
    const map = new Map<string, { artist: string; license: string; licenseUrl?: string }>();
    if (fileNames.length === 0) return map;

    const titles = fileNames.map((f) => `File:${f.replace(/^File:/i, '')}`).join('|');
    const url =
      `https://commons.wikimedia.org/w/api.php?action=query` +
      `&titles=${encodeURIComponent(titles)}` +
      `&prop=imageinfo&iiprop=extmetadata` +
      `&iiextmetadatafilter=LicenseShortName|Artist|LicenseUrl` +
      `&format=json&origin=*`;

    const res = await fetch(url, { referrerPolicy: 'no-referrer' });
    if (!res.ok) return map;
    const data = (await res.json()) as {
      query?: { pages?: Record<string, { title?: string; imageinfo?: CommonsImageInfo[] }> };
    };

    for (const page of Object.values(data.query?.pages ?? {})) {
      const rawTitle = page.title?.replace(/^File:/i, '') ?? '';
      const meta = page.imageinfo?.[0]?.extmetadata;
      if (!rawTitle || !meta) continue;
      const license = stripHtml(meta.LicenseShortName?.value);
      const artist = stripHtml(meta.Artist?.value);
      const licenseUrl = meta.LicenseUrl?.value?.trim();
      map.set(this.normalizeFileName(rawTitle), { artist, license, licenseUrl });
    }
    return map;
  }

  public getLoadedCount(): number {
    let n = this.userCards.size;
    for (const v of this.cache.values()) {
      if (v && v.status === 'loaded') n++;
    }
    return n;
  }

  public getUserPhotoCount(): number {
    return this.userCards.size;
  }

  public clear(): void {
    for (const card of this.userCards.values()) {
      if (card.imageUrl.startsWith('blob:')) {
        URL.revokeObjectURL(card.imageUrl);
      }
    }
    this.userCards.clear();
    this.cache.clear();
    this.inFlight.clear();
  }
}
