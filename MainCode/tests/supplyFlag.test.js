const test = require('node:test');
const assert = require('node:assert/strict');
const { harness, plain } = require('./harness');

// shard2 E26N32: Supply flag left on 14,38 under a planned tower; the plan's Supply tile is 15,38.
function setup() {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    const structures = [];
    const room = { name: 'R', controller: { my: true, level: 8 }, find: (type, opts) => (type === g.FIND_STRUCTURES || type === g.FIND_MY_STRUCTURES ? structures : []) };
    g.Game.rooms.R = room;
    g.RoomPosition = function (x, y, roomName) { this.x = x; this.y = y; this.roomName = roomName; };
    const moved = [];
    const flag = { pos: { x: 14, y: 38, roomName: 'R', lookFor: () => [] }, setPosition(p) { moved.push([p.x, p.y]); return g.OK; } };
    g.Game.flags = { RSupply: flag };
    return { h, g, room, structures, flag, moved, builder: h.load('base.builder') };
}
const T = (x, y) => x * 50 + y;
const planned = { flags: { Supply: T(15, 38) }, structures: {}, roads: [], paths: [] };

test('the Supply flag goes to its planned tile as soon as it is clear, whatever the migration is doing', () => {
    const { g, structures, moved, room, builder } = setup();
    structures.push({ structureType: g.STRUCTURE_TOWER, pos: { x: 14, y: 38 } }, { structureType: g.STRUCTURE_TOWER, pos: { x: 15, y: 38 } });
    builder.syncFlags(room, planned);
    assert.deepEqual(moved, [], 'a tower still on the planned tile');
    structures.pop();
    g.Game.time++;
    builder.syncFlags(room, planned);
    assert.deepEqual(plain(moved), [[15, 38]]);
});

test('a flag already on its tile costs nothing', () => {
    const { g, flag, moved, room, builder } = setup();
    flag.pos.x = 15;
    room.find = () => { throw new Error('no room scan'); };
    builder.syncFlags(room, planned);
    assert.deepEqual(moved, []);
});

test('a finished creep a spawn cannot let out may leave any way; one still spawning is left alone', () => {
    const { g, structures, room, builder } = setup();
    const set = [];
    const job = remainingTime => ({ remainingTime, setDirections(d) { set.push(d.length); return g.OK; } });
    const done = { structureType: g.STRUCTURE_SPAWN, spawning: job(0), pos: { x: 14, y: 37 } };
    const busy = { structureType: g.STRUCTURE_SPAWN, spawning: job(20), pos: { x: 14, y: 36 } };
    const idle = { structureType: g.STRUCTURE_SPAWN, spawning: null, pos: { x: 14, y: 35 } };
    structures.push(done, busy, idle);
    assert.equal(builder.unstickSpawns(room), 1);
    assert.deepEqual(set, [8]);
});

test('a supplier is not ordered only onto a Supply tile with a structure on it', () => {
    const { h, g, room, flag } = setup();
    g.Memory.autoBuildRooms = ['R'];
    const dirs = [g.TOP, g.TOP_RIGHT, g.RIGHT, g.BOTTOM_RIGHT, g.BOTTOM, g.BOTTOM_LEFT, g.LEFT, g.TOP_LEFT];
    const spawn = { pos: { getDirectionTo: () => g.BOTTOM }, isActive: () => true };
    spawn.pos.isNearTo = () => true;
    const spawns = [0, 1, 2].map(() => Object.assign({ structureType: g.STRUCTURE_SPAWN }, spawn));
    room.find = () => spawns;
    flag.pos.isNearTo = () => true;
    let onTile = [{ structureType: g.STRUCTURE_TOWER }];
    flag.pos.lookFor = () => onTile;
    const build = h.load('spawn.BuildCreeps5');
    let got = build.supplierDirections(room, spawns[0]);
    assert.equal(got.supplierDirection.length, dirs.length, 'tower on the tile: any way out');
    onTile = [{ structureType: g.STRUCTURE_ROAD }];
    g.Game.time++;
    got = build.supplierDirections(room, spawns[0]);
    assert.deepEqual(plain(got.supplierDirection), [g.BOTTOM], 'clear: straight onto it');
    assert.ok(!plain(got.buildDirections).includes(g.BOTTOM));
});

