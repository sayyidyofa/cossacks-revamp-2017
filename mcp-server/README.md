# Cossacks: Back to War — Campaign & Scenario Studio MCP Server (`Bun` + `bun:ffi`)

A **Bun + TypeScript + `bun:ffi`** Model Context Protocol (`MCP`) server that empowers generative AI clients (Claude Desktop, Cursor, JetBrains Junie / AI Assistant, Windsurf, etc.) to design, visually inspect, compile, and package complete **Cossacks: Back to War** campaigns from natural-language prompts.

## Architecture Highlights

1. **Native C++ Engine Core via `bun:ffi` (`native/cossacks_ffi.cpp` + `src/ffi.ts`)**
   - Automatically compiled on first launch (`libcossacks_ffi.so` / `.dylib` / `.dll`) and bound via `bun:ffi` (`dlopen`).
   - **GSC Archive Hash & Cipher**: Exact match to `Arc/isiMasks.cpp` & `GSCarch.cpp` (`0x78CD` cipher + 16-dword big-endian filename hash) for reading `all.gsc` / `resources.gsc`.
   - **3D Terrain & Water Sculptor**: Multi-octave fBm heightmaps (`THMap`), biome tile texturing (`TexMap`), and navigable sea depth (`WaterDeep`) with presets including `strait_bosphorus` (Golden Horn, Bosphorus, Sea of Marmara), `coastal_bay`, `river_crossing`, `mountain_pass`, `islands`, and `land_plains`.
   - **AI & Pathfinding Topology (`TOP1` & `TOPW`)**: Native C++ Voronoi area tessellation + shortest-path `MotionLinks` / `LinksDist` solver matching `TopoGraf.cpp` (`85`-byte packed `Area` structs).
   - **Palette Quantizer & `.rlc` Sprite Encoder**: Quantizes external PNG/BMP artwork (or procedural heraldic banners) to Cossacks' 256-color `agew_1.pal` palette with Floyd–Steinberg dithering and encodes native scanline RLE `.rlc` sprite sheets loaded by `#BRIEFING` and `#PAGE` parchment popups—requiring **zero binary patches** to the Steam or `1.42` executable.
   - **Tactical Map Renderer**: Renders hill-shaded top-down RGBA/PNG previews showing water depth, terrain elevation, forests/stones/mines, `WAL2` walls, player settlements/armies, and `ActiveZone` rings so multimodal LLMs can visually inspect and iterate on maps.

2. **32-bit Windows PE Scenario `.dll` Compiler & Static Validator (`src/compiler.ts` + `sdk/ScenarioAPI.h`)**
   - Includes all **181** `extern "C"` scenario scripting functions exported by `dmcr.exe` (`sdk/ScenarioAPI.h` & `sdk/dmcr.def`).
   - Statically cross-checks every `RegisterUnits`, `RegisterZone`, `ShowPage`, and `DisableMission`/`EnableMission` call in C++ against the `.m3d` map and `.txt` lore file before compiling a 32-bit `Mission.dll` (`i686-w64-mingw32-g++`).

3. **Loose-File Game Override & Steam Integration (`src/gsc.ts` + `src/campaign.ts`)**
   - Because `CGSCset::gOpenFile` checks loose files on disk before `.gsc` archives, generated campaigns drop straight into your *Cossacks: Back to War* folder (`COSSACKS_GAME_DIR` or Steam `AppID 4850`) and merge non-destructively with existing `Missions\Campaigns.txt` and `Missions\Missions.txt`.

---

## Prerequisites

- **Bun** `>= 1.1`
- **C++17 host compiler** (`g++` or `clang++` on Linux/macOS; MinGW `g++` or MSVC `cl` on Windows) for the `bun:ffi` shared library
- **32-bit MinGW cross-compiler** (`g++-mingw-w64-i686` and `binutils-mingw-w64-i686` on Ubuntu/Debian; `mingw-w64` via Homebrew on macOS; or `i686-w64-mingw32-g++` via MSYS2 on Windows) to compile mission `.dll` scripts

