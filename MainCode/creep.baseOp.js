const runtimeCache = require('runtime.cache');
const combatIntel = require('combat.intel');
const combat = require('combat.tactics');
const defender = require('creep.combat');
const { findEnergySink, returnIfEmptied } = require('creep.logistics');

// Base operator (power creep). Each tick:
//   1. pick a job if idle (lazily checked, priority-ordered, re-checked every few ticks when idle)
//   2. run the job; when it completes, the next job starts next tick (a second intent of the
//      same type in one tick would cancel the first)
//   3. generate ops only if no other power was used this tick (only one usePower per tick)
//   4. step aside for other creeps, keep the room power-enabled
//   5. take cover from armed hostiles last, so it overrides the job's movement
//
// With armed hostiles in the room (or seen within the last ticks) and the ring closed, it stays behind the walls
// (keepIn): no path and no step onto a tile outside, or onto one they can hit unless one of our ramparts is on it;
// what it can't get to that way is left alone. Caught outside, it runs in. It works on, and goes to renew
// (RENEW_SIEGE ticks before its end), and with nothing to do steps back off the walls. shardX W1N9 (2026-12-30): boxed in by
// our own creeps, HatinU's path round them led out over the wall and through the open to the controller's walls
// (9833920); there, with hostiles 3 tiles off, 'hold the rampart' cancelled every move for 1,340 ticks, the one to the
// power spawn too, and it died of old age at full hits (9835273).
const RESERVED_FOR_OPS = 600;  // carry space kept for ops
// Ops: the operator carries OPS_CARRY. It generates past that while the room's storage holds under
// OPS_STORE (the room's ops bank), deposits what it carries above OPS_CARRY whenever it is at the
// storage, and takes ops from the storage or the terminal back up to OPS_CARRY when a power it would use is
// short of them (FETCH_OPS). Before, it stopped generating at 600 and the rest of the room dumped or sold
// every ops unit that reached a storage or terminal (system.mineralBudget, system.market).
const OPS_CARRY = 600;
const OPS_STORE = 10000;
const OPS_DRY = 100;           // with nothing else to do, under this it fetches some whether a power waits for them or not
const RENEW_AT = 250;
const RENEW_SIEGE = 1000;
const RENEW_LAST = 150;        // ...whatever is in the way
const IDLE_RECHECK = 5;        // ticks between job searches when there is nothing to do
const BUSY_IDLE = 5;           // ticks between maintenance scans when nothing needs energy
const POWER_JOBS = new Set(['OPERATE_EXTENSION', 'OPERATE_SPAWN', 'OPERATE_TOWER', 'REGEN_SOURCE', 'OPERATE_LAB', 'OPERATE_POWER']);

var creep_baseOp = {

    /** @param {PowerCreep} creep **/
    run: function(creep) {
        // Home rooms are assigned by system.powerCreeps. No home yet: wait for one. Assigned
        // elsewhere (a new room, or one freed by a retirement): walk there first.
        const home = creep.memory.homeRoom;
        if (!home) return;
        if (creep.room.name !== home) {
            creep.travelTo(new RoomPosition(25, 25, home), { range: 20 });
            return;
        }
        if (!creep.memory.initialSetup || Game.time % 10000 == 0) {
            setupCreepMemory(creep);
        }

        const totalOps = creep.store[RESOURCE_OPS] || 0;
        const measure = require('runtime.profile').measure;
        const threats = measure('op.threats', () => reachingThreats(creep));

        const ring = measure('op.ring', () => keepIn(creep));

        // Renewal first, unless that means walking into a fight (still renew when nearly dead).
        const last = creep.ticksToLive <= RENEW_LAST;
        if (creep.ticksToLive <= (ring ? RENEW_SIEGE : RENEW_AT) && Memory.powerSpawnList[creep.room.name] && (ring || !threats.length || last)) {
            const powerSpawn = Game.getObjectById(Memory.powerSpawnList[creep.room.name][0]);
            if (powerSpawn && ring && last && !ring.reaches(powerSpawn.pos, 1)) ring.release();   // it dies in here otherwise
            // (Never held back by the cover below: that is how HatinU died.)
            if (powerSpawn && handleRenewal(creep, powerSpawn)) return;
        }
        if (ring && ring.comeIn()) return;

        const underAttack = Memory.roomsUnderAttack.indexOf(creep.room.name) !== -1;
        if (!creep.memory.jobFocus && (underAttack || Game.time >= (creep.memory.nextJobCheck || 0))) {
            creep.memory.jobFocus = measure('op.find', () => findNeededWork(creep, totalOps));
            if (creep.memory.jobFocus) {
                creep.memory.structureTarget = undefined;
            } else {
                creep.memory.nextJobCheck = Game.time + IDLE_RECHECK;
            }
        }

        const job = creep.memory.jobFocus;
        let usedPower = false;
        let completed = false;
        switch (job) {
            case 'FETCH_OPS':
                completed = fetchOps(creep);
                break;
            case 'OPERATE_EXTENSION':
                if (creep.powers[PWR_OPERATE_EXTENSION].cooldown <= 0) {
                    completed = usedPower = handlePowerUsage(creep, PWR_OPERATE_EXTENSION, creep.room.storage, 3);
                } else {
                    completed = true;
                }
                break;
            case 'OPERATE_SPAWN':
                completed = usedPower = handlePowerUsage(creep, PWR_OPERATE_SPAWN, getNeededSpawn(creep), 3);
                break;
            case 'OPERATE_TOWER':
                completed = usedPower = handlePowerUsage(creep, PWR_OPERATE_TOWER, getNeededTower(creep), 3);
                break;
            case 'REGEN_SOURCE':
                if (creep.powers[PWR_REGEN_SOURCE].cooldown <= 0) {
                    completed = usedPower = handlePowerUsage(creep, PWR_REGEN_SOURCE, getNeededSource(creep), 3);
                } else {
                    completed = true;
                }
                break;
            case 'OPERATE_LAB':
                completed = usedPower = handlePowerUsage(creep, PWR_OPERATE_LAB, getNeededLab(creep), 3);
                break;
            case 'OPERATE_POWER':
                completed = usedPower = handlePowerUsage(creep, PWR_OPERATE_POWER, getNeededPower(creep), 3);
                break;
            case 'FILL_SPAWNS':
                completed = handleEnergyFillJob(creep);
                break;
            case 'FILL_POWER':
                completed = handlePowerFillJob(creep);
                break;
            case 'BOOST_LABS':
                completed = handleBoostLabJob(creep);
                usedPower = !!creep._usedPower;
                break;
            default:
                measure('op.busy', () => handleBusyWork(creep));
                break;
        }
        if (completed) {
            creep.memory.jobFocus = undefined;
            creep.memory.nextJobCheck = 0; // look for the next job next tick
            // A power job used no transfer/withdraw intents, so busywork can still run this tick.
            if (POWER_JOBS.has(job)) {
                handleBusyWork(creep);
            }
        }

        if (!usedPower && generateOps(creep, totalOps) && creep.powers[PWR_GENERATE_OPS] && creep.powers[PWR_GENERATE_OPS].cooldown <= 0) {
            creep.usePower(PWR_GENERATE_OPS);
        }

        measure('op.after', () => {
            handleMovementCoordination(creep);
            handleRoomPowerEnable(creep);
            if (ring) ring.stepBack(threats);
            else handleHostileAvoidance(creep, threats);
        });
    }
};

