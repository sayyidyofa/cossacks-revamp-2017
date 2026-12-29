import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  buildTopologyFFI,
  generateTerrainFFI,
  quantizePreview292x190FFI,
  renderMapRgbaFFI,
  sculptElevationFFI,
  type TerrainPreset,
} from "./ffi";
import { isBuildingMonsterId, resolveMonsterId } from "./catalog";
import { encodePngRgba, loadPalette768 } from "./image";

export type MapSizeName = "normal" | "large" | "huge";

export const MAP_SIZE_TO_ADDSH: Record<MapSizeName, 1 | 2 | 3> = {
  normal: 1, // 15360 x 15360 world pixels (480x480 cells)
  large: 2,  // 30720 x 30720 world pixels (960x960 cells)
  huge: 3,   // 61440 x 61440 world pixels (1920x1920 cells)
};

export interface MapDimensions {
  addsh: 1 | 2 | 3;
  msx: number;
  msy: number;
  worldPx: number;
  maxSector: number;
  maxTH: number;
  vertInLine: number;
  maxPointIndex: number;
  waterLx: number;
  waterLy: number;
  topLx: number;
  topLy: number;
  rivNx: number;
}

export function getMapDimensions(addsh: 1 | 2 | 3): MapDimensions {
  const msx = 240 << addsh;
  const msy = 240 << addsh;
  const maxSector = 128 << addsh;
  const maxTH = maxSector * 2;
  const vertInLine = maxTH + 1;
  return {
    addsh,
    msx,
    msy,
    worldPx: (480 << (addsh - 1)) * 32,
    maxSector,
    maxTH,
    vertInLine,
    maxPointIndex: vertInLine * maxTH,
    waterLx: msx + 2,
    waterLy: msy + 2,
    topLx: 128 << addsh,
    topLy: 128 << addsh,
    rivNx: 64 << addsh,
  };
}

export interface MapSprite {
  category: "AG" | "ST" | "HO" | "CO"; // AG=Trees, ST=Stones, HO=Holes/Mines, CO=Complex
  x: number;
  y: number;
  sgIndex: number;
}

export interface MapUnit {
  player: number; // 0..7
  monsterId: string; // max 32 chars + NUL
  x: number; // world pixel X (serialized as RealX = x << 4)
  y: number; // world pixel Y (serialized as RealY = y << 4)
  realX?: number; // exact subpixel coordinate if loaded from existing .m3d
  realY?: number;
  life?: number;
  stage?: number;
  wallX?: number;
  wallY?: number;
  direction?: number; // 0..255
  standGround?: boolean;
  noSearchVictim?: boolean;
}

export interface WallCellRecord {
  x: number; // 64px cell coordinate
  y: number;
  type: number; // 3=stone, 2=wood
  player: number;
  stage: number;
  maxStage: number;
  health: number;
  maxHealth: number;
  sprite: number;
  sprBase: number;
  clusterIndex: number;
  visible: number;
  gateIndex: number;
  locks: number;
  dirMask: number;
  oIndex: number;
}

export interface WallClusterRecord {
  type: number;
  nmIndex: number;
  cells: WallCellRecord[];
}

export interface ActiveZoneRecord {
  name: string;
  x: number;
  y: number;
  radius: number;
  dir?: number;
}

export interface ActiveGroupRecord {
  name: string;
  unitCoords: Array<{ realX: number; realY: number }>;
  visible?: boolean;
}

export interface PlayerResources {
  wood: number;
  gold: number;
  stone: number;
  food: number;
  iron: number;
  coal: number;
}

function writeChunk(tagAscii4: string, payload: Uint8Array): Buffer {
  // Note: Save3DMap writes size = payload.length + 4 (counts size word, excludes 4B tag)
  const buf = Buffer.allocUnsafe(8 + payload.byteLength);
  buf.write(tagAscii4, 0, 4, "ascii");
  buf.writeInt32LE(payload.byteLength + 4, 4);
  Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength).copy(buf, 8);
  return buf;
}

/**
 * Full binary `.m3d` Map Reader, Procedural Generator & Tactical Editor
 * matching `src/Main executable/SaveNewMap.cpp` byte-for-byte.
 */
export class CossacksMap {
  readonly dims: MapDimensions;
  readonly thMap: Int16Array;
  readonly texMap: Uint8Array;
  readonly sectMap: Uint8Array;
  readonly waterDeep: Uint8Array;
  readonly waterBright: Uint8Array;
  readonly rivDir: Uint8Array;
  readonly rivVol: Uint8Array;
  readonly resources: Int32Array; // 8 players x 8 slots (64 int32s)

  sprites: MapSprite[] = [];
  units: MapUnit[] = [];
  wallClusters: WallClusterRecord[] = [];
  zones: ActiveZoneRecord[] = [];
  groups: ActiveGroupRecord[] = [];
  scenarioDllPath = "";
  aiParams: [number, number, number] = [1, 1, 0];
  seed = 1453;

