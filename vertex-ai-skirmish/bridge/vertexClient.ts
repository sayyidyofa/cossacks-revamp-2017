import {
  VERTEX_RESPONSE_SCHEMA,
  buildFallbackDirective,
  sanitizeAiDirective,
  type AiDirective,
  type DecideResponse,
  type SkirmishStateSnapshot,
} from "../shared/protocol.ts";
import { loadVertexAuthConfig, resolveVertexEndpointAndHeaders, type VertexAuthConfig } from "./auth.ts";
import { SYSTEM_INSTRUCTION, buildDecisionPrompt, buildMockGeminiDirective } from "./promptBuilder.ts";
import type { TurnMemoryEntry } from "./strategyMemory.ts";

interface GeminiApiResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<{ text?: string }>;
    };
  }>;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    totalTokenCount?: number;
  };
}

export interface VertexDecideOptions {
  authConfig?: VertexAuthConfig;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export async function callVertexAiForDirective(
  snapshot: SkirmishStateSnapshot,
  history: TurnMemoryEntry[],
  options: VertexDecideOptions = {},
): Promise<DecideResponse> {
  const startedAt = Date.now();
  const cfg = options.authConfig ?? loadVertexAuthConfig();
  const fetchFn = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 15_000;

  if (cfg.provider === "mock") {
    const directive = sanitizeAiDirective(buildMockGeminiDirective(snapshot));
    return {
      ok: true,
      provider: "mock",
      model: "mock-cossacks-commander",
      cached: false,
      latencyMs: Date.now() - startedAt,
      usage: { promptTokens: 0, candidatesTokens: 0, totalTokens: 0 },
      directive,
    };
  }

  try {
    const { url, headers } = await resolveVertexEndpointAndHeaders(cfg);
    const userPrompt = buildDecisionPrompt(snapshot, history);

    const generationConfig: Record<string, unknown> = {
      temperature: 0.3,
      maxOutputTokens: 1024,
      responseMimeType: "application/json",
      responseSchema: VERTEX_RESPONSE_SCHEMA,
    };

    if (cfg.model.includes("2.5") && typeof cfg.thinkingBudget === "number") {
      generationConfig.thinkingConfig = { thinkingBudget: cfg.thinkingBudget };
    }

    const requestBody = {
      systemInstruction: {
        role: "system",
        parts: [{ text: SYSTEM_INSTRUCTION }],
      },
      contents: [
        {
          role: "user",
          parts: [{ text: userPrompt }],
        },
      ],
      generationConfig,
    };

    const res = await fetchFn(url, {
      method: "POST",
      headers,
      body: JSON.stringify(requestBody),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!res.ok) {
      const errBody = await res.text();
      throw new Error(`Vertex AI HTTP ${res.status}: ${errBody.slice(0, 400)}`);
    }

    const data = (await res.json()) as GeminiApiResponse;
    const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!rawText) {
      throw new Error("Vertex AI response did not contain JSON text candidate.");
    }

    const parsed = JSON.parse(rawText) as unknown;
    const directive: AiDirective = sanitizeAiDirective(parsed);

    const promptTokens = data.usageMetadata?.promptTokenCount ?? 0;
    const candidatesTokens = data.usageMetadata?.candidatesTokenCount ?? 0;
    const totalTokens = data.usageMetadata?.totalTokenCount ?? promptTokens + candidatesTokens;

    return {
      ok: true,
      provider: "vertex",
      model: cfg.model,
      cached: false,
      latencyMs: Date.now() - startedAt,
      usage: { promptTokens, candidatesTokens, totalTokens },
      directive,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`[vertex-bridge] Falling back to heuristic directive: ${msg}`);
    return {
      ok: true,
      provider: "fallback",
      model: cfg.model,
      cached: false,
      latencyMs: Date.now() - startedAt,
      directive: buildFallbackDirective(snapshot),
    };
  }
}
