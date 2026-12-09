// Helper: builds up a young room (auto-expansion, SendHelper flags, shardX). Everything is aimed at
// building speed:
//   gather  (when empty)  storage/terminal; else the nearest loose energy in the room (dropped,
//           containers, tombstones, ruins: picking up is instant, harvesting a load takes ~50
//           ticks); else the nearest source with energy and a free harvesting tile. A helper never
//           waits on an empty source while it carries energy, and only waits for one that refills
//           within REGEN_WAIT ticks.
//   work    (when full, or when no more energy is close at hand) in this order: spawn energy below
//           half (the room makes its own creeps), a controller about to downgrade, towers below
//           TOWER_MIN, walls around the controller below CONTROLLER_WALL_HITS x RCL, then
//           construction ONE SITE AT A TIME (spawn, walls (1 energy each), tower, extension,
//           storage, container, then the rest; the furthest along first, then the nearest) so
//           structures finish one by one, then upgrading. While the controller cannot be upgraded
//           (attacked), the builder places the rest of the base instead (base.builder).
// Builds and upgrades from range 3; any tick it actually works in place it is parked (onPoint), so
// other creeps neither swap it off its tile nor path through it.
const runtimeCache = require('runtime.cache');
const { loadForTrip } = require('creep.logistics');
const stage = require('room.stage');

const WORK_RANGE = 3;
const SLOT_CACHE_TICKS = 1500;
const REGEN_WAIT = 20;
const LOOSE_MIN = 50;
const NEAR_LOOT = 3;             // loose energy this close is worth a partial top-up
const STORE_MIN = 400;
const TOWER_MIN = 500;
const DOWNGRADE_MIN = 3000;
const SITE_ORDER = [STRUCTURE_SPAWN, STRUCTURE_WALL, STRUCTURE_TOWER, STRUCTURE_EXTENSION, STRUCTURE_STORAGE, STRUCTURE_CONTAINER];
const CONTROLLER_WALL_HITS = 10000;   // x RCL: walls around the controller (base.builder) are kept at this
const SIGN = '「輝く猫」(ﾐⓛᆽⓛﾐ)✧';

const slotCache = Object.create(null);   // source id -> { n: open tiles around it, t }

// Tiles around a source a creep can stand on to harvest (terrain and blocking structures).
function harvestSlots(source) {
    const hit = slotCache[source.id];
    if (hit && Game.time - hit.t < SLOT_CACHE_TICKS) return hit.n;
    const terrain = source.room.getTerrain();
    const blocked = new Set();
    for (const s of source.room.lookForAtArea(LOOK_STRUCTURES, source.pos.y - 1, source.pos.x - 1, source.pos.y + 1, source.pos.x + 1, true)) {
        const type = s.structure.structureType;
        if (type !== STRUCTURE_ROAD && type !== STRUCTURE_CONTAINER && type !== STRUCTURE_RAMPART) blocked.add(s.x * 50 + s.y);
    }
    let n = 0;
    for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
            const x = source.pos.x + dx, y = source.pos.y + dy;
            if ((dx || dy) && x > 0 && x < 49 && y > 0 && y < 49 && !(terrain.get(x, y) & TERRAIN_MASK_WALL) && !blocked.has(x * 50 + y)) n++;
        }
    }
    slotCache[source.id] = { n, t: Game.time };
    return n;
}

// Creeps of ours working a source: helpers (targetSource), the room's miners, and its harvesters while
// they stand at it (they stand back from it while helpers are in the room: creep.workV2's bootstrap
// harvester, helpersIn).
function claimed(source, self) {
    let n = 0;
    for (const c of runtimeCache.find(source.room, FIND_MY_CREEPS)) {
        if (c === self) continue;
        const m = c.memory;
        if (m.targetSource === source.id || m.mineSource === source.id) n++;
        else if (m.sourceLocation === source.id && c.pos && c.pos.isNearTo(source)) n++;
    }
    return n;
}

