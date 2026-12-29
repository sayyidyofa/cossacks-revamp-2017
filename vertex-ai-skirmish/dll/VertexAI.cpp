#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <winhttp.h>

#include <algorithm>
#include <cctype>
#include <cmath>
#include <cstdarg>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <new>
#include <string>
#include <vector>

#include "ScenarioAPI.h"
#include "json_mini.h"
#include "nation_catalog.h"

// AI properties from ActiveScenary.cpp (SetAIProperty)
#define AI_PROP_DEVELOPMENT    0x1001
#define AI_PROP_WATER_BATTLE   0x1002
#define AI_PROP_LAND_BATTLE    0x1003
#define AI_PROP_MINES_CAPTURE  0x1004
#define AI_PROP_TOWN_DEFENCE   0x1005
#define AI_PROP_MINES_UPGRADE  0x1006
#define AI_PROP_FAST_DIVERSION 0x1007

// Unit Usage IDs from MapDiscr.h
#define USAGE_PEASANT 0x17
#define USAGE_FARM    0x02

// Inline coordinate zone encoding from ActiveScenary.cpp: ('@   ' - 0x202020) == 0x40000000
static inline GAMEOBJ MakeCoordZone(int x, int y, int radius) {
  GAMEOBJ z;
  z.Index = static_cast<word>(std::max(0, std::min(65535, x)));
  z.Serial = static_cast<word>(std::max(0, std::min(65535, y)));
  z.Type = static_cast<int>(0x40000000u | (static_cast<unsigned int>(std::max(1, std::min(0xFFFFFF, radius))) & 0xFFFFFFu));
  return z;
}

static word DEFAULT_MINE_BALANCE[6] = {1, 2, 1, 1, 2, 2};
static int DEFAULT_RES_RULES[12] = {
    0, 4,
    0x010201, 4,
    0x000100, 1,
    0x010101, 1,
    0x000101, 5,
    0x010202, 5,
};

struct BridgeConfig {
  bool loaded = false;
  std::string host = "127.0.0.1";
  int port = 4851;
  DWORD decisionIntervalMs = 10000;
  bool fogOfWar = true;
  bool debugLog = false;
  bool enabledSlots[8] = {false, true, true, true, true, true, true, false};
  std::string fallbackOrigDir = "ai\\orig";
};

struct RegisteredUpgrade {
  std::string id;
  GAMEOBJ obj;
};

struct ParsedBuildItem {
  std::string target;
  int maxCount = 0;
  int costPercent = 100;
  int probability = 90;
};

struct ParsedUpgradeItem {
  std::string upgradeId;
  int costPercent = 100;
  int probability = 90;
};

struct ParsedSquadOrder {
  std::string kind;
  std::string unitFilter;
  int targetX = 0;
  int targetY = 0;
  int radius = 700;
};

struct ParsedDirective {
  bool valid = false;
  std::string phase = "opening_eco";
  std::string posture = "boom";
  std::string reasoning;
  int foodDist = 7;
  int woodDist = 5;
  int stoneDist = 4;
  bool propDev = true;
  bool propLandBattle = true;
  bool propWaterBattle = false;
  bool propMinesCapture = true;
  bool propTownDefence = true;
  bool propMinesUpgrade = true;
  bool propFastDiversion = false;
  bool hasTrade = false;
  int sellRes = 0;
  int buyRes = 1;
  int sellAmount = 0;
  std::vector<ParsedBuildItem> builds;
  std::vector<ParsedUpgradeItem> upgrades;
  std::vector<ParsedSquadOrder> orders;
};

struct EnemyIntelEntry {
  int playerId = 0;
  int x = 0;
  int y = 0;
  int totalUnits = 0;
  int buildings = 0;
  int infantry = 0;
  int cavalry = 0;
  int artillery = 0;
  int peasants = 0;
  DWORD lastSeenTick = 0;
};

struct VisionAnchor {
  int x = 0;
  int y = 0;
  int radius = 850;
};

struct FriendlyAnchor {
  std::string category;
  int count = 0;
  int x = 0;
  int y = 0;
};

typedef void (*VoidProcFn)();

struct NationAIState {
  bool initialized = false;
  bool useVertex = true;
  bool delegatedToOrig = false;
  HMODULE hOrigDll = nullptr;
  VoidProcFn origInit = nullptr;
  VoidProcFn origProcess = nullptr;

  int nationSlot = -1;
  const NationCatalogEntry* nation = nullptr;
  GAMEOBJ roleObj[ROLE_COUNT];
  bool roleReady[ROLE_COUNT];
  GAMEOBJ dynGroup;
  bool dynGroupReady = false;
  std::vector<RegisteredUpgrade> upgrades;

  int baseCenterX = 2000;
  int baseCenterY = 2000;
  int mapCenterX = 4000;
  int mapCenterY = 4000;
  DWORD initWallMs = 0;
  DWORD lastRequestSentMs = 0;
  DWORD lastSquadExecMs = 0;
  DWORD lastTradeMs = 0;

  std::string matchId;
  std::vector<EnemyIntelEntry> staleIntel;
  ParsedDirective activeDirective;
};

struct SlotAsyncJob {
  bool pending = false;
  std::string jsonBody;
};

static HMODULE g_selfModule = nullptr;
static BridgeConfig g_cfg;
static NationAIState g_states[8];
static SlotAsyncJob g_slotJobs[8];
static CRITICAL_SECTION g_cs;
static HANDLE g_workerThread = nullptr;
static HANDLE g_workerWakeEvent = nullptr;
static volatile LONG g_shuttingDown = 0;

static void LogMsg(const char* fmt, ...) {
  if (!g_cfg.debugLog) return;
  FILE* f = std::fopen("vertex-ai-dll.log", "a");
  if (!f) return;
  va_list ap;
  va_start(ap, fmt);
  std::vfprintf(f, fmt, ap);
  va_end(ap);
  std::fprintf(f, "\n");
  std::fclose(f);
}

