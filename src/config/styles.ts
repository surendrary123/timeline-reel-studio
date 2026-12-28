import type {
  ActivityKind,
  AspectRatioId,
  AspectRatioPreset,
  MapStyleConfig,
  MapStyleId,
  PaletteId,
} from '../types/timeline';

export const MAP_STYLES: Record<MapStyleId, MapStyleConfig> = {
  'dark-matter': {
    id: 'dark-matter',
    name: 'Dark Canvas Neon',
    description: 'High-contrast Esri Dark Gray Canvas with crisp labels for glowing routes',
    tileUrlTemplate:
      'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}',
    overlayUrlTemplate:
      'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Tiles © Esri — Esri, HERE, Garmin, © OpenStreetMap contributors',
    maxZoom: 16,
    backgroundColor: '#12151c',
    gridColor: 'rgba(148, 163, 184, 0.06)',
    vignetteAlpha: 0.38,
    isDark: true,
  },
  satellite: {
    id: 'satellite',
    name: 'Satellite Cinematic',
    description: 'Esri World Imagery aerial view with crisp place labels overlay',
    tileUrlTemplate:
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    overlayUrlTemplate:
      'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Tiles © Esri — Maxar, Earthstar Geographics, GIS User Community',
    maxZoom: 16,
    backgroundColor: '#07131d',
    gridColor: 'rgba(255, 255, 255, 0.05)',
    vignetteAlpha: 0.28,
    isDark: true,
  },
  voyager: {
    id: 'voyager',
    name: 'Clean Light Atlas',
    description: 'Minimal editorial light canvas with clear coastlines & city labels',
    tileUrlTemplate:
      'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}',
    overlayUrlTemplate:
      'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Tiles © Esri — Esri, HERE, Garmin, © OpenStreetMap contributors',
    maxZoom: 16,
    backgroundColor: '#e4e7ea',
    gridColor: 'rgba(15, 23, 42, 0.06)',
    vignetteAlpha: 0.16,
    isDark: false,
  },
  terrain: {
    id: 'terrain',
    name: 'Terrain / Topo',
    description: 'Relief shading & topographic detail via Esri World Topo Map',
    tileUrlTemplate:
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Tiles © Esri — Sources: Esri, Garmin, USGS, © OpenStreetMap contributors',
    maxZoom: 17,
    backgroundColor: '#d9e4dc',
    gridColor: 'rgba(15, 23, 42, 0.06)',
    vignetteAlpha: 0.2,
    isDark: false,
  },
};

export const MAP_STYLE_LIST: MapStyleConfig[] = [
  MAP_STYLES['dark-matter'],
  MAP_STYLES.satellite,
  MAP_STYLES.voyager,
  MAP_STYLES.terrain,
];

export const ASPECT_RATIOS: Record<AspectRatioId, AspectRatioPreset> = {
  '9:16': {
    id: '9:16',
    label: '9:16 Vertical',
    subtitle: 'Reels / Shorts / Status',
    width: 1080,
    height: 1920,
    platformHint: 'Instagram Reels, YouTube Shorts, WhatsApp Status, TikTok',
    hasReelsSafeZone: true,
    dimensionsByTier: {
      '720p': { width: 720, height: 1280 },
      '1080p': { width: 1080, height: 1920 },
      '4k': { width: 2160, height: 3840 },
    },
  },
  '16:9': {
    id: '16:9',
    label: '16:9 Widescreen',
    subtitle: 'Laptop / YouTube',
    width: 1920,
    height: 1080,
    platformHint: 'YouTube, Desktop Wallpaper, Presentations',
    dimensionsByTier: {
      '720p': { width: 1280, height: 720 },
      '1080p': { width: 1920, height: 1080 },
      '4k': { width: 3840, height: 2160 },
    },
  },
  '4:5': {
    id: '4:5',
    label: '4:5 Portrait',
    subtitle: 'IG / LinkedIn Feed',
    width: 1080,
    height: 1350,
    platformHint: 'Instagram Feed, LinkedIn Carousel',
    dimensionsByTier: {
      '720p': { width: 720, height: 900 },
      '1080p': { width: 1080, height: 1350 },
      '4k': { width: 2160, height: 2700 },
    },
  },
  '1:1': {
    id: '1:1',
    label: '1:1 Square',
    subtitle: 'Feed / Profile Card',
    width: 1080,
    height: 1080,
    platformHint: 'Square Posts, Embeds, Avatars',
    dimensionsByTier: {
      '720p': { width: 720, height: 720 },
      '1080p': { width: 1080, height: 1080 },
      '4k': { width: 2160, height: 2160 },
    },
  },
  '21:9': {
    id: '21:9',
    label: '21:9 Ultrawide',
    subtitle: 'Cinematic Banner',
    width: 2560,
    height: 1080,
    platformHint: 'Ultrawide Monitors, Cinema Headers',
    dimensionsByTier: {
      '720p': { width: 1680, height: 720 },
      '1080p': { width: 2560, height: 1080 },
      '4k': { width: 3840, height: 1620 },
    },
  },
};

