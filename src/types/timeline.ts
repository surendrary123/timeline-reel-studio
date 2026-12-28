export interface GeoPoint {
  lat: number;
  lng: number;
  /** Epoch milliseconds */
  time: number;
}

export type ActivityKind =
  | 'DRIVE'
  | 'TRAIN'
  | 'FLIGHT'
  | 'CYCLE'
  | 'WALK'
  | 'FERRY'
  | 'TRANSIT'
  | 'MOTORCYCLE'
  | 'TRIP';

export interface Trip {
  id: string;
  year: number;
  startTime: number;
  endTime: number;
  distanceKm: number;
  points: GeoPoint[];
  /** Cumulative distance in km at each point index */
  cumDistKm: number[];
  activity: ActivityKind;
  /** True only when Timeline JSON explicitly specified a travel mode (or user picked one manually) */
  hasExplicitMode?: boolean;
  label?: string;
  colorIndex: number;
  isDemo?: boolean;
}

export type SchemaKind =
  | 'semanticSegments'
  | 'timelineObjects'
  | 'rawLocations'
  | 'mixed'
  | 'demo'
  | 'unknown';

export interface ParseStats {
  fileName: string;
  fileSizeBytes: number;
  schema: SchemaKind;
  totalPointsRead: number;
  totalTripsExtracted: number;
  years: number[];
  parseDurationMs: number;
}

export interface ParsedTimelineResult {
  trips: Trip[];
  stats: ParseStats;
}

export type WorkerRequestMessage = {
  type: 'PARSE_FILE';
  file: File;
};

export type WorkerResponseMessage =
  | {
      type: 'PROGRESS';
      phase: 'reading' | 'parsing' | 'extracting' | 'grouping' | 'done';
      progress: number;
      detail: string;
    }
  | {
      type: 'RESULT';
      payload: ParsedTimelineResult;
    }
  | {
      type: 'ERROR';
      message: string;
    };

export type MapStyleId = 'dark-matter' | 'satellite' | 'voyager' | 'terrain';

export interface MapStyleConfig {
  id: MapStyleId;
  name: string;
  description: string;
  tileUrlTemplate: string;
  /** Optional transparent reference/labels layer composited over the base tiles */
  overlayUrlTemplate?: string;
  subdomains?: string[];
  attribution: string;
  maxZoom: number;
  backgroundColor: string;
  gridColor: string;
  vignetteAlpha: number;
  isDark: boolean;
}

export type AspectRatioId = '9:16' | '16:9' | '4:5' | '1:1' | '21:9';

export type ResolutionTier = '720p' | '1080p' | '4k';

export type CompressionPreset = 'compact' | 'balanced' | 'high';

export interface AspectRatioPreset {
  id: AspectRatioId;
  label: string;
  subtitle: string;
  width: number;
  height: number;
  platformHint: string;
  dimensionsByTier: Record<ResolutionTier, { width: number; height: number }>;
  /** Safe margin percentages for HUD placement */
  hasReelsSafeZone?: boolean;
}

export type PaletteId = 'neon' | 'aurora' | 'sunset';

export type ColorMode = 'per-trip' | 'transport-mode' | 'gradient';

export type ExportFormat = 'mp4' | 'webm' | 'gif' | 'png' | 'jpg' | 'geojson' | 'gpx';

export type CameraMode = 'follow' | 'overview';

export interface HomeMaskConfig {
  enabled: boolean;
  radiusKm: 0 | 1 | 3 | 5;
  center: { lat: number; lng: number } | null;
  autoDetected: boolean;
}

export interface AudioTrackInfo {
  name: string;
  durationSec: number;
  buffer: AudioBuffer;
}

export interface YearSummaryStats {
  year: number;
  totalKm: number;
  tripCount: number;
  activeDays: number;
  longestTripKm: number;
  longestTripLabel: string;
  topActivity: ActivityKind;
  breakdown: Array<{ activity: ActivityKind; km: number; pct: number; color: string }>;
}

export interface LandmarkCardData {
  key: string;
  title: string;
  description: string;
  imageUrl: string;
  img: HTMLImageElement;
  status: 'loading' | 'loaded' | 'error';
  artist: string;
  license: string;
  licenseUrl?: string;
  isUserPhoto?: boolean;
}

export interface ReelSettings {
  selectedYears: number[];
  customTitle: string;
  exportFileName: string;
  dateFrom: string; // YYYY-MM-DD or ''
  dateTo: string; // YYYY-MM-DD or ''
  minDistanceKm: number;
  durationSec: number;
  fps: 30 | 60 | 120;
  resolution: ResolutionTier;
  compression: CompressionPreset;
  aspectRatio: AspectRatioId;
  mapStyle: MapStyleId;
  colorMode: ColorMode;
  palette: PaletteId;
  gradientStart: string;
  gradientEnd: string;
  lineWidth: number; // multiplier 0.6 to 2.2
  zoomBoost: number; // -2 to +3 camera zoom adjustment
  showGlow: boolean;
  showLeadingMarker: boolean;
  showLabels: boolean;
  showLandmarks: boolean;
  showTimelineList: boolean;
  showSafeZoneGuide: boolean;
  showOutroCard: boolean;
  cameraMode: CameraMode;
  homeMask: HomeMaskConfig;
}
