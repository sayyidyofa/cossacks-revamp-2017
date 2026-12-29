import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { gscDecryptInPlace, gscEncryptInPlace, gscHash } from "../src/ffi";
import {
  decodeImageBufferToRgba,
  decodeRlcFrameToRgba,
  encodeBmp24,
  encodeImagesToRlc,
  encodePngRgba,
  generateProceduralLoreBannerRgba,
  loadPalette768,
} from "../src/image";
import { resolveMonsterId } from "../src/catalog";
import { CossacksMap } from "../src/m3d";
import { buildMissionTextFile, parseMissionTextFile } from "../src/lore";
import { compileScenarioDll, validateScenarioSource } from "../src/compiler";
import { createCossacksMcpServer } from "../src/server";
import { generateMehmedCampaign } from "../examples/generate_mehmed_campaign";

describe("Native bun:ffi Core & Codecs", () => {
  test("GSC hash and encryption/decryption round-trip", () => {
    expect(gscHash("nations.lst")).toBe(gscHash("NATIONS.LST"));
    expect(gscHash("Missions/Campaigns.txt")).toBe(gscHash("MISSIONS\\CAMPAIGNS.TXT"));

    const payload = Buffer.from("Sultan Mehmed II - 1453 Siege of Constantinople");
    const copy = Buffer.from(payload);
    gscEncryptInPlace(copy, 0x78cd);
    expect(copy.equals(payload)).toBe(false);
    gscDecryptInPlace(copy, 0x78cd);
    expect(copy.equals(payload)).toBe(true);
  });

  test("PNG, BMP24, and native RLC sprite sheet encoding/decoding round-trip", () => {
    const pal = loadPalette768();
    expect(pal.byteLength).toBe(768);

    const banner = generateProceduralLoreBannerRgba({
      width: 180,
      height: 90,
      theme: "ottoman_crimson",
      seed: 1453,
    });

    const png = encodePngRgba(banner.rgba, banner.width, banner.height);
    const decodedPng = decodeImageBufferToRgba(png);
    expect(decodedPng.width).toBe(180);
    expect(decodedPng.height).toBe(90);
    expect(Buffer.from(decodedPng.rgba).equals(Buffer.from(banner.rgba))).toBe(true);

    const bmp = encodeBmp24(banner.rgba, banner.width, banner.height);
    const decodedBmp = decodeImageBufferToRgba(bmp);
    expect(decodedBmp.width).toBe(180);
    expect(decodedBmp.height).toBe(90);

    const rlc = encodeImagesToRlc([banner], pal, true);
    const decodedRlc = decodeRlcFrameToRgba(rlc, 0, pal);
    expect(decodedRlc.width).toBe(180);
    expect(decodedRlc.height).toBe(90);
    expect(decodedRlc.rgba[3]).toBe(255);
  });
});

