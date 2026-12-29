import { deflateSync, inflateSync } from "node:zlib";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_AGEW1_PAL_BASE64 } from "./data/default_palette";
import { encodeRlcFramesFFI, type RlcFrameInput } from "./ffi";

export function loadPalette768(gameDir?: string): Uint8Array {
  if (gameDir) {
    for (const candidate of ["agew_1.pal", "AGEW_1.PAL", "0/agew_1.pal"]) {
      const p = join(gameDir, candidate);
      if (existsSync(p)) {
        const b = readFileSync(p);
        if (b.byteLength >= 768) {
          return new Uint8Array(b.buffer, b.byteOffset, 768);
        }
      }
    }
  }
  return new Uint8Array(Buffer.from(DEFAULT_AGEW1_PAL_BASE64, "base64"));
}

// ============================================================================
// Minimal, Zero-Dependency Lossless PNG Encoder & Decoder (RGBA 8-bit)
// ============================================================================

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const out = Buffer.alloc(12 + data.byteLength);
  out.writeUInt32BE(data.byteLength, 0);
  out.write(type, 4, 4, "ascii");
  Buffer.from(data.buffer, data.byteOffset, data.byteLength).copy(out, 8);
  const crc = crc32(out.subarray(4, 8 + data.byteLength));
  out.writeUInt32BE(crc, 8 + data.byteLength);
  return out;
}

export function encodePngRgba(rgba: Uint8Array, width: number, height: number): Buffer {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowOff = y * (stride + 1);
    raw[rowOff] = 0; // filter type 0 (None)
    const srcOff = y * stride;
    raw.set(rgba.subarray(srcOff, srcOff + stride), rowOff + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = deflateSync(raw, { level: 6 });
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([sig, pngChunk("IHDR", ihdr), pngChunk("IDAT", idat), pngChunk("IEND", new Uint8Array(0))]);
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

export function decodeImageBufferToRgba(buf: Buffer): { width: number; height: number; rgba: Uint8Array } {
  // 1. Check PNG signature
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    let pos = 8;
    let width = 0;
    let height = 0;
    let bitDepth = 8;
    let colorType = 6;
    let plte: Buffer | null = null;
    const idats: Buffer[] = [];

    while (pos + 8 <= buf.length) {
      const len = buf.readUInt32BE(pos);
      const type = buf.subarray(pos + 4, pos + 8).toString("ascii");
      const data = buf.subarray(pos + 8, pos + 8 + len);
      pos += 12 + len;
      if (type === "IHDR") {
        width = data.readUInt32BE(0);
        height = data.readUInt32BE(4);
        bitDepth = data[8]!;
        colorType = data[9]!;
      } else if (type === "PLTE") {
        plte = data;
      } else if (type === "IDAT") {
        idats.push(data);
      } else if (type === "IEND") {
        break;
      }
    }

    if (bitDepth !== 8 || ![2, 3, 6].includes(colorType)) {
      throw new Error(`Unsupported PNG format (bitDepth=${bitDepth}, colorType=${colorType}); expected 8-bit RGB/RGBA/Indexed`);
    }
    const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : 1;
    const stride = width * bpp;
    const inflated = inflateSync(Buffer.concat(idats));
    const recon = new Uint8Array(height * stride);

    for (let y = 0; y < height; y++) {
      const ftype = inflated[y * (stride + 1)]!;
      const srcBase = y * (stride + 1) + 1;
      const dstBase = y * stride;
      for (let i = 0; i < stride; i++) {
        const x = inflated[srcBase + i]!;
        const a = i >= bpp ? recon[dstBase + i - bpp]! : 0;
        const b = y > 0 ? recon[dstBase - stride + i]! : 0;
        const c = y > 0 && i >= bpp ? recon[dstBase - stride + i - bpp]! : 0;
        let val = x;
        if (ftype === 1) val = (x + a) & 0xff;
        else if (ftype === 2) val = (x + b) & 0xff;
        else if (ftype === 3) val = (x + ((a + b) >>> 1)) & 0xff;
        else if (ftype === 4) val = (x + paethPredictor(a, b, c)) & 0xff;
        recon[dstBase + i] = val;
      }
    }

    if (colorType === 6) {
      return { width, height, rgba: recon };
    }
    const rgba = new Uint8Array(width * height * 4);
    if (colorType === 2) {
      for (let i = 0; i < width * height; i++) {
        rgba[i * 4 + 0] = recon[i * 3 + 0]!;
        rgba[i * 4 + 1] = recon[i * 3 + 1]!;
        rgba[i * 4 + 2] = recon[i * 3 + 2]!;
        rgba[i * 4 + 3] = 255;
      }
    } else if (colorType === 3 && plte) {
      for (let i = 0; i < width * height; i++) {
        const idx = recon[i]!;
        rgba[i * 4 + 0] = plte[idx * 3 + 0] ?? 0;
        rgba[i * 4 + 1] = plte[idx * 3 + 1] ?? 0;
        rgba[i * 4 + 2] = plte[idx * 3 + 2] ?? 0;
        rgba[i * 4 + 3] = 255;
      }
    }
    return { width, height, rgba };
  }

  // 2. Check 24-bit or 32-bit BMP ('BM')
  if (buf.length >= 54 && buf[0] === 0x42 && buf[1] === 0x4d) {
    const pixelOffset = buf.readUInt32LE(10);
    const width = buf.readInt32LE(18);
    const rawHeight = buf.readInt32LE(22);
    const topDown = rawHeight < 0;
    const height = Math.abs(rawHeight);
    const bpp = buf.readUInt16LE(28);
    if (bpp !== 24 && bpp !== 32) {
      throw new Error(`Unsupported BMP bit depth ${bpp}; expected 24 or 32`);
    }
    const bytesPerPixel = bpp / 8;
    const rowStride = Math.ceil((width * bytesPerPixel) / 4) * 4;
    const rgba = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++) {
      const srcRow = topDown ? y : height - 1 - y;
      const rowOff = pixelOffset + srcRow * rowStride;
      for (let x = 0; x < width; x++) {
        const p = rowOff + x * bytesPerPixel;
        const d = (y * width + x) * 4;
        rgba[d + 0] = buf[p + 2]!;
        rgba[d + 1] = buf[p + 1]!;
        rgba[d + 2] = buf[p + 0]!;
        rgba[d + 3] = bpp === 32 ? buf[p + 3]! : 255;
      }
    }
    return { width, height, rgba };
  }

  throw new Error("Unsupported image format: expected PNG or 24/32-bit BMP");
}

