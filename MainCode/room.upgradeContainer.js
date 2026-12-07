// room.upgradeContainer — a container by the controller for young rooms (before links).
//
// Young rooms have no roads, and an upgrader carrying energy over plains or swamp is slowed by
// fatigue: most of its life went into walking between the sources and the controller (shardSeason
// E18S22, RCL2-4: every upgrade tile round its controller swamp, about 40% of upgrader time spent
// upgrading). This container sits where upgraders can stand round it within upgrade range:
//   - the young distributor tops it up in its downtime (spawn and extensions full; creep.workV2)
//   - upgraders, and workers with nothing to build, take from it first, else from the usual
//     sources; they build its site and keep it repaired (creep.workV2.tendUpgradeContainer)
//   - nobody else takes from it (creep.workV2.findEnergy / findContainerWithEnergy)
// The tile is chosen once and kept (Memory.upgradeContainer[room] = tile): within 3 of the
// controller, off every tile the base plan uses (structures, roads, paths, flags, lane) so
// base.builder and base.migrate leave it alone, and over 2 from any source (its harvester would
// claim it), with the most tiles beside it from which a creep
// can upgrade, then nearest the storage/spawn. Placed from RCL2 once the room is past bootstrap
// (a source container or a storage). Once the room runs on links (Memory.RoomsAt5) it is not
// placed any more, and system.rooms.clearSourceContainers removes it with the source containers.
const runtimeCache = require('runtime.cache');

const RANGE = 3;                 // upgradeController range
const MIN_SPOTS = 2;             // upgrade tiles round a candidate (its own tile included)
const SOURCE_CLEAR = 2;          // harvesters take a container this close to their source

function state() {
    return Memory.upgradeContainer || (Memory.upgradeContainer = {});
}

const tileOf = pos => pos.x * 50 + pos.y;
const cheb = (ax, ay, bx, by) => Math.max(Math.abs(ax - bx), Math.abs(ay - by));

// Linked rooms (RCL5, storage, 2+ links) don't get one.
function linked(room) {
    return (Memory.RoomsAt5 || []).indexOf(room.name) !== -1;
}

function active(room) {
    const c = room.controller;
    if (!c || !c.my || c.level < 2 || linked(room)) return false;
    return !require('spawn.BuildCreeps').isBootstrap(room, (Memory.sourceList && Memory.sourceList[room.name]) || []);
}

// Tiles the base plan uses for anything.
function planTiles(roomName) {
    const plan = require('base.builder').planOf(roomName);
    const out = new Set();
    if (!plan) return out;
    for (const kind in plan.structures || {}) for (const t of plan.structures[kind] || []) out.add(t);
    for (const t of [].concat(plan.roads || [], plan.paths || [], plan.lane || [])) out.add(t);
    for (const name in plan.flags || {}) out.add(plan.flags[name]);
    return out;
}

const OPEN = () => new Set([STRUCTURE_ROAD, STRUCTURE_CONTAINER, STRUCTURE_RAMPART]);

// The best container tile, or undefined. Pure on its inputs:
//   ctrl {x,y}; hub {x,y} (storage or spawn, may be undefined); wall(x, y); taken: Set of tiles
//   holding a structure or a site; blocked: Set of tiles a creep can't stand on (non-walkable
//   structures); avoid: Set of tiles the plan uses.
function pickTile(ctrl, hub, wall, taken, blocked, avoid) {
    let best, bestSpots = 0, bestDist = Infinity;
    for (let x = ctrl.x - RANGE; x <= ctrl.x + RANGE; x++) {
        for (let y = ctrl.y - RANGE; y <= ctrl.y + RANGE; y++) {
            if (x < 2 || y < 2 || x > 47 || y > 47 || (x === ctrl.x && y === ctrl.y)) continue;
            const t = x * 50 + y;
            if (wall(x, y) || taken.has(t) || avoid.has(t)) continue;
            let spots = 0;
            for (let dx = -1; dx <= 1; dx++) {
                for (let dy = -1; dy <= 1; dy++) {
                    const nx = x + dx, ny = y + dy, n = nx * 50 + ny;
                    if (nx < 1 || ny < 1 || nx > 48 || ny > 48 || (nx === ctrl.x && ny === ctrl.y)) continue;
                    if (cheb(nx, ny, ctrl.x, ctrl.y) > RANGE || wall(nx, ny) || blocked.has(n)) continue;
                    spots++;
                }
            }
            const dist = hub ? cheb(x, y, hub.x, hub.y) : 0;
            if (spots > bestSpots || (spots === bestSpots && dist < bestDist)) { best = t; bestSpots = spots; bestDist = dist; }
        }
    }
    return bestSpots >= MIN_SPOTS ? best : undefined;
}