// ---------------------------------------------------------------- behind the walls
const cheb = (ax, ay, bx, by) => Math.max(Math.abs(ax - bx), Math.abs(ay - by));
const STEPS = [null, [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]];
// Null with nobody armed about, in safe mode, or without a closed ring. Else its travelTo and move are held to the inside
// for this tick, and: reaches(pos, range), can it get that near from in here; release(), let it go anywhere;
// comeIn(), outside or cut off from the base: true while it is on its way in; stepBack(threats), out of their reach.
function keepIn(creep) {
    const room = creep.room;
    if (!room.controller || !room.controller.my || room.controller.safeMode > 0) return null;
    const shelter = require('defense.shelter'), held = shelter.state(room);   // held: those seen a moment ago too (border hoppers)
    const armed = combatIntel.roomIntel(room).threats;
    if (!armed.length && !held) return null;
    const outside = defender.insideRing(room);
    if (!outside) return null;
    const KEY = (x, y) => x * 50 + y, here = KEY(creep.pos.x, creep.pos.y);
    const reach = armed.map(t => ({ x: t.pos.x, y: t.pos.y, r: threatReach(t) })).filter(t => t.r > 0);
    const ramparts = new Set(runtimeCache.find(room, FIND_MY_STRUCTURES, { filter: { structureType: STRUCTURE_RAMPART } }).map(r => KEY(r.pos.x, r.pos.y)));
    const exposed = k => !ramparts.has(k) && reach.some(t => cheb(t.x, t.y, Math.floor(k / 50), k % 50) <= t.r);
    const barred = k => !!outside[k] || exposed(k);
    // (Through the defenders and repairers, who change places with it: traveler.mayDisplace.)
    const matrix = require('traveler').Traveler.passMatrix(creep, room), terrain = room.getTerrain();
    const s = { outside, danger: held ? held.danger : armed.map(t => ({ x: t.pos.x, y: t.pos.y })), matrix, pockets: null };
    let from = null;                    // tile -> the one before it, over the tiles it may use
    const flood = () => {
        if (from) return from;
        from = new Map([[here, -1]]);
        for (const k of from.keys()) {
            const x = Math.floor(k / 50), y = k % 50;
            for (const [dx, dy] of STEPS.slice(1)) {
                const nx = x + dx, ny = y + dy, n = KEY(nx, ny);
                if (nx < 0 || ny < 0 || nx > 49 || ny > 49 || from.has(n) || barred(n) || matrix.get(nx, ny) >= 255 || terrain.get(nx, ny) & TERRAIN_MASK_WALL) continue;
                from.set(n, k);
            }
        }
        return from;
    };
    const reaches = (pos, range) => {
        for (let x = Math.max(0, pos.x - range); x <= Math.min(49, pos.x + range); x++) for (let y = Math.max(0, pos.y - range); y <= Math.min(49, pos.y + range); y++) if (flood().has(KEY(x, y))) return true;
        return false;
    };
    const move = creep.move, travelTo = creep.travelTo;
    let stepped = false, free = false;
    creep.move = function (direction) {
        const d = STEPS[direction];
        if (d && !free) {
            const x = creep.pos.x + d[0], y = creep.pos.y + d[1], k = KEY(x, y);
            if (x < 0 || y < 0 || x > 49 || y > 49 || outside[k] || (exposed(k) && !exposed(here))) {
                if (creep.memory._trav) delete creep.memory._trav.path;   // planned before they came: afresh
                return ERR_NO_PATH;
            }
        }
        const result = move.apply(this, arguments);
        if (result === OK) stepped = true;
        return result;
    };
    creep.travelTo = function (target, options = {}) {
        if (free) return travelTo.call(this, target, options);
        const pos = target.pos || target;
        if (!reaches(pos, Math.max(1, options.range || 0))) {
            creep.memory.jobFocus = undefined;
            creep.memory.structureTarget = undefined;
            return ERR_NO_PATH;
        }
        return travelTo.call(this, target, Object.assign({}, options, { maxRooms: 1, roomCallback: (name, m) => {
            const out = (options.roomCallback && options.roomCallback(name, m)) || m;
            if (name === room.name && out) for (let k = 0; k < 2500; k++) if (k !== here && barred(k)) out.set(Math.floor(k / 50), k % 50, 255);
            return out;
        } }));
    };
    creep._reaches = reaches;           // the job search leaves out what it can't get to
    const release = () => { free = true; };
    return {
        reaches, release,
        comeIn() {
            const base = room.storage || room.terminal;
            if (!base) return false;
            const pockets = shelter.pocketsOf(room, s), b = base.pos;
            let core = 0;
            for (const [dx, dy] of STEPS.slice(1)) core = core || pockets[KEY(b.x + dx, b.y + dy)];
            if (!core || (!outside[here] && pockets[here] === core)) return false;
            // In another walled pocket: only once the open ground between is clear.
            if (!outside[here] && !shelter.routeSafe(room, s, creep.pos, b, 1)) return false;
            release();
            const going = shelter.runIn(creep, room, s, core) || (!!outside[here] && shelter.runIn(creep, room, s));
            delete creep.memory.pent;
            if (!going) free = false;
            return going;
        },
        stepBack(threats) {
            if (!threats.length || stepped) return;
            const way = flood();
            for (const k of way.keys()) {
                if (k === here || ramparts.has(k)) continue;      // (none of them exposed: flood leaves those out)
                let next = k;
                while (way.get(next) !== here) next = way.get(next);
                creep.move(STEPS.findIndex(d => d && KEY(creep.pos.x + d[0], creep.pos.y + d[1]) === next));
                return;
            }
            if (!ramparts.has(here)) handleHostileAvoidance(creep, threats);
        },
    };
}
// Can the operator use a power on it (range 3) from where it may go?
function inReach(creep, target) { return !creep._reaches || !target.pos || creep._reaches(target.pos, 3); }

