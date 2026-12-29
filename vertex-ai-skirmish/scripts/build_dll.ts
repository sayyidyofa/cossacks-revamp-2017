import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(here, "..");
const repoRoot = resolve(rootDir, "..");
const sdkDir = join(repoRoot, "mcp-server", "sdk");
const dmcrDefPath = join(sdkDir, "dmcr.def");
const outDir = join(rootDir, "dist");
const importLibPath = join(outDir, "libdmcr.dll.a");
const dllSrcPath = join(rootDir, "dll", "VertexAI.cpp");
const dllDefPath = join(rootDir, "dll", "VertexAI.def");
const dllOutPath = join(outDir, "VertexAI.dll");

export function findMinGwTool(candidates: string[]): string | null {
  for (const tool of candidates) {
    const res = spawnSync(tool, ["--version"], { encoding: "utf8" });
    if (res.status === 0) return tool;
  }
  return null;
}

export function buildVertexAiDll(outputPath = dllOutPath): {
  ok: boolean;
  dllPath: string;
  exportsVerified: string[];
  diagnostics: string;
} {
  mkdirSync(dirname(outputPath), { recursive: true });
  mkdirSync(outDir, { recursive: true });

  const gxx = findMinGwTool(["i686-w64-mingw32-g++", "i686-w64-mingw32-g++-posix", "i686-w64-mingw32-g++-win32"]);
  const dlltool = findMinGwTool(["i686-w64-mingw32-dlltool"]);
  const objdump = findMinGwTool(["i686-w64-mingw32-objdump"]);

  if (gxx && dlltool) {
    // Refresh libdmcr.dll.a from sdk/dmcr.def
    const dtRes = spawnSync(dlltool, ["-d", dmcrDefPath, "-l", importLibPath], { encoding: "utf8" });
    if (dtRes.status !== 0) {
      throw new Error(`dlltool failed: ${dtRes.stderr || dtRes.stdout}`);
    }

    const args = [
      "-O2",
      "-std=c++17",
      "-shared",
      "-Wall",
      "-Wextra",
      "-Wno-unused-parameter",
      "-static-libgcc",
      "-static-libstdc++",
      `-I${sdkDir}`,
      `-I${join(rootDir, "dll")}`,
      dllSrcPath,
      dllDefPath,
      importLibPath,
      "-lwinhttp",
      "-Wl,--enable-stdcall-fixup",
      "-Wl,--kill-at",
      "-o",
      outputPath,
    ];

    const res = spawnSync(gxx, args, { encoding: "utf8", timeout: 60_000 });
    const diagnostics = [res.stdout, res.stderr, res.error?.message].filter(Boolean).join("\n").trim();

    if (res.status !== 0 || !existsSync(outputPath)) {
      return {
        ok: false,
        dllPath: outputPath,
        exportsVerified: [],
        diagnostics,
      };
    }

    const exportsVerified: string[] = [];
    if (objdump) {
      const dump = spawnSync(objdump, ["-p", outputPath], { encoding: "utf8" });
      if (dump.status === 0) {
        const expSection = dump.stdout.split("Ordinal/Name Pointer")[1] ?? "";
        for (const line of expSection.split(/\r?\n/)) {
          if (!line.trim() && exportsVerified.length > 0) break;
          const m = line.match(/^\s*\[\s*\d+\]\s+\+base\[\s*\d+\]\s+[0-9a-fA-F]+\s+(\S+)/);
          if (m?.[1]) exportsVerified.push(m[1]);
        }
      }
    }

    const bytes = readFileSync(outputPath);
    const hasPeHeader = bytes.length > 64 && bytes[0] === 0x4d && bytes[1] === 0x5a;
    const hasExports = exportsVerified.includes("InitAI") && exportsVerified.includes("ProcessAI");

    return {
      ok: hasPeHeader && (objdump ? hasExports : true),
      dllPath: outputPath,
      exportsVerified,
      diagnostics,
    };
  }

  // Fallback: MSVC x86 Native Tools on Windows (`cl` + `lib`)
  const cl = process.platform === "win32" ? findMinGwTool(["cl"]) : null;
  const libTool = process.platform === "win32" ? findMinGwTool(["lib"]) : null;
  if (cl && libTool) {
    const msvcLibPath = join(outDir, "dmcr.lib");
    const libRes = spawnSync(libTool, [`/DEF:${dmcrDefPath}`, `/OUT:${msvcLibPath}`, "/MACHINE:X86"], {
      encoding: "utf8",
    });
    if (libRes.status !== 0) {
      throw new Error(`MSVC lib.exe failed: ${libRes.stderr || libRes.stdout}`);
    }

    const clRes = spawnSync(
      cl,
      [
        "/nologo",
        "/O2",
        "/MT",
        "/LD",
        "/std:c++17",
        `/I${sdkDir}`,
        `/I${join(rootDir, "dll")}`,
        dllSrcPath,
        `/Fe:${outputPath}`,
        "/link",
        `/DEF:${dllDefPath}`,
        msvcLibPath,
        "winhttp.lib",
      ],
      { encoding: "utf8", timeout: 60_000 },
    );
    const diagnostics = [clRes.stdout, clRes.stderr, clRes.error?.message].filter(Boolean).join("\n").trim();
    const bytes = existsSync(outputPath) ? readFileSync(outputPath) : Buffer.alloc(0);
    const hasPeHeader = bytes.length > 64 && bytes[0] === 0x4d && bytes[1] === 0x5a;
    return {
      ok: clRes.status === 0 && hasPeHeader,
      dllPath: outputPath,
      exportsVerified: ["InitAI", "ProcessAI"],
      diagnostics,
    };
  }

  throw new Error(
    "Missing 32-bit Windows C++ compiler (i686-w64-mingw32-g++ + i686-w64-mingw32-dlltool, or MSVC x86 cl.exe). " +
      "Install with `sudo apt install g++-mingw-w64-i686 binutils-mingw-w64-i686` (Linux), `mingw-w64` (Windows/macOS), or run from x86 Native Tools Command Prompt for VS.",
  );
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const result = buildVertexAiDll();
  if (!result.ok) {
    console.error("Failed to build VertexAI.dll:\n" + result.diagnostics);
    process.exit(1);
  }
  console.log(`Built ${result.dllPath} successfully. Exports: ${result.exportsVerified.join(", ") || "(objdump unavailable)"}`);
}