  constructor(addsh: 1 | 2 | 3) {
    this.dims = getMapDimensions(addsh);
    this.thMap = new Int16Array(this.dims.maxPointIndex);
    this.texMap = new Uint8Array(this.dims.maxPointIndex);
    this.sectMap = new Uint8Array(this.dims.maxSector * this.dims.maxTH * 6);
    this.waterDeep = new Uint8Array(this.dims.waterLx * this.dims.waterLy);
    this.waterBright = new Uint8Array(this.dims.waterLx * this.dims.waterLy);
    this.rivDir = new Uint8Array(this.dims.rivNx * this.dims.rivNx);
    this.rivVol = new Uint8Array(this.dims.rivNx * this.dims.rivNx);
    this.resources = new Int32Array(64);
    // Sensible default starting resources (5000 each)
    for (let p = 0; p < 8; p++) {
      for (let r = 0; r < 6; r++) {
        this.resources[p * 8 + r] = 5000;
      }
    }
  }

  static create(options: {
    size?: MapSizeName;
    addsh?: 1 | 2 | 3;
    preset?: TerrainPreset;
    seed?: number;
    roughness?: number;
    scenarioDll?: string;
  } = {}): CossacksMap {
    const addsh = options.addsh ?? MAP_SIZE_TO_ADDSH[options.size ?? "normal"];
    const map = new CossacksMap(addsh);
    map.seed = options.seed ?? 1453;
    if (options.scenarioDll) {
      map.scenarioDllPath = options.scenarioDll;
    }
    generateTerrainFFI({
      addsh,
      seed: map.seed,
      preset: options.preset ?? "land_plains",
      roughness: options.roughness ?? 1.0,
      thMap: map.thMap,
      texMap: map.texMap,
      waterDeep: map.waterDeep,
      waterBright: map.waterBright,
    });
    return map;
  }

  static fromFile(filePath: string): CossacksMap {
    return CossacksMap.fromBuffer(readFileSync(filePath));
  }

