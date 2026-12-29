import type { AiDirective, SkirmishStateSnapshot } from "../shared/protocol.ts";

export interface TurnMemoryEntry {
  elapsedSeconds: number;
  phase: string;
  posture: string;
  peasants: number;
  warriors: number;
  reasoning: string;
}

export interface NationMatchState {
  key: string;
  lastDecisionWallMs: number;
  lastGameTimeTicks: number;
  lastPeaceTimeLeft: number;
  lastUnderAttack: boolean;
  lastDirective: AiDirective | null;
  history: TurnMemoryEntry[];
  totalCalls: number;
  totalPromptTokens: number;
  totalCandidatesTokens: number;
}

export class StrategyMemoryStore {
  private readonly matches = new Map<string, NationMatchState>();

  private keyOf(snapshot: SkirmishStateSnapshot): string {
    return `${snapshot.matchId || "default"}:slot_${snapshot.nationSlot}`;
  }

  getOrCreate(snapshot: SkirmishStateSnapshot): NationMatchState {
    const key = this.keyOf(snapshot);
    let entry = this.matches.get(key);
    // Reset automatically if game time wrapped backwards (new skirmish started)
    if (entry && snapshot.gameTimeTicks + 200 < entry.lastGameTimeTicks) {
      entry = undefined;
    }
    if (!entry) {
      entry = {
        key,
        lastDecisionWallMs: 0,
        lastGameTimeTicks: snapshot.gameTimeTicks,
        lastPeaceTimeLeft: snapshot.peaceTimeLeftSeconds,
        lastUnderAttack: false,
        lastDirective: null,
        history: [],
        totalCalls: 0,
        totalPromptTokens: 0,
        totalCandidatesTokens: 0,
      };
      this.matches.set(key, entry);
    }
    return entry;
  }

  static isBaseUnderAttack(snapshot: SkirmishStateSnapshot): boolean {
    return snapshot.visibleEnemies.some(
      (e) =>
        Math.hypot(e.x - snapshot.baseCenter.x, e.y - snapshot.baseCenter.y) < 1800 &&
        e.infantry + e.cavalry + e.artillery >= 4,
    );
  }

  shouldRefresh(
    snapshot: SkirmishStateSnapshot,
    minIntervalMs: number,
    nowMs = Date.now(),
  ): { refresh: boolean; reason: string } {
    const state = this.getOrCreate(snapshot);
    if (!state.lastDirective) {
      return { refresh: true, reason: "initial_turn" };
    }
    const underAttack = StrategyMemoryStore.isBaseUnderAttack(snapshot);
    if (underAttack && !state.lastUnderAttack) {
      return { refresh: true, reason: "base_attack_detected" };
    }
    if (state.lastPeaceTimeLeft > 0 && snapshot.peaceTimeLeftSeconds === 0) {
      return { refresh: true, reason: "peacetime_ended" };
    }
    if (nowMs - state.lastDecisionWallMs >= minIntervalMs) {
      return { refresh: true, reason: "scheduled_interval" };
    }
    return { refresh: false, reason: "cached" };
  }

  recordDecision(params: {
    snapshot: SkirmishStateSnapshot;
    directive: AiDirective;
    promptTokens?: number;
    candidatesTokens?: number;
    countedApiCall?: boolean;
    nowMs?: number;
  }): void {
    const state = this.getOrCreate(params.snapshot);
    state.lastDecisionWallMs = params.nowMs ?? Date.now();
    state.lastGameTimeTicks = params.snapshot.gameTimeTicks;
    state.lastPeaceTimeLeft = params.snapshot.peaceTimeLeftSeconds;
    state.lastUnderAttack = StrategyMemoryStore.isBaseUnderAttack(params.snapshot);
    state.lastDirective = params.directive;
    if (params.countedApiCall) {
      state.totalCalls += 1;
      state.totalPromptTokens += params.promptTokens ?? 0;
      state.totalCandidatesTokens += params.candidatesTokens ?? 0;
    }
    state.history.push({
      elapsedSeconds: params.snapshot.elapsedSeconds,
      phase: params.directive.phase,
      posture: params.directive.posture,
      peasants: params.snapshot.population.peasants,
      warriors: params.snapshot.population.warriors,
      reasoning: params.directive.reasoning,
    });
    if (state.history.length > 8) {
      state.history.shift();
    }
  }

  reset(matchId?: string): void {
    if (!matchId) {
      this.matches.clear();
      return;
    }
    for (const k of this.matches.keys()) {
      if (k.startsWith(`${matchId}:`)) {
        this.matches.delete(k);
      }
    }
  }

  getSummary(): Array<{
    key: string;
    totalCalls: number;
    totalPromptTokens: number;
    totalCandidatesTokens: number;
    lastPhase: string | null;
    lastPosture: string | null;
    lastReasoning: string | null;
  }> {
    const out = [];
    for (const m of this.matches.values()) {
      out.push({
        key: m.key,
        totalCalls: m.totalCalls,
        totalPromptTokens: m.totalPromptTokens,
        totalCandidatesTokens: m.totalCandidatesTokens,
        lastPhase: m.lastDirective?.phase ?? null,
        lastPosture: m.lastDirective?.posture ?? null,
        lastReasoning: m.lastDirective?.reasoning ?? null,
      });
    }
    return out;
  }
}
