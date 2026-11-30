// Minimal pure PNG decoder and RGBA pixel differ using Node's built-in zlib.
// Supports 8-bit PNGs (color types 0=gray, 2=RGB, 4=gray+alpha, 6=RGBA) and all
// 5 PNG scanline filters (None, Sub, Up, Average, Paeth) with zero external deps.

import { inflateSync } from "node:zlib";

export interface DecodedPng {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
}

export interface PngDiffResult {
  readonly width: number;
  readonly height: number;
  readonly totalPixels: number;
  readonly mismatchPixels: number;
  readonly mismatchRatio: number;
  readonly sizeMismatch: boolean;
  readonly sizeDelta: { readonly dw: number; readonly dh: number };
}

const PNG_SIG = [137, 80, 78, 71, 13, 10, 26, 10];

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/** Decodes a standard 8-bit non-interlaced PNG buffer into a dense RGBA Uint8Array. */
export function decodePng(buf: Uint8Array): DecodedPng {
  if (buf.length < 33) throw new Error("PNG buffer too small");
  for (let i = 0; i < 8; i++) {
    if (buf[i] != PNG_SIG[i]) throw new Error("Invalid PNG signature");
  }

  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idatParts: Uint8Array[] = [];

  let offset = 8;
  while (offset + 12 <= buf.length) {
    const len = view.getUint32(offset, false);
    const type = String.fromCharCode(buf[offset + 4], buf[offset + 5], buf[offset + 6], buf[offset + 7]);
    const dataStart = offset + 8;
    const dataEnd = dataStart + len;
    if (dataEnd + 4 > buf.length) throw new Error(`Truncated PNG chunk "${type}"`);

    if (type == "IHDR") {
      width = view.getUint32(dataStart, false);
      height = view.getUint32(dataStart + 4, false);
      bitDepth = buf[dataStart + 8];
      colorType = buf[dataStart + 9];
      interlace = buf[dataStart + 12];
    } else if (type == "IDAT") {
      idatParts.push(buf.subarray(dataStart, dataEnd));
    } else if (type == "IEND") {
      break;
    }
    offset = dataEnd + 4;
  }

  if (!width || !height) throw new Error("PNG missing IHDR dimensions");
  if (bitDepth != 8) throw new Error(`Unsupported PNG bit depth: ${bitDepth}`);
  if (interlace != 0) throw new Error("Interlaced PNGs are not supported");

  const channels = colorType == 6 ? 4 : colorType == 2 ? 3 : colorType == 4 ? 2 : colorType == 0 ? 1 : 0;
  if (!channels) throw new Error(`Unsupported PNG color type: ${colorType}`);

  const totalIdat = idatParts.reduce((s, p) => s + p.length, 0);
  const compressed = new Uint8Array(totalIdat);
  let pos = 0;
  for (const part of idatParts) {
    compressed.set(part, pos);
    pos += part.length;
  }
  const raw = new Uint8Array(inflateSync(compressed));
  const stride = width * channels;
  const expected = height * (stride + 1);
  if (raw.length < expected) throw new Error(`PNG IDAT too short (${raw.length} < ${expected})`);

  const pixels = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const srcOff = y * (stride + 1) + 1;
    const dstOff = y * stride;
    const prevOff = (y - 1) * stride;

    for (let x = 0; x < stride; x++) {
      const byte = raw[srcOff + x];
      const left = x >= channels ? pixels[dstOff + x - channels] : 0;
      const up = y > 0 ? pixels[prevOff + x] : 0;
      const upLeft = y > 0 && x >= channels ? pixels[prevOff + x - channels] : 0;
      let val = byte;
      if (filter == 1) val = (byte + left) & 0xff;
      else if (filter == 2) val = (byte + up) & 0xff;
      else if (filter == 3) val = (byte + ((left + up) >> 1)) & 0xff;
      else if (filter == 4) val = (byte + paeth(left, up, upLeft)) & 0xff;
      else if (filter != 0) throw new Error(`Unknown PNG filter type: ${filter}`);
      pixels[dstOff + x] = val;
    }
  }

  if (channels == 4) return { width, height, rgba: pixels };

  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const o = i * 4;
    if (channels == 3) {
      const s = i * 3;
      rgba[o] = pixels[s];
      rgba[o + 1] = pixels[s + 1];
      rgba[o + 2] = pixels[s + 2];
      rgba[o + 3] = 255;
    } else if (channels == 2) {
      const s = i * 2;
      rgba[o] = rgba[o + 1] = rgba[o + 2] = pixels[s];
      rgba[o + 3] = pixels[s + 1];
    } else {
      rgba[o] = rgba[o + 1] = rgba[o + 2] = pixels[i];
      rgba[o + 3] = 255;
    }
  }
  return { width, height, rgba };
}

/** Compares two decoded PNGs pixel-by-pixel with an optional per-channel tolerance. */
export function diffRgba(a: DecodedPng, b: DecodedPng, opts: { channelTolerance?: number } = {}): PngDiffResult {
  const tol = opts.channelTolerance ?? 4;
  const dw = a.width - b.width;
  const dh = a.height - b.height;
  const maxW = Math.max(a.width, b.width);
  const maxH = Math.max(a.height, b.height);
  const totalPixels = maxW * maxH;

  if (Math.abs(dw) > 1 || Math.abs(dh) > 1) {
    return {
      width: maxW,
      height: maxH,
      totalPixels,
      mismatchPixels: totalPixels,
      mismatchRatio: 1,
      sizeMismatch: true,
      sizeDelta: { dw, dh },
    };
  }

  const w = Math.min(a.width, b.width);
  const h = Math.min(a.height, b.height);
  let mismatchPixels = totalPixels - w * h;

  for (let y = 0; y < h; y++) {
    const aRow = y * a.width * 4;
    const bRow = y * b.width * 4;
    for (let x = 0; x < w; x++) {
      const ai = aRow + x * 4;
      const bi = bRow + x * 4;
      if (
        Math.abs(a.rgba[ai] - b.rgba[bi]) > tol ||
        Math.abs(a.rgba[ai + 1] - b.rgba[bi + 1]) > tol ||
        Math.abs(a.rgba[ai + 2] - b.rgba[bi + 2]) > tol ||
        Math.abs(a.rgba[ai + 3] - b.rgba[bi + 3]) > tol
      ) {
        mismatchPixels++;
      }
    }
  }

  return {
    width: maxW,
    height: maxH,
    totalPixels,
    mismatchPixels,
    mismatchRatio: totalPixels > 0 ? mismatchPixels / totalPixels : 0,
    sizeMismatch: false,
    sizeDelta: { dw, dh },
  };
}