  static fromBuffer(buf: Buffer): CossacksMap {
    if (buf.length < 16) {
      throw new Error(`Invalid .m3d file: too short (${buf.length} bytes)`);
    }
    // Header: 'PMD3' + ADDSH - 1 -> bytes "3DMP", "4DMP", "5DMP"
    const firstChar = buf[0]!;
    const sigRest = buf.subarray(1, 4).toString("ascii");
    const addsh = (firstChar - 0x33 + 1) as 1 | 2 | 3;
    if (sigRest !== "DMP" || addsh < 1 || addsh > 3) {
      throw new Error(`Invalid .m3d header magic: ${JSON.stringify(buf.subarray(0, 4).toString("ascii"))}`);
    }

    const map = new CossacksMap(addsh);
    let pos = 12;

    while (pos + 4 <= buf.length) {
      const tag = buf.subarray(pos, pos + 4).toString("ascii");
      if (tag === "ENDM") break;
      if (pos + 8 > buf.length) break;
      const sz = buf.readInt32LE(pos + 4);
      const p = pos + 8;

      if (tag === "SURF") {
        const bytes = map.dims.maxPointIndex * 2;
        const src = buf.subarray(p, p + bytes);
        new Uint8Array(map.thMap.buffer).set(src);
      } else if (tag === "TILE") {
        map.texMap.set(buf.subarray(p, p + map.dims.maxPointIndex));
      } else if (tag === "SECT") {
        const len = Math.min(map.sectMap.byteLength, Math.max(0, sz - 4));
        map.sectMap.set(buf.subarray(p, p + len));
      } else if (tag === "TREE") {
        const ns = buf.readInt32LE(p);
        map.sprites = [];
        for (let i = 0; i < ns; i++) {
          const r = p + 4 + i * 12;
          const cat = buf.subarray(r, r + 2).toString("ascii") as MapSprite["category"];
          const x = buf.readInt32LE(r + 2);
          const y = buf.readInt32LE(r + 6);
          const sgIndex = buf.readUInt16LE(r + 10);
          map.sprites.push({ category: cat, x, y, sgIndex });
        }
      } else if (tag === "UNI3") {
        const nu = buf.readInt32LE(p);
        map.units = [];
        for (let i = 0; i < nu; i++) {
          const r = p + 4 + i * 54;
          const player = buf.readUInt8(r);
          const realX = buf.readInt32LE(r + 3);
          const realY = buf.readInt32LE(r + 7);
          const life = buf.readUInt16LE(r + 11);
          const stage = buf.readUInt16LE(r + 13);
          const wallX = buf.readInt16LE(r + 15);
          const wallY = buf.readInt16LE(r + 17);
          const direction = buf.readUInt8(r + 19);
          const opt = buf.readUInt8(r + 20);
          const rawId = buf.subarray(r + 21, r + 54);
          const z = rawId.indexOf(0);
          const monsterId = rawId.subarray(0, z === -1 ? 33 : z).toString("latin1");
          map.units.push({
            player,
            monsterId,
            x: realX >> 4,
            y: realY >> 4,
            realX,
            realY,
            life,
            stage,
            wallX,
            wallY,
            direction,
            standGround: (opt & 1) !== 0,
            noSearchVictim: (opt & 2) !== 0,
          });
        }
      } else if (tag === "WAL2") {
        const nc = buf.readInt32LE(p);
        map.wallClusters = [];
        let cur = p + 4;
        for (let i = 0; i < nc; i++) {
          const type = buf.readUInt8(cur);
          const nCells = buf.readInt32LE(cur + 1);
          const nmIndex = buf.readInt32LE(cur + 5);
          cur += 9;
          const cells: WallCellRecord[] = [];
          for (let j = 0; j < nCells; j++) {
            cells.push({
              x: buf.readInt16LE(cur),
              y: buf.readInt16LE(cur + 2),
              type: buf.readUInt8(cur + 4),
              player: buf.readUInt8(cur + 5),
              stage: buf.readUInt8(cur + 6),
              maxStage: buf.readUInt8(cur + 7),
              health: buf.readUInt16LE(cur + 8),
              maxHealth: buf.readUInt16LE(cur + 10),
              sprite: buf.readUInt8(cur + 12),
              sprBase: buf.readUInt8(cur + 13),
              clusterIndex: buf.readUInt16LE(cur + 14),
              visible: buf.readUInt8(cur + 16),
              gateIndex: buf.readUInt16LE(cur + 17),
              locks: buf.readInt32LE(cur + 19),
              dirMask: buf.readUInt8(cur + 23),
              oIndex: buf.readUInt16LE(cur + 24),
            });
            cur += 26;
          }
          map.wallClusters.push({ type, nmIndex, cells });
        }
      } else if (tag === "SEA2") {
        const lx = buf.readInt32LE(p);
        const ly = buf.readInt32LE(p + 4);
        let cur = p + 8;
        const copyW = Math.min(lx, map.dims.waterLx);
        const copyH = Math.min(ly, map.dims.waterLy);
        for (let wy = 0; wy < ly; wy++) {
          if (wy < copyH) {
            map.waterDeep.set(buf.subarray(cur, cur + copyW), wy * map.dims.waterLx);
            map.waterBright.set(buf.subarray(cur + lx, cur + lx + copyW), wy * map.dims.waterLx);
          }
          cur += lx * 2;
        }
      } else if (tag === "RESU") {
        const src = buf.subarray(p, p + 256);
        new Uint8Array(map.resources.buffer).set(src);
      } else if (tag === "ZON1") {
        const nZones = buf.readInt32LE(p);
        const nGroups = buf.readInt32LE(p + 4);
        let cur = p + 8;
        map.zones = [];
        for (let i = 0; i < nZones; i++) {
          const x = buf.readInt32LE(cur);
          const y = buf.readInt32LE(cur + 4);
          const radius = buf.readInt32LE(cur + 8);
          const dir = buf.readUInt8(cur + 16);
          const nameLen = buf.readUInt8(cur + 17);
          const rawName = buf.subarray(cur + 18, cur + 18 + nameLen);
          const z = rawName.indexOf(0);
          const name = rawName.subarray(0, z === -1 ? nameLen : z).toString("latin1");
          map.zones.push({ name, x, y, radius, dir });
          cur += 18 + nameLen;
        }
        map.groups = [];
        for (let q = 0; q < nGroups; q++) {
          const nUnits = buf.readInt32LE(cur + 8);
          const visible = buf.readUInt8(cur + 48) !== 0;
          const nameLen = buf.readUInt8(cur + 49);
          const rawName = buf.subarray(cur + 50, cur + 50 + nameLen);
          const z = rawName.indexOf(0);
          const name = rawName.subarray(0, z === -1 ? nameLen : z).toString("latin1");
          cur += 50 + nameLen;
          const unitCoords: Array<{ realX: number; realY: number }> = [];
          for (let k = 0; k < nUnits; k++) {
            unitCoords.push({
              realX: buf.readInt32LE(cur),
              realY: buf.readInt32LE(cur + 4),
            });
            cur += 8;
          }
          map.groups.push({ name, unitCoords, visible });
        }
      } else if (tag === ".DLL") {
        const raw = buf.subarray(p, p + 200);
        const z = raw.indexOf(0);
        map.scenarioDllPath = raw.subarray(0, z === -1 ? 200 : z).toString("latin1");
      } else if (tag === "AIIA") {
        map.aiParams = [buf.readInt32LE(p), buf.readInt32LE(p + 4), buf.readInt32LE(p + 8)];
      } else if (tag === "RIV1") {
        const rsz = map.dims.rivNx * map.dims.rivNx;
        map.rivDir.set(buf.subarray(p, p + rsz));
        map.rivVol.set(buf.subarray(p + rsz, p + rsz * 2));
      }

      // Advance chunk pointer (accounting for SavePeaceTimeInfo's 4-byte-short size quirk)
      pos += tag === "CAEP" ? 8 + sz : 4 + sz;
    }

    return map;
  }

  // ==========================================================================
  // High-Level Authoring Primitives for Campaign Generation
  // ==========================================================================

  sculptElevation(params: {
    x: number;
    y: number;
    radius: number;
    targetHeight: number;
    falloff?: number;
  }): void {
    sculptElevationFFI({
      thMap: this.thMap,
      texMap: this.texMap,
      waterDeep: this.waterDeep,
      waterBright: this.waterBright,
      addsh: this.dims.addsh,
      cxPx: params.x,
      cyPx: params.y,
      radiusPx: params.radius,
      targetHeight: params.targetHeight,
      falloffPx: params.falloff ?? Math.round(params.radius * 0.6),
      seed: this.seed,
    });
  }