// Generate ops: below OPS_CARRY carried, or the storage short of OPS_STORE (and room to carry them).
function generateOps(creep, totalOps) {
    if (totalOps < OPS_CARRY) return true;
    const storage = creep.room.storage;
    if (!storage || (storage.store[RESOURCE_OPS] || 0) >= OPS_STORE) return false;
    return creep.store.getFreeCapacity() > 0;
}
// At the storage carrying more than OPS_CARRY: the rest into it. True when it acted (transfer used).
function depositOps(creep) {
    const storage = creep.room.storage;
    const extra = (creep.store[RESOURCE_OPS] || 0) - OPS_CARRY;
    if (!storage || extra <= 0 || !creep.pos.isNearTo(storage)) return false;
    const amount = Math.min(extra, storage.store.getFreeCapacity(RESOURCE_OPS));
    return amount > 0 && creep.transfer(storage, RESOURCE_OPS, amount) === OK;
}
// Where it takes ops from: the storage if that holds what it is short of, else whichever of storage and terminal holds more,
// of those it can get to (keepIn). null: none in either. shardX W1N9, 2026-12-30: only the storage was looked in, and HatinU
// stood beside a terminal with 5,232 carrying 2, its storage empty.
function opsStore(creep) {
    const short = OPS_CARRY - (creep.store[RESOURCE_OPS] || 0), held = s => s.store[RESOURCE_OPS] || 0;
    const from = [creep.room.storage, creep.room.terminal].filter(s => s && s.my !== false && held(s) > 0 && (!creep._reaches || !s.pos || creep._reaches(s.pos, 1)));
    return from.find(s => held(s) >= short) || from.sort((a, b) => held(b) - held(a))[0] || null;
}
// FETCH_OPS: up to OPS_CARRY from there. True when done (or nothing to take).
function fetchOps(creep) {
    const store = opsStore(creep);
    const amount = store ? Math.min(OPS_CARRY - (creep.store[RESOURCE_OPS] || 0), store.store[RESOURCE_OPS], creep.store.getFreeCapacity()) : 0;
    if (amount <= 0) return true;
    const result = creep.withdraw(store, RESOURCE_OPS, amount);
    if (result === ERR_NOT_IN_RANGE) {
        creep.travelTo(store, { range: 1, ignoreRoads: true, maxRooms: 1 });
        return false;
    }
    return true;
}
// Ops to fetch (the operator below OPS_CARRY).
function opsToFetch(creep, totalOps) {
    return totalOps < OPS_CARRY && !!opsStore(creep);
}

function setupCreepMemory(creep) {
    // Initialize spawn list
    // Towers and spawns are looked up from the per-tick structure cache (no id lists in memory).

    // Create room operator flag if needed
    if (!Game.flags[creep.room.name + "RoomOperator"]) {
        creep.room.createFlag(46, 2, creep.room.name + "RoomOperator");
    }

    // Set link source if available
    const hubLink = require('system.links').storageLink(creep.room);   // the storage receiver
    if (hubLink) creep.memory.linkSource = hubLink.id;

    // Clear job focus on setup
    creep.memory.jobFocus = undefined;
    creep.memory.initialSetup = true;
}

