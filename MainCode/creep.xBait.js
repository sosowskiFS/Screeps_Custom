// creep.xBait — a shardX decoy room's creep (system.bait).
//
// Flees armed hostiles (combat.tactics.escape) and waits outside its room while they are there.
// In the room: claims the controller (a CLAIM body), then harvests and upgrades. From RCL2 it walls
// the free tiles next to the controller, one site at a time, and keeps those walls at WALL_HITS
// (light: a lone declaimer can't reach the controller, the attacker has to bring something to break a
// wall). At RCL3 it places one tower, builds it, and keeps it full (TOWER_FILL). From the claim on it
// also keeps a spawn site in the room, built to SPAWN_BAIT below RCL3 (spawnBait). Both go on the room's
// planned tiles (spotFor), so a decoy promoted to a full room needs nothing moved.
// From RCL3 it builds the room's whole planned base, one site at a time (buildBase,
// base.builder.decoyNext), so it looks like a full room: the attacker went past bare decoys for
// the primary rooms. It upgrades when there is nothing more its level allows, and sooner when the
// controller's timer runs low (TIMER_LOW). A built spawn makes the room's next one (system.bait keepLocal),
// as large as the room's energy pays for, so it keeps the spawns and extensions filled before building on
// (fillSpawning). Any creep arriving from the sponsor works alongside it.
// A controller it can do nothing with (owned or reserved by someone else, upgrade-blocked) is noted
// for system.bait (not sent to again until the block ends) and the creep is recycled.
// Walled in (creep.breach: the weakest way through, shardX E26N31's 47,36): every creep breaking a way
// notes what is left in it (system.bait noteWalls). A claimer facing more than DIG_HITS, and more than
// it breaks before it dies, goes: the sponsor sends a deconstructor (memory.dig) instead, which flees
// and kites as every decoy does (run), breaks the same way through, and goes once it is open.
const combat = require('combat.tactics');
const bait = require('system.bait');
const runtimeCache = require('runtime.cache');

const TOWER_FILL = 1;            // full: a bait tower still shoots
const WALL_HITS = 2000;
const WALL_CHECK = 100;          // ticks between checks for missing wall sites
const SPAWN_BAIT = 200;          // energy put into the spawn site, no more
const SPAWN_RETRY = 1500;        // a spawn site destroyed (stomped) is placed again after this long
const BLOCK_RETRY = 1500;        // owned/reserved by someone else: look again after this long
const TIMER_LOW = 0.3;           // of the controller's full timer: stop building and upgrade...
const TIMER_OK = 0.5;            // ...up to this share
// CPU (shardX's ~45 decoys): checks that find nothing to do are not repeated every tick.
const WALL_IDLE = 25;            // controller walls all fine: look again after this long (only an attack hurts them)
const BASE_IDLE = 100;           // nothing of the plan to place: look again after this long (decoyNext's path checks are costly)
const SITE_RETRY = 20;           // a site that could not be placed
// Idle decoys (2026-12-01 profile: 38 decoys, 0.65 CPU each, a quarter of shardX). Nothing to wall, bait,
// fill or build: no looking again for IDLE_RECHECK ticks, straight to upgrading. While that holds and the
// controller's timer is healthy (not timerLow), it works one tick in IDLE_DUTY and rests in between: the
// upgrading is worth nothing past that timer (2026-12-30: 17 decoys, 9 CPU, shardX's biggest user; it was 1 in 2). Armed hostiles in the room end the rest at once.
const IDLE_RECHECK = 10;
const SEAT_WAIT = 3;             // how near it waits for a tile beside a source to come free
const IDLE_DUTY = 5;

// A site placed this tick only shows next tick: noted (creep._placed) so the creep doesn't count
// itself idle (IDLE_RECHECK) the tick it found work.
function place(creep, x, y, type) {
    const result = creep.room.createConstructionSite(x, y, type);
    if (result === OK) creep._placed = true;
    return result;
}

function give(creep, until) {
    bait.noteBlock(creep.memory.destination, until);
    creep.suicide();
}