const noWall = () => false;
const ringPlan = () => ({
    flags: { Supply: T(15, 38), storageMiner: T(15, 35) }, roads: [T(16, 37), T(20, 20)], paths: [],
    structures: { storage: [T(15, 37)], spawn: [T(14, 37), T(30, 30)], tower: [T(14, 38), T(14, 39), T(15, 39), T(14, 35), T(16, 38), T(16, 39)], extension: [T(16, 37), T(40, 40)], lab: [] },
});

test('a tower planned off the core comes back; what was planned on that core tile takes its place', () => {
    const { builder } = setup();
    const r = builder.coreRepair(ringPlan(), noWall);
    assert.ok(r);
    assert.ok(plain(r.structures.tower).includes(T(16, 37)));
    assert.ok(!plain(r.structures.tower).includes(T(14, 35)));
    assert.deepEqual(plain(r.structures.extension), [T(14, 35), T(40, 40)], 'the extension takes the tile the tower left');
    assert.ok(!plain(r.roads).includes(T(16, 37)), 'no road on the core tile');
    assert.ok(plain(r.roads).includes(T(20, 20)));
});

test('a first spawn off the core: another planned spawn beside it takes first place, else it comes back', () => {
    const { builder } = setup();
    let p = ringPlan();
    p.structures.tower = [T(14, 38), T(14, 39), T(15, 39), T(16, 37), T(16, 38), T(16, 39)];
    p.structures.extension = [];
    p.structures.spawn = [T(30, 30), T(14, 37)];
    let r = builder.coreRepair(p, noWall);
    assert.deepEqual(plain(r.structures.spawn), [T(14, 37), T(30, 30)]);
    p = ringPlan();
    p.structures.tower = [T(14, 38), T(14, 39), T(15, 39), T(16, 37), T(16, 38), T(16, 39)];
    p.structures.spawn = [T(30, 30)];
    r = builder.coreRepair(p, noWall);
    assert.deepEqual(plain(r.structures.spawn), [T(14, 37)]);
});

test('a plan with its core in place is left alone', () => {
    const { builder } = setup();
    const p = ringPlan();
    p.structures.tower = [T(14, 38), T(14, 39), T(15, 39), T(16, 37), T(16, 38), T(16, 39)];
    p.structures.extension = [];
    assert.equal(builder.coreRepair(p, noWall), null);
});

test('a tower with no site after the grace ends its step, so what holds its tile up can move; with a site it waits', () => {
    const { h, g } = setup();
    const migrate = h.load('base.migrate');
    const kindOf = { [g.STRUCTURE_TOWER]: 'tower' };
    const towers = [{ structureType: g.STRUCTURE_TOWER }];
    let sites = [];
    const room = { name: 'R', find: type => (type === g.FIND_MY_CONSTRUCTION_SITES ? sites : towers) };
    g.Game.getObjectById = () => null;
    g.Game.time = 1000;
    const mem = { step: { id: 'x', kind: 'tower', tile: 1, phase: 'rebuild', t: 1000, before: 6, fast: 1 } };
    migrate.progress(room, mem, kindOf, () => {});
    assert.ok(mem.step, 'build passes still to come');
    sites = [{ structureType: g.STRUCTURE_TOWER }];
    g.Game.time = 1200;
    migrate.progress(room, mem, kindOf, () => {});
    assert.ok(mem.step, 'being built');
    sites = [];
    g.Game.time = 1201;
    migrate.progress(room, mem, kindOf, () => {});
    assert.equal(mem.step, undefined);
});