static bool EqualsIgnoreCase(const char* a, const char* b) {
  if (!a || !b) return false;
  while (*a && *b) {
    char ca = static_cast<char>(std::tolower(static_cast<unsigned char>(*a)));
    char cb = static_cast<char>(std::tolower(static_cast<unsigned char>(*b)));
    if (ca != cb) return false;
    ++a;
    ++b;
  }
  return *a == 0 && *b == 0;
}

static int ResourceNameToId(const std::string& name) {
  if (name == "wood") return RES_WOOD;
  if (name == "gold") return RES_GOLD;
  if (name == "stone") return RES_STONE;
  if (name == "food") return RES_FOOD;
  if (name == "iron") return RES_IRON;
  if (name == "coal") return RES_COAL;
  return -1;
}

static void LoadBridgeConfigOnce() {
  if (g_cfg.loaded) return;
  g_cfg.loaded = true;

  FILE* f = std::fopen("vertex-ai.json", "rb");
  if (!f) return;
  std::fseek(f, 0, SEEK_END);
  long sz = std::ftell(f);
  std::fseek(f, 0, SEEK_SET);
  if (sz <= 0 || sz > 262144) {
    std::fclose(f);
    return;
  }
  std::string content(static_cast<size_t>(sz), '\0');
  size_t readLen = std::fread(&content[0], 1, static_cast<size_t>(sz), f);
  std::fclose(f);
  content.resize(readLen);

  vjson::Value root;
  if (!vjson::parse(content, root) || !root.isObject()) return;

  g_cfg.host = root.getString("bridgeHost", "127.0.0.1");
  g_cfg.port = root.getInt("bridgePort", 4851);
  g_cfg.decisionIntervalMs = static_cast<DWORD>(std::max(2000, root.getInt("decisionIntervalMs", 10000)));
  g_cfg.fogOfWar = root.getBool("fogOfWar", true);
  g_cfg.debugLog = root.getBool("debugLog", false);
  g_cfg.fallbackOrigDir = root.getString("fallbackOriginalDir", "ai\\orig");

  if (const vjson::Value* slots = root.get("enabledSlots")) {
    if (slots->isArray()) {
      for (int i = 0; i < 8; ++i) g_cfg.enabledSlots[i] = false;
      for (const auto& item : slots->arrVal) {
        if (item.isNumber()) {
          int s = static_cast<int>(item.numVal);
          if (s >= 1 && s <= 6) g_cfg.enabledSlots[s] = true;
        }
      }
    }
  }
}

static void ClearDynGroup(GAMEOBJ* grp) {
  int n = GetNUnits(grp);
  while (n > 0) {
    RemoveUnitFromGroup(grp, n - 1);
    --n;
  }
}

static int FindRoleIndexByName(const std::string& name) {
  for (int i = 0; i < ROLE_COUNT; ++i) {
    if (name == VERTEX_ROLE_NAMES[i]) return i;
  }
  return -1;
}

static const NationCatalogEntry* DetectNationForSlot(int nat) {
  for (int idx = 0; idx < 4096; ++idx) {
    UnitExCaps caps;
    std::memset(&caps, 0, sizeof(caps));
    if (!GetUnitExCaps(idx, &caps, false)) continue;
    if (caps.NI != nat || !caps.UnitID) continue;

    for (int n = 0; n < PLAYABLE_NATION_COUNT; ++n) {
      const auto& entry = PLAYABLE_NATIONS[n];
      if ((entry.roles[ROLE_PEASANT] && EqualsIgnoreCase(caps.UnitID, entry.roles[ROLE_PEASANT])) ||
          (entry.roles[ROLE_TOWN_CENTER] && EqualsIgnoreCase(caps.UnitID, entry.roles[ROLE_TOWN_CENTER]))) {
        return &entry;
      }
    }

    const char* lp = std::strrchr(caps.UnitID, '(');
    const char* rp = lp ? std::strchr(lp, ')') : nullptr;
    if (lp && rp && rp > lp + 1) {
      std::string sfx(lp + 1, rp);
      for (int n = 0; n < PLAYABLE_NATION_COUNT; ++n) {
        if (EqualsIgnoreCase(sfx.c_str(), PLAYABLE_NATIONS[n].suffix)) {
          return &PLAYABLE_NATIONS[n];
        }
      }
    }
  }
  return nullptr;
}

static void ProbeUpgradeList(NationAIState& st) {
  st.upgrades.clear();
  if (!st.nation) return;
  const std::string sfx = st.nation->suffix;

  std::vector<std::string> candidates = {
      "XVIII",
      "BALLOON",
      "MAINXX",
      "MAINFE",
      "MAINGL",
      "MAINCO",
      "MEL_GETRES",
      "MEL_GETRES2",
      "WOOD1",
      "WOOD2",
      "STONE1",
      "STONE2",
      "FOOD1",
      "FOOD2",
      "FASTHORSE",
  };

  const char* suffixes[] = {"", "1", "2", "3", "4", "5", "6", "7"};
  const char* stems[] = {
      "MAINXX(", "MAINFE(", "MAINGL(", "MAINCO(",
      "MEL_GETRES(", "MEL_GETRES2(",
      "KUZN_WOOD(", "KUZN_STONE(", "KUZN_FOOD(",
      "AKAD_FOOD(", "AKAD_WOOD(", "AKAD_STONE(", "AKAD_COAL(", "AKAD_IRON(", "AKAD_GOLD(",
      "PUSHKA_ATT(", "PUSHKA_BLD(", "MORT_ATT(",
  };
  for (const char* stem : stems) {
    candidates.push_back(std::string(stem) + sfx + ")");
  }
  for (const char* num : suffixes) {
    candidates.push_back(std::string("UPG_") + sfx + num);
  }

  for (const std::string& name : candidates) {
    GAMEOBJ u;
    std::memset(&u, 0, sizeof(u));
    if (SafeRegisterUpgrade(&u, name.c_str()) && u.Type == 'UPGR') {
      st.upgrades.push_back({name, u});
    }
  }
}

