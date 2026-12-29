import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import type { CossacksMap } from "./m3d";
import { parseMissionTextFile } from "./lore";

export const SDK_DIR = join(import.meta.dir, "..", "sdk");
export const SCENARIO_API_HEADER_PATH = join(SDK_DIR, "ScenarioAPI.h");
export const DMCR_DEF_PATH = join(SDK_DIR, "dmcr.def");
export const DMCR_IMPORT_LIB_PATH = join(SDK_DIR, "libdmcr.dll.a");

export interface ScenarioValidationReport {
  valid: boolean;
  referencedGroups: string[];
  referencedZones: string[];
  referencedPages: string[];
  referencedBriefingSlots: string[];
  missingGroups: string[];
  missingZones: string[];
  missingPages: string[];
  missingBriefingSlots: string[];
  hasProcessScenaryExport: boolean;
  warnings: string[];
}

function extractRegexCaptures(source: string, re: RegExp): string[] {
  const set = new Set<string>();
  let m: RegExpExecArray | null;
  while ((m = re.exec(source)) !== null) {
    if (m[1] !== undefined) set.add(m[1]);
  }
  return [...set];
}

/**
 * Statically cross-validates a scenario C++ source file against a `.m3d` map and `.txt` lore file
 * to prevent runtime `IntErr` dialogs (`RegisterUnits : Unknown ID`, `RegisterZone : Unknown zone`, missing `#PAGE`).
 */
export function validateScenarioSource(params: {
  cppSource: string;
  map?: CossacksMap;
  missionText?: string;
}): ScenarioValidationReport {
  // Strip C/C++ comments before scanning literals
  const stripped = params.cppSource
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "");

  const referencedGroups = extractRegexCaptures(
    stripped,
    /\bRegisterUnits\s*\([^,]+,\s*"([^"]+)"\s*\)/g,
  );
  const referencedZones = [
    ...new Set([
      ...extractRegexCaptures(stripped, /\bRegisterZone\s*\([^,]+,\s*"([^"]+)"\s*\)/g),
      ...extractRegexCaptures(stripped, /\bRegisterVisibleZone\s*\([^,]+,\s*"([^"]+)"\s*\)/g),
    ]),
  ];
  const referencedPages = [
    ...new Set([
      ...extractRegexCaptures(stripped, /\bShowPage\s*\(\s*"([^"]+)"\s*\)/g),
      ...extractRegexCaptures(stripped, /\bShowPageParam\s*\(\s*"([^"]+)"/g),
      ...extractRegexCaptures(stripped, /\bAskComplexQuestion\s*\([^,]+,\s*"([^"]+)"/g),
      ...extractRegexCaptures(stripped, /\bAskMultilineQuestion\s*\([^,]+,\s*"([^"]+)"/g),
    ]),
  ];
  const referencedBriefingSlots = [
    ...new Set([
      ...extractRegexCaptures(stripped, /\bDisableMission\s*\(\s*'([A-Za-z])'\s*\)/g),
      ...extractRegexCaptures(stripped, /\bEnableMission\s*\(\s*'([A-Za-z])'\s*\)/g),
    ]),
  ];

  const hasProcessScenaryExport = /\bProcessScenary\s*\(\s*(?:void)?\s*\)/.test(stripped);

  const missingGroups: string[] = [];
  const missingZones: string[] = [];
  const missingPages: string[] = [];
  const missingBriefingSlots: string[] = [];
  const warnings: string[] = [];

  if (!hasProcessScenaryExport) {
    warnings.push("C++ source does not define `void ProcessScenary()` — required by dmcr.exe!");
  }

  if (params.map) {
    const mapGroups = new Set(params.map.groups.map((g) => g.name));
    const mapZones = new Set(params.map.zones.map((z) => z.name));
    for (const g of referencedGroups) {
      if (!mapGroups.has(g)) missingGroups.push(g);
    }
    for (const z of referencedZones) {
      if (!mapZones.has(z)) missingZones.push(z);
    }
  }

  if (params.missionText !== undefined) {
    const pages = parseMissionTextFile(params.missionText);
    const pageIds = new Set(pages.map((p) => p.id));
    for (const pid of referencedPages) {
      if (!pageIds.has(pid)) missingPages.push(pid);
    }
    const briefing = pages.find((p) => p.id === "#BRIEFING");
    const briefingGates = new Set(briefing?.gateLetters ?? []);
    for (const slot of referencedBriefingSlots) {
      if (!briefingGates.has(slot)) missingBriefingSlots.push(slot);
    }
  }

  const valid =
    hasProcessScenaryExport &&
    missingGroups.length === 0 &&
    missingZones.length === 0 &&
    missingPages.length === 0 &&
    missingBriefingSlots.length === 0;

  return {
    valid,
    referencedGroups,
    referencedZones,
    referencedPages,
    referencedBriefingSlots,
    missingGroups,
    missingZones,
    missingPages,
    missingBriefingSlots,
    hasProcessScenaryExport,
    warnings,
  };
}

