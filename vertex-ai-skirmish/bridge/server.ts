import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import type { DecideResponse, SkirmishStateSnapshot } from "../shared/protocol.ts";
import { loadVertexAuthConfig, type VertexAuthConfig } from "./auth.ts";
import { StrategyMemoryStore } from "./strategyMemory.ts";
import { callVertexAiForDirective, type VertexDecideOptions } from "./vertexClient.ts";

export interface BridgeServerOptions {
  host?: string;
  port?: number;
  minIntervalMs?: number;
  authConfig?: VertexAuthConfig;
  decideOptions?: VertexDecideOptions;
  quiet?: boolean;
}

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

async function readJsonBody(req: IncomingMessage, maxBytes = 512 * 1024): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.byteLength;
    if (total > maxBytes) {
      throw new Error("Request body exceeds maximum size");
    }
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (!text) return {};
  return JSON.parse(text);
}

export function createBridgeServer(options: BridgeServerOptions = {}) {
  const authConfig = options.authConfig ?? loadVertexAuthConfig();
  const minIntervalMs = options.minIntervalMs ?? Number(process.env.VERTEX_DECISION_INTERVAL_MS || 10_000);
  const memory = new StrategyMemoryStore();
  const inFlightKeys = new Map<string, Promise<DecideResponse>>();

  const server = createServer(async (req, res) => {
    try {
      const urlPath = (req.url || "/").split("?")[0];

      if (req.method === "GET" && urlPath === "/health") {
        sendJson(res, 200, {
          ok: true,
          provider: authConfig.provider,
          model: authConfig.model,
          location: authConfig.location,
          projectConfigured: Boolean(authConfig.projectId || authConfig.apiKey),
          minIntervalMs,
        });
        return;
      }

      if (req.method === "GET" && urlPath === "/status") {
        sendJson(res, 200, {
          ok: true,
          provider: authConfig.provider,
          model: authConfig.model,
          matches: memory.getSummary(),
        });
        return;
      }

      if (req.method === "POST" && urlPath === "/reset") {
        const body = (await readJsonBody(req)) as { matchId?: string };
        memory.reset(typeof body.matchId === "string" ? body.matchId : undefined);
        sendJson(res, 200, { ok: true });
        return;
      }

      if (req.method === "POST" && urlPath === "/decide") {
        const snapshot = (await readJsonBody(req)) as SkirmishStateSnapshot;
        if (!snapshot || typeof snapshot !== "object" || typeof snapshot.nationSlot !== "number") {
          sendJson(res, 400, { ok: false, error: "Invalid SkirmishStateSnapshot payload" });
          return;
        }

        const state = memory.getOrCreate(snapshot);
        const decisionCheck = memory.shouldRefresh(snapshot, minIntervalMs);

        if (!decisionCheck.refresh && state.lastDirective) {
          const cachedResponse: DecideResponse = {
            ok: true,
            provider: authConfig.provider,
            model: authConfig.model,
            cached: true,
            latencyMs: 0,
            directive: state.lastDirective,
          };
          sendJson(res, 200, cachedResponse);
          return;
        }

        // Deduplicate concurrent requests for the same AI slot
        const existingPromise = inFlightKeys.get(state.key);
        if (existingPromise) {
          const result = await existingPromise;
          sendJson(res, 200, result);
          return;
        }

        const promise = (async () => {
          const result = await callVertexAiForDirective(snapshot, state.history, {
            ...options.decideOptions,
            authConfig,
          });
          memory.recordDecision({
            snapshot,
            directive: result.directive,
            promptTokens: result.usage?.promptTokens,
            candidatesTokens: result.usage?.candidatesTokens,
            countedApiCall: result.provider === "vertex" || result.provider === "mock",
          });

          if (!options.quiet) {
            const tokStr = result.usage
              ? ` | tokens=${result.usage.promptTokens}+${result.usage.candidatesTokens}`
              : "";
            console.log(
              `[slot ${snapshot.nationSlot} ${snapshot.nationId} | ${snapshot.elapsedSeconds}s | ${decisionCheck.reason}] ` +
                `${result.provider}/${result.model} (${result.latencyMs}ms${tokStr}) -> ` +
                `posture=${result.directive.posture} phase=${result.directive.phase} | "${result.directive.reasoning}"`,
            );
          }
          return result;
        })();

        inFlightKeys.set(state.key, promise);
        try {
          const result = await promise;
          sendJson(res, 200, result);
        } finally {
          inFlightKeys.delete(state.key);
        }
        return;
      }

      sendJson(res, 404, { ok: false, error: "Not found" });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      sendJson(res, 500, { ok: false, error: message });
    }
  });

  return { server, memory, authConfig };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const host = process.env.VERTEX_BRIDGE_HOST?.trim() || "127.0.0.1";
  const port = Number(process.env.VERTEX_BRIDGE_PORT || 4851);
  const { server, authConfig } = createBridgeServer({ host, port });
  server.listen(port, host, () => {
    console.log(
      `[vertex-bridge] Listening on http://${host}:${port} (provider=${authConfig.provider}, model=${authConfig.model}, location=${authConfig.location})`,
    );
    if (authConfig.provider === "vertex" && !authConfig.projectId && !authConfig.apiKey) {
      console.warn(
        "[vertex-bridge] WARNING: Neither GOOGLE_CLOUD_PROJECT nor VERTEX_API_KEY is set. Calls will fall back to local heuristics until configured.",
      );
    }
  });
}