test('a supplier out on foot goes back to its tile while a tower beside it needs energy; with only strays left it serves them', () => {
    const { h, g } = setup();
    const supplier = h.load('creep.supplier');
    const flagPos = { x: 15, y: 38, lookFor: () => [] };
    g.Game.flags = { RSupply: { pos: flagPos } };
    const core = { id: 'core', pos: { x: 14, y: 38 } }, stray = { id: 'stray', pos: { x: 13, y: 37 } };
    g.Game.getObjectById = id => ({ core, stray })[id];
    const went = [], gave = [];
    const creep = { name: 's', room: { name: 'R', storage: {} }, memory: { priority: 'supplier', spot: '15,38', atSpot: true }, ticksToLive: 500, carry: { energy: 100 },
        pos: { x: 12, y: 36, lookFor: () => [], isNearTo: () => false }, store: { getFreeCapacity: () => 0 },
        travelTo: t => went.push(t), transfer: t => { gave.push(t); return g.ERR_NOT_IN_RANGE; } };
    g.Memory.towerNeedEnergy = { R: ['stray', 'core'] };
    supplier.run(creep);
    assert.equal(went[0].pos, flagPos, 'back to the tile, past the stray first in the list');
    assert.equal(gave.length, 0);
    went.length = 0;
    g.Memory.towerNeedEnergy = { R: ['stray'] };
    supplier.run(creep);
    assert.equal(gave[0], stray);
});


// shard2 E32N39: far miners spawned onto, and waited on, the Supply tile.
test('a spawn given no directions (far miners and the rest) keeps the Supply tile clear, like the normal spawner', () => {
    const { harness } = require('./harness');
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    const near = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) <= 1;
    const P = (x, y) => ({ x, y, roomName: 'R', isNearTo(o) { return near(this, o.pos || o); }, getDirectionTo(o) { const p = o.pos || o; return p.y > this.y ? g.BOTTOM : g.TOP; },
        lookFor: () => [] });
    const room = { name: 'R', find: () => spawns };
    const spawns = [{ room, pos: P(13, 10), isActive: () => true, structureType: g.STRUCTURE_SPAWN },
        { room, pos: P(11, 10), isActive: () => true, structureType: g.STRUCTURE_SPAWN }, { room, pos: P(12, 12), isActive: () => true, structureType: g.STRUCTURE_SPAWN }];
    g.Game.rooms.R = room;
    g.Game.flags = { RSupply: { pos: P(13, 11) } };
    g.Memory.autoBuildRooms = ['R'];
    const dirs = h.load('spawn.state').defaultDirections(spawns[0]);
    assert.ok(Array.isArray(dirs) && dirs.length === 7 && !dirs.includes(g.BOTTOM), 'all but the way onto the Supply tile: ' + JSON.stringify(dirs));
    g.Game.flags = {};
    assert.equal(h.load('spawn.state').defaultDirections(spawns[0]), undefined, 'no Supply tile: the game\'s own choice');
});

test('a creep waiting at home parks 4-8 tiles from the storage, never on the Supply tile or a road', () => {
    const { harness } = require('./harness');
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    g.RoomPosition = function (x, y, roomName) { return { x, y, roomName }; };
    const storage = { pos: { x: 12, y: 10 } };
    const road = { structureType: g.STRUCTURE_ROAD, pos: { x: 12, y: 14 } };
    const room = { name: 'R', storage, getTerrain: () => ({ get: () => 0 }), find: type => (type === g.FIND_STRUCTURES ? [road] : []) };
    g.Game.rooms.R = room;
    g.Game.flags = { RSupply: { pos: { x: 13, y: 11, roomName: 'R' } } };
    const moves = [];
    const creep = { name: 'fm', room, pos: { x: 13, y: 11 }, memory: {}, travelTo: (t, o) => moves.push([t.x, t.y, o.range]) };
    const tactics = h.load('combat.tactics');
    assert.equal(tactics.parkAtHome(creep), true);
    const [x, y, range] = moves[0];
    const d = Math.max(Math.abs(x - 12), Math.abs(y - 10));
    assert.ok(d >= 4 && d <= 8 && !(x === 12 && y === 14), 'off the Supply tile, clear of the core: ' + x + ',' + y);
    assert.equal(range, 0);
    // Already parked there: it stays.
    moves.length = 0;
    creep.pos = { x, y };
    assert.equal(tactics.parkAtHome(creep), true);
    assert.deepEqual(moves, []);
});