function powerReady(creep, power, ops) {
    const info = creep.powers && creep.powers[power];
    return !!info && info.cooldown <= 0 && ops >= (POWER_INFO[power].ops || 0);
}

// Priority-ordered job list. Conditions are functions so only the checks up to the first
// match run (the old array literal evaluated every lookup on every idle tick).
function findNeededWork(creep, totalOps) {
    const room = creep.room;
    // Each check is given the ops to judge by: what it carries, or (to see whether ops are all that
    // stops it) unlimited. A power short only of ops is fetched for first (FETCH_OPS).
    const underAttack = Memory.roomsUnderAttack.includes(room.name) && !Memory.roomsPrepSalvager.includes(room.name);
    const powerSpawnId = Memory.powerSpawnList[room.name] && Memory.powerSpawnList[room.name][0];
    const workChecks = [
        // Defence first: a boosted tower matters more than anything else during an attack.
        ['OPERATE_TOWER', ops => underAttack && powerReady(creep, PWR_OPERATE_TOWER, ops) && getNeededTower(creep)],
        ['OPERATE_EXTENSION', ops => extensionPowerWanted(creep, ops)],
        // Level 5 OPERATE_EXTENSION fills every extension; spawns still need hand filling.
        ['FILL_SPAWNS', () => creep.powers[PWR_OPERATE_EXTENSION] && creep.powers[PWR_OPERATE_EXTENSION].level >= 5 &&
            spawnDeficit(room) > 0],
        // Spawns only with ops to spare (600 carried): not a reason to fetch. Ahead of the boost labs: an attack
        // squad's members spawn faster, and the labs are loaded between uses (BOOST_LABS fires both powers
        // in range and gives way to them otherwise).
        ['OPERATE_SPAWN', ops => spawnPowerWanted(creep, ops, totalOps)],
        // Boost labs leased for quads (system.guardBoosts: the attack's, the guards'): load their compounds
        // and energy, take a wrong mineral out, beside the lab worker, so members boost and leave sooner.
        ['BOOST_LABS', () => (boostCarry(creep) >= 50 || Object.keys(creep.store).some(r => r !== RESOURCE_OPS && creep.store[r] > 0)) &&
            !!require('system.guardBoosts').labTask(room)],
        // Not while the storage is overflowing anyway: level 5 regen adds ~17 a tick per source, and
        // shard1 E19N59 sat at 1.07M stored with half its income from it.
        ['REGEN_SOURCE', ops => powerReady(creep, PWR_REGEN_SOURCE, ops) && regenWanted(room) && getNeededSource(creep)],
        ['OPERATE_LAB', ops => powerReady(creep, PWR_OPERATE_LAB, ops) && !Game.flags[room.name + "WarBoosts"] && getNeededLab(creep)],
        ['OPERATE_POWER', ops => powerReady(creep, PWR_OPERATE_POWER, ops) && room.storage &&
            room.storage.store[RESOURCE_POWER] >= 100 && getNeededPower(creep)],
        ['FILL_POWER', () => {
            if (!room.storage || room.storage.store[RESOURCE_POWER] < 100 || !powerSpawnId) return false;
            if (creep.store.getCapacity() - creep.store.getUsedCapacity() - RESERVED_FOR_OPS < 100) return false;
            const powerSpawn = Game.getObjectById(powerSpawnId);
            return powerSpawn && powerSpawn.store[RESOURCE_POWER] <= 5;
        }],
    ];

    const canFetch = opsToFetch(creep, totalOps);
    for (const [job, condition] of workChecks) {
        if (condition(totalOps)) return job;
        if (canFetch && POWER_JOBS.has(job) && condition(Infinity)) return 'FETCH_OPS';
    }
    return canFetch && totalOps < OPS_DRY && creep.store.getFreeCapacity() > 0 ? 'FETCH_OPS' : undefined;
}

// The extension and spawn powers' conditions, shared by the job search and BOOST_LABS.
function extensionPowerWanted(creep, ops) {
    const room = creep.room;
    return powerReady(creep, PWR_OPERATE_EXTENSION, ops) && !!room.storage && room.energyAvailable < room.energyCapacityAvailable - 900;
}
function spawnPowerWanted(creep, ops, carried = creep.store[RESOURCE_OPS] || 0) {
    return powerReady(creep, PWR_OPERATE_SPAWN, ops) && (require('system.attackQuads').spawningFrom(creep.room.name) || carried >= 600) &&
        carried >= 100 && getNeededSpawn(creep);
}

function spawnDeficit(room) {
    let deficit = 0;
    for (const spawn of runtimeCache.find(room, FIND_MY_STRUCTURES, { filter: { structureType: STRUCTURE_SPAWN } })) {
        deficit += spawn.store.getFreeCapacity(RESOURCE_ENERGY);
    }
    return deficit;
}

function getNeededPower(creep) {
    if (!Memory.powerSpawnList[creep.room.name]) return undefined;

    const powerSpawn = Game.getObjectById(Memory.powerSpawnList[creep.room.name][0]);
    if (!powerSpawn) return undefined;

    return hasEffectActive(powerSpawn, PWR_OPERATE_POWER) ? undefined : powerSpawn;
}