static bool TryDelegateToOriginalDll(NationAIState& st) {
  if (!g_selfModule) return false;
  char modPath[MAX_PATH] = {0};
  if (GetModuleFileNameA(g_selfModule, modPath, MAX_PATH) == 0) return false;
  const char* slash = std::strrchr(modPath, '\\');
  const char* fslash = std::strrchr(modPath, '/');
  const char* base = modPath;
  if (slash && (!fslash || slash > fslash)) base = slash + 1;
  else if (fslash) base = fslash + 1;

  std::string origPath = g_cfg.fallbackOrigDir + "\\" + base;
  HMODULE hOrig = LoadLibraryA(origPath.c_str());
  if (!hOrig) return false;

  VoidProcFn fnInit = reinterpret_cast<VoidProcFn>(GetProcAddress(hOrig, "InitAI"));
  VoidProcFn fnProc = reinterpret_cast<VoidProcFn>(GetProcAddress(hOrig, "ProcessAI"));
  if (!fnInit || !fnProc) {
    FreeLibrary(hOrig);
    return false;
  }

  st.delegatedToOrig = true;
  st.hOrigDll = hOrig;
  st.origInit = fnInit;
  st.origProcess = fnProc;
  fnInit();
  return true;
}

static void InitializeNationSlot(NationAIState& st, int nat) {
  st.nationSlot = nat;
  st.initialized = true;
  st.initWallMs = GetTickCount();
  st.lastRequestSentMs = 0;
  st.lastSquadExecMs = 0;
  st.lastTradeMs = 0;
  st.staleIntel.clear();

  char midBuf[64];
  std::snprintf(midBuf, sizeof(midBuf), "skirmish-%lu", static_cast<unsigned long>(st.initWallMs));
  st.matchId = midBuf;

  st.useVertex = (nat >= 0 && nat < 8) ? g_cfg.enabledSlots[nat] : false;
  if (!st.useVertex) {
    if (TryDelegateToOriginalDll(st)) {
      LogMsg("Slot %d delegated to original DLL", nat);
      return;
    }
  }

  if (!st.dynGroupReady) {
    RegisterDynGroup(&st.dynGroup);
    st.dynGroupReady = true;
  }

  st.nation = DetectNationForSlot(nat);
  for (int r = 0; r < ROLE_COUNT; ++r) {
    st.roleReady[r] = false;
    std::memset(&st.roleObj[r], 0, sizeof(GAMEOBJ));
    if (st.nation && st.nation->roles[r]) {
      if (RegisterUnitType(&st.roleObj[r], st.nation->roles[r])) {
        st.roleReady[r] = true;
      }
    }
  }

  if (st.nation) {
    if (st.nation->roles[ROLE_PEASANT]) AssignPeasant(st.nation->roles[ROLE_PEASANT]);
    if (st.nation->roles[ROLE_HOUSE]) AssignHouse(st.nation->roles[ROLE_HOUSE]);
    if (st.nation->roles[ROLE_MINE]) AssignMine(st.nation->roles[ROLE_MINE]);
    if (st.nation->roles[ROLE_WALL]) AssignWall(st.nation->roles[ROLE_WALL]);
    if (st.nation->roles[ROLE_FORM_UNIT]) AssignFormUnit(st.nation->roles[ROLE_FORM_UNIT]);
    SetPDistribution(7, 5, 4);
    SetMineBalanse(6, DEFAULT_MINE_BALANCE);
    SetMinesBuildingRules(DEFAULT_RES_RULES, 6);
    SET_MINE_CAPTURE_RADIUS(300);
    SET_MINE_UPGRADE1_RADIUS(220);
    SET_MINE_UPGRADE2_RADIUS(120);
    SET_DEFAULT_MAX_WORKERS(120);
    SET_MIN_PEASANT_BRIGADE(5);
    ProbeUpgradeList(st);
    LogMsg("Slot %d initialized as %s (%s)", nat, st.nation->id, st.nation->suffix);
  } else {
    LogMsg("Slot %d could not detect nation at InitAI", nat);
  }
}

