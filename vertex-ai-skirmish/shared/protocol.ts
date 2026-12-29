export type ResourceName = "wood" | "gold" | "stone" | "food" | "iron" | "coal";

export type StrategicPosture = "boom" | "turtle" | "harass" | "attack" | "defend";

export type SquadOrderKind =
  | "scout"
  | "attack_move"
  | "defend"
  | "artillery_bombard"
  | "patrol";

export type SquadUnitFilter = "all_military" | "infantry" | "cavalry" | "artillery";

export type SemanticRole =
  | "peasant"
  | "town_center"
  | "house"
  | "mill"
  | "storehouse"
  | "mine"
  | "wall"
  | "form_unit"
  | "blacksmith"
  | "barracks17"
  | "barracks18"
  | "stable"
  | "artillery_depot"
  | "temple"
  | "academy"
  | "diplomatic_center"
  | "market"
  | "shipyard"
  | "tower"
  | "pikeman17"
  | "pikeman18"
  | "musketeer17"
  | "musketeer18"
  | "special_infantry"
  | "grenadier"
  | "officer"
  | "drummer"
  | "priest"
  | "light_cavalry"
  | "heavy_cavalry"
  | "dragoon17"
  | "dragoon18"
  | "cannon"
  | "mortar"
  | "howitzer"
  | "fishing_boat"
  | "ferry"
  | "galley"
  | "frigate"
  | "battleship";

export interface NationRoleMap {
  id: string;
  displayName: string;
  suffix: string;
  aiDll: string;
  roles: Partial<Record<SemanticRole, string>>;
  allUnits: string[];
}

export interface SnapshotResources {
  wood: number;
  gold: number;
  stone: number;
  food: number;
  iron: number;
  coal: number;
}

export interface SnapshotUnitSummary {
  role: string;
  monsterId: string;
  count: number;
  readyCount: number;
}

export interface SnapshotUpgradeSummary {
  id: string;
  done: boolean;
  running: boolean;
  enabled: boolean;
}

export interface FriendlyCluster {
  category: "base" | "infantry" | "cavalry" | "artillery" | "navy" | "scout";
  count: number;
  x: number;
  y: number;
}

export interface EnemyIntelCluster {
  playerId: number;
  x: number;
  y: number;
  totalUnits: number;
  buildings: number;
  infantry: number;
  cavalry: number;
  artillery: number;
  peasants: number;
  currentlyVisible: boolean;
  ageSeconds: number;
}

export interface SkirmishStateSnapshot {
  matchId: string;
  nationSlot: number;
  nationId: string;
  nationSuffix: string;
  difficulty: number;
  landType: number;
  startRes: number;
  resOnMap: number;
  gameTimeTicks: number;
  elapsedSeconds: number;
  peaceTimeLeftSeconds: number;
  fogOfWarEnforced: boolean;
  balloonResearched: boolean;
  mapCenter: { x: number; y: number };
  baseCenter: { x: number; y: number };
  resources: SnapshotResources;
  extractionRates: SnapshotResources;
  population: {
    peasants: number;
    warriors: number;
    houses: number;
  };
  units: SnapshotUnitSummary[];
  upgrades: SnapshotUpgradeSummary[];
  friendlyClusters: FriendlyCluster[];
  visibleEnemies: EnemyIntelCluster[];
  staleEnemyIntel: EnemyIntelCluster[];
  lastDirectiveSummary?: string;
}

export interface BuildTarget {
  /** Either a SemanticRole (e.g. "barracks17", "musketeer17") or exact MonsterID */
  target: string;
  maxCount: number;
  costPercent: number;
  probability: number;
}

export interface UpgradeTarget {
  /** Upgrade ID registered by the DLL (e.g. "XVIII", "BALLOON", or exact engine upgrade ID) */
  upgradeId: string;
  costPercent: number;
  probability: number;
}

export interface MarketTrade {
  sellResource: ResourceName;
  buyResource: ResourceName;
  sellAmount: number;
}

export interface SquadOrder {
  kind: SquadOrderKind;
  unitFilter: SquadUnitFilter;
  targetX: number;
  targetY: number;
  radius: number;
}