test('a creep walled in on the Supply tile is recycled by a spawn beside it; one with a way out is not (E32N39)', () => {
    const { harness } = require('./harness');
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    g.console = { log() {} };
    const flag = { pos: { x: 13, y: 11, roomName: 'R' } };
    const recycled = [];
    const spawn = { structureType: g.STRUCTURE_SPAWN, my: true, recycleCreep: c => { recycled.push(c.name); return g.OK; } };
    const occupant = { name: 'fm', my: true, memory: { priority: 'farMiner' } };
    let open = null;   // a neighbour tile left free
    const room = { name: 'R', getTerrain: () => ({ get: () => 0 }),
        lookForAt: (type, x, y) => {
            if (type === g.LOOK_CREEPS) return x === 13 && y === 11 ? [occupant] : [];
            if (open && x === open[0] && y === open[1]) return [];
            return x === 13 && y === 10 ? [spawn] : [{ structureType: g.STRUCTURE_TOWER }];
        } };
    g.Game.rooms.R = room;
    const supplier = h.load('creep.supplier');
    const me = { pos: { x: 11, y: 9 } };
    assert.equal(supplier.freeSpot(me, flag), true);
    assert.deepEqual(recycled, ['fm']);
    open = [14, 12];
    assert.equal(supplier.freeSpot(me, flag), false, 'it can walk off');
    open = null;
    occupant.memory.priority = 'supplier';
    assert.equal(supplier.freeSpot(me, flag), false, 'another supplier is left alone');
});


test('a supplier walled out of an empty Supply tile is recycled when the spawn beside it can spawn onto it; else it works on foot (E19N59)', () => {
    const { harness } = require('./harness');
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    g.console = { log() {} };
    const flag = { pos: { x: 38, y: 43, roomName: 'R' } };
    const recycled = [];
    const coreSpawn = { structureType: g.STRUCTURE_SPAWN, my: true, pos: { x: 37, y: 42, getDirectionTo: () => g.BOTTOM_RIGHT } };
    const room = { name: 'R', getTerrain: () => ({ get: () => 0 }),
        lookForAt: (type, x, y) => (type === g.LOOK_CREEPS ? [] : x === 37 && y === 42 ? [coreSpawn] : [{ structureType: g.STRUCTURE_TOWER }]) };
    g.Game.rooms.R = room;
    const nearSpawn = { recycleCreep: c => { recycled.push(c.name); return g.OK; } };
    const creep = { name: 'sup', room, memory: { priority: 'supplier' }, pos: { x: 36, y: 44, findClosestByRange: () => nearSpawn }, travelTo() {} };
    let direct = [g.BOTTOM_RIGHT];
    h.load('spawn.BuildCreeps5').supplierDirections = () => ({ buildDirections: [], supplierDirection: direct });
    const supplier = h.load('creep.supplier');
    assert.equal(supplier.lockedOut(creep, flag), true);
    assert.deepEqual(recycled, ['sup'], 'the next one spawns straight onto the tile');
    // The room cannot spawn onto it yet (core still being rebuilt): on foot, not walking at the wall.
    recycled.length = 0;
    direct = [g.TOP, g.BOTTOM, g.LEFT];
    g.Game.time = 500;
    assert.equal(supplier.lockedOut(creep, flag), false);
    assert.deepEqual(recycled, []);
    assert.ok(creep.memory.spotBlockedUntil > g.Game.time, 'the walk to the tile is put off');
});