static bool ParseDirectiveJson(const std::string& respBody, ParsedDirective& out) {
  vjson::Value root;
  if (!vjson::parse(respBody, root) || !root.isObject()) return false;
  const vjson::Value* dir = root.get("directive");
  if (!dir || !dir->isObject()) return false;

  ParsedDirective parsed;
  parsed.valid = true;
  parsed.phase = dir->getString("phase", "opening_eco");
  parsed.posture = dir->getString("posture", "boom");
  parsed.reasoning = dir->getString("reasoning", "");

  if (const vjson::Value* pd = dir->get("peasantDistribution")) {
    parsed.foodDist = std::max(0, std::min(20, pd->getInt("food", 7)));
    parsed.woodDist = std::max(0, std::min(20, pd->getInt("wood", 5)));
    parsed.stoneDist = std::max(0, std::min(20, pd->getInt("stone", 4)));
    if (parsed.foodDist + parsed.woodDist + parsed.stoneDist == 0) parsed.foodDist = 6;
  }

  if (const vjson::Value* ap = dir->get("aiProperties")) {
    parsed.propDev = ap->getBool("development", true);
    parsed.propLandBattle = ap->getBool("landBattle", true);
    parsed.propWaterBattle = ap->getBool("waterBattle", false);
    parsed.propMinesCapture = ap->getBool("minesCapture", true);
    parsed.propTownDefence = ap->getBool("townDefence", true);
    parsed.propMinesUpgrade = ap->getBool("minesUpgrade", true);
    parsed.propFastDiversion = ap->getBool("fastDiversion", false);
  }

  if (const vjson::Value* bq = dir->get("buildQueue")) {
    if (bq->isArray()) {
      for (const auto& item : bq->arrVal) {
        if (!item.isObject()) continue;
        ParsedBuildItem bi;
        bi.target = item.getString("target", "");
        bi.maxCount = item.getInt("maxCount", 0);
        bi.costPercent = std::max(10, std::min(100, item.getInt("costPercent", 100)));
        bi.probability = std::max(1, std::min(100, item.getInt("probability", 90)));
        if (!bi.target.empty() && bi.maxCount > 0) {
          parsed.builds.push_back(std::move(bi));
        }
      }
    }
  }

  if (const vjson::Value* uq = dir->get("upgradeQueue")) {
    if (uq->isArray()) {
      for (const auto& item : uq->arrVal) {
        if (!item.isObject()) continue;
        ParsedUpgradeItem ui;
        ui.upgradeId = item.getString("upgradeId", "");
        ui.costPercent = std::max(10, std::min(100, item.getInt("costPercent", 100)));
        ui.probability = std::max(1, std::min(100, item.getInt("probability", 90)));
        if (!ui.upgradeId.empty()) {
          parsed.upgrades.push_back(std::move(ui));
        }
      }
    }
  }

  if (const vjson::Value* mt = dir->get("marketTrade")) {
    if (mt->isObject()) {
      int sr = ResourceNameToId(mt->getString("sellResource", ""));
      int br = ResourceNameToId(mt->getString("buyResource", ""));
      int amt = mt->getInt("sellAmount", 0);
      if (sr >= 0 && br >= 0 && sr != br && amt >= 100) {
        parsed.hasTrade = true;
        parsed.sellRes = sr;
        parsed.buyRes = br;
        parsed.sellAmount = amt;
      }
    }
  }

  if (const vjson::Value* sq = dir->get("squadOrders")) {
    if (sq->isArray()) {
      for (const auto& item : sq->arrVal) {
        if (!item.isObject()) continue;
        ParsedSquadOrder so;
        so.kind = item.getString("kind", "");
        so.unitFilter = item.getString("unitFilter", "all_military");
        so.targetX = item.getInt("targetX", 4000);
        so.targetY = item.getInt("targetY", 4000);
        so.radius = std::max(150, std::min(3000, item.getInt("radius", 700)));
        if (!so.kind.empty()) {
          parsed.orders.push_back(std::move(so));
        }
      }
    }
  }

  out = std::move(parsed);
  return true;
}

static std::string HttpPostLocalhost(const std::string& host, int port, const std::string& path, const std::string& body) {
  std::wstring wHost(host.begin(), host.end());
  std::wstring wPath(path.begin(), path.end());

  HINTERNET hSession = WinHttpOpen(L"CossacksVertexAI/1.0", WINHTTP_ACCESS_TYPE_NO_PROXY, WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0);
  if (!hSession) return "";

  WinHttpSetTimeouts(hSession, 1500, 1500, 3000, 12000);
  HINTERNET hConnect = WinHttpConnect(hSession, wHost.c_str(), static_cast<INTERNET_PORT>(port), 0);
  if (!hConnect) {
    WinHttpCloseHandle(hSession);
    return "";
  }

  HINTERNET hRequest = WinHttpOpenRequest(hConnect, L"POST", wPath.c_str(), nullptr, WINHTTP_NO_REFERER, WINHTTP_DEFAULT_ACCEPT_TYPES, 0);
  if (!hRequest) {
    WinHttpCloseHandle(hConnect);
    WinHttpCloseHandle(hSession);
    return "";
  }

  const wchar_t* headers = L"Content-Type: application/json\r\n";
  BOOL sent = WinHttpSendRequest(
      hRequest,
      headers,
      static_cast<DWORD>(-1),
      const_cast<char*>(body.data()),
      static_cast<DWORD>(body.size()),
      static_cast<DWORD>(body.size()),
      0);

  std::string response;
  if (sent && WinHttpReceiveResponse(hRequest, nullptr)) {
    DWORD statusCode = 0;
    DWORD statusSize = sizeof(statusCode);
    WinHttpQueryHeaders(hRequest, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER, WINHTTP_HEADER_NAME_BY_INDEX, &statusCode, &statusSize, WINHTTP_NO_HEADER_INDEX);
    if (statusCode == 200) {
      DWORD avail = 0;
      while (WinHttpQueryDataAvailable(hRequest, &avail) && avail > 0) {
        std::string chunk(avail, '\0');
        DWORD readBytes = 0;
        if (WinHttpReadData(hRequest, &chunk[0], avail, &readBytes) && readBytes > 0) {
          chunk.resize(readBytes);
          response += chunk;
        } else {
          break;
        }
      }
    }
  }

  WinHttpCloseHandle(hRequest);
  WinHttpCloseHandle(hConnect);
  WinHttpCloseHandle(hSession);
  return response;
}

static DWORD WINAPI BridgeWorkerProc(LPVOID) {
  while (!InterlockedCompareExchange(&g_shuttingDown, 0, 0)) {
    WaitForSingleObject(g_workerWakeEvent, 250);
    if (InterlockedCompareExchange(&g_shuttingDown, 0, 0)) break;

    for (int slot = 0; slot < 8; ++slot) {
      if (InterlockedCompareExchange(&g_shuttingDown, 0, 0)) break;
      std::string payload;
      EnterCriticalSection(&g_cs);
      if (g_slotJobs[slot].pending) {
        payload = g_slotJobs[slot].jsonBody;
      }
      LeaveCriticalSection(&g_cs);

      if (payload.empty()) continue;

      std::string resp = HttpPostLocalhost(g_cfg.host, g_cfg.port, "/decide", payload);
      ParsedDirective parsed;
      bool ok = !resp.empty() && ParseDirectiveJson(resp, parsed);

      EnterCriticalSection(&g_cs);
      if (ok) {
        g_states[slot].activeDirective = std::move(parsed);
      }
      g_slotJobs[slot].pending = false;
      g_slotJobs[slot].jsonBody.clear();
      LeaveCriticalSection(&g_cs);
    }
  }
  return 0;
}

