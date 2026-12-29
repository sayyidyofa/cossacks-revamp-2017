import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { encodeBmp24, generateProceduralLoreBannerRgba, type LoreBannerTheme } from "./image";
import { GameFileSystem } from "./gsc";

export interface MissionManifestEntry {
  /** Mission ID starting with '#', e.g. "#Mehmed01" */
  id: string;
  /** Display title shown in mission list */
  title: string;
  /** Relative path using backslashes, e.g. "Missions\\Ottoman\\Mehmed01\\Mission.dll" */
  dllRelPath: string;
  /** Relative path using backslashes, e.g. "Missions\\Ottoman\\Mehmed01\\Mehmed01.m3d" */
  mapRelPath: string;
  /** Relative path to mission #BRIEFING / #PAGE text file */
  textRelPath: string;
  /** Optional relative paths to intro story text files */
  introRelPaths?: string[];
  /** Whether unlocked initially in campaign ("ON" for mission 1, "OFF" for locked missions) */
  initiallyOpen?: boolean;
  /** Indices (1-based within campaign, or 0) unlocked upon completing this mission (up to 3) */
  unlockMissionIndices?: [number, number, number];
}

export interface CampaignSpec {
  /** Campaign title shown in Campaigns menu */
  title: string;
  /** Campaign overview story text */
  overviewText: string;
  /** Folder slug under Missions\, e.g. "OttomanMehmed" */
  folderSlug: string;
  /** Optional theme for auto-generating campaign background BMP if none provided */
  bannerTheme?: LoreBannerTheme;
  /** Missions in campaign order */
  missions: MissionManifestEntry[];
  /** Also register missions in Missions\SingleMiss.txt for quick testing in Single Missions menu */
  alsoRegisterInSingleMissions?: boolean;
}

function toCrlf(s: string): string {
  return s.replace(/\r?\n/g, "\r\n");
}

function readBaseGameText(targetDir: string, relPath: string): string | null {
  const fs = new GameFileSystem(targetDir);
  return fs.readText(relPath);
}

/**
 * Packages and registers a multi-mission Cossacks Campaign into `targetDir` (either a live
 * Cossacks game directory or an output mod directory that can be copied straight into the game root).
 *
 * Writes/merges:
 * - `Missions\Missions.txt` (`MissPack::LoadMissions` format)
 * - `Missions\Campaigns.txt` & `Missions\Campagins.txt` (`CampaginPack` format)
 * - `Missions\SingleMiss.txt` (optional, for instant access from Single Missions menu)
 * - Campaign overview `.txt` and background `.bmp`
 */