// Helpers sent to this room that are in it now. While there are any, the sources are theirs: the room's
// small carrying harvesters stand back (creep.workV2) and no more are spawned (spawn.BuildCreeps).
// shardSeason E19S19: six 1-WORK harvesters held every tile at both sources while six 8-WORK helpers
// stood empty by the spawn.
function helpersIn(room) {
    return helpersHere(room).length;
}
function helpersHere(room) {
    if (!room) return [];
    return runtimeCache.find(room, FIND_MY_CREEPS).filter(c => c.memory && c.memory.priority === 'helper' &&
        c.memory.destination === room.name && !c.spawning);
}
// A helper here found every source tile taken in the last `ticks` ticks (gather: memory.wantSource).
const WANT_TICKS = 5;
function helperDemand(room, ticks = WANT_TICKS) {
    return helpersHere(room).some(c => c.memory.wantSource !== undefined && Game.time - c.memory.wantSource <= ticks);
}
// Should a carrying harvester keep off its source for the helpers? While the source's tiles are full without
// it (helpers on them), and, for each helper asking for a tile at this source (memory.wantAt), one harvester
// there (the emptiest, then by name). Otherwise it mines. It used to stand aside for as long as helpers were
// in the room, then whenever any helper asked: every harvester at both sources walked off, one tile was
// taken, and the rest stood empty for 50 ticks and more beside free tiles (shardSeason E19S19).
function yieldSource(harvester, source) {
    if (!source || !helpersIn(harvester.room)) return false;
    if (claimed(source, harvester) >= harvestSlots(source)) return true;
    const asking = helpersHere(harvester.room).filter(c => c.memory.wantAt === source.id &&
        c.memory.wantSource !== undefined && Game.time - c.memory.wantSource <= WANT_TICKS).length;
    if (!asking) return false;
    const used = c => (c.store && typeof c.store.getUsedCapacity === 'function' ? c.store.getUsedCapacity() : 0);
    const mates = runtimeCache.find(harvester.room, FIND_MY_CREEPS).filter(c => c.memory && c.memory.sourceLocation === source.id &&
        (c.memory.priority === 'harvester' || c.memory.priority === 'harvesterNearDeath'))
        .sort((a, b) => used(a) - used(b) || (a.name < b.name ? -1 : 1));
    return mates.indexOf(harvester) < asking;
}

function energyIn(target) {
    if (target.amount !== undefined) return target.resourceType === RESOURCE_ENERGY ? target.amount : 0;
    return target.store ? target.store[RESOURCE_ENERGY] || 0 : 0;
}

// Energy in the target that other helpers are already on their way to take (their free capacity).
function reservedBy(target, self) {
    let n = 0;
    for (const c of runtimeCache.find(target.room || self.room, FIND_MY_CREEPS)) {
        if (c !== self && c.memory.lootTarget === target.id) n += c.store.getFreeCapacity(RESOURCE_ENERGY);
    }
    return n;
}

// The nearest loose energy worth the trip: what is left after other helpers' claims must fill this
// helper, or lie within NEAR_LOOT (a cheap detour) with at least LOOSE_MIN. Helpers used to all
// beeline for any container with a little energy instead of harvesting.
function looseEnergy(creep) {
    const room = creep.room;
    const need = creep.store.getFreeCapacity(RESOURCE_ENERGY);
    const worth = t => {
        const left = energyIn(t) - reservedBy(t, creep);
        return left >= need || (left >= LOOSE_MIN && creep.pos.inRangeTo(t, NEAR_LOOT));
    };
    const found = [].concat(
        runtimeCache.find(room, FIND_DROPPED_RESOURCES).filter(r => r.resourceType === RESOURCE_ENERGY),
        runtimeCache.find(room, FIND_TOMBSTONES),
        runtimeCache.find(room, FIND_RUINS),
        runtimeCache.find(room, FIND_STRUCTURES).filter(s => s.structureType === STRUCTURE_CONTAINER))
        .filter(t => energyIn(t) >= LOOSE_MIN && worth(t));
    return found.length ? creep.pos.findClosestByRange(found) : null;
}

