import { dlopen, FFIType, ptr, suffix } from "bun:ffi";
import { existsSync, mkdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";

const NATIVE_DIR = join(import.meta.dir, "..", "native");
const BUILD_DIR = join(NATIVE_DIR, "build");
const SRC_CPP = join(NATIVE_DIR, "cossacks_ffi.cpp");
const LIB_NAME = process.platform === "win32" ? `cossacks_ffi.${suffix}` : `libcossacks_ffi.${suffix}`;
export const FFI_LIB_PATH = join(BUILD_DIR, LIB_NAME);

export function ensureNativeLibraryBuilt(force = false): string {
  if (
    !force &&
    existsSync(FFI_LIB_PATH) &&
    statSync(FFI_LIB_PATH).mtimeMs >= statSync(SRC_CPP).mtimeMs
  ) {
    return FFI_LIB_PATH;
  }
  mkdirSync(dirname(FFI_LIB_PATH), { recursive: true });

  const candidates: Array<{ cmd: string; args: string[] }> =
    process.platform === "win32"
      ? [
          { cmd: "g++", args: ["-O3", "-std=c++17", "-shared", SRC_CPP, "-o", FFI_LIB_PATH] },
          { cmd: "clang++", args: ["-O3", "-std=c++17", "-shared", SRC_CPP, "-o", FFI_LIB_PATH] },
          { cmd: "cl", args: ["/O2", "/std:c++17", "/LD", SRC_CPP, `/Fe:${FFI_LIB_PATH}`] },
        ]
      : [
          { cmd: "g++", args: ["-O3", "-std=c++17", "-shared", "-fPIC", SRC_CPP, "-o", FFI_LIB_PATH] },
          { cmd: "clang++", args: ["-O3", "-std=c++17", "-shared", "-fPIC", SRC_CPP, "-o", FFI_LIB_PATH] },
        ];

  const errors: string[] = [];
  for (const c of candidates) {
    const res = spawnSync(c.cmd, c.args, { encoding: "utf8" });
    if (res.status === 0 && existsSync(FFI_LIB_PATH)) {
      return FFI_LIB_PATH;
    }
    errors.push(`${c.cmd}: ${res.error?.message || res.stderr || `exit ${res.status}`}`);
  }
  throw new Error(`Failed to compile native FFI library (${SRC_CPP}):\n${errors.join("\n")}`);
}

ensureNativeLibraryBuilt();

const lib = dlopen(FFI_LIB_PATH, {
  cossacks_gsc_hash: {
    args: [FFIType.ptr],
    returns: FFIType.u32,
  },
  cossacks_gsc_decrypt: {
    args: [FFIType.ptr, FFIType.u32, FFIType.u16],
    returns: FFIType.void,
  },
  cossacks_gsc_encrypt: {
    args: [FFIType.ptr, FFIType.u32, FFIType.u16],
    returns: FFIType.void,
  },
  cossacks_generate_terrain: {
    args: [
      FFIType.i32, // addsh
      FFIType.u32, // seed
      FFIType.i32, // preset
      FFIType.f32, // roughness
      FFIType.ptr, // th_map
      FFIType.ptr, // tex_map
      FFIType.ptr, // water_deep
      FFIType.ptr, // water_bright
    ],
    returns: FFIType.void,
  },
  cossacks_sculpt_elevation: {
    args: [
      FFIType.ptr, // th_map
      FFIType.ptr, // tex_map
      FFIType.ptr, // water_deep
      FFIType.ptr, // water_bright
      FFIType.i32, // addsh
      FFIType.i32, // cx_px
      FFIType.i32, // cy_px
      FFIType.i32, // radius_px
      FFIType.i32, // target_height
      FFIType.i32, // falloff_px
      FFIType.u32, // seed
    ],
    returns: FFIType.void,
  },
  cossacks_build_topology: {
    args: [
      FFIType.ptr, // th_map
      FFIType.ptr, // water_deep
      FFIType.i32, // addsh
      FFIType.i32, // is_water
      FFIType.ptr, // out_buf
      FFIType.u32, // out_cap
    ],
    returns: FFIType.u32,
  },
  cossacks_quantize_preview_292x190: {
    args: [FFIType.ptr, FFIType.ptr, FFIType.ptr],
    returns: FFIType.void,
  },
  cossacks_encode_rlc: {
    args: [
      FFIType.ptr, // rgba_concat
      FFIType.ptr, // widths
      FFIType.ptr, // heights
      FFIType.u32, // frame_count
      FFIType.ptr, // palette_768
      FFIType.i32, // dither
      FFIType.ptr, // out_buf
      FFIType.u32, // out_cap
    ],
    returns: FFIType.u32,
  },
  cossacks_render_map_rgba: {
    args: [
      FFIType.ptr, // th_map
      FFIType.ptr, // water_deep
      FFIType.i32, // addsh
      FFIType.ptr, // sprites
      FFIType.u32, // n_sprites
      FFIType.ptr, // walls
      FFIType.u32, // n_walls
      FFIType.ptr, // units
      FFIType.u32, // n_units
      FFIType.ptr, // zones
      FFIType.u32, // n_zones
      FFIType.i32, // out_w
      FFIType.i32, // out_h
      FFIType.ptr, // out_rgba
    ],
    returns: FFIType.void,
  },
});

export type TerrainPreset =
  | "land_plains"
  | "strait_bosphorus"
  | "coastal_bay"
  | "river_crossing"
  | "mountain_pass"
  | "islands";

export const TERRAIN_PRESET_IDS: Record<TerrainPreset, number> = {
  land_plains: 0,
  strait_bosphorus: 1,
  coastal_bay: 2,
  river_crossing: 3,
  mountain_pass: 4,
  islands: 5,
};

// Safe non-zero dummy buffer for empty slices (bun:ffi ptr() rejects 0-length typed arrays)
const DUMMY_BUF = new Uint8Array(16);
function safePtr(view: Uint8Array | Int16Array | Uint32Array | null | undefined) {
  if (!view || view.byteLength === 0) return ptr(DUMMY_BUF);
  return ptr(view);
}

export function gscHash(filename: string): number {
  const cstr = Buffer.from(`${filename}\0`, "latin1");
  return lib.symbols.cossacks_gsc_hash(ptr(cstr)) >>> 0;
}

export function gscDecryptInPlace(buf: Uint8Array, cryptKey = 0x78cd): void {
  if (buf.byteLength === 0) return;
  lib.symbols.cossacks_gsc_decrypt(ptr(buf), buf.byteLength, cryptKey);
}

export function gscEncryptInPlace(buf: Uint8Array, cryptKey = 0x78cd): void {
  if (buf.byteLength === 0) return;
  lib.symbols.cossacks_gsc_encrypt(ptr(buf), buf.byteLength, cryptKey);
}

export function generateTerrainFFI(params: {
  addsh: 1 | 2 | 3;
  seed: number;
  preset: TerrainPreset;
  roughness?: number;
  thMap: Int16Array;
  texMap: Uint8Array;
  waterDeep: Uint8Array;
  waterBright: Uint8Array;
}): void {
  lib.symbols.cossacks_generate_terrain(
    params.addsh,
    params.seed >>> 0,
    TERRAIN_PRESET_IDS[params.preset] ?? 0,
    params.roughness ?? 1.0,
    ptr(params.thMap),
    ptr(params.texMap),
    ptr(params.waterDeep),
    ptr(params.waterBright),
  );
}

export function sculptElevationFFI(params: {
  thMap: Int16Array;
  texMap: Uint8Array;
  waterDeep: Uint8Array;
  waterBright: Uint8Array;
  addsh: 1 | 2 | 3;
  cxPx: number;
  cyPx: number;
  radiusPx: number;
  targetHeight: number;
  falloffPx: number;
  seed?: number;
}): void {
  lib.symbols.cossacks_sculpt_elevation(
    ptr(params.thMap),
    ptr(params.texMap),
    ptr(params.waterDeep),
    ptr(params.waterBright),
    params.addsh,
    Math.round(params.cxPx),
    Math.round(params.cyPx),
    Math.max(16, Math.round(params.radiusPx)),
    Math.round(params.targetHeight),
    Math.max(0, Math.round(params.falloffPx)),
    (params.seed ?? 1453) >>> 0,
  );
}

export function buildTopologyFFI(
  thMap: Int16Array,
  waterDeep: Uint8Array,
  addsh: 1 | 2 | 3,
  isWater: boolean,
): Uint8Array {
  const needed = lib.symbols.cossacks_build_topology(
    ptr(thMap),
    ptr(waterDeep),
    addsh,
    isWater ? 1 : 0,
    ptr(DUMMY_BUF),
    0,
  );
  const out = new Uint8Array(needed);
  lib.symbols.cossacks_build_topology(
    ptr(thMap),
    ptr(waterDeep),
    addsh,
    isWater ? 1 : 0,
    ptr(out),
    needed,
  );
  return out;
}

export function quantizePreview292x190FFI(rgba: Uint8Array, palette768: Uint8Array): Uint8Array {
  if (rgba.byteLength < 292 * 190 * 4) {
    throw new Error(`Expected 292x190 RGBA buffer (221920 bytes), got ${rgba.byteLength}`);
  }
  const out = new Uint8Array(292 * 190);
  lib.symbols.cossacks_quantize_preview_292x190(ptr(rgba), ptr(palette768), ptr(out));
  return out;
}

export interface RlcFrameInput {
  width: number;
  height: number;
  rgba: Uint8Array;
}

export function encodeRlcFramesFFI(
  frames: RlcFrameInput[],
  palette768: Uint8Array,
  dither = true,
): Uint8Array {
  if (frames.length === 0) {
    throw new Error("encodeRlcFramesFFI requires at least 1 frame");
  }
  const widths = new Uint32Array(frames.length);
  const heights = new Uint32Array(frames.length);
  let totalRgba = 0;
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i]!;
    widths[i] = f.width;
    heights[i] = f.height;
    const expected = f.width * f.height * 4;
    if (f.rgba.byteLength < expected) {
      throw new Error(`Frame ${i} RGBA buffer too small: ${f.rgba.byteLength} < ${expected}`);
    }
    totalRgba += expected;
  }
  const concat = new Uint8Array(totalRgba);
  let off = 0;
  for (const f of frames) {
    const len = f.width * f.height * 4;
    concat.set(f.rgba.subarray(0, len), off);
    off += len;
  }

  const needed = lib.symbols.cossacks_encode_rlc(
    ptr(concat),
    ptr(widths),
    ptr(heights),
    frames.length,
    ptr(palette768),
    dither ? 1 : 0,
    ptr(DUMMY_BUF),
    0,
  );
  const out = new Uint8Array(needed);
  lib.symbols.cossacks_encode_rlc(
    ptr(concat),
    ptr(widths),
    ptr(heights),
    frames.length,
    ptr(palette768),
    dither ? 1 : 0,
    ptr(out),
    needed,
  );
  return out;
}

export function renderMapRgbaFFI(params: {
  thMap: Int16Array;
  waterDeep: Uint8Array;
  addsh: 1 | 2 | 3;
  spritesPacked: Uint8Array;
  nSprites: number;
  wallsPacked: Uint8Array;
  nWalls: number;
  unitsPacked: Uint8Array;
  nUnits: number;
  zonesPacked: Uint8Array;
  nZones: number;
  width: number;
  height: number;
}): Uint8Array {
  const out = new Uint8Array(params.width * params.height * 4);
  lib.symbols.cossacks_render_map_rgba(
    ptr(params.thMap),
    ptr(params.waterDeep),
    params.addsh,
    safePtr(params.spritesPacked),
    params.nSprites >>> 0,
    safePtr(params.wallsPacked),
    params.nWalls >>> 0,
    safePtr(params.unitsPacked),
    params.nUnits >>> 0,
    safePtr(params.zonesPacked),
    params.nZones >>> 0,
    params.width,
    params.height,
    ptr(out),
  );
  return out;
}