export function packageCampaignManifests(
  targetDir: string,
  spec: CampaignSpec,
  mergeExisting = true,
): {
  writtenFiles: string[];
  campaignCount: number;
  missionIds: string[];
} {
  const root = resolve(targetDir);
  const writtenFiles: string[] = [];

  const writeRel = (relWinPath: string, data: string | Buffer) => {
    const posixRel = relWinPath.replace(/\\/g, "/");
    const full = join(root, posixRel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, data);
    writtenFiles.push(full);
  };

  // 1. Campaign overview text & background BMP
  const campTextRel = `Missions\\${spec.folderSlug}\\CampaignOverview.txt`;
  const campBmpRel = `Interface\\Background_${spec.folderSlug}_Campaign.bmp`;
  writeRel(campTextRel, toCrlf(spec.overviewText.trim() + "\n"));

  const banner = generateProceduralLoreBannerRgba({
    width: 480,
    height: 320,
    theme: spec.bannerTheme ?? "ottoman_crimson",
    seed: 1453,
  });
  writeRel(campBmpRel, encodeBmp24(banner.rgba, banner.width, banner.height));

  // 2. Build new Missions.txt records
  const newMissionRecords: string[] = [];
  const newIds = new Set<string>();
  for (const m of spec.missions) {
    const id = m.id.startsWith("#") ? m.id : `#${m.id}`;
    newIds.add(id);
    const intros = m.introRelPaths && m.introRelPaths.length > 0 ? m.introRelPaths : [m.textRelPath];
    newMissionRecords.push(
      [
        id,
        m.title,
        m.dllRelPath.replace(/\//g, "\\"),
        m.mapRelPath.replace(/\//g, "\\"),
        m.textRelPath.replace(/\//g, "\\"),
        String(intros.length),
        ...intros.map((p) => p.replace(/\//g, "\\")),
      ].join("\r\n"),
    );
  }

  let existingMissionsBody = "";
  if (mergeExisting) {
    const raw = readBaseGameText(root, "Missions\\Missions.txt");
    if (raw) {
      // Strip trailing '#' sentinel and any previous records with same IDs
      const lines = raw.split(/\r?\n/);
      const kept: string[] = [];
      let i = 0;
      while (i < lines.length) {
        const id = lines[i]?.trim();
        if (!id || id === "#") break;
        if (i + 5 >= lines.length) break;
        const nIntro = parseInt(lines[i + 5]!.trim(), 10) || 0;
        const recLen = 6 + nIntro;
        if (!newIds.has(id)) {
          kept.push(lines.slice(i, i + recLen).join("\r\n"));
        }
        i += recLen;
      }
      if (kept.length > 0) {
        existingMissionsBody = kept.join("\r\n") + "\r\n";
      }
    }
  }

  const missionsTxt = `${existingMissionsBody}${newMissionRecords.join("\r\n")}\r\n#\r\n`;
  writeRel("Missions\\Missions.txt", missionsTxt);

  // 3. Build Campaigns.txt (and fallback Campagins.txt)
  const campRows = spec.missions.map((m, idx) => {
    const id = m.id.startsWith("#") ? m.id : `#${m.id}`;
    const openStr = (m.initiallyOpen ?? idx === 0) ? "ON" : "OFF";
    const defaultNext = idx + 1 < spec.missions.length ? idx + 1 : 0;
    const [op1, op2, op3] = m.unlockMissionIndices ?? [defaultNext, 0, 0];
    return `${id} ${openStr} ${op1} ${op2} ${op3}`;
  });

  const newCampBlock = [
    spec.title,
    campTextRel,
    campBmpRel,
    String(spec.missions.length),
    ...campRows,
  ].join("\r\n");

  let totalCampaigns = 1;
  let mergedCampBlocks = newCampBlock;

  if (mergeExisting) {
    const rawCamp =
      readBaseGameText(root, "Missions\\Campaigns.txt") ??
      readBaseGameText(root, "Missions\\Campagins.txt");
    if (rawCamp) {
      const lines = rawCamp.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 0);
      const oldCount = parseInt(lines[0] ?? "0", 10);
      if (oldCount > 0) {
        const keptBlocks: string[] = [];
        let p = 1;
        for (let c = 0; c < oldCount && p + 3 < lines.length; c++) {
          const title = lines[p]!;
          const cText = lines[p + 1]!;
          const cBmp = lines[p + 2]!;
          const nMiss = parseInt(lines[p + 3]!, 10) || 0;
          const mRows = lines.slice(p + 4, p + 4 + nMiss);
          p += 4 + nMiss;
          if (title.toLowerCase() !== spec.title.toLowerCase()) {
            keptBlocks.push([title, cText, cBmp, String(nMiss), ...mRows].join("\r\n"));
          }
        }
        if (keptBlocks.length > 0) {
          totalCampaigns = keptBlocks.length + 1;
          mergedCampBlocks = [...keptBlocks, newCampBlock].join("\r\n");
        }
      }
    }
  }

  const campaignsTxt = `${totalCampaigns}\r\n${mergedCampBlocks}\r\n`;
  writeRel("Missions\\Campaigns.txt", campaignsTxt);
  writeRel("Missions\\Campagins.txt", campaignsTxt);

  // 4. Optionally register in SingleMiss.txt
  if (spec.alsoRegisterInSingleMissions !== false) {
    const existingIds: string[] = [];
    if (mergeExisting) {
      const rawSm = readBaseGameText(root, "Missions\\SingleMiss.txt");
      if (rawSm) {
        const toks = rawSm.trim().split(/\s+/);
        const cnt = parseInt(toks[0] ?? "0", 10) || 0;
        for (let k = 1; k <= cnt && k < toks.length; k++) {
          if (!newIds.has(toks[k]!)) existingIds.push(toks[k]!);
        }
      }
    }
    const allIds = [...existingIds, ...newIds];
    writeRel("Missions\\SingleMiss.txt", `${allIds.length}\r\n${allIds.join("\r\n")}\r\n`);
  }

  return {
    writtenFiles,
    campaignCount: totalCampaigns,
    missionIds: [...newIds],
  };
}

// ============================================================================
// Historical Battles & Wars Packager (`History_battl\Battles.txt` & `Wars.txt`)
// ============================================================================

export interface HistoricalBattleHint {
  x: number;
  y: number;
  text: string;
}

export interface HistoricalBattleSpec {
  id: string;
  mapRelPath: string;
  encyclopediaText: string;
  briefText: string;
  bigHeader: string;
  date: string;
  smallHeader: string;
  redUnitsSummary: string;
  blueUnitsSummary: string;
  hints?: HistoricalBattleHint[];
  tacticalMapRgba?: { width: number; height: number; rgba: Uint8Array };
}

export interface HistoricalWarSpec {
  name: string;
  date: string;
  warEssayText: string;
  folderSlug: string;
  battles: HistoricalBattleSpec[];
}

export function packageHistoricalWarManifests(
  targetDir: string,
  war: HistoricalWarSpec,
): { writtenFiles: string[]; battleIds: string[] } {
  const root = resolve(targetDir);
  const writtenFiles: string[] = [];

  const writeRel = (relWinPath: string, data: string | Buffer) => {
    const full = join(root, relWinPath.replace(/\\/g, "/"));
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, data);
    writtenFiles.push(full);
  };

  const warTextRel = `History_battl\\${war.folderSlug}_war.txt`;
  writeRel(warTextRel, toCrlf(war.warEssayText.trim() + "\n"));

  const battleBlocks: string[] = [];
  const battleIds: string[] = [];

  for (const b of war.battles) {
    battleIds.push(b.id);
    const encRel = `History_battl\\${b.id}_hist.txt`;
    const brfRel = `History_battl\\${b.id}_brief.txt`;
    const bigBmpRel = `History_battl\\HistoricalMaps\\MHM_${b.id}_B.bmp`;
    const miniBmpRel = `History_battl\\HistoricalMaps\\MHS_${b.id}_B.bmp`;

    writeRel(encRel, toCrlf(b.encyclopediaText.trim() + "\n"));
    writeRel(brfRel, toCrlf(b.briefText.trim() + "\n"));

    const bigImg = b.tacticalMapRgba ?? generateProceduralLoreBannerRgba({ width: 380, height: 210, theme: "siege_artillery" });
    writeRel(bigBmpRel, encodeBmp24(bigImg.rgba, bigImg.width, bigImg.height));
    const miniImg = generateProceduralLoreBannerRgba({ width: 198, height: 108, theme: "ottoman_crimson" });
    writeRel(miniBmpRel, encodeBmp24(miniImg.rgba, miniImg.width, miniImg.height));

    const hints = b.hints ?? [];
    const hintLines: string[] = [String(hints.length)];
    for (const h of hints) {
      hintLines.push(`${Math.round(h.x)} ${Math.round(h.y)}`);
      hintLines.push(h.text.replace(/\r?\n/g, " ").trim());
    }

    battleBlocks.push(
      [
        `${b.id} ${b.mapRelPath.replace(/\//g, "\\")} ${encRel} ${brfRel} ${bigBmpRel} ${miniBmpRel}`,
        b.bigHeader,
        b.date,
        b.smallHeader,
        b.redUnitsSummary,
        b.blueUnitsSummary,
        ...hintLines,
      ].join("\r\n"),
    );
  }

  writeRel("History_battl\\Battles.txt", `${battleBlocks.length}\r\n${battleBlocks.join("\r\n")}\r\n`);
  const warBlock = [
    "1",
    war.name,
    war.date,
    warTextRel,
    String(battleIds.length),
    battleIds.join(" "),
  ].join("\r\n");
  writeRel("History_battl\\Wars.txt", `${warBlock}\r\n`);

  return { writtenFiles, battleIds };
}
