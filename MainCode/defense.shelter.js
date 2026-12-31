"use strict";
// defense.shelter — a room's own workers stay behind its walls while another player's armed creeps are about.
//
// Many rooms have the controller, a source or both outside their walls, or in a walled pocket of their own with open ground
// between it and the base. shardX W1N6 (2026-12-28): its controller pocket is 30 steps of open ground from the base, past the
// border tile the attackers hopped in over; 24 creeps died on that way in 3,500 ticks (upgrade miners, upgraders, repairers,
// upgrade suppliers), each replaced at once and sent after the last.
//
// While a room of ours is on Memory.roomsUnderAttack with a closed ring (creep.combat.insideRing) and no safe mode:
//   - danger: where a player's armed creep was seen within MEMORY ticks (one hopping the border is gone every other tick).
//   - A job outside, or in another pocket, is done only if nothing dangerous is within SAFE tiles of the open ground on the way
//     there (routeSafe). A camper at the far end of the room stops nobody.
//   - step (system.creeps, before the role): a worker outside with its way not safe runs for the nearest walled spot, whichever
//     pocket that is in. One inside is kept from stepping out (its creep.move refuses it); refused, it waits off the walls
//     (rest) for WAIT ticks before its role has another go.
//   - Repairers take only walls in reach from where they are shut in (reaches, wallFor; creep.repair). Towers repair any.
//   - No upgrade miner, upgrader, upgrade supplier or mineral miner is spawned for a job that is cut off (cutOff;
//     spawn.BuildCreeps5).
const runtimeCache = require('runtime.cache');

// With the controller's timer critical (system.maintenance.controllerCritical) those who upgrade it go all the same: a level is
// worth more than they are.
const SAFE = 12;              // tiles: his ranged reach 3, and what he walks while a worker gets back in
const MEMORY = 50;
const WAIT = 20;
const ROUTE_TTL = 5;
const DOOR = 6;               // one of ours outside this near is waiting to get in
const IN_LINE = 6;            // ...one another of ours stands on
const NEAR_COST = 40;         // running in: a tile this much dearer within his reach
const WORKERS = new Set();
for (const role of ['miner', 'upgrader', 'upSupplier', 'repair', 'mule', 'distributor', 'supplier', 'labWorker', 'scraper', 'salvager',
    'mineralMiner', 'builder', 'harvester']) WORKERS.add(role).add(role + 'NearDeath');

const KEY = (x, y) => x * 50 + y;
const cheb = (ax, ay, bx, by) => Math.max(Math.abs(ax - bx), Math.abs(ay - by));
function neighbours(k) {
    const x = Math.floor(k / 50), y = k % 50, out = [];
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        if ((dx || dy) && x + dx >= 0 && y + dy >= 0 && x + dx <= 49 && y + dy <= 49) out.push(KEY(x + dx, y + dy));
    }
    return out;
}

