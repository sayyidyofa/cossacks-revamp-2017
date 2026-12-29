import { copyFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PLAYABLE_NATIONS, findPlayableNation } from "../shared/nations.ts";

interface CliArgs {
  action: "install" | "restore";
  gameDir: string;
  dllPath: string;
  nations: string[];
  enabledSlots: number[];
  fogOfWar: boolean;
  port: number;
  intervalMs: number;
  debugLog: boolean;
}

function printHelp(): void {
  console.log(`Usage:
  node scripts/install_skirmish.ts install --game-dir <path> [options]
  node scripts/install_skirmish.ts restore --game-dir <path>

Options:
  --game-dir <path>      Path to Cossacks: Back to War folder (or COSSACKS_GAME_DIR env)
  --dll <path>           Path to built VertexAI.dll (default: ./dist/VertexAI.dll)
  --nations <list>       Comma-separated nation IDs/suffixes (default: all 20 playable nations)
  --slots <list>         AI player slots 1..6 using Vertex AI (default: 1,2,3,4,5,6)
  --full-visibility      Disable fog-of-war filtering (default: fog-of-war enforced)
  --port <num>           Bridge localhost port (default: 4851)
  --interval-ms <num>    Decision interval in ms (default: 10000)
  --debug-log            Enable vertex-ai-dll.log in game folder`);
}

function parseCliArgs(argv: string[]): CliArgs {
  const actionRaw = argv[0];
  if (actionRaw !== "install" && actionRaw !== "restore") {
    printHelp();
    process.exit(actionRaw === "--help" || actionRaw === "-h" ? 0 : 1);
  }

  const here = dirname(fileURLToPath(import.meta.url));
  const rootDir = resolve(here, "..");

  let gameDir = process.env.COSSACKS_GAME_DIR || "";
  let dllPath = join(rootDir, "dist", "VertexAI.dll");
  let nationsArg = "";
  let slotsArg = "1,2,3,4,5,6";
  let fogOfWar = true;
  let port = 4851;
  let intervalMs = 10000;
  let debugLog = false;

  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--game-dir" && argv[i + 1]) gameDir = argv[++i];
    else if (a === "--dll" && argv[i + 1]) dllPath = argv[++i];
    else if (a === "--nations" && argv[i + 1]) nationsArg = argv[++i];
    else if (a === "--slots" && argv[i + 1]) slotsArg = argv[++i];
    else if (a === "--full-visibility") fogOfWar = false;
    else if (a === "--port" && argv[i + 1]) port = Number(argv[++i]);
    else if (a === "--interval-ms" && argv[i + 1]) intervalMs = Number(argv[++i]);
    else if (a === "--debug-log") debugLog = true;
    else if (a === "--help" || a === "-h") {
      printHelp();
      process.exit(0);
    }
  }

  if (!gameDir) {
    throw new Error("Missing --game-dir <path> (or COSSACKS_GAME_DIR env variable).");
  }

  const nations = nationsArg
    ? nationsArg.split(",").map((s) => s.trim()).filter(Boolean)
    : PLAYABLE_NATIONS.map((n) => n.id);

  const enabledSlots = slotsArg
    .split(",")
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isInteger(n) && n >= 1 && n <= 6);

  return {
    action: actionRaw,
    gameDir: resolve(gameDir),
    dllPath: resolve(dllPath),
    nations,
    enabledSlots,
    fogOfWar,
    port,
    intervalMs,
    debugLog,
  };
}

interface BackupManifest {
  installedAt: string;
  deployedDlls: string[];
  backedUpOriginals: string[];
}

function runInstall(args: CliArgs): void {
  if (!existsSync(args.gameDir)) {
    throw new Error(`Game directory does not exist: ${args.gameDir}`);
  }
  if (!existsSync(args.dllPath)) {
    throw new Error(`Built DLL not found at ${args.dllPath}. Run \`npm run build:dll\` first.`);
  }

  const aiDir = join(args.gameDir, "ai");
  const origDir = join(aiDir, "orig");
  const manifestPath = join(aiDir, ".vertex-ai-manifest.json");
  mkdirSync(aiDir, { recursive: true });
  mkdirSync(origDir, { recursive: true });

  const prevManifest: BackupManifest | null = existsSync(manifestPath)
    ? (JSON.parse(readFileSync(manifestPath, "utf8")) as BackupManifest)
    : null;
  const backedUpSet = new Set<string>(prevManifest?.backedUpOriginals ?? []);
  const deployedSet = new Set<string>(prevManifest?.deployedDlls ?? []);

  for (const nationQuery of args.nations) {
    const nation = findPlayableNation(nationQuery);
    if (!nation) {
      throw new Error(`Unknown nation '${nationQuery}'.`);
    }
    const dllName = nation.aiDll.split(/[\\/]/).pop();
    if (!dllName) continue;

    const targetPath = join(aiDir, dllName);
    const backupPath = join(origDir, dllName);

    // Back up pre-existing loose DLL only if we didn't deploy it ourselves
    if (existsSync(targetPath) && !deployedSet.has(dllName) && !existsSync(backupPath)) {
      copyFileSync(targetPath, backupPath);
      backedUpSet.add(dllName);
    }

    copyFileSync(args.dllPath, targetPath);
    deployedSet.add(dllName);
  }

  const configPath = join(args.gameDir, "vertex-ai.json");
  writeFileSync(
    configPath,
    JSON.stringify(
      {
        bridgeHost: "127.0.0.1",
        bridgePort: args.port,
        decisionIntervalMs: args.intervalMs,
        fogOfWar: args.fogOfWar,
        debugLog: args.debugLog,
        enabledSlots: args.enabledSlots,
        fallbackOriginalDir: "ai\\orig",
      },
      null,
      2,
    ),
    "utf8",
  );

  const manifest: BackupManifest = {
    installedAt: new Date().toISOString(),
    deployedDlls: [...deployedSet],
    backedUpOriginals: [...backedUpSet],
  };
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), "utf8");

  console.log(`Installed VertexAI.dll for ${deployedSet.size} nations in ${aiDir}`);
  console.log(`Wrote configuration to ${configPath}`);
  console.log(`Enabled AI slots: ${args.enabledSlots.join(", ")} | fogOfWar=${args.fogOfWar}`);
}

function runRestore(args: CliArgs): void {
  const aiDir = join(args.gameDir, "ai");
  const origDir = join(aiDir, "orig");
  const manifestPath = join(aiDir, ".vertex-ai-manifest.json");
  const configPath = join(args.gameDir, "vertex-ai.json");

  if (!existsSync(manifestPath)) {
    console.log("No Vertex AI install manifest found; nothing to restore.");
    return;
  }

  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as BackupManifest;
  const backedUp = new Set(manifest.backedUpOriginals);

  for (const dllName of manifest.deployedDlls) {
    const targetPath = join(aiDir, dllName);
    const backupPath = join(origDir, dllName);
    if (backedUp.has(dllName) && existsSync(backupPath)) {
      copyFileSync(backupPath, targetPath);
      unlinkSync(backupPath);
    } else if (existsSync(targetPath)) {
      unlinkSync(targetPath);
    }
  }

  if (existsSync(configPath)) unlinkSync(configPath);
  unlinkSync(manifestPath);
  console.log(`Restored original AI directory state in ${aiDir}`);
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.action === "install") runInstall(args);
  else runRestore(args);
}
