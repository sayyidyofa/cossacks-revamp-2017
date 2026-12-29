import { createSign } from "node:crypto";
import { execSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

export interface VertexAuthConfig {
  provider: "vertex" | "mock";
  projectId: string;
  location: string;
  model: string;
  apiKey?: string;
  accessToken?: string;
  credentialsPath?: string;
  thinkingBudget?: number;
}

interface CachedToken {
  token: string;
  expiresAtMs: number;
}

interface ServiceAccountJson {
  client_email: string;
  private_key: string;
  project_id?: string;
  token_uri?: string;
}

let cachedToken: CachedToken | null = null;
let cachedGcloudProject: string | null = null;

function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

function readServiceAccount(path: string): ServiceAccountJson {
  const raw = readFileSync(path, "utf8");
  const parsed = JSON.parse(raw) as ServiceAccountJson;
  if (!parsed.client_email || !parsed.private_key) {
    throw new Error(`Invalid Google service account JSON at ${path}`);
  }
  return parsed;
}

async function exchangeServiceAccountJwt(sa: ServiceAccountJson): Promise<CachedToken> {
  const nowSec = Math.floor(Date.now() / 1000);
  const tokenUri = sa.token_uri || "https://oauth2.googleapis.com/token";
  const header = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claimSet = base64UrlEncode(
    JSON.stringify({
      iss: sa.client_email,
      scope: "https://www.googleapis.com/auth/cloud-platform",
      aud: tokenUri,
      iat: nowSec,
      exp: nowSec + 3600,
    }),
  );
  const unsigned = `${header}.${claimSet}`;
  const signer = createSign("RSA-SHA256");
  signer.update(unsigned);
  signer.end();
  const signature = base64UrlEncode(signer.sign(sa.private_key));
  const assertion = `${unsigned}.${signature}`;

  const body = new URLSearchParams({
    grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
    assertion,
  });

  const res = await fetch(tokenUri, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`OAuth2 token exchange failed (${res.status}): ${errText}`);
  }
  const json = (await res.json()) as { access_token: string; expires_in?: number };
  const ttlSec = typeof json.expires_in === "number" ? json.expires_in : 3600;
  return {
    token: json.access_token,
    expiresAtMs: Date.now() + Math.max(60, ttlSec - 60) * 1000,
  };
}

function tryGcloudProject(): string {
  if (cachedGcloudProject !== null) return cachedGcloudProject;
  try {
    const out = execSync("gcloud config get-value project 2>/dev/null", {
      encoding: "utf8",
      timeout: 3000,
    }).trim();
    cachedGcloudProject = out && out !== "(unset)" ? out : "";
  } catch {
    cachedGcloudProject = "";
  }
  return cachedGcloudProject;
}

function tryGcloudAccessToken(): string | null {
  const cmds = [
    "gcloud auth application-default print-access-token 2>/dev/null",
    "gcloud auth print-access-token 2>/dev/null",
  ];
  for (const cmd of cmds) {
    try {
      const tok = execSync(cmd, { encoding: "utf8", timeout: 4000 }).trim();
      if (tok && tok.startsWith("ya29.")) return tok;
      if (tok && tok.length > 20) return tok;
    } catch {
      // Try next gcloud auth source
    }
  }
  return null;
}

export function loadVertexAuthConfig(env: NodeJS.ProcessEnv = process.env): VertexAuthConfig {
  const rawProvider = (env.VERTEX_PROVIDER || "").trim().toLowerCase();
  const provider: "vertex" | "mock" = rawProvider === "mock" ? "mock" : "vertex";

  const credentialsPath = env.GOOGLE_APPLICATION_CREDENTIALS?.trim() || undefined;
  let projectId =
    env.GOOGLE_CLOUD_PROJECT?.trim() ||
    env.VERTEX_PROJECT_ID?.trim() ||
    env.GCLOUD_PROJECT?.trim() ||
    "";

  if (!projectId && credentialsPath && existsSync(credentialsPath)) {
    try {
      const sa = readServiceAccount(credentialsPath);
      if (sa.project_id) projectId = sa.project_id;
    } catch {
      // Will surface during auth resolution
    }
  }

  if (!projectId && provider === "vertex" && !env.VERTEX_API_KEY) {
    projectId = tryGcloudProject();
  }

  const thinkingRaw = env.VERTEX_THINKING_BUDGET?.trim();
  const thinkingBudget =
    thinkingRaw !== undefined && thinkingRaw !== "" && Number.isFinite(Number(thinkingRaw))
      ? Math.max(0, Math.round(Number(thinkingRaw)))
      : 0;

  return {
    provider,
    projectId,
    location: env.GOOGLE_CLOUD_LOCATION?.trim() || env.VERTEX_LOCATION?.trim() || "us-central1",
    model: env.VERTEX_AI_MODEL?.trim() || "gemini-2.5-flash",
    apiKey: env.VERTEX_API_KEY?.trim() || env.GOOGLE_API_KEY?.trim() || undefined,
    accessToken: env.VERTEX_ACCESS_TOKEN?.trim() || undefined,
    credentialsPath,
    thinkingBudget,
  };
}

export async function resolveVertexEndpointAndHeaders(config: VertexAuthConfig): Promise<{
  url: string;
  headers: Record<string, string>;
}> {
  if (config.apiKey) {
    const url = `https://aiplatform.googleapis.com/v1/publishers/google/models/${encodeURIComponent(
      config.model,
    )}:generateContent?key=${encodeURIComponent(config.apiKey)}`;
    return {
      url,
      headers: { "Content-Type": "application/json" },
    };
  }

  if (!config.projectId) {
    throw new Error(
      "Missing GOOGLE_CLOUD_PROJECT (or VERTEX_API_KEY). Set GOOGLE_CLOUD_PROJECT or run `gcloud config set project <id>`.",
    );
  }

  let bearer = config.accessToken;
  if (!bearer) {
    if (cachedToken && Date.now() < cachedToken.expiresAtMs) {
      bearer = cachedToken.token;
    } else if (config.credentialsPath && existsSync(config.credentialsPath)) {
      const sa = readServiceAccount(config.credentialsPath);
      cachedToken = await exchangeServiceAccountJwt(sa);
      bearer = cachedToken.token;
    } else {
      const gcloudTok = tryGcloudAccessToken();
      if (gcloudTok) {
        cachedToken = {
          token: gcloudTok,
          expiresAtMs: Date.now() + 40 * 60 * 1000,
        };
        bearer = gcloudTok;
      }
    }
  }

  if (!bearer) {
    throw new Error(
      "Could not obtain Vertex AI credentials. Set VERTEX_API_KEY, GOOGLE_APPLICATION_CREDENTIALS, VERTEX_ACCESS_TOKEN, or run `gcloud auth application-default login`.",
    );
  }

  const host =
    config.location === "global"
      ? "aiplatform.googleapis.com"
      : `${config.location}-aiplatform.googleapis.com`;
  const url = `https://${host}/v1/projects/${encodeURIComponent(
    config.projectId,
  )}/locations/${encodeURIComponent(config.location)}/publishers/google/models/${encodeURIComponent(
    config.model,
  )}:generateContent`;

  return {
    url,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${bearer}`,
    },
  };
}

export function clearAuthCacheForTests(): void {
  cachedToken = null;
  cachedGcloudProject = null;
}