static void EnsureWorkerStarted() {
  if (!g_workerWakeEvent) {
    g_workerWakeEvent = CreateEventA(nullptr, FALSE, FALSE, nullptr);
  }
  if (!g_workerThread && g_workerWakeEvent) {
    g_workerThread = CreateThread(nullptr, 0, BridgeWorkerProc, nullptr, 0, nullptr);
  }
}

static void CollectFriendlyAnchors(
    NationAIState& st,
    int nat,
    std::vector<VisionAnchor>& visAnchors,
    std::vector<FriendlyAnchor>& friendlyClusters) {
  visAnchors.clear();
  friendlyClusters.clear();
  if (!st.dynGroupReady) return;

  auto scanRole = [&](int roleIdx, const char* cat, int sightRadius, bool updateBase) {
    if (!st.roleReady[roleIdx]) return;
    ClearSelection(static_cast<byte>(nat));
    SelectUnitsType(&st.roleObj[roleIdx], static_cast<byte>(nat), false);
    ClearDynGroup(&st.dynGroup);
    SaveSelectedUnits(static_cast<byte>(nat), &st.dynGroup, true);
    int n = GetNUnits(&st.dynGroup);
    if (n > 0) {
      long long sx = 0, sy = 0;
      int valid = 0;
      for (int i = 0; i < n; ++i) {
        OneUnit u;
        if (GetUnitInfo(&st.dynGroup, i, &u)) {
          sx += u.x;
          sy += u.y;
          ++valid;
          if (visAnchors.size() < 24 && (i == 0 || i == n / 2 || i == n - 1)) {
            visAnchors.push_back({u.x, u.y, sightRadius});
          }
        }
      }
      if (valid > 0) {
        int cx = static_cast<int>(sx / valid);
        int cy = static_cast<int>(sy / valid);
        if (updateBase) {
          st.baseCenterX = cx;
          st.baseCenterY = cy;
        }
        friendlyClusters.push_back({cat, valid, cx, cy});
      }
    }
    ClearDynGroup(&st.dynGroup);
    ClearSelection(static_cast<byte>(nat));
  };

  scanRole(ROLE_TOWN_CENTER, "base", 1000, true);
  scanRole(ROLE_TOWER, "base", 1350, false);
  scanRole(ROLE_PEASANT, "base", 650, false);
  scanRole(ROLE_PIKEMAN17, "infantry", 800, false);
  scanRole(ROLE_MUSKETEER17, "infantry", 850, false);
  scanRole(ROLE_MUSKETEER18, "infantry", 850, false);
  scanRole(ROLE_LIGHT_CAVALRY, "cavalry", 1050, false);
  scanRole(ROLE_HEAVY_CAVALRY, "cavalry", 950, false);
  scanRole(ROLE_CANNON, "artillery", 950, false);
  scanRole(ROLE_GALLEY, "navy", 1050, false);

  if (visAnchors.empty()) {
    visAnchors.push_back({st.baseCenterX, st.baseCenterY, 1000});
  }
}

static void ScanFogFilteredEnemies(
    NationAIState& st,
    int myNat,
    bool balloonDone,
    const std::vector<VisionAnchor>& visAnchors,
    std::vector<EnemyIntelEntry>& visibleOut) {
  visibleOut.clear();
  DWORD nowMs = GetTickCount();

  std::vector<VisionAnchor> scanZones = visAnchors;
  if (balloonDone || !g_cfg.fogOfWar) {
    scanZones.clear();
    for (int gx = 1200; gx <= 14000; gx += 2200) {
      for (int gy = 1200; gy <= 14000; gy += 2200) {
        scanZones.push_back({gx, gy, 1600});
      }
    }
  }

  for (int enemy = 0; enemy < 7; ++enemy) {
    if (enemy == myNat) continue;
    for (const auto& anchor : scanZones) {
      GAMEOBJ z = MakeCoordZone(anchor.x, anchor.y, anchor.radius);
      int total = GetUnitsAmount0(&z, static_cast<byte>(enemy));
      if (total <= 0) continue;

      bool merged = false;
      for (auto& existing : visibleOut) {
        if (existing.playerId == enemy &&
            std::abs(existing.x - anchor.x) < 900 &&
            std::abs(existing.y - anchor.y) < 900) {
          existing.totalUnits = std::max(existing.totalUnits, total);
          merged = true;
          break;
        }
      }
      if (!merged && visibleOut.size() < 12) {
        EnemyIntelEntry entry;
        entry.playerId = enemy;
        entry.x = anchor.x;
        entry.y = anchor.y;
        entry.totalUnits = total;
        entry.lastSeenTick = nowMs;
        visibleOut.push_back(entry);

        bool updatedStale = false;
        for (auto& s : st.staleIntel) {
          if (s.playerId == enemy && std::abs(s.x - entry.x) < 1200 && std::abs(s.y - entry.y) < 1200) {
            s = entry;
            updatedStale = true;
            break;
          }
        }
        if (!updatedStale) {
          if (st.staleIntel.size() >= 8) st.staleIntel.erase(st.staleIntel.begin());
          st.staleIntel.push_back(entry);
        }
      }
    }
  }
}