// The loose energy this helper is already heading for, while something is left for it.
function currentLoot(creep) {
    const target = creep.memory.lootTarget ? Game.getObjectById(creep.memory.lootTarget) : null;
    if (target && energyIn(target) - reservedBy(target, creep) > 0) return target;
    delete creep.memory.lootTarget;
    delete creep.memory.lootSource;
    return null;
}

// A partial container beside a live source is a head start, not a reason to shadow a weaker miner
// forever. After one withdrawal the helper claims the source and harvests the rest of its load.
function topUpSource(creep, target, need) {
    if (target.structureType !== STRUCTURE_CONTAINER || energyIn(target) >= need) return null;
    const sources = runtimeCache.find(creep.room, FIND_SOURCES).filter(s => s.energy > 0 &&
        target.pos.inRangeTo(s.pos, 1) && (creep.pos.isNearTo(s) || claimed(s, creep) < harvestSlots(s)));
    return sources.length ? target.pos.findClosestByRange(sources) : null;
}

function sourceUsable(source, creep) {
    if (source.energy > 0) return creep.pos.isNearTo(source) || claimed(source, creep) < harvestSlots(source);
    // Empty: worth waiting beside only if it refills soon and the creep has nothing to spend.
    return creep.pos.isNearTo(source) && creep.store.getUsedCapacity() === 0 && (source.ticksToRegeneration || Infinity) <= REGEN_WAIT;
}

function pickSource(creep) {
    const sources = runtimeCache.find(creep.room, FIND_SOURCES).filter(s => s.energy > 0 && claimed(s, creep) < harvestSlots(s));
    return sources.length ? creep.pos.findClosestByRange(sources) : null;
}

// Drop this helper's claims: its harvesting tile and the loose energy it was heading for.
function release(creep) {
    delete creep.memory.targetSource;
    delete creep.memory.lootTarget;
    delete creep.memory.lootSource;
}

