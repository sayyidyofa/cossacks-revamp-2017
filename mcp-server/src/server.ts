import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { NATIONS_CATALOG, findNation, resolveMonsterId } from "./catalog";
import { CossacksMap, type MapSizeName } from "./m3d";
import {
  buildMissionTextFile,
  compileLoreArtworkToRlc,
  parseMissionTextFile,
} from "./lore";
import {
  SCENARIO_API_HEADER_PATH,
  compileScenarioDll,
  validateScenarioSource,
} from "./compiler";
import {
  packageCampaignManifests,
  packageHistoricalWarManifests,
} from "./campaign";
import {
  GameFileSystem,
  detectCossacksGameDir,
  pullGameViaSteamCmd,
} from "./gsc";
import type { TerrainPreset } from "./ffi";
import type { LoreBannerTheme } from "./image";

const CAMPAIGN_AUTHORING_GUIDE = `# Cossacks: Back to War — AI Campaign & Scenario Authoring Guide

## 1. World Coordinate System
- \`normal\` (\`ADDSH=1\`): \`15360 x 15360\` world pixels (safe buildable range: \`800 .. 14500\`)
- \`large\`  (\`ADDSH=2\`): \`30720 x 30720\` world pixels (safe buildable range: \`1000 .. 29700\`)
- \`huge\`   (\`ADDSH=3\`): \`61440 x 61440\` world pixels (safe buildable range: \`1200 .. 60200\`)
- Note: \`create_or_edit_map\` accepts standard world pixel coordinates \`(x, y)\` everywhere and automatically converts unit coordinates to subpixel \`RealX = x << 4\` in \`UNI3\` and \`ZON1\`.

## 2. Player Slots (0..7)
- Slot \`0\`: Human player by default (Red)
- Slots \`1..7\`: AI enemies, allies, or neutral cities (1=Blue, 2=Turquoise, 3=Purple, 4=Orange, 5=Black, 6=White, 7=Yellow)

## 3. Scenario C++ DLL Lifecycle (\`ProcessScenary\`)
\`dmcr.exe\` calls \`SCENARIO_EXPORT void ProcessScenary()\` on every simulation tick:
\`\`\`cpp
#include "ScenarioAPI.h"

static bool g_initialized = false;
static int  g_stage = 0;
static GAMEOBJ g_vanguard;
static GAMEOBJ g_gateZone;
static GAMEOBJ g_breachZone;

SCENARIO_EXPORT void ProcessScenary() {
    if (!g_initialized) {
        g_initialized = true;
        SetStandartVictory(); // or manage custom victory via ShowVictory()
        RegisterVar(&g_stage, sizeof(g_stage)); // persisted in savegames!

        RegisterUnits(&g_vanguard, "JanissaryVanguard");
        RegisterZone(&g_gateZone, "StRomanusGate");
        RegisterZone(&g_breachZone, "InnerCity");

        // Hide completed (~struck-through~) objective lines initially:
        DisableMission('C');
        DisableMission('E');

        // Show opening parchment scroll with artwork:
        ShowPage("#PAGE_OPENING");
        RunTimer(0, 300);
        return;
    }

    if (g_stage == 0 && GetUnitsAmount0(&g_gateZone, 1) == 0) {
        // Player cleared Player 1 defenders at St. Romanus Gate!
        DisableMission('B');
        EnableMission('C'); // crosses out objective 1 in #BRIEFING
        ShowPage("#PAGE_GATE_BREACHED");
        AttackEnemyInZone(&g_vanguard, &g_breachZone, 1);
        g_stage = 1;
    }

    if (g_stage == 1 && GetUnitsAmount0(&g_breachZone, 1) == 0) {
        DisableMission('D');
        EnableMission('E');
        ShowPage("#PAGE_VICTORY");
        ShowVictory();
        g_stage = 2;
    }

    if (GetTotalAmount0(&g_vanguard) == 0 && GetAmountOfWarriors(0) == 0) {
        LooseGame();
    }
}
\`\`\`

## 4. Custom Artwork in Lore Scrolls (\`.rlc\`)
- Use \`compile_lore_artwork\` to compile PNG/BMP images (or procedural themes) to \`<targetDir>/Missions/Pictures/<pack>.rlc\`.
- Reference frame \`0\`, \`1\`, ... in \`write_mission_lore\` as \`Missions\\\\Pictures\\\\<pack> 0\` (omit the \`.rlc\` extension — \`PreLoadGPImage\` resolves \`.rlc\` automatically!).
`;