static std::string BuildSnapshotJson(NationAIState& st, int nat) {
  int globalTime = GetGlobalTime();
  DWORD nowMs = GetTickCount();
  int elapsedSec = static_cast<int>((nowMs - st.initWallMs) / 1000);
  int peaceLeft = GetPeaceTimeLeft();

  bool balloonDone = false;
  for (const auto& u : st.upgrades) {
    if (u.id == "BALLOON" && UpgIsDone(const_cast<GAMEOBJ*>(&u.obj))) {
      balloonDone = true;
      break;
    }
  }

  std::vector<VisionAnchor> visAnchors;
  std::vector<FriendlyAnchor> friendlyClusters;
  CollectFriendlyAnchors(st, nat, visAnchors, friendlyClusters);

  std::vector<EnemyIntelEntry> visibleEnemies;
  ScanFogFilteredEnemies(st, nat, balloonDone, visAnchors, visibleEnemies);

  std::string js;
  js.reserve(4096);
  js += "{";
  js += "\"matchId\":";
  vjson::appendEscaped(js, st.matchId.c_str());
  js += ",\"nationSlot\":" + std::to_string(nat);
  js += ",\"nationId\":";
  vjson::appendEscaped(js, st.nation ? st.nation->id : "UNKNOWN");
  js += ",\"nationSuffix\":";
  vjson::appendEscaped(js, st.nation ? st.nation->suffix : "");
  js += ",\"difficulty\":" + std::to_string(GetDifficulty());
  js += ",\"landType\":" + std::to_string(GetLandType());
  js += ",\"startRes\":" + std::to_string(GetStartRes());
  js += ",\"resOnMap\":" + std::to_string(GetResOnMap());
  js += ",\"gameTimeTicks\":" + std::to_string(globalTime);
  js += ",\"elapsedSeconds\":" + std::to_string(elapsedSec);
  js += ",\"peaceTimeLeftSeconds\":" + std::to_string(peaceLeft);
  js += ",\"fogOfWarEnforced\":" + std::string(g_cfg.fogOfWar ? "true" : "false");
  js += ",\"balloonResearched\":" + std::string(balloonDone ? "true" : "false");
  js += ",\"mapCenter\":{\"x\":" + std::to_string(st.mapCenterX) + ",\"y\":" + std::to_string(st.mapCenterY) + "}";
  js += ",\"baseCenter\":{\"x\":" + std::to_string(st.baseCenterX) + ",\"y\":" + std::to_string(st.baseCenterY) + "}";

  js += ",\"resources\":{";
  js += "\"wood\":" + std::to_string(GetMoney(RES_WOOD));
  js += ",\"gold\":" + std::to_string(GetMoney(RES_GOLD));
  js += ",\"stone\":" + std::to_string(GetMoney(RES_STONE));
  js += ",\"food\":" + std::to_string(GetMoney(RES_FOOD));
  js += ",\"iron\":" + std::to_string(GetMoney(RES_IRON));
  js += ",\"coal\":" + std::to_string(GetMoney(RES_COAL));
  js += "}";

  js += ",\"extractionRates\":{";
  js += "\"wood\":" + std::to_string(GetExtraction(RES_WOOD));
  js += ",\"gold\":" + std::to_string(GetExtraction(RES_GOLD));
  js += ",\"stone\":" + std::to_string(GetExtraction(RES_STONE));
  js += ",\"food\":" + std::to_string(GetExtraction(RES_FOOD));
  js += ",\"iron\":" + std::to_string(GetExtraction(RES_IRON));
  js += ",\"coal\":" + std::to_string(GetExtraction(RES_COAL));
  js += "}";

  int peasants = st.roleReady[ROLE_PEASANT] ? GetUnits(&st.roleObj[ROLE_PEASANT]) : GetUnitsByUsage(static_cast<byte>(nat), USAGE_PEASANT);
  int houses = st.roleReady[ROLE_HOUSE] ? GetUnits(&st.roleObj[ROLE_HOUSE]) : GetUnitsByUsage(static_cast<byte>(nat), USAGE_FARM);
  int warriors = GetAmountOfWarriors(static_cast<byte>(nat));
  js += ",\"population\":{\"peasants\":" + std::to_string(peasants) + ",\"warriors\":" + std::to_string(warriors) + ",\"houses\":" + std::to_string(houses) + "}";

  js += ",\"units\":[";
  bool firstUnit = true;
  for (int r = 0; r < ROLE_COUNT; ++r) {
    if (!st.roleReady[r]) continue;
    int cnt = GetUnits(&st.roleObj[r]);
    int rdy = GetReadyUnits(&st.roleObj[r]);
    if (cnt == 0 && r > ROLE_TOWER) continue;
    if (!firstUnit) js += ",";
    firstUnit = false;
    js += "{\"role\":";
    vjson::appendEscaped(js, VERTEX_ROLE_NAMES[r]);
    js += ",\"monsterId\":";
    vjson::appendEscaped(js, st.nation->roles[r]);
    js += ",\"count\":" + std::to_string(cnt);
    js += ",\"readyCount\":" + std::to_string(rdy) + "}";
  }
  js += "]";

  js += ",\"upgrades\":[";
  bool firstUpg = true;
  for (size_t i = 0; i < st.upgrades.size(); ++i) {
    GAMEOBJ* uo = const_cast<GAMEOBJ*>(&st.upgrades[i].obj);
    if (!firstUpg) js += ",";
    firstUpg = false;
    js += "{\"id\":";
    vjson::appendEscaped(js, st.upgrades[i].id.c_str());
    js += ",\"done\":" + std::string(UpgIsDone(uo) ? "true" : "false");
    js += ",\"running\":" + std::string(UpgIsRun(uo) ? "true" : "false");
    js += ",\"enabled\":true}";
  }
  js += "]";

  js += ",\"friendlyClusters\":[";
  for (size_t i = 0; i < friendlyClusters.size(); ++i) {
    if (i > 0) js += ",";
    js += "{\"category\":";
    vjson::appendEscaped(js, friendlyClusters[i].category.c_str());
    js += ",\"count\":" + std::to_string(friendlyClusters[i].count);
    js += ",\"x\":" + std::to_string(friendlyClusters[i].x);
    js += ",\"y\":" + std::to_string(friendlyClusters[i].y) + "}";
  }
  js += "]";

  auto appendEnemyArray = [&](const char* fieldName, const std::vector<EnemyIntelEntry>& list) {
    js += ",\"";
    js += fieldName;
    js += "\":[";
    for (size_t i = 0; i < list.size(); ++i) {
      if (i > 0) js += ",";
      int ageSec = static_cast<int>((nowMs - list[i].lastSeenTick) / 1000);
      js += "{\"playerId\":" + std::to_string(list[i].playerId);
      js += ",\"x\":" + std::to_string(list[i].x);
      js += ",\"y\":" + std::to_string(list[i].y);
      js += ",\"totalUnits\":" + std::to_string(list[i].totalUnits);
      js += ",\"buildings\":" + std::to_string(list[i].buildings);
      js += ",\"infantry\":" + std::to_string(list[i].infantry);
      js += ",\"cavalry\":" + std::to_string(list[i].cavalry);
      js += ",\"artillery\":" + std::to_string(list[i].artillery);
      js += ",\"peasants\":" + std::to_string(list[i].peasants);
      js += ",\"currentlyVisible\":" + std::string(ageSec <= 2 ? "true" : "false");
      js += ",\"ageSeconds\":" + std::to_string(ageSec) + "}";
    }
    js += "]";
  };

  appendEnemyArray("visibleEnemies", visibleEnemies);
  appendEnemyArray("staleEnemyIntel", st.staleIntel);
  js += "}";
  return js;
}