// ---------------------------------------------------------------- the room now
const seen = Object.create(null);          // room -> { creep id: { x, y, t } }
const states = Object.create(null);        // room -> { t, s }
// { outside, danger: [{ x, y }], matrix, pockets } while the room's workers are to stay in, else null. Once a tick a room.
function state(room) {
    if (!room || !room.controller || !room.controller.my) return null;
    const hit = states[room.name];
    if (hit && hit.t === Game.time) return hit.s;
    let s = null;
    if ((Memory.roomsUnderAttack || []).includes(room.name) && !(room.controller.safeMode > 0)) {
        const mem = seen[room.name] || (seen[room.name] = {});
        for (const c of require('system.safeMode').armedPlayers(room)) mem[c.id] = { x: c.pos.x, y: c.pos.y, t: Game.time };
        for (const id in mem) if (Game.time - mem[id].t > MEMORY) delete mem[id];
        const danger = Object.values(mem), outside = danger.length ? require('creep.combat').insideRing(room) : null;
        if (outside) s = { outside, danger, pockets: null, matrix: null };
    } else delete seen[room.name];
    states[room.name] = { t: Game.time, s };
    return s;
}
function matrixOf(room, s) {
    if (s.matrix) return s.matrix;
    const { Traveler } = require('traveler'), matrix = Traveler.getStructureMatrix(room), bare = (Traveler._bareMatrix || {})[room.name];
    // Defenders with nobody in range are no walls: workers change places with them (Traveler.mayDisplace).
    const spares = bare ? Traveler.parkedCreeps(room).filter(c => c.memory.spare) : [];
    if (!spares.length) return (s.matrix = matrix);
    s.matrix = matrix.clone();
    for (const c of spares) s.matrix.set(c.pos.x, c.pos.y, bare.get(c.pos.x, c.pos.y));
    return s.matrix;
}
// Which walled pocket each tile is in: 0 none (outside, or nothing walks there), else its number.
function pocketsOf(room, s) {
    if (s.pockets) return s.pockets;
    const out = new Uint8Array(2500), matrix = matrixOf(room, s), terrain = room.getTerrain();
    const open = k => !s.outside[k] && !(terrain.get(Math.floor(k / 50), k % 50) & TERRAIN_MASK_WALL) && matrix.get(Math.floor(k / 50), k % 50) < 255;
    let n = 0;
    for (let k = 0; k < 2500; k++) {
        if (out[k] || !open(k) || n === 255) continue;
        out[k] = ++n;
        for (const queue = [k]; queue.length;) for (const m of neighbours(queue.pop())) if (!out[m] && open(m)) { out[m] = n; queue.push(m); }
    }
    return (s.pockets = out);
}
function near(s, x, y, range = SAFE) { return s.danger.some(d => cheb(d.x, d.y, x, y) <= range); }
// Can something at `pos` be worked on (from within `range`) by one in pocket `p`?
function within(room, s, p, pos, range) {
    const pockets = pocketsOf(room, s);
    for (let x = Math.max(0, pos.x - range); x <= Math.min(49, pos.x + range); x++) for (let y = Math.max(0, pos.y - range); y <= Math.min(49, pos.y + range); y++) {
        if (pockets[KEY(x, y)] === p) return true;
    }
    return false;
}

// ---------------------------------------------------------------- the way to a job
const routes = Object.create(null);        // 'room from to' -> { t, ok }
// Is the open ground on the way from `from` to within `range` of `pos` clear of danger?
function routeSafe(room, s, from, pos, range) {
    const id = room.name + ' ' + pocketsOf(room, s)[KEY(from.x, from.y)] + ' ' + (s.outside[KEY(from.x, from.y)] ? from.x + ',' + from.y : '') + ' ' + pos.x + ',' + pos.y;
    const hit = routes[id];
    if (hit && Game.time >= hit.t && Game.time - hit.t < ROUTE_TTL) return hit.ok;
    const r = PathFinder.search(from, { pos, range }, { maxRooms: 1, plainCost: 2, swampCost: 10, roomCallback: name => (name === room.name ? matrixOf(room, s) : false) });
    // (Where it stands too: at its work out there, there is no way left to walk.)
    const ok = !r.incomplete && ![from].concat(r.path).some(p => s.outside[KEY(p.x, p.y)] && near(s, p.x, p.y));
    routes[id] = { t: Game.time, ok };
    if (Object.keys(routes).length > 200) for (const k in routes) if (Game.time - routes[k].t >= ROUTE_TTL) delete routes[k];
    return ok;
}
// What a worker is to go to and from how far, where that is known.
function jobOf(creep) {
    const m = creep.memory, role = (m.priority || '').replace(/NearDeath$/, ''), at = id => id && Game.getObjectById(id);
    let target = null, range = 1;
    if (role === 'miner' || role === 'mineralMiner' || role === 'harvester') target = at(m.mineSource);
    else if (role === 'upgrader') { target = creep.room.controller; range = 3; }
    else if (role === 'upSupplier') { target = at(m.linkTarget) || creep.room.controller; range = target === creep.room.controller ? 3 : 1; }
    else if (role === 'salvager') target = at(m.targetId);
    else if (role === 'repair' || role === 'builder') { target = at(m.structureTarget); range = 3; }
    return target && target.pos && target.pos.roomName === creep.room.name ? { pos: target.pos, range } : null;
}