export function createCossacksMcpServer(): McpServer {
  const server = new McpServer({
    name: "cossacks-campaign-studio",
    version: "1.0.0",
  });

  // ==========================================================================
  // Resources
  // ==========================================================================

  server.registerResource(
    "scenario-api-header",
    "cossacks://sdk/scenario-api",
    {
      title: "Cossacks ScenarioAPI.h C++ Header",
      description: "Complete C/C++ scenario scripting API exported by dmcr.exe (181 functions + GAMEOBJ).",
      mimeType: "text/x-c++hdr",
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "text/x-c++hdr",
          text: readFileSync(SCENARIO_API_HEADER_PATH, "utf8"),
        },
      ],
    }),
  );

  server.registerResource(
    "campaign-authoring-guide",
    "cossacks://guide/campaign-architecture",
    {
      title: "Cossacks Campaign, Map & Lore Architecture Guide",
      description: "Coordinate conventions, player slots, #BRIEFING objective toggles, .rlc art, and ProcessScenary() patterns.",
      mimeType: "text/markdown",
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "text/markdown",
          text: CAMPAIGN_AUTHORING_GUIDE,
        },
      ],
    }),
  );

  // ==========================================================================
  // Prompts
  // ==========================================================================

  server.registerPrompt(
    "design-historical-campaign",
    {
      title: "Design & Build a Historical Cossacks Campaign",
      description: "Step-by-step workflow to build a complete multi-mission historical campaign (maps, scenario DLLs, lore scrolls, artwork, and manifests).",
      argsSchema: {
        commanderOrTheme: z.string().describe("Historical commander or campaign theme, e.g. 'Sultan Mehmed II Ottoman Campaigns'"),
        playerNation: z.string().default("TURKISH").describe("Primary playable nation, e.g. TURKISH"),
        missionCount: z.string().default("2").describe("Number of missions to generate"),
        outputDir: z.string().describe("Target Cossacks game directory or campaign output folder"),
      },
    },
    ({ commanderOrTheme, playerNation, missionCount, outputDir }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: [
              `Build a playable ${missionCount}-mission Cossacks: Back to War campaign for: "${commanderOrTheme}" (playable nation: ${playerNation}) into "${outputDir}".`,
              "",
              "Follow this exact engineering workflow using the MCP tools:",
              "1. Call `list_nations_and_units` for the player nation and opponent nations to confirm exact unit/building roles and MonsterIDs.",
              "2. For each mission:",
              "   a) Call `create_or_edit_map` with an appropriate terrain preset (`strait_bosphorus`, `coastal_bay`, `river_crossing`, `mountain_pass`, `land_plains`, or `islands`), settlements, fortress walls, named `ActiveZone`s, and named `ActiveGroup`s. Enable `returnPreviewImage: true` and visually inspect the rendered tactical map!",
              "   b) Call `compile_lore_artwork` to create `<outputDir>/Missions/Pictures/<slug>.rlc` illustrations for the briefing and mid-mission historical lore popups.",
              "   c) Call `write_mission_lore` to create the mission `.txt` with `#BRIEFING` (using `{B}` / `{C}~...~` objective slots) and `#PAGE_...` narrative scrolls.",
              "   d) Call `compile_scenario_dll` with C++ `ProcessScenary()` logic binding those exact zone/group/page IDs into `<missionDir>/Mission.dll`, verifying zero missing references and clean PE32 `ProcessScenary` export.",
              "3. Finally, call `package_campaign` to write `Missions\\Missions.txt`, `Missions\\Campaigns.txt`, and `Missions\\SingleMiss.txt`.",
            ].join("\n"),
          },
        },
      ],
    }),
  );

  // ==========================================================================
  // Tools
  // ==========================================================================

  server.registerTool(
    "list_nations_and_units",
    {
      title: "List Nations & Unit MonsterIDs",
      description: "Query playable Cossacks: Back to War nations (e.g. TURKISH / Ottoman, VENECIA, AUSTRIA, RUSSIA, UKRAINE, ALGIR) and their exact unit/building MonsterIDs and semantic roles.",
      inputSchema: {
        nation: z.string().optional().describe("Optional nation name or ID (e.g. 'TURKISH', 'Ottoman', 'VENECIA'). Omit to list all 23 nations."),
        roleTest: z.string().optional().describe("Optional semantic role to resolve (e.g. 'janissary', 'cannon', 'galley', 'town_center')."),
      },
    },
    async ({ nation, roleTest }) => {
      if (!nation) {
        const summary = NATIONS_CATALOG.map((n) => ({
          id: n.id,
          displayName: n.displayName,
          suffix: n.suffix,
          aiDll: n.aiDll,
          unitCount: n.units.length,
        }));
        return {
          content: [{ type: "text", text: JSON.stringify({ nations: summary }, null, 2) }],
        };
      }
      const found = findNation(nation);
      if (!found) {
        return {
          isError: true,
          content: [{ type: "text", text: `Nation '${nation}' not found. Call without 'nation' to see all 23 nations.` }],
        };
      }
      const resolvedRole = roleTest ? resolveMonsterId(found.id, roleTest) : undefined;
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({ nation: found, resolvedRole }, null, 2),
          },
        ],
      };
    },
  );

  server.registerTool(
    "inspect_game_directory",
    {
      title: "Inspect Cossacks Game Directory & .GSC Archives",
      description: "Detects or inspects a Cossacks: Back to War folder, lists .gsc archives via bun:ffi, and optionally searches or reads internal archive files.",
      inputSchema: {
        gameDir: z.string().optional().describe("Path to Cossacks game directory (auto-detects COSSACKS_GAME_DIR or Steam path if omitted)."),
        searchPattern: z.string().optional().describe("Optional regex to search filenames inside .gsc archives (e.g. 'MISSIONS\\\\.*\\.TXT$')."),
        readRelPath: z.string().optional().describe("Optional relative file path to read as text from loose files or .gsc archives (e.g. 'Missions\\\\Campaigns.txt')."),
      },
    },
    async ({ gameDir, searchPattern, readRelPath }) => {
      const resolved = detectCossacksGameDir(gameDir);
      if (!resolved) {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  detected: false,
                  hint: "No local Cossacks directory detected automatically. Pass gameDir, set COSSACKS_GAME_DIR, or use pull_game_via_steamcmd.",
                },
                null,
                2,
              ),
            },
          ],
        };
      }
      const gfs = new GameFileSystem(resolved);
      const archives = gfs.archives.map((a) => ({
        path: a.archivePath,
        descriptor: a.descriptor,
        entries: a.entries.length,
      }));
      const matches = searchPattern
        ? gfs.archives.flatMap((a) => a.listFiles(new RegExp(searchPattern, "i")).slice(0, 100).map((e) => e.name))
        : undefined;
      const fileContent = readRelPath ? gfs.readText(readRelPath)?.slice(0, 8000) ?? null : undefined;

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({ detected: true, gameDir: resolved, archives, matches, fileContent }, null, 2),
          },
        ],
      };
    },
  );

  server.registerTool(
    "pull_game_via_steamcmd",
    {
      title: "Download Cossacks: Back to War via SteamCMD",
      description: "Downloads Cossacks: Back to War (Steam AppID 4850, Windows depot) using steamcmd. Reads password from an environment variable (default STEAM_PASSWORD) to avoid exposing plaintext secrets.",
      inputSchema: {
        installDir: z.string().describe("Target directory where Steam files should be downloaded."),
        steamUsername: z.string().describe("Steam account username."),
        steamPasswordEnvVar: z.string().default("STEAM_PASSWORD").describe("Name of environment variable holding Steam password."),
        steamGuardCode: z.string().optional().describe("Optional Steam Guard 2FA code if required."),
      },
    },
    async ({ installDir, steamUsername, steamPasswordEnvVar, steamGuardCode }) => {
      const res = pullGameViaSteamCmd({
        installDir,
        steamUsername,
        steamPasswordEnvVar,
        steamGuardCode,
      });
      return {
        isError: !res.ok,
        content: [{ type: "text", text: JSON.stringify(res, null, 2) }],
      };
    },
  );

  server.registerTool(
    "create_or_edit_map",
    {
      title: "Create or Edit Cossacks .m3d Map",
      description: "Generates a new procedural 3D Cossacks map (.m3d) or edits an existing one: sculpts elevation/water, builds fortress walls & settlements, places armies/fleets/mines, binds ActiveZones & ActiveGroups, and returns a top-down tactical PNG preview.",
      inputSchema: {
        outputM3dPath: z.string().describe("Output path for the .m3d map file."),
        loadExistingM3dPath: z.string().optional().describe("If set, loads and modifies an existing .m3d map instead of creating a blank/procedural one."),
        size: z.enum(["normal", "large", "huge"]).default("normal").describe("Map size: normal (15360px), large (30720px), huge (61440px)."),
        preset: z
          .enum(["land_plains", "strait_bosphorus", "coastal_bay", "river_crossing", "mountain_pass", "islands"])
          .default("land_plains")
          .describe("Procedural terrain & water preset."),
        seed: z.number().int().default(1453).describe("Deterministic terrain RNG seed."),
        roughness: z.number().default(1.0).describe("Terrain hilliness multiplier (0.2 = flat, 1.0 = normal, 1.8 = rugged)."),
        scenarioDllRelPath: z.string().optional().describe("Optional embedded relative DLL path (.DLL chunk), e.g. 'Missions\\\\Ottoman\\\\Mehmed01\\\\Mission.dll'."),
        sculptOperations: z
          .array(
            z.object({
              x: z.number(),
              y: z.number(),
              radius: z.number(),
              targetHeight: z.number().describe("Target height (-70 = deep navigable water, 0 = shoreline, 28 = flat plain, 120 = high hill)."),
              falloff: z.number().optional(),
            }),
          )
          .optional(),
        playerResources: z
          .array(
            z.object({
              player: z.number().int().min(0).max(7),
              wood: z.number().int().optional(),
              gold: z.number().int().optional(),
              stone: z.number().int().optional(),
              food: z.number().int().optional(),
              iron: z.number().int().optional(),
              coal: z.number().int().optional(),
            }),
          )
          .optional(),
        settlements: z
          .array(
            z.object({
              player: z.number().int().min(0).max(7),
              nation: z.string().describe("e.g. 'TURKISH', 'VENECIA', 'AUSTRIA'"),
              x: z.number(),
              y: z.number(),
              peasantCount: z.number().int().optional(),
              includeMilitaryBuildings: z.boolean().optional(),
              includeTowers: z.boolean().optional(),
              zoneName: z.string().optional(),
              groupName: z.string().optional(),
            }),
          )
          .optional(),
        walls: z
          .array(
            z.object({
              player: z.number().int().min(0).max(7),
              x1: z.number(),
              y1: z.number(),
              x2: z.number(),
              y2: z.number(),
              wallType: z.enum(["stone", "wood"]).optional(),
            }),
          )
          .optional(),
        unitPlacements: z
          .array(
            z.object({
              player: z.number().int().min(0).max(7),
              nation: z.string().optional().describe("Nation ID/name (required when unitType is a semantic role like 'janissary' or 'cannon')."),
              unitType: z.string().describe("Semantic role ('janissary', 'cannon', 'mortar', 'light_cavalry', 'galley', etc.) or exact MonsterID ('Ianithar(TU)')."),
              x: z.number(),
              y: z.number(),
              count: z.number().int().min(1).default(1),
              cols: z.number().int().optional(),
              spacing: z.number().int().optional(),
              direction: z.number().int().min(0).max(255).optional(),
              standGround: z.boolean().optional(),
              groupName: z.string().optional().describe("Optional ActiveGroup name so C++ RegisterUnits(&obj, groupName) binds these units."),
            }),
          )
          .optional(),
        zones: z
          .array(
            z.object({
              name: z.string(),
              x: z.number(),
              y: z.number(),
              radius: z.number(),
            }),
          )
          .optional(),
        forests: z
          .array(z.object({ x: z.number(), y: z.number(), radius: z.number(), count: z.number().int().optional() }))
          .optional(),
        stoneFields: z
          .array(z.object({ x: z.number(), y: z.number(), radius: z.number(), count: z.number().int().optional() }))
          .optional(),
        mines: z
          .array(z.object({ x: z.number(), y: z.number(), resource: z.enum(["gold", "iron", "coal"]) }))
          .optional(),
        previewPngPath: z.string().optional().describe("Optional path to save the rendered PNG tactical preview."),
        returnPreviewImage: z.boolean().default(true).describe("Return the rendered PNG directly as an MCP image content block."),
      },
    },
    async (input) => {
      const map = input.loadExistingM3dPath
        ? CossacksMap.fromFile(input.loadExistingM3dPath)
        : CossacksMap.create({
            size: input.size as MapSizeName,
            preset: input.preset as TerrainPreset,
            seed: input.seed,
            roughness: input.roughness,
            scenarioDll: input.scenarioDllRelPath,
          });

      if (input.scenarioDllRelPath !== undefined) {
        map.scenarioDllPath = input.scenarioDllRelPath;
      }

      for (const sc of input.sculptOperations ?? []) {
        map.sculptElevation(sc);
      }
      for (const pr of input.playerResources ?? []) {
        map.setPlayerResources(pr.player, pr);
      }
      for (const st of input.settlements ?? []) {
        map.placeSettlement(st);
      }
      for (const w of input.walls ?? []) {
        map.placeWallLine(w);
      }
      for (const up of input.unitPlacements ?? []) {
        map.placeUnits(up);
      }
      for (const z of input.zones ?? []) {
        map.addZone(z);
      }
      for (const f of input.forests ?? []) {
        map.placeForest(f);
      }
      for (const sf of input.stoneFields ?? []) {
        map.placeStoneField(sf);
      }
      for (const m of input.mines ?? []) {
        map.placeMineDeposit(m);
      }

      const outPath = resolve(input.outputM3dPath);
      const savedBuf = map.save(outPath);

      const pngBuf = (input.previewPngPath || input.returnPreviewImage)
        ? map.renderPreviewPng(768, 768)
        : null;

      if (input.previewPngPath && pngBuf) {
        const pPath = resolve(input.previewPngPath);
        mkdirSync(dirname(pPath), { recursive: true });
        writeFileSync(pPath, pngBuf);
      }

      const summary = {
        outputM3dPath: outPath,
        byteLength: savedBuf.byteLength,
        worldPx: map.dims.worldPx,
        totalUnitsAndBuildings: map.units.length,
        wallClusters: map.wallClusters.length,
        wallCells: map.wallClusters.reduce((acc, c) => acc + c.cells.length, 0),
        sprites: map.sprites.length,
        zones: map.zones,
        groups: map.groups.map((g) => ({ name: g.name, unitCount: g.unitCoords.length })),
        previewPngPath: input.previewPngPath ? resolve(input.previewPngPath) : undefined,
      };

      const content: Array<
        | { type: "text"; text: string }
        | { type: "image"; data: string; mimeType: string }
      > = [{ type: "text", text: JSON.stringify(summary, null, 2) }];

      if (input.returnPreviewImage && pngBuf) {
        content.push({
          type: "image",
          data: pngBuf.toString("base64"),
          mimeType: "image/png",
        });
      }

      return { content };
    },
  );

  server.registerTool(
    "inspect_or_render_map",
    {
      title: "Inspect & Render Existing .m3d Map",
      description: "Parses any Cossacks .m3d map file, extracts its units, walls, zones, and groups, and renders a top-down hill-shaded PNG image.",
      inputSchema: {
        m3dPath: z.string().describe("Path to the .m3d map file."),
        outputPngPath: z.string().optional().describe("Optional path to write the rendered PNG."),
        imageSize: z.number().int().min(128).max(2048).default(768),
        returnPreviewImage: z.boolean().default(true),
      },
    },
    async ({ m3dPath, outputPngPath, imageSize, returnPreviewImage }) => {
      const map = CossacksMap.fromFile(resolve(m3dPath));
      const pngBuf = map.renderPreviewPng(imageSize, imageSize);
      if (outputPngPath) {
        const p = resolve(outputPngPath);
        mkdirSync(dirname(p), { recursive: true });
        writeFileSync(p, pngBuf);
      }

      const byPlayer: Record<number, number> = {};
      for (const u of map.units) {
        byPlayer[u.player] = (byPlayer[u.player] ?? 0) + 1;
      }

      const info = {
        m3dPath: resolve(m3dPath),
        addsh: map.dims.addsh,
        worldPx: map.dims.worldPx,
        scenarioDllPath: map.scenarioDllPath,
        unitCount: map.units.length,
        unitsByPlayer: byPlayer,
        spriteCount: map.sprites.length,
        wallClusterCount: map.wallClusters.length,
        zones: map.zones,
        groups: map.groups.map((g) => ({ name: g.name, count: g.unitCoords.length })),
      };

      const content: Array<
        | { type: "text"; text: string }
        | { type: "image"; data: string; mimeType: string }
      > = [{ type: "text", text: JSON.stringify(info, null, 2) }];

      if (returnPreviewImage) {
        content.push({
          type: "image",
          data: pngBuf.toString("base64"),
          mimeType: "image/png",
        });
      }
      return { content };
    },
  );

  server.registerTool(
    "compile_lore_artwork",
    {
      title: "Compile Lore Artwork to Cossacks .rlc Sprite Sheet",
      description: "Quantizes external PNG/BMP illustrations (e.g. from AI image generators) or procedural historical themes to Cossacks' 256-color agew_1.pal palette with Floyd-Steinberg dithering via bun:ffi and encodes an .rlc sprite pack for #BRIEFING / #PAGE popups.",
      inputSchema: {
        outputRlcPath: z.string().describe("Output .rlc path, e.g. '<gameDir>/Missions/Pictures/mehmed_art.rlc'."),
        frames: z
          .array(
            z.object({
              imagePath: z.string().optional().describe("Optional path to PNG or 24/32-bit BMP image."),
              proceduralTheme: z
                .enum(["ottoman_crimson", "byzantine_imperial", "naval_armada", "siege_artillery", "parchment_chronicle"])
                .optional()
                .describe("Procedural illustration theme used if imagePath is omitted."),
              width: z.number().int().min(32).max(800).default(360),
              height: z.number().int().min(32).max(600).default(140),
              seed: z.number().int().optional(),
            }),
          )
          .min(1),
        gameDir: z.string().optional().describe("Optional game directory to load custom agew_1.pal from."),
        dither: z.boolean().default(true),
      },
    },
    async ({ outputRlcPath, frames, gameDir, dither }) => {
      const res = compileLoreArtworkToRlc({
        outputRlcPath: resolve(outputRlcPath),
        frames: frames.map((f) => ({
          imagePath: f.imagePath ? resolve(f.imagePath) : undefined,
          proceduralTheme: f.proceduralTheme as LoreBannerTheme | undefined,
          width: f.width,
          height: f.height,
          seed: f.seed,
        })),
        gameDir,
        dither,
      });
      return {
        content: [{ type: "text", text: JSON.stringify(res, null, 2) }],
      };
    },
  );

  server.registerTool(
    "write_mission_lore",
    {
      title: "Write Mission Briefing & In-Game Lore Scrolls (.txt)",
      description: "Creates a properly CRLF-formatted Cossacks mission .txt file containing #BRIEFING (with dynamic {B}/{C}~...~ objective slots) and #PAGE_... parchment lore popups.",
      inputSchema: {
        outputTxtPath: z.string().describe("Output path for the mission .txt file."),
        title: z.string().describe("Mission title shown at top of #BRIEFING."),
        introParagraphs: z.array(z.string()).describe("Briefing background story paragraphs."),
        briefingArtworkHeader: z
          .string()
          .default("faces 0")
          .describe("Artwork header for #BRIEFING, e.g. 'Missions\\\\Pictures\\\\mehmed_art 0' or 'faces 0'."),
        objectives: z
          .array(
            z.object({
              activeSlot: z.string().length(1).describe("Single letter ('B'..'Z') for active objective."),
              completedSlot: z.string().length(1).optional().describe("Single letter ('C'..'Z') for struck-through completed objective."),
              text: z.string(),
            }),
          )
          .optional(),
        pages: z
          .array(
            z.object({
              id: z.string().describe("Page ID such as '#PAGE_OPENING' or '#PAGE_BREACH'."),
              artworkHeader: z.string().default("NONE").describe("e.g. 'Missions\\\\Pictures\\\\mehmed_art 1' or 'NONE'."),
              body: z.string().describe("In-game lore narrative text shown on parchment scroll."),
            }),
          )
          .optional(),
      },
    },
    async (input) => {
      const content = buildMissionTextFile(input);
      const out = resolve(input.outputTxtPath);
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, content, "latin1");
      const parsed = parseMissionTextFile(content);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                outputTxtPath: out,
                byteLength: Buffer.byteLength(content, "latin1"),
                pages: parsed.map((p) => ({ id: p.id, artwork: p.artworkHeader, gates: p.gateLetters })),
              },
              null,
              2,
            ),
          },
        ],
      };
    },
  );

  server.registerTool(
    "compile_scenario_dll",
    {
      title: "Validate & Compile C++ Scenario Script to 32-bit Windows DLL",
      description: "Cross-validates C++ ProcessScenary() code against the mission's .m3d map and .txt lore file, compiles a 32-bit Windows PE Mission.dll against ScenarioAPI.h & libdmcr.dll.a, and verifies the PE export table.",
      inputSchema: {
        cppSource: z.string().describe("C++ scenario script defining `SCENARIO_EXPORT void ProcessScenary()`."),
        outputDllPath: z.string().describe("Output path for the compiled 32-bit .dll (e.g. '<missionDir>/Mission.dll')."),
        saveSourcePath: z.string().optional().describe("Optional path to also save the .cpp source alongside the .dll."),
        m3dMapPath: z.string().optional().describe("Optional .m3d path to cross-validate RegisterUnits & RegisterZone names."),
        missionTxtPath: z.string().optional().describe("Optional mission .txt path to cross-validate ShowPage & DisableMission/EnableMission IDs."),
      },
    },
    async ({ cppSource, outputDllPath, saveSourcePath, m3dMapPath, missionTxtPath }) => {
      const map = m3dMapPath ? CossacksMap.fromFile(resolve(m3dMapPath)) : undefined;
      const missionText = missionTxtPath ? readFileSync(resolve(missionTxtPath), "latin1") : undefined;

      const preCheck = validateScenarioSource({ cppSource, map, missionText });
      const res = compileScenarioDll({
        cppSource,
        outputDllPath,
        saveSourcePath,
        map,
        missionText,
      });

      const isError = !res.ok || !preCheck.valid;
      return {
        isError,
        content: [{ type: "text", text: JSON.stringify(res, null, 2) }],
      };
    },
  );

  server.registerTool(
    "package_campaign",
    {
      title: "Package Campaign or Historical Battles Manifests",
      description: "Writes/merges Missions\\Missions.txt, Missions\\Campaigns.txt (and SingleMiss.txt), or History_battl\\Wars.txt + Battles.txt in the target game or mod directory.",
      inputSchema: {
        targetDir: z.string().describe("Root Cossacks game folder or output mod directory."),
        mode: z.enum(["campaign", "historical_war"]).default("campaign"),
        campaign: z
          .object({
            title: z.string(),
            overviewText: z.string(),
            folderSlug: z.string(),
            bannerTheme: z
              .enum(["ottoman_crimson", "byzantine_imperial", "naval_armada", "siege_artillery", "parchment_chronicle"])
              .optional(),
            mergeExisting: z.boolean().default(true),
            alsoRegisterInSingleMissions: z.boolean().default(true),
            missions: z.array(
              z.object({
                id: z.string(),
                title: z.string(),
                dllRelPath: z.string(),
                mapRelPath: z.string(),
                textRelPath: z.string(),
                introRelPaths: z.array(z.string()).optional(),
                initiallyOpen: z.boolean().optional(),
                unlockMissionIndices: z.tuple([z.number().int(), z.number().int(), z.number().int()]).optional(),
              }),
            ),
          })
          .optional(),
        historicalWar: z
          .object({
            name: z.string(),
            date: z.string(),
            warEssayText: z.string(),
            folderSlug: z.string(),
            battles: z.array(
              z.object({
                id: z.string(),
                mapRelPath: z.string(),
                encyclopediaText: z.string(),
                briefText: z.string(),
                bigHeader: z.string(),
                date: z.string(),
                smallHeader: z.string(),
                redUnitsSummary: z.string(),
                blueUnitsSummary: z.string(),
                hints: z.array(z.object({ x: z.number(), y: z.number(), text: z.string() })).optional(),
              }),
            ),
          })
          .optional(),
      },
    },
    async ({ targetDir, mode, campaign, historicalWar }) => {
      if (mode === "campaign") {
        if (!campaign) {
          return { isError: true, content: [{ type: "text", text: "`campaign` object is required when mode='campaign'." }] };
        }
        const out = packageCampaignManifests(targetDir, campaign, campaign.mergeExisting);
        return { content: [{ type: "text", text: JSON.stringify(out, null, 2) }] };
      } else {
        if (!historicalWar) {
          return { isError: true, content: [{ type: "text", text: "`historicalWar` object is required when mode='historical_war'." }] };
        }
        const out = packageHistoricalWarManifests(targetDir, historicalWar);
        return { content: [{ type: "text", text: JSON.stringify(out, null, 2) }] };
      }
    },
  );

  return server;
}
