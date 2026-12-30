// The base operator under siege (creep.baseOp.keepIn), on shardX W1N9 as Atanner had it on 2026-12-30 (fixtures/siege-W1N9.json):
// at 9833919 it was boxed in by our own creeps and left by the wall; from 9833931 it stood on the rampart at 28,10 until it
// died of old age (9835273). The power spawn is at 18,10.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { harness } = require('./harness');

const D = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'siege-W1N9.json'), 'utf8'));
const STEPS = [null, [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]];
class Matrix {
    constructor() { this.data = new Uint8Array(2500); }
    get(x, y) { return this.data[x * 50 + y]; }
    set(x, y, v) { this.data[x * 50 + y] = v; }
    clone() { const m = new Matrix(); m.data.set(this.data); return m; }
}
class Pos {
    constructor(x, y, roomName = 'W1N9') { Object.assign(this, { x, y, roomName }); }
    getRangeTo(o) { o = o.pos || o; return Math.max(Math.abs(o.x - this.x), Math.abs(o.y - this.y)); }
    inRangeTo(o, r) { return this.getRangeTo(o) <= r; }
    isNearTo(o) { return this.getRangeTo(o) <= 1; }
    getDirectionTo(o) { o = o.pos || o; return STEPS.findIndex(s => s && s[0] === Math.sign(o.x - this.x) && s[1] === Math.sign(o.y - this.y)); }
    findInRange() { return []; }
    findClosestByRange(list) { return list.slice().sort((a, b) => this.getRangeTo(a) - this.getRangeTo(b))[0] || null; }
    lookFor() { return []; }
}
const wall = (x, y) => +D.terrain[y * 50 + x] & 1;
function search(from, goals, o) {
    goals = [].concat(goals).map(g => (g.pos ? g : { pos: g, range: 0 }));
    const m = (o.roomCallback && o.roomCallback('W1N9')) || new Matrix(), cost = new Map([[from.x * 50 + from.y, 0]]), prev = new Map(), buckets = [[[from.x, from.y]]];
    const gap = (x, y, g) => (g.pos.roomName === 'W1N9' ? g.pos.getRangeTo({ x, y }) - (g.range || 0) : 99);
    for (let c = 0; c < buckets.length; c++) for (const [x, y] of buckets[c] || []) {
        if (cost.get(x * 50 + y) !== c) continue;
        if (o.flee ? goals.every(g => gap(x, y, g) >= 0) : goals.some(g => gap(x, y, g) <= 0)) {
            const out = [];
            for (let k = x * 50 + y; prev.has(k); k = prev.get(k)) out.unshift(new Pos(Math.floor(k / 50), k % 50));
            return { path: out, cost: c, incomplete: false };
        }
        for (const [dx, dy] of STEPS.slice(1)) {
            const nx = x + dx, ny = y + dy;
            if (nx < 0 || ny < 0 || nx > 49 || ny > 49) continue;
            const v = m.get(nx, ny) || (wall(nx, ny) ? 255 : +D.terrain[ny * 50 + nx] & 2 ? 10 : 2), k = nx * 50 + ny;
            if (v >= 255 || !(c + v < (cost.has(k) ? cost.get(k) : Infinity))) continue;
            cost.set(k, c + v); prev.set(k, x * 50 + y);
            (buckets[c + v] || (buckets[c + v] = [])).push([nx, ny]);
        }
    }
    return { path: [], cost: 0, incomplete: true };
}
// now: which of the two moments' creeps are about. crowd: ours stand in the way as they did.
function world(now, { x, y, ttl = 3000, crowd = false }) {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    Object.assign(g, { RoomPosition: Pos, PathFinder: { CostMatrix: Matrix, search }, TERRAIN_MASK_SWAMP: 2, ERR_NO_PATH: -2, ERR_NOT_IN_RANGE: -9, RESOURCE_ENERGY: 'energy', RESOURCE_OPS: 'ops', RESOURCE_POWER: 'power',
        POWER_INFO: { PWR_OPERATE_TOWER: { ops: 10 }, PWR_OPERATE_EXTENSION: { ops: 2 }, PWR_GENERATE_OPS: {} } });
    g._.round = Math.round;
    g._.defaults = (o, ...d) => { for (const s of d) for (const k in s) if (o[k] === undefined) o[k] = s[k]; return o; };
    const typeOf = { container: 'CONTAINER', constructedWall: 'WALL', powerSpawn: 'POWER_SPAWN' };
    const kind = { rampart: g.StructureRampart, road: g.StructureRoad, container: g.StructureContainer };
    const structures = D.structures.map(s => Object.assign(kind[s.t] ? new kind[s.t]() : {}, { id: s.t + s.x + ',' + s.y, structureType: g['STRUCTURE_' + (typeOf[s.t] || s.t.toUpperCase())], my: !['road', 'container', 'constructedWall'].includes(s.t),
        pos: new Pos(s.x, s.y), hits: s.h || 1000, hitsMax: 1e8, store: { energy: 900, getFreeCapacity: () => 0, getUsedCapacity: () => 900, getCapacity: () => 900 } }));
    const one = t => structures.find(s => s.id.startsWith(t)), power = one('powerSpawn');
    const theirs = D[now].theirs.map((c, i) => ({ id: 'h' + i, name: 'h' + i, owner: { username: 'Atanner' }, pos: new Pos(c.x, c.y), hits: 5000, hitsMax: 5000, body: [].concat(...c.b.map(([type, boost, n]) => Array.from({ length: n }, () => ({ type, boost: boost || undefined, hits: 100 })))) }));
    const ours = crowd ? D[now].ours.filter(([a, b]) => a !== x || b !== y).map(([a, b], i) => ({ id: 'o' + i, name: 'o' + i, my: true, memory: { priority: 'defender', atSpot: true }, body: [], hits: 1, hitsMax: 1, pos: new Pos(a, b) })) : [];
    const room = { name: 'W1N9', energyAvailable: 12900, energyCapacityAvailable: 12900, controller: Object.assign(one('controller'), { my: true, level: 8, isPowerEnabled: true }), storage: one('storage'), terminal: one('terminal'),
        getTerrain: () => ({ get: (a, b) => +D.terrain[b * 50 + a] }), getEventLog: () => [], createFlag() {},
        find: (t, o) => {
            const list = t === g.FIND_STRUCTURES ? structures : t === g.FIND_MY_STRUCTURES ? structures.filter(s => s.my) : t === g.FIND_HOSTILE_CREEPS ? theirs : t === g.FIND_MY_CREEPS ? ours : t === g.FIND_CREEPS ? theirs.concat(ours) : [];
            const f = o && o.filter;
            return !f ? list.slice() : list.filter(typeof f === 'function' ? f : s => Object.keys(f).every(k => s[k] === f[k]));
        } };
    g.Game.map = { getRoomTerrain: room.getTerrain, describeExits: () => ({}), getRoomLinearDistance: () => 0 };
    g.Game.rooms.W1N9 = room;
    g.Game.time = 1000;
    g.Game.getObjectById = id => structures.concat(theirs, ours).find(s => s.id === id) || null;
    Object.assign(g.Memory, { roomsUnderAttack: ['W1N9'], roomsPrepSalvager: [], whiteList: [], powerSpawnList: { W1N9: [power.id] }, sourceList: { W1N9: [] }, towerNeedEnergy: {} });
    const Traveler = h.load('traveler').Traveler, run = h.load('creep.baseOp').run;
    const memory = { priority: 'baseOp', homeRoom: 'W1N9', initialSetup: true };
    const outside = h.load('creep.combat').insideRing(room), log = [];
    let pos = new Pos(x, y);
    function tick() {
        g.Game.time++; ttl--;
        let step = 0;
        const say = [];
        // A new object every tick, as in the game.
        const op = { id: 'op', name: 'op', my: true, room, pos, memory, ticksToLive: ttl, hits: 26000, hitsMax: 26000, fatigue: 0, body: [], store: { ops: 230, energy: 0, getCapacity: () => 2600, getUsedCapacity: () => 230, getFreeCapacity: () => 2370 },
            powers: { PWR_GENERATE_OPS: { cooldown: 9 }, PWR_OPERATE_EXTENSION: { cooldown: 9, level: 5 }, PWR_OPERATE_TOWER: { cooldown: 9, level: 3 } },
            move(d) { step = d; return 0; }, cancelOrder() { step = 0; }, say: s => say.push(s), usePower: () => 0, transfer: t => (pos.isNearTo(t) ? 0 : g.ERR_NOT_IN_RANGE), withdraw: t => (pos.isNearTo(t) ? 0 : g.ERR_NOT_IN_RANGE),
            renew: t => { if (!pos.isNearTo(t)) return g.ERR_NOT_IN_RANGE; ttl = 5000; return 0; }, travelTo(t, o) { return Traveler.travelTo(this, t, o); } };
        run(op);
        if (step) {
            const nx = pos.x + STEPS[step][0], ny = pos.y + STEPS[step][1];
            const solid = structures.some(s => s.pos.x === nx && s.pos.y === ny && !['STRUCTURE_ROAD', 'STRUCTURE_CONTAINER', 'STRUCTURE_RAMPART'].includes(s.structureType));
            if (!wall(nx, ny) && !solid && !theirs.concat(ours).some(c => c.pos.x === nx && c.pos.y === ny)) pos = new Pos(nx, ny);
        }
        log.push({ x: pos.x, y: pos.y, out: !!outside[pos.x * 50 + pos.y], ttl });
    }
    return { g, room, outside, memory, theirs, log, power, pos: () => pos, ttl: () => ttl, play(n) { for (let i = 0; i < n && ttl > 0; i++) tick(); return log; } };
}
const trail = log => log.map(l => l.x + ',' + l.y + (l.out ? '!' : '')).join(' ');