describe(".m3d Binary Map Engine & Scenario DLL Compiler", () => {
  test("creates, populates, renders, serializes, and re-parses a Bosphorus .m3d map", () => {
    expect(resolveMonsterId("Ottoman", "janissary")).toBe("Ianithar(TU)");
    expect(resolveMonsterId("TURKISH", "cannon")).toBe("Pushka(TU)");
    expect(resolveMonsterId("TURKISH", "town_center")).toBe("Center_Turki(TU)");

    const map = CossacksMap.create({
      size: "normal",
      preset: "strait_bosphorus",
      seed: 1453,
      scenarioDll: "Missions\\Test\\Mission.dll",
    });

    map.setPlayerResources(0, { gold: 12345, iron: 6789 });
    map.placeSettlement({
      player: 0,
      nation: "TURKISH",
      x: 3200,
      y: 8500,
      peasantCount: 10,
      zoneName: "SiegeCamp",
      groupName: "CampUnits",
    });
    map.placeWallLine({ player: 1, x1: 5800, y1: 8000, x2: 5800, y2: 9200, wallType: "stone" });
    map.placeUnits({
      player: 0,
      nation: "TURKISH",
      unitType: "janissary",
      x: 4400,
      y: 8600,
      count: 24,
      groupName: "JanissaryVanguard",
    });
    map.addZone({ name: "BreachGate", x: 5800, y: 8600, radius: 600 });
    map.placeMineDeposit({ x: 2200, y: 8200, resource: "gold" });

    const serialized = map.toBuffer();
    expect(serialized.subarray(0, 4).toString("ascii")).toBe("3DMP");
    expect(serialized.subarray(serialized.length - 4).toString("ascii")).toBe("ENDM");

    // Verify round-trip parse
    const parsed = CossacksMap.fromBuffer(serialized);
    expect(parsed.dims.addsh).toBe(1);
    expect(parsed.scenarioDllPath).toBe("Missions\\Test\\Mission.dll");
    expect(parsed.resources[1]).toBe(12345); // Player 0 Gold
    expect(parsed.resources[4]).toBe(6789);  // Player 0 Iron
    expect(parsed.units.length).toBe(map.units.length);
    expect(parsed.wallClusters.length).toBe(1);
    expect(parsed.zones.map((z) => z.name)).toEqual(["SiegeCamp", "BreachGate"]);
    expect(parsed.groups.find((g) => g.name === "JanissaryVanguard")?.unitCoords.length).toBe(24);

    // Verify preview PNG rendering
    const png = parsed.renderPreviewPng(256, 256);
    const img = decodeImageBufferToRgba(png);
    expect(img.width).toBe(256);
    expect(img.height).toBe(256);
  });

  test("cross-validates C++ scenario references and compiles a real 32-bit Windows Mission.dll", () => {
    const tmp = mkdtempSync(join(tmpdir(), "cossacks-test-"));
    try {
      const map = CossacksMap.create({ size: "normal", preset: "land_plains" });
      map.placeUnits({ player: 0, nation: "TURKISH", unitType: "janissary", x: 4000, y: 4000, count: 12, groupName: "Vanguard" });
      map.addZone({ name: "TargetHill", x: 8000, y: 8000, radius: 700 });

      const lore = buildMissionTextFile({
        title: "Test Skirmish",
        introParagraphs: ["Advance on Target Hill."],
        objectives: [{ activeSlot: "B", completedSlot: "C", text: "Capture Target Hill." }],
        pages: [{ id: "#PAGE_WIN", artworkHeader: "NONE", body: "Hill captured!" }],
      });
      expect(parseMissionTextFile(lore).map((p) => p.id)).toEqual(["#BRIEFING", "#PAGE_WIN"]);

      // 1. Detect typo in group/zone/page names before compilation!
      const badCheck = validateScenarioSource({
        cppSource: `
          SCENARIO_EXPORT void ProcessScenary() {
            GAMEOBJ g, z;
            RegisterUnits(&g, "WrongGroup");
            RegisterZone(&z, "WrongZone");
            ShowPage("#MISSING_PAGE");
          }
        `,
        map,
        missionText: lore,
      });
      expect(badCheck.valid).toBe(false);
      expect(badCheck.missingGroups).toEqual(["WrongGroup"]);
      expect(badCheck.missingZones).toEqual(["WrongZone"]);
      expect(badCheck.missingPages).toEqual(["#MISSING_PAGE"]);

      // 2. Compile valid scenario C++ to 32-bit PE DLL
      const dllPath = join(tmp, "Mission.dll");
      const res = compileScenarioDll({
        cppSource: `
          #include "ScenarioAPI.h"
          static bool init = false;
          static GAMEOBJ g_van, g_zone;
          SCENARIO_EXPORT void ProcessScenary() {
            if (!init) {
              init = true;
              RegisterUnits(&g_van, "Vanguard");
              RegisterZone(&g_zone, "TargetHill");
              DisableMission('C');
            }
            if (GetUnitsAmount1(&g_zone, &g_van) > 0) {
              DisableMission('B');
              EnableMission('C');
              ShowPage("#PAGE_WIN");
              ShowVictory();
            }
          }
        `,
        outputDllPath: dllPath,
        map,
        missionText: lore,
      });

      expect(res.validation.valid).toBe(true);
      expect(res.ok).toBe(true);
      expect(res.exportsVerified).toContain("ProcessScenary");
      expect(existsSync(dllPath)).toBe(true);
      const peHeader = readFileSync(dllPath);
      expect(peHeader.subarray(0, 2).toString("ascii")).toBe("MZ");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("End-to-End MCP Protocol & Sultan Mehmed II Campaign Showcase", () => {
  test("serves tools, resources, and prompts over MCP protocol and builds Mehmed II campaign", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "cossacks-mcp-e2e-"));
    try {
      const server = createCossacksMcpServer();
      const client = new Client({ name: "test-client", version: "1.0.0" });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

      const toolsList = await client.listTools();
      const toolNames = toolsList.tools.map((t) => t.name);
      expect(toolNames).toContain("list_nations_and_units");
      expect(toolNames).toContain("create_or_edit_map");
      expect(toolNames).toContain("compile_lore_artwork");
      expect(toolNames).toContain("write_mission_lore");
      expect(toolNames).toContain("compile_scenario_dll");
      expect(toolNames).toContain("package_campaign");

      const resources = await client.listResources();
      expect(resources.resources.map((r) => r.uri)).toContain("cossacks://sdk/scenario-api");

      const natRes = await client.callTool({
        name: "list_nations_and_units",
        arguments: { nation: "Ottoman", roleTest: "janissary" },
      });
      const natJson = JSON.parse((natRes.content as Array<{ type: string; text: string }>)[0]!.text);
      expect(natJson.nation.id).toBe("TURKISH");
      expect(natJson.resolvedRole).toBe("Ianithar(TU)");

      // Build full 2-mission Sultan Mehmed II campaign!
      const campaignOut = join(tmp, "mehmed-campaign");
      const built = generateMehmedCampaign(campaignOut);
      expect(built.mission1.ok).toBe(true);
      expect(built.mission1.validation.valid).toBe(true);
      expect(built.mission2.ok).toBe(true);
      expect(built.mission2.validation.valid).toBe(true);
      expect(built.manifests.missionIds).toEqual(["#Mehmed01", "#Mehmed02"]);
      expect(existsSync(join(campaignOut, "Missions/Campaigns.txt"))).toBe(true);
      expect(existsSync(join(campaignOut, "Missions/Missions.txt"))).toBe(true);
      expect(existsSync(join(campaignOut, "Missions/Pictures/mehmed_campaign.rlc"))).toBe(true);

      await client.close();
      await server.close();
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