// shardX E19N44 at RCL8: 2 spawns, the Supply tile 31,37 closed in by Spawn14 (30,36), the storage and
// 6 towers. The old rule kept the tile clear only in auto-build rooms with 3+ spawns: every creep the
// spawn made could come out onto it, was recycled there, and its energy lay where nobody could reach it.
function coreRoom({ spawnsAt = [[30, 36], [38, 35]], onTile = [] } = {}) {
    const { harness } = require('./harness');
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    const D = { '0,-1': g.TOP, '1,-1': g.TOP_RIGHT, '1,0': g.RIGHT, '1,1': g.BOTTOM_RIGHT, '0,1': g.BOTTOM, '-1,1': g.BOTTOM_LEFT, '-1,0': g.LEFT, '-1,-1': g.TOP_LEFT };
    const P = (x, y) => ({ x, y, roomName: 'R',
        isNearTo(o) { const p = o.pos || o; return Math.max(Math.abs(p.x - x), Math.abs(p.y - y)) <= 1; },
        getDirectionTo(o) { const p = o.pos || o; return D[Math.sign(p.x - x) + ',' + Math.sign(p.y - y)]; },
        lookFor: () => (x === 31 && y === 37 ? onTile : []) });
    const room = { name: 'R' };
    const spawns = spawnsAt.map(([x, y], n) => ({ id: 's' + n, name: 'S' + n, room, pos: P(x, y), my: true, structureType: g.STRUCTURE_SPAWN, isActive: () => true }));
    room.find = () => spawns;
    g.Game.rooms.R = room;
    g.Game.flags = { RSupply: { pos: P(31, 37) } };
    g.Memory.autoBuildRooms = [];   // E19N44 is not on the list: the tile is kept clear anyway
    return { h, g, room, spawns, all: [1, 2, 3, 4, 5, 6, 7, 8] };
}

test('the Supply tile is kept for the supplier whatever the room: 2 spawns, not an auto-build room (E19N44)', () => {
    const { h, g, room, spawns } = coreRoom();
    const build = h.load('spawn.BuildCreeps5');
    const core = build.supplierDirections(room, spawns[0]);
    assert.ok(!plain(core.buildDirections).includes(g.BOTTOM_RIGHT), 'nobody else onto 31,37: ' + JSON.stringify(core.buildDirections));
    assert.equal(core.buildDirections.length, 7);
    assert.deepEqual(plain(core.supplierDirection), [g.BOTTOM_RIGHT], 'the supplier straight onto it');
    const other = build.supplierDirections(room, spawns[1]);
    assert.equal(other.buildDirections.length, 8);
    assert.deepEqual(plain(other.supplierDirection), [], 'the spawn beside the tile makes the supplier');
});

test('a structure on the Supply tile: the supplier from any spawn, but still nothing ordered onto the tile', () => {
    const { h, g, room, spawns } = coreRoom({ onTile: [{ structureType: 'STRUCTURE_TOWER' }] });
    const build = h.load('spawn.BuildCreeps5');
    const core = build.supplierDirections(room, spawns[0]);
    assert.ok(!plain(core.buildDirections).includes(g.BOTTOM_RIGHT));
    assert.equal(build.supplierDirections(room, spawns[1]).supplierDirection.length, 8);
});

test('every spawn order from the spawn beside the Supply tile: only a supplier comes out onto it', () => {
    const { h, g, spawns, all } = coreRoom();
    const orders = [];
    g.StructureSpawn = function () {};
    g.StructureSpawn.prototype.spawnCreep = function (body, name, opts) { orders.push(opts.directions); return g.OK; };
    const set = [];
    g.StructureSpawn.Spawning = function () {};
    g.StructureSpawn.Spawning.prototype.setDirections = function (d) { set.push(d); return g.OK; };
    const state = h.load('spawn.state');
    const spawn = Object.assign(Object.create(g.StructureSpawn.prototype), spawns[0]);
    const bad = d => d && d.includes(g.BOTTOM_RIGHT);
    spawn.spawnCreep([], 'x', { memory: { priority: 'farMiner' } });
    spawn.spawnCreep([], 'x', { memory: { priority: 'distributor' }, directions: all });
    spawn.spawnCreep([], 'x', { memory: { priority: 'mule' }, directions: [g.BOTTOM_RIGHT] });
    assert.ok(orders.every(d => Array.isArray(d) && d.length && !bad(d)), JSON.stringify(orders));
    spawn.spawnCreep([], 'x', { memory: { priority: 'supplier' }, directions: all });
    assert.deepEqual(plain(orders[3]), [g.BOTTOM_RIGHT], 'the supplier: onto it');
    // A later change of a spawning creep's directions (base.builder.unstickSpawns) is held to the same.
    g.Game.creeps = { a: { memory: { priority: 'upgrader' } }, b: { memory: { priority: 'supplier' } } };
    const job = name => Object.assign(Object.create(g.StructureSpawn.Spawning.prototype), { name, spawn });
    job('a').setDirections(all);
    job('b').setDirections(all);
    assert.ok(!bad(set[0]) && set[0].length === 7, JSON.stringify(set[0]));
    assert.deepEqual(plain(set[1]), [g.BOTTOM_RIGHT]);
    // A spawn not beside the tile is left to its orders.
    assert.deepEqual(plain(state.directionsFor(spawns[1], { priority: 'mule' }, all)), all);
});