function getNeededSource(creep) {
    let sourceNum = 0;
    for (let sourceID in Memory.sourceList[creep.room.name]) {
        if (sourceNum >= 1 &&
            Memory.roomsUnderAttack.includes(creep.room.name) &&
            !Memory.roomsPrepSalvager.includes(creep.room.name)) {
            continue; // Under attack, do not leave base
        }

        const thisSource = Game.getObjectById(Memory.sourceList[creep.room.name][sourceID]);
        if (thisSource && !hasEffectActive(thisSource, PWR_REGEN_SOURCE, 25) && inReach(creep, thisSource)) {
            return thisSource;
        }
        sourceNum += 1;
    }
    return undefined;
}

const REGEN_SOURCE_BELOW = 500000;   // storage energy at which source regeneration stops
function regenWanted(room) {
    return !room.storage || (room.storage.store[RESOURCE_ENERGY] || 0) < REGEN_SOURCE_BELOW;
}

function getNeededTower(creep) {
    for (const thisTower of runtimeCache.find(creep.room, FIND_MY_STRUCTURES, { filter: { structureType: STRUCTURE_TOWER } })) {
        if (thisTower && !hasEffectActive(thisTower, PWR_OPERATE_TOWER) && inReach(creep, thisTower)) {
            return thisTower;
        }
    }
    return undefined;
}

function getNeededLab(creep) {
    // Labs the room's reaction is running in (system.labLayout), never the reagent labs.
    return require('system.labLayout').operateTargets(creep.room.name).find(lab => !hasEffectActive(lab, PWR_OPERATE_LAB) && inReach(creep, lab));
}

function getNeededSpawn(creep) {
    for (const thisSpawn of runtimeCache.find(creep.room, FIND_MY_STRUCTURES, { filter: { structureType: STRUCTURE_SPAWN } })) {
        if (thisSpawn && !hasEffectActive(thisSpawn, PWR_OPERATE_SPAWN) && inReach(creep, thisSpawn)) {
            return thisSpawn;
        }
    }
    return undefined;
}

// Helper function to check if a structure has an active power effect
function hasEffectActive(structure, powerType, minTimeRemaining = 0) {
    if (!structure.effects) return false;

    for (let effect of structure.effects) {
        if (effect.effect === powerType && effect.ticksRemaining > minTimeRemaining) {
            return true;
        }
    }
    return false;
}

// Returns true when the power was used (job complete). A missing target also ends the job.
function handlePowerUsage(creep, powerType, target, range = 3) {
    if (!target) {
        creep.memory.jobFocus = undefined;
        return false;
    }

    const useResult = creep.usePower(powerType, target);
    if (useResult == ERR_NOT_IN_RANGE) {
        creep.travelTo(target, {
            range: range,
            ignoreRoads: true,
            maxRooms: 1
        });
        return false;
    }
    if (useResult != OK) {
        creep.memory.jobFocus = undefined; // e.g. not enough ops: drop it, re-evaluate next tick
        if (useResult === ERR_NOT_ENOUGH_RESOURCES) creep.memory.nextJobCheck = 0;   // fetch ops (FETCH_OPS) next tick
    }
    return useResult == OK;
}

function handleRenewal(creep, powerSpawn) {
    const renewResult = creep.renew(powerSpawn);
    if (renewResult == ERR_NOT_IN_RANGE) {
        // Still handling renewal (unless it can't get there: then it works on)
        return creep.travelTo(powerSpawn, { ignoreRoads: true, maxRooms: 1 }) !== ERR_NO_PATH;
    }
    return renewResult == OK;
}

// Fill spawns by hand (level 5 OPERATE_EXTENSION covers extensions). Carries exactly the spawn
// deficit, so it no longer hauls energy for extensions it never fills.
function handleEnergyFillJob(creep) {
    const deficit = spawnDeficit(creep.room);
    if (deficit <= 0) {
        return true;
    }
    const carryRoom = creep.store.getCapacity() - RESERVED_FOR_OPS - creep.store.getUsedCapacity() + creep.store[RESOURCE_ENERGY];
    const wanted = Math.min(deficit, carryRoom);
    if (wanted <= 0 && !creep.store[RESOURCE_ENERGY]) {
        return true; // no room to carry energy (full of ops/power): let other jobs run
    }
    if (creep.store[RESOURCE_ENERGY] < wanted) {
        withdrawEnergyForJob(creep);
        return false;
    }
    return fillTargetStructures(creep);
}

function handlePowerFillJob(creep) {
    const availableCapacity = creep.store.getCapacity() - RESERVED_FOR_OPS - creep.store.getUsedCapacity();

    if (!creep.store[RESOURCE_POWER]) {
        const withdrawAmount = Math.min(100, availableCapacity);
        if (withdrawAmount <= 0) {
            return true; // Can't carry any
        }
        const withdrawResult = creep.withdraw(creep.room.storage, RESOURCE_POWER, withdrawAmount);
        if (withdrawResult == ERR_NOT_IN_RANGE) {
            creep.travelTo(creep.room.storage, {
                ignoreRoads: true,
                maxRooms: 1
            });
        } else if (withdrawResult == ERR_FULL || withdrawResult == ERR_NOT_ENOUGH_RESOURCES) {
            return true;
        }
        return false; // Still gathering power
    }
    const pSpawn = Game.getObjectById(Memory.powerSpawnList[creep.room.name][0]);
    if (!pSpawn) {
        return true; // No power spawn, job completed
    }
    const transferResult = creep.transfer(pSpawn, RESOURCE_POWER);
    if (transferResult == ERR_NOT_IN_RANGE) {
        creep.travelTo(pSpawn, {
            maxRooms: 1,
            ignoreRoads: true
        });
        return false; // Still moving to target
    }
    return transferResult == OK || transferResult == ERR_FULL;
}

