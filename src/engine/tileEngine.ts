import type { MapStyleConfig } from '../types/timeline';

interface CachedTile {
  key: string;
  img: HTMLImageElement;
  bitmap: ImageBitmap | null;
  status: 'loading' | 'loaded' | 'error';
  lastUsed: number;
}

/**
 * Pure client-side, CORS-safe slippy raster tile engine with optional
 * transparent reference/label overlay layer (e.g. Esri Dark Gray Canvas + Labels).
 * Loads tiles via <img> with crossOrigin="anonymous" so exported canvases remain
 * untainted for WebCodecs / MediaRecorder / PNG / GIF and work strictly under img-src CSP.
 */
export class TileEngine {
  private cache = new Map<string, CachedTile>();
  private vignetteCache = new Map<string, HTMLCanvasElement>();
  private maxCacheSize = 520;
  private onTileLoad?: () => void;

  constructor(onTileLoad?: () => void) {
    this.onTileLoad = onTileLoad;
  }

  private buildTileUrl(
    template: string,
    subdomains: string[] | undefined,
    z: number,
    x: number,
    y: number
  ): string {
    const sub = subdomains && subdomains.length > 0 ? subdomains[(x + y) % subdomains.length] : 'a';
    return template
      .replace('{s}', sub)
      .replace('{z}', String(z))
      .replace('{x}', String(x))
      .replace('{y}', String(y));
  }

  private getKey(styleId: string, layer: 'base' | 'overlay', z: number, x: number, y: number): string {
    return `${styleId}/${layer}/${z}/${x}/${y}`;
  }

  public getOrLoadTile(
    style: MapStyleConfig,
    layer: 'base' | 'overlay',
    z: number,
    x: number,
    y: number
  ): CachedTile | null {
    const template = layer === 'base' ? style.tileUrlTemplate : style.overlayUrlTemplate;
    if (!template) return null;

    const maxIdx = Math.pow(2, z);
    if (y < 0 || y >= maxIdx) return null;
    const wrappedX = ((x % maxIdx) + maxIdx) % maxIdx;
    const key = this.getKey(style.id, layer, z, wrappedX, y);

    const existing = this.cache.get(key);
    if (existing) {
      existing.lastUsed = performance.now();
      return existing;
    }

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';

    const entry: CachedTile = {
      key,
      img,
      bitmap: null,
      status: 'loading',
      lastUsed: performance.now(),
    };

    this.cache.set(key, entry);
    this.evictIfNeeded();

    img.onload = () => {
      entry.status = 'loaded';
      // Decode once into GPU-ready ImageBitmap so repeated export frames draw 5x-15x faster!
      if (typeof createImageBitmap === 'function') {
        createImageBitmap(img)
          .then((bmp) => {
            if (this.cache.has(key)) {
              entry.bitmap = bmp;
            } else {
              bmp.close();
            }
          })
          .catch(() => {
            // Fallback seamlessly to HTMLImageElement if ImageBitmap fails
          });
      }
      this.onTileLoad?.();
    };
    img.onerror = () => {
      entry.status = 'error';
    };
    img.src = this.buildTileUrl(template, style.subdomains, z, wrappedX, y);

    return entry;
  }

  private evictIfNeeded(): void {
    if (this.cache.size <= this.maxCacheSize) return;
    const entries = Array.from(this.cache.values()).sort((a, b) => a.lastUsed - b.lastUsed);
    const removeCount = Math.ceil(this.maxCacheSize * 0.2);
    for (let i = 0; i < removeCount && i < entries.length; i++) {
      entries[i].bitmap?.close();
      this.cache.delete(entries[i].key);
    }
  }

  public findLoadedParent(
    style: MapStyleConfig,
    layer: 'base' | 'overlay',
    z: number,
    x: number,
    y: number
  ): { tile: CachedTile; dz: number; px: number; py: number } | null {
    const maxIdx = Math.pow(2, z);
    const wrappedX = ((x % maxIdx) + maxIdx) % maxIdx;

    for (let dz = 1; dz <= 4 && z - dz >= 0; dz++) {
      const pz = z - dz;
      const scale = Math.pow(2, dz);
      const px = Math.floor(wrappedX / scale);
      const py = Math.floor(y / scale);
      const key = this.getKey(style.id, layer, pz, px, py);
      const entry = this.cache.get(key);
      if (entry && entry.status === 'loaded') {
        entry.lastUsed = performance.now();
        return { tile: entry, dz, px, py };
      }
    }
    return null;
  }