// One gathering step. Returns false when nothing is available right now.
function gather(creep) {
    const room = creep.room;
    const want = creep.store.getFreeCapacity(RESOURCE_ENERGY);
    for (const store of [room.storage, room.terminal]) {
        if (store && store.my && store.store[RESOURCE_ENERGY] >= Math.min(STORE_MIN, want)) {
            release(creep);
            if (creep.withdraw(store, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) creep.travelTo(store, { range: 1 });
            return true;
        }
    }
    // Already harvesting a usable source: keep at it (no trips for a few dropped units).
    let source = creep.memory.targetSource ? Game.getObjectById(creep.memory.targetSource) : null;
    if (source && !sourceUsable(source, creep)) {
        release(creep);
        source = null;
    }
    if (!source || !creep.pos.isNearTo(source)) {
        const loose = currentLoot(creep) || looseEnergy(creep);
        if (loose) {
            const sourceAfterLoot = topUpSource(creep, loose, want);
            release(creep);
            creep.memory.lootTarget = loose.id;
            if (sourceAfterLoot) creep.memory.lootSource = sourceAfterLoot.id;
            const result = loose.amount !== undefined ? creep.pickup(loose) : creep.withdraw(loose, RESOURCE_ENERGY);
            if (result === ERR_NOT_IN_RANGE) creep.travelTo(loose, { range: 1 });
            else if (result === OK && creep.memory.lootSource) {
                creep.memory.targetSource = creep.memory.lootSource;
                delete creep.memory.lootTarget;
                delete creep.memory.lootSource;
            }
            return true;
        }
    }
    if (!source) {
        source = pickSource(creep);
        if (!source) {
            // Sources with energy but every tile taken: a harvester at the nearest one makes way (yieldSource).
            const full = runtimeCache.find(room, FIND_SOURCES).filter(s => s.energy > 0);
            if (full.length) {
                creep.memory.wantSource = Game.time;
                creep.memory.wantAt = creep.pos.findClosestByRange(full).id;
            }
            return false;
        }
        creep.memory.targetSource = source.id;
        delete creep.memory.wantSource;
        delete creep.memory.wantAt;
    }
    delete creep.memory.lootTarget;
    const result = creep.harvest(source);
    if (result === ERR_NOT_IN_RANGE) creep.travelTo(source, { range: 1 });
    else if (result === OK) creep._working = true;
    return true;
}

// ---------------------------------------------------------------- work

function siteRank(site) {
    const i = SITE_ORDER.indexOf(site.structureType);
    return i === -1 ? SITE_ORDER.length : i;
}

// The site every helper works on: by type, then furthest along, then nearest.
function pickSite(creep, filter) {
    const sites = runtimeCache.find(creep.room, FIND_MY_CONSTRUCTION_SITES).filter(filter || (() => true));
    if (!sites.length) return null;
    let best = null;
    for (const site of sites) {
        if (!best) { best = site; continue; }
        const byType = siteRank(site) - siteRank(best);
        const byProgress = best.progress / best.progressTotal - site.progress / site.progressTotal;
        const byRange = creep.pos.getRangeTo(site) - creep.pos.getRangeTo(best);
        if (byType < 0 || (byType === 0 && (byProgress < 0 || (byProgress === 0 && byRange < 0)))) best = site;
    }
    return best;
}

// fill / workAt return true when the helper acted (worked, or set off toward the target), false
// when the action failed outright (target full, controller attack-blocked, a creep on the site...).
function fill(creep, target) {
    const result = creep.transfer(target, RESOURCE_ENERGY);
    if (result === ERR_NOT_IN_RANGE) creep.travelTo(target, { range: 1 });
    return result === OK || result === ERR_NOT_IN_RANGE;
}

function workAt(creep, target, action) {
    if (action === ERR_NOT_IN_RANGE) {
        creep.travelTo(target, { range: WORK_RANGE, maxRooms: 1 });
        return true;
    }
    if (action === OK) {
        creep._working = true;
        return true;
    }
    return false;
}

function canUpgrade(controller) {
    return !!(controller && controller.my && !(controller.upgradeBlocked > 0));
}

// A wall left in a room that fell below the level walls need has hitsMax 0: repair() answers OK and does
// nothing, and shardX W1N9's helpers stood full beside one for hundreds of ticks.
function repairable(s) {
    return !(s.hitsMax <= s.hits);
}

// Carry out a job: true while it can still be done (memory.job = { k: kind, id, to }).
function doJob(creep, job) {
    const controller = creep.room.controller;
    if (job.k === 'upgrade') {
        if (!canUpgrade(controller)) return false;
        const acted = workAt(creep, controller, creep.upgradeController(controller));
        if (acted && creep.pos.isNearTo(controller) && (!controller.sign || controller.sign.username !== creep.owner.username)) {
            creep.signController(controller, SIGN);
        }
        return acted;
    }
    const target = Game.getObjectById(job.id);
    if (!target) return false;
    if (job.k === 'fill') return target.store.getFreeCapacity(RESOURCE_ENERGY) > 0 && fill(creep, target);
    if (job.k === 'build') return workAt(creep, target, creep.build(target));
    if (job.k === 'repair') return target.hits < job.to && repairable(target) && workAt(creep, target, creep.repair(target));
    return false;
}

// Candidate jobs, most important first (generated lazily).
function* jobs(creep) {
    const room = creep.room;
    const controller = room.controller;
    const mine = runtimeCache.find(room, FIND_MY_STRUCTURES);
    // The room's own spawning: every spawn and extension filled, nearest first.
    const sinks = mine.filter(s => (s.structureType === STRUCTURE_SPAWN || s.structureType === STRUCTURE_EXTENSION) &&
        s.store.getFreeCapacity(RESOURCE_ENERGY) > 0);
    if (sinks.length) yield { k: 'fill', id: creep.pos.findClosestByRange(sinks).id };
    if (canUpgrade(controller) && controller.ticksToDowngrade < DOWNGRADE_MIN) yield { k: 'upgrade' };
    const towers = mine.filter(s => s.structureType === STRUCTURE_TOWER);
    const low = towers.filter(t => t.store[RESOURCE_ENERGY] < TOWER_MIN);
    if (low.length) yield { k: 'fill', id: creep.pos.findClosestByRange(low).id };
    const guards = require('system.guardSquads');
    // The young room's rampart shell, to its cap (higher once the room has been attacked).
    {
        const cap = guards.rampartCap(room);
        const ramparts = cap === Infinity ? [] : mine.filter(s => s.structureType === STRUCTURE_RAMPART && s.hits < cap && repairable(s) &&
            guards.protectedRampart(room, s));
        if (ramparts.length) yield { k: 'repair', id: creep.pos.findClosestByRange(ramparts).id, to: cap };
    }
    if (controller && controller.my) {
        const to = CONTROLLER_WALL_HITS * controller.level;
        const walls = runtimeCache.find(room, FIND_STRUCTURES).filter(s =>
            s.structureType === STRUCTURE_WALL && s.pos.inRangeTo(controller.pos, 1) && s.hits < to && repairable(s));
        if (walls.length) yield { k: 'repair', id: creep.pos.findClosestByRange(walls).id, to };
    }
    // A young room without a tower: the controller comes first (to RCL3 and a tower); only the
    // spawn, the tower and the controller walls are built before then. Sites placed meanwhile (an
    // attack-blocked controller lets the builder place everything) wait for the tower.
    if (!stage.established(room) && !towers.length) {
        // Source containers too: once one stands the room mines from it with static miners (spawn.BuildCreeps
        // leaves bootstrap) instead of six 1-WORK harvesters walking to the spawn, and the sources stop
        // refilling with energy unmined (shardSeason E19S19, up to 1,400 a refill).
        const sourceContainer = s => s.structureType === STRUCTURE_CONTAINER &&
            runtimeCache.find(room, FIND_SOURCES).some(src => s.pos.inRangeTo(src.pos, 1));
        const early = pickSite(creep, s => s.structureType === STRUCTURE_SPAWN || s.structureType === STRUCTURE_TOWER || s.structureType === STRUCTURE_WALL ||
            sourceContainer(s));
        if (early) yield { k: 'build', id: early.id };
        if (canUpgrade(controller)) yield { k: 'upgrade' };
    }
    const site = pickSite(creep);
    if (site) yield { k: 'build', id: site.id };
    if (canUpgrade(controller)) yield { k: 'upgrade' };
}

// One working step. A job, once started, is kept until the helper runs dry or the job cannot be
// done any more (target full, finished or gone, controller blocked); only then is the next one
// picked. Helpers used to drop the controller the moment it was out of the downgrade danger zone.
function work(creep) {
    const job = creep.memory.job;
    if (job && doJob(creep, job)) return;
    delete creep.memory.job;
    for (const next of jobs(creep)) {
        if (doJob(creep, next)) {
            creep.memory.job = next;
            return;
        }
    }
}

// ---------------------------------------------------------------- travel

function travel(creep) {
    let portal;
    if (Game.flags.TakePortal && Game.flags.TakePortal.pos.roomName === creep.pos.roomName) {
        portal = creep.pos.findClosestByRange(FIND_STRUCTURES, { filter: { structureType: STRUCTURE_PORTAL } });
    }
    const path = creep.memory.path;
    if (path && path.length && path[0] === creep.room.name) path.splice(0, 1);
    if (portal) creep.travelTo(portal);
    else if (path && path.length) creep.travelTo(new RoomPosition(25, 25, path[0]));
    else creep.travelTo(new RoomPosition(25, 25, creep.memory.destination));
}

var creep_Helper = {
    run: function(creep) {
        creep._working = false;           // set by a successful harvest/build/repair/upgrade this tick
        if (loadForTrip(creep)) return;   // a full load from home first
        const combat = require('combat.tactics');
        // An armed hostile close: get away first (toward a tower or our guards when that stays out of
        // its reach, else away from it). Helpers used to walk straight into attackers.
        if (combat.escape(creep)) {
            delete creep.memory.onPoint;
            return;
        }
        // While armed hostiles are in this room, every move keeps out of their reach; a camp helper's
        // too while they hold its room (in each room it can see, their reach is a wall).
        if (combat.armedThreats(creep.room).length || (creep.memory.camp && combat.unsafeToEnter(creep.memory.destination))) {
            const travelTo = creep.travelTo;
            creep.travelTo = (target, options = {}) => travelTo.call(creep, target, Object.assign({}, options, {
                roomCallback: (name, matrix) => combat.avoidReach(name, options.roomCallback ? options.roomCallback(name, matrix) || matrix : matrix),
            }));
        }
        if (creep.room.name !== creep.memory.destination) {
            delete creep.memory.onPoint;
            // Its room holds armed hostiles (seen, or recently marked): wait outside, off the border.
            // Not a camp helper (system.shardX, memory.camp): sent as the room's one helper while it is
            // held, on a decoy's body, it goes on in as a decoy does (creep.xBait): round their reach,
            // kited off by escape when they close on it, in when that leaves a way through.
            if (!creep.memory.camp && combat.unsafeToEnter(creep.memory.destination)) {
                const { x, y } = creep.pos;
                if (x <= 1 || y <= 1 || x >= 48 || y >= 48) creep.travelTo(new RoomPosition(25, 25, creep.room.name), { range: 20, maxRooms: 1 });
                return;
            }
            travel(creep);
            return;
        }
        this.act(creep);
        // Actually working in place this tick (a harvest, build, repair or upgrade that succeeded):
        // parked, so other creeps neither swap it off its tile nor path through it. Never merely
        // for standing still: two helpers blocked in each other's way were both marked parked,
        // became walls to each other's paths and froze for good (shardX E29N36).
        if (creep._working) creep.memory.onPoint = 1;
        else delete creep.memory.onPoint;
    },

    act: function(creep) {
        const flag = creep.memory.homeRoom && Game.flags[creep.memory.homeRoom + 'SendHelper'];
        if (flag && creep.room.controller && creep.room.controller.level >= 4) flag.remove();

        const carried = creep.store.getUsedCapacity();
        if (carried === 0) {
            creep.memory.currentState = 1;
            delete creep.memory.job;   // a new load gets a fresh job
        }
        else if (creep.store.getFreeCapacity() === 0) creep.memory.currentState = 2;

        if (creep.memory.currentState !== 2) {
            if (gather(creep)) return;
            if (carried === 0) {
                // Nothing at all to take: wait out of the way, 3 tiles from the nearest source.
                const near = creep.pos.findClosestByRange(runtimeCache.find(creep.room, FIND_SOURCES));
                if (near && !creep.pos.inRangeTo(near, 3)) creep.travelTo(near, { range: 3 });
                return;
            }
            creep.memory.currentState = 2;   // spend what it has instead of waiting
        }
        release(creep);
        // Occupied (armed hostiles in the room): building is wasted, they break what goes up. Towers
        // topped up first, then the controller, as the decoys do (creep.xBait).
        if (require('combat.tactics').armedThreats(creep.room).length && occupiedWork(creep)) return;
        work(creep);
    }
};

// In an occupied room: every tower of ours with room for energy, nearest first; then the controller.
// True when it did one (false: not a room of ours, the usual jobs).
function occupiedWork(creep) {
    const room = creep.room, c = room.controller;
    if (!c || !c.my) return false;
    delete creep.memory.job;
    const towers = runtimeCache.find(room, FIND_MY_STRUCTURES).filter(s => s.structureType === STRUCTURE_TOWER && s.store.getFreeCapacity(RESOURCE_ENERGY) > 0);
    const tower = towers.length > 1 ? creep.pos.findClosestByRange(towers) : towers[0];
    if (tower) {
        if (creep.transfer(tower, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) creep.travelTo(tower, { range: 1 });
        return true;
    }
    const result = creep.upgradeController(c);
    if (result === ERR_NOT_IN_RANGE) creep.travelTo(c, { range: 3 });
    else if (result === OK) creep._working = true;
    return true;
}
creep_Helper.occupiedWork = occupiedWork;
creep_Helper.helpersIn = helpersIn;
creep_Helper.helperDemand = helperDemand;
creep_Helper.yieldSource = yieldSource;
creep_Helper.claimed = claimed;

module.exports = creep_Helper;