// What the operator can carry for the boost labs: its free space, less what it keeps for ops.
function boostCarry(creep) {
    const ops = creep.store[RESOURCE_OPS] || 0;
    return creep.store.getFreeCapacity() - Math.max(0, RESERVED_FOR_OPS - ops);
}
// BOOST_LABS: one leg of the next lab task a tick (system.guardBoosts.labTask). Anything it carries
// besides ops goes to the task's lab when that is what the lab wants, else back to the terminal or storage
// (energy from busywork included). Done when there is nothing left to do or carry.
function handleBoostLabJob(creep) {
    const room = creep.room;
    // The extension and spawn powers keep going while it hauls: one in range (3) is used this tick on the
    // way (one power a tick); one out of range ends the job, and the job search puts the power first.
    const ops = creep.store[RESOURCE_OPS] || 0;
    const powers = [[PWR_OPERATE_EXTENSION, extensionPowerWanted(creep, ops) && room.storage], [PWR_OPERATE_SPAWN, spawnPowerWanted(creep, ops)]];
    for (const [power, target] of powers) {
        if (!target) continue;
        if (!creep.pos.inRangeTo(target, 3)) return true;
        if (creep.usePower(power, target) === OK) creep._usedPower = true;
        break;
    }
    const task = require('system.guardBoosts').labTask(room);
    const carried = Object.keys(creep.store).find(r => r !== RESOURCE_OPS && creep.store[r] > 0);
    if (carried) {
        if (task && task.kind === 'fill' && task.resource === carried) {
            const result = creep.transfer(task.lab, carried, Math.min(creep.store[carried], task.lab.store.getFreeCapacity(carried) || creep.store[carried]));
            if (result === ERR_NOT_IN_RANGE) creep.travelTo(task.lab, { range: 1, maxRooms: 1, ignoreRoads: true });
            return false;
        }
        const back = [room.terminal, room.storage].find(s => s && s.store.getFreeCapacity(carried) > 0);
        if (!back) return true;
        if (creep.transfer(back, carried) === ERR_NOT_IN_RANGE) creep.travelTo(back, { range: 1, maxRooms: 1, ignoreRoads: true });
        return false;
    }
    if (!task) return true;
    const space = boostCarry(creep);
    if (space < 50) return true;
    const from = task.kind === 'flush' ? task.lab : task.from;
    const result = creep.withdraw(from, task.resource, Math.min(space, task.amount));
    if (result === ERR_NOT_IN_RANGE) creep.travelTo(from, { range: 1, maxRooms: 1, ignoreRoads: true });
    else if (result !== OK) return true;
    return false;
}

function handleBusyWork(creep) {
    if (depositOps(creep)) return;   // ops above OPS_CARRY go into the storage when it is there
    if (creep.memory.busyIdleUntil && Game.time < creep.memory.busyIdleUntil) {
        // Nothing needed energy a moment ago: wait off the storage's and terminal's tiles (room.chokepoints.clearTile).
        // It idled on E19N44's last free storage tile, and a power creep is never swapped out of the way.
        require('room.chokepoints').clearTile(creep);
        return;
    }
    if (!creep.store[RESOURCE_ENERGY]) {
        withdrawEnergyForJob(creep);
        return;
    }
    if (performMaintenanceTasks(creep)) {
        delete creep.memory.busyIdleUntil;
        return;
    }
    // Nothing to fill: top up for future jobs, or rest a few ticks if already topped up.
    if (!withdrawEnergyForJob(creep)) {
        creep.memory.busyIdleUntil = Game.time + BUSY_IDLE;
        require('room.chokepoints').clearTile(creep);
    }
}

// Returns false when there is nothing to withdraw (already carrying a full load).
function withdrawEnergyForJob(creep) {
    const neededAmount = creep.store.getCapacity() - RESERVED_FOR_OPS - creep.store.getUsedCapacity() - 6;
    creep.memory.structureTarget = undefined;
    if (neededAmount <= 0) {
        return false;
    }

    // Check overflow link first
    const linkTarget = creep.memory.linkSource ? Game.getObjectById(creep.memory.linkSource) : undefined;

    if (linkTarget && linkTarget.store[RESOURCE_ENERGY] >= 400) {
        if (creep.withdraw(linkTarget, RESOURCE_ENERGY) == ERR_NOT_IN_RANGE) {
            creep.travelTo(linkTarget, { ignoreRoads: true, maxRooms: 1 });
        }
        return true;
    }
    return withdrawFromStorageOrTerminal(creep, neededAmount);
}

