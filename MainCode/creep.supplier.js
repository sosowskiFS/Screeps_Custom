// Tower supplier: stands on the room's Supply tile (centre of the core) and keeps the towers
// filled from the storage, then the spawn(s) beside the tile: two intents a refill, where a
// distributor walks there and back (a move intent a step, and its pathing) for each 300 a spawn takes. Without a usable Supply tile (no flag, or base migration has not
// cleared it yet) it does the same job on foot, so towers never go unfed. Up to RCL6, not under
// attack, it also fills the room's other spawns and extensions (fillSinks).
const BLOCKED_RECHECK = 50;   // ticks between re-checking a Supply tile that had a structure on it
const SPAWN_RECHECK = 1000;   // ticks between looking again for spawns beside the Supply tile

// Can a creep stand on the Supply tile? (Migration may put the flag on a tile an old structure
// still occupies until it is moved.)
function standable(pos) {
    return !pos.lookFor(LOOK_STRUCTURES).some(s =>
        s.structureType !== STRUCTURE_ROAD && s.structureType !== STRUCTURE_CONTAINER &&
        !(s.structureType === STRUCTURE_RAMPART && s.my));
}

// Another of our creeps on the Supply tile, walled in there (the core round it: every neighbour a wall or
// a structure nobody can stand on), can never leave: the only way onto the tile is being spawned there.
// A spawn beside the tile recycles it (its energy comes back). shard2 E32N39: a far miner spawned onto
// it held the tile for its whole life while the supplier fed the towers on foot. True when one was recycled.
const SOLID = () => new Set([STRUCTURE_SPAWN, STRUCTURE_TOWER, STRUCTURE_STORAGE, STRUCTURE_TERMINAL, STRUCTURE_LINK,
    STRUCTURE_EXTENSION, STRUCTURE_LAB, STRUCTURE_FACTORY, STRUCTURE_POWER_SPAWN, STRUCTURE_NUKER, STRUCTURE_OBSERVER,
    STRUCTURE_WALL, STRUCTURE_CONTROLLER]);
// The spawns beside the Supply tile when every neighbour of it is solid (a wall, or a structure nobody can
// stand on), or null when a creep could walk onto it.
function enclosure(room, pos) {
    const terrain = room.getTerrain();
    const solid = SOLID();
    const spawns = [];
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        if (!dx && !dy) continue;
        const x = pos.x + dx, y = pos.y + dy;
        if (terrain.get(x, y) & TERRAIN_MASK_WALL) continue;
        const here = room.lookForAt(LOOK_STRUCTURES, x, y);
        if (!here.some(st => solid.has(st.structureType) || (st.structureType === STRUCTURE_RAMPART && !st.my && !st.isPublic))) return null;
        for (const st of here) if (st.structureType === STRUCTURE_SPAWN && st.my) spawns.push(st);
    }
    return spawns;
}
// On its tile with every neighbour solid: it can't walk anywhere, and a trip is a path search every tick for
// nothing (shard2 E12N15, for a tower two tiles off). Looked at again every WALLED_RECHECK ticks (heap).
const WALLED_RECHECK = 50;
const walled = Object.create(null);
function walledIn(creep) {
    if (!creep.memory.atSpot || !creep.room || typeof creep.room.getTerrain !== 'function' || typeof creep.room.lookForAt !== 'function') return false;
    const key = creep.room.name + ':' + creep.pos.x + ',' + creep.pos.y;
    const known = walled[key];
    if (known && Game.time - known.t < WALLED_RECHECK) return known.in;
    walled[key] = { t: Game.time, in: !!enclosure(creep.room, creep.pos) };
    return walled[key].in;
}
// A tower short of energy that a supplier on the Supply tile can't reach: the distributor's
// (creep.distributor). It stood full beside E12N15's empty one, in a room under attack. Null when there is none.
const STRAY_FREE = 300;       // worth a distributor's trip
function strayTower(room) {
    const needing = (Memory.towerNeedEnergy && Memory.towerNeedEnergy[room.name]) || [];
    const flag = needing.length ? Game.flags[room.name + 'Supply'] : null;
    if (!flag || !flag.pos) return null;
    for (const id of needing) {
        const t = Game.getObjectById(id);
        if (t && t.pos && t.store && t.store.getFreeCapacity(RESOURCE_ENERGY) >= STRAY_FREE &&
            Math.max(Math.abs(t.pos.x - flag.pos.x), Math.abs(t.pos.y - flag.pos.y)) > 1) return t;
    }
    return null;
}
function freeSpot(creep, flag) {
    if (!flag || (creep.pos.x === flag.pos.x && creep.pos.y === flag.pos.y)) return false;
    const room = Game.rooms[flag.pos.roomName];
    if (!room) return false;
    const occupant = room.lookForAt(LOOK_CREEPS, flag.pos.x, flag.pos.y)[0];
    if (!occupant || !occupant.my || /^supplier/.test((occupant.memory && occupant.memory.priority) || '')) return false;
    const spawns = enclosure(room, flag.pos);
    if (!spawns) return false;
    const spawn = spawns[0];
    if (!spawn || spawn.recycleCreep(occupant) !== OK) return false;
    console.log('[supplier] ' + room.name + ': recycled ' + occupant.name + ' (' + ((occupant.memory && occupant.memory.priority) || '?') + '), walled in on the Supply tile');
    return true;
}

