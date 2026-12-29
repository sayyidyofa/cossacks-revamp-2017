# Vertex AI (Gemini) Skirmish Opponent for Cossacks: Back to War

Play against Google Cloud Vertex AI (Gemini) in singleplayer skirmish **without modifying `dmcr.exe`**.

## Architecture

1. **`dll/VertexAI.dll`** (32-bit Windows PE DLL):
   - Drop-in replacement for `ai\<Nation>.dll` loaded natively by `dmcr.exe` (`LoadAIFromDLL` -> `InitAI` / `ProcessAI`).
   - Runs a non-blocking Win32 background thread (`WinHTTP`) calling `http://127.0.0.1:4851/decide` so game simulation never stalls.
   - Enforces **fair-play Fog-of-War** by scanning enemy clusters strictly within friendly unit/tower sight radii (unlocking full-map scouting if the 18th-century Balloon upgrade is researched).
   - Executes Gemini's strategic directives (`TryUnit`, `TryUpgrade`, `SetPDistribution`, `AI_Torg`, `SetAIProperty`, `SelSendTo`, `SelSendAndKill`, `Patrol`) on top of Cossacks' native `City` micro.

2. **`bridge/server.ts`** (Node `>= 22` / Bun local HTTP server):
   - Listens on `http://127.0.0.1:4851` and calls Vertex AI `generateContent` with strict JSON `responseSchema`.
   - Defaults to `gemini-2.5-flash` every 10 seconds (~6 requests/minute, low credit usage) and caches decisions between intervals unless base attack or peacetime end triggers an immediate re-plan.

---

## Prerequisites

- **Node.js `>= 22`** (tested on Node `v26.13.1`) or **Bun `>= 1.1`**
- **32-bit Windows C++ compiler** to build `VertexAI.dll`:
  - Ubuntu/Debian: `sudo apt install g++-mingw-w64-i686 binutils-mingw-w64-i686`
  - Windows: Visual Studio **x86 Native Tools Command Prompt** (`cl.exe` + `lib.exe`), or MSYS2 MINGW32
  - macOS: `brew install mingw-w64`
- **Google Cloud Vertex AI credentials** (any one of):
  - Application Default Credentials (`gcloud auth application-default login` + `GOOGLE_CLOUD_PROJECT=<your-project-id>`), **or**
  - Service account JSON (`GOOGLE_APPLICATION_CREDENTIALS=/path/to/sa.json`), **or**
  - Vertex AI Express API key (`VERTEX_API_KEY=...`)

---

## Quick Start

### 1. Build `VertexAI.dll`

```bash
cd vertex-ai-skirmish
npm run build:dll
```

This compiles `dist/VertexAI.dll` (32-bit `pei-i386`) linked against `../mcp-server/sdk/dmcr.def` and verifies `InitAI` and `ProcessAI` exports.

### 2. Install into Your Cossacks: Back to War Folder

```bash
node scripts/install_skirmish.ts install --game-dir "/path/to/Cossacks Back to War"
```

- Any pre-existing `ai/*.dll` files are backed up to `ai/orig/`.
- Writes `vertex-ai.json` in your game directory (configurable slots, port, interval, fog-of-war).
- To revert cleanly at any time:

```bash
node scripts/install_skirmish.ts restore --game-dir "/path/to/Cossacks Back to War"
```

### 3. Start the Vertex AI Bridge & Launch a Skirmish

```bash
export GOOGLE_CLOUD_PROJECT="your-gcp-project-id"
export GOOGLE_CLOUD_LOCATION="us-central1"
export VERTEX_AI_MODEL="gemini-2.5-flash"

cd vertex-ai-skirmish
npm run bridge
```

(To test locally without spending credits, run `npm run bridge:mock`.)

Then launch **Cossacks: Back to War**, start **Single Player -> Random Map / Skirmish**, add 1 or more computer opponents, and watch the bridge console log Gemini's live build orders, economy splits, and tactical decisions.

---

## Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `VERTEX_PROVIDER` | `vertex` | `vertex` (live Vertex AI) or `mock` (offline heuristic responder) |
| `GOOGLE_CLOUD_PROJECT` | from `gcloud` / SA JSON | Google Cloud project ID |
| `GOOGLE_CLOUD_LOCATION` | `us-central1` | Vertex AI region (or `global`) |
| `VERTEX_AI_MODEL` | `gemini-2.5-flash` | Gemini model ID (`gemini-2.5-flash`, `gemini-2.5-pro`, etc.) |
| `VERTEX_API_KEY` | unset | Optional Vertex AI Express API key instead of OAuth/ADC |
| `GOOGLE_APPLICATION_CREDENTIALS` | unset | Optional service account JSON path |
| `VERTEX_THINKING_BUDGET` | `0` | Gemini 2.5 thinking token budget (`0` = fastest/lowest latency) |
| `VERTEX_DECISION_INTERVAL_MS` | `10000` | Minimum interval between Vertex AI calls per AI slot |
| `VERTEX_BRIDGE_PORT` | `4851` | Localhost bridge port (must match `vertex-ai.json`) |
