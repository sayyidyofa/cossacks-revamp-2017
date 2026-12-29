import { findPlayableNation } from "../shared/nations.ts";
import type { AiDirective, SkirmishStateSnapshot } from "../shared/protocol.ts";
import type { TurnMemoryEntry } from "./strategyMemory.ts";

export const SYSTEM_INSTRUCTION = `You are a competitive Cossacks: Back to War AI commander playing a live singleplayer skirmish against a human opponent.
You receive fog-of-war-compliant game telemetry every few seconds and output a structured JSON strategic & tactical directive executed by the game engine DLL.

Key Cossacks: Back to War mechanics:
1. Resources: wood, gold, stone, food, iron, coal.
   - Food sustains population; running out starves peasants/soldiers. Build a Mill (mill) early and research food/mill upgrades.
   - Wood & Stone are needed for buildings (town_center, house, barracks17, stable, blacksmith, academy, artillery_depot).
   - Gold, Iron, Coal run mines, upgrades, and gunpowder firing (musketeers, dragoons, cannons).
   - Houses (house) raise population limit; keep building houses whenever peasants + warriors approach house capacity.
   - Use marketTrade (sell excess resource -> buy scarce resource, e.g., sell 1000 food/wood for gold/coal/iron) only when needed.
2. Military & Age Progression:
   - Economy first: aim for 40-80+ peasants, 2 town centers, blacksmith, barracks17, stable, academy.
   - Transition to 18th Century (upgradeId "XVIII" when enabled/affordable) for superior barracks18 / musketeer18 / dragoon18 units.
   - Mix pikemen/swordsmen (frontline meatshield), musketeers/janissaries (ranged DPS), cavalry (raids/flanks/scouting), and cannons/mortars/howitzers (siege & massed infantry counter).
3. Peacetime & Fog of War:
   - When peaceTimeLeftSeconds > 0, NEVER issue attack_move orders; focus on boom, mines, upgrades, and massing army.
   - You ONLY see visibleEnemies (currently within your units'/towers' sight) and staleEnemyIntel (previously spotted buildings).
   - If no enemy position is known and peacetime is ending/ended, issue a "scout" order with "cavalry" toward likely enemy quadrants (opposite side of mapCenter from baseCenter).
   - If enemies threaten baseCenter, switch posture to "defend" and issue a "defend" squadOrder on the threat coordinates.
4. Keep buildQueue (max 12 prioritized targets) and upgradeQueue concise and realistic for your current economy.`;

export function buildDecisionPrompt(
  snapshot: SkirmishStateSnapshot,
  history: TurnMemoryEntry[],
): string {
  const nation = findPlayableNation(snapshot.nationId) ?? findPlayableNation(snapshot.nationSuffix);
  const availableRoles = nation ? Object.keys(nation.roles) : [];

  const payload = {
    nation: {
      id: snapshot.nationId,
      displayName: nation?.displayName ?? snapshot.nationId,
      slot: snapshot.nationSlot,
      difficulty: snapshot.difficulty,
      landType: snapshot.landType,
      availableRoles,
    },
    clock: {
      elapsedSeconds: snapshot.elapsedSeconds,
      peaceTimeLeftSeconds: snapshot.peaceTimeLeftSeconds,
      fogOfWarEnforced: snapshot.fogOfWarEnforced,
      balloonResearched: snapshot.balloonResearched,
    },
    geography: {
      baseCenter: snapshot.baseCenter,
      mapCenter: snapshot.mapCenter,
    },
    economy: {
      resources: snapshot.resources,
      extractionRates: snapshot.extractionRates,
      population: snapshot.population,
    },
    forceComposition: snapshot.units,
    friendlyClusters: snapshot.friendlyClusters,
    upgrades: snapshot.upgrades,
    visibleEnemies: snapshot.visibleEnemies,
    staleEnemyIntel: snapshot.staleEnemyIntel,
    recentTurns: history.slice(-5),
  };

  return `Analyze this live Cossacks skirmish snapshot and output the next AiDirective JSON.\n${JSON.stringify(payload)}`;
}

/**
 * Deterministic smart-heuristic responder used when VERTEX_PROVIDER=mock (offline tests & dry runs).
 */
