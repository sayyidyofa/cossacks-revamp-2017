import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

import {
  VERTEX_RESPONSE_SCHEMA,
  buildFallbackDirective,
  sanitizeAiDirective,
  type SkirmishStateSnapshot,
} from "../shared/protocol.ts";
import { PLAYABLE_NATIONS, findPlayableNation } from "../shared/nations.ts";
import { clearAuthCacheForTests, loadVertexAuthConfig, resolveVertexEndpointAndHeaders } from "../bridge/auth.ts";
import { StrategyMemoryStore } from "../bridge/strategyMemory.ts";
import { buildDecisionPrompt } from "../bridge/promptBuilder.ts";
import { callVertexAiForDirective } from "../bridge/vertexClient.ts";
import { createBridgeServer } from "../bridge/server.ts";

function makeSnapshot(overrides: Partial<SkirmishStateSnapshot> = {}): SkirmishStateSnapshot {
  return {
    matchId: "test-match-1",
    nationSlot: 1,
    nationId: "TURKISH",
    nationSuffix: "TU",
    difficulty: 2,
    landType: 0,
    startRes: 0,
    resOnMap: 0,
    gameTimeTicks: 1200,
    elapsedSeconds: 180,
    peaceTimeLeftSeconds: 0,
    fogOfWarEnforced: true,
    balloonResearched: false,
    mapCenter: { x: 4000, y: 4000 },
    baseCenter: { x: 1800, y: 1800 },
    resources: { wood: 1400, gold: 600, stone: 1200, food: 1100, iron: 500, coal: 500 },
    extractionRates: { wood: 12, gold: 4, stone: 9, food: 16, iron: 4, coal: 4 },
    population: { peasants: 32, warriors: 28, houses: 4 },
    units: [
      { role: "peasant", monsterId: "Krestian_Turki(TU)", count: 32, readyCount: 32 },
      { role: "janissary", monsterId: "Ianithar(TU)", count: 20, readyCount: 20 },
    ],
    upgrades: [{ id: "XVIII", done: false, running: false, enabled: true }],
    friendlyClusters: [
      { category: "base", count: 33, x: 1800, y: 1800 },
      { category: "infantry", count: 20, x: 2100, y: 2000 },
    ],
    visibleEnemies: [],
    staleEnemyIntel: [],
    ...overrides,
  };
}

describe("Nation catalog & protocol sanitization", () => {
  it("covers all 20 playable skirmish nations with valid roles", () => {
    assert.equal(PLAYABLE_NATIONS.length, 20);
    for (const n of PLAYABLE_NATIONS) {
      assert.ok(n.roles.peasant, `${n.id} missing peasant`);
      assert.ok(n.roles.town_center, `${n.id} missing town_center`);
      assert.ok(n.roles.house, `${n.id} missing house`);
      assert.ok(n.roles.mine, `${n.id} missing mine`);
      assert.ok(n.roles.wall, `${n.id} missing wall`);
      assert.ok(n.roles.form_unit, `${n.id} missing form_unit`);
    }
    assert.equal(findPlayableNation("TURKISH")?.roles.musketeer17, "Ianithar(TU)");
    assert.equal(findPlayableNation("au")?.id, "AUSTRIA");
  });

  it("clamps out-of-bounds LLM directives safely", () => {
    const clean = sanitizeAiDirective({
      phase: "  rush_phase ",
      posture: "invalid_posture",
      peasantDistribution: { food: 99, wood: -5, stone: 3 },
      buildQueue: [
        { target: "musketeer17", maxCount: 99999, costPercent: 200, probability: 0 },
        { target: "", maxCount: 10 },
      ],
      marketTrade: { sellResource: "wood", buyResource: "wood", sellAmount: 500 },
      squadOrders: [{ kind: "attack_move", unitFilter: "bad", targetX: -50, targetY: 99999, radius: 10 }],
    });

    assert.equal(clean.phase, "rush_phase");
    assert.equal(clean.posture, "boom");
    assert.equal(clean.peasantDistribution.food, 20);
    assert.equal(clean.peasantDistribution.wood, 0);
    assert.equal(clean.buildQueue.length, 1);
    assert.equal(clean.buildQueue[0].maxCount, 1000);
    assert.equal(clean.buildQueue[0].costPercent, 100);
    assert.equal(clean.buildQueue[0].probability, 1);
    assert.equal(clean.marketTrade, null);
    assert.equal(clean.squadOrders[0].unitFilter, "all_military");
    assert.equal(clean.squadOrders[0].targetX, 64);
    assert.equal(clean.squadOrders[0].targetY, 32768);
    assert.equal(clean.squadOrders[0].radius, 150);
  });

  it("includes strict Vertex responseSchema fields", () => {
    assert.ok(VERTEX_RESPONSE_SCHEMA.required.includes("buildQueue"));
    assert.ok(VERTEX_RESPONSE_SCHEMA.required.includes("squadOrders"));
  });
});

