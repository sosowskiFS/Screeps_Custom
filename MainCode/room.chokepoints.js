// room.chokepoints — tiles nobody may hold for long: a creep parked there cuts the room's paths.
//
// A choke is a cut vertex of the room's walkable map (8-way moves; terrain walls, obstacle structures
// and their sites, and the parked work tiles of the miners and the tower supplier are solid) that
// separates useful ground on both sides: tiles beside our structures, sources, the mineral, the
// controller, or an exit. The entrance to a pocket nobody needs is not one. shardX E19N44: its only
// way from the core to the south extensions is single file (29,37 / 28,38), and a builder parked
// there (onPoint) was a wall in every other creep's path.
//
// Used by Traveler (a free-standing worker parked on a choke is neither a wall in the path matrix
// nor exempt from being swapped aside), by spawn.exit and room.reach, and by the range-3 workers
// (creep.workV2, creep.upgrader: step off a choke to a tile still in range). Cached per room in the
// heap; recomputed when the room's structure or site count changes (at most every MIN_AGE ticks), or
// every REFRESH ticks.
const runtimeCache = require('runtime.cache');

const REFRESH = 500;
const MIN_AGE = 20;   // a changed room (sites placed and finished all the time while building) at most this often
const PASSABLE = () => new Set([STRUCTURE_ROAD, STRUCTURE_CONTAINER, STRUCTURE_RAMPART]);
const NO_SERVICE = () => new Set([STRUCTURE_ROAD, STRUCTURE_RAMPART, STRUCTURE_WALL]);
const WORK_FLAGS = ['Supply', 'storageMiner', 'upgradeMiner'];
const OFFSETS = [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]];

const cache = Object.create(null);   // room -> { at, key, cut: Uint8Array, walkable: Uint8Array, road: Uint8Array }
const DIRS = { '0,-1': 1, '1,-1': 2, '1,0': 3, '1,1': 4, '0,1': 5, '-1,1': 6, '-1,0': 7, '-1,-1': 8 };   // TOP..TOP_LEFT

// walkable: Uint8Array[2500] (x * 50 + y), 1 = a creep can pass; important: Uint8Array, 1 = useful ground.
function grids(room) {
    const terrain = room.getTerrain ? room.getTerrain() : Game.map.getRoomTerrain(room.name);
    const walkable = new Uint8Array(2500), important = new Uint8Array(2500), road = new Uint8Array(2500);
    for (let x = 0; x < 50; x++) for (let y = 0; y < 50; y++) {
        if (terrain.get(x, y) & TERRAIN_MASK_WALL) continue;
        walkable[x * 50 + y] = 1;
        if (x === 0 || y === 0 || x === 49 || y === 49) important[x * 50 + y] = 1;
    }
    const passable = PASSABLE(), noService = NO_SERVICE();
    const mark = pos => {
        for (const [dx, dy] of OFFSETS) {
            const x = pos.x + dx, y = pos.y + dy;
            if (x >= 0 && y >= 0 && x <= 49 && y <= 49) important[x * 50 + y] = 1;
        }
    };
    for (const s of runtimeCache.findShared(room, FIND_STRUCTURES)) {
        const t = s.pos.x * 50 + s.pos.y;
        if (s.my && !noService.has(s.structureType)) mark(s.pos);
        if (s.structureType === STRUCTURE_CONTAINER) mark(s.pos);
        if (s.structureType === STRUCTURE_ROAD) road[t] = 1;
        if (passable.has(s.structureType) && !(s.structureType === STRUCTURE_RAMPART && !s.my && !s.isPublic)) continue;
        walkable[t] = 0;
    }
    for (const site of runtimeCache.find(room, FIND_MY_CONSTRUCTION_SITES)) {
        if (!passable.has(site.structureType)) walkable[site.pos.x * 50 + site.pos.y] = 0;
    }
    for (const o of runtimeCache.find(room, FIND_SOURCES).concat(runtimeCache.find(room, FIND_MINERALS))) mark(o.pos);
    if (room.controller && room.controller.pos) mark(room.controller.pos);
    for (const kind of WORK_FLAGS) {
        const flag = Game.flags && Game.flags[room.name + kind];
        if (flag && flag.pos.roomName === room.name) walkable[flag.pos.x * 50 + flag.pos.y] = 0;
    }
    for (let t = 0; t < 2500; t++) if (!walkable[t]) important[t] = 0;
    return { walkable, important, road };
}

