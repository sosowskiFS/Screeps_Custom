// Workers of a room under attack (defense.shelter), on shardX W1N6 as it is (fixtures/defense-W1N6.json): the base in the middle, the
// controller at 11,38 in a walled pocket of its own, the second source at 16,45 outside, and Atanner's creeps hopping in at 2,39.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { harness } = require('./harness');

const D = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'defense-W1N6.json'), 'utf8'));
const STEPS = [null, [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]];
class Matrix {
    constructor() { this.data = new Uint8Array(2500); }
    get(x, y) { return this.data[x * 50 + y]; }
    set(x, y, v) { this.data[x * 50 + y] = v; }
    clone() { const m = new Matrix(); m.data.set(this.data); return m; }
}
class Pos {
    constructor(x, y, roomName = 'W1N6') { Object.assign(this, { x, y, roomName }); }
    getRangeTo(o) { o = o.pos || o; return Math.max(Math.abs(o.x - this.x), Math.abs(o.y - this.y)); }
    inRangeTo(o, r) { return this.getRangeTo(o) <= r; }
    getDirectionTo(o) { o = o.pos || o; return STEPS.findIndex(s => s && s[0] === Math.sign(o.x - this.x) && s[1] === Math.sign(o.y - this.y)); }
    findInRange() { return []; }
    lookFor() { return []; }
}
const wall = (x, y) => +D.terrain[y * 50 + x] & 1;
function search(from, goals, o) {
    goals = [].concat(goals).map(g => (g.pos ? g : { pos: g, range: 0 }));
    const m = o.roomCallback('W1N6'), cost = new Map([[from.x * 50 + from.y, 0]]), prev = new Map(), buckets = [[[from.x, from.y]]];
    for (let c = 0; c < buckets.length; c++) for (const [x, y] of buckets[c] || []) {
        if (cost.get(x * 50 + y) !== c) continue;
        if (goals.some(g => g.pos.getRangeTo({ x, y }) <= g.range)) {
            const out = [];
            for (let k = x * 50 + y; prev.has(k); k = prev.get(k)) out.unshift(new Pos(Math.floor(k / 50), k % 50));
            return { path: out, cost: c, incomplete: false };
        }
        for (const [dx, dy] of STEPS.slice(1)) {
            const nx = x + dx, ny = y + dy;
            if (nx < 0 || ny < 0 || nx > 49 || ny > 49) continue;
            const v = m.get(nx, ny) || (wall(nx, ny) ? 255 : +D.terrain[ny * 50 + nx] & 2 ? 10 : 2);
            if (v >= 255 || !(c + v < (cost.has(nx * 50 + ny) ? cost.get(nx * 50 + ny) : Infinity))) continue;
            cost.set(nx * 50 + ny, c + v); prev.set(nx * 50 + ny, x * 50 + y);
            (buckets[c + v] || (buckets[c + v] = [])).push([nx, ny]);
        }
    }
    return { path: [], cost: 0, incomplete: true };
}
function world() {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    Object.assign(g, { RoomPosition: Pos, PathFinder: { CostMatrix: Matrix, search }, TERRAIN_MASK_SWAMP: 2, ERR_NO_PATH: -2 });
    const type = t => ({ rampart: 'RAMPART', constructedWall: 'WALL', road: 'ROAD', tower: 'TOWER', container: 'CONTAINER', controller: 'CONTROLLER', spawn: 'SPAWN', storage: 'STORAGE', terminal: 'TERMINAL', extension: 'EXTENSION', link: 'LINK', lab: 'LAB' })[t];
    const kind = { rampart: g.StructureRampart, road: g.StructureRoad, container: g.StructureContainer };
    const structures = D.structures.map(s => Object.assign(kind[s.t] ? new kind[s.t]() : {}, { id: s.t + s.x + ',' + s.y, structureType: g['STRUCTURE_' + type(s.t)], my: !['road', 'container', 'constructedWall'].includes(s.t), pos: new Pos(s.x, s.y), hits: s.h || 1000, hitsMax: 1e8, store: { energy: 900 } }));
    const at = (t, x, y) => structures.find(s => s.id === t + x + ',' + y), source = { id: 'src2', pos: new Pos(16, 45) };
    const theirs = [], ours = [];
    const room = { name: 'W1N6', controller: Object.assign(at('controller', 11, 38), { my: true, level: 7, ticksToDowngrade: 1e6 }), storage: at('storage', 14, 26), terminal: at('terminal', 12, 27),
        getTerrain: () => ({ get: (x, y) => +D.terrain[y * 50 + x] }), getEventLog: () => [],
        find: (t, o) => {
            const list = t === g.FIND_STRUCTURES ? structures : t === g.FIND_MY_STRUCTURES ? structures.filter(s => s.my) : t === g.FIND_HOSTILE_CREEPS ? theirs : t === g.FIND_MY_CREEPS ? ours : t === g.FIND_CREEPS ? theirs.concat(ours) : [];
            const f = o && o.filter;
            return !f ? list.slice() : list.filter(typeof f === 'function' ? f : s => Object.keys(f).every(k => s[k] === f[k]));
        } };
    g.Game.map = { getRoomTerrain: room.getTerrain, describeExits: () => ({}) };
    g.Game.rooms.W1N6 = room;
    g.Game.time = 1000;
    g.Game.getObjectById = id => structures.concat(source, theirs, ours).find(s => s.id === id) || null;
    g.Memory.roomsUnderAttack = ['W1N6'];
    const shelter = h.load('defense.shelter'), Traveler = h.load('traveler').Traveler;
    const enemy = (x, y) => { const c = { id: 'h' + theirs.length, owner: { username: 'Atanner' }, pos: new Pos(x, y), hits: 5000, body: [{ type: 'ranged_attack', hits: 100 }] }; theirs.push(c); return c; };
    function worker(priority, x, y, memory = {}) {
        const c = { id: 'w' + ours.length, name: 'w' + ours.length, my: true, room, pos: new Pos(x, y), fatigue: 0, memory: Object.assign({ priority, homeRoom: 'W1N6' }, memory) };
        ours.push(c);
        return c;
    }
    // A tick: the shelter, else the role: a step on the shortest way to its job. hop: seen every other tick only.
    const barrier = new Set(structures.filter(s => s.structureType === g.STRUCTURE_RAMPART || s.structureType === g.STRUCTURE_WALL).map(s => s.pos.x * 50 + s.pos.y));
    function tick(jobs, hop = null) {
        g.Game.time++;
        if (hop) { theirs.length = 0; if (g.Game.time % 2) enemy(hop[0], hop[1]); }
        ours.forEach((c, i) => {
            let to = null;
            c.move = d => { to = d; return 0; };
            if (!shelter.step(c) && jobs[i]) { const r = search(c.pos, { pos: jobs[i].pos, range: jobs[i].range }, { roomCallback: () => Traveler.getStructureMatrix(room) }); if (r.path[0]) c.move(c.pos.getDirectionTo(r.path[0])); }
            c.to = to ? new Pos(c.pos.x + STEPS[to][0], c.pos.y + STEPS[to][1]) : c.pos;
        });
        // As the game moves them: onto a tile left free this tick, or by swapping places.
        for (let again = true; again;) {
            again = false;
            for (const c of ours) if (c.to !== c.pos && ours.some(o => o !== c && o.to.x === c.to.x && o.to.y === c.to.y && (o.to === o.pos || o.name < c.name))) { c.to = c.pos; again = true; }
        }
        for (const c of ours) c.pos = c.to;
    }
    return { h, g, room, shelter, source, at, enemy, worker, tick, theirs, barrier, outside: p => !!h.load('system.safeMode').flood(room).outside[p.x * 50 + p.y], exposed: p => h.load('system.safeMode').exposed(room, p.x, p.y) };
}
const HOP = [2, 39];