// A supplier walled out of its empty Supply tile (spawned outside while the core was being rebuilt: the
// room then spawned suppliers in any direction) can never reach it. It used to try to walk there for its
// whole life and do nothing else (shard1 E19N59: 1,729 ticks stuck, the towers unfed). When the spawn
// beside the tile can now put a supplier straight onto it (spawn.BuildCreeps5.supplierDirections), it is
// recycled at the nearest spawn and the room's essentials spawn one there. Otherwise it works on foot.
// True while it is handling that.
function lockedOut(creep, flag) {
    if (!flag || (creep.pos.x === flag.pos.x && creep.pos.y === flag.pos.y) || creep.room.name !== flag.pos.roomName) return false;
    const room = creep.room;
    if (room.lookForAt(LOOK_CREEPS, flag.pos.x, flag.pos.y).length) return false;
    const spawns = enclosure(room, flag.pos);
    if (!spawns) return false;
    const direct = spawns.some(sp => {
        const dirs = require('spawn.BuildCreeps5').supplierDirections(room, sp).supplierDirection;
        return dirs.length === 1 && dirs[0] === sp.pos.getDirectionTo(flag.pos);
    });
    if (!direct) {
        creep.memory.spotBlockedUntil = Game.time + BLOCKED_RECHECK;   // on foot for now
        return false;
    }
    const spawn = creep.pos.findClosestByRange(FIND_MY_SPAWNS);
    if (!spawn) return false;
    const result = spawn.recycleCreep(creep);
    if (result === ERR_NOT_IN_RANGE) creep.travelTo(spawn, { range: 1, maxRooms: 1 });
    else if (result === OK) console.log('[supplier] ' + room.name + ': recycled ' + creep.name + ', walled out of the Supply tile; the next spawns onto it');
    return true;
}