describe("Vertex AI auth & client integration", () => {
  it("constructs Vertex regional endpoint with API key or bearer token", async () => {
    clearAuthCacheForTests();
    const apiKeyCfg = loadVertexAuthConfig({
      VERTEX_API_KEY: "test-key-123",
      VERTEX_AI_MODEL: "gemini-2.5-flash",
    });
    const r1 = await resolveVertexEndpointAndHeaders(apiKeyCfg);
    assert.match(r1.url, /aiplatform\.googleapis\.com\/v1\/publishers\/google\/models\/gemini-2\.5-flash:generateContent\?key=test-key-123/);

    const bearerCfg = loadVertexAuthConfig({
      GOOGLE_CLOUD_PROJECT: "my-gcp-proj",
      GOOGLE_CLOUD_LOCATION: "us-central1",
      VERTEX_ACCESS_TOKEN: "ya29.fake-token",
      VERTEX_AI_MODEL: "gemini-2.5-flash",
    });
    const r2 = await resolveVertexEndpointAndHeaders(bearerCfg);
    assert.equal(
      r2.url,
      "https://us-central1-aiplatform.googleapis.com/v1/projects/my-gcp-proj/locations/us-central1/publishers/google/models/gemini-2.5-flash:generateContent",
    );
    assert.equal(r2.headers.Authorization, "Bearer ya29.fake-token");
  });

  it("parses Gemini JSON response via mocked fetch", async () => {
    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      phase: "janissary_push",
                      posture: "attack",
                      peasantDistribution: { food: 8, wood: 5, stone: 3 },
                      aiProperties: {
                        development: true,
                        landBattle: true,
                        waterBattle: false,
                        minesCapture: true,
                        townDefence: true,
                        minesUpgrade: true,
                        fastDiversion: false,
                      },
                      buildQueue: [{ target: "musketeer17", maxCount: 80, costPercent: 100, probability: 90 }],
                      upgradeQueue: [{ upgradeId: "XVIII", costPercent: 100, probability: 95 }],
                      marketTrade: { sellResource: "wood", buyResource: "gold", sellAmount: 1000 },
                      squadOrders: [
                        { kind: "attack_move", unitFilter: "infantry", targetX: 6000, targetY: 6000, radius: 900 },
                      ],
                      reasoning: "Massed Janissaries ready to push enemy base.",
                    }),
                  },
                ],
              },
            },
          ],
          usageMetadata: { promptTokenCount: 410, candidatesTokenCount: 120, totalTokens: 530 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );

    const cfg = loadVertexAuthConfig({
      GOOGLE_CLOUD_PROJECT: "test-proj",
      VERTEX_ACCESS_TOKEN: "ya29.test",
      VERTEX_AI_MODEL: "gemini-2.5-flash",
    });
    const snap = makeSnapshot({ population: { peasants: 50, warriors: 65, houses: 8 } });
    const prompt = buildDecisionPrompt(snap, []);
    assert.match(prompt, /TURKISH/);

    const resp = await callVertexAiForDirective(snap, [], { authConfig: cfg, fetchImpl: mockFetch });
    assert.equal(resp.provider, "vertex");
    assert.equal(resp.directive.posture, "attack");
    assert.equal(resp.directive.phase, "janissary_push");
    assert.equal(resp.usage?.totalTokens, 530);
    assert.equal(resp.directive.marketTrade?.sellAmount, 1000);
  });

  it("falls back safely when Vertex AI fails", async () => {
    const failFetch: typeof fetch = async () => new Response("Internal error", { status: 500 });
    const cfg = loadVertexAuthConfig({
      GOOGLE_CLOUD_PROJECT: "test-proj",
      VERTEX_ACCESS_TOKEN: "ya29.test",
    });
    const snap = makeSnapshot();
    const resp = await callVertexAiForDirective(snap, [], { authConfig: cfg, fetchImpl: failFetch });
    assert.equal(resp.provider, "fallback");
    assert.equal(resp.directive.posture, buildFallbackDirective(snap).posture);
  });
});

