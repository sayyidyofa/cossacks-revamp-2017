#ifndef COSSACKS_SCENARIO_API_H
#define COSSACKS_SCENARIO_API_H

// Auto-generated from Cossacks: Back to War 1.42 engine source (ActiveScenary.h / ActiveScenary.cpp)
#include <stdint.h>

typedef unsigned char byte;
typedef unsigned short word;
typedef unsigned long DWORD;

#pragma pack(push, 1)
struct GAMEOBJ {
    word Index;
    word Serial;
    int  Type;
};

struct OneUnit {
    word Index;
    word Serial;
    word Life;
    word MaxLife;
    byte AddDamage;
    byte AddShield;
    word Stage;
    word MaxStage;
    word Kills;
    word NIndex;
    byte Usage;
    byte Building;
    int  x, y;
    byte Reserved[16];
};

struct UnitExCaps {
    int Direction;
    int DestX;
    int DestY;
    int Type;
    char* UnitID;
    int NI;
    int StandTime;
    int OrderType;
};
#pragma pack(pop)

// Resource IDs for GetResource / SetResource / AddResource
#define RES_WOOD  0
#define RES_GOLD  1
#define RES_STONE 2
#define RES_FOOD  3
#define RES_IRON  4
#define RES_COAL  5

#ifdef _WIN32
#define SCENARIO_IMPORT extern "C" __declspec(dllimport)
#define SCENARIO_EXPORT extern "C" __declspec(dllexport)
#else
#define SCENARIO_IMPORT extern "C"
#define SCENARIO_EXPORT extern "C"
#endif

// Entry points called by dmcr.exe:
//   SCENARIO_EXPORT void ProcessScenary(); // Required: called every mission tick
//   SCENARIO_EXPORT void OnInit();         // Optional: called on initialization

