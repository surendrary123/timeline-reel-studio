# Timeline Reel Studio

A **100% client-side**, privacy-first web application that transforms any Google Maps `Timeline.json` file into customizable **9:16 Reels, 16:9 widescreen videos, GIFs, high-res travel summary posters, and clean GeoJSON/GPX routes** — entirely inside your browser's RAM.

## Key Privacy Guarantees

- **Zero Backend / Zero File Uploads:** Static Vite + React + TypeScript bundle (`dist/`). No servers, API routes, databases, or cloud storage ever touch your file.
- **In-Memory Only:** Location coordinates are never written to `localStorage`, `sessionStorage`, `IndexedDB`, or cookies, and are cleared on Reset or page unload.
- **Built-in Home Privacy Mask:** Clip/hide all GPS points within `1 km`, `3 km`, or `5 km` of your chosen or auto-detected home point before previewing or exporting.
- **Strict Content Security Policy (CSP):** Configured in `index.html`, `public/_headers` (Cloudflare Pages / Netlify), and `vercel.json` (Vercel) to restrict network connections solely to `'self'`, read-only map tile servers, and optional cookieless analytics.
- **Optional Zero-PII Analytics:** Configure `VITE_UMAMI_WEBSITE_ID` + `VITE_UMAMI_SCRIPT_URL`, `VITE_GOATCOUNTER_CODE`, or `VITE_CF_ANALYTICS_TOKEN` to count anonymous hourly/daily visits and export format counts — never filenames, coordinates, dates, or distances.

## Features

- **Universal Web Worker Parser:** Supports modern on-device `semanticSegments`, legacy Takeout `timelineObjects`, and raw `locations` files (150+ MB without freezing the UI).
- **Adaptive Multi-Aspect Ratios:** `9:16` Vertical (with Reels safe-zone guide), `16:9` Widescreen (`720p`/`1080p`/`4K`), `4:5` Portrait, `1:1` Square, and `21:9` Ultrawide.
- **Multi-Format Export Engine:**
  - **MP4 (H.264)** via hardware-accelerated WebCodecs + `mediabunny` (with automatic `MediaRecorder` fallback)
  - **WebM (VP9)**
  - **Animated GIF** via `gifenc` inside a Web Worker
  - **Travel Summary Poster (`.png` / `.jpg`)**
  - **Filtered & Masked GIS Data (`.geojson` / `.gpx`)**
- **Local Background Audio Muxing:** Optional `.mp3` / `.wav` track processed locally with smooth fade-out.
- **4 Free, Keyless, CORS-Safe Map Themes:** Dark Canvas Neon (Esri Dark Gray + Labels), Satellite Cinematic (Esri World Imagery), Clean Light Atlas (Esri Light Gray + Labels), and Terrain / Topo (Esri World Topo Map) with always-visible compliant attribution.
- **Copyright-Safe Landmark Photo Cards ($0 Free Sources):** Highlights famous landmarks (or local places) with a floating photo card near the active dot using free **Wikipedia & Wikimedia Commons** APIs — strictly filtered to **Public Domain, CC0, CC BY, and CC BY-SA** images with author & license credits rendered inside every card. Default OFF for personal files until enabled (rounds coordinates to ~11 km and skips the Home Privacy Mask).
- **Rich Visual Controls:** Per-trip neon palettes, transport-mode coloring, custom gradients, line thickness, route glow, pulsing marker, dynamic follow vs. fixed overview camera, trip manager checkboxes, and optional Year Wrapped Outro Stats Card.

## Local Development

```bash
npm install
npm run dev
```

Build and preview production bundle:

```bash
npm run build
npm run preview
```

## Free Static Deployment (Automatic HTTPS)

### Option 1: Cloudflare Pages (`*.pages.dev` — Unlimited Free Bandwidth)
1. Push this repo to GitHub.
2. In Cloudflare Dashboard → **Workers & Pages → Create → Pages → Connect to Git**.
3. Select this repository.
4. Set:
   - **Framework preset:** Vite
   - **Build command:** `npm run build`
   - **Build output directory:** `dist`
5. *(Optional)* Add analytics env vars from `.env.example` under **Settings → Environment variables**.
6. Deploy — `public/_headers` is applied automatically for strict CSP headers.

### Option 2: Vercel (`*.vercel.app`)
1. Push this repo to GitHub and import it at [vercel.com/new](https://vercel.com/new).
2. `vercel.json` automatically configures the build, output directory, and strict security headers.

### Option 3: GitHub Pages (`*.github.io`)
1. Push to `main`.
2. In GitHub repo → **Settings → Pages → Source:** select **GitHub Actions**.
3. `.github/workflows/deploy.yml` builds and publishes automatically.