test('unstickSpawns lets a stuck creep out any way but onto the Supply tile', () => {
    const { h, g, room, spawns, all } = coreRoom();
    const set = [];
    spawns[0].spawning = { name: 'a', remainingTime: 0, setDirections(d) { set.push(d); return g.OK; } };
    g.Game.creeps = { a: { memory: { priority: 'repair' } } };
    assert.equal(h.load('base.builder').unstickSpawns(room), 1);
    assert.equal(set[0].length, 7);
    assert.ok(!set[0].includes(g.BOTTOM_RIGHT));
    assert.ok(all.length === 8);
});

test('a new supplier finishing beside the Supply tile: the dying one on it is recycled; a working one, or a creep that can walk off, is not', () => {
    const { h, g, spawns } = coreRoom();
    g.console = { log() {} };
    const recycled = [];
    let occupant = { name: 'old', my: true, memory: { priority: 'supplierNearDeath' } };
    let walled = true;
    const spawn = spawns[0];
    spawn.room.lookForAt = (type, x, y) => {
        if (type === g.LOOK_CREEPS) return x === 31 && y === 37 && occupant ? [occupant] : [];
        if (x === 30 && y === 36) return [spawn];
        return walled ? [{ structureType: g.STRUCTURE_TOWER }] : [];
    };
    spawn.room.getTerrain = () => ({ get: () => 0 });
    spawn.recycleCreep = c => { recycled.push(c.name); return g.OK; };
    spawn.spawning = { name: 'new', remainingTime: 1, directions: [g.BOTTOM_RIGHT] };
    g.Game.creeps = { new: { memory: { priority: 'supplier' } } };
    const exit = h.load('spawn.exit');
    assert.ok(exit.replaceOnSupply(spawn, [g.BOTTOM_RIGHT]));
    assert.deepEqual(recycled, ['old']);
    occupant = { name: 'sup', my: true, memory: { priority: 'supplier' } };
    assert.equal(exit.replaceOnSupply(spawn, [g.BOTTOM_RIGHT]), null, 'a working supplier stays');
    occupant = { name: 'fm', my: true, memory: { priority: 'farMiner' } };
    assert.ok(exit.replaceOnSupply(spawn, [g.BOTTOM_RIGHT]), 'walled in: recycled');
    walled = false;
    occupant = { name: 'dist', my: true, memory: { priority: 'distributor' } };
    assert.equal(exit.replaceOnSupply(spawn, [g.BOTTOM_RIGHT]), null, 'open core: it can walk off');
    g.Game.creeps = { new: { memory: { priority: 'mule' } } };
    occupant = { name: 'old', my: true, memory: { priority: 'supplierNearDeath' } };
    assert.equal(exit.replaceOnSupply(spawn, [g.TOP]), null, 'not a supplier finishing');
    assert.deepEqual(recycled, ['old', 'fm']);
});


