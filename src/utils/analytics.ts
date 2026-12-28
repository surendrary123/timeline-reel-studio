import type { AspectRatioId, ExportFormat } from '../types/timeline';

declare global {
  interface Window {
    umami?: {
      track: (eventName: string, data?: Record<string, string>) => void;
    };
  }
}

let initialized = false;

/**
 * Privacy-first, cookieless hourly/daily analytics loader.
 * Supports:
 *   1. Umami Cloud / self-hosted (VITE_UMAMI_WEBSITE_ID + VITE_UMAMI_SCRIPT_URL)
 *   2. GoatCounter (VITE_GOATCOUNTER_CODE)
 *   3. Cloudflare Web Analytics (VITE_CF_ANALYTICS_TOKEN)
 *
 * When env vars are absent, zero analytics scripts are loaded.
 * NEVER sends filenames, coordinates, trip labels, dates, or distances.
 */
export function initPrivacyAnalytics(): void {
  if (initialized || typeof document === 'undefined') return;
  initialized = true;

  const umamiId = import.meta.env.VITE_UMAMI_WEBSITE_ID?.trim();
  const umamiUrl = import.meta.env.VITE_UMAMI_SCRIPT_URL?.trim();
  const goatCode = import.meta.env.VITE_GOATCOUNTER_CODE?.trim();
  const cfToken = import.meta.env.VITE_CF_ANALYTICS_TOKEN?.trim();

  if (umamiId && umamiUrl) {
    const script = document.createElement('script');
    script.defer = true;
    script.src = umamiUrl;
    script.dataset.websiteId = umamiId;
    script.dataset.doNotTrack = 'true';
    document.head.appendChild(script);
  }

  if (goatCode) {
    const script = document.createElement('script');
    script.async = true;
    script.dataset.goatcounter = `https://${goatCode}.goatcounter.com/count`;
    script.src = 'https://gc.zgo.at/count.js';
    document.head.appendChild(script);
  }

  if (cfToken) {
    const script = document.createElement('script');
    script.defer = true;
    script.src = 'https://static.cloudflareinsights.com/beacon.min.js';
    script.dataset.cfBeacon = JSON.stringify({ token: cfToken });
    document.head.appendChild(script);
  }
}

export function trackTimelineLoaded(source: 'demo' | 'user_file'): void {
  try {
    window.umami?.track('timeline_loaded', { source });
  } catch {
    // Analytics must never interrupt app behavior
  }
}

export function trackExportCompleted(format: ExportFormat, ratio: AspectRatioId): void {
  try {
    window.umami?.track('export_completed', { format, ratio });
  } catch {
    // Analytics must never interrupt app behavior
  }
}

export function isAnalyticsConfigured(): boolean {
  return Boolean(
    import.meta.env.VITE_UMAMI_WEBSITE_ID ||
      import.meta.env.VITE_GOATCOUNTER_CODE ||
      import.meta.env.VITE_CF_ANALYTICS_TOKEN
  );
}
