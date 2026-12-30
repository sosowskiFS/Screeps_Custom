"use strict";
// defense.loot — energy lying about a room of ours while it is attacked (dropped, in tombstones, in ruins).
//
// Attackers and defenders killed by the walls leave 500-1,000 energy each, and a miner whose hauler can't come leaves
// thousands (shardX W1N9, 2026-12-30: 7,300 beside its west source, most of it decayed while the storage ran dry).
//   - What can be got at safely (tileFor): from a tile within 1 of it that the creep walks to without stepping outside the walls
//     or on a tile an attacker could hit (combat.tactics.workerDanger; ramparts of ours that hold are safe). One out in the
//     open only while no attacker is near the way there (defense.shelter.routeSafe): the far side of the room.
//   - Salvagers (creep.salvager) take what lies so and store it. Not from a rampart a defender stands on.
//   - Repairers (fetch) with nothing left to repair with take it from the ramparts too, changing places with the
//     defender there for a tick (traveler.mayDisplace): onto the tile, energy taken, back where it came from, the defender back
//     on its post. Then they repair with it. The storage's energy stays where it is.
const runtimeCache = require('runtime.cache');
const shelter = require('defense.shelter');

const WORTH = 50;                 // energy
const FAR = 25;                   // steps a repairer goes for it
const GIVE_UP = 40;               // ticks
const BAN = 100;
const STEPS = [[0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]];
const KEY = (x, y) => x * 50 + y;

function energyOf(o) { return o.store ? o.store[RESOURCE_ENERGY] || 0 : o.resourceType === RESOURCE_ENERGY ? o.amount || 0 : 0; }
function piles(room) {
    const tick = runtimeCache.current(), cache = tick.loot || (tick.loot = Object.create(null));
    return cache[room.name] || (cache[room.name] = [].concat(room.find(FIND_DROPPED_RESOURCES), room.find(FIND_TOMBSTONES), room.find(FIND_RUINS)).filter(o => energyOf(o) >= WORTH));
}
// The tiles this creep can walk to in safety, from where it is: Map(tile -> steps). Once a creep a tick. null: nobody holds it in.
const walks = Object.create(null);
function walk(creep) {
    const room = creep.room, hit = walks[creep.name];
    if (hit && hit.t === Game.time && hit.room === room.name) return hit.out;
    const s = shelter.state(room);
    let out = null;
    if (s) {
        // (A repairer's way leads through the defenders it changes places with.)
        const matrix = require('traveler').Traveler.passMatrix(creep, room);
        const pockets = shelter.pocketsOf(room, { outside: s.outside, danger: s.danger, matrix, pockets: null }), danger = require('combat.tactics').workerDanger(creep), start = KEY(creep.pos.x, creep.pos.y);
        out = new Map([[start, 0]]);
        for (const k of out.keys()) {
            const x = Math.floor(k / 50), y = k % 50;
            for (const [dx, dy] of STEPS) {
                const n = KEY(x + dx, y + dy);
                if (x + dx < 0 || y + dy < 0 || x + dx > 49 || y + dy > 49 || out.has(n) || !pockets[n] || danger.has(n)) continue;
                out.set(n, out.get(k) + 1);
            }
        }
    }
    walks[creep.name] = { t: Game.time, room: room.name, out };
    return out;
}
// Where it would stand to take this: { x, y, steps }, or null: it can't in safety. swap: a defender's place will do.
function tileFor(creep, o, swap) {
    const way = walk(creep);
    if (!way) return { x: o.pos.x, y: o.pos.y, steps: creep.pos.getRangeTo(o) };
    const taken = new Set(creep.room.find(FIND_CREEPS).filter(c => c.name !== creep.name && !(swap && c.my && c.memory && c.memory.priority === 'defender')).map(c => KEY(c.pos.x, c.pos.y)));
    let best = null;
    for (const [dx, dy] of STEPS.concat([[0, 0]])) {
        const x = o.pos.x + dx, y = o.pos.y + dy, steps = way.get(KEY(x, y));
        if (steps !== undefined && !taken.has(KEY(x, y)) && (!best || steps < best.steps)) best = { x, y, steps };
    }
    return best;
}
// For the salvager: can it get that and live?
function safe(creep, o) {
    if (!o || !o.pos) return false;
    if (tileFor(creep, o, false)) return true;
    const s = shelter.state(creep.room);
    return !!s && !!s.outside[KEY(o.pos.x, o.pos.y)] && shelter.routeSafe(creep.room, s, creep.pos, o.pos, 1);
}

// A repairer out of energy: to the nearest of it for its size, and back. True while it is at that.
function fetch(creep) {
    const m = creep.memory, room = creep.room;
    const stop = ban => { delete m.loot; if (ban) m.lootBan = Game.time + BAN; return false; };
    if (!shelter.state(room)) return m.loot ? stop() : false;
    if (m.loot && m.loot.back) {          // it has it: off the wall, the defender takes its post again
        const [x, y] = m.loot.back, at = creep.pos;
        delete m.loot;
        const d = Math.max(Math.abs(x - at.x), Math.abs(y - at.y));
        if (d === 1) { creep.move(at.getDirectionTo(new RoomPosition(x, y, room.name))); return true; }
        return false;
    }
    const free = creep.store.getFreeCapacity(RESOURCE_ENERGY);
    if ((creep.store[RESOURCE_ENERGY] || 0) > 0 || !(free > 0) || m.lootBan > Game.time) return m.loot ? stop() : false;
    if (m.loot && Game.time - m.loot.t > GIVE_UP) return stop(true);
    creep._looting = true;
    const others = new Set(room.find(FIND_MY_CREEPS).filter(c => c.name !== creep.name && c.memory && c.memory.loot).map(c => c.memory.loot.id));
    let best = null, worth = 0, tile = null;
    for (const o of piles(room)) {
        if (others.has(o.id)) continue;
        const at = tileFor(creep, o, true);
        if (!at || at.steps > FAR) continue;
        const w = Math.min(free, energyOf(o)) / (at.steps + 5) * (m.loot && m.loot.id === o.id ? 1.5 : 1);
        if (w > worth) { best = o; worth = w; tile = at; }
    }
    if (!best) return stop();
    if (!m.loot || m.loot.id !== best.id) m.loot = { id: best.id, t: m.loot ? m.loot.t : Game.time };
    if (creep.pos.isNearTo(best)) {
        const result = best.store ? creep.withdraw(best, RESOURCE_ENERGY) : creep.pickup(best);
        if (result !== OK) return stop(true);
        // The same tick already: back where it came from.
        const from = m.loot.from, rampart = runtimeCache.find(room, FIND_MY_STRUCTURES, { filter: { structureType: STRUCTURE_RAMPART } }).some(r => r.pos.x === creep.pos.x && r.pos.y === creep.pos.y);
        if (rampart && from) {
            m.loot = { id: best.id, t: Game.time, back: from };
            creep.move(creep.pos.getDirectionTo(new RoomPosition(from[0], from[1], room.name)));
        } else stop();
        return true;
    }
    m.loot.from = [creep.pos.x, creep.pos.y];
    creep.travelTo(new RoomPosition(tile.x, tile.y, room.name), { range: 0, maxRooms: 1 });
    return true;
}

module.exports = { piles, tileFor, safe, fetch, energyOf, walk, WORTH };
