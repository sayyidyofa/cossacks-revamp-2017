import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  decodeImageBufferToRgba,
  encodeImagesToRlc,
  generateProceduralLoreBannerRgba,
  loadPalette768,
  resizeRgbaBilinear,
  type LoreBannerTheme,
} from "./image";

export interface BriefingObjective {
  /** Single letter slot ('B'..'Z') for active objective; completed strike-through uses next letter automatically if desired */
  activeSlot: string;
  /** Optional single letter slot for struck-through (~completed~) line */
  completedSlot?: string;
  text: string;
}

export interface LorePageSpec {
  /** Page identifier WITH or WITHOUT leading '#', e.g. "#PAGE_SULTAN" or "PAGE_SULTAN" */
  id: string;
  /**
   * Artwork header:
   * - "NONE" for text-only scroll
   * - e.g. "Missions\\Pictures\\mehmed_art 0" or "faces 0"
   */
  artworkHeader?: string;
  /** Scroll body text (Note: '#' characters inside body are sanitized because ScenaryInterface::Load treats '#' as page delimiter!) */
  body: string;
}

export interface ParsedLorePage {
  id: string; // includes '#'
  artworkHeader: string;
  body: string;
  gateLetters: string[];
}

function sanitizeNoHash(text: string): string {
  return text.replace(/#/g, "No.");
}

/**
 * Formats a complete Cossacks mission `.txt` file (`#BRIEFING` + `#PAGE...` blocks)
 * with exact `CRLF` line endings as required by `ScenaryInterface::Load` (`ActiveScenary.cpp:374-412`).
 */
export function buildMissionTextFile(params: {
  title: string;
  introParagraphs: string[];
  objectives?: BriefingObjective[];
  briefingArtworkHeader?: string;
  pages?: LorePageSpec[];
}): string {
  const lines: string[] = [];

  const briefArt = params.briefingArtworkHeader?.trim() || "faces 0";
  lines.push(`#BRIEFING ${briefArt}`);
  lines.push(`{A}   ${sanitizeNoHash(params.title)}`);
  lines.push("");
  for (const para of params.introParagraphs) {
    lines.push(sanitizeNoHash(para));
    lines.push("");
  }

  if (params.objectives && params.objectives.length > 0) {
    lines.push("Objectives:");
    for (const obj of params.objectives) {
      const clean = sanitizeNoHash(obj.text);
      const a = obj.activeSlot[0]!;
      lines.push(`{${a}}- ${clean}`);
      if (obj.completedSlot) {
        const c = obj.completedSlot[0]!;
        lines.push(`{${c}}~- ${clean}~`);
      }
    }
    lines.push("");
  }

  for (const page of params.pages ?? []) {
    const pid = page.id.startsWith("#") ? page.id : `#${page.id}`;
    if (/\s/.test(pid)) {
      throw new Error(`Lore page ID '${pid}' must not contain spaces`);
    }
    const art = page.artworkHeader?.trim() || "NONE";
    lines.push(`${pid} ${art}`);
    lines.push(sanitizeNoHash(page.body.trim()));
    lines.push("");
  }

  // Normalize all line endings to CRLF (ScenaryInterface::Load advances +2 on 0x0D!)
  return lines
    .join("\n")
    .replace(/\r?\n/g, "\r\n");
}

/**
 * Parses a Cossacks mission `.txt` file using the exact rules of `ScenaryInterface::Load` & `CreateMissText`.
 */
export function parseMissionTextFile(rawContent: string): ParsedLorePage[] {
  const pages: ParsedLorePage[] = [];
  const text = rawContent;
  let pos = 0;

  while (pos < text.length) {
    const hashIdx = text.indexOf("#", pos);
    if (hashIdx === -1) break;
    let sp = hashIdx;
    while (sp < text.length && text[sp] !== " " && text[sp] !== "\r" && text[sp] !== "\n") {
      sp++;
    }
    const id = text.slice(hashIdx, sp);
    if (sp < text.length && text[sp] === " ") sp++;
    let lineEnd = sp;
    while (lineEnd < text.length && text[lineEnd] !== "\r" && text[lineEnd] !== "\n") {
      lineEnd++;
    }
    const artworkHeader = text.slice(sp, lineEnd).trim();
    if (lineEnd < text.length && text[lineEnd] === "\r") lineEnd++;
    if (lineEnd < text.length && text[lineEnd] === "\n") lineEnd++;

    const nextHash = text.indexOf("#", lineEnd);
    const bodyEnd = nextHash === -1 ? text.length : nextHash;
    const body = text.slice(lineEnd, bodyEnd);

    const gateLetters: string[] = [];
    for (let i = 0; i + 1 < body.length; i++) {
      if (body[i] === "{") {
        gateLetters.push(body[i + 1]!);
        i += 2;
      }
    }

    pages.push({ id, artworkHeader, body, gateLetters });
    pos = bodyEnd;
  }

  return pages;
}

export interface LoreArtworkSource {
  /** Optional path to an existing PNG or 24/32-bit BMP illustration (e.g. from an AI image generator) */
  imagePath?: string;
  /** Or generate a stylized procedural Cossacks parchment/heraldic illustration on the fly */
  proceduralTheme?: LoreBannerTheme;
  width?: number;
  height?: number;
  seed?: number;
}

/**
 * Compiles one or more external PNG/BMP illustrations (or procedural heraldic themes)
 * into a genuine Cossacks `.rlc` RLE sprite sheet quantized to `agew_1.pal`.
 *
 * When saved to `<gameDir>/Missions/Pictures/<name>.rlc`, any `#PAGE` or `#BRIEFING`
 * can display frame `k` via:
 *   `#PAGE01 Missions\Pictures\<name> <k>`
 */
export function compileLoreArtworkToRlc(params: {
  outputRlcPath: string;
  frames: LoreArtworkSource[];
  gameDir?: string;
  dither?: boolean;
}): { outputRlcPath: string; byteLength: number; frameCount: number } {
  const pal = loadPalette768(params.gameDir);
  const rlcFrames = params.frames.map((src, idx) => {
    const targetW = src.width ?? 360;
    const targetH = src.height ?? 140;
    if (src.imagePath) {
      const decoded = decodeImageBufferToRgba(readFileSync(src.imagePath));
      const rgba =
        decoded.width === targetW && decoded.height === targetH
          ? decoded.rgba
          : resizeRgbaBilinear(decoded.rgba, decoded.width, decoded.height, targetW, targetH);
      return { width: targetW, height: targetH, rgba };
    }
    return generateProceduralLoreBannerRgba({
      width: targetW,
      height: targetH,
      theme: src.proceduralTheme ?? "ottoman_crimson",
      seed: src.seed ?? 1453 + idx * 97,
    });
  });

  const encoded = encodeImagesToRlc(rlcFrames, pal, params.dither ?? true);
  mkdirSync(dirname(params.outputRlcPath), { recursive: true });
  writeFileSync(params.outputRlcPath, encoded);
  return {
    outputRlcPath: params.outputRlcPath,
    byteLength: encoded.byteLength,
    frameCount: rlcFrames.length,
  };
}
