/**
 * Shared normalisation for raw screen grabs before they reach sharp.
 *
 * nut-js `screen.grab()` returns BGR(A) pixels (`colorMode: 0`), not RGBA —
 * feeding the buffer to sharp as RGBA swapped red and blue in every
 * screenshot. On X11 (24-bit visuals) the 4th byte is also 0, which sharp
 * reads as "fully transparent", so resize/flatten produced a black image.
 * Screen captures carry no meaningful alpha, so we force it opaque.
 *
 * `sharpFromGrab` is the one-liner every capture path should use: it fixes both in the pipeline, without touching the buffer.
 * `normalizeGrab` is the same fix applied IN PLACE in JS, kept for callers that need the pixels themselves.
 */

import sharp from 'sharp';

/** The subset of a nut-js Image we read. `colorMode` 0 = BGR (nut-js default), 1 = RGB. */
export interface GrabImage {
  data: Buffer;
  width: number;
  height: number;
  channels?: number;
  colorMode?: number;
}

export interface RawSpec {
  data: Buffer;
  width: number;
  height: number;
  channels: 3 | 4;
}

const COLOR_MODE_RGB = 1;

export function normalizeGrab(img: GrabImage): RawSpec {
  const channels = img.channels === 3 ? 3 : 4;
  const swap = img.colorMode !== COLOR_MODE_RGB;
  const data = img.data;
  const end = Math.min(img.width * img.height * channels, data.length);
  if (swap || channels === 4) {
    for (let i = 0; i + channels <= end; i += channels) {
      if (swap) {
        const b = data[i];
        data[i] = data[i + 2];
        data[i + 2] = b;
      }
      if (channels === 4) data[i + 3] = 255;
    }
  }
  return { data, width: img.width, height: img.height, channels };
}

/** BGR(A) -> RGB(A): the first and third channel trade places. */
const BGR_TO_RGB: [[number, number, number], [number, number, number], [number, number, number]] = [[0, 0, 1], [0, 1, 0], [1, 0, 0]];

/**
 * Is the alpha byte of this 4-channel grab 255 everywhere? A grab's alpha is one value for the whole frame (255 from GDI /
 * libnut on Windows, 0 on 24-bit X11), so a spread of samples tells; any other value means the frame needs normalizeGrab.
 */
function alphaIsOpaque(img: GrabImage): boolean {
  const px = img.width * img.height;
  if (px <= 0 || img.data.length < px * 4) return false;
  const step = Math.max(1, Math.floor(px / 2048));
  for (let i = 0; i < px; i += step) if (img.data[i * 4 + 3] !== 255) return false;
  return img.data[px * 4 - 1] === 255;
}

/**
 * The grab as a sharp pipeline with true, opaque RGB. An opaque grab (Windows) is fixed by libvips in the (usually downscaled)
 * output, where normalizeGrab's JS loop walked every pixel of a 4K frame (~35 ms); the pixels are the same, and the buffer is
 * not modified. A grab with a non-opaque alpha byte (X11) goes through normalizeGrab as before: libvips would premultiply it.
 */
export function sharpFromGrab(img: GrabImage): ReturnType<typeof sharp> {
  if (img.channels !== 3 && !alphaIsOpaque(img)) {
    const raw = normalizeGrab(img);
    return sharp(raw.data, { raw: { width: raw.width, height: raw.height, channels: raw.channels } });
  }
  const channels = img.channels === 3 ? 3 : 4;
  let pipeline = sharp(img.data, { raw: { width: img.width, height: img.height, channels } });
  if (channels === 4) pipeline = pipeline.removeAlpha();
  if (img.colorMode !== COLOR_MODE_RGB) pipeline = pipeline.recomb(BGR_TO_RGB);
  return pipeline;
}

/**
 * `screenshot({region})` on a whole-screen grab (macOS, Linux): the part of the region inside the `width` x `height` image,
 * in sharp's extract() shape — the intersection, never shifted (a region hanging off the left edge keeps its right edge).
 * Throws when the region and the screen do not overlap.
 */
export function clampRegion(
  region: { x: number; y: number; width: number; height: number }, width: number, height: number,
): { left: number; top: number; width: number; height: number } {
  const x0 = Math.round(region.x);
  const y0 = Math.round(region.y);
  const left = Math.max(0, x0);
  const top = Math.max(0, y0);
  const right = Math.min(width, x0 + Math.round(region.width));
  const bottom = Math.min(height, y0 + Math.round(region.height));
  if (right <= left || bottom <= top) {
    throw new Error(
      `Region (${region.x},${region.y}) ${region.width}x${region.height} is outside the ${width}x${height} screen: nothing to capture`,
    );
  }
  return { left, top, width: right - left, height: bottom - top };
}