export function buildMockGeminiDirective(snapshot: SkirmishStateSnapshot): AiDirective {
  const isPeace = snapshot.peaceTimeLeftSeconds > 0;
  const underAttack = snapshot.visibleEnemies.some(
    (e) =>
      Math.hypot(e.x - snapshot.baseCenter.x, e.y - snapshot.baseCenter.y) < 1800 &&
      e.infantry + e.cavalry + e.artillery >= 4,
  );
  const hasKnownEnemy = snapshot.visibleEnemies.length > 0 || snapshot.staleEnemyIntel.length > 0;
  const enemyTarget = snapshot.visibleEnemies[0] ?? snapshot.staleEnemyIntel[0];

  const needFood = snapshot.resources.food < 400;
  const excessWood = snapshot.resources.wood > 4500 && snapshot.resources.gold < 400;

  let posture: AiDirective["posture"] = "boom";
  let phase = "opening_boom";
  if (underAttack) {
    posture = "defend";
    phase = "base_defense";
  } else if (!isPeace && snapshot.population.warriors >= 60 && hasKnownEnemy) {
    posture = "attack";
    phase = "decisive_push";
  } else if (!isPeace && snapshot.population.warriors >= 25) {
    posture = "harass";
    phase = "raiding_and_scaling";
  }

  const squadOrders: AiDirective["squadOrders"] = [];
  if (underAttack && snapshot.visibleEnemies[0]) {
    squadOrders.push({
      kind: "defend",
      unitFilter: "all_military",
      targetX: snapshot.visibleEnemies[0].x,
      targetY: snapshot.visibleEnemies[0].y,
      radius: 900,
    });
  } else if (!isPeace && !hasKnownEnemy && snapshot.population.warriors >= 12) {
    const scoutX = Math.max(400, snapshot.mapCenter.x * 2 - snapshot.baseCenter.x);
    const scoutY = Math.max(400, snapshot.mapCenter.y * 2 - snapshot.baseCenter.y);
    squadOrders.push({
      kind: "scout",
      unitFilter: "cavalry",
      targetX: scoutX,
      targetY: scoutY,
      radius: 900,
    });
  } else if (!isPeace && enemyTarget && snapshot.population.warriors >= 35) {
    squadOrders.push({
      kind: "attack_move",
      unitFilter: "all_military",
      targetX: enemyTarget.x,
      targetY: enemyTarget.y,
      radius: 1000,
    });
  }

  const buildQueue: AiDirective["buildQueue"] = [
    { target: "mill", maxCount: 1, costPercent: 100, probability: 100 },
    { target: "storehouse", maxCount: 2, costPercent: 100, probability: 95 },
    { target: "town_center", maxCount: 2, costPercent: 100, probability: 95 },
    { target: "peasant", maxCount: snapshot.elapsedSeconds < 300 ? 55 : 80, costPercent: 100, probability: 95 },
    { target: "blacksmith", maxCount: 1, costPercent: 100, probability: 95 },
    { target: "barracks17", maxCount: 2, costPercent: 100, probability: 95 },
    { target: "stable", maxCount: 1, costPercent: 100, probability: 90 },
    { target: "academy", maxCount: 1, costPercent: 100, probability: 90 },
    { target: "pikeman17", maxCount: 60, costPercent: 100, probability: 85 },
    { target: "musketeer17", maxCount: 60, costPercent: 100, probability: 85 },
    { target: "light_cavalry", maxCount: 25, costPercent: 100, probability: 75 },
  ];

  if (snapshot.elapsedSeconds > 420) {
    buildQueue.push(
      { target: "artillery_depot", maxCount: 1, costPercent: 100, probability: 90 },
      { target: "cannon", maxCount: 6, costPercent: 100, probability: 80 },
      { target: "barracks18", maxCount: 1, costPercent: 100, probability: 85 },
      { target: "musketeer18", maxCount: 60, costPercent: 100, probability: 90 },
    );
  }

  return {
    phase,
    posture,
    peasantDistribution: {
      food: needFood ? 12 : 7,
      wood: 5,
      stone: 4,
    },
    aiProperties: {
      development: true,
      landBattle: !isPeace,
      waterBattle: snapshot.landType >= 2,
      minesCapture: true,
      townDefence: true,
      minesUpgrade: true,
      fastDiversion: posture === "harass",
    },
    buildQueue,
    upgradeQueue: [{ upgradeId: "XVIII", costPercent: 100, probability: 95 }],
    marketTrade: excessWood
      ? { sellResource: "wood", buyResource: "gold", sellAmount: 1500 }
      : null,
    squadOrders,
    reasoning: `[mock] ${phase}: warriors=${snapshot.population.warriors}, peasants=${snapshot.population.peasants}, visibleEnemies=${snapshot.visibleEnemies.length}.`,
  };
}