test('W1N9 is a closed ring, the rampart at 28,10 inside it and the ground it crossed outside', () => {
    const w = world(9835200, { x: 28, y: 10 });
    assert.ok(w.outside, 'closed');
    assert.ok(!w.outside[28 * 50 + 10]);
    for (const [x, y] of [[24, 5], [25, 4], [27, 6], [29, 9], [29, 11]]) assert.ok(w.outside[x * 50 + y], x + ',' + y);
});

test('on the rampart at 28,10 with their squad 3 tiles off and 73 ticks to live, it walks back along the walls and renews', () => {
    const w = world(9835200, { x: 28, y: 10, ttl: 73 });
    const log = w.play(72);
    assert.ok(w.ttl() > 1000, 'renewed: ' + trail(log));
    assert.ok(!log.some(l => l.out), 'never outside: ' + trail(log));
});

test('it goes to renew well before the end while they are about, and with nothing to do it doesn\'t stay on the wall under fire', () => {
    const early = world(9835200, { x: 28, y: 10, ttl: 990 });
    early.play(60);
    assert.ok(early.ttl() > 1000);
    const idle = world(9835200, { x: 28, y: 10 });
    const log = idle.play(60);
    assert.ok(!log.some(l => l.out), trail(log));
    assert.ok(idle.theirs.every(t => idle.pos().getRangeTo(t) > 4), 'out of their reach: ' + trail(log));
});

test('boxed in by our own creeps as at 9833919, no errand takes it out over the wall', () => {
    for (const [job, energy] of [['FILL_SPAWNS', 1], [undefined, 0]]) {
        const w = world(9833919, { x: 20, y: 9, crowd: true });
        w.memory.jobFocus = job;
        if (energy) for (const s of w.room.find(w.g.FIND_MY_STRUCTURES, { filter: { structureType: w.g.STRUCTURE_SPAWN } })) s.store.getFreeCapacity = () => 300;
        const log = w.play(80);
        assert.ok(!log.some(l => l.out), trail(log));
    }
});

test('caught outside, it runs in and stays', () => {
    const w = world(9833919, { x: 25, y: 4 });
    const log = w.play(60), first = log.findIndex(l => !l.out);
    assert.ok(first >= 0 && first < 15, trail(log));
    assert.ok(!log.slice(first).some(l => l.out), trail(log));
});
