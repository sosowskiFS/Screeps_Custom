// creep.xBoostHauler — carries T3 boosts (XGH2O and the quads' XGHO2, XKHO2, XZHO2, XLHO2, XUH2O, XZH2O) from a shardX room's sponsor to the room
// (system.xBoost). CARRY+MOVE only: its cargo is worth far more than its body, so it never fights.
//   Home shard: loads memory.load from the home's terminal/storage (homeStep, called by
//     system.shardX.portalStep), then walks to the corner portal, kiting anything armed on the way
//     (combat.tactics.escape). Nothing to carry: recycled at home. Recalled (shardX switched off, the
//     room no longer a target): the cargo back into the home's terminal/storage, then recycled.
//   shardX: every tick the multi-room flee first (combat.tactics.avoidDanger: kites what could hit it,
//     keeps out of the room it hopped from, routes round armed hostiles). It waits outside its room
//     while armed hostiles hold it. In the room: the load into the terminal (the storage while there is
//     none, or the terminal is full), then recycled at the room's spawn.
const runtimeCache = require('runtime.cache');

const X_SHARD = 'shardX';

function carried(creep) {
    return Object.keys(creep.store || {}).find(res => (creep.store[res] || 0) > 0);
}

// The terminal, else the storage (none yet, or the terminal full).
function into(room, res) {
    return [room.terminal, room.storage].find(s => s && s.my !== false && s.store && s.store.getFreeCapacity(res) > 0) || null;
}

// At home before the trip: withdraws memory.load, one resource a tick. Returns true while loading.
function loadForTrip(creep) {
    const m = creep.memory;
    if (m.loaded) return false;
    const home = m.homeRoom && Game.rooms[m.homeRoom];
    if (!home || creep.room.name !== home.name) {
        m.loaded = 1;
        return false;
    }
    const xBoost = require('system.xBoost');
    for (const res of Object.keys(m.load || {})) {
        const free = creep.store.getFreeCapacity();
        const want = Math.min((m.load[res] || 0) - (creep.store[res] || 0), free, xBoost.available(home, res));
        if (want <= 0) continue;
        const from = [home.terminal, home.storage].find(s => s && s.my !== false && (s.store[res] || 0) > 0);
        if (!from) continue;
        const result = creep.withdraw(from, res, Math.min(want, from.store[res]));
        if (result === ERR_NOT_IN_RANGE) {
            creep.travelTo(from, { range: 1, maxRooms: 1 });
            return true;
        }
        if (result === OK) return true;
    }
    m.loaded = 1;
    return false;
}

// Cancelled: cargo back home, then recycled (creep.recall).
function recall(creep) {
    const home = Game.rooms[creep.memory.homeRoom];
    const res = carried(creep);
    const sameShard = !creep.memory.hs || creep.memory.hs === Game.shard.name;
    if (res && home && sameShard && creep.room.name === home.name) {
        const to = into(home, res);
        if (to) {
            if (creep.transfer(to, res) === ERR_NOT_IN_RANGE) creep.travelTo(to, { range: 1, maxRooms: 1 });
            return;
        }
    }
    require('creep.recall').recall(creep);
}

// Home shard, from system.shardX.portalStep before it walks the creep to the portal. True: handled.
function homeStep(creep) {
    if (loadForTrip(creep)) return true;
    if (!carried(creep)) {
        recall(creep);   // the sponsor had nothing to send after all
        return true;
    }
    return require('combat.tactics').escape(creep);
}

function recycle(creep) {
    const spawns = runtimeCache.find(creep.room, FIND_MY_SPAWNS);
    const spawn = spawns.length ? creep.pos.findClosestByRange(spawns) : null;
    if (!spawn) {
        creep.suicide();
        return;
    }
    if (spawn.recycleCreep(creep) === ERR_NOT_IN_RANGE) creep.travelTo(spawn, { range: 1, maxRooms: 1 });
}

function run(creep) {
    if (Game.shard.name !== X_SHARD) {
        recall(creep);   // portalStep takes it to shardX; without a portal to take it is a stray
        return;
    }
    const dest = creep.memory.destination;
    if (!dest) return recycle(creep);
    const combat = require('combat.tactics');
    if (combat.avoidDanger(creep, dest)) return;
    if (creep.room.name !== dest) {
        // Its room held by armed hostiles (seen, or recently marked): wait outside, off the border.
        if (combat.unsafeToEnter(dest)) {
            const { x, y } = creep.pos;
            if (x <= 1 || y <= 1 || x >= 48 || y >= 48) creep.travelTo(new RoomPosition(25, 25, creep.room.name), { range: 20, maxRooms: 1 });
            return;
        }
        creep.travelTo(new RoomPosition(25, 25, dest), { range: 20 });
        return;
    }
    const res = carried(creep);
    if (res) {
        const to = into(creep.room, res);
        if (to) {
            if (creep.transfer(to, res) === ERR_NOT_IN_RANGE) creep.travelTo(to, { range: 1, maxRooms: 1 });
            return;
        }
    }
    recycle(creep);
}

module.exports = { run, homeStep, recall, loadForTrip, carried };