static void ExecuteSquadOrders(NationAIState& st, int nat, const ParsedDirective& dir) {
  if (dir.orders.empty() || !st.nation) return;
  DWORD nowMs = GetTickCount();
  if (nowMs - st.lastSquadExecMs < 4000) return;
  st.lastSquadExecMs = nowMs;

  int peaceLeft = GetPeaceTimeLeft();

  for (const auto& ord : dir.orders) {
    if (peaceLeft > 0 && (ord.kind == "attack_move" || ord.kind == "artillery_bombard")) {
      continue;
    }

    ClearSelection(static_cast<byte>(nat));
    auto addRoleIfReady = [&](int roleIdx) {
      if (st.roleReady[roleIdx]) {
        SelectUnitsType(&st.roleObj[roleIdx], static_cast<byte>(nat), true);
      }
    };

    if (ord.unitFilter == "cavalry" || ord.unitFilter == "all_military") {
      addRoleIfReady(ROLE_LIGHT_CAVALRY);
      addRoleIfReady(ROLE_HEAVY_CAVALRY);
      addRoleIfReady(ROLE_DRAGOON17);
      addRoleIfReady(ROLE_DRAGOON18);
    }
    if (ord.unitFilter == "infantry" || ord.unitFilter == "all_military") {
      addRoleIfReady(ROLE_PIKEMAN17);
      addRoleIfReady(ROLE_PIKEMAN18);
      addRoleIfReady(ROLE_MUSKETEER17);
      addRoleIfReady(ROLE_MUSKETEER18);
      addRoleIfReady(ROLE_SPECIAL_INFANTRY);
      addRoleIfReady(ROLE_GRENADIER);
    }
    if (ord.unitFilter == "artillery" || ord.unitFilter == "all_military") {
      addRoleIfReady(ROLE_CANNON);
      addRoleIfReady(ROLE_MORTAR);
      addRoleIfReady(ROLE_HOWITZER);
    }

    GAMEOBJ dest = MakeCoordZone(ord.targetX, ord.targetY, ord.radius);
    if (ord.kind == "attack_move" || ord.kind == "defend" || ord.kind == "artillery_bombard") {
      SelSendAndKill(static_cast<byte>(nat), &dest, 0, 0);
    } else if (ord.kind == "patrol") {
      Patrol(static_cast<byte>(nat), &dest, 0);
    } else if (ord.kind == "scout") {
      SelSendTo(static_cast<byte>(nat), &dest, 0, 0);
    }
    ClearSelection(static_cast<byte>(nat));
  }
}

static void ExecuteFallbackHeuristics(NationAIState& st) {
  SetPDistribution(7, 5, 4);
  if (st.roleReady[ROLE_MILL]) TryUnit(&st.roleObj[ROLE_MILL], 1, 100, 100);
  if (st.roleReady[ROLE_STOREHOUSE]) TryUnit(&st.roleObj[ROLE_STOREHOUSE], 2, 100, 90);
  if (st.roleReady[ROLE_TOWN_CENTER]) TryUnit(&st.roleObj[ROLE_TOWN_CENTER], 2, 100, 95);
  if (st.roleReady[ROLE_PEASANT]) TryUnit(&st.roleObj[ROLE_PEASANT], 60, 100, 95);
  if (st.roleReady[ROLE_BLACKSMITH]) TryUnit(&st.roleObj[ROLE_BLACKSMITH], 1, 100, 95);
  if (st.roleReady[ROLE_BARRACKS17]) TryUnit(&st.roleObj[ROLE_BARRACKS17], 2, 100, 95);
  if (st.roleReady[ROLE_STABLE]) TryUnit(&st.roleObj[ROLE_STABLE], 1, 100, 90);
  if (st.roleReady[ROLE_ACADEMY]) TryUnit(&st.roleObj[ROLE_ACADEMY], 1, 100, 90);
  if (st.roleReady[ROLE_PIKEMAN17]) TryUnit(&st.roleObj[ROLE_PIKEMAN17], 50, 100, 85);
  if (st.roleReady[ROLE_MUSKETEER17]) TryUnit(&st.roleObj[ROLE_MUSKETEER17], 50, 100, 85);
  if (st.roleReady[ROLE_LIGHT_CAVALRY]) TryUnit(&st.roleObj[ROLE_LIGHT_CAVALRY], 20, 100, 75);
}