// A tile for the tower: open, off the edges, 2-4 from the controller, nearest the closest source.
function towerSpot(room) {
    const c = room.controller;
    const terrain = room.getTerrain();
    const busy = new Set(room.find(FIND_STRUCTURES).concat(room.find(FIND_CONSTRUCTION_SITES)).map(s => s.pos.x * 50 + s.pos.y));
    const source = c.pos.findClosestByRange(FIND_SOURCES);
    let best = null, score = Infinity;
    for (let x = Math.max(2, c.pos.x - 4); x <= Math.min(47, c.pos.x + 4); x++) {
        for (let y = Math.max(2, c.pos.y - 4); y <= Math.min(47, c.pos.y + 4); y++) {
            const r = Math.max(Math.abs(x - c.pos.x), Math.abs(y - c.pos.y));
            if (r < 2 || terrain.get(x, y) === TERRAIN_MASK_WALL || busy.has(x * 50 + y)) continue;
            const s = source ? Math.max(Math.abs(x - source.pos.x), Math.abs(y - source.pos.y)) : r;
            if (s < 2) continue;                       // not on the harvesting tiles
            if (s < score) { best = { x, y }; score = s; }
        }
    }
    return best;
}

// The tile for the spawn bait or the first tower: the room's plan (base.builder.decoySpot; planned from the
// claim), so a decoy promoted to a full room has them where its base needs them. null: wait (not planned
// yet, or the planned tiles are taken for now). Only a room no base fits uses towerSpot.
function spotFor(room, kind) {
    const spot = require('base.builder').decoySpot(room, kind);
    return spot === undefined ? towerSpot(room) : spot;
}

// The free tiles next to the controller to wall: none next to a source (harvesting tiles), and none
// at all if the ring would cut off any part of the room (a source, the upgrading tiles, an exit).
function wallSpots(room) {
    const c = room.controller, terrain = room.getTerrain();
    const sources = room.find(FIND_SOURCES);
    const near = (x, y, p, r) => Math.max(Math.abs(x - p.x), Math.abs(y - p.y)) <= r;
    const spots = [];
    for (let x = c.pos.x - 1; x <= c.pos.x + 1; x++) {
        for (let y = c.pos.y - 1; y <= c.pos.y + 1; y++) {
            if (x < 1 || y < 1 || x > 48 || y > 48 || (x === c.pos.x && y === c.pos.y)) continue;
            if (terrain.get(x, y) === TERRAIN_MASK_WALL || sources.some(s => near(x, y, s.pos, 1))) continue;
            spots.push({ x, y });
        }
    }
    // The ring must not cut off any part of the room (a source, the upgrading tiles, an exit the
    // creep arrives by): everything reachable from a harvesting tile without it stays reachable.
    const ring = new Set(spots.map(p => p.x * 50 + p.y));
    const fixed = (x, y) => (x === c.pos.x && y === c.pos.y) || sources.some(s => s.pos.x === x && s.pos.y === y);
    const area = walled => {
        const open = (x, y) => x >= 0 && y >= 0 && x <= 49 && y <= 49 && terrain.get(x, y) !== TERRAIN_MASK_WALL &&
            !fixed(x, y) && !(walled && ring.has(x * 50 + y));
        let start = null;
        for (const s of sources) {
            for (let dx = -1; dx <= 1 && !start; dx++) for (let dy = -1; dy <= 1 && !start; dy++) {
                if (open(s.pos.x + dx, s.pos.y + dy)) start = { x: s.pos.x + dx, y: s.pos.y + dy };
            }
            if (start) break;
        }
        if (!start) return null;
        const seen = new Set([start.x * 50 + start.y]), queue = [start];
        for (let i = 0; i < queue.length; i++) {
            const p = queue[i];
            for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
                const x = p.x + dx, y = p.y + dy, k = x * 50 + y;
                if (!seen.has(k) && open(x, y)) { seen.add(k); queue.push({ x, y }); }
            }
        }
        return seen;
    };
    const before = area(false), after = area(true);
    if (!before || !after) return [];
    for (const k of before) if (!ring.has(k) && !after.has(k)) return [];
    return spots;
}