function withdrawFromStorageOrTerminal(creep, neededAmount) {
    let storageTarget = creep.room.storage;

    // Prefer terminal in certain conditions
    if (creep.room.terminal) {
        const storageEnergy = (storageTarget && storageTarget.store[RESOURCE_ENERGY]) || 0;
        const terminalEnergy = creep.room.terminal.store[RESOURCE_ENERGY] || 0;

        if ((storageEnergy < require('creep.logistics').TERMINAL_FIRST_BELOW && terminalEnergy > 0) ||
            (storageEnergy < 250000 && terminalEnergy > require('system.siegeWatch').terminalEnergyGoal(creep.room) + 1000)) {
            storageTarget = creep.room.terminal;
        }
    }

    if (!storageTarget || !storageTarget.store[RESOURCE_ENERGY]) {
        return false;
    }
    const amount = Math.min(neededAmount, storageTarget.store[RESOURCE_ENERGY]);
    if (creep.withdraw(storageTarget, RESOURCE_ENERGY, amount) == ERR_NOT_IN_RANGE) {
        creep.travelTo(storageTarget, { ignoreRoads: true, maxRooms: 1 });
    }
    return true;
}

function fillTargetStructures(creep) {
    let target = Game.getObjectById(creep.memory.structureTarget);
    if (!target || target.store.getFreeCapacity(RESOURCE_ENERGY) <= 0) {
        target = findEnergySink(creep, [STRUCTURE_SPAWN]);
        creep.memory.structureTarget = target ? target.id : undefined;
    }
    if (!target) {
        return true; // No spawn needs energy
    }
    const result = creep.transfer(target, RESOURCE_ENERGY);
    if (result == ERR_NOT_IN_RANGE) {
        creep.travelTo(target, { ignoreRoads: true, maxRooms: 1 });
        return false;
    }
    creep.memory.structureTarget = undefined;
    // Done once this spawn is filled and no other spawn still needs energy after it.
    const done = spawnDeficit(creep.room) - Math.min(creep.store[RESOURCE_ENERGY], target.store.getFreeCapacity(RESOURCE_ENERGY)) <= 0;
    // More to fill but this emptied it: head back to storage on the same tick.
    if (result == OK && !done) returnIfEmptied(creep, target, { ignoreRoads: true, maxRooms: 1 }, 0, creep.room.storage);
    return done;
}

// One transfer per tick: a successful transfer ends the tick's maintenance (the old version
// recursed and issued a second transfer, which cancelled the first).
function performMaintenanceTasks(creep) {
    if (creep.memory.structureTarget) {
        const target = Game.getObjectById(creep.memory.structureTarget);
        if (target && target.store.getFreeCapacity(RESOURCE_ENERGY) > 0) {
            const result = creep.transfer(target, RESOURCE_ENERGY);
            if (result == ERR_NOT_IN_RANGE) {
                creep.travelTo(target, { ignoreRoads: true, maxRooms: 1 });
                return true;
            }
            creep.memory.structureTarget = undefined;
            if (result == OK) {
                return true;
            }
        } else {
            creep.memory.structureTarget = undefined;
        }
    }

    // Priority order: Terminal -> Labs -> Factory -> Storage -> PowerSpawn/Nuker
    return fillTerminal(creep) ||
        fillStructureType(creep, STRUCTURE_LAB) ||
        // Not while it cracks batteries or under attack (system.batteries: cap 0; a 0 limit would mean "fill it full").
        (require('system.batteries').factoryEnergyCap(creep.room) > 0 &&
            fillStructureType(creep, STRUCTURE_FACTORY, require('system.batteries').factoryEnergyCap(creep.room))) ||
        fillStorage(creep) ||
        (creep.room.controller.level == 8 && !(Memory.roomsUnderAttack || []).includes(creep.room.name) && fillHighLevelStructures(creep));
}

// Not while the terminal is what everyone draws on first: a storage under TERMINAL_FIRST_BELOW (withdrawFromStorageOrTerminal
// too), or an attack (creep.logistics.homeEnergy). It filled it from 50k stored: shardX W1N9's (86k, 2026-12-30) took the
// terminal's 1,094 energy out and put it back in, over and over.
function fillTerminal(creep) {
    const { TERMINAL_FIRST_BELOW } = require('creep.logistics');
    if (!creep.room.terminal || (Memory.roomsUnderAttack || []).includes(creep.room.name)) return false;

    let targetEnergy = 0;
    if (creep.room.storage) {
        const storageEnergy = creep.room.storage.store[RESOURCE_ENERGY];
        if (storageEnergy >= 275000) targetEnergy = 60000;
        else if (storageEnergy >= TERMINAL_FIRST_BELOW) targetEnergy = 30000;
    }

    const terminal = creep.room.terminal;
    if (terminal.store[RESOURCE_ENERGY] < targetEnergy && terminal.store.getFreeCapacity() > 5000) {
        return transferOrApproach(creep, terminal);
    }
    return false;
}

// Typed lookup instead of scanning every structure. limit: energy level to fill up to
// (default: full). Uses the store API; factories have no .energy, so they were never filled.
function fillStructureType(creep, structureType, limit) {
    const candidates = runtimeCache.find(creep.room, FIND_MY_STRUCTURES, { filter: { structureType: structureType } })
        .filter(s => limit ? s.store[RESOURCE_ENERGY] < limit : s.store.getFreeCapacity(RESOURCE_ENERGY) > 0);
    if (!candidates.length) return false;
    return transferOrApproach(creep, creep.pos.findClosestByRange(candidates));
}

function fillHighLevelStructures(creep) {
    return fillStructureType(creep, STRUCTURE_POWER_SPAWN) || fillStructureType(creep, STRUCTURE_NUKER);
}