// Cut vertices separating useful ground on both sides (iterative Tarjan, one pass per component).
function cutTiles(walkable, important) {
    const cut = new Uint8Array(2500);
    const disc = new Int32Array(2500).fill(-1), low = new Int32Array(2500), parent = new Int32Array(2500).fill(-1);
    const sub = new Int32Array(2500);     // useful tiles in the DFS subtree
    const iter = new Uint8Array(2500);
    const next = (t, k) => {
        const x = (t / 50) | 0, y = t % 50, nx = x + OFFSETS[k][0], ny = y + OFFSETS[k][1];
        return nx < 0 || ny < 0 || nx > 49 || ny > 49 ? -1 : nx * 50 + ny;
    };
    let time = 0;
    for (let root = 0; root < 2500; root++) {
        if (!walkable[root] || disc[root] !== -1) continue;
        // First pass over this component: DFS times, low links and subtree counts.
        const order = [];
        const stack = [root];
        disc[root] = low[root] = time++;
        sub[root] = important[root];
        order.push(root);
        while (stack.length) {
            const u = stack[stack.length - 1];
            if (iter[u] < 8) {
                const v = next(u, iter[u]++);
                if (v < 0 || !walkable[v]) continue;
                if (disc[v] === -1) {
                    parent[v] = u;
                    disc[v] = low[v] = time++;
                    sub[v] = important[v];
                    order.push(v);
                    stack.push(v);
                } else if (v !== parent[u] && disc[v] < low[u]) low[u] = disc[v];
                continue;
            }
            stack.pop();
            const p = parent[u];
            if (p >= 0) {
                if (low[u] < low[p]) low[p] = low[u];
                sub[p] += sub[u];
            }
        }
        const total = sub[root];
        // A vertex u cuts off child v's subtree when low[v] >= disc[u]; it matters when that part and
        // the rest (everything but u and that part) both hold useful ground.
        for (const v of order) {
            const u = parent[v];
            if (u < 0 || low[v] < disc[u]) continue;
            const part = sub[v], rest = total - part - important[u];
            if (u === root) {
                // The root cuts only between its own children: the rest is the other children's parts.
                if (part > 0 && rest > 0) cut[u] = 1;
            } else if (part > 0 && rest > 0) cut[u] = 1;
        }
    }
    return cut;
}

// Once per room per tick: every isChoke used to copy the room's structure list to read its length.
let keyTick = -1, keys = Object.create(null);
function key(room) {
    if (keyTick !== Game.time) { keyTick = Game.time; keys = Object.create(null); }
    const known = keys[room.name];
    if (known !== undefined) return known;
    return (keys[room.name] = runtimeCache.findShared(room, FIND_STRUCTURES).length + ':' + runtimeCache.find(room, FIND_MY_CONSTRUCTION_SITES).length);
}

// A room we cannot map (no structure list or terrain): no chokes.
function mappable(room) {
    return !!room && typeof room.find === 'function' &&
        (typeof room.getTerrain === 'function' || !!(Game.map && typeof Game.map.getRoomTerrain === 'function'));
}

function entryOf(room) {
    if (!mappable(room)) return null;
    const k = key(room);
    const entry = cache[room.name];
    const age = entry ? Game.time - entry.at : Infinity;
    if (entry && age >= 0 && age < REFRESH && (entry.key === k || age < MIN_AGE)) return entry;
    const { walkable, important, road } = grids(room);
    return (cache[room.name] = { at: Game.time, key: k, cut: cutTiles(walkable, important), walkable, road });
}

function chokes(room) {
    const entry = entryOf(room);
    return entry ? entry.cut : null;
}

// The room's walkable tiles (Uint8Array, x * 50 + y), or null for a room we cannot map.
function walkable(room) {
    const entry = entryOf(room);
    return entry ? entry.walkable : null;
}

function isChoke(room, x, y) {
    const cut = chokes(room);
    return !!(cut && cut[x * 50 + y]);
}

// A worker parked on a choke steps to a free neighbouring tile that is not one and still fits its work
// (fits(x, y): in range of its target), off the roads first. Returns true when it moved.
function stepOff(creep, fits) {
    const room = creep && creep.room;
    if (!room || !creep.pos || creep.fatigue > 0 || creep.spawning) return false;
    const entry = entryOf(room);
    if (!entry || !entry.cut[creep.pos.x * 50 + creep.pos.y]) return false;
    const spots = [];
    for (const [dx, dy] of OFFSETS) {
        const x = creep.pos.x + dx, y = creep.pos.y + dy;
        if (x < 1 || y < 1 || x > 48 || y > 48) continue;
        const t = x * 50 + y;
        if (!entry.walkable[t] || entry.cut[t] || !fits(x, y)) continue;
        if (room.lookForAt(LOOK_CREEPS, x, y).length || (typeof LOOK_POWER_CREEPS !== 'undefined' && room.lookForAt(LOOK_POWER_CREEPS, x, y).length)) continue;
        spots.push({ dir: DIRS[dx + ',' + dy], road: entry.road[t] });
    }
    if (!spots.length) return false;
    spots.sort((a, b) => a.road - b.road);
    if (creep.move(spots[0].dir) !== OK) return false;
    require('traveler').Traveler.markMoved(creep);
    return true;
}

