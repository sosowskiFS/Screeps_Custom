// Tick orchestration only. Subsystems own policy; runtime modules own shared data.
require('traveler');
require('combat.tactics');   // installs its creep wrappers (mass attack beside a target; never with an ally in reach)
const memory = require('runtime.memory');
const spawnState = require('spawn.state');
const flags = require('system.flags');
const state = require('system.state');
const defense = require('system.defense');
const spawning = require('system.spawning');
const market = require('system.market');
const creeps = require('system.creeps');
const labs = require('system.labs');
const construction = require('system.construction');
const remoteMining = require('system.remoteMining');
const roads = require('system.roads');
const badRooms = require('system.badRooms');
const expansion = require('system.expansion');
const retire = require('system.retire');
const powerCreeps = require('system.powerCreeps');
const shardX = require('system.shardX');
const safeMode = require('system.safeMode');
const memoryCleanup = require('runtime.memoryCleanup');
const metrics = require('runtime.metrics');
const governor = require('runtime.cpuGovernor');
const heapMemory = require('runtime.heapMemory');
const segments = require('runtime.segments');
require('runtime.console');   // console commands: mem(), roomReport()

const phases = [
    ['flags', flags.handleGameFlags],
    ['state', state.initializeGameState],
    ['safeMode', safeMode.run],   // rooms under construction (no terminal yet)
    ['attackQuads', () => require('system.attackQuads').run()],   // before guardSquads: its boost leases count attack squads
    ['attackDrain', () => require('system.attackDrain').run()],   // nukes and terminal node strikes; before guardSquads too: its boost lease
    ['autoAttack', () => require('system.autoAttack').run()],     // shardX only: opens attack orders on listed players
    ['nodeDefense', () => require('system.nodeDefense').run()],   // terminal nodes beside RCL8 rooms under attack; before guardSquads too: its boost lease
    ['guardSquads', () => require('system.guardSquads').run()],
    ['nukes', () => require('defense.nukes').run()],   // ramparts over what incoming nukes will hit
    ['defense', defense.handleTowersAndRooms],
    ['spawningAndRooms', spawning.handleSpawning],
    ['market', market.handleMarketOperations],
    ['boostRescue', () => { if (Game.time % 10 === 3) require('system.defenseBoost').rescue(); }],   // ranged boosts to rooms under attack
    ['shardX', shardX.run],   // before creeps: creeps arriving on shardX get their memory first
    ['creeps', creeps.handleCreepOperations],
    ['energyFlow', () => require('system.energyFlow').sample()],   // after creeps: this tick's events
    ['guardProgress', () => require('system.guardSquads').publish(false)],
    ['remoteMining', remoteMining.run],
    ['commodities', () => require('system.commodities').run()],   // Seasonal World only
    ['minerals', labs.run],
    ['construction', construction.handleAutoBuildRoomsRegeneration],
    ['roads', roads.run],
    ['swampRoads', () => require('system.swampRoads').run()],   // young rooms: roads only on costly swamp tiles
    ['badRooms', badRooms.update],
    ['promised', () => require('system.promised').run()],   // rooms left to a neighbour: any of ours is unclaimed
    ['expansion', expansion.run],
    ['retire', retire.run],
    ['powerCreeps', powerCreeps.run],
    ['memoryCleanup', memoryCleanup.run],
    ['allies', () => require('system.allies').run()],   // allies (simpleAllies, segment 90): last, after every other terminal send
];
module.exports.loop = function () {
    const started = Game.cpu.getUsed ? Game.cpu.getUsed() : 0;   // what the engine spent before our code
    memory.ensureInitialized();
    heapMemory.attach();   // rebuildable caches live in heap only (runtime.heapMemory)
    segments.attach();     // big, rarely read keys live in RawMemory segments (runtime.segments)
    // Reinitialize scratch accounting even if the previous tick exhausted CPU.
    Memory.RoomsRun = [];
    Memory.NoSpawnNeeded = [];
    Memory.CurrentRoomEnergy = [];
    spawnState.initializeSpawnTracking();
    memory.cleanupCreepMemory();
    spawnState.cleanupSpawnTracking();
    market.handleCPUUnlocking();
    metrics.runPhases(phases);
    // Only with a full bucket, nothing shed, CPU comfortably under the limit and no fight on.
    require('runtime.profile').record('tick.start', started);
    governor.maybeGeneratePixel();
    metrics.cleanupTickMemory();
    metrics.updateCPUAverages();
    segments.detach();
    heapMemory.detach();
};