export interface AiDirective {
  phase: string;
  posture: StrategicPosture;
  peasantDistribution: {
    food: number;
    wood: number;
    stone: number;
  };
  aiProperties: {
    development: boolean;
    landBattle: boolean;
    waterBattle: boolean;
    minesCapture: boolean;
    townDefence: boolean;
    minesUpgrade: boolean;
    fastDiversion: boolean;
  };
  buildQueue: BuildTarget[];
  upgradeQueue: UpgradeTarget[];
  marketTrade?: MarketTrade | null;
  squadOrders: SquadOrder[];
  reasoning: string;
}

export interface DecideResponse {
  ok: boolean;
  provider: string;
  model: string;
  cached: boolean;
  latencyMs: number;
  usage?: {
    promptTokens: number;
    candidatesTokens: number;
    totalTokens: number;
  };
  directive: AiDirective;
}

/**
 * Gemini Vertex AI `responseSchema` enforcing structured JSON output from `generateContent`.
 */
export const VERTEX_RESPONSE_SCHEMA = {
  type: "OBJECT",
  required: [
    "phase",
    "posture",
    "peasantDistribution",
    "aiProperties",
    "buildQueue",
    "upgradeQueue",
    "squadOrders",
    "reasoning",
  ],
  properties: {
    phase: {
      type: "STRING",
      description: "Short strategic phase label, e.g. opening_eco, feudal_mass, 18th_transition, siege_push.",
    },
    posture: {
      type: "STRING",
      enum: ["boom", "turtle", "harass", "attack", "defend"],
    },
    peasantDistribution: {
      type: "OBJECT",
      required: ["food", "wood", "stone"],
      properties: {
        food: { type: "INTEGER", description: "Relative weight (0-20) for food gatherers." },
        wood: { type: "INTEGER", description: "Relative weight (0-20) for woodcutters." },
        stone: { type: "INTEGER", description: "Relative weight (0-20) for stone miners." },
      },
    },
    aiProperties: {
      type: "OBJECT",
      required: [
        "development",
        "landBattle",
        "waterBattle",
        "minesCapture",
        "townDefence",
        "minesUpgrade",
        "fastDiversion",
      ],
      properties: {
        development: { type: "BOOLEAN" },
        landBattle: { type: "BOOLEAN" },
        waterBattle: { type: "BOOLEAN" },
        minesCapture: { type: "BOOLEAN" },
        townDefence: { type: "BOOLEAN" },
        minesUpgrade: { type: "BOOLEAN" },
        fastDiversion: { type: "BOOLEAN" },
      },
    },
    buildQueue: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        required: ["target", "maxCount", "costPercent", "probability"],
        properties: {
          target: {
            type: "STRING",
            description: "Semantic role (e.g. peasant, house, mill, barracks17, stable, pikeman17, musketeer17, cannon) or exact MonsterID.",
          },
          maxCount: { type: "INTEGER" },
          costPercent: { type: "INTEGER", description: "Max % of current resources allowed to spend (10-100)." },
          probability: { type: "INTEGER", description: "TryUnit probability (1-100)." },
        },
      },
    },
    upgradeQueue: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        required: ["upgradeId", "costPercent", "probability"],
        properties: {
          upgradeId: { type: "STRING" },
          costPercent: { type: "INTEGER" },
          probability: { type: "INTEGER" },
        },
      },
    },
    marketTrade: {
      type: "OBJECT",
      nullable: true,
      required: ["sellResource", "buyResource", "sellAmount"],
      properties: {
        sellResource: { type: "STRING", enum: ["wood", "gold", "stone", "food", "iron", "coal"] },
        buyResource: { type: "STRING", enum: ["wood", "gold", "stone", "food", "iron", "coal"] },
        sellAmount: { type: "INTEGER" },
      },
    },
    squadOrders: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        required: ["kind", "unitFilter", "targetX", "targetY", "radius"],
        properties: {
          kind: {
            type: "STRING",
            enum: ["scout", "attack_move", "defend", "artillery_bombard", "patrol"],
          },
          unitFilter: {
            type: "STRING",
            enum: ["all_military", "infantry", "cavalry", "artillery"],
          },
          targetX: { type: "INTEGER" },
          targetY: { type: "INTEGER" },
          radius: { type: "INTEGER" },
        },
      },
    },
    reasoning: {
      type: "STRING",
      description: "Concise 1-2 sentence explanation of this turn's strategic decision.",
    },
  },
} as const;