// Rooms up to RCL6 (HELP_MAX_RCL): with the towers fed and the spawns beside its tile full, the
// supplier fills the other spawns and extensions as well, from the storage (the empty branch), where
// it used to stand on its tile with nothing to do most of the time. Not under attack: then it keeps
// to its tile and the towers. Never the controller container (the distributor's).
const HELP_MAX_RCL = 6;
function underAttack(room) {
    return (Memory.roomsUnderAttack || []).indexOf(room.name) !== -1;
}
function helps(room) {
    const c = room.controller;
    return !!(c && c.my && c.level <= HELP_MAX_RCL && !underAttack(room));
}
// The nearest spawn or extension with room for energy, not one another creep is already taking
// energy to (a distributor's structureTarget). True when it took the tick.
function fillSinks(creep) {
    const room = creep.room;
    if (!helps(room) || room.energyAvailable >= room.energyCapacityAvailable || walledIn(creep)) { delete creep.memory.fillTarget; return false; }
    const runtimeCache = require('runtime.cache');
    let target = creep.memory.fillTarget && Game.getObjectById(creep.memory.fillTarget);
    if (!target || target.store.getFreeCapacity(RESOURCE_ENERGY) <= 0) {
        const claimed = new Set();
        for (const c of runtimeCache.find(room, FIND_MY_CREEPS)) {
            if (c !== creep && c.memory && c.memory.structureTarget) claimed.add(c.memory.structureTarget);
        }
        const open = runtimeCache.find(room, FIND_MY_STRUCTURES).filter(st =>
            (st.structureType === STRUCTURE_EXTENSION || st.structureType === STRUCTURE_SPAWN) &&
            st.store.getFreeCapacity(RESOURCE_ENERGY) > 0 && !claimed.has(st.id));
        target = open.length ? creep.pos.findClosestByRange(open) : null;
    }
    if (!target) { delete creep.memory.fillTarget; return false; }
    creep.memory.fillTarget = target.id;
    const result = creep.transfer(target, RESOURCE_ENERGY);
    if (result === ERR_NOT_IN_RANGE) creep.travelTo(target, { range: 1, maxRooms: 1 });
    else delete creep.memory.fillTarget;   // done (or refused): the next one next tick
    return true;
}
// Off its tile with nothing to do: back to it (storage and the core towers in reach without a step).
function backToSpot(creep, flag, spot) {
    if (!flag || creep.memory.spot !== spot || (creep.pos.x === flag.pos.x && creep.pos.y === flag.pos.y)) return;
    if (Game.time < (creep.memory.spotBlockedUntil || 0) || !standable(flag.pos)) return;
    creep.travelTo(flag);
}