export interface CompileScenarioResult {
  ok: boolean;
  dllPath: string;
  compilerUsed: string;
  byteLength: number;
  exportsVerified: string[];
  diagnostics: string;
  validation: ScenarioValidationReport;
}

function ensureImportLib(): void {
  if (existsSync(DMCR_IMPORT_LIB_PATH)) return;
  const res = spawnSync(
    "i686-w64-mingw32-dlltool",
    ["-d", DMCR_DEF_PATH, "-l", DMCR_IMPORT_LIB_PATH],
    { encoding: "utf8" },
  );
  if (res.status !== 0) {
    throw new Error(`Failed to generate libdmcr.dll.a: ${res.stderr || res.error?.message}`);
  }
}

/**
 * Compiles C++ scenario source code into a 32-bit Windows PE `.dll` (`pei-i386`)
 * linked against `dmcr.exe` (`libdmcr.dll.a`) and verifies that `ProcessScenary` is exported undecorated.
 */
export function compileScenarioDll(params: {
  cppSource: string;
  outputDllPath: string;
  saveSourcePath?: string;
  map?: CossacksMap;
  missionText?: string;
}): CompileScenarioResult {
  const validation = validateScenarioSource({
    cppSource: params.cppSource,
    map: params.map,
    missionText: params.missionText,
  });

  const outDll = resolve(params.outputDllPath);
  mkdirSync(dirname(outDll), { recursive: true });

  const tmpDir = mkdtempSync(join(tmpdir(), "cossacks-scen-"));
  const srcPath = params.saveSourcePath ? resolve(params.saveSourcePath) : join(tmpDir, "Mission.cpp");
  mkdirSync(dirname(srcPath), { recursive: true });

  // Automatically prepend `#include "ScenarioAPI.h"` if not already included
  const fullSource = /ScenarioAPI\.h/.test(params.cppSource)
    ? params.cppSource
    : `#include "ScenarioAPI.h"\n\n${params.cppSource}\n`;
  writeFileSync(srcPath, fullSource, "utf8");

  try {
    ensureImportLib();

    const mingwArgs = [
      "-O2",
      "-std=c++17",
      "-shared",
      "-static-libgcc",
      "-static-libstdc++",
      `-I${SDK_DIR}`,
      srcPath,
      DMCR_IMPORT_LIB_PATH,
      "-Wl,--enable-stdcall-fixup",
      "-Wl,--kill-at",
      "-o",
      outDll,
    ];

    const res = spawnSync("i686-w64-mingw32-g++", mingwArgs, { encoding: "utf8", timeout: 60_000 });
    const diagnostics = [res.stdout, res.stderr, res.error?.message].filter(Boolean).join("\n").trim();

    if (res.status !== 0 || !existsSync(outDll)) {
      return {
        ok: false,
        dllPath: outDll,
        compilerUsed: "i686-w64-mingw32-g++",
        byteLength: 0,
        exportsVerified: [],
        diagnostics,
        validation,
      };
    }

    const byteLength = readFileSync(outDll).byteLength;

    // Verify PE export table contains undecorated ProcessScenary
    const exportsVerified: string[] = [];
    const objdump = spawnSync("i686-w64-mingw32-objdump", ["-p", outDll], { encoding: "utf8" });
    if (objdump.status === 0) {
      const expSection = objdump.stdout.split("Ordinal/Name Pointer")[1] ?? "";
      for (const line of expSection.split(/\r?\n/)) {
        if (!line.trim() && exportsVerified.length > 0) break;
        const m = line.match(/^\s*\[\s*\d+\]\s+\+base\[\s*\d+\]\s+[0-9a-fA-F]+\s+(\S+)/);
        if (m?.[1]) exportsVerified.push(m[1]);
      }
    }

    return {
      ok: exportsVerified.includes("ProcessScenary"),
      dllPath: outDll,
      compilerUsed: "i686-w64-mingw32-g++",
      byteLength,
      exportsVerified,
      diagnostics,
      validation,
    };
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}
