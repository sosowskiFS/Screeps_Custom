const test = require('node:test');
const assert = require('node:assert/strict');
const { corePass, measure } = require('../base.corePass');

const I = (x, y) => x * 50 + y;
const cheb = (a, b) => Math.max(Math.abs(((a / 50) | 0) - ((b / 50) | 0)), Math.abs(a % 50 - b % 50));

// Shard2 E39N37's shape: a wall down x=20 with a gap 3 tiles high at y=24..26, the core filling it, and the
// long way round through a gap at y=47. The base on the far side of the core.
function room({ gapOpen = false } = {}) {
    const walls = new Uint8Array(2500);
    for (let i = 0; i < 50; i++) { walls[I(i, 0)] = walls[I(i, 49)] = walls[I(0, i)] = walls[I(49, i)] = 1; }
    for (let y = 1; y < 49; y++) if (!(y >= 24 && y <= 26) && y !== 47) { walls[I(19, y)] = walls[I(20, y)] = walls[I(21, y)] = 1; }
    if (gapOpen) for (let y = 1; y < 48; y++) walls[I(19, y)] = walls[I(20, y)] = walls[I(21, y)] = 0;
    const Supply = I(20, 25);
    const structures = {
        storage: [I(21, 25)], spawn: [I(19, 24), I(11, 30), I(11, 32)],
        tower: [I(20, 24), I(21, 24), I(19, 25), I(19, 26), I(20, 26), I(21, 26)],
        extension: [], link: [], lab: [], terminal: [I(30, 25)], factory: [I(30, 27)], powerSpawn: [I(30, 29)], nuker: [], observer: [],
    };
    for (let x = 4; x <= 14; x += 2) for (let y = 8; y <= 40; y += 4) structures.extension.push(I(x, y));
    return { walls, structures, roads: [], paths: [], flags: { Supply }, sources: [I(40, 10)], mineral: I(40, 40), controller: I(45, 25) };
}

test('a core filling a gap gets a lane: the far side comes close, the first spawn stays beside the Supply tile', () => {
    const s = room();
    const r = corePass(s);
    assert.ok(r, 'a lane');
    assert.ok(r.before.mean > 20 && r.after.mean < r.before.mean * 0.6, r.before.mean + ' -> ' + r.after.mean);
    assert.equal(cheb(r.structures.spawn[0], s.flags.Supply), 1);
    assert.ok(r.lane.length >= 3);
    const solid = new Set(Object.values(r.structures).flat());
    for (const t of r.lane) assert.ok(!solid.has(t), 'nothing planned on the lane: ' + t);
    assert.ok(!r.lane.includes(s.flags.Supply) && !r.lane.includes(s.structures.storage[0]));
});

test('nothing is lost: every kind keeps its count on distinct tiles, none on walls', () => {
    const s = room();
    const r = corePass(s);
    for (const kind in s.structures) assert.equal(r.structures[kind].length, s.structures[kind].length, kind);
    const all = Object.values(r.structures).flat();
    assert.equal(new Set(all).size, all.length);
    for (const t of all) assert.equal(s.walls[t], 0);
    for (const [kind, from, to] of r.moved) assert.ok(kind && from !== to);
});

test('displaced towers stay close to the Supply tile', () => {
    const s = room();
    const r = corePass(s);
    for (const t of r.structures.tower) assert.ok(cheb(t, s.flags.Supply) <= 6, 'tower at range ' + cheb(t, s.flags.Supply));
});

test('open ground: no detour, no lane, the plan untouched', () => {
    assert.equal(corePass(room({ gapOpen: true })), null);
});

test('a room whose detours are mild keeps its full core', () => {
    const s = room();
    // Only a handful beyond the block: the mean stays low.
    s.structures.extension = [I(30, 10), I(30, 12), I(30, 14), I(30, 16), I(30, 18), I(30, 20), I(32, 10), I(32, 12), I(32, 14), I(32, 16), I(32, 18), I(32, 20), I(34, 10), I(34, 12), I(34, 14), I(34, 16)];
    s.structures.spawn = [I(19, 24), I(30, 31), I(30, 33)];
    assert.equal(corePass(s), null);
});

test('a plan with no storage or no spawn yet is left alone', () => {
    const s = room();
    s.structures.storage = [];
    assert.equal(corePass(s), null);
    const t = room();
    t.structures.spawn = [];
    assert.equal(corePass(t), null);
});

test('a lane structure in the migration order: what stands on it moves with the towers', () => {
    const { harness } = require('./harness');
    const h = harness();
    const migrate = h.load('base.migrate');
    const s = { plan: { structures: { tower: [10], lab: [30], extension: [] }, paths: [], flags: {}, lane: [50] },
        built: [{ id: 'extOnLane', kind: 'extension', tile: 50, used: 0 }, { id: 'e2', kind: 'extension', tile: 51, used: 0 }, { id: 'strayLab', kind: 'lab', tile: 60, used: 0 }],
        siteTiles: new Set(), roomSites: 0, globalSites: 0, energy: 500000, storageFree: 500000, hostiles: false, labsFirst: true };
    assert.equal(migrate.chooseStep(s).id, 'extOnLane', 'before the lab, with nowhere to go yet');
});