function chooseTile(room) {
    const terrain = room.getTerrain();
    const wall = (x, y) => (terrain.get(x, y) & TERRAIN_MASK_WALL) !== 0;
    const taken = new Set(), blocked = new Set();
    for (const s of runtimeCache.find(room, FIND_STRUCTURES)) {
        taken.add(tileOf(s.pos));
        if (!OPEN().has(s.structureType)) blocked.add(tileOf(s.pos));
    }
    for (const s of runtimeCache.find(room, FIND_CONSTRUCTION_SITES)) {
        taken.add(tileOf(s.pos));
        if (!OPEN().has(s.structureType)) blocked.add(tileOf(s.pos));
    }
    const spawn = runtimeCache.find(room, FIND_MY_SPAWNS)[0];
    const hub = (room.storage && room.storage.pos) || (spawn && spawn.pos);
    // Not within 2 of a source: its harvester would take the container for its own.
    const avoid = planTiles(room.name);
    for (const src of runtimeCache.find(room, FIND_SOURCES)) {
        for (let dx = -SOURCE_CLEAR; dx <= SOURCE_CLEAR; dx++) for (let dy = -SOURCE_CLEAR; dy <= SOURCE_CLEAR; dy++) avoid.add((src.pos.x + dx) * 50 + src.pos.y + dy);
    }
    return pickTile(room.controller.pos, hub, wall, taken, blocked, avoid);
}

// The stored tile, if still usable: not walled off by the plan and no other structure on it.
function tile(room) {
    const s = state();
    const t = s[room.name];
    if (t === undefined) return undefined;
    if (planTiles(room.name).has(t)) { delete s[room.name]; return undefined; }
    return t;
}

// The container itself (any time, so it can be removed once linked), or null.
function find(room) {
    const t = state()[room.name];
    if (t === undefined) return null;
    return runtimeCache.find(room, FIND_STRUCTURES, { filter: { structureType: STRUCTURE_CONTAINER } })
        .find(c => tileOf(c.pos) === t) || null;
}

// For the creeps: the container while the room uses one, else null.
function container(room) {
    return active(room) ? find(room) : null;
}

// Its construction site, or null.
function site(room) {
    const t = state()[room.name];
    if (t === undefined || !active(room)) return null;
    return runtimeCache.find(room, FIND_CONSTRUCTION_SITES).find(s => s.structureType === STRUCTURE_CONTAINER && tileOf(s.pos) === t) || null;
}

const CONTAINER_CAP = 5;

// Every 50 ticks per room (system.rooms): choose the tile and put the site down.
function run(room) {
    if (!active(room)) return;
    let t = tile(room);
    if (t !== undefined && !find(room) && !site(room)) {
        // Something else took the tile since (a road, a site): choose again.
        const here = runtimeCache.find(room, FIND_STRUCTURES).concat(runtimeCache.find(room, FIND_CONSTRUCTION_SITES))
            .some(s => tileOf(s.pos) === t);
        if (here) { delete state()[room.name]; t = undefined; }
    }
    if (t === undefined) {
        // A source container in upgrade range already serves (the upgraders draw on it).
        const ctrl = room.controller.pos;
        const near = runtimeCache.find(room, FIND_STRUCTURES, { filter: { structureType: STRUCTURE_CONTAINER } })
            .some(c => cheb(c.pos.x, c.pos.y, ctrl.x, ctrl.y) <= RANGE);
        if (near) return;
        t = chooseTile(room);
        if (t === undefined) return;
        state()[room.name] = t;
    }
    if (find(room) || site(room)) return;
    const containers = runtimeCache.find(room, FIND_STRUCTURES, { filter: { structureType: STRUCTURE_CONTAINER } }).length +
        runtimeCache.find(room, FIND_CONSTRUCTION_SITES).filter(s => s.structureType === STRUCTURE_CONTAINER).length;
    if (containers >= CONTAINER_CAP) return;
    room.createConstructionSite((t / 50) | 0, t % 50, STRUCTURE_CONTAINER);
}

// No tile is chosen while another container already stands in upgrade range of the controller.
// Linked (system.rooms.clearSourceContainers): the container and its tile go. True when removed.
function remove(room) {
    const c = find(room);
    if (c && c.destroy() !== OK) return false;
    delete state()[room.name];
    if (c) console.log('[rooms] ' + room.name + ': controller container at ' + c.pos.x + ',' + c.pos.y + ' removed (the room runs on links)');
    return !!c;
}

module.exports = { run, remove, container, find, site, active, pickTile, RANGE };