  private drawLayer(
    ctx: CanvasRenderingContext2D,
    style: MapStyleConfig,
    layer: 'base' | 'overlay',
    targetZ: number,
    startX: number,
    endX: number,
    startY: number,
    endY: number,
    drawTileSize: number,
    topLeftWorldPxX: number,
    topLeftWorldPxY: number
  ): void {
    const maxIdx = Math.pow(2, targetZ);
    for (let ty = startY; ty <= endY; ty++) {
      for (let tx = startX; tx <= endX; tx++) {
        const destX = tx * drawTileSize - topLeftWorldPxX;
        const destY = ty * drawTileSize - topLeftWorldPxY;

        const tile = this.getOrLoadTile(style, layer, targetZ, tx, ty);
        if (tile && tile.status === 'loaded') {
          try {
            const source: CanvasImageSource = tile.bitmap ?? tile.img;
            // Smooth floating-point coordinates eliminate 1px tile/label shaking while panning!
            ctx.drawImage(source, destX, destY, drawTileSize + 0.6, drawTileSize + 0.6);
          } catch {
            // ignore decode errors
          }
          continue;
        }

        if (layer === 'base') {
          const parent = this.findLoadedParent(style, layer, targetZ, tx, ty);
          if (parent) {
            const factor = Math.pow(2, parent.dz);
            const wrappedTx = ((tx % maxIdx) + maxIdx) % maxIdx;
            const localX = wrappedTx % factor;
            const localY = ty % factor;
            const natW = parent.tile.bitmap ? parent.tile.bitmap.width : parent.tile.img.naturalWidth;
            const natH = parent.tile.bitmap ? parent.tile.bitmap.height : parent.tile.img.naturalHeight;
            const srcW = natW / factor;
            const srcH = natH / factor;
            const source: CanvasImageSource = parent.tile.bitmap ?? parent.tile.img;
            try {
              ctx.drawImage(
                source,
                localX * srcW,
                localY * srcH,
                srcW,
                srcH,
                destX,
                destY,
                drawTileSize + 0.6,
                drawTileSize + 0.6
              );
            } catch {
              // ignore
            }
          }
        }
      }
    }
  }

  /** Draw visible base + optional overlay map tiles onto a 2D canvas context */
  public drawMap(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    style: MapStyleConfig,
    cameraX: number,
    cameraY: number,
    zoom: number
  ): void {
    ctx.fillStyle = style.backgroundColor;
    ctx.fillRect(0, 0, width, height);

    const tileSize = 256;
    const scaleFactor = Math.pow(2, zoom);
    const worldPx = tileSize * scaleFactor;

    const targetZ = Math.max(1, Math.min(style.maxZoom, Math.round(zoom)));
    const zCount = Math.pow(2, targetZ);
    const drawTileSize = worldPx / zCount;

    const topLeftWorldPxX = cameraX * worldPx - width / 2;
    const topLeftWorldPxY = cameraY * worldPx - height / 2;

    const startX = Math.floor(topLeftWorldPxX / drawTileSize);
    const endX = Math.floor((topLeftWorldPxX + width) / drawTileSize);
    const startY = Math.max(0, Math.floor(topLeftWorldPxY / drawTileSize));
    const endY = Math.min(zCount - 1, Math.floor((topLeftWorldPxY + height) / drawTileSize));

    // Subtle cartographic graticule beneath tiles
    this.drawGraticule(ctx, width, height, style.gridColor, topLeftWorldPxX, topLeftWorldPxY, drawTileSize);

    // Base raster tiles (fast tint overlay instead of expensive per-frame CSS canvas filter!)
    this.drawLayer(
      ctx,
      style,
      'base',
      targetZ,
      startX,
      endX,
      startY,
      endY,
      drawTileSize,
      topLeftWorldPxX,
      topLeftWorldPxY
    );
    if (style.id === 'dark-matter') {
      ctx.fillStyle = 'rgba(6, 9, 16, 0.28)';
      ctx.fillRect(0, 0, width, height);
    }

    // Optional city/border reference labels layer
    if (style.overlayUrlTemplate) {
      ctx.save();
      ctx.globalAlpha = style.isDark ? 0.85 : 0.9;
      this.drawLayer(
        ctx,
        style,
        'overlay',
        targetZ,
        startX,
        endX,
        startY,
        endY,
        drawTileSize,
        topLeftWorldPxX,
        topLeftWorldPxY
      );
      ctx.restore();
    }

    // Cached atmospheric vignette overlay (drawn once per size/theme — zero gradient alloc per frame)
    if (style.vignetteAlpha > 0) {
      const vKey = `${width}x${height}@${style.vignetteAlpha}`;
      let vCanvas = this.vignetteCache.get(vKey);
      if (!vCanvas) {
        vCanvas = document.createElement('canvas');
        vCanvas.width = width;
        vCanvas.height = height;
        const vCtx = vCanvas.getContext('2d');
        if (vCtx) {
          const grad = vCtx.createRadialGradient(
            width / 2,
            height * 0.48,
            Math.min(width, height) * 0.25,
            width / 2,
            height * 0.5,
            Math.max(width, height) * 0.72
          );
          grad.addColorStop(0, 'rgba(0, 0, 0, 0)');
          grad.addColorStop(1, `rgba(4, 7, 14, ${style.vignetteAlpha})`);
          vCtx.fillStyle = grad;
          vCtx.fillRect(0, 0, width, height);
        }
        if (this.vignetteCache.size > 6) this.vignetteCache.clear();
        this.vignetteCache.set(vKey, vCanvas);
      }
      ctx.drawImage(vCanvas, 0, 0);
    }
  }