// ---------------------------------------------------------------- for system.creeps
function step(creep) {
    const m = creep.memory;
    if (!WORKERS.has(m.priority) || !creep.pos || !creep.room || creep.room.name !== (m.homeRoom || creep.room.name)) return false;
    const room = creep.room, s = state(room);
    if (!s) { if (m.pent !== undefined) delete m.pent; return false; }
    if (/^up/.test(m.priority) && require('system.maintenance').controllerCritical(room.controller)) return false;
    const here = KEY(creep.pos.x, creep.pos.y), job = jobOf(creep);
    const free = () => (job ? routeSafe(room, s, creep.pos, job.pos, job.range) : false);
    if (s.outside[here]) {
        if (job ? free() : !near(s, creep.pos.x, creep.pos.y)) return false;
        return runIn(creep, room, s);
    }
    // Inside: not a step out, unless its job is out there and the way to it clear. (With its job in reach from inside, whatever
    // takes it out is something else: W1N6's upgrade supplier, by its link, stepped out for the storage and back in until it was shot.)
    const indoors = !!job && within(room, s, pocketsOf(room, s)[here], job.pos, job.range);
    const out = (x, y) => (job && !indoors ? free() : !near(s, x, y) && !near(s, creep.pos.x, creep.pos.y));
    const move = creep.move;
    creep.move = function (direction) {
        const d = typeof direction === 'number' ? STEPS[direction] : null, x = d && creep.pos.x + d[0], y = d && creep.pos.y + d[1];
        if (d && x >= 0 && y >= 0 && x <= 49 && y <= 49 && s.outside[KEY(x, y)] && !out(x, y)) {
            m.pent = Game.time;
            return ERR_NO_PATH;
        }
        return move.apply(this, arguments);
    };
    if (m.pent === undefined) return false;
    if (Game.time - m.pent >= WAIT || Game.time < m.pent || (job && !indoors && free())) { delete m.pent; return false; }
    rest(creep, room, s);
    return true;
}
const STEPS = [null, [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]];
// Outside: to the nearest tile behind walls nobody stands on, round his reach where that can be done. Others of ours on the way
// are no walls: they are on their way in too, or move up (rest). Taken for walls, W1N6's upgrade miner turned back at the pocket's
// full entrance for the base, 30 steps off, into the attackers (9787385).
// pocket: only into that one (creep.baseOp: the base's own).
function runIn(creep, room, s, pocket) {
    if (creep.fatigue) return true;
    const pockets = pocketsOf(room, s), taken = new Set(room.find(FIND_CREEPS).filter(c => c.name !== creep.name).map(c => KEY(c.pos.x, c.pos.y))), goals = [];
    for (let k = 0; k < 2500; k++) if ((pocket ? pockets[k] === pocket : pockets[k]) && !taken.has(k)) goals.push({ pos: new RoomPosition(Math.floor(k / 50), k % 50, room.name), range: 0 });
    if (!goals.length) return false;
    const matrix = matrixOf(room, s).clone(), terrain = room.getTerrain();
    for (const d of s.danger) for (let x = Math.max(0, d.x - 4); x <= Math.min(49, d.x + 4); x++) for (let y = Math.max(0, d.y - 4); y <= Math.min(49, d.y + 4); y++) {
        if (matrix.get(x, y) < NEAR_COST && !(terrain.get(x, y) & TERRAIN_MASK_WALL)) matrix.set(x, y, NEAR_COST);
    }
    for (const k of taken) {
        const x = Math.floor(k / 50), y = k % 50, ours = room.find(FIND_MY_CREEPS).some(c => c.pos.x === x && c.pos.y === y);
        matrix.set(x, y, ours ? Math.max(IN_LINE, Math.min(254, matrix.get(x, y))) : 255);
    }
    const r = PathFinder.search(creep.pos, goals, { maxRooms: 1, plainCost: 2, swampCost: 10, roomCallback: name => (name === room.name ? matrix : false) });
    if (r.incomplete || !r.path.length) return false;
    creep.memory.pent = Game.time;
    creep.move(creep.pos.getDirectionTo(r.path[0]));
    return true;
}
// Shut in with nothing to do: off the walls (the defenders' places), out of reach from outside, by the shortest way in its pocket.
// No such place free (W1N6's pocket by the controller has two): further in while others of ours are still waiting to get in, so
// the ones on the ramparts don't bar the door; else on a rampart, which takes the hits.
function rest(creep, room, s) {
    if (creep.fatigue) return;
    const pockets = pocketsOf(room, s), exposed = require('system.safeMode').exposedTiles(room), start = KEY(creep.pos.x, creep.pos.y);
    const taken = new Set(room.find(FIND_CREEPS).filter(c => c.name !== creep.name).map(c => KEY(c.pos.x, c.pos.y)));
    const walls = new Set(runtimeCache.find(room, FIND_MY_STRUCTURES, { filter: { structureType: STRUCTURE_RAMPART } }).map(r => KEY(r.pos.x, r.pos.y)));
    const waiting = room.find(FIND_MY_CREEPS).some(c => c.memory && WORKERS.has(c.memory.priority) && s.outside[KEY(c.pos.x, c.pos.y)] && cheb(c.pos.x, c.pos.y, creep.pos.x, creep.pos.y) <= DOOR);
    for (const good of [k => !exposed[k] && !walls.has(k), waiting ? k => !walls.has(k) : k => !exposed[k]]) {
        if (good(start)) { require('traveler').Traveler.giveWay(creep); return; }
        const from = { [start]: -1 };
        for (const queue = [start]; queue.length;) {
            const k = queue.shift();
            if (k !== start && good(k)) {
                let next = k;
                while (from[next] !== start) next = from[next];
                creep.move(creep.pos.getDirectionTo(new RoomPosition(Math.floor(next / 50), next % 50, room.name)));
                return;
            }
            for (const n of neighbours(k)) if (from[n] === undefined && pockets[n] === pockets[start] && !taken.has(n)) { from[n] = k; queue.push(n); }
        }
    }
}