  setPlayerResources(player: number, res: Partial<PlayerResources>): void {
    if (player < 0 || player > 7) throw new Error(`Player index must be 0..7, got ${player}`);
    const base = player * 8;
    if (res.wood !== undefined) this.resources[base + 0] = res.wood;
    if (res.gold !== undefined) this.resources[base + 1] = res.gold;
    if (res.stone !== undefined) this.resources[base + 2] = res.stone;
    if (res.food !== undefined) this.resources[base + 3] = res.food;
    if (res.iron !== undefined) this.resources[base + 4] = res.iron;
    if (res.coal !== undefined) this.resources[base + 5] = res.coal;
  }

  addZone(zone: ActiveZoneRecord): void {
    const existing = this.zones.findIndex((z) => z.name === zone.name);
    if (existing !== -1) {
      this.zones[existing] = zone;
    } else {
      this.zones.push(zone);
    }
  }

  isWaterAt(xPx: number, yPx: number): boolean {
    const wx = Math.max(0, Math.min(this.dims.waterLx - 1, Math.floor((xPx * this.dims.waterLx) / this.dims.worldPx)));
    const wy = Math.max(0, Math.min(this.dims.waterLy - 1, Math.floor((yPx * this.dims.waterLy) / this.dims.worldPx)));
    return this.waterDeep[wy * this.dims.waterLx + wx]! > 128;
  }

  placeUnits(params: {
    player: number;
    nation?: string;
    unitType: string; // either exact MonsterID or semantic UnitRole
    x: number;
    y: number;
    count?: number;
    cols?: number;
    spacing?: number;
    direction?: number;
    standGround?: boolean;
    groupName?: string;
  }): MapUnit[] {
    const monsterId = params.nation
      ? resolveMonsterId(params.nation, params.unitType)
      : params.unitType;
    const count = Math.max(1, params.count ?? 1);
    const isBld = isBuildingMonsterId(monsterId);
    const cols = params.cols ?? Math.max(1, Math.ceil(Math.sqrt(count)));
    const rows = Math.ceil(count / cols);
    const spacing = params.spacing ?? (isBld ? 340 : 44);

    const created: MapUnit[] = [];
    const groupCoords: Array<{ realX: number; realY: number }> = [];

    for (let i = 0; i < count; i++) {
      const col = i % cols;
      const row = Math.floor(i / cols);
      const px = Math.round(params.x + (col - (cols - 1) / 2) * spacing);
      const py = Math.round(params.y + (row - (rows - 1) / 2) * spacing);
      const clampedX = Math.max(128, Math.min(this.dims.worldPx - 128, px));
      const clampedY = Math.max(128, Math.min(this.dims.worldPx - 128, py));
      const realX = clampedX << 4;
      const realY = clampedY << 4;

      const u: MapUnit = {
        player: params.player,
        monsterId,
        x: clampedX,
        y: clampedY,
        realX,
        realY,
        life: isBld ? 15000 : 100,
        stage: 0,
        wallX: -1,
        wallY: -1,
        direction: params.direction ?? 64,
        standGround: params.standGround ?? false,
        noSearchVictim: false,
      };
      this.units.push(u);
      created.push(u);
      groupCoords.push({ realX, realY });
    }

    if (params.groupName) {
      const existing = this.groups.find((g) => g.name === params.groupName);
      if (existing) {
        existing.unitCoords.push(...groupCoords);
      } else {
        this.groups.push({ name: params.groupName, unitCoords: groupCoords, visible: false });
      }
    }

    return created;
  }

  /**
   * Places a ready-to-play Cossacks town/fortress settlement (Town Center, Houses, Mill,
   * Storehouse, Market, Blacksmith, Temple/Mosque, Barracks, Stable, Artillery Depot, Towers, Peasants).
   */
  placeSettlement(params: {
    player: number;
    nation: string;
    x: number;
    y: number;
    peasantCount?: number;
    includeMilitaryBuildings?: boolean;
    includeTowers?: boolean;
    zoneName?: string;
    groupName?: string;
  }): { placedCount: number; zoneName?: string; groupName?: string } {
    const cx = params.x;
    const cy = params.y;
    const grp = params.groupName;
    let placedCount = 0;

    // Flatten ground gently under the settlement so buildings sit cleanly
    this.sculptElevation({ x: cx, y: cy, radius: 950, targetHeight: 28, falloff: 400 });

    const layout: Array<{ role: string; dx: number; dy: number }> = [
      { role: "town_center", dx: 0, dy: 0 },
      { role: "storehouse", dx: -420, dy: -180 },
      { role: "mill", dx: 420, dy: -220 },
      { role: "market", dx: -380, dy: 260 },
      { role: "blacksmith", dx: 380, dy: 240 },
      { role: "temple", dx: 0, dy: -420 },
      { role: "house", dx: -640, dy: -60 },
      { role: "house", dx: -640, dy: 140 },
      { role: "house", dx: 640, dy: -60 },
      { role: "house", dx: 640, dy: 140 },
    ];

    if (params.includeMilitaryBuildings !== false) {
      layout.push(
        { role: "barracks", dx: -240, dy: 560 },
        { role: "stable", dx: 260, dy: 560 },
        { role: "artillery_depot", dx: 0, dy: 680 },
      );
    }

    if (params.includeTowers !== false) {
      layout.push(
        { role: "tower", dx: -820, dy: -520 },
        { role: "tower", dx: 820, dy: -520 },
        { role: "tower", dx: -820, dy: 620 },
        { role: "tower", dx: 820, dy: 620 },
      );
    }

    for (const item of layout) {
      try {
        this.placeUnits({
          player: params.player,
          nation: params.nation,
          unitType: item.role,
          x: cx + item.dx,
          y: cy + item.dy,
          count: 1,
          groupName: grp,
        });
        placedCount++;
      } catch {
        // Skip optional building if nation lacks it
      }
    }

    const peasants = params.peasantCount ?? 18;
    if (peasants > 0) {
      const pUnits = this.placeUnits({
        player: params.player,
        nation: params.nation,
        unitType: "peasant",
        x: cx,
        y: cy + 220,
        count: peasants,
        cols: 6,
        spacing: 38,
        groupName: grp,
      });
      placedCount += pUnits.length;
    }

    if (params.zoneName) {
      this.addZone({ name: params.zoneName, x: cx, y: cy, radius: 1100 });
    }

    return { placedCount, zoneName: params.zoneName, groupName: grp };
  }