function clampInt(val: unknown, min: number, max: number, fallback: number): number {
  if (typeof val !== "number" || !Number.isFinite(val)) return fallback;
  return Math.max(min, Math.min(max, Math.round(val)));
}

function asBool(val: unknown, fallback: boolean): boolean {
  return typeof val === "boolean" ? val : fallback;
}

const VALID_POSTURES = new Set<StrategicPosture>(["boom", "turtle", "harass", "attack", "defend"]);
const VALID_RESOURCES = new Set<ResourceName>(["wood", "gold", "stone", "food", "iron", "coal"]);
const VALID_ORDER_KINDS = new Set<SquadOrderKind>([
  "scout",
  "attack_move",
  "defend",
  "artillery_bombard",
  "patrol",
]);
const VALID_UNIT_FILTERS = new Set<SquadUnitFilter>([
  "all_military",
  "infantry",
  "cavalry",
  "artillery",
]);

/**
 * Validates and clamps an untrusted LLM/JSON response into a safe, bounded AiDirective.
 */
export function sanitizeAiDirective(raw: unknown): AiDirective {
  const obj = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const pd = (obj.peasantDistribution && typeof obj.peasantDistribution === "object"
    ? obj.peasantDistribution
    : {}) as Record<string, unknown>;
  const props = (obj.aiProperties && typeof obj.aiProperties === "object"
    ? obj.aiProperties
    : {}) as Record<string, unknown>;

  const rawPosture = typeof obj.posture === "string" ? (obj.posture as StrategicPosture) : "boom";
  const posture: StrategicPosture = VALID_POSTURES.has(rawPosture) ? rawPosture : "boom";

  const food = clampInt(pd.food, 0, 20, 6);
  const wood = clampInt(pd.wood, 0, 20, 4);
  const stone = clampInt(pd.stone, 0, 20, 3);
  const ensuredFood = food + wood + stone === 0 ? 6 : food;

  const rawBuilds = Array.isArray(obj.buildQueue) ? obj.buildQueue : [];
  const buildQueue: BuildTarget[] = [];
  for (const item of rawBuilds.slice(0, 16)) {
    if (!item || typeof item !== "object") continue;
    const b = item as Record<string, unknown>;
    if (typeof b.target !== "string" || !b.target.trim()) continue;
    buildQueue.push({
      target: b.target.trim().slice(0, 64),
      maxCount: clampInt(b.maxCount, 0, 1000, 10),
      costPercent: clampInt(b.costPercent, 10, 100, 100),
      probability: clampInt(b.probability, 1, 100, 90),
    });
  }

  const rawUpgrades = Array.isArray(obj.upgradeQueue) ? obj.upgradeQueue : [];
  const upgradeQueue: UpgradeTarget[] = [];
  for (const item of rawUpgrades.slice(0, 12)) {
    if (!item || typeof item !== "object") continue;
    const u = item as Record<string, unknown>;
    if (typeof u.upgradeId !== "string" || !u.upgradeId.trim()) continue;
    upgradeQueue.push({
      upgradeId: u.upgradeId.trim().slice(0, 64),
      costPercent: clampInt(u.costPercent, 10, 100, 100),
      probability: clampInt(u.probability, 1, 100, 90),
    });
  }

  let marketTrade: MarketTrade | null = null;
  if (obj.marketTrade && typeof obj.marketTrade === "object") {
    const mt = obj.marketTrade as Record<string, unknown>;
    const sell = mt.sellResource as ResourceName;
    const buy = mt.buyResource as ResourceName;
    const amt = clampInt(mt.sellAmount, 0, 50000, 0);
    if (VALID_RESOURCES.has(sell) && VALID_RESOURCES.has(buy) && sell !== buy && amt >= 100) {
      marketTrade = { sellResource: sell, buyResource: buy, sellAmount: amt };
    }
  }

  const rawOrders = Array.isArray(obj.squadOrders) ? obj.squadOrders : [];
  const squadOrders: SquadOrder[] = [];
  for (const item of rawOrders.slice(0, 6)) {
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const kind = o.kind as SquadOrderKind;
    const filter = o.unitFilter as SquadUnitFilter;
    if (!VALID_ORDER_KINDS.has(kind)) continue;
    squadOrders.push({
      kind,
      unitFilter: VALID_UNIT_FILTERS.has(filter) ? filter : "all_military",
      targetX: clampInt(o.targetX, 64, 32768, 4000),
      targetY: clampInt(o.targetY, 64, 32768, 4000),
      radius: clampInt(o.radius, 150, 3000, 700),
    });
  }

  return {
    phase: typeof obj.phase === "string" && obj.phase.trim() ? obj.phase.trim().slice(0, 48) : "opening_eco",
    posture,
    peasantDistribution: { food: ensuredFood, wood, stone },
    aiProperties: {
      development: asBool(props.development, true),
      landBattle: asBool(props.landBattle, posture === "attack" || posture === "harass" || posture === "defend"),
      waterBattle: asBool(props.waterBattle, false),
      minesCapture: asBool(props.minesCapture, true),
      townDefence: asBool(props.townDefence, true),
      minesUpgrade: asBool(props.minesUpgrade, true),
      fastDiversion: asBool(props.fastDiversion, posture === "harass"),
    },
    buildQueue,
    upgradeQueue,
    marketTrade,
    squadOrders,
    reasoning:
      typeof obj.reasoning === "string" && obj.reasoning.trim()
        ? obj.reasoning.trim().slice(0, 280)
        : "Maintaining economy and army production.",
  };
}