// ---------------------------------------------------------------- for the repairers and the spawner
// Can this repairer work on that structure without going out into danger?
function reaches(creep, structure) {
    const s = state(creep.room);
    if (!s || !structure || !structure.pos) return true;
    const p = pocketsOf(creep.room, s)[KEY(creep.pos.x, creep.pos.y)];
    return (p > 0 && within(creep.room, s, p, structure.pos, 3)) || routeSafe(creep.room, s, creep.pos, structure.pos, 3);
}
// The weakest wall it can work on, for when the room's own pick (Memory.repairTarget) is out of its reach.
function wallFor(creep) {
    let best = null;
    for (const r of runtimeCache.find(creep.room, FIND_MY_STRUCTURES, { filter: { structureType: STRUCTURE_RAMPART } })) {
        if (r.hits < r.hitsMax && (!best || r.hits < best.hits) && reaches(creep, r)) best = r;
    }
    return best;
}
// Is a job (within `range` of `pos`) out of reach from the base's own pocket, with danger on the way?
function cutOff(room, pos, range) {
    const s = pos && state(room), base = room.storage || room.terminal;
    if (!s || !base) return false;
    const pockets = pocketsOf(room, s), home = neighbours(KEY(base.pos.x, base.pos.y)).find(k => pockets[k]);
    if (home === undefined || within(room, s, pockets[home], pos, range)) return false;
    return !routeSafe(room, s, new RoomPosition(Math.floor(home / 50), home % 50, room.name), pos, range);
}

// Would one of ours be kept off this tile (outside, near them)? For the repairers' work tiles (combat.tactics.walkable).
function barred(room) {
    const s = state(room);
    return s ? (x, y) => !!s.outside[KEY(x, y)] && near(s, x, y) : () => false;
}

module.exports = { step, pocketsOf, routeSafe, runIn, barred, reaches, wallFor, cutOff, state, SAFE, MEMORY, WAIT, WORKERS };