// Controller walls at RCL2+: sites placed (every WALL_CHECK ticks), built, and kept at WALL_HITS.
// Returns true when it used the tick.
function walls(creep) {
    const room = creep.room, c = room.controller;
    if (!(CONTROLLER_STRUCTURES[STRUCTURE_WALL][c.level] > 0)) return false;
    if (Game.time >= (creep.memory.wallCheck || 0)) {
        creep.memory.wallCheck = Game.time + WALL_CHECK;
        const taken = new Set(room.find(FIND_STRUCTURES).concat(room.find(FIND_CONSTRUCTION_SITES)).filter(s => s.pos)
            .map(s => s.pos.x * 50 + s.pos.y));
        // One at a time (the sites are the main rooms'): the next when this one stands.
        const open = room.find(FIND_MY_CONSTRUCTION_SITES, { filter: { structureType: STRUCTURE_WALL } }).length > 0;
        if (!open && require('base.builder').decoySiteRoom()) {
            const p = wallSpots(room).find(s => !taken.has(s.x * 50 + s.y));
            if (p) place(creep, p.x, p.y, STRUCTURE_WALL);
        }
    }
    const site = room.find(FIND_MY_CONSTRUCTION_SITES, { filter: { structureType: STRUCTURE_WALL } })[0];
    if (site) {
        if (creep.build(site) === ERR_NOT_IN_RANGE) creep.travelTo(site, { range: 3 });
        return true;
    }
    if (Game.time < (creep.memory.wallOk || 0)) return false;
    const weak = require('system.claimDefense').controllerWalls(room).filter(w => w.hits < WALL_HITS && !(w.hitsMax <= w.hits)).sort((a, b) => a.hits - b.hits)[0];
    if (!weak) {
        creep.memory.wallOk = Game.time + WALL_IDLE;
        return false;
    }
    if (creep.repair(weak) === ERR_NOT_IN_RANGE) creep.travelTo(weak, { range: 3 });
    return true;
}

// A tile beside the source this creep could stand on: open ground nobody else holds.
function seatFree(creep, source) {
    const terrain = creep.room.getTerrain();
    const taken = new Set(runtimeCache.find(creep.room, FIND_CREEPS).filter(o => o.name !== creep.name).map(o => o.pos.x * 50 + o.pos.y));
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        const x = source.pos.x + dx, y = source.pos.y + dy;
        if ((dx || dy) && terrain.get(x, y) !== TERRAIN_MASK_WALL && !taken.has(x * 50 + y)) return true;
    }
    return false;
}

// The nearest source with a tile free beside it. A room of ours mined as a remote has a far miner on each
// source, often on its only tile: the decoy stood behind it for good, asking for the tile and searching a way
// round it through the rooms next door every few ticks (7-14 CPU a search; shardX E29N39, E19N45, E18N44...),
// and never looked at the room's other source (E18N43). With every tile taken it waits close by instead.
function harvest(creep) {
    let sources = creep.room.find(FIND_SOURCES_ACTIVE);
    if (!sources.length) sources = creep.room.find(FIND_SOURCES);
    const nearest = creep.pos.findClosestByRange(sources);
    if (!nearest) return;
    if (creep.harvest(nearest) !== ERR_NOT_IN_RANGE) return;
    const open = sources.filter(s => seatFree(creep, s));
    if (!open.length) return creep.travelTo(nearest, { range: SEAT_WAIT });
    const source = open.length > 1 ? creep.pos.findClosestByRange(open) : open[0];
    if (source === nearest || creep.harvest(source) === ERR_NOT_IN_RANGE) creep.travelTo(source, { range: 1 });
}