export function encodeBmp24(rgba: Uint8Array, width: number, height: number): Buffer {
  const rowStride = Math.ceil((width * 3) / 4) * 4;
  const imgSize = rowStride * height;
  const out = Buffer.alloc(54 + imgSize);
  out.write("BM", 0, 2, "ascii");
  out.writeUInt32LE(54 + imgSize, 2);
  out.writeUInt32LE(54, 10);
  out.writeUInt32LE(40, 14);
  out.writeInt32LE(width, 18);
  out.writeInt32LE(height, 22); // bottom-up standard BMP
  out.writeUInt16LE(1, 26);
  out.writeUInt16LE(24, 28);
  out.writeUInt32LE(imgSize, 34);

  for (let y = 0; y < height; y++) {
    const dstRow = height - 1 - y;
    const rowOff = 54 + dstRow * rowStride;
    for (let x = 0; x < width; x++) {
      const s = (y * width + x) * 4;
      const d = rowOff + x * 3;
      out[d + 0] = rgba[s + 2]!;
      out[d + 1] = rgba[s + 1]!;
      out[d + 2] = rgba[s + 0]!;
    }
  }
  return out;
}

export function resizeRgbaBilinear(
  src: Uint8Array,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
): Uint8Array {
  if (srcW === dstW && srcH === dstH) return src;
  const dst = new Uint8Array(dstW * dstH * 4);
  for (let y = 0; y < dstH; y++) {
    const gy = ((y + 0.5) * srcH) / dstH - 0.5;
    const y0 = Math.max(0, Math.floor(gy));
    const y1 = Math.min(srcH - 1, y0 + 1);
    const fy = Math.max(0, gy - y0);
    for (let x = 0; x < dstW; x++) {
      const gx = ((x + 0.5) * srcW) / dstW - 0.5;
      const x0 = Math.max(0, Math.floor(gx));
      const x1 = Math.min(srcW - 1, x0 + 1);
      const fx = Math.max(0, gx - x0);
      const i00 = (y0 * srcW + x0) * 4;
      const i10 = (y0 * srcW + x1) * 4;
      const i01 = (y1 * srcW + x0) * 4;
      const i11 = (y1 * srcW + x1) * 4;
      const outIdx = (y * dstW + x) * 4;
      for (let c = 0; c < 4; c++) {
        const top = src[i00 + c]! * (1 - fx) + src[i10 + c]! * fx;
        const bot = src[i01 + c]! * (1 - fx) + src[i11 + c]! * fx;
        dst[outIdx + c] = Math.round(top * (1 - fy) + bot * fy);
      }
    }
  }
  return dst;
}