test('W1N6 attacked: a miner bound for the source outside and an upgrader for the walled controller stay in, off the walls; once it is quiet they go', () => {
    const w = world(), miner = w.worker('miner', 9, 28, { mineSource: 'src2' }), upgrader = w.worker('upgrader', 8, 30);
    const jobs = [{ pos: w.source.pos, range: 1 }, { pos: w.room.controller.pos, range: 3 }];
    for (let t = 0; t < 120; t++) {
        w.tick(jobs, HOP);
        for (const c of [miner, upgrader]) assert.equal(w.outside(c.pos), false, 'tick ' + t + ': ' + c.memory.priority + ' at ' + c.pos.x + ',' + c.pos.y);
    }
    for (let t = 0; t < 8; t++) w.tick(jobs, HOP);
    w.theirs.length = 0;
    for (let t = 0; t < 130; t++) w.tick(jobs);
    assert.ok(miner.pos.getRangeTo(w.source) <= 1, 'at its source: ' + miner.pos.x + ',' + miner.pos.y);
    assert.ok(upgrader.pos.getRangeTo(w.room.controller) <= 3);
});
test('one shut in waits where nobody outside can hit it, not on a rampart', () => {
    const w = world(), c = w.worker('mule', 7, 32);
    w.enemy(...HOP);
    c.memory.pent = w.g.Game.time;
    for (let t = 0; t < 12; t++) w.tick([null]);
    assert.ok(!w.exposed(c.pos) && !w.barrier.has(c.pos.x * 50 + c.pos.y), 'at ' + c.pos.x + ',' + c.pos.y);
});
test('caught outside: in behind the nearest walls, the controller\'s pocket from its south, the base from the way there', () => {
    const w = world(), miner = w.worker('miner', 15, 46, { mineSource: 'src2' }), hauler = w.worker('upSupplier', 6, 35, { linkTarget: 'link13,40' });
    w.enemy(...HOP);
    const jobs = [{ pos: w.source.pos, range: 1 }, { pos: new Pos(13, 40), range: 1 }];
    // (The source is 14 tiles from 2,39: he comes nearer.)
    w.enemy(6, 43);
    for (let t = 0; t < 12; t++) w.tick(jobs);
    assert.equal(w.outside(miner.pos), false, 'miner at ' + miner.pos.x + ',' + miner.pos.y);
    assert.ok(miner.pos.y >= 36, 'in the pocket by the controller');
    assert.equal(w.outside(hauler.pos), false, 'hauler at ' + hauler.pos.x + ',' + hauler.pos.y);
    assert.ok(hauler.pos.y <= 33, 'back in the base');
});
test('attackers nowhere near the way, no attack, or safe mode: nobody is held', () => {
    for (const change of [w => w.enemy(45, 20), w => { w.enemy(...HOP); w.g.Memory.roomsUnderAttack = []; }, w => { w.enemy(...HOP); w.room.controller.safeMode = 100; }, () => {}]) {
        const w = world(), c = w.worker('miner', 9, 28, { mineSource: 'src2' });
        change(w);
        for (let t = 0; t < 60; t++) w.tick([{ pos: w.source.pos, range: 1 }]);
        assert.ok(c.pos.getRangeTo(w.source) <= 1);
        assert.equal(w.shelter.cutOff(w.room, w.source.pos, 1), false);
    }
});
test('no spawning for jobs cut off; repairers keep to the walls they get to from inside', () => {
    const w = world(), c = w.worker('repair', 9, 30), penned = w.worker('repair', 13, 38);
    w.enemy(...HOP);
    assert.equal(w.shelter.cutOff(w.room, w.source.pos, 1), true);
    assert.equal(w.shelter.cutOff(w.room, w.room.controller.pos, 3), true);
    assert.equal(w.shelter.cutOff(w.room, new Pos(13, 28), 1), false, 'the hub link inside');
    const south = w.at('rampart', 13, 39), gate = w.at('rampart', 7, 33);
    south.hits = 1000; gate.hits = 2000;
    assert.deepEqual([w.shelter.reaches(c, south), w.shelter.reaches(c, gate)], [false, true]);
    assert.deepEqual([w.shelter.reaches(penned, south), w.shelter.reaches(penned, gate)], [true, false]);
    assert.equal(w.shelter.wallFor(c).id, gate.id);
    assert.equal(w.shelter.wallFor(penned).id, south.id);
    // Fighters are no concern of this.
    const d = w.worker('defender', 6, 35);
    assert.equal(w.shelter.step(d), false);
});
test('the controller about to lose its level: upgraders go whatever is out there, others stay', () => {
    const w = world(), up = w.worker('upgrader', 6, 32), miner = w.worker('miner', 7, 32, { mineSource: 'src2' });
    w.enemy(...HOP);
    w.room.controller.ticksToDowngrade = 100;
    for (let t = 0; t < 8; t++) w.tick([{ pos: w.room.controller.pos, range: 3 }, { pos: w.source.pos, range: 1 }]);
    assert.equal(w.outside(up.pos), true);
    assert.equal(w.outside(miner.pos), false);
});
test('W1N6 at 9787364: the pocket\'s entrance crowded, the miner waits its turn there and gets in, not off to the base; all of them do', () => {
    const w = world(), miner = w.worker('miner', 15, 46, { mineSource: 'src2' });
    const crew = [w.worker('repair', 14, 42), w.worker('upgrader', 12, 41), w.worker('upSupplier', 13, 41, { linkTarget: 'link13,40' }), w.worker('builder', 14, 46)];
    const jobs = [{ pos: w.source.pos, range: 1 }, null, { pos: w.room.controller.pos, range: 3 }, { pos: w.room.storage.pos, range: 1 }, null];
    let x = 27;
    const him = w.enemy(x, 48);
    for (let t = 0; t < 20; t++) { him.pos = new Pos(Math.max(17, x--), 48); w.tick(jobs); }
    for (const c of [miner].concat(crew)) assert.ok(!w.outside(c.pos) && c.pos.y >= 36, c.memory.priority + ' at ' + c.pos.x + ',' + c.pos.y);
});
test('one whose job is in reach from inside doesn\'t step out for its other errands while they are about', () => {
    const w = world(), c = w.worker('upSupplier', 13, 39, { linkTarget: 'link13,40' });
    w.enemy(8, 44);
    for (let t = 0; t < 70; t++) { w.tick([{ pos: w.room.storage.pos, range: 1 }]); assert.equal(w.outside(c.pos), false, 'tick ' + t + ' at ' + c.pos.x + ',' + c.pos.y); }
});