function transferOrApproach(creep, target) {
    if (creep.transfer(target, RESOURCE_ENERGY) == ERR_NOT_IN_RANGE) {
        creep.memory.structureTarget = target.id;
        creep.travelTo(target, { ignoreRoads: true, maxRooms: 1 });
    } else {
        creep.memory.structureTarget = undefined;
    }
    return true;
}

function fillStorage(creep) {
    if (!creep.room.storage) return false;

    const linkTarget = creep.memory.linkSource ? Game.getObjectById(creep.memory.linkSource) : undefined;

    // Empty the overflow link into storage, or move terminal energy into a low storage. (Without
    // the terminal check a low storage was filled and immediately withdrawn from, every tick.)
    const terminal = creep.room.terminal;
    if ((linkTarget && linkTarget.store[RESOURCE_ENERGY] >= 400) ||
        (creep.room.storage.store[RESOURCE_ENERGY] < 50000 && terminal && terminal.store[RESOURCE_ENERGY] > 0)) {
        return transferOrApproach(creep, creep.room.storage);
    }
    return false;
}

function handleMovementCoordination(creep) {
    const talkingCreeps = require('traveler').Traveler.talkers(creep);

    if (talkingCreeps.length) {
        const coords = talkingCreeps[0].saying.split(";");
        if (coords.length == 2 &&
            creep.pos.x == parseInt(coords[0]) &&
            creep.pos.y == parseInt(coords[1])) {
            const direction = creep.pos.getDirectionTo(talkingCreeps[0].pos);
            creep.move(direction);
            creep.say("💦", true);
        }
    }
}

function handleRoomPowerEnable(creep) {
    if (creep.room.controller && !creep.room.controller.isPowerEnabled) {
        if (creep.enableRoom(creep.room.controller) == ERR_NOT_IN_RANGE) {
            creep.travelTo(creep.room.controller, {
                ignoreRoads: true,
                maxRooms: 1
            });
        }
    }
}

// Armed hostiles that could hit the operator next tick (melee reach 1 + a step, ranged 3 + a step).
function reachingThreats(creep) {
    if (creep.room.controller && creep.room.controller.safeMode) return [];
    const intel = combatIntel.roomIntel(creep.room);
    return intel.threats.filter(threat => {
        const reach = threatReach(threat);
        return reach > 0 && creep.pos.inRangeTo(threat, reach);
    });
}
function threatReach(threat) {
    const stats = combatIntel.assess(threat);
    return stats.ranged > 0 ? 4 : (stats.melee > 0 ? 2 : 0);
}

// No closed ring (keepIn otherwise). Runs last so its movement overrides the job's. Powers still work from cover (range 3).
//  * on one of our ramparts: stay put (hits land on the rampart)
//  * otherwise: nearest rampart reachable without crossing hostile reach
//  * no rampart nearby: flee from every threat at once
// The old version always ran to the power spawn, even when the attackers were standing there.
function handleHostileAvoidance(creep, threats) {
    if (!threats.length) return;
    const room = creep.room;
    const posts = room.controller && room.controller.my ? defender.rampartPosts(room) : [];
    const here = posts.find(post => post.x === creep.pos.x && post.y === creep.pos.y);
    if (here) {
        creep.cancelOrder('move');
        return;
    }
    let best = null, bestRange = 9;
    for (const post of posts) {
        const range = Math.max(Math.abs(post.x - creep.pos.x), Math.abs(post.y - creep.pos.y));
        if (range < bestRange && !threats.some(t => Math.max(Math.abs(t.pos.x - post.x), Math.abs(t.pos.y - post.y)) <= 1)) {
            best = post;
            bestRange = range;
        }
    }
    if (best) {
        const intel = combatIntel.roomIntel(room);
        creep.travelTo(new RoomPosition(best.x, best.y, room.name), {
            range: 0,
            maxRooms: 1,
            roomCallback: (roomName, matrix) => roomName === room.name ? defender.exposeThreatZones(room, intel, matrix) : matrix,
        });
    } else {
        combat.flee(creep, threats);
    }
}

// True only while this room's operator is actually spawned here with time left. Spawn staffing
// uses this instead of the RoomOperator flag, which stays behind when the operator dies or is
// deleted (and used to leave the room with no haulers or distributors).
function operatorPresent(roomName) {
    const tick = runtimeCache.current();
    const cache = tick.operators || (tick.operators = Object.create(null));
    if (cache[roomName] === undefined) {
        cache[roomName] = null;
        for (const name in Game.powerCreeps) {
            const pc = Game.powerCreeps[name];
            if (pc.room && pc.room.name === roomName && pc.memory.homeRoom === roomName && pc.ticksToLive > 100) {
                cache[roomName] = pc;
                break;
            }
        }
    }
    return cache[roomName];
}
creep_baseOp.operatorPresent = operatorPresent;
creep_baseOp.regenWanted = regenWanted;

creep_baseOp.handleBoostLabJob = handleBoostLabJob;   // for tests
creep_baseOp.extensionPowerWanted = extensionPowerWanted;
creep_baseOp.spawnPowerWanted = spawnPowerWanted;
module.exports = creep_baseOp;
module.exports.findNeededWork = findNeededWork;
module.exports.generateOps = generateOps;
module.exports.depositOps = depositOps;
module.exports.opsStore = opsStore;
module.exports.fetchOps = fetchOps;
module.exports.OPS_CARRY = OPS_CARRY;
module.exports.OPS_STORE = OPS_STORE;