// ============================================================================
// RLC Sprite Sheet Encoder & Decoder (Cossacks ProcessMissionText Artwork)
// ============================================================================

export function encodeImagesToRlc(
  frames: RlcFrameInput[],
  palette768: Uint8Array,
  dither = true,
): Buffer {
  const bytes = encodeRlcFramesFFI(frames, palette768, dither);
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

export function decodeRlcFrameToRgba(
  rlcBuf: Uint8Array,
  frameIndex: number,
  palette768: Uint8Array,
): { width: number; height: number; rgba: Uint8Array } {
  const view = new DataView(rlcBuf.buffer, rlcBuf.byteOffset, rlcBuf.byteLength);
  const frameCount = view.getUint32(4, true) & 0xffff;
  if (frameIndex < 0 || frameIndex >= frameCount) {
    throw new Error(`RLC frame index ${frameIndex} out of range (0..${frameCount - 1})`);
  }
  const frameOffset = view.getUint32(8 + frameIndex * 4, true);
  const width = view.getUint16(frameOffset, true);
  const height = view.getUint16(frameOffset + 2, true);
  const rgba = new Uint8Array(width * height * 4);

  let pos = frameOffset + 4;
  for (let y = 0; y < height; y++) {
    const segCount = rlcBuf[pos++]!;
    let x = 0;
    for (let s = 0; s < segCount; s++) {
      const skip = rlcBuf[pos++]!;
      const runLen = rlcBuf[pos++]!;
      x += skip;
      for (let k = 0; k < runLen; k++) {
        const palIdx = rlcBuf[pos++]!;
        if (x < width) {
          const out = (y * width + x) * 4;
          rgba[out + 0] = palette768[palIdx * 3 + 0]!;
          rgba[out + 1] = palette768[palIdx * 3 + 1]!;
          rgba[out + 2] = palette768[palIdx * 3 + 2]!;
          rgba[out + 3] = 255;
        }
        x++;
      }
    }
  }
  return { width, height, rgba };
}

// ============================================================================
// Procedural Historical Banner / Lore Illustration Generator
// ============================================================================

export type LoreBannerTheme =
  | "ottoman_crimson"
  | "byzantine_imperial"
  | "naval_armada"
  | "siege_artillery"
  | "parchment_chronicle";

export function generateProceduralLoreBannerRgba(params: {
  width?: number;
  height?: number;
  theme?: LoreBannerTheme;
  seed?: number;
}): { width: number; height: number; rgba: Uint8Array } {
  const width = params.width ?? 360;
  const height = params.height ?? 140;
  const theme = params.theme ?? "ottoman_crimson";
  const seed = params.seed ?? 1453;
  const rgba = new Uint8Array(width * height * 4);

  const palettes: Record<LoreBannerTheme, { bg1: [number, number, number]; bg2: [number, number, number]; accent: [number, number, number] }> = {
    ottoman_crimson:     { bg1: [118, 18, 24],  bg2: [52, 10, 14],  accent: [228, 188, 78] },
    byzantine_imperial:  { bg1: [88, 24, 96],   bg2: [38, 12, 48],  accent: [232, 192, 72] },
    naval_armada:        { bg1: [22, 68, 108],  bg2: [12, 30, 56],  accent: [222, 198, 138] },
    siege_artillery:     { bg1: [96, 48, 24],   bg2: [34, 22, 18],  accent: [238, 152, 54] },
    parchment_chronicle: { bg1: [198, 174, 126], bg2: [148, 122, 78], accent: [96, 28, 22] },
  };
  const pal = palettes[theme];

  const cx = width * 0.5;
  const cy = height * 0.5;

  for (let y = 0; y < height; y++) {
    const ny = y / height;
    for (let x = 0; x < width; x++) {
      const nx = x / width;
      const vig = Math.min(1, Math.hypot((nx - 0.5) * 1.5, (ny - 0.5) * 1.6));
      const grain = (((Math.sin((x * 12.9898 + y * 78.233 + seed) * 43758.5453) % 1) + 1) % 1 - 0.5) * 14;

      let r = pal.bg1[0] * (1 - vig) + pal.bg2[0] * vig + grain;
      let g = pal.bg1[1] * (1 - vig) + pal.bg2[1] * vig + grain;
      let b = pal.bg1[2] * (1 - vig) + pal.bg2[2] * vig + grain;

      // Ornate double gold border
      const bx = Math.min(x, width - 1 - x);
      const by = Math.min(y, height - 1 - y);
      const borderDist = Math.min(bx, by);
      if (borderDist === 3 || borderDist === 4 || borderDist === 8) {
        r = pal.accent[0];
        g = pal.accent[1];
        b = pal.accent[2];
      }

      // Theme emblem in center
      if (theme === "ottoman_crimson") {
        // Crescent & star emblem
        const outerD = Math.hypot(x - (cx - 6), y - cy);
        const innerD = Math.hypot(x - (cx + 5), y - cy);
        const starDx = x - (cx + 26);
        const starDy = y - cy;
        const starR = Math.hypot(starDx, starDy);
        const starAng = Math.atan2(starDy, starDx);
        const starBoundary = 10 * (0.58 + 0.42 * Math.cos(starAng * 5));
        if ((outerD < 32 && innerD > 25) || starR < starBoundary) {
          r = pal.accent[0];
          g = pal.accent[1];
          b = pal.accent[2];
        }
      } else if (theme === "siege_artillery") {
        // Silhouetted fortress battlements & cannon flash horizon
        const wallTop = height * 0.56 + ((Math.floor(x / 16) % 2 === 0 && x > width * 0.42 && x < width * 0.88) ? -8 : 0);
        if (y > wallTop && x > width * 0.42 && x < width * 0.88) {
          r = 28; g = 22; b = 20;
        }
        const flashD = Math.hypot(x - width * 0.28, y - height * 0.64);
        if (flashD < 28) {
          const ft = 1 - flashD / 28;
          r += 210 * ft; g += 140 * ft; b += 40 * ft;
        }
      } else if (theme === "naval_armada") {
        // Waves + galley sails
        const wave = Math.sin(x * 0.12 + y * 0.3) * 8;
        if (y > height * 0.66) {
          r = 18 + wave; g = 62 + wave; b = 108 + wave * 1.4;
        }
        for (const sx of [width * 0.28, width * 0.5, width * 0.72]) {
          // Lateen triangular sail
          if (y > height * 0.26 && y < height * 0.64) {
            const halfW = ((y - height * 0.26) / (height * 0.38)) * 22;
            if (Math.abs(x - sx) < halfW) {
              r = pal.accent[0]; g = pal.accent[1]; b = pal.accent[2];
            }
          }
        }
      } else {
        // Heraldic diamond / cross medallion
        const md = Math.abs(x - cx) * 0.7 + Math.abs(y - cy);
        if (Math.abs(md - 28) < 2.5 || Math.abs(md - 18) < 1.5) {
          r = pal.accent[0]; g = pal.accent[1]; b = pal.accent[2];
        }
      }

      const idx = (y * width + x) * 4;
      rgba[idx + 0] = Math.max(0, Math.min(255, Math.round(r)));
      rgba[idx + 1] = Math.max(0, Math.min(255, Math.round(g)));
      rgba[idx + 2] = Math.max(0, Math.min(255, Math.round(b)));
      rgba[idx + 3] = 255;
    }
  }
  return { width, height, rgba };
}