// W1N6 at 9790036: rangers by the base's south wall on the rampart at 7,33; the least-hit one is 13,39, in the controller's walled
// pocket behind rock. The repairer paced from 10,32 to 9,33 with a full load for 300 ticks, bound for a tile in there.
function siege(role, start) {
    const w = world(), g = w.g, parts = (type, n) => Array.from({ length: n }, () => ({ type, hits: 100 })), done = [], walks = [];
    Object.assign(g, { EVENT_ATTACK: 1, RESOURCE_ENERGY: 'energy' });
    for (const s of w.room.find(g.FIND_STRUCTURES)) if (s.structureType === g.STRUCTURE_RAMPART) s.hits = 9.5e6;
    w.at('rampart', 13, 39).hits = 8.31e6;
    w.at('rampart', 7, 33).hits = 8.7e6;
    for (const [x, y] of [[5, 36], [4, 36]]) w.enemy(x, y).body = parts('ranged_attack', 30);
    w.room.storage.store = { energy: 400000 };       // (short of it, only walls under fire are repaired: creep.repair.saving)
    g.Memory.repairTarget = { W1N6: 'rampart13,39' };
    g.Memory.labList = { W1N6: [] };
    const c = w.worker('repair', start[0], start[1], { hasBoosted: true });
    Object.assign(c, { ticksToLive: 900, carryCapacity: 850, carry: { energy: 843 }, hits: 5000, hitsMax: 5000, body: parts('work', 16).concat(parts('carry', 17), parts('move', 17)),
        store: { energy: 843, getUsedCapacity: () => 843, getFreeCapacity: () => 0 }, getActiveBodyparts: t => ({ work: 16, carry: 17, move: 17 }[t] || 0), say() {},
        repair: s => { if (c.pos.getRangeTo(s) > 3) return g.ERR_NOT_IN_RANGE; done.push(s.id); return 0; },
        move: () => 0, travelTo: d => { walks.push(d.pos || d); return 0; } });
    const run = () => (role === 'creep.repair' ? w.h.load(role).run(c) : w.h.load(role).run(c, 25));
    return { w, g, c, run, done, walks };
}
test('W1N6: a repairer never sets off for a wall in the other pocket: the one being hit, else one it can get to', () => {
    for (const role of ['creep.repair', 'creep.workV2']) for (const listed of [true, false]) for (const fire of [true, false]) {
        const s = siege(role, [9, 30]), what = role + (listed ? '' : ', not listed') + (fire ? ', under fire' : '');
        if (!listed) s.g.Memory.roomsUnderAttack = [];
        if (fire) s.w.room.getEventLog = () => [{ event: 1, objectId: 'h0', data: { targetId: 'rampart7,33', damage: 2300 } }];
        s.c.memory.structureTarget = 'rampart13,39';
        s.run();
        s.g.Game.time++;
        s.run();
        assert.ok(s.done.length && s.done.every(id => id === 'rampart7,33'), what + ': ' + s.done);
        assert.ok(s.walks.every(p => p.y <= 33), what + ': walks to ' + s.walks.map(p => p.x + ',' + p.y));
    }
});
test('W1N6: one shut in the controller\'s pocket mends the walls there, and what it can\'t reach is no matter to the one in the base', () => {
    const s = siege('creep.repair', [13, 38]);
    s.w.room.getEventLog = () => [{ event: 1, objectId: 'h0', data: { targetId: 'rampart7,33', damage: 2300 } }];
    s.run();
    assert.deepEqual(s.done, ['rampart13,39']);
});