```bash
cd mcp-server
bun install
bun test
```

---

## Quick Demo: Generate Sultan Mehmed II's Ottoman Campaign

```bash
cd mcp-server
bun run example:mehmed ./dist-example-campaign
```

This generates a complete 2-mission Ottoman campaign (**"Mehmed II: Sword of the Strait"** — *1. Rumeli Hisari 1452* and *2. The Fall of Constantinople 1453*) including `.m3d` maps, `preview.png` renders, `.rlc` parchment artwork, `#BRIEFING`/`#PAGE` lore scrolls, compiled 32-bit `Mission.dll`s, and `Missions\Campaigns.txt` + `Missions\Missions.txt`. Copy the contents of `./dist-example-campaign` into your *Cossacks: Back to War* installation directory to play!

---

## Connecting to Your MCP Client

Add to your MCP configuration (`claude_desktop_config.json`, `.cursor/mcp.json`, or Junie MCP config):

```json
{
  "mcpServers": {
    "cossacks-campaign-studio": {
      "command": "bun",
      "args": ["run", "/absolute/path/to/cossacks-revamp-2017/mcp-server/src/index.ts"],
      "env": {
        "COSSACKS_GAME_DIR": "/optional/path/to/Steam/steamapps/common/Cossacks Back to War"
      }
    }
  }
}
```

### Pulling Your Steam Copy via `steamcmd` (Optional)

If you want to pull *Cossacks: Back to War* (`AppID 4850`) on Linux/Windows via `steamcmd`:
1. Set `export STEAM_PASSWORD="..."` in your shell environment (never paste passwords into source files) and invoke the `pull_game_via_steamcmd` tool, **or** run interactively in your terminal so Steam Guard 2FA prompts cleanly:
   ```bash
   steamcmd +@sSteamCmdForcePlatformType windows +force_install_dir ~/cossacks-btw +login <your_steam_user> +app_update 4850 validate +quit
   ```
2. Point `COSSACKS_GAME_DIR=~/cossacks-btw` in the MCP server env (and optionally drop the `1.42` `dmcr.exe` on top for modern resolution/windowed/CPU fixes).

---

## Exposed MCP Tools, Resources & Prompts

- **Tools**:
  - `list_nations_and_units` — Query all 23 nations (`TURKISH`, `VENECIA`, `AUSTRIA`, `RUSSIA`, `UKRAINE`, `ALGIR`, etc.) and resolve semantic roles (`janissary`, `cannon`, `mortar`, `galley`, `town_center`) to exact `MonsterID`s.
  - `inspect_game_directory` — Inspect local/Steam game folders and search/extract `.gsc` archive entries via `bun:ffi`.
  - `pull_game_via_steamcmd` — Download Steam `AppID 4850` (Windows depot) via `steamcmd`.
  - `create_or_edit_map` — Generate or edit `.m3d` maps (terrain presets, elevation/water sculpting, towns, fortress walls, armies, `ActiveZone`s, `ActiveGroup`s) and return an inline `image/png` tactical preview.
  - `inspect_or_render_map` — Parse any `.m3d` map and render a hill-shaded PNG preview.
  - `compile_lore_artwork` — Convert PNG/BMP illustrations (e.g., from image generation models) or procedural themes into native `.rlc` sprite sheets.
  - `write_mission_lore` — Author `#BRIEFING` (with dynamic `{B}` / `{C}~...~` objective slots) and `#PAGE_...` lore popups.
  - `compile_scenario_dll` — Cross-validate C++ `ProcessScenary()` against `.m3d` + `.txt` and compile a 32-bit Windows `Mission.dll`.
  - `package_campaign` — Register campaigns (`Missions\Campaigns.txt` + `Missions\Missions.txt` + `SingleMiss.txt`) or Historical Wars (`History_battl\Wars.txt` + `Battles.txt`).
- **Resources**:
  - `cossacks://sdk/scenario-api` (`ScenarioAPI.h`)
  - `cossacks://guide/campaign-architecture`
- **Prompt**:
  - `design-historical-campaign`