var creep_supplier = {

    /** @param {Creep} creep **/
    run: function(creep) {
        if (creep.ticksToLive <= creep.memory.deathWarn && creep.memory.priority != 'supplierNearDeath') {
            creep.memory.priority = 'supplierNearDeath';
        }

        // Walk to the Supply tile once, and again whenever the flag moves (base migration).
        const flag = Game.flags[creep.room.name + "Supply"];
        freeSpot(creep, flag);
        if (lockedOut(creep, flag)) return;
        const spot = flag ? flag.pos.x + ',' + flag.pos.y : undefined;
        if (flag && creep.memory.spot !== spot && Game.time >= (creep.memory.spotBlockedUntil || 0)) {
            if (creep.pos.x == flag.pos.x && creep.pos.y == flag.pos.y) {
                creep.memory.spot = spot;
                creep.memory.atSpot = true;
                delete creep.memory.spawns;
            } else if (standable(flag.pos)) {
                creep.travelTo(flag);
                if (!creep.memory.travelDistance && creep.memory._trav && creep.memory._trav.path) {
                    creep.memory.travelDistance = creep.memory._trav.path.length;
                    creep.memory.deathWarn = (creep.memory.travelDistance + _.size(creep.body) * 3) + 15;
                }
                return;
            } else {
                creep.memory.spotBlockedUntil = Game.time + BLOCKED_RECHECK;
            }
        }

        // Parked only on its tile: on foot it has to give way like anyone (a lane past the core runs beside it).
        if (flag && creep.memory.spot === spot) creep.memory.atSpot = creep.pos.x === flag.pos.x && creep.pos.y === flag.pos.y;

        // Out on foot (a stray tower took it off its tile) while a tower beside the Supply tile needs energy:
        // back to the tile, where storage and those towers are in reach without a step.
        if (flag && creep.memory.spot === spot && (creep.pos.x !== flag.pos.x || creep.pos.y !== flag.pos.y) && Game.time >= (creep.memory.spotBlockedUntil || 0)) {
            const needing = (Memory.towerNeedEnergy && Memory.towerNeedEnergy[creep.room.name]) || [];
            const core = needing.map(id => Game.getObjectById(id)).some(t => t && t.pos &&
                Math.max(Math.abs(t.pos.x - flag.pos.x), Math.abs(t.pos.y - flag.pos.y)) === 1);
            if (core && standable(flag.pos)) {
                creep.travelTo(flag);
                return;
            }
        }

        // Energy dropped on its own tile (nobody else can reach it there, room.reach): its own.
        if (creep.memory.atSpot && creep.store && creep.pos.lookFor && creep.store.getFreeCapacity(RESOURCE_ENERGY) > 0) {
            const here = creep.pos.lookFor(LOOK_RESOURCES).find(r => r.resourceType === RESOURCE_ENERGY);
            if (here) creep.pickup(here);
        }

        if (_.sum(creep.carry) == 0) {
            //Get from storage; the terminal first when it is in reach and the room draws on it first
            // (creep.logistics.homeEnergy). Otherwise distributors keep the storage stocked.
            const home = require('creep.logistics').homeEnergy(creep.room, 1);
            var storageTarget = home && home === creep.room.terminal && creep.pos.isNearTo(home) ? home : creep.room.storage;
            if (storageTarget) {
                if (creep.withdraw(storageTarget, RESOURCE_ENERGY) == ERR_NOT_IN_RANGE) {
                    creep.travelTo(storageTarget);
                }
            }
        } else if (!(Memory.towerNeedEnergy[creep.room.name] && Memory.towerNeedEnergy[creep.room.name].length)) {
            // Under attack: towers only, waiting on its tile.
            if (underAttack(creep.room)) {
                delete creep.memory.fillTarget;
                backToSpot(creep, flag, spot);
                return;
            }
            // Towers fed: the spawn(s) beside the Supply tile (looked up per tile, again every
            // SPAWN_RECHECK ticks for one built since).
            let fed = false;
            if (creep.memory.atSpot) {
                if (!creep.memory.spawns || Game.time - (creep.memory.spawnsAt || 0) >= SPAWN_RECHECK) {
                    creep.memory.spawns = creep.room.find(FIND_MY_SPAWNS).filter(sp => creep.pos.isNearTo(sp)).map(sp => sp.id);
                    creep.memory.spawnsAt = Game.time;
                }
                const hungry = creep.memory.spawns.map(id => Game.getObjectById(id))
                    .find(sp => sp && sp.store.getFreeCapacity(RESOURCE_ENERGY) > 0);
                if (hungry) { creep.transfer(hungry, RESOURCE_ENERGY); fed = true; }
                else if (creep.memory.spawns.some(id => !Game.getObjectById(id))) delete creep.memory.spawns;   // one gone
            }
            // Young rooms: the other spawns and extensions too, then back to its tile.
            if (!fed && !fillSinks(creep)) backToSpot(creep, flag, spot);
        } else {
            // Those it can reach from where it stands first: stray towers off the core must not walk it
            // past the ones beside it (shard2 E26N32: five towers empty, its supplier out of reach of them).
            const needing = Memory.towerNeedEnergy[creep.room.name];
            const beside = creep.pos.isNearTo ? needing.map(id => Game.getObjectById(id)).find(t => t && t.pos && creep.pos.isNearTo(t)) : null;
            var target = beside || Game.getObjectById(needing[0]);
            if (target) {
                if (creep.transfer(target, RESOURCE_ENERGY) == ERR_NOT_IN_RANGE && !walledIn(creep)) {
                    creep.travelTo(target);
                }
            } else {
                //Destroyed, remove from list
                Memory.towerNeedEnergy[creep.room.name].splice(0, 1);
            }
        }
    }
};

module.exports = creep_supplier;
module.exports.freeSpot = freeSpot;
module.exports.walledIn = walledIn;
module.exports.strayTower = strayTower;
module.exports.lockedOut = lockedOut;
module.exports.enclosure = enclosure;
module.exports.fillSinks = fillSinks;
module.exports.HELP_MAX_RCL = HELP_MAX_RCL;