static void ExecuteActiveDirective(NationAIState& st, int nat) {
  ParsedDirective dir;
  EnterCriticalSection(&g_cs);
  dir = st.activeDirective;
  LeaveCriticalSection(&g_cs);

  if (!dir.valid) {
    ExecuteFallbackHeuristics(st);
    return;
  }

  SetPDistribution(dir.foodDist, dir.woodDist, dir.stoneDist);
  SetAIProperty(static_cast<byte>(nat), AI_PROP_DEVELOPMENT, dir.propDev ? 1 : 0);
  SetAIProperty(static_cast<byte>(nat), AI_PROP_LAND_BATTLE, dir.propLandBattle ? 1 : 0);
  SetAIProperty(static_cast<byte>(nat), AI_PROP_WATER_BATTLE, dir.propWaterBattle ? 1 : 0);
  SetAIProperty(static_cast<byte>(nat), AI_PROP_MINES_CAPTURE, dir.propMinesCapture ? 1 : 0);
  SetAIProperty(static_cast<byte>(nat), AI_PROP_TOWN_DEFENCE, dir.propTownDefence ? 1 : 0);
  SetAIProperty(static_cast<byte>(nat), AI_PROP_MINES_UPGRADE, dir.propMinesUpgrade ? 1 : 0);
  SetAIProperty(static_cast<byte>(nat), AI_PROP_FAST_DIVERSION, dir.propFastDiversion ? 1 : 0);
  SetDefenseState(dir.posture == "defend" || dir.posture == "turtle" ? 1 : 0);

  if (dir.hasTrade && GetTickCount() - st.lastTradeMs > 8000) {
    if (GetMoney(static_cast<byte>(dir.sellRes)) >= dir.sellAmount) {
      AI_Torg(static_cast<byte>(dir.sellRes), static_cast<byte>(dir.buyRes), dir.sellAmount);
      st.lastTradeMs = GetTickCount();
    }
  }

  if (st.roleReady[ROLE_PEASANT]) {
    TryUnit(&st.roleObj[ROLE_PEASANT], 25, 100, 95);
  }

  for (const auto& b : dir.builds) {
    int roleIdx = FindRoleIndexByName(b.target);
    if (roleIdx >= 0 && st.roleReady[roleIdx]) {
      TryUnit(&st.roleObj[roleIdx], b.maxCount, static_cast<byte>(b.costPercent), static_cast<byte>(b.probability));
    } else if (st.nation) {
      for (int r = 0; r < ROLE_COUNT; ++r) {
        if (st.roleReady[r] && st.nation->roles[r] && EqualsIgnoreCase(b.target.c_str(), st.nation->roles[r])) {
          TryUnit(&st.roleObj[r], b.maxCount, static_cast<byte>(b.costPercent), static_cast<byte>(b.probability));
          break;
        }
      }
    }
  }

  for (const auto& u : dir.upgrades) {
    for (auto& reg : st.upgrades) {
      if (EqualsIgnoreCase(u.upgradeId.c_str(), reg.id.c_str())) {
        TryUpgrade(&reg.obj, u.costPercent, u.probability);
        break;
      }
    }
  }

  ExecuteSquadOrders(st, nat, dir);
}

SCENARIO_EXPORT void InitAI() {
  LoadBridgeConfigOnce();
  EnsureWorkerStarted();

  int nat = GetAINation();
  if (nat < 0 || nat >= 8) return;

  g_states[nat].~NationAIState();
  new (&g_states[nat]) NationAIState();
  InitializeNationSlot(g_states[nat], nat);
}

SCENARIO_EXPORT void ProcessAI() {
  int nat = GetAINation();
  if (nat < 0 || nat >= 8) return;

  NationAIState& st = g_states[nat];
  if (!st.initialized) {
    InitializeNationSlot(st, nat);
  }

  if (st.delegatedToOrig && st.origProcess) {
    st.origProcess();
    return;
  }

  if (!st.nation) {
    st.nation = DetectNationForSlot(nat);
    if (st.nation) {
      InitializeNationSlot(st, nat);
    }
  }

  DWORD nowMs = GetTickCount();
  if (st.lastRequestSentMs == 0 || nowMs - st.lastRequestSentMs >= g_cfg.decisionIntervalMs) {
    bool canDispatch = false;
    EnterCriticalSection(&g_cs);
    canDispatch = !g_slotJobs[nat].pending;
    LeaveCriticalSection(&g_cs);

    if (canDispatch) {
      std::string snapshotJson = BuildSnapshotJson(st, nat);
      EnterCriticalSection(&g_cs);
      if (!g_slotJobs[nat].pending) {
        g_slotJobs[nat].pending = true;
        g_slotJobs[nat].jsonBody = std::move(snapshotJson);
        st.lastRequestSentMs = nowMs;
      }
      LeaveCriticalSection(&g_cs);
      if (g_workerWakeEvent) SetEvent(g_workerWakeEvent);
    }
  }

  ExecuteActiveDirective(st, nat);
}

BOOL WINAPI DllMain(HINSTANCE hinstDLL, DWORD fdwReason, LPVOID) {
  if (fdwReason == DLL_PROCESS_ATTACH) {
    g_selfModule = hinstDLL;
    DisableThreadLibraryCalls(hinstDLL);
    InitializeCriticalSection(&g_cs);
  } else if (fdwReason == DLL_PROCESS_DETACH) {
    InterlockedExchange(&g_shuttingDown, 1);
    if (g_workerWakeEvent) SetEvent(g_workerWakeEvent);
    if (g_workerThread) {
      WaitForSingleObject(g_workerThread, 1000);
      CloseHandle(g_workerThread);
      g_workerThread = nullptr;
    }
    if (g_workerWakeEvent) {
      CloseHandle(g_workerWakeEvent);
      g_workerWakeEvent = nullptr;
    }
    for (int i = 0; i < 8; ++i) {
      if (g_states[i].hOrigDll) {
        FreeLibrary(g_states[i].hOrigDll);
        g_states[i].hOrigDll = nullptr;
      }
    }
    DeleteCriticalSection(&g_cs);
  }
  return TRUE;
}
