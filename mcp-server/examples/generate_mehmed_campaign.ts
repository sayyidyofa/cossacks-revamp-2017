import { join, resolve } from "node:path";
import { writeFileSync, mkdirSync } from "node:fs";
import { CossacksMap } from "../src/m3d";
import { buildMissionTextFile, compileLoreArtworkToRlc } from "../src/lore";
import { compileScenarioDll } from "../src/compiler";
import { packageCampaignManifests } from "../src/campaign";

/**
 * Generates a complete, playable 2-mission Ottoman Campaign for Sultan Mehmed II:
 *   1. #Mehmed01 — "Thunder on the Bosphorus: Rumeli Hisari (1452)"
 *   2. #Mehmed02 — "The Fall of Constantinople (1453)"
 *
 * Usage:
 *   bun run examples/generate_mehmed_campaign.ts [outputDir]
 */
export function generateMehmedCampaign(outputDir: string) {
  const root = resolve(outputDir);
  mkdirSync(root, { recursive: true });

  // 1. Compile multi-frame custom lore artwork (.rlc) quantized to agew_1.pal via bun:ffi
  const artRlcPath = join(root, "Missions", "Pictures", "mehmed_campaign.rlc");
  const artResult = compileLoreArtworkToRlc({
    outputRlcPath: artRlcPath,
    frames: [
      { proceduralTheme: "ottoman_crimson", width: 360, height: 140, seed: 1452 },
      { proceduralTheme: "naval_armada", width: 360, height: 140, seed: 1453 },
      { proceduralTheme: "siege_artillery", width: 360, height: 140, seed: 2905 },
      { proceduralTheme: "byzantine_imperial", width: 360, height: 140, seed: 1454 },
    ],
  });

  // ==========================================================================
  // MISSION 1: Rumeli Hisari — Securing the Bosphorus Strait (1452)
  // ==========================================================================
  const m1Dir = join(root, "Missions", "OttomanMehmed", "Mehmed01");
  const m1DllRel = "Missions\\OttomanMehmed\\Mehmed01\\Mission.dll";
  const m1MapRel = "Missions\\OttomanMehmed\\Mehmed01\\Mehmed01.m3d";
  const m1TxtRel = "Missions\\OttomanMehmed\\Mehmed01\\Mehmed01.txt";

  const map1 = CossacksMap.create({
    size: "normal",
    preset: "strait_bosphorus",
    seed: 1452,
    roughness: 0.9,
    scenarioDll: m1DllRel,
  });
  map1.setPlayerResources(0, { wood: 12000, gold: 10000, stone: 15000, food: 14000, iron: 8000, coal: 8000 });
  map1.setPlayerResources(1, { wood: 8000, gold: 8000, stone: 8000, food: 10000, iron: 6000, coal: 6000 });

  // Player 0 (Ottoman) fortress camp on European shore of the Bosphorus (Rumeli Hisari)
  map1.placeSettlement({
    player: 0,
    nation: "TURKISH",
    x: 7800,
    y: 3400,
    peasantCount: 24,
    includeMilitaryBuildings: true,
    includeTowers: true,
    zoneName: "RumeliHisari",
    groupName: "RumeliBase",
  });
  map1.placeWallLine({ player: 0, x1: 6900, y1: 2700, x2: 8700, y2: 2700, wallType: "stone" });
  map1.placeWallLine({ player: 0, x1: 6900, y1: 2700, x2: 6900, y2: 4200, wallType: "stone" });

  // Shore artillery battery ("Boğazkesen" — Strait-Cutter cannons)
  map1.placeUnits({
    player: 0,
    nation: "TURKISH",
    unitType: "cannon",
    x: 9200,
    y: 3500,
    count: 6,
    cols: 2,
    spacing: 60,
    groupName: "StraitArtillery",
  });
  map1.placeUnits({
    player: 0,
    nation: "TURKISH",
    unitType: "janissary",
    x: 8400,
    y: 3900,
    count: 48,
    cols: 8,
    spacing: 38,
    groupName: "SultanGuard",
  });
  map1.placeUnits({
    player: 0,
    nation: "TURKISH",
    unitType: "galley",
    x: 10300,
    y: 2800,
    count: 5,
    cols: 5,
    spacing: 140,
    groupName: "OttomanSquadron",
  });

  // Player 1 (Byzantine/Venetian) outpost & blockade squadron
  map1.placeSettlement({
    player: 1,
    nation: "VENECIA",
    x: 5200,
    y: 9200,
    peasantCount: 16,
    includeMilitaryBuildings: true,
    includeTowers: true,
    zoneName: "PeraOutpost",
    groupName: "ByzantineOutpost",
  });
  map1.placeUnits({
    player: 1,
    nation: "VENECIA",
    unitType: "pikeman",
    x: 5600,
    y: 8400,
    count: 40,
    cols: 8,
    groupName: "OutpostGarrison",
  });
  map1.placeUnits({
    player: 1,
    nation: "VENECIA",
    unitType: "galley",
    x: 10400,
    y: 6200,
    count: 4,
    cols: 2,
    spacing: 160,
    groupName: "VenetianBlockade",
  });
  map1.addZone({ name: "BosphorusNarrows", x: 10350, y: 5800, radius: 1400 });

  // Natural resources
  map1.placeForest({ x: 6000, y: 2400, radius: 900, count: 90 });
  map1.placeStoneField({ x: 6200, y: 4600, radius: 650, count: 45 });
  map1.placeMineDeposit({ x: 5600, y: 3400, resource: "gold" });
  map1.placeMineDeposit({ x: 5900, y: 3900, resource: "iron" });
  map1.placeMineDeposit({ x: 6300, y: 3400, resource: "coal" });

  const m1MapPath = join(root, m1MapRel.replace(/\\/g, "/"));
  map1.save(m1MapPath);
  writeFileSync(join(m1Dir, "preview.png"), map1.renderPreviewPng(768, 768));

  const m1Lore = buildMissionTextFile({
    title: "Thunder on the Bosphorus: Rumeli Hisari (1452)",
    briefingArtworkHeader: "Missions\\Pictures\\mehmed_campaign 0",
    introParagraphs: [
      "Spring 1452. Young Sultan Mehmed II has ordered the construction of Rumeli Hisari — the 'Throat-Cutter' fortress — on the narrowest point of the European shore of the Bosphorus.",
      "Venetian war galleys attempt to force the strait with grain and troops for Constantinople, while an Imperial garrison at Pera threatens your siege quarries.",
    ],
    objectives: [
      { activeSlot: "B", completedSlot: "C", text: "Sink the Venetian blockade galleys in the Bosphorus Narrows." },
      { activeSlot: "D", completedSlot: "E", text: "Capture or destroy the Byzantine-Venetian outpost at Pera." },
    ],
    pages: [
      {
        id: "#PAGE_M1_START",
        artworkHeader: "Missions\\Pictures\\mehmed_campaign 0",
        body: "Sultan Mehmed II surveys the Bosphorus from the ramparts of Rumeli Hisari:\r\n\r\n'No vessel shall sail from the Black Sea to the Golden Horn without lowering its sails before our bronze guns. Sweep the Venetian galleys from the narrows, then march south upon the Pera outpost!'",
      },
      {
        id: "#PAGE_M1_STRAIT_SECURED",
        artworkHeader: "Missions\\Pictures\\mehmed_campaign 1",
        body: "The Venetian galleys burn upon the dark waters of the Bosphorus! The sea lane to Constantinople is sealed. Advance your Janissaries and Spahis south to crush the Pera garrison!",
      },
      {
        id: "#PAGE_M1_VICTORY",
        artworkHeader: "Missions\\Pictures\\mehmed_campaign 0",
        body: "Victory! With Rumeli Hisari commanding the strait and the outer approaches cleared, the road to the Theodosian Walls of Constantinople lies open!",
      },
    ],
  });
  const m1TxtPath = join(root, m1TxtRel.replace(/\\/g, "/"));
  writeFileSync(m1TxtPath, m1Lore, "latin1");

  const m1Cpp = `#include "ScenarioAPI.h"

static bool g_init = false;
static int  g_straitCleared = 0;
static int  g_done = 0;

static GAMEOBJ g_guard;
static GAMEOBJ g_fleet;
static GAMEOBJ g_enemyFleet;
static GAMEOBJ g_outpostGarrison;
static GAMEOBJ g_narrowsZone;
static GAMEOBJ g_peraZone;

SCENARIO_EXPORT void ProcessScenary() {
    if (!g_init) {
        g_init = true;
        RegisterVar(&g_straitCleared, sizeof(g_straitCleared));
        RegisterVar(&g_done, sizeof(g_done));

        RegisterUnits(&g_guard, "SultanGuard");
        RegisterUnits(&g_fleet, "OttomanSquadron");
        RegisterUnits(&g_enemyFleet, "VenetianBlockade");
        RegisterUnits(&g_outpostGarrison, "OutpostGarrison");
        RegisterZone(&g_narrowsZone, "BosphorusNarrows");
        RegisterZone(&g_peraZone, "PeraOutpost");

        DisableMission('C');
        DisableMission('E');
        ShowPage("#PAGE_M1_START");
        return;
    }

    if (g_done) return;

    if (!g_straitCleared && GetTotalAmount0(&g_enemyFleet) == 0) {
        g_straitCleared = 1;
        DisableMission('B');
        EnableMission('C');
        ShowPage("#PAGE_M1_STRAIT_SECURED");
    }

    if (g_straitCleared && GetUnitsAmount0(&g_peraZone, 1) == 0 && GetTotalAmount0(&g_outpostGarrison) == 0) {
        g_done = 1;
        DisableMission('D');
        EnableMission('E');
        ShowPage("#PAGE_M1_VICTORY");
        ShowVictory();
        return;
    }

    if (GetAmountOfWarriors(0) == 0) {
        g_done = 1;
        LooseGame();
    }
}
`;

  const m1Compile = compileScenarioDll({
    cppSource: m1Cpp,
    outputDllPath: join(root, m1DllRel.replace(/\\/g, "/")),
    saveSourcePath: join(m1Dir, "Mission.cpp"),
    map: map1,
    missionText: m1Lore,
  });

  // ==========================================================================
  // MISSION 2: The Fall of Constantinople (May 29, 1453)
  // ==========================================================================
  const m2Dir = join(root, "Missions", "OttomanMehmed", "Mehmed02");
  const m2DllRel = "Missions\\OttomanMehmed\\Mehmed02\\Mission.dll";
  const m2MapRel = "Missions\\OttomanMehmed\\Mehmed02\\Mehmed02.m3d";
  const m2TxtRel = "Missions\\OttomanMehmed\\Mehmed02\\Mehmed02.txt";

  const map2 = CossacksMap.create({
    size: "normal",
    preset: "strait_bosphorus",
    seed: 1453,
    roughness: 0.85,
    scenarioDll: m2DllRel,
  });
  map2.setPlayerResources(0, { wood: 25000, gold: 25000, stone: 20000, food: 30000, iron: 20000, coal: 25000 });
  map2.setPlayerResources(1, { wood: 15000, gold: 15000, stone: 20000, food: 20000, iron: 12000, coal: 12000 });

  // Sultan Mehmed's Imperial Siege Camp in Thrace (west of the Theodosian Walls)
  map2.placeSettlement({
    player: 0,
    nation: "TURKISH",
    x: 2600,
    y: 8800,
    peasantCount: 30,
    includeMilitaryBuildings: true,
    includeTowers: true,
    zoneName: "ImperialTent",
    groupName: "OttomanSiegeCamp",
  });

  // Master Urban's Great Bombard & Siege Artillery Battery facing St. Romanus Gate
  map2.placeUnits({
    player: 0,
    nation: "TURKISH",
    unitType: "mortar",
    x: 4700,
    y: 9200,
    count: 8,
    cols: 2,
    spacing: 65,
    groupName: "UrbanBombards",
  });
  map2.placeUnits({
    player: 0,
    nation: "TURKISH",
    unitType: "howitzer",
    x: 4850,
    y: 9200,
    count: 8,
    cols: 2,
    spacing: 65,
    groupName: "UrbanBombards",
  });

  // Three assault waves: Azab Infantry, Anatolian Cavalry, and Elite Janissary Corps
  map2.placeUnits({
    player: 0,
    nation: "TURKISH",
    unitType: "swordsman",
    x: 4200,
    y: 8300,
    count: 64,
    cols: 8,
    groupName: "AzabVanguard",
  });
  map2.placeUnits({
    player: 0,
    nation: "TURKISH",
    unitType: "light_cavalry",
    x: 3800,
    y: 10200,
    count: 36,
    cols: 6,
    groupName: "AnatolianSpahis",
  });
  map2.placeUnits({
    player: 0,
    nation: "TURKISH",
    unitType: "janissary",
    x: 3500,
    y: 9200,
    count: 72,
    cols: 9,
    groupName: "KapikuluJanissaries",
  });

  // Ottoman Fleet poised in the Golden Horn (after Mehmed hauled 70 ships overland across Galata!)
  map2.placeUnits({
    player: 0,
    nation: "TURKISH",
    unitType: "galley",
    x: 7800,
    y: 6300,
    count: 6,
    cols: 3,
    spacing: 140,
    groupName: "GoldenHornFleet",
  });

  // Constantinople (Player 1) — Double Theodosian Land Walls from Golden Horn to Sea of Marmara
  map2.placeWallLine({ player: 1, x1: 5800, y1: 7500, x2: 5800, y2: 8850, wallType: "stone" });
  map2.placeWallLine({ player: 1, x1: 5800, y1: 9550, x2: 5800, y2: 11200, wallType: "stone" });
  map2.placeWallLine({ player: 1, x1: 6250, y1: 7600, x2: 6250, y2: 8950, wallType: "stone" });
  map2.placeWallLine({ player: 1, x1: 6250, y1: 9450, x2: 6250, y2: 11100, wallType: "stone" });

  map2.placeSettlement({
    player: 1,
    nation: "VENECIA",
    x: 8200,
    y: 9400,
    peasantCount: 20,
    includeMilitaryBuildings: true,
    includeTowers: true,
    zoneName: "ImperialCity",
    groupName: "ConstantinopleCity",
  });

  // Giustiniani's defenders at the Gate of St. Romanus (Topkapi)
  map2.placeUnits({
    player: 1,
    nation: "VENECIA",
    unitType: "musketeer",
    x: 6050,
    y: 9200,
    count: 45,
    cols: 5,
    standGround: true,
    groupName: "StRomanusDefenders",
  });
  map2.placeUnits({
    player: 1,
    nation: "VENECIA",
    unitType: "heavy_cavalry",
    x: 7600,
    y: 9200,
    count: 28,
    cols: 7,
    groupName: "ImperialGuard",
  });

  map2.addZone({ name: "StRomanusGate", x: 6050, y: 9200, radius: 750 });

  map2.placeForest({ x: 1800, y: 6800, radius: 1000, count: 110 });
  map2.placeStoneField({ x: 2100, y: 11200, radius: 750, count: 55 });
  map2.placeMineDeposit({ x: 1600, y: 8600, resource: "gold" });
  map2.placeMineDeposit({ x: 1600, y: 9200, resource: "iron" });
  map2.placeMineDeposit({ x: 1600, y: 9800, resource: "coal" });

  const m2MapPath = join(root, m2MapRel.replace(/\\/g, "/"));
  map2.save(m2MapPath);
  writeFileSync(join(m2Dir, "preview.png"), map2.renderPreviewPng(768, 768));

  const m2Lore = buildMissionTextFile({
    title: "The Fall of Constantinople (May 29, 1453)",
    briefingArtworkHeader: "Missions\\Pictures\\mehmed_campaign 2",
    introParagraphs: [
      "For fifty-three days Master Urban's colossal bronze bombards have thundered against the millennial Theodosian Walls, while seventy Ottoman galleys were hauled over greased logs across the hills of Galata straight into the Golden Horn!",
      "Before dawn on May 29, 1453, Sultan Mehmed II orders the final general assault by land and sea.",
    ],
    objectives: [
      { activeSlot: "B", completedSlot: "C", text: "Breach the Gate of St. Romanus and defeat Giustiniani's wall defenders." },
      { activeSlot: "D", completedSlot: "E", text: "Storm the Imperial City and secure Constantinople for Sultan Mehmed II." },
    ],
    pages: [
      {
        id: "#PAGE_M2_DAWN",
        artworkHeader: "Missions\\Pictures\\mehmed_campaign 2",
        body: "Trumpets, nakkare drums, and cymbals echo from the Sea of Marmara to the Golden Horn!\r\n\r\nSultan Mehmed II rides before the Kapikulu Janissaries:\r\n'Open the bombardment upon the Gate of St. Romanus! Once the outer defenders waver, unleash the Janissaries into the breach!'",
      },
      {
        id: "#PAGE_M2_BREACH",
        artworkHeader: "Missions\\Pictures\\mehmed_campaign 3",
        body: "Giovanni Giustiniani's defense at the Gate of St. Romanus has collapsed! Ottoman banners rise upon the outer tower! Pour through the breach and seize the Imperial City!",
      },
      {
        id: "#PAGE_M2_CONQUEST",
        artworkHeader: "Missions\\Pictures\\mehmed_campaign 0",
        body: "Constantinople has fallen! At twenty-one years of age, Sultan Mehmed II enters the city as 'Fatih' — The Conqueror — forging a new imperial capital astride Europe and Asia!",
      },
    ],
  });
  const m2TxtPath = join(root, m2TxtRel.replace(/\\/g, "/"));
  writeFileSync(m2TxtPath, m2Lore, "latin1");

  const m2Cpp = `#include "ScenarioAPI.h"

static bool g_init = false;
static int  g_gateBreached = 0;
static int  g_done = 0;

static GAMEOBJ g_janissaries;
static GAMEOBJ g_bombards;
static GAMEOBJ g_gateDefenders;
static GAMEOBJ g_imperialGuard;
static GAMEOBJ g_gateZone;
static GAMEOBJ g_cityZone;

SCENARIO_EXPORT void ProcessScenary() {
    if (!g_init) {
        g_init = true;
        RegisterVar(&g_gateBreached, sizeof(g_gateBreached));
        RegisterVar(&g_done, sizeof(g_done));

        RegisterUnits(&g_janissaries, "KapikuluJanissaries");
        RegisterUnits(&g_bombards, "UrbanBombards");
        RegisterUnits(&g_gateDefenders, "StRomanusDefenders");
        RegisterUnits(&g_imperialGuard, "ImperialGuard");
        RegisterZone(&g_gateZone, "StRomanusGate");
        RegisterZone(&g_cityZone, "ImperialCity");

        DisableMission('C');
        DisableMission('E');
        ShowPage("#PAGE_M2_DAWN");
        return;
    }

    if (g_done) return;

    if (!g_gateBreached && GetUnitsAmount0(&g_gateZone, 1) == 0 && GetTotalAmount0(&g_gateDefenders) == 0) {
        g_gateBreached = 1;
        DisableMission('B');
        EnableMission('C');
        ShowPage("#PAGE_M2_BREACH");
        AttackEnemyInZone(&g_imperialGuard, &g_gateZone, 0);
    }

    if (g_gateBreached && GetUnitsAmount0(&g_cityZone, 1) == 0 && GetTotalAmount0(&g_imperialGuard) == 0) {
        g_done = 1;
        DisableMission('D');
        EnableMission('E');
        ShowPage("#PAGE_M2_CONQUEST");
        ShowVictory();
        return;
    }

    if (GetAmountOfWarriors(0) == 0) {
        g_done = 1;
        LooseGame();
    }
}
`;

  const m2Compile = compileScenarioDll({
    cppSource: m2Cpp,
    outputDllPath: join(root, m2DllRel.replace(/\\/g, "/")),
    saveSourcePath: join(m2Dir, "Mission.cpp"),
    map: map2,
    missionText: m2Lore,
  });

  // 3. Package Campaign Manifests (Missions.txt, Campaigns.txt, SingleMiss.txt)
  const manifestResult = packageCampaignManifests(root, {
    title: "Mehmed II: Sword of the Strait",
    folderSlug: "OttomanMehmed",
    bannerTheme: "ottoman_crimson",
    overviewText:
      "Command the Ottoman armies, grand artillery batteries, and galleys of Sultan Mehmed II ('Fatih' — The Conqueror) from the construction of Rumeli Hisari on the Bosphorus (1452) to the historic siege and conquest of Constantinople (1453).",
    alsoRegisterInSingleMissions: true,
    missions: [
      {
        id: "#Mehmed01",
        title: "1. Rumeli Hisari: Throat of the Strait (1452)",
        dllRelPath: m1DllRel,
        mapRelPath: m1MapRel,
        textRelPath: m1TxtRel,
        initiallyOpen: true,
        unlockMissionIndices: [1, 0, 0],
      },
      {
        id: "#Mehmed02",
        title: "2. The Fall of Constantinople (1453)",
        dllRelPath: m2DllRel,
        mapRelPath: m2MapRel,
        textRelPath: m2TxtRel,
        initiallyOpen: false,
        unlockMissionIndices: [0, 0, 0],
      },
    ],
  });

  return {
    outputDir: root,
    artwork: artResult,
    mission1: m1Compile,
    mission2: m2Compile,
    manifests: manifestResult,
  };
}

if (import.meta.main) {
  const target = process.argv[2] || join(import.meta.dir, "..", "dist-example-campaign");
  const res = generateMehmedCampaign(target);
  console.log(JSON.stringify(res, null, 2));
}