// ---------------------------------------------------------------- the storage's and terminal's tiles
// The tiles beside our storage and terminal are where everything fills up and empties: a creep that only waits
// or works nearby (the operator between jobs, the idle distributor, a repairer at its wall) must not stand on
// one. shardX E19N44's storage has three free tiles: the storage miner's, the tower supplier's and one more.
// The operator idled on that one, a repairer took the storage miner's tile, the distributor waited beside the
// terminal, and for 100+ ticks the new storage miner, the labWorker and the repairers could reach neither
// (the labWorker stopped hauling, and the mineral container filled up).
function serviceTile(room, x, y) {
    for (const s of [room.storage, room.terminal]) {
        if (s && s.my !== false && s.pos && Math.max(Math.abs(s.pos.x - x), Math.abs(s.pos.y - y)) <= 1) return true;
    }
    return false;
}

// On a service tile (or a choke): go to the nearest free tile, in steps round the creeps in the way, that is
// neither and still fits its work (fits(x, y)), off the roads first. Returns true when it is moving off.
// The tile picked is kept (settling) until the creep stands on it. The way there can leave its range, and a caller
// that walks back into range first turned it round every other tick: shard2 E18N26, E42N31, shard1 E24N58 and
// shardX E27N39 each had an idle distributor stepping between two tiles for good, a path search every tick.
const CLEAR_STEPS = 8;
const SETTLE_TICKS = 20;         // not there after this long: another tile...
const SETTLE_AVOID = 100;        // ...and not that one again for this long
const SETTLE_GAP = 4;            // ticks it may miss in between (the CPU governor) and still be on its way
const heading = new Map();       // heap: creep name -> { x, y, room, until, last } while on its way
const avoided = new Map();       // heap: creep name -> { t: tile it could not get to, until }
function occupied(room, x, y) {
    return room.lookForAt(LOOK_CREEPS, x, y).length > 0 || (typeof LOOK_POWER_CREEPS !== 'undefined' && room.lookForAt(LOOK_POWER_CREEPS, x, y).length > 0);
}
function settling(creep, fits = () => true) {
    const h = creep && heading.get(creep.name);
    if (!h) return false;
    const { room, pos } = creep;
    if ((pos.x === h.x && pos.y === h.y) || room.name !== h.room || Game.time - h.last > SETTLE_GAP || !fits(h.x, h.y) || occupied(room, h.x, h.y)) {
        heading.delete(creep.name);
        return false;
    }
    if (Game.time > h.until) {
        heading.delete(creep.name);
        if (avoided.size > 500) avoided.clear();
        avoided.set(creep.name, { t: h.x * 50 + h.y, until: Game.time + SETTLE_AVOID });
        return false;
    }
    h.last = Game.time;
    creep.travelTo(new RoomPosition(h.x, h.y, h.room), { maxRooms: 1, range: 0, ignoreRoads: true });
    return true;
}
function clearTile(creep, fits = () => true) {
    const room = creep && creep.room;
    if (!room || !creep.pos || creep.fatigue > 0 || creep.spawning) return false;
    const entry = entryOf(room);
    if (!entry) return false;
    const here = creep.pos.x * 50 + creep.pos.y;
    if (!serviceTile(room, creep.pos.x, creep.pos.y) && !entry.cut[here]) return false;
    const not = avoided.get(creep.name), avoid = not && not.until > Game.time ? not.t : -1;
    let best = null, layer = [here];
    const been = new Set(layer);
    for (let step = 1; step <= CLEAR_STEPS && layer.length && !best; step++) {
        const next = [];
        for (const from of layer) for (const [dx, dy] of OFFSETS) {
            const x = Math.floor(from / 50) + dx, y = from % 50 + dy, t = x * 50 + y;
            if (x < 1 || y < 1 || x > 48 || y > 48 || been.has(t)) continue;
            been.add(t);
            if (!entry.walkable[t] || occupied(room, x, y)) continue;
            next.push(t);
            if (t === avoid || entry.cut[t] || serviceTile(room, x, y) || !fits(x, y)) continue;
            if (!best || entry.road[t] < best.road) best = { x, y, road: entry.road[t] };
        }
        layer = next;
    }
    if (!best) return false;
    if (heading.size > 500) heading.clear();   // creeps long dead
    heading.set(creep.name, { x: best.x, y: best.y, room: room.name, until: Game.time + SETTLE_TICKS, last: Game.time });
    creep.travelTo(new RoomPosition(best.x, best.y, room.name), { maxRooms: 1, range: 0, ignoreRoads: true });
    return true;
}

// fits for a range-r job on target (a RoomObject or position).
function inRangeOf(target, range) {
    const p = target && (target.pos || target);
    return (x, y) => !!p && Math.max(Math.abs(x - p.x), Math.abs(y - p.y)) <= range;
}

module.exports = { walkable, isChoke, chokes, cutTiles, grids, stepOff, inRangeOf, serviceTile, clearTile, settling };