export const ASPECT_RATIO_LIST: AspectRatioPreset[] = [
  ASPECT_RATIOS['9:16'],
  ASPECT_RATIOS['16:9'],
  ASPECT_RATIOS['4:5'],
  ASPECT_RATIOS['1:1'],
  ASPECT_RATIOS['21:9'],
];

export const PALETTES: Record<
  PaletteId,
  { id: PaletteId; name: string; colors: string[] }
> = {
  neon: {
    id: 'neon',
    name: 'Neon Cyber',
    colors: [
      '#00f5d4',
      '#ff4d9d',
      '#ffd166',
      '#38bdf8',
      '#b366ff',
      '#fb7185',
      '#4ade80',
      '#fb923c',
      '#22d3ee',
      '#facc15',
    ],
  },
  aurora: {
    id: 'aurora',
    name: 'Arctic Aurora',
    colors: [
      '#34d399',
      '#2dd4bf',
      '#38bdf8',
      '#818cf8',
      '#a78bfa',
      '#22d3ee',
      '#6ee7b7',
      '#60a5fa',
      '#c084fc',
      '#5eead4',
    ],
  },
  sunset: {
    id: 'sunset',
    name: 'Solar Sunset',
    colors: [
      '#ff6b6b',
      '#ffa94d',
      '#ffd43b',
      '#f06595',
      '#ff8787',
      '#ff922b',
      '#fcc419',
      '#e64980',
      '#ff5c8a',
      '#ffc078',
    ],
  },
};

export const PALETTE_LIST = [PALETTES.neon, PALETTES.aurora, PALETTES.sunset];

export const TRANSPORT_MODE_COLORS: Record<ActivityKind, string> = {
  FLIGHT: '#38bdf8',
  TRAIN: '#00f5d4',
  DRIVE: '#fb923c',
  MOTORCYCLE: '#ff4d9d',
  CYCLE: '#4ade80',
  WALK: '#ffd166',
  FERRY: '#22d3ee',
  TRANSIT: '#a855f7',
  TRIP: '#e879f9',
};

export const TRANSPORT_MODE_LABELS: Record<ActivityKind, string> = {
  FLIGHT: 'Flight',
  TRAIN: 'Train',
  DRIVE: 'Drive',
  MOTORCYCLE: 'Motorcycle',
  CYCLE: 'Cycling',
  WALK: 'Walking',
  FERRY: 'Ferry',
  TRANSIT: 'Transit',
  TRIP: 'Journey',
};

export function getTripColor(paletteId: PaletteId, index: number): string {
  const palette = PALETTES[paletteId];
  return palette.colors[Math.abs(index) % palette.colors.length];
}

export function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean;
  const num = Number.parseInt(full, 16);
  if (!Number.isFinite(num)) return [0, 245, 212];
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

export function interpolateHex(a: string, b: string, t: number): string {
  const clamped = Math.max(0, Math.min(1, t));
  const [ar, ag, ab] = hexToRgb(a);
  const [br, bg, bb] = hexToRgb(b);
  const r = Math.round(ar + (br - ar) * clamped);
  const g = Math.round(ag + (bg - ag) * clamped);
  const bl = Math.round(ab + (bb - ab) * clamped);
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${bl.toString(16).padStart(2, '0')}`;
}
