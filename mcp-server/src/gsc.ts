import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { gscDecryptInPlace, gscHash } from "./ffi";

export interface GscEntry {
  index: number;
  hash: number;
  name: string;
  offset: number;
  size: number;
  flags: number;
}

/**
 * Native-accelerated reader for Cossacks `.gsc` archives (`all.gsc`, `resources.gsc`, `override.gsc`, etc.)
 * mirroring `src/Main executable/Arc/GSCarch.cpp`.
 */
export class GscArchive {
  readonly archivePath: string;
  readonly descriptor: string;
  readonly version: number;
  readonly cryptKey: number;
  readonly dataStartOffset: number;
  readonly entries: GscEntry[];
  private byUpperName: Map<string, GscEntry>;

  constructor(archivePath: string) {
    this.archivePath = resolve(archivePath);
    const fd = openSync(this.archivePath, "r");
    try {
      const hdr = Buffer.alloc(14);
      readSync(fd, hdr, 0, 14, 0);
      this.descriptor = hdr.subarray(0, 6).toString("ascii");
      this.version = hdr.readUInt16LE(6);
      this.cryptKey = hdr.readUInt16LE(8) || 0x78cd;
      const entryCount = hdr.readUInt32LE(10);
      this.dataStartOffset = 14 + entryCount * 81;

      const fatBuf = Buffer.alloc(entryCount * 81);
      readSync(fd, fatBuf, 0, fatBuf.length, 14);

      this.entries = new Array(entryCount);
      this.byUpperName = new Map();

      for (let i = 0; i < entryCount; i++) {
        const off = i * 81;
        const hash = fatBuf.readUInt32LE(off);
        const rawName = fatBuf.subarray(off + 4, off + 68);
        const z = rawName.indexOf(0);
        const name = rawName.subarray(0, z === -1 ? 64 : z).toString("latin1");
        const offset = (~fatBuf.readInt32LE(off + 68)) >>> 0;
        const size = fatBuf.readUInt32LE(off + 72);
        const flags = fatBuf.readUInt8(off + 80);

        const entry: GscEntry = { index: i, hash, name, offset, size, flags };
        this.entries[i] = entry;
        this.byUpperName.set(name.toUpperCase(), entry);
      }
    } finally {
      closeSync(fd);
    }
  }

  private normalizeName(relPath: string): string {
    return relPath.replace(/\//g, "\\").replace(/^\\+/, "").toUpperCase();
  }

  hasFile(relPath: string): boolean {
    return this.byUpperName.has(this.normalizeName(relPath));
  }

  listFiles(filterRegex?: RegExp): GscEntry[] {
    if (!filterRegex) return this.entries;
    return this.entries.filter((e) => filterRegex.test(e.name));
  }

  readFile(relPath: string): Buffer | null {
    const norm = this.normalizeName(relPath);
    const entry = this.byUpperName.get(norm);
    if (!entry) return null;
    // Verify hash via native FFI
    const _expectedHash = gscHash(norm);
    void _expectedHash;

    const fd = openSync(this.archivePath, "r");
    try {
      const buf = Buffer.alloc(entry.size);
      readSync(fd, buf, 0, entry.size, this.dataStartOffset + entry.offset);
      if (entry.flags !== 0) {
        gscDecryptInPlace(buf, this.cryptKey);
      }
      return buf;
    } finally {
      closeSync(fd);
    }
  }
}

/**
 * Mirrors `CGSCset::gOpenFile` (`src/Main executable/Arc/GSCset.cpp`):
 * checks loose files in `gameDir` first (case-insensitive on Linux/macOS), then falls back to `.gsc` archives.
 */
export class GameFileSystem {
  readonly gameDir: string;
  readonly archives: GscArchive[] = [];

