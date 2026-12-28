/// <reference lib="webworker" />
import { GIFEncoder, quantize, applyPalette } from 'gifenc';

type GifWorkerIn =
  | { type: 'INIT'; width: number; height: number }
  | { type: 'FRAME'; rgba: Uint8ClampedArray; delayMs: number }
  | { type: 'FINISH' };

type GifWorkerOut =
  | { type: 'DONE'; bytes: Uint8Array }
  | { type: 'ERROR'; message: string };

let encoder: ReturnType<typeof GIFEncoder> | null = null;
let frameWidth = 0;
let frameHeight = 0;

self.onmessage = (event: MessageEvent<GifWorkerIn>) => {
  const msg = event.data;
  try {
    if (msg.type === 'INIT') {
      encoder = GIFEncoder();
      encoder.writeHeader();
      frameWidth = msg.width;
      frameHeight = msg.height;
    } else if (msg.type === 'FRAME') {
      if (!encoder) throw new Error('GIF encoder not initialized.');
      const palette = quantize(msg.rgba, 192, { format: 'rgb444' });
      const index = applyPalette(msg.rgba, palette, 'rgb444');
      encoder.writeFrame(index, frameWidth, frameHeight, {
        palette,
        delay: msg.delayMs,
        repeat: 0,
      });
    } else if (msg.type === 'FINISH') {
      if (!encoder) throw new Error('GIF encoder not initialized.');
      encoder.finish();
      const bytes = encoder.bytes();
      encoder = null;
      const out: GifWorkerOut = { type: 'DONE', bytes };
      self.postMessage(out, [bytes.buffer]);
    }
  } catch (err) {
    encoder = null;
    const out: GifWorkerOut = {
      type: 'ERROR',
      message: err instanceof Error ? err.message : 'GIF encoding failed.',
    };
    self.postMessage(out);
  }
};
