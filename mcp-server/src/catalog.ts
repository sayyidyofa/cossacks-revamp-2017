import nationsData from "./data/nations_catalog.json";

export interface NationCatalogEntry {
  id: string;
  displayName: string;
  ndsFile: string;
  suffix: string;
  aiDll: string;
  units: string[];
}

export const NATIONS_CATALOG: NationCatalogEntry[] = nationsData as NationCatalogEntry[];

export type UnitRole =
  | "peasant"
  | "pikeman"
  | "swordsman"
  | "musketeer"
  | "janissary"
  | "grenadier"
  | "officer"
  | "drummer"
  | "priest"
  | "light_cavalry"
  | "heavy_cavalry"
  | "horse_archer"
  | "cannon"
  | "mortar"
  | "howitzer"
  | "fishing_boat"
  | "ferry"
  | "galley"
  | "frigate"
  | "battleship"
  | "town_center"
  | "house"
  | "mill"
  | "storehouse"
  | "market"
  | "blacksmith"
  | "barracks"
  | "stable"
  | "artillery_depot"
  | "temple"
  | "academy"
  | "diplomatic_center"
  | "shipyard"
  | "tower";

const ROLE_PATTERNS: Record<UnitRole, RegExp[]> = {
  peasant: [/^Krestian/i, /^Kreposnoi/i, /^Peasant/i],
  pikeman: [/^Pikiner/i, /^Pik_/i, /pikiner/i],
  swordsman: [/^Pehota/i, /^Rundashir/i, /^Serdjuk/i, /^Gorec/i],
  musketeer: [/^Mushketer/i, /^Ianithar/i, /^Strelec/i, /^Serdjuk/i, /^Jeger/i],
  janissary: [/^Ianithar/i, /^Mushketer/i, /^Strelec/i],
  grenadier: [/^Grenader(?!=_DIP)/i, /^Grenader/i],
  officer: [/^Oficer/i, /^Officer/i, /^Getman/i],
  drummer: [/^Barabanshik/i],
  priest: [/^Mullan/i, /^Sveshenik/i, /^Pop/i, /^Padre/i],
  light_cavalry: [/^TurBed/i, /^Gusar/i, /^Dragun/i, /^Kozak_loshad/i, /^Reitar/i, /^Spah/i],
  heavy_cavalry: [/^Kirasir/i, /^Konni_Ricar/i, /^Vityaz/i, /^TurBed/i, /^Gusar/i],
  horse_archer: [/^Tatarin/i, /^Mameluk/i, /^Luchnik/i, /^TurBed/i, /^Kozak/i],
  cannon: [/^Pushka\(/i, /^Pushka_/i],
  mortar: [/^Mortira_b/i, /^Mortira\(/i],
  howitzer: [/^BGAUZ/i, /^Pushka_mnogostvolka/i, /^Pushka\(/i],
  fishing_boat: [/^Lodka/i],
  ferry: [/^PERES_KOR/i, /^Parom/i],
  galley: [/^GALERA/i, /^Shebeka/i],
  frigate: [/^Fregat/i, /^Shebeka/i, /^Yahta/i, /^GALERA/i],
  battleship: [/^Linkor/i, /^Fregat/i, /^GALERA/i],
  town_center: [/^Center/i, /^Ratusha/i],
  house: [/^Dom_/i, /^Hata/i],
  mill: [/^Melnica/i],
  storehouse: [/^Sclad/i, /^Sklad/i],
  market: [/^Rinok/i],
  blacksmith: [/^Kuzn/i],
  barracks: [/^Barack/i, /^Kazarma/i],
  stable: [/^Konushnia/i],
  artillery_depot: [/^Art_Depo/i, /^artileri_depo/i],
  temple: [/^Mechet/i, /^Kostel/i, /^Cerkov/i, /^Kirha/i],
  academy: [/^akademia/i, /^Minaret/i],
  diplomatic_center: [/^Diplomatic/i, /^Dip_korpus/i],
  shipyard: [/^Port\(/i],
  tower: [/^Bashnia/i],
};

const BUILDING_PREFIX_RE =
  /^(Center|Ratusha|Dom_|Hata|Melnica|Sclad|Sklad|Rinok|Kuzn|Barack|Kazarma|Konushnia|Art_Depo|artileri_depo|Mechet|Minaret|Kostel|Cerkov|Kirha|akademia|Diplomatic|Dip_korpus|Port\(|Bashnia|shahta|WALL_|FIELD)/i;

export function isBuildingMonsterId(monsterId: string): boolean {
  return BUILDING_PREFIX_RE.test(monsterId);
}

export function findNation(query: string): NationCatalogEntry | undefined {
  const q = query.trim().toUpperCase();
  const aliases: Record<string, string> = {
    OTTOMAN: "TURKISH",
    OTTOMANS: "TURKISH",
    TURKEY: "TURKISH",
    TU: "TURKISH",
    BYZANTINE: "VENECIA", // Historically modeled using Venice/European architecture & galleys in Cossacks
    VENICE: "VENECIA",
    VE: "VENECIA",
    ALGERIA: "ALGIR",
    ALGIERS: "ALGIR",
    PRUSSIA: "GERMAN",
    SAXONY: "SAKSINIA",
    SWEDEN: "SVEDEN",
    PORTUGAL: "PORTUGALIA",
    PIEDMONT: "PIEMONT",
    HUNGARY: "VENGRIA",
  };
  const target = aliases[q] ?? q;
  return NATIONS_CATALOG.find(
    (n) =>
      n.id.toUpperCase() === target ||
      n.displayName.toUpperCase() === target ||
      n.suffix.toUpperCase() === target,
  );
}

export function resolveMonsterId(nationQuery: string, roleOrMonsterId: string): string {
  // If user already supplied an explicit MonsterID like "Ianithar(TU)"
  if (roleOrMonsterId.includes("(") && roleOrMonsterId.includes(")")) {
    return roleOrMonsterId;
  }
  const nation = findNation(nationQuery);
  if (!nation) {
    throw new Error(
      `Unknown nation '${nationQuery}'. Available nations: ${NATIONS_CATALOG.map((n) => `${n.id} (${n.displayName})`).join(", ")}`,
    );
  }

  // Exact or substring match in nation's unit list
  const exact = nation.units.find((u) => u.toLowerCase() === roleOrMonsterId.toLowerCase());
  if (exact) return exact;

  const patterns = ROLE_PATTERNS[roleOrMonsterId as UnitRole];
  if (patterns) {
    for (const re of patterns) {
      const hit = nation.units.find((u) => re.test(u) && !/_DIP\(/i.test(u));
      if (hit) return hit;
    }
    for (const re of patterns) {
      const hit = nation.units.find((u) => re.test(u));
      if (hit) return hit;
    }
  }

  const sub = nation.units.find((u) => u.toLowerCase().includes(roleOrMonsterId.toLowerCase()));
  if (sub) return sub;

  throw new Error(
    `Could not resolve unit/building '${roleOrMonsterId}' for nation ${nation.id} (${nation.displayName}). Available: ${nation.units.join(", ")}`,
  );
}