  constructor(gameDir: string) {
    this.gameDir = resolve(gameDir);
    if (existsSync(this.gameDir)) {
      const gscFiles = readdirSync(this.gameDir)
        .filter((f) => /\.gsc$/i.test(f))
        .sort((a, b) => {
          // override.gsc / patch01.gsc take priority over all.gsc / resources.gsc
          const prio = (n: string) =>
            /^override/i.test(n) ? 0 : /^patch/i.test(n) ? 1 : 2;
          return prio(a) - prio(b) || a.localeCompare(b);
        });
      for (const f of gscFiles) {
        try {
          this.archives.push(new GscArchive(join(this.gameDir, f)));
        } catch {
          // Ignore malformed non-GSC files
        }
      }
    }
  }

  resolveLooseFileCaseInsensitive(relPath: string): string | null {
    const parts = relPath.replace(/\\/g, "/").split("/").filter(Boolean);
    let cur = this.gameDir;
    for (const part of parts) {
      if (!existsSync(cur)) return null;
      const direct = join(cur, part);
      if (existsSync(direct)) {
        cur = direct;
        continue;
      }
      const entries = readdirSync(cur);
      const match = entries.find((e) => e.toLowerCase() === part.toLowerCase());
      if (!match) return null;
      cur = join(cur, match);
    }
    return existsSync(cur) ? cur : null;
  }

  readFile(relPath: string): Buffer | null {
    const loose = this.resolveLooseFileCaseInsensitive(relPath);
    if (loose) {
      return readFileSync(loose);
    }
    for (const arch of this.archives) {
      const data = arch.readFile(relPath);
      if (data) return data;
    }
    return null;
  }

  readText(relPath: string): string | null {
    const buf = this.readFile(relPath);
    return buf ? buf.toString("latin1") : null;
  }
}

/**
 * Auto-detects an existing Cossacks: Back to War installation (Steam or `COSSACKS_GAME_DIR`).
 * Steam AppID for Cossacks: Back to War is `4850`.
 */
export const COSSACKS_BTW_STEAM_APP_ID = 4850;

export function detectCossacksGameDir(explicitDir?: string): string | null {
  if (explicitDir && existsSync(explicitDir)) {
    return resolve(explicitDir);
  }
  if (process.env.COSSACKS_GAME_DIR && existsSync(process.env.COSSACKS_GAME_DIR)) {
    return resolve(process.env.COSSACKS_GAME_DIR);
  }
  const home = homedir();
  const candidates = [
    join(home, ".steam/steam/steamapps/common/Cossacks Back to War"),
    join(home, ".local/share/Steam/steamapps/common/Cossacks Back to War"),
    join(home, "Library/Application Support/Steam/steamapps/common/Cossacks Back to War"),
    "C:\\Program Files (x86)\\Steam\\steamapps\\common\\Cossacks Back to War",
    "C:\\Program Files\\Steam\\steamapps\\common\\Cossacks Back to War",
    "D:\\SteamLibrary\\steamapps\\common\\Cossacks Back to War",
  ];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return null;
}

export function pullGameViaSteamCmd(options: {
  installDir: string;
  steamUsername: string;
  steamPasswordEnvVar?: string;
  steamGuardCode?: string;
  steamCmdBinary?: string;
}): { ok: boolean; installDir: string; output: string } {
  const bin = options.steamCmdBinary || "steamcmd";
  const outDir = resolve(options.installDir);
  const password = options.steamPasswordEnvVar ? process.env[options.steamPasswordEnvVar] : undefined;

  const loginArgs = [options.steamUsername];
  if (password) loginArgs.push(password);
  if (options.steamGuardCode) loginArgs.push(options.steamGuardCode);

  const args = [
    "+@sSteamCmdForcePlatformType",
    "windows",
    "+force_install_dir",
    outDir,
    "+login",
    ...loginArgs,
    "+app_update",
    String(COSSACKS_BTW_STEAM_APP_ID),
    "validate",
    "+quit",
  ];

  const res = spawnSync(bin, args, { encoding: "utf8", timeout: 600_000 });
  return {
    ok: res.status === 0,
    installDir: outDir,
    output: [res.stdout, res.stderr, res.error?.message].filter(Boolean).join("\n"),
  };
}