// shardX E19N44 at RCL8: controller 14,40 in a terrain wall band, 17 tiles from the core (31,37); its only
// open neighbours 13,39 14,39 15,39 all held walls from its young days, so no operator could enable power.
function controllerRoom({ level = 8, anchor = 31 * 50 + 37, walls = [[13, 39], [14, 39], [15, 39]], roads = [] } = {}) {
    const { harness } = require('./harness');
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    g.console = { log() {} };
    const open = new Set(['13,39', '14,39', '15,39']);
    const terrain = { get: (x, y) => (y >= 40 && x <= 20) || (y === 39 && (x <= 12 || x >= 19)) ? 1 : 0 };
    const destroyed = [];
    const at = {}, all = [];
    const put = (x, y, s) => { (at[x + ',' + y] = at[x + ',' + y] || []).push(s); all.push(s); };
    for (const [x, y] of walls) put(x, y, { structureType: g.STRUCTURE_WALL, pos: { x, y }, destroy() { destroyed.push(x + ',' + y); return g.OK; } });
    for (const [x, y] of roads) put(x, y, { structureType: g.STRUCTURE_ROAD, pos: { x, y } });
    const room = { name: 'R', controller: { my: true, level, pos: { x: 14, y: 40 } }, getTerrain: () => terrain,
        find: type => (type === g.FIND_STRUCTURES ? all : []) };
    const plan = { anchor, structures: { link: [16 * 50 + 38] }, roads: [], paths: [], flags: {} };
    const occupied = new Map();
    for (const k in at) { const [x, y] = k.split(',').map(Number); occupied.set(x * 50 + y, at[k].map(s => s.structureType)); }
    const placed = [];
    const site = (t, type) => { placed.push([(t / 50) | 0, t % 50, type]); return true; };
    const clearWall = (x, y) => { const s = at[x + ',' + y].pop(); all.splice(all.indexOf(s), 1); };
    return { g, room, plan, occupied, site, placed, destroyed, open, clearWall, builder: h.load('base.builder') };
}

test('RCL8: a controller outside the ring is walled in but for one rampart door; its wall goes while the room is quiet', () => {
    const r = controllerRoom();
    assert.equal(r.builder.encloseController(r.room, r.plan), true);
    assert.deepEqual(plain(r.builder.controllerTiles(r.room, r.plan)).sort(), [13 * 50 + 39, 14 * 50 + 39, 15 * 50 + 39].sort());
    assert.equal(r.builder.controllerDoorTile(r.room, r.plan), 15 * 50 + 39, 'nearest the core');
    assert.equal(r.builder.controllerDoor(r.room, r.plan, r.site, r.occupied, false), false, 'under attack: the wall stays');
    assert.deepEqual(r.destroyed, []);
    assert.equal(r.builder.controllerDoor(r.room, r.plan, r.site, r.occupied, true), true);
    assert.deepEqual(r.destroyed, ['15,39'], 'only the door tile');
    assert.deepEqual(r.placed, [], 'the other two stay walls; the rampart goes in next pass');
    // Next pass: the door tile is clear.
    r.occupied.delete(15 * 50 + 39);
    r.clearWall(15, 39);
    r.g.Game.time++;
    r.builder.controllerDoor(r.room, r.plan, r.site, r.occupied, true);
    assert.deepEqual(plain(r.placed), [[15, 39, r.g.STRUCTURE_RAMPART]]);
});

test('RCL8 controller with nothing round it yet: one rampart door, walls on the rest, a rampart over a road', () => {
    const r = controllerRoom({ walls: [], roads: [[13, 39]] });
    r.builder.controllerDoor(r.room, r.plan, r.site, r.occupied, true);
    const byTile = Object.fromEntries(r.placed.map(([x, y, type]) => [x + ',' + y, type]));
    assert.deepEqual(byTile, { '13,39': r.g.STRUCTURE_RAMPART, '14,39': r.g.STRUCTURE_WALL, '15,39': r.g.STRUCTURE_RAMPART });
});

test('no controller enclosure below RCL8, or with the controller inside the ring', () => {
    assert.equal(controllerRoom({ level: 7 }).builder.encloseController(controllerRoom({ level: 7 }).room, controllerRoom().plan), false);
    const near = controllerRoom({ anchor: 20 * 50 + 35 });
    assert.equal(near.builder.encloseController(near.room, near.plan), false);
});