test('supplier: parked on its tile, not on foot', () => {
    const { harness } = require('./harness');
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    const supplier = h.load('creep.supplier');
    const flagPos = { x: 15, y: 38, lookFor: () => [] };
    g.Game.flags = { RSupply: { pos: flagPos } };
    g.Memory.towerNeedEnergy = {};
    const creep = { name: 's', room: { name: 'R', storage: {}, find: () => [] }, memory: { priority: 'supplier', spot: '15,38', atSpot: true }, ticksToLive: 500, carry: { energy: 100 },
        pos: { x: 12, y: 36, lookFor: () => [], isNearTo: () => false, inRangeTo: () => false }, store: { getFreeCapacity: () => 0 }, travelTo: () => {}, transfer: () => g.OK };
    supplier.run(creep);
    assert.equal(creep.memory.atSpot, false);
    creep.pos.x = 15; creep.pos.y = 38;
    supplier.run(creep);
    assert.equal(creep.memory.atSpot, true);
});

// shardX E27N39: the storage miner's corner touched the base only through a planned spawn, and creeps
// filled its extensions by walking out past the ring and back in. Measured over the whole room it was a
// mild detour; with walks kept inside the ring (outside), it is cut off and gets a lane.
test('a corner reached only from outside the ring is cut off: it gets a lane inside (E27N39)', () => {
    const walls = new Uint8Array(2500);
    for (let i = 0; i < 50; i++) { walls[I(i, 0)] = walls[I(i, 49)] = walls[I(0, i)] = walls[I(49, i)] = 1; }
    const structures = {
        storage: [I(12, 25)], spawn: [I(13, 24), I(10, 21), I(20, 30)],
        tower: [I(13, 26), I(12, 24), I(12, 26), I(14, 24), I(14, 25), I(14, 26)],
        extension: [], link: [], lab: [], terminal: [], factory: [], powerSpawn: [], nuker: [], observer: [],
    };
    // A line of extensions down x 7 (the ring outside it), open at 7,21; the corner x 8-9, y 20-22 boxed in
    // by extensions and the spawn at 10,21, with two extensions of its own.
    for (let y = 10; y <= 40; y++) if (y !== 21) structures.extension.push(I(7, y));
    for (const [x, y] of [[8, 19], [9, 19], [10, 19], [8, 23], [9, 23], [10, 23], [10, 20], [10, 22], [8, 20], [8, 22]]) structures.extension.push(I(x, y));
    const outside = new Uint8Array(2500);
    for (let x = 0; x <= 6; x++) for (let y = 0; y < 50; y++) outside[I(x, y)] = 1;
    const ring = [I(7, 21)];
    const s = { walls, structures, roads: [], paths: [], flags: { Supply: I(13, 25) }, sources: [I(30, 10)], mineral: I(40, 40), controller: I(45, 25) };
    assert.equal(corePass(s), null, 'over the whole room: a mild detour, left alone');
    const r = corePass(Object.assign({}, s, { outside, ring }));
    assert.ok(r, 'inside the ring: cut off, a lane');
    const inside = new Uint8Array(2500);
    for (let t = 0; t < 2500; t++) inside[t] = walls[t] || outside[t] ? 1 : 0;
    const origins = [I(11, 24), I(11, 25), I(11, 26)];
    assert.equal(measure({ walls: inside, fixed: [], flags: s.flags, origins }, s.structures).cut, true, 'cut before');
    assert.equal(measure({ walls: inside, fixed: [], flags: s.flags, origins }, r.structures).cut, false, 'reached after');
    for (const t of r.lane) assert.ok(!outside[t], 'the lane stays inside: ' + t);
    for (const [, , to] of r.moved) assert.ok(!outside[to] && !ring.includes(to), 'nothing moves outside or onto the ring: ' + to);
});

test('part of the base cut off from the storage altogether gets a lane, however short its terrain distances (E18N22)', () => {
    // The storage in a pocket by the west edge, the core sealing its 3-tile mouth; the rest of the base
    // just beyond it, so a cut-off target's terrain distance (all the mean counts for it) is small.
    const walls = new Uint8Array(2500);
    for (let i = 0; i < 50; i++) { walls[I(i, 0)] = walls[I(i, 49)] = walls[I(49, i)] = 1; }
    for (let y = 1; y < 49; y++) if (y < 24 || y > 26) walls[I(6, y)] = 1;
    const structures = {
        storage: [I(4, 25)], spawn: [I(5, 24), I(9, 30), I(9, 20)],
        tower: [I(6, 24), I(6, 25), I(6, 26), I(5, 26), I(4, 24), I(4, 26)],
        extension: [], link: [], lab: [], terminal: [I(9, 25)], factory: [], powerSpawn: [], nuker: [], observer: [],
    };
    for (let x = 8; x <= 9; x++) for (let y = 22; y <= 28; y++) if (!Object.values(structures).flat().includes(I(x, y))) structures.extension.push(I(x, y));
    const s = { walls, structures, roads: [], paths: [], flags: { Supply: I(5, 25) }, sources: [I(11, 25)], mineral: I(11, 20), controller: I(14, 26) };
    const r = corePass(s);
    assert.ok(r, 'a lane');
    assert.ok(r.before.mean < 8.5, 'below the detour threshold: ' + r.before.mean);
    const solid = new Set(Object.values(r.structures).flat());
    assert.ok(r.lane.some(t => ((t / 50) | 0) === 6), 'through the mouth');
    for (const t of r.lane) assert.ok(!solid.has(t));
});