  /**
   * Places a continuous fortress wall line (`WAL2`) using Bresenham rasterization on the 64px wall grid.
   */
  placeWallLine(params: {
    player: number;
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    wallType?: "stone" | "wood";
  }): number {
    const isStone = (params.wallType ?? "stone") === "stone";
    const wtype = isStone ? 3 : 2;
    const nmIndex = isStone ? 139 : 51;
    const maxStage = isStone ? 76 : 10;
    const maxHealth = isStone ? 65000 : 500;

    let gx0 = Math.max(2, Math.min((this.dims.worldPx >> 6) - 3, params.x1 >> 6));
    let gy0 = Math.max(2, Math.min((this.dims.worldPx >> 6) - 3, params.y1 >> 6));
    const gx1 = Math.max(2, Math.min((this.dims.worldPx >> 6) - 3, params.x2 >> 6));
    const gy1 = Math.max(2, Math.min((this.dims.worldPx >> 6) - 3, params.y2 >> 6));

    const dx = Math.abs(gx1 - gx0);
    const dy = Math.abs(gy1 - gy0);
    const sx = gx0 < gx1 ? 1 : -1;
    const sy = gy0 < gy1 ? 1 : -1;
    let err = dx - dy;

    const pts: Array<{ x: number; y: number }> = [];
    while (true) {
      pts.push({ x: gx0, y: gy0 });
      if (gx0 === gx1 && gy0 === gy1) break;
      const e2 = 2 * err;
      if (e2 > -dy) {
        err -= dy;
        gx0 += sx;
      }
      if (e2 < dx) {
        err += dx;
        gy0 += sy;
      }
    }

    const clusterIdx = this.wallClusters.length;
    // Choose wall sprite orientation from overall line angle (0=horiz, 1=vert, 2/3=diag)
    const adx = gx1 - pts[0]!.x;
    const ady = gy1 - pts[0]!.y;
    const spr = Math.abs(adx) > Math.abs(ady) * 2 ? 0 : Math.abs(ady) > Math.abs(adx) * 2 ? 1 : 2;

    const cells: WallCellRecord[] = pts.map((pt) => ({
      x: pt.x,
      y: pt.y,
      type: wtype,
      player: params.player,
      stage: maxStage,
      maxStage,
      health: maxHealth,
      maxHealth,
      sprite: spr,
      sprBase: 0,
      clusterIndex: clusterIdx,
      visible: 1,
      gateIndex: 0xffff,
      locks: 0,
      dirMask: 0,
      oIndex: 0,
    }));

    this.wallClusters.push({ type: wtype, nmIndex, cells });
    return cells.length;
  }