  private drawGraticule(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    color: string,
    offsetX: number,
    offsetY: number,
    stepPx: number
  ): void {
    const step = Math.max(96, Math.min(256, stepPx));
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.beginPath();

    const startX = -((offsetX % step) + step) % step;
    for (let x = startX; x <= width; x += step) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
    }
    const startY = -((offsetY % step) + step) % step;
    for (let y = startY; y <= height; y += step) {
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
    }
    ctx.stroke();
    ctx.restore();
  }

  /** Prefetch base + overlay tiles for a list of camera viewports with a timeout cap */
  public async prefetchViewport(
    style: MapStyleConfig,
    width: number,
    height: number,
    cameras: Array<{ x: number; y: number; zoom: number }>,
    timeoutMs = 3800
  ): Promise<void> {
    const promises: Promise<void>[] = [];
    const seen = new Set<string>();
    const tileSize = 256;

    const layers: Array<'base' | 'overlay'> = style.overlayUrlTemplate ? ['base', 'overlay'] : ['base'];

    for (const cam of cameras) {
      const targetZ = Math.max(1, Math.min(style.maxZoom, Math.round(cam.zoom)));
      const zCount = Math.pow(2, targetZ);
      const scaleFactor = Math.pow(2, cam.zoom);
      const worldPx = tileSize * scaleFactor;
      const drawTileSize = worldPx / zCount;

      const topLeftX = cam.x * worldPx - width / 2;
      const topLeftY = cam.y * worldPx - height / 2;

      const startX = Math.floor(topLeftX / drawTileSize);
      const endX = Math.floor((topLeftX + width) / drawTileSize);
      const startY = Math.max(0, Math.floor(topLeftY / drawTileSize));
      const endY = Math.min(zCount - 1, Math.floor((topLeftY + height) / drawTileSize));

      for (const layer of layers) {
        for (let ty = startY; ty <= endY; ty++) {
          for (let tx = startX; tx <= endX; tx++) {
            const wrappedX = ((tx % zCount) + zCount) % zCount;
            const key = this.getKey(style.id, layer, targetZ, wrappedX, ty);
            if (seen.has(key)) continue;
            seen.add(key);

            if (seen.size > 110) break;

            const entry = this.getOrLoadTile(style, layer, targetZ, wrappedX, ty);
            if (entry && entry.status === 'loading') {
              promises.push(
                new Promise<void>((resolve) => {
                  const onDone = () => resolve();
                  entry.img.addEventListener('load', onDone, { once: true });
                  entry.img.addEventListener('error', onDone, { once: true });
                })
              );
            }
          }
        }
      }
    }

    if (promises.length === 0) return;

    await Promise.race([
      Promise.all(promises),
      new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
    ]);
  }

  public clear(): void {
    for (const entry of this.cache.values()) {
      entry.bitmap?.close();
    }
    this.cache.clear();
    this.vignetteCache.clear();
  }
}