SCENARIO_IMPORT void AddResource( byte Nat, byte ID, int Amount );
SCENARIO_IMPORT void AI_Torg( byte SellRes, byte BuyRes, int SellAmount );
SCENARIO_IMPORT void AllowAttack( byte Nat, byte val );
SCENARIO_IMPORT int AskComplexQuestion( int Nx, const char* Name1, byte or1, const char* Name2, byte or2, const char* Quest );
SCENARIO_IMPORT int AskMultilineQuestion( int Nx, const char* Name1, byte or1, const char* Quest );
SCENARIO_IMPORT bool AskQuestion( const char* Name );
SCENARIO_IMPORT void AssignAmountOfMineUpgrades( int MU );
SCENARIO_IMPORT void AssignFormUnit( const char* Name );
SCENARIO_IMPORT void AssignHouse( const char* Name );
SCENARIO_IMPORT void AssignMine( const char* Name );
SCENARIO_IMPORT bool AssignMineUpgrade( word U, const char* Str, word val );
SCENARIO_IMPORT void AssignNation( byte Src, byte Dst );
SCENARIO_IMPORT void AssignPeasant( const char* Name );
SCENARIO_IMPORT void AssignWall( const char* Name );
SCENARIO_IMPORT void AttackBuildingsInZone( GAMEOBJ* ArtGroup, GAMEOBJ* Zone, byte Nat );
SCENARIO_IMPORT void AttackEnemyInZone( GAMEOBJ* Grp, GAMEOBJ* Zone, byte EnmNation );
SCENARIO_IMPORT void AttackZoneByArtillery( GAMEOBJ* ArtGroup, GAMEOBJ* Zone, byte Nat );
SCENARIO_IMPORT void ChangeFriends( byte Nat, byte Flags );
SCENARIO_IMPORT void ChangeUnitParam( GAMEOBJ* Type, byte NI, int AddDamage, int DamType, int AddShield );
SCENARIO_IMPORT bool CheckBuildingsComplete( GAMEOBJ* Buildings );
SCENARIO_IMPORT bool CheckLeaveAbility( byte Nat );
SCENARIO_IMPORT bool CheckProduction( GAMEOBJ* Units );
SCENARIO_IMPORT void ClearLightSpot( byte index );
SCENARIO_IMPORT void ClearSelection( byte Nat );
SCENARIO_IMPORT bool CreateBuilding( byte Nat, GAMEOBJ* Zone, GAMEOBJ* UnitType, GAMEOBJ* DestGroup );
SCENARIO_IMPORT bool CreateObject0( GAMEOBJ* DstObj, GAMEOBJ* Form, GAMEOBJ* UnitType, byte NatID, GAMEOBJ* Zone, byte Direction );
SCENARIO_IMPORT bool CreateZoneNearGroup( GAMEOBJ* DstZone, GAMEOBJ* Zone, GAMEOBJ* Grp, int R );
SCENARIO_IMPORT bool CreateZoneNearUnit( GAMEOBJ* DstZone, GAMEOBJ* Zone, GAMEOBJ* UnitType, byte Nat, int R );
SCENARIO_IMPORT void DisableMission( char MISSID );
SCENARIO_IMPORT void DisableUpgrade( byte Nat, GAMEOBJ* Upg );
SCENARIO_IMPORT void DoMessagesBrief();
SCENARIO_IMPORT void DoNotUseSelInAI( byte Nat );
SCENARIO_IMPORT void EnableMission( char MISSID );
SCENARIO_IMPORT void EnableUnit( byte Nat, GAMEOBJ* Type, bool State );
SCENARIO_IMPORT void EnableUpgrade( byte Nat, GAMEOBJ* Upg );
SCENARIO_IMPORT bool FieldExist();
SCENARIO_IMPORT void FreeTimer( byte ID );
SCENARIO_IMPORT int GetAINation();
SCENARIO_IMPORT int GetAIRegister( int Reg );
SCENARIO_IMPORT int GetAmountOfWarriors( byte Nat );
SCENARIO_IMPORT int GetDied( GAMEOBJ* UnitType, byte Nation );
SCENARIO_IMPORT int GetDiff( byte NI );
SCENARIO_IMPORT int GetDifficulty();
SCENARIO_IMPORT int GetExtraction( byte ResID );
SCENARIO_IMPORT int GetGlobalTime();
SCENARIO_IMPORT int GetKilled( GAMEOBJ* Units );
SCENARIO_IMPORT int GetLandType();
SCENARIO_IMPORT int GetMaxInside( byte Nat );
SCENARIO_IMPORT int GetMaxPeaceTime();
SCENARIO_IMPORT int GetMaxPeasantsInMines();
SCENARIO_IMPORT int GetMoney( byte id );
SCENARIO_IMPORT int GetMyNation();
SCENARIO_IMPORT int GetNInside( byte Nat );
SCENARIO_IMPORT int GetNUnits( GAMEOBJ* Units );
SCENARIO_IMPORT int GetPeaceTimeLeft();
SCENARIO_IMPORT bool GetQuestPressed();
SCENARIO_IMPORT int GetRandomIndex();
SCENARIO_IMPORT int GetReadyAmount( GAMEOBJ* UnitType, byte Nation );
SCENARIO_IMPORT int GetReadyUnits( GAMEOBJ* UnitType );
SCENARIO_IMPORT int GetResOnMap();
SCENARIO_IMPORT int GetResource( byte Nat, byte ID );
SCENARIO_IMPORT int GetStartRes();
SCENARIO_IMPORT int GetTime( byte ID );
SCENARIO_IMPORT int GetTopDst( GAMEOBJ* Z1, GAMEOBJ* Z2 );
SCENARIO_IMPORT int GetTorgResult( byte SellRes, byte BuyRes, int SellAmount );
SCENARIO_IMPORT int GetTotalAmount0( GAMEOBJ* Units );
SCENARIO_IMPORT int GetTotalAmount1( GAMEOBJ* UnitType, byte Nation );
SCENARIO_IMPORT int GetTotalAmount2( GAMEOBJ* Units, GAMEOBJ* UnitType, byte Nation );
SCENARIO_IMPORT int GetUnitCost( byte Nat, GAMEOBJ* UnitType, byte ResID );
SCENARIO_IMPORT bool GetUnitExCaps( int Index, UnitExCaps* CAPS, bool NeedOrderType );
SCENARIO_IMPORT bool GetUnitInfo( GAMEOBJ* Units, int Index, OneUnit* Uni );
SCENARIO_IMPORT int GetUnits( GAMEOBJ* UnitType );
SCENARIO_IMPORT int GetUnitsAmount0( GAMEOBJ* Zone, byte Nation );
SCENARIO_IMPORT int GetUnitsAmount1( GAMEOBJ* Zone, GAMEOBJ* Units );
SCENARIO_IMPORT int GetUnitsAmount2( GAMEOBJ* Zone, GAMEOBJ* UnitType, byte Nation );
SCENARIO_IMPORT int GetUnitsByNation( GAMEOBJ* Units, byte Nat );
SCENARIO_IMPORT int GetUnitsByUsage( byte Nat, byte Usage );
SCENARIO_IMPORT int GetUpgradeCost( byte Nat, GAMEOBJ* Upgrade, byte ResID );
SCENARIO_IMPORT bool GetZoneCoor( GAMEOBJ* Zone, int* x, int* y );
SCENARIO_IMPORT void HINT( GAMEOBJ* Hint, int time );
SCENARIO_IMPORT void InitialUpgrade( const char* Grp, const char* Upgrade );
SCENARIO_IMPORT int InsertUnitToGroup( GAMEOBJ* Src, GAMEOBJ* Dst, int Index );
SCENARIO_IMPORT bool IsUpgradeDoing( GAMEOBJ* Upgrade, byte Nation );
SCENARIO_IMPORT bool IsUpgradeDone( GAMEOBJ* Upgrade, byte Nation );
SCENARIO_IMPORT bool IsUpgradeEnabled( GAMEOBJ* Upgrade, byte Nation );
SCENARIO_IMPORT void LooseGame();
SCENARIO_IMPORT void MissErrorMessage( const char* Header, const char* Message );
SCENARIO_IMPORT bool NationIsErased( byte Nat );
SCENARIO_IMPORT void PastePiece( GAMEOBJ* Zone, const char* Name );
SCENARIO_IMPORT bool Patrol( byte Nat, GAMEOBJ* Zone, byte Dir );
SCENARIO_IMPORT void ProduceOneUnit( byte Nat, GAMEOBJ* UnitType );
SCENARIO_IMPORT void ProduceUnit( GAMEOBJ* Units, GAMEOBJ* UnitType, GAMEOBJ* DestGroup );
SCENARIO_IMPORT void ProduceUnitFast( GAMEOBJ* Units, GAMEOBJ* UnitType, GAMEOBJ* DestGroup, int Speed );
SCENARIO_IMPORT void PushAllUnitsAway( byte Nat );
SCENARIO_IMPORT void PushUnitAway( byte Nat );
SCENARIO_IMPORT void RefreshScreen();
SCENARIO_IMPORT void RegisterDynGroup( GAMEOBJ* Units );
SCENARIO_IMPORT bool RegisterFormation( GAMEOBJ* GOBJ, const char* Name );
SCENARIO_IMPORT bool RegisterSound( GAMEOBJ* GOBJ, const char* Name );
SCENARIO_IMPORT bool RegisterString( GAMEOBJ* GOBJ, const char* ID );
SCENARIO_IMPORT bool RegisterUnits( GAMEOBJ* GOBJ, const char* Name );
SCENARIO_IMPORT bool RegisterUnitsForm( GAMEOBJ* GOBJ, const char* Name );
SCENARIO_IMPORT bool RegisterUnitType( GAMEOBJ* GOBJ, const char* Name );
SCENARIO_IMPORT bool RegisterUpgrade( GAMEOBJ* GOBJ, const char* Name );
SCENARIO_IMPORT void RegisterVar( void* Var, int size );
SCENARIO_IMPORT void RegisterVisibleZone( GAMEOBJ* GOBJ, const char* Name );
SCENARIO_IMPORT void RegisterZone( GAMEOBJ* GOBJ, const char* Name );
SCENARIO_IMPORT void RemoveGroup( GAMEOBJ* Source, GAMEOBJ* Dest );
SCENARIO_IMPORT void RemoveUnitFromGroup( GAMEOBJ* Src, int Index );
SCENARIO_IMPORT void RepairBuildingsBySel( byte Nat, GAMEOBJ* Buildings );
SCENARIO_IMPORT void RunAI( byte Nat );
SCENARIO_IMPORT void RunAIWithPeasants( byte Nat, const char* P_Name );
SCENARIO_IMPORT void RunMapeditor( const char* path );
SCENARIO_IMPORT void RunTimer( byte ID, int Long );
SCENARIO_IMPORT void RunUserMission( const char* path );
SCENARIO_IMPORT bool SafeRegisterUpgrade( GAMEOBJ* GOBJ, const char* Name );
SCENARIO_IMPORT void SaveSelectedUnits( byte NI, GAMEOBJ* Units, bool add );
SCENARIO_IMPORT void SelAttackGroup( byte Nat, GAMEOBJ* Enemy );
SCENARIO_IMPORT void SelAutoKill( byte Nat );
SCENARIO_IMPORT bool SelCenter( GAMEOBJ* DstZone, byte Nat, int R );
SCENARIO_IMPORT void SelChangeNation( byte SrcNat, byte DstNat );
SCENARIO_IMPORT bool SelCloseGates( byte Nat );
SCENARIO_IMPORT bool SelDie( byte Nat );
SCENARIO_IMPORT void SelectBuildingsInZone( byte NI, GAMEOBJ* Zone, GAMEOBJ* UTP, bool Add );
SCENARIO_IMPORT void SelectTypeOfUnitsInZone( GAMEOBJ* Zone, GAMEOBJ* Type, byte Nation, bool add );
SCENARIO_IMPORT void SelectUnits( GAMEOBJ* Units, bool Add );
SCENARIO_IMPORT void SelectUnits1( byte Nat, GAMEOBJ* Units, bool Add );
SCENARIO_IMPORT void SelectUnitsInZone( GAMEOBJ* Zone, byte Nation, bool add );
SCENARIO_IMPORT void SelectUnitsType( GAMEOBJ* UnitsType, byte Nat, bool Add );
SCENARIO_IMPORT void SelErase( byte NI );
SCENARIO_IMPORT bool SelOpenGates( byte Nat );
SCENARIO_IMPORT bool SelSendAndKill( byte Nat, GAMEOBJ* Zone, byte Dir, byte Type );
SCENARIO_IMPORT bool SelSendTo( byte Nat, GAMEOBJ* Zone, byte Dir, byte Type );
SCENARIO_IMPORT void SendUnitsToTransport( byte Nat );
SCENARIO_IMPORT void SET_DEFAULT_MAX_WORKERS( int x );
SCENARIO_IMPORT void SET_MIN_PEASANT_BRIGADE( int x );
SCENARIO_IMPORT void SET_MINE_CAPTURE_RADIUS( int x );
SCENARIO_IMPORT void SET_MINE_UPGRADE1_RADIUS( int x );
SCENARIO_IMPORT void SET_MINE_UPGRADE2_RADIUS( int x );
SCENARIO_IMPORT void SetAIProperty( byte NAT, int Prop, int Val );
SCENARIO_IMPORT void SetAIRegister( int Reg, int Val );
SCENARIO_IMPORT void SetDefenseState( byte State );
SCENARIO_IMPORT void SetDefSettings( int p1, int p2 );
SCENARIO_IMPORT void SetDestPoint( GAMEOBJ* Units, GAMEOBJ* Zone );
SCENARIO_IMPORT void SetLightSpot( GAMEOBJ* Zone, int R, byte index );
SCENARIO_IMPORT void SetLooseText( const char* ID );
SCENARIO_IMPORT void SetMineBalanse( int N, word* Bal );
SCENARIO_IMPORT void SetMinesBuildingRules( int* Table, int NElm );
SCENARIO_IMPORT void SetMinesUpgradeRules( int* Table );
SCENARIO_IMPORT void SetPDistribution( int OnFood, int OnWood, int OnStone );
SCENARIO_IMPORT void SetPlayerName( byte Nat, const char* ID );
SCENARIO_IMPORT void SetReadyState( GAMEOBJ* Units, bool State );
SCENARIO_IMPORT void SetResource( byte Nat, byte ID, int Amount );
SCENARIO_IMPORT void SetStandartVictory();
SCENARIO_IMPORT void SetStandGround( byte Nat, byte val );
SCENARIO_IMPORT void SetStartPoint( GAMEOBJ* Zone );
SCENARIO_IMPORT void SetTrigg( byte ID, byte Val );
SCENARIO_IMPORT void SetTutorial( bool State );
SCENARIO_IMPORT void SetUnitInfo( OneUnit* Uni );
SCENARIO_IMPORT void SetUpgradeLock( byte Res, byte Val );
SCENARIO_IMPORT void SetVictoryText( const char* ID );
SCENARIO_IMPORT void SetWTrigg( byte ID, word Val );
SCENARIO_IMPORT void ShowAlarm( GAMEOBJ* Zone );
SCENARIO_IMPORT void ShowCentralText( const char* ID, int time );
SCENARIO_IMPORT void ShowPage( const char* Name );
SCENARIO_IMPORT void ShowPageParam( const char* Name, ... );
SCENARIO_IMPORT void ShowVictory();
SCENARIO_IMPORT void StartAI( byte Nat, const char* Name, int Land, int Money, int ResOnMap, int Difficulty );
SCENARIO_IMPORT void TakeFood( GAMEOBJ* Units );
SCENARIO_IMPORT void TakeStone( GAMEOBJ* Units );
SCENARIO_IMPORT void TakeWood( GAMEOBJ* Units );
SCENARIO_IMPORT bool TimerDone( byte ID );
SCENARIO_IMPORT bool TimerDoneFirst( byte ID );
SCENARIO_IMPORT bool TimerIsEmpty( byte ID );
SCENARIO_IMPORT byte Trigg( byte ID );
SCENARIO_IMPORT bool TryUnit( GAMEOBJ* UnitType, int Max, byte CostPercent, byte Probability );
SCENARIO_IMPORT bool TryUpgrade( GAMEOBJ* Upgrade, int CostPercent, int Probability );
SCENARIO_IMPORT bool UnitsCenter( GAMEOBJ* DstZone, GAMEOBJ* Units, word R );
SCENARIO_IMPORT bool UpgIsDone( GAMEOBJ* Upgrade );
SCENARIO_IMPORT bool UpgIsRun( GAMEOBJ* Upgrade );
SCENARIO_IMPORT word WTrigg( byte ID );

#endif // COSSACKS_SCENARIO_API_H