  placeForest(params: { x: number; y: number; radius: number; count?: number; seed?: number }): number {
    const count = params.count ?? Math.max(15, Math.round((params.radius * params.radius) / 7500));
    const treeIndices = [12, 13, 14, 15, 16, 17, 19, 20, 28, 31, 32, 33];
    let s = (params.seed ?? (this.seed ^ (params.x * 31 + params.y * 17))) >>> 0;
    const rand = () => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return s / 4294967296;
    };
    let placed = 0;
    for (let i = 0; i < count; i++) {
      const ang = rand() * Math.PI * 2;
      const r = Math.sqrt(rand()) * params.radius;
      const px = Math.round(params.x + Math.cos(ang) * r);
      const py = Math.round(params.y + Math.sin(ang) * r);
      if (px < 128 || py < 128 || px >= this.dims.worldPx - 128 || py >= this.dims.worldPx - 128) continue;
      if (this.isWaterAt(px, py)) continue;
      this.sprites.push({
        category: "AG",
        x: px,
        y: py,
        sgIndex: treeIndices[Math.floor(rand() * treeIndices.length)]!,
      });
      placed++;
    }
    return placed;
  }

  placeStoneField(params: { x: number; y: number; radius: number; count?: number; seed?: number }): number {
    const count = params.count ?? Math.max(10, Math.round((params.radius * params.radius) / 9000));
    const stoneIndices = [0, 1, 2, 4, 8, 10, 11, 12, 13, 14, 15];
    let s = (params.seed ?? (this.seed ^ (params.x * 73 + params.y * 41))) >>> 0;
    const rand = () => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return s / 4294967296;
    };
    let placed = 0;
    for (let i = 0; i < count; i++) {
      const ang = rand() * Math.PI * 2;
      const r = Math.sqrt(rand()) * params.radius;
      const px = Math.round(params.x + Math.cos(ang) * r);
      const py = Math.round(params.y + Math.sin(ang) * r);
      if (px < 128 || py < 128 || px >= this.dims.worldPx - 128 || py >= this.dims.worldPx - 128) continue;
      if (this.isWaterAt(px, py)) continue;
      this.sprites.push({
        category: "ST",
        x: px,
        y: py,
        sgIndex: stoneIndices[Math.floor(rand() * stoneIndices.length)]!,
      });
      placed++;
    }
    return placed;
  }

  placeMineDeposit(params: { x: number; y: number; resource: "gold" | "iron" | "coal" }): void {
    // In Cossacks HOLES ('OH'), 0..1 = gold veins, 2..3 = iron veins, 4..5 = coal veins
    const sgIndex = params.resource === "gold" ? 0 : params.resource === "iron" ? 2 : 4;
    this.sprites.push({
      category: "HO",
      x: Math.round(params.x),
      y: Math.round(params.y),
      sgIndex,
    });
  }

  // ==========================================================================
  // Map Rendering (RGBA & PNG) via Native FFI
  // ==========================================================================

  renderPreviewRgba(width = 768, height = 768): Uint8Array {
    // Pack PreviewSprite (9 bytes each: int32 x, int32 y, uint8 kind)
    const spritesPacked = new Uint8Array(this.sprites.length * 9);
    const sv = new DataView(spritesPacked.buffer);
    for (let i = 0; i < this.sprites.length; i++) {
      const sp = this.sprites[i]!;
      sv.setInt32(i * 9, sp.x, true);
      sv.setInt32(i * 9 + 4, sp.y, true);
      spritesPacked[i * 9 + 8] = sp.category === "AG" ? 0 : sp.category === "ST" ? 1 : 2;
    }

    // Flatten wall cells (6 bytes each: int16 wx, int16 wy, uint8 nation, uint8 wtype)
    const flatWalls = this.wallClusters.flatMap((c) => c.cells);
    const wallsPacked = new Uint8Array(flatWalls.length * 6);
    const wv = new DataView(wallsPacked.buffer);
    for (let i = 0; i < flatWalls.length; i++) {
      const wc = flatWalls[i]!;
      wv.setInt16(i * 6, wc.x, true);
      wv.setInt16(i * 6 + 2, wc.y, true);
      wallsPacked[i * 6 + 4] = wc.player;
      wallsPacked[i * 6 + 5] = wc.type;
    }

    // Pack PreviewUnit (10 bytes each: int32 px, int32 py, uint8 nation, uint8 is_building)
    const unitsPacked = new Uint8Array(this.units.length * 10);
    const uv = new DataView(unitsPacked.buffer);
    for (let i = 0; i < this.units.length; i++) {
      const u = this.units[i]!;
      uv.setInt32(i * 10, u.x, true);
      uv.setInt32(i * 10 + 4, u.y, true);
      unitsPacked[i * 10 + 8] = u.player;
      unitsPacked[i * 10 + 9] = isBuildingMonsterId(u.monsterId) ? 1 : 0;
    }

    // Pack PreviewZone (12 bytes each: int32 x, int32 y, int32 r)
    const zonesPacked = new Uint8Array(this.zones.length * 12);
    const zv = new DataView(zonesPacked.buffer);
    for (let i = 0; i < this.zones.length; i++) {
      const z = this.zones[i]!;
      zv.setInt32(i * 12, z.x, true);
      zv.setInt32(i * 12 + 4, z.y, true);
      zv.setInt32(i * 12 + 8, z.radius, true);
    }

    return renderMapRgbaFFI({
      thMap: this.thMap,
      waterDeep: this.waterDeep,
      addsh: this.dims.addsh,
      spritesPacked,
      nSprites: this.sprites.length,
      wallsPacked,
      nWalls: flatWalls.length,
      unitsPacked,
      nUnits: this.units.length,
      zonesPacked,
      nZones: this.zones.length,
      width,
      height,
    });
  }

  renderPreviewPng(width = 768, height = 768): Buffer {
    const rgba = this.renderPreviewRgba(width, height);
    return encodePngRgba(rgba, width, height);
  }

  // ==========================================================================
  // Binary .m3d Serializer (Exact Save3DMap Chunk Sequence)
  // ==========================================================================

  toBuffer(palette768?: Uint8Array): Buffer {
    const pal = palette768 ?? loadPalette768();
    const chunks: Buffer[] = [];

    // 1. 12-byte Header: ('3DMP' / '4DMP' / '5DMP'), VertInLine, MaxTH
    const hdr = Buffer.alloc(12);
    hdr[0] = 0x33 + (this.dims.addsh - 1); // '3', '4', '5'
    hdr.write("DMP", 1, 3, "ascii");
    hdr.writeInt32LE(this.dims.vertInLine, 4);
    hdr.writeInt32LE(this.dims.maxTH, 8);
    chunks.push(hdr);

    // 2. VIEW (292x190 8-bit paletted minimap preview)
    const miniRgba = this.renderPreviewRgba(292, 190);
    const miniPaletted = quantizePreview292x190FFI(miniRgba, pal);
    chunks.push(writeChunk("VIEW", miniPaletted));

    // 3. SURF (THMap int16 heightmap)
    chunks.push(
      writeChunk(
        "SURF",
        new Uint8Array(this.thMap.buffer, this.thMap.byteOffset, this.thMap.byteLength),
      ),
    );

    // 4. TILE (TexMap uint8 textures)
    chunks.push(writeChunk("TILE", this.texMap));

    // 5. SECT (SectMap uint8 sectors)
    chunks.push(writeChunk("SECT", this.sectMap));

    // 6. TREE (Sprites: trees, stones, mines)
    const treePayload = Buffer.alloc(4 + this.sprites.length * 12);
    treePayload.writeInt32LE(this.sprites.length, 0);
    for (let i = 0; i < this.sprites.length; i++) {
      const sp = this.sprites[i]!;
      const off = 4 + i * 12;
      treePayload.write(sp.category, off, 2, "ascii");
      treePayload.writeInt32LE(sp.x, off + 2);
      treePayload.writeInt32LE(sp.y, off + 6);
      treePayload.writeUInt16LE(sp.sgIndex & 0xffff, off + 10);
    }
    chunks.push(writeChunk("TREE", treePayload));

    // 7. UNI3 (54-byte unit & building records)
    const uniPayload = Buffer.alloc(4 + this.units.length * 54);
    uniPayload.writeInt32LE(this.units.length, 0);
    for (let i = 0; i < this.units.length; i++) {
      const u = this.units[i]!;
      const off = 4 + i * 54;
      const rx = u.realX ?? (u.x << 4);
      const ry = u.realY ?? (u.y << 4);
      const opt = (u.standGround ? 1 : 0) | (u.noSearchVictim ? 2 : 0);
      uniPayload.writeUInt8(u.player & 7, off);
      uniPayload.writeUInt16LE(0, off + 1); // NIndex resolved dynamically by MonsterID in LoadUnits3
      uniPayload.writeInt32LE(rx, off + 3);
      uniPayload.writeInt32LE(ry, off + 7);
      uniPayload.writeUInt16LE(u.life ?? 100, off + 11);
      uniPayload.writeUInt16LE(u.stage ?? 0, off + 13);
      uniPayload.writeInt16LE(u.wallX ?? -1, off + 15);
      uniPayload.writeInt16LE(u.wallY ?? -1, off + 17);
      uniPayload.writeUInt8((u.direction ?? 64) & 0xff, off + 19);
      uniPayload.writeUInt8(opt, off + 20);
      uniPayload.fill(0, off + 21, off + 54);
      uniPayload.write(u.monsterId.slice(0, 32), off + 21, "latin1");
    }
    chunks.push(writeChunk("UNI3", uniPayload));

    // 8. WAL2 (Stone & Wooden Walls)
    let walBytes = 4;
    for (const c of this.wallClusters) walBytes += 9 + c.cells.length * 26;
    const walPayload = Buffer.alloc(walBytes);
    walPayload.writeInt32LE(this.wallClusters.length, 0);
    let wpos = 4;
    for (const c of this.wallClusters) {
      walPayload.writeUInt8(c.type, wpos);
      walPayload.writeInt32LE(c.cells.length, wpos + 1);
      walPayload.writeInt32LE(c.nmIndex, wpos + 5);
      wpos += 9;
      for (const wc of c.cells) {
        walPayload.writeInt16LE(wc.x, wpos);
        walPayload.writeInt16LE(wc.y, wpos + 2);
        walPayload.writeUInt8(wc.type, wpos + 4);
        walPayload.writeUInt8(wc.player, wpos + 5);
        walPayload.writeUInt8(wc.stage, wpos + 6);
        walPayload.writeUInt8(wc.maxStage, wpos + 7);
        walPayload.writeUInt16LE(wc.health, wpos + 8);
        walPayload.writeUInt16LE(wc.maxHealth, wpos + 10);
        walPayload.writeUInt8(wc.sprite, wpos + 12);
        walPayload.writeUInt8(wc.sprBase, wpos + 13);
        walPayload.writeUInt16LE(wc.clusterIndex, wpos + 14);
        walPayload.writeUInt8(wc.visible, wpos + 16);
        walPayload.writeUInt16LE(wc.gateIndex & 0xffff, wpos + 17);
        walPayload.writeInt32LE(wc.locks, wpos + 19);
        walPayload.writeUInt8(wc.dirMask, wpos + 23);
        walPayload.writeUInt16LE(wc.oIndex, wpos + 24);
        wpos += 26;
      }
    }
    chunks.push(writeChunk("WAL2", walPayload));

    // 9. LOC1 (Empty custom lock bars; CreateTotalLocking() rebuilds locking on load)
    const locPayload = Buffer.alloc(8, 0);
    chunks.push(writeChunk("LOC1", locPayload));

    // 10. SEA2 (WaterDeep + WaterBright rows)
    const lx = this.dims.waterLx;
    const ly = this.dims.waterLy;
    const seaPayload = Buffer.alloc(8 + 2 * lx * ly);
    seaPayload.writeInt32LE(lx, 0);
    seaPayload.writeInt32LE(ly, 4);
    let spos = 8;
    for (let wy = 0; wy < ly; wy++) {
      const rowOff = wy * lx;
      seaPayload.set(this.waterDeep.subarray(rowOff, rowOff + lx), spos);
      seaPayload.set(this.waterBright.subarray(rowOff, rowOff + lx), spos + lx);
      spos += lx * 2;
    }
    chunks.push(writeChunk("SEA2", seaPayload));

    // 11. RESU (Starting resources: 8 players x 8 int32s = 256 bytes)
    chunks.push(
      writeChunk(
        "RESU",
        new Uint8Array(this.resources.buffer, this.resources.byteOffset, 256),
      ),
    );

    // 12. TOP1 & TOPW (Land & Water AI/Pathfinding Topology via Native C++ FFI)
    const topLand = buildTopologyFFI(this.thMap, this.waterDeep, this.dims.addsh, false);
    chunks.push(writeChunk("TOP1", topLand));

    const topWater = buildTopologyFFI(this.thMap, this.waterDeep, this.dims.addsh, true);
    chunks.push(writeChunk("TOPW", topWater));

    // 13. ZON1 (17-byte ActiveZone + 49-byte ActiveGroup records)
    let zonBytes = 8;
    for (const z of this.zones) zonBytes += 17 + 1 + (z.name.length + 1);
    for (const g of this.groups) zonBytes += 49 + 1 + (g.name.length + 1) + g.unitCoords.length * 8;
    const zonPayload = Buffer.alloc(zonBytes, 0);
    zonPayload.writeInt32LE(this.zones.length, 0);
    zonPayload.writeInt32LE(this.groups.length, 4);
    let zpos = 8;
    for (const z of this.zones) {
      zonPayload.writeInt32LE(Math.round(z.x), zpos);
      zonPayload.writeInt32LE(Math.round(z.y), zpos + 4);
      zonPayload.writeInt32LE(Math.round(z.radius), zpos + 8);
      zonPayload.writeUInt32LE(0, zpos + 12); // Name pointer placeholder
      zonPayload.writeUInt8((z.dir ?? 0) & 0xff, zpos + 16);
      const nameLen = z.name.length + 1;
      zonPayload.writeUInt8(nameLen, zpos + 17);
      zonPayload.write(z.name, zpos + 18, "latin1");
      zonPayload[zpos + 18 + z.name.length] = 0;
      zpos += 18 + nameLen;
    }
    for (const g of this.groups) {
      zonPayload.writeInt32LE(g.unitCoords.length, zpos + 8); // AG->N at offset 8
      zonPayload.writeUInt8(g.visible ? 1 : 0, zpos + 48);    // AG->Visible at offset 48
      const nameLen = g.name.length + 1;
      zonPayload.writeUInt8(nameLen, zpos + 49);
      zonPayload.write(g.name, zpos + 50, "latin1");
      zonPayload[zpos + 50 + g.name.length] = 0;
      zpos += 50 + nameLen;
      for (const c of g.unitCoords) {
        zonPayload.writeInt32LE(c.realX, zpos);
        zonPayload.writeInt32LE(c.realY, zpos + 4);
        zpos += 8;
      }
    }
    chunks.push(writeChunk("ZON1", zonPayload));

    // 14. FOR1 (Formations count = 0 when brigades aren't pre-bound)
    const forPayload = Buffer.alloc(4, 0);
    chunks.push(writeChunk("FOR1", forPayload));

    // 15. .DLL (200-byte scenario DLL path)
    const dllPayload = Buffer.alloc(200, 0);
    if (this.scenarioDllPath) {
      dllPayload.write(this.scenarioDllPath.replace(/\//g, "\\").slice(0, 199), 0, "latin1");
    }
    chunks.push(writeChunk(".DLL", dllPayload));

    // 16. AIIA (3 int32s: RM_LandType, RM_Resstart, RM_Restot)
    const aiPayload = Buffer.alloc(12);
    aiPayload.writeInt32LE(this.aiParams[0], 0);
    aiPayload.writeInt32LE(this.aiParams[1], 4);
    aiPayload.writeInt32LE(this.aiParams[2], 8);
    chunks.push(writeChunk("AIIA", aiPayload));

    // 17. PSMS (4-byte 0 count)
    chunks.push(writeChunk("PSMS", Buffer.alloc(4, 0)));

    // 18. RIV1 (Rivers: RivDir + RivVol)
    const rsz = this.dims.rivNx * this.dims.rivNx;
    const rivPayload = Buffer.alloc(rsz * 2);
    rivPayload.set(this.rivDir, 0);
    rivPayload.set(this.rivVol, rsz);
    chunks.push(writeChunk("RIV1", rivPayload));

    // 19. ENDM (4-byte terminator, no size word!)
    chunks.push(Buffer.from("ENDM", "ascii"));

    return Buffer.concat(chunks);
  }

  save(filePath: string, palette768?: Uint8Array): Buffer {
    mkdirSync(dirname(filePath), { recursive: true });
    const buf = this.toBuffer(palette768);
    writeFileSync(filePath, buf);
    return buf;
  }
}
