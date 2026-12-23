// Heap-only tick data. Never retain Game objects across tick boundaries.
let tick;
let state;
function current() {
    if (tick !== Game.time || !state) {
        tick = Game.time;
        state = { rooms: Object.create(null), roomCreeps: Object.create(null), homes: null, orders: Object.create(null), pending: [] };
    }
    return state;
}
// Independent arrays allow callers to sort/splice. Predicates always run again:
// creep memory and other script-owned properties can change during a tick.
function find(room, type, options) {
    // Site membership can change during planning; keep these reads native.
    if (type === FIND_CONSTRUCTION_SITES || type === FIND_MY_CONSTRUCTION_SITES) return room.find(type, options);
    const rooms = current().rooms;
    const queries = rooms[room.name] || (rooms[room.name] = Object.create(null));
    let entry = queries[type];
    if (!entry) entry = queries[type] = { values: room.find(type), types: null };
    const filter = options && options.filter;
    if (!filter) return entry.values.slice();
    if (typeof filter === 'object' && Object.keys(filter).length === 1 && filter.structureType !== undefined) {
        if (!entry.types) {
            entry.types = Object.create(null);
            for (const value of entry.values) {
                const key = value.structureType;
                (entry.types[key] || (entry.types[key] = [])).push(value);
            }
        }
        return (entry.types[filter.structureType] || []).slice();
    }
    return _.filter(entry.values, filter);
}
// The tick's shared list itself, not a copy: for hot read-only callers (path matrices, choke maps,
// kite grids). Never sort, splice or push it, and never hand it on to code that might.
function findShared(room, type) {
    if (type === FIND_CONSTRUCTION_SITES || type === FIND_MY_CONSTRUCTION_SITES) return room.find(type);
    const rooms = current().rooms;
    const queries = rooms[room.name] || (rooms[room.name] = Object.create(null));
    let entry = queries[type];
    if (!entry) entry = queries[type] = { values: room.find(type), types: null };
    return entry.values;
}
// Used during spawning, before roles can reassign homeRoom.
function homeCreeps(roomName) {
    const data = current();
    if (!data.homes) {
        data.homes = Object.create(null);
        for (const name in Game.creeps) {
            const creep = Game.creeps[name];
            const home = creep.memory.homeRoom;
            (data.homes[home] || (data.homes[home] = [])).push(creep);
        }
        for (const ghost of data.pending) {
            const home = ghost.memory.homeRoom;
            (data.homes[home] || (data.homes[home] = [])).push(ghost);
        }
    }
    return data.homes[roomName] || [];
}
// Our quad creeps (guard and attack squads), once a tick: the guard and boost code asked every creep of the shard for its
// memory a dozen times a tick (shard2, 394 creeps: about 8 CPU). Recounted if creeps came or went meanwhile. Read only.
function squadCreeps() {
    const data = current(), n = Object.keys(Game.creeps).length;
    if (!data.squads || data.squadsOf !== Game.creeps || data.squadsN !== n) {
        data.squads = [];
        for (const name in Game.creeps) {
            const creep = Game.creeps[name], m = creep.memory;
            if (m && (m.guardSquad || m.attackSquad)) data.squads.push(creep);
        }
        data.squadsOf = Game.creeps;
        data.squadsN = n;
    }
    return data.squads;
}
// A creep became one of a squad mid-tick (its memory came with it from another shard).
function squadsChanged() { current().squads = null; }
// Our spawns by room, once a tick. Read only.
function spawnsOf(roomName) {
    const data = current(), n = Object.keys(Game.spawns).length;
    if (!data.spawns || data.spawnsOf !== Game.spawns || data.spawnsN !== n) {
        data.spawns = Object.create(null);
        for (const name in Game.spawns) {
            const spawn = Game.spawns[name], at = spawn.room.name;
            (data.spawns[at] || (data.spawns[at] = [])).push(spawn);
        }
        data.spawnsOf = Game.spawns;
        data.spawnsN = n;
    }
    return data.spawns[roomName] || [];
}
// structure.isActive() without the engine's walk over every object of the room (it ranks the structures of the type by
// their distance to the controller): at RCL8 every structure the level allows is active.
function active(structure) {
    const c = structure.room && structure.room.controller;
    if (c && c.my && c.level >= 8) return true;
    return typeof structure.isActive !== 'function' || structure.isActive();
}
function marketOrders(resourceType, type, predicate) {
    if (!require('runtime.world').market()) return [];   // Seasonal World: no orders to trade with
    const orders = current().orders;
    const key = type + ':' + resourceType;
    if (!orders[key]) orders[key] = Game.market.getAllOrders({ resourceType, type });
    return predicate ? orders[key].filter(predicate) : orders[key].slice();
}
// A creep ordered with spawnCreep this tick is not in Game.creeps until next tick. Every spawn
// in a room runs its census on the same tick, so without this each one sees the job unfilled
// and orders its own creep. Placeholders join every census for the rest of the tick: home
// creeps, the room creep list used by the room spawners and the per-role counts.
function notePending(spawn, name, memory) {
    const data = current();
    const ghost = { name, id: '', memory, pending: true, spawning: true, my: true, room: spawn.room, pos: spawn.pos,
        hits: 1, hitsMax: 1, ticksToLive: 1500, body: [], getActiveBodyparts: () => 0 };
    data.pending.push(ghost);
    const home = memory.homeRoom;
    if (data.homes && home) (data.homes[home] || (data.homes[home] = [])).push(ghost);
    const roomList = data.roomCreeps[spawn.room.name];
    if (roomList) roomList.push(ghost);
    const roles = data.spawnRoles && data.spawnRoles.roleByRoom;
    if (roles && home && memory.priority) {
        const counts = roles[home] || (roles[home] = {});
        counts[memory.priority] = (counts[memory.priority] || 0) + 1;
    }
    return ghost;
}
// Creeps ordered this tick, optionally only those spawning in one room.
function pendingCreeps(roomName) {
    const pending = current().pending;
    return roomName ? pending.filter(g => g.room && g.room.name === roomName) : pending.slice();
}
// A room's neighbours by exit direction (Game.map.describeExits): the map never changes, and this is asked for
// every room with creeps in it every tick (combat.tactics.threatsAround). Read only.
const exitsOfRoom = Object.create(null);
const NO_EXITS = Object.freeze({});
function exitsOf(roomName) {
    const describe = Game.map && Game.map.describeExits;
    if (typeof describe !== 'function') return NO_EXITS;
    const known = exitsOfRoom[roomName];
    if (known) return known;
    const exits = Game.map.describeExits(roomName);
    return exits ? (exitsOfRoom[roomName] = exits) : NO_EXITS;
}
function invalidateRoom(roomName) {
    delete current().rooms[roomName];
    delete current().roomCreeps[roomName];
}
module.exports = { current, find, findShared, homeCreeps, squadCreeps, squadsChanged, spawnsOf, active, exitsOf, marketOrders, invalidateRoom, notePending, pendingCreeps };