export function buildFallbackDirective(snapshot: SkirmishStateSnapshot): AiDirective {
  const isPeace = snapshot.peaceTimeLeftSeconds > 0;
  const underAttack = snapshot.visibleEnemies.some(
    (e) =>
      Math.hypot(e.x - snapshot.baseCenter.x, e.y - snapshot.baseCenter.y) < 1800 &&
      e.infantry + e.cavalry + e.artillery >= 5,
  );
  const posture: StrategicPosture = underAttack
    ? "defend"
    : isPeace
      ? "boom"
      : snapshot.population.warriors >= 45
        ? "attack"
        : "boom";

  const squadOrders: SquadOrder[] = [];
  if (underAttack) {
    const threat = snapshot.visibleEnemies[0];
    squadOrders.push({
      kind: "defend",
      unitFilter: "all_military",
      targetX: threat.x,
      targetY: threat.y,
      radius: 900,
    });
  } else if (!isPeace && snapshot.population.warriors >= 45) {
    const target = snapshot.visibleEnemies[0] ?? snapshot.staleEnemyIntel[0];
    if (target) {
      squadOrders.push({
        kind: "attack_move",
        unitFilter: "all_military",
        targetX: target.x,
        targetY: target.y,
        radius: 1000,
      });
    } else {
      squadOrders.push({
        kind: "scout",
        unitFilter: "cavalry",
        targetX: snapshot.mapCenter.x,
        targetY: snapshot.mapCenter.y,
        radius: 800,
      });
    }
  }

  return {
    phase: isPeace ? "peace_boom" : underAttack ? "base_defense" : "midgame_skirmish",
    posture,
    peasantDistribution: { food: 7, wood: 5, stone: 4 },
    aiProperties: {
      development: true,
      landBattle: !isPeace,
      waterBattle: snapshot.landType >= 2,
      minesCapture: true,
      townDefence: true,
      minesUpgrade: true,
      fastDiversion: !isPeace,
    },
    buildQueue: [
      { target: "town_center", maxCount: 2, costPercent: 100, probability: 100 },
      { target: "mill", maxCount: 1, costPercent: 100, probability: 100 },
      { target: "storehouse", maxCount: 2, costPercent: 100, probability: 90 },
      { target: "peasant", maxCount: 65, costPercent: 100, probability: 95 },
      { target: "blacksmith", maxCount: 1, costPercent: 100, probability: 95 },
      { target: "barracks17", maxCount: 2, costPercent: 100, probability: 95 },
      { target: "stable", maxCount: 1, costPercent: 100, probability: 90 },
      { target: "academy", maxCount: 1, costPercent: 100, probability: 90 },
      { target: "pikeman17", maxCount: 60, costPercent: 100, probability: 85 },
      { target: "musketeer17", maxCount: 60, costPercent: 100, probability: 85 },
      { target: "light_cavalry", maxCount: 25, costPercent: 100, probability: 75 },
    ],
    upgradeQueue: [{ upgradeId: "XVIII", costPercent: 100, probability: 90 }],
    marketTrade: null,
    squadOrders,
    reasoning: "Fallback heuristic directive active.",
  };
}
