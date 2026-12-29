import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

interface RawNation {
  id: string;
  displayName: string;
  ndsFile: string;
  suffix: string;
  aiDll: string;
  units: string[];
}

const ROLE_ORDER = [
  "peasant",
  "town_center",
  "house",
  "mill",
  "storehouse",
  "mine",
  "wall",
  "form_unit",
  "blacksmith",
  "barracks17",
  "barracks18",
  "stable",
  "artillery_depot",
  "temple",
  "academy",
  "diplomatic_center",
  "market",
  "shipyard",
  "tower",
  "pikeman17",
  "pikeman18",
  "musketeer17",
  "musketeer18",
  "special_infantry",
  "grenadier",
  "officer",
  "drummer",
  "priest",
  "light_cavalry",
  "heavy_cavalry",
  "dragoon17",
  "dragoon18",
  "cannon",
  "mortar",
  "howitzer",
  "fishing_boat",
  "ferry",
  "galley",
  "frigate",
  "battleship",
] as const;

type RoleName = (typeof ROLE_ORDER)[number];

const ROLE_PATTERNS: Record<RoleName, RegExp[]> = {
  peasant: [/^Krestian/i, /^Kreposnoi/i, /^Kres_ukranian/i, /^Peasant/i],
  town_center: [/^Center/i, /^Europ\(/i, /^Russki_Center/i, /^VngCen/i, /^SwzCen/i],
  house: [/^Dom_/i, /^Euro_dom/i, /^ruskaia_izba/i, /^Ukrainska_hata/i, /^VngDom/i, /^SwzDom/i],
  mill: [/^Melnica/i],
  storehouse: [/^Sclad/i, /^Sklad/i],
  mine: [/^shahta\(/i],
  wall: [/^WALL_EV\(/i, /^WALL_TU\(/i, /^WALL_KR\(/i, /^WALL_UKR\(/i],
  form_unit: [/^Pikiner/i, /^Pik_rus/i, /^Pik_/i, /^Pehota/i, /^Kozak_pikiner/i, /^SwzAlb/i],
  blacksmith: [/^Kuzn/i, /^VngKuz/i, /^SwzKuz/i],
  barracks17: [/^Kazarma_evro\(/i, /^Kazarma_1_/i, /^Barack_Turki/i, /^Rus_Strel_Dom/i, /^Strelcovaia_Izba/i, /^VngK17/i, /^SwzK17/i, /^Kazarma\(/i],
  barracks18: [/^Kazarma\(/i, /^Kazarma_2_/i, /^Kazarma_BR\(/i, /^Kazarma_FR\(/i, /^Kazarma_SP\(/i, /^VngK18/i, /^SwzK18/i],
  stable: [/^Konushnia/i, /^konushnia/i, /^VngKon/i, /^SwzKon/i],
  artillery_depot: [/^artileri_depo/i, /^Art_Depo/i, /^VngArt/i, /^SwzArt/i],
  temple: [/^Cercov/i, /^Cerkov/i, /^Kostel/i, /^Mechet/i, /^NotrDam/i, /^VngHra/i, /^SwzHra/i],
  academy: [/^akademia/i, /^Minaret/i, /^VngAka/i, /^SwzAka/i],
  diplomatic_center: [/^Dip_korpus/i, /^Diplomatic/i, /^VngDip/i, /^SwzDip/i],
  market: [/^Rinok/i],
  shipyard: [/^Por[A-Za-z]*\(/i],
  tower: [/^Bashnia/i],
  pikeman17: [/^Pikiner_evro\(/i, /^Pikiner_polan\(/i, /^Pikiner_turki\(/i, /^Pik_rus\(/i, /^Kozak_pikiner\(/i, /^SwzAlb\(/i],
  pikeman18: [/^Pik_evro_rus\(/i, /^Pikiner_Shvec\(/i, /^TUrkey_pikiner\(/i],
  musketeer17: [/^Mushketer_ev\(/i, /^Mushketer_avstr\(/i, /^Mushketer_niderland\(/i, /^Mushketer_polsha\(/i, /^Strelec\(/i, /^Strelec_Spain\(/i, /^Ianithar\(/i, /^Strelec_Algir\(/i, /^Kozacki_Strelec\(/i, /^VngSer\(/i, /^SwzS15\(/i],
  musketeer18: [/^Mushketer\(/i, /^Mushketer_BA\(/i, /^Mushketer_DA\(/i, /^Mushketer_PR\(/i, /^Mushketer_sakson\(/i],
  special_infantry: [/^Rundashir_Avstria\(/i, /^Pandur_Avstria\(/i, /^Strelec_eng\(/i, /^Strelec_France\(/i, /^Pehota_turki\(/i, /^VngPnd\(/i, /^SwzMch\(/i, /^SwzEgr\(/i],
  grenadier: [/^Grenader/i],
  officer: [/^Officer_evro\(/i, /^Oficer_turki\(/i, /^Russki_Komandir\(/i, /^Getman\(/i, /^Oficer_rusevr2\(/i],
  drummer: [/^Barabanshik_ev1\(/i, /^Barabanshik_1\(/i, /^Barabanshik_Turki\(/i, /^Barabanshik\(/i],
  priest: [/^Sveshenik/i, /^Mullan/i],
  light_cavalry: [/^Gusar/i, /^TurBed\(/i, /^Tatarin\(/i, /^Kozak_loshad\(/i, /^VngKvl\(/i],
  heavy_cavalry: [/^Kirasir\(/i, /^Konni_Ricar\(/i, /^Kavalerist_avstrii\(/i, /^Poland_pikiner\(/i, /^Reitor_Polsha\(/i, /^Reitar_Shwec\(/i, /^Tiagoli_koval_rus\(/i, /^Mameluk\(/i, /^Kiracir_Sacson\(/i, /^Korolrv_Mus\(/i, /^VngKPnd\(/i],
  dragoon17: [/^Dragun\(/i, /^Dragun_France\(/i, /^Tiagoli_kozak\(/i],
  dragoon18: [/^Dragun_18\(/i, /^SwzKEgr\(/i],
  cannon: [/^Pushka\(/i],
  mortar: [/^Mortira\(/i],
  howitzer: [/^BGAUZ\(/i, /^Pushka_mnogostvolka\(/i],
  fishing_boat: [/^Lodka\(/i],
  ferry: [/^PERES_KOR\(/i],
  galley: [/^GALERA\(/i],
  frigate: [/^Fregat\(/i, /^Shebeka\(/i, /^Yahta/i],
  battleship: [/^Linkor\(/i, /^Victoria\(/i, /^FregatNEW\(/i],
};

function resolveRoles(units: string[]): Partial<Record<RoleName, string>> {
  const clean = units.filter((u) => !u.startsWith("//") && !/_DIP\(/i.test(u));
  const out: Partial<Record<RoleName, string>> = {};
  for (const role of ROLE_ORDER) {
    for (const re of ROLE_PATTERNS[role]) {
      const hit = clean.find((u) => re.test(u));
      if (hit) {
        out[role] = hit;
        break;
      }
    }
  }
  return out;
}

const here = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(here, "..");
const repoRoot = resolve(rootDir, "..");
const catalogPath = join(repoRoot, "mcp-server", "src", "data", "nations_catalog.json");

const rawNations = JSON.parse(readFileSync(catalogPath, "utf8")) as RawNation[];
// First 20 entries are the playable skirmish nations
const playable = rawNations.slice(0, 20).map((n) => ({
  id: n.id,
  displayName: n.displayName,
  suffix: n.suffix,
  aiDll: n.aiDll.replace(/\\\\/g, "\\"),
  roles: resolveRoles(n.units),
  allUnits: n.units.filter((u) => !u.startsWith("//")),
}));

// Emit shared/nations.ts
const nationsTs = `// Auto-generated by scripts/generate_catalog.ts from mcp-server/src/data/nations_catalog.json
import type { NationRoleMap } from "./protocol.ts";

export const PLAYABLE_NATIONS: NationRoleMap[] = ${JSON.stringify(playable, null, 2)};

export function findPlayableNation(idOrSuffix: string): NationRoleMap | undefined {
  const q = idOrSuffix.trim().toUpperCase();
  return PLAYABLE_NATIONS.find(
    (n) => n.id.toUpperCase() === q || n.suffix.toUpperCase() === q || n.displayName.toUpperCase() === q,
  );
}
`;
writeFileSync(join(rootDir, "shared", "nations.ts"), nationsTs, "utf8");

// Emit dll/nation_catalog.h
const cEscape = (s: string | undefined): string =>
  s ? `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"` : "nullptr";

const headerLines: string[] = [
  "// Auto-generated by scripts/generate_catalog.ts — DO NOT EDIT MANUALLY",
  "#ifndef VERTEX_NATION_CATALOG_H",
  "#define VERTEX_NATION_CATALOG_H",
  "",
  `enum VertexRoleIndex {`,
  ...ROLE_ORDER.map((r, i) => `  ROLE_${r.toUpperCase()} = ${i},`),
  `  ROLE_COUNT = ${ROLE_ORDER.length}`,
  `};`,
  "",
  `static const char* VERTEX_ROLE_NAMES[ROLE_COUNT] = {`,
  ...ROLE_ORDER.map((r) => `  "${r}",`),
  `};`,
  "",
  `struct NationCatalogEntry {`,
  `  const char* id;`,
  `  const char* displayName;`,
  `  const char* suffix;`,
  `  const char* dllName;`,
  `  const char* roles[ROLE_COUNT];`,
  `};`,
  "",
  `static const int PLAYABLE_NATION_COUNT = ${playable.length};`,
  `static const NationCatalogEntry PLAYABLE_NATIONS[PLAYABLE_NATION_COUNT] = {`,
];

for (const n of playable) {
  const dllBase = n.aiDll.split(/[\\/]/).pop() ?? `${n.id}.dll`;
  headerLines.push(`  {`);
  headerLines.push(`    ${cEscape(n.id)},`);
  headerLines.push(`    ${cEscape(n.displayName)},`);
  headerLines.push(`    ${cEscape(n.suffix)},`);
  headerLines.push(`    ${cEscape(dllBase)},`);
  headerLines.push(`    {`);
  for (const role of ROLE_ORDER) {
    headerLines.push(`      ${cEscape(n.roles[role])}, // ${role}`);
  }
  headerLines.push(`    }`);
  headerLines.push(`  },`);
}

headerLines.push(`};`, ``, `#endif // VERTEX_NATION_CATALOG_H`, ``);

writeFileSync(join(rootDir, "dll", "nation_catalog.h"), headerLines.join("\n"), "utf8");

console.log(`Generated shared/nations.ts and dll/nation_catalog.h for ${playable.length} nations.`);
for (const n of playable) {
  const coreMissing = (["peasant", "town_center", "house", "mill", "storehouse", "mine", "wall", "form_unit"] as const).filter(
    (r) => !n.roles[r],
  );
  if (coreMissing.length > 0) {
    console.warn(`WARN ${n.id}: missing core roles: ${coreMissing.join(", ")}`);
  }
}
