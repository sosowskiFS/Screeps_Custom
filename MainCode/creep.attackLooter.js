// creep.attackLooter — an attack order's looters (system.attackQuads, camp phase): CARRY/MOVE creeps that
// empty the target's storage, terminal and ruins into the home room's storage.
//   - Looting: to the target room (paths there never cross a rampart: creep.attackCamp.go), then the nearest
//     store with something in it that can be withdrawn from (none under a rampart of his: the quads broke
//     those, combat.siege.spared); compounds and minerals before energy. Full, or nothing left: home.
//   - Delivering: into the home storage (its terminal when the storage is full).
//   - Held off while the order says the room isn't secure (or in safe mode): out of the room, waiting.
//     Armed hostiles within 5: away from them (combat.tactics.escape).
//   - The order declaimed (it ends then), it carries on while there is loot; any other end recalls it, and
//     with nothing left it is recalled (creep.recall: recycled at home).
const attack = require('system.attackQuads');
const intel = require('combat.intel');
const tactics = require('combat.tactics');

const THREAT_RANGE = 5;

function pos(x, y, room) { return new RoomPosition(x, y, room); }
function used(s) { return (s.store && s.store.getUsedCapacity && s.store.getUsedCapacity()) || 0; }
// Stores in the room it can take from: his storage and terminal with no hostile rampart over them, ruins.
function stores(room) {
    const ramparts = new Set(room.find(FIND_STRUCTURES).filter(s => s.structureType === STRUCTURE_RAMPART && !s.my && !s.isPublic)
        .map(s => s.pos.x * 50 + s.pos.y));
    const out = room.find(FIND_STRUCTURES).filter(s => require('combat.siege').spared(s) && !s.my && used(s) > 0 && !ramparts.has(s.pos.x * 50 + s.pos.y));
    for (const r of room.find(FIND_RUINS)) if (used(r) > 0) out.push(r);
    return out;
}
// What is in a store, the most valuable first: anything but energy, the most of it first, then energy.
function pick(store) {
    const types = Object.keys(store).filter(r => store[r] > 0);
    types.sort((a, b) => (a === RESOURCE_ENERGY) - (b === RESOURCE_ENERGY) || store[b] - store[a]);
    return types[0];
}
// May it go in: the order (if any) has the room held, secure and out of safe mode.
function cleared(o) {
    if (!o) return true;   // declaimed: the order is over, the loot is still there
    return o.phase === 'camp' && attack.secure(o) && !(attack.safeModeLeft(o) > 0);
}

function deliver(creep) {
    const home = Game.rooms[creep.memory.homeRoom];
    if (!home) { creep.travelTo(pos(25, 25, creep.memory.homeRoom), { range: 20 }); return; }
    const type = pick(creep.store);
    const amount = creep.store[type] || 0;
    const into = [home.storage, home.terminal].find(s => s && s.my && s.store.getFreeCapacity(type) >= Math.min(amount, 1)) || home.storage;
    if (!into) { creep.travelTo(pos(25, 25, home.name), { range: 20 }); return; }
    if (creep.room.name !== home.name || creep.pos.getRangeTo(into) > 1) { creep.travelTo(into, { range: 1 }); return; }
    creep.transfer(into, type);
}

// The store it is after (memory.lootFrom), kept until it is empty or gone: the one with the most in it. Its
// goal is the same outside the room and in, or the two pull different ways: outside it made for the room's
// middle and came in by the nearest border (E17N43's north edge at 35-38), inside it made for the terminal,
// whose way led back out and round, and it flipped over the border every tick (2026-12-09).
function lootFrom(creep, list) {
    let s = creep.memory.lootFrom && list.find(x => x.id === creep.memory.lootFrom);
    if (!s) {
        s = list.slice().sort((a, b) => used(b) - used(a))[0];
        creep.memory.lootFrom = s && s.id;
    }
    return s;
}
function loot(creep, o) {
    const target = creep.memory.destination;
    const room = Game.rooms[target];
    if (creep.room.name !== target) {
        if (!cleared(o)) return;   // waits where it is (outside the room)
        // Straight for its store when the room is in sight, else for the room.
        const list = room ? stores(room) : [];
        const s = list.length && lootFrom(creep, list);
        require('creep.attackCamp').go(creep, s ? s.pos : pos(25, 25, target), s ? 1 : 20);
        return;
    }
    if (!cleared(o)) { creep.travelTo(pos(25, 25, creep.memory.homeRoom), { range: 20 }); return; }
    const list = stores(creep.room);
    if (!list.length) {
        // Nothing left: what it has goes home; empty, it is done.
        if (creep.store.getUsedCapacity() > 0) { creep.memory.lootFull = 1; return deliver(creep); }
        creep.memory.attackDone = 1;   // its job is done: not a loss (system.attackQuads.countLosses)
        return require('creep.recall').recall(creep);
    }
    const s = lootFrom(creep, list);
    if (creep.pos.getRangeTo(s) > 1) { require('creep.attackCamp').go(creep, s.pos, 1); return; }
    const type = pick(s.store);
    if (type) creep.withdraw(s, type, Math.min(s.store[type], creep.store.getFreeCapacity()));
}

function run(creep) {
    const o = attack.order(creep.memory.destination);
    const carrying = creep.store.getUsedCapacity() > 0;
    if (creep.memory.attackRecall || creep.memory.attackDone) {
        if (carrying) return deliver(creep);
        return require('creep.recall').recall(creep);
    }
    if (o && !creep.memory.lootFull && require('creep.attackCamp').keepClear(creep, o)) return;
    if (creep.room.name === creep.memory.destination) {
        const threats = intel.roomIntel(creep.room).threats || [];
        if (threats.some(t => creep.pos.getRangeTo(t) <= THREAT_RANGE) && tactics.escape(creep)) return;
    }
    if (!creep.store.getFreeCapacity()) creep.memory.lootFull = 1;
    else if (!carrying) delete creep.memory.lootFull;
    // Too little life left for another round trip: what it has goes home.
    if (!creep.memory.lootFull && carrying && creep.room.name !== creep.memory.destination &&
        (creep.ticksToLive || 1500) < 2 * attack.travelTicks(o || { home: creep.memory.homeRoom, target: creep.memory.destination })) creep.memory.lootFull = 1;
    if (creep.memory.lootFull) return deliver(creep);
    return loot(creep, o);
}

module.exports = { run, stores, pick, cleared };