// Tower work at RCL3+: a site placed, built, the tower filled. Returns true when it used the tick.
// Occupied room: every tower of ours with room for energy, nearest first, filled to the top.
function fillTowers(creep) {
    const towers = creep.room.find(FIND_MY_STRUCTURES, { filter: { structureType: STRUCTURE_TOWER } })
        .filter(t => t.store.getFreeCapacity(RESOURCE_ENERGY) > 0);
    const target = towers.length > 1 ? creep.pos.findClosestByRange(towers) : towers[0];
    if (!target) return false;
    if (creep.transfer(target, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) creep.travelTo(target, { range: 1 });
    return true;
}

function tower(creep) {
    const room = creep.room, c = room.controller;
    if (!(CONTROLLER_STRUCTURES[STRUCTURE_TOWER][c.level] > 0)) return false;
    const towers = room.find(FIND_MY_STRUCTURES, { filter: { structureType: STRUCTURE_TOWER } });
    if (towers.length) {
        const low = towers.find(t => t.store[RESOURCE_ENERGY] < t.store.getCapacity(RESOURCE_ENERGY) * TOWER_FILL);
        if (!low) return false;
        if (creep.transfer(low, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) creep.travelTo(low, { range: 1 });
        return true;
    }
    const site = room.find(FIND_MY_CONSTRUCTION_SITES, { filter: { structureType: STRUCTURE_TOWER } })[0];
    if (!site) {
        const spot = spotFor(room, 'tower');
        if (!spot) return false;
        place(creep, spot.x, spot.y, STRUCTURE_TOWER);
        return false;
    }
    if (creep.build(site) === ERR_NOT_IN_RANGE) creep.travelTo(site, { range: 3 });
    return true;
}

// A spawn construction site, built to SPAWN_BAIT and left there: the attacker ignores rooms without
// a spawn, tower or worker, and a spawn going up draws him in for 200 energy. In bait rooms only
// (marked on claim); one placed again at most every SPAWN_RETRY ticks. Returns true when it used the tick.
function spawnBait(creep) {
    const room = creep.room, mark = bait.state().rooms[room.name];
    if (!mark) return false;
    const site = room.find(FIND_MY_CONSTRUCTION_SITES, { filter: { structureType: STRUCTURE_SPAWN } })[0];
    if (site) {
        if (site.progress >= SPAWN_BAIT) return false;
        if (creep.build(site) === ERR_NOT_IN_RANGE) creep.travelTo(site, { range: 3 });
        return true;
    }
    if (room.find(FIND_MY_SPAWNS).length || (mark.spawnAt !== undefined && Game.time < mark.spawnAt + SPAWN_RETRY)) return false;
    const spot = spotFor(room, 'spawn');
    if (spot && place(creep, spot.x, spot.y, STRUCTURE_SPAWN) === OK) mark.spawnAt = Game.time;
    return false;
}

// The controller's timer low: upgrade until it is well clear (the building stops meanwhile).
function timerLow(creep) {
    const c = creep.room.controller;
    const full = typeof CONTROLLER_DOWNGRADE !== 'undefined' && CONTROLLER_DOWNGRADE[c.level];
    if (!full || c.ticksToDowngrade === undefined) return false;
    if (c.ticksToDowngrade < full * TIMER_LOW) creep.memory.upkeep = 1;
    else if (c.ticksToDowngrade >= full * TIMER_OK) delete creep.memory.upkeep;
    return !!creep.memory.upkeep;
}

// Spawns and extensions, nearest first, until the room holds what the largest next creep costs (the
// energy stays there for it). Returns true when it used the tick.
// isActive() (costly: it ranks the room's structures of that type) only where the room holds more of a type
// than its level allows (after a downgrade): otherwise every one is active.
function fillSpawning(creep) {
    const room = creep.room;
    if (room.energyAvailable >= bait.LOCAL_FULL) return false;
    const mine = room.find(FIND_MY_STRUCTURES).filter(s => s.structureType === STRUCTURE_EXTENSION || s.structureType === STRUCTURE_SPAWN);
    const count = {};
    for (const s of mine) count[s.structureType] = (count[s.structureType] || 0) + 1;
    const level = room.controller.level;
    const over = type => typeof CONTROLLER_STRUCTURES !== 'undefined' && count[type] > ((CONTROLLER_STRUCTURES[type] || {})[level] || 0);
    const hungry = mine.filter(s => s.store.getFreeCapacity(RESOURCE_ENERGY) > 0 && (!over(s.structureType) || s.isActive()));
    const target = creep.pos.findClosestByRange(hungry);
    if (!target) return false;
    if (creep.transfer(target, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) creep.travelTo(target, { range: 1 });
    return true;
}

// The room's planned base, one site at a time. False with nothing to build this tick: below RCL3 the
// controller comes first (the tower is the point), and with all its level allows standing it goes up.
function buildBase(creep) {
    const room = creep.room;
    if (!(CONTROLLER_STRUCTURES[STRUCTURE_TOWER][room.controller.level] > 0)) return false;
    const site = room.find(FIND_MY_CONSTRUCTION_SITES)[0];
    if (site) {
        if (creep.build(site) === ERR_NOT_IN_RANGE) creep.travelTo(site, { range: 3 });
        return true;
    }
    if (Game.time < (creep.memory.baseIdle || 0)) return false;
    const builder = require('base.builder');
    if (!builder.decoySiteRoom()) return false;
    const next = builder.decoyNext(room);
    if (!next) creep.memory.baseIdle = Game.time + BASE_IDLE;
    else if (place(creep, next.x, next.y, next.type) !== OK) creep.memory.baseIdle = Game.time + SITE_RETRY;
    return false;
}

function idle(creep) {
    return Game.time < (creep.memory.idle || 0);
}

// Resting this tick (see IDLE_DUTY). Staggered by name so the decoys don't all rest on the same ticks.
function resting(creep) {
    if (!idle(creep) || combat.armedThreats(creep.room).length || timerLow(creep)) return false;
    return (Game.time + creep.name.length) % IDLE_DUTY !== 0;
}

function work(creep) {
    const c = creep.room.controller;
    if (creep.memory.full && !creep.store[RESOURCE_ENERGY]) creep.memory.full = false;
    if (!creep.memory.full && !creep.store.getFreeCapacity(RESOURCE_ENERGY)) creep.memory.full = true;
    if (resting(creep)) return;
    if (!creep.memory.full) return harvest(creep);
    // Occupied (armed hostiles in the room): building is wasted, they break sites and new walls as
    // they go up. Towers filled to the top first, then the controller (its timer low, the controller
    // before anything).
    if (combat.armedThreats(creep.room).length) {
        if (!timerLow(creep) && fillTowers(creep)) return;
        if (creep.upgradeController(c) === ERR_NOT_IN_RANGE) creep.travelTo(c, { range: 3 });
        return;
    }
    if (!timerLow(creep) && !idle(creep)) {
        if (walls(creep)) return;
        if (spawnBait(creep)) return;
        if (tower(creep)) return;
        if (fillSpawning(creep)) return;
        if (buildBase(creep)) return;
        if (!creep._placed) creep.memory.idle = Game.time + IDLE_RECHECK;   // nothing to do but upgrade
    }
    if (creep.upgradeController(c) === ERR_NOT_IN_RANGE) creep.travelTo(c, { range: 3 });
}

// A walled-in room's deconstructor (system.bait digBody): breaks the way to the controller, the same
// weakest-first one the claimers take (creep.breach), and notes what is left for the sponsor's next
// order. The way open (or the room ours), it goes: a claimer comes next.
function dig(creep, c) {
    const room = creep.room, user = creep.owner.username;
    if (c.my) {
        bait.noteWalls(room.name, 0);
        return creep.suicide();
    }
    if (c.owner || (c.reservation && c.reservation.username !== user)) {
        require('system.expansion').record(room);
        return give(creep, Game.time + BLOCK_RETRY);
    }
    if (!creep.getActiveBodyparts(WORK)) return creep.suicide();
    const breach = require('creep.breach');
    const busy = breach.breach(creep, c, 1);
    const left = breach.left(creep);
    if (left !== undefined) bait.noteWalls(room.name, left);
    if (busy) return;
    if (left === 0 || creep.pos.inRangeTo(c, 1)) {
        bait.noteWalls(room.name, 0);
        return creep.suicide();
    }
    creep.travelTo(c, { range: 1 });     // between searches (creep.breach CHECK_EVERY)
}

function run(creep) {
    const dest = creep.memory.destination;
    if (Game.shard.name !== 'shardX' || !dest) {
        creep.suicide();      // portalStep takes it to shardX; anything else is a stray
        return;
    }
    // Its room is no decoy any more (system.bait release), and not ours: nothing left to do.
    if (!bait.wanted(dest)) {
        creep.suicide();
        return;
    }
    if (combat.escape(creep)) return;
    // While armed hostiles are in this room, or hold the one it is going to, every move keeps out of
    // their reach: in each room it can see (ours nearby give it vision), their reach is a wall.
    // A decoy doesn't wait outside a camped room (as helpers do): it goes on in, round their reach,
    // and when they close on it escape kites it away, over a border if need be. They chase it off
    // their post, and it slips in to the controller when that leaves a way through. Decoys used to
    // park in the highway as soon as they saw their room held (shardX E27N39).
    if (combat.armedThreats(creep.room).length || combat.unsafeToEnter(dest)) {
        const travelTo = creep.travelTo;
        creep.travelTo = (target, options = {}) => travelTo.call(creep, target, Object.assign({}, options, {
            roomCallback: (name, matrix) => combat.avoidReach(name, options.roomCallback ? options.roomCallback(name, matrix) || matrix : matrix),
        }));
    }
    if (creep.room.name !== dest) {
        creep.travelTo(new RoomPosition(25, 25, dest), { range: 20 });
        return;
    }
    const c = creep.room.controller;
    if (!c) return give(creep, Game.time + 100000);
    if (creep.memory.dig) return dig(creep, c);
    if (c.my) return work(creep);
    const user = creep.owner.username;
    if (c.owner || (c.reservation && c.reservation.username !== user)) {
        // Recorded first: a room Harabi reserves becomes a pest room (system.nuisance) right away.
        require('system.expansion').record(creep.room);
        return give(creep, Game.time + BLOCK_RETRY);
    }
    if (c.upgradeBlocked > 0) return give(creep, Game.time + c.upgradeBlocked);
    if (!creep.getActiveBodyparts(CLAIM)) return give(creep, Game.time + 1);
    if (require('system.promised').promised(dest)) return give(creep, Game.time + 100000);   // left to a neighbour
    if (bait.slotTaken()) return creep.suicide();     // the last GCL slot is the expansion's
    require('creep.claimer').signClaim(creep, c);   // signed as it claims (creep.claimer CLAIM_SIGN)
    const result = creep.claimController(c);
    if (result === ERR_NOT_IN_RANGE) {
        // Walls (our own old ones, left up by the attacker) or someone's ramparts closing the
        // controller off, next to it or further out: break the first on the way (creep.breach).
        // More than a deconstructor's worth, and more than it breaks in the life it has left: it goes,
        // and the sponsor sends a deconstructor (system.bait) next.
        const breach = require('creep.breach');
        const busy = breach.breach(creep, c, 1);
        const left = breach.left(creep);
        if (left !== undefined) bait.noteWalls(dest, left);
        if (left >= bait.DIG_HITS && left > breach.power(creep) * (creep.ticksToLive || 0)) return creep.suicide();
        if (!busy) creep.travelTo(c, { range: 1 });
    }
    else if (result === OK) bait.claimed(dest, creep.memory.baitFor);
    else if (result === ERR_GCL_NOT_ENOUGH) {
        bait.noteGcl();
        creep.suicide();
    } else if (result !== ERR_TIRED) give(creep, Game.time + BLOCK_RETRY);
}

module.exports = { run, towerSpot, wallSpots, WALL_HITS, SPAWN_BAIT, IDLE_RECHECK, IDLE_DUTY };