describe("Local HTTP bridge server & caching", () => {
  it("serves /health, /decide (with caching & attack interrupt), /status, and /reset", async () => {
    const { server } = createBridgeServer({
      minIntervalMs: 60_000,
      authConfig: loadVertexAuthConfig({ VERTEX_PROVIDER: "mock" }),
      quiet: true,
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr === "object");
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const healthRes = await fetch(`${baseUrl}/health`);
      assert.equal(healthRes.status, 200);
      const health = (await healthRes.json()) as { ok: boolean; provider: string };
      assert.equal(health.ok, true);
      assert.equal(health.provider, "mock");

      // Turn 1: initial decision (early opening economy -> boom)
      const r1 = await fetch(`${baseUrl}/decide`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          makeSnapshot({
            gameTimeTicks: 100,
            elapsedSeconds: 20,
            population: { peasants: 18, warriors: 8, houses: 2 },
          }),
        ),
      });
      const d1 = (await r1.json()) as { cached: boolean; directive: { posture: string } };
      assert.equal(d1.cached, false);
      assert.equal(d1.directive.posture, "boom");

      // Turn 2 within cache interval: should return cached
      const r2 = await fetch(`${baseUrl}/decide`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(makeSnapshot({ gameTimeTicks: 200, elapsedSeconds: 25 })),
      });
      const d2 = (await r2.json()) as { cached: boolean };
      assert.equal(d2.cached, true);

      // Turn 3 with base under attack: should bypass cache and switch to defend
      const r3 = await fetch(`${baseUrl}/decide`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          makeSnapshot({
            gameTimeTicks: 240,
            elapsedSeconds: 30,
            visibleEnemies: [
              {
                playerId: 0,
                x: 2000,
                y: 2000,
                totalUnits: 12,
                buildings: 0,
                infantry: 10,
                cavalry: 2,
                artillery: 0,
                peasants: 0,
                currentlyVisible: true,
                ageSeconds: 0,
              },
            ],
          }),
        ),
      });
      const d3 = (await r3.json()) as { cached: boolean; directive: { posture: string } };
      assert.equal(d3.cached, false);
      assert.equal(d3.directive.posture, "defend");

      const statusRes = await fetch(`${baseUrl}/status`);
      const status = (await statusRes.json()) as { matches: Array<{ totalCalls: number }> };
      assert.equal(status.matches[0].totalCalls, 2);

      const resetRes = await fetch(`${baseUrl}/reset`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      assert.equal(resetRes.status, 200);
    } finally {
      server.close();
    }
  });

  it("install_skirmish.ts safely backs up and restores original AI DLLs", () => {
    const tmp = mkdtempSync(join(tmpdir(), "cossacks-vertex-install-"));
    try {
      const gameDir = join(tmp, "game");
      const aiDir = join(gameDir, "ai");
      mkdirSync(aiDir, { recursive: true });
      writeFileSync(join(aiDir, "Turkey.dll"), "ORIGINAL-TURKEY-DLL");

      const fakeBuiltDll = join(tmp, "VertexAI.dll");
      writeFileSync(fakeBuiltDll, "VERTEX-AI-DLL-BYTES");

      const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
      execFileSync(
        process.execPath,
        [
          "scripts/install_skirmish.ts",
          "install",
          "--game-dir",
          gameDir,
          "--dll",
          fakeBuiltDll,
          "--nations",
          "TURKISH,RUSSIA",
          "--slots",
          "1,2",
        ],
        { cwd: projectRoot },
      );

      assert.equal(readFileSync(join(aiDir, "Turkey.dll"), "utf8"), "VERTEX-AI-DLL-BYTES");
      assert.equal(readFileSync(join(aiDir, "Russia.dll"), "utf8"), "VERTEX-AI-DLL-BYTES");
      assert.equal(readFileSync(join(aiDir, "orig", "Turkey.dll"), "utf8"), "ORIGINAL-TURKEY-DLL");
      assert.ok(existsSync(join(gameDir, "vertex-ai.json")));

      execFileSync(
        process.execPath,
        ["scripts/install_skirmish.ts", "restore", "--game-dir", gameDir],
        { cwd: projectRoot },
      );

      assert.equal(readFileSync(join(aiDir, "Turkey.dll"), "utf8"), "ORIGINAL-TURKEY-DLL");
      assert.equal(existsSync(join(aiDir, "Russia.dll")), false);
      assert.equal(existsSync(join(gameDir, "vertex-ai.json")), false);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("resets match memory when gameTimeTicks wraps backwards", () => {
    const mem = new StrategyMemoryStore();
    const s1 = makeSnapshot({ gameTimeTicks: 5000 });
    mem.recordDecision({
      snapshot: s1,
      directive: buildFallbackDirective(s1),
      countedApiCall: true,
    });
    assert.equal(mem.getSummary()[0].totalCalls, 1);

    const sNewMatch = makeSnapshot({ gameTimeTicks: 40 });
    const check = mem.shouldRefresh(sNewMatch, 60_000);
    assert.equal(check.refresh, true);
    assert.equal(check.reason, "initial_turn");
  });

  it("defines undecorated InitAI/ProcessAI exports and valid C++ DLL sources", () => {
    const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
    const defText = readFileSync(join(projectRoot, "dll", "VertexAI.def"), "utf8");
    assert.match(defText, /\bInitAI\b/);
    assert.match(defText, /\bProcessAI\b/);

    const cppText = readFileSync(join(projectRoot, "dll", "VertexAI.cpp"), "utf8");
    assert.match(cppText, /SCENARIO_EXPORT\s+void\s+InitAI\s*\(/);
    assert.match(cppText, /SCENARIO_EXPORT\s+void\s+ProcessAI\s*\(/);
    assert.match(cppText, /GetUnitsAmount0\s*\(/);
  });
});
