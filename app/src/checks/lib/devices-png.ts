/**
 * Tiny PNG codec + image comparison for RES-07 (engines side by side) and
 * RES-09 (this run against the last one). Pure: node:zlib only, no image
 * library. Handles what browsers' screenshots produce: 8-bit, non-interlaced,
 * greyscale / RGB / grey+alpha / RGBA.
 */
import { crc32, deflateSync, inflateSync } from 'node:zlib';

export interface RawImage {
  width: number;
  height: number;
  /** Channels per pixel in `data` (1 = grey, 3 = RGB, 4 = RGBA). */
  channels: 1 | 3 | 4;
  data: Uint8Array;
}

const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 4: 2, 6: 4 };

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

/** Decodes a PNG into raw pixels. Throws on formats screenshots never use (palette, 16-bit, interlaced). */
export function decodePng(buf: Buffer): RawImage {
  if (buf.length < 8 || !buf.subarray(0, 8).equals(SIGNATURE)) throw new Error('Not a PNG');
  let pos = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idat: Buffer[] = [];
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('latin1', pos + 4, pos + 8);
    const body = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      bitDepth = body[8];
      colorType = body[9];
      interlace = body[12];
    } else if (type === 'IDAT') idat.push(body);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  if (!width || !height) throw new Error('PNG has no header');
  if (bitDepth !== 8) throw new Error(`Unsupported PNG bit depth ${bitDepth}`);
  if (interlace) throw new Error('Interlaced PNG not supported');
  const bpp = CHANNELS[colorType];
  if (!bpp) throw new Error(`Unsupported PNG colour type ${colorType}`);

  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * bpp;
  if (raw.length < (stride + 1) * height) throw new Error('PNG data is truncated');
  const out = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const dst = y * stride;
    const prev = dst - stride;
    for (let x = 0; x < stride; x++) {
      const v = raw[src + x];
      const a = x >= bpp ? out[dst + x - bpp] : 0;
      const b = y > 0 ? out[prev + x] : 0;
      const c = x >= bpp && y > 0 ? out[prev + x - bpp] : 0;
      let r: number;
      switch (filter) {
        case 0: r = v; break;
        case 1: r = v + a; break;
        case 2: r = v + b; break;
        case 3: r = v + ((a + b) >> 1); break;
        case 4: r = v + paeth(a, b, c); break;
        default: throw new Error(`Bad PNG filter ${filter}`);
      }
      out[dst + x] = r & 0xff;
    }
  }
  if (bpp === 2) {
    // grey + alpha → grey (alpha dropped; screenshots are opaque)
    const g = new Uint8Array(width * height);
    for (let i = 0; i < g.length; i++) g[i] = out[i * 2];
    return { width, height, channels: 1, data: g };
  }
  return { width, height, channels: bpp as 1 | 3 | 4, data: out };
}

function chunk(type: string, body: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(body.length);
  const tb = Buffer.concat([Buffer.from(type, 'latin1'), body]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(tb) >>> 0);
  return Buffer.concat([len, tb, crc]);
}

/** Encodes raw pixels as a PNG (filter 0 on every row; fine for small thumbnails). */
export function encodePng(img: RawImage): Buffer {
  const { width, height, channels, data } = img;
  const colorType = channels === 1 ? 0 : channels === 3 ? 2 : 6;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = colorType;
  const stride = width * channels;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    raw.set(data.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  return Buffer.concat([SIGNATURE, chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/**
 * Box-averages an image down to `width` × `height` greyscale (luma). Every
 * source pixel lands in exactly one cell, so small text differences between
 * engines blur away while layout changes (moved blocks, missing images) stay.
 */
export function toGreyThumb(img: RawImage, width: number, height: number): RawImage {
  const sums = new Float64Array(width * height);
  const counts = new Uint32Array(width * height);
  const ch = img.channels;
  for (let y = 0; y < img.height; y++) {
    const ty = Math.min(height - 1, Math.floor((y * height) / img.height));
    for (let x = 0; x < img.width; x++) {
      const tx = Math.min(width - 1, Math.floor((x * width) / img.width));
      const i = (y * img.width + x) * ch;
      const lum = ch === 1 ? img.data[i] : 0.299 * img.data[i] + 0.587 * img.data[i + 1] + 0.114 * img.data[i + 2];
      sums[ty * width + tx] += lum;
      counts[ty * width + tx]++;
    }
  }
  const data = new Uint8Array(width * height);
  for (let i = 0; i < data.length; i++) data[i] = counts[i] ? Math.round(sums[i] / counts[i]) : 0;
  return { width, height, channels: 1, data };
}

/** Thumbnail size used for every comparison: 64 wide, height keeps the aspect (capped). */
export function thumbSize(width: number, height: number, thumbWidth = 64): { width: number; height: number } {
  const h = Math.max(1, Math.min(thumbWidth * 4, Math.round((thumbWidth * height) / Math.max(1, width))));
  return { width: thumbWidth, height: h };
}

export interface ImageDiff {
  /** Share of cells that changed noticeably (0–1). */
  changed: number;
  /** Mean absolute difference, 0–1. */
  mean: number;
}

/**
 * Compares two images after shrinking both to the same small grey grid (the
 * first one's thumbnail size). `threshold` is the per-cell difference (0–255)
 * that counts as changed.
 */
export function diffImages(a: RawImage, b: RawImage, threshold = 24): ImageDiff {
  const size = a.channels === 1 && a.width <= 64 ? { width: a.width, height: a.height } : thumbSize(a.width, a.height);
  const ta = a.channels === 1 && a.width === size.width && a.height === size.height ? a : toGreyThumb(a, size.width, size.height);
  const tb = b.channels === 1 && b.width === size.width && b.height === size.height ? b : toGreyThumb(b, size.width, size.height);
  let changed = 0;
  let total = 0;
  for (let i = 0; i < ta.data.length; i++) {
    const d = Math.abs(ta.data[i] - tb.data[i]);
    total += d;
    if (d > threshold) changed++;
  }
  const n = ta.data.length || 1;
  return { changed: changed / n, mean: total / n / 255 };
}
