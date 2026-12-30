// Terminal nodes beside an RCL8 room under attack (system.nodeDefense), on shardX W1N9 as it was at 9837476 (2026-12-30): two of
// Atanner's creeps (25 ATTACK, 25 MOVE) at 3,2 and 4,2 beside the ruin of W1N8's node at 2,3, the other three nodes growing back
// with nobody there, and his squad in W1N9 round 31,15.
const test = require('node:test');
const assert = require('node:assert/strict');
const { harness, plain } = require('./harness');

const HOME = 'W1N9', FOUR = { W1N10: 1, W0N9: 3, W1N8: 5, W2N9: 7 };
const body = (...list) => [].concat(...list.map(([type, n, boost]) => Array.from({ length: n }, () => ({ type, boost, hits: 100 }))));
const STRIKER = () => body(['attack', 25], ['move', 25]);
const cheb = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
function world({ walks = {}, helpers = ['W1N6'], shut = false } = {}) {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    class Pos { constructor(x, y, roomName) { Object.assign(this, { x, y, roomName }); } getRangeTo(o) { return cheb(this, o.pos || o); } inRangeTo(o, r) { return this.getRangeTo(o) <= r; } }
    Object.assign(g, { RoomPosition: Pos, PathFinder: { CostMatrix: class { get() { return 0; } set() {} clone() { return this; } }, search: () => ({ path: [], incomplete: shut }) }, RESOURCE_ENERGY: 'energy',
        RESOURCE_CATALYZED_GHODIUM_ALKALIDE: 'XGHO2', RESOURCE_CATALYZED_KEANIUM_ALKALIDE: 'XKHO2', RESOURCE_CATALYZED_ZYNTHIUM_ALKALIDE: 'XZHO2', RESOURCE_CATALYZED_LEMERGIUM_ALKALIDE: 'XLHO2',
        BOOSTS: { ranged_attack: { XKHO2: { rangedAttack: 4, rangedMassAttack: 4 } }, heal: { XLHO2: { heal: 4, rangedHeal: 4 } }, move: { XZHO2: { fatigue: 4 } }, tough: { XGHO2: { damage: 0.3 } } } });
    const xy = name => { const m = /^([WE])(\d+)N(\d+)$/.exec(name); return [m[1] === 'W' ? -1 - m[2] : +m[2], -m[3]]; };
    g.Game.map = { describeExits: () => Object.fromEntries(Object.entries(FOUR).map(([r, d]) => [d, r])), getRoomTerrain: () => ({ get: () => 0 }), getRoomStatus: () => ({ status: 'normal' }),
        getRoomLinearDistance: (a, b) => Math.max(Math.abs(xy(a)[0] - xy(b)[0]), Math.abs(xy(a)[1] - xy(b)[1])), findRoute: (a, b) => [{ room: b }] };
    Object.assign(g.Memory, { roomsUnderAttack: [HOME], whiteList: [], observerList: { [HOME]: ['obs'] } });
    g.Game.time = 9837477;
    const sights = {};
    const room = (name, o = {}) => ({ name, controller: { my: !!o.my, level: o.level, owner: o.my ? { username: 'Me' } : undefined }, energyCapacityAvailable: o.cap || 0, storage: o.my ? { store: { energy: o.energy === undefined ? 200000 : o.energy } } : undefined,
        getTerrain: () => ({ get: () => 0 }), find: (type, opt) => {
            const s = sights[name] || {}, list = type === 'FIND_HOSTILE_CREEPS' ? s.foes || [] : type === 'FIND_STRUCTURES' ? (s.node ? [s.node] : []) : type === 'FIND_MY_STRUCTURES' && name === HOME ? [{ structureType: 'STRUCTURE_FACTORY' }] : type === 'FIND_RUINS' ? (s.ruin ? [s.ruin] : []) : [];
            return opt && typeof opt.filter === 'function' ? list.filter(opt.filter) : list;
        } });
    const foe = (id, x, y, name, b = STRIKER()) => ({ id, name: id, owner: { username: 'Atanner' }, pos: new Pos(x, y, name), body: b, hits: 5000, hitsMax: 5000, getActiveBodyparts: t => b.filter(p => p.type === t).length });
    const node = (x, y, hits, active, name) => ({ structureType: 'STRUCTURE_TERMINAL_NODE', pos: new Pos(x, y, name), hits, isActive: () => active });
    const ruin = (x, y, name) => ({ pos: new Pos(x, y, name), structure: { structureType: 'STRUCTURE_TERMINAL_NODE' } });
    g.Game.rooms[HOME] = room(HOME, { my: true, level: 8, cap: 12900, energy: 21509 });
    g.Game.rooms[HOME].storage.store[g.RESOURCE_BATTERY] = 33000;
    for (const n of helpers) g.Game.rooms[n] = room(n, { my: true, level: 7, cap: 5600 });
    for (const n of [HOME].concat(helpers)) g.Game.spawns['S' + n] = { room: g.Game.rooms[n], pos: new Pos(16, 9, n) };
    sights[HOME] = { foes: [foe('sq', 31, 15, HOME, body(['tough', 10, 'XGHO2'], ['ranged_attack', 30, 'XKHO2'], ['move', 10, 'XZHO2']))] };
    h.load('system.autoAttack').walk = (from, goal) => { const d = walks[from.roomName + '>' + goal.pos.roomName]; return d === undefined ? 60 : d; };
    const D = h.load('system.nodeDefense');
    // One look at a room (the observer's: in sight for a tick).
    const see = (name, sight) => { sights[name] = sight; g.Game.rooms[name] = room(name); };
    const step = (n = 1) => { for (let i = 0; i < n; i++) { D.run(); g.Game.time++; for (const r in FOUR) delete g.Game.rooms[r]; } };
    const real = () => {
        see('W1N8', { ruin: ruin(2, 3, 'W1N8'), foes: [foe('a', 3, 2, 'W1N8'), foe('b', 4, 2, 'W1N8')] });
        see('W1N10', { node: node(12, 5, 34400, false, 'W1N10') });
        see('W0N9', { node: node(17, 33, 177600, false, 'W0N9') });
        see('W2N9', { node: node(36, 38, 158000, false, 'W2N9') });
    };
    const spawnAll = () => {
        const out = [];
        for (let i = 0; i < 20; i++) {
            let any = false;
            for (const n of [HOME].concat(helpers)) {
                const req = D.spawnOrder(n);
                if (!req) continue;
                any = true; D.spawned(req); out.push(n);
                g.Game.creeps[req.name + i] = { name: req.name + i, memory: plain(req.memory), body: req.body.map(type => ({ type, hits: 100 })), spawning: true, pos: new Pos(16, 9, n), room: g.Game.rooms[n] };
            }
            g.Game.time++;
            if (!any) break;
        }
        return out;
    };
    return { h, g, D, see, step, real, foe, node, ruin, spawnAll, watch: () => g.Memory.nodeWatch && g.Memory.nodeWatch[HOME] };
}

test('under attack, the observer looks at the four rooms around in turn, on odd ticks only; never without an attack or below RCL8', () => {
    const w = world(), looked = [];
    w.step();
    for (let i = 0; i < 20; i++) {
        const r = w.D.observeRequest(HOME);
        if (r) { assert.equal(w.g.Game.time % 2, 1); looked.push(r); w.g.Game.time++; w.see(r, {}); w.step(); } else w.step();
    }
    assert.deepEqual(looked.slice(0, 4).sort(), Object.keys(FOUR).sort());
    for (const [change] of [[g => { g.Memory.roomsUnderAttack = []; }], [g => { g.Game.rooms[HOME].controller.level = 7; }], [g => { g.Memory.observerList = {}; }]]) {
        const q = world(); change(q.g); q.step(2);
        assert.equal(q.watch(), undefined);
    }
});

test('W1N9 at 9837476: the two at W1N8\'s ruin are attackers; the nearest room is guarded, by plain guards from W1N9 and W1N6', () => {
    const w = world({ walks: { 'W1N9>W1N8': 55, 'W1N9>W1N10': 90, 'W1N9>W0N9': 120, 'W1N9>W2N9': 80, 'W1N6>W1N8': 150 } });
    w.step(); w.real(); w.step(12);
    assert.equal(w.watch().rooms.W1N8.f.length, 2);
    assert.equal(w.watch().focus, 'W1N8');
    const p = w.D.planFor(w.watch(), HOME, 'W1N8');
    assert.deepEqual([p.key, p.n], ['plain', 3]);
    assert.deepEqual(plain(w.D.shares(HOME, w.watch())), { W1N9: 2, W1N6: 1 });
    const sent = w.spawnAll();
    assert.equal(sent.length, 3);
    assert.ok(sent.includes('W1N9') && sent.includes('W1N6'));
});

test('an active node being hit goes before a nearer one already down', () => {
    const w = world({ walks: { 'W1N9>W1N8': 55, 'W1N9>W0N9': 120 } });
    w.step(); w.real();
    w.see('W0N9', { node: w.node(17, 33, 1500000, true, 'W0N9'), foes: [w.foe('c', 18, 33, 'W0N9')] });
    w.step(12);
    assert.equal(w.watch().focus, 'W0N9');
});

test('shut in by the squad, the helpers send them all; without helpers, the room does', () => {
    const shut = world({ shut: true });
    shut.step(); shut.real(); shut.step(12);
    assert.deepEqual(Object.keys(shut.D.shares(HOME, shut.watch())), ['W1N6']);
    const alone = world({ helpers: [] });
    alone.step(); alone.real(); alone.step(12);
    assert.deepEqual(Object.keys(alone.D.shares(HOME, alone.watch())), [HOME]);
    // ...unless it is down to what its own defenders need, or has it all in batteries.
    alone.g.Game.rooms[HOME].storage.store.energy = 80;
    assert.deepEqual(Object.keys(alone.D.shares(HOME, alone.watch())), []);
    alone.g.Game.rooms[HOME].storage.store.energy = 21509;
    alone.g.Game.rooms[HOME].storage.store[alone.g.RESOURCE_BATTERY] = 0;
    assert.deepEqual(Object.keys(alone.D.shares(HOME, alone.watch())), []);
});

test('nobody at a node, or a creep passing a sound one: no guards. The watch ends after the attack, and the guards go home', () => {
    const w = world();
    w.step();
    w.see('W1N8', { node: w.node(2, 3, 2000000, true, 'W1N8'), foes: [w.foe('a', 3, 2, 'W1N8')] });
    w.see('W0N9', { node: w.node(17, 33, 1000, false, 'W0N9'), foes: [w.foe('b', 40, 5, 'W0N9')] });
    w.step(12);
    assert.equal(w.watch().focus, undefined);
    w.real(); w.step(12);
    assert.ok(w.D.jobOf({ memory: { nodeHome: HOME } }));
    w.g.Memory.roomsUnderAttack = [];
    w.g.Game.time += w.D.LINGER + 1;
    w.step();
    assert.equal(w.watch(), undefined);
    assert.equal(w.D.jobOf({ memory: { nodeHome: HOME } }), null);
});

test('a room where four guards were killed is left alone and another taken', () => {
    const w = world({ walks: { 'W1N9>W1N8': 55, 'W1N9>W2N9': 80 } });
    w.step(); w.real(); w.step(12);
    w.watch().lost = [1, 2, 3, 4].map(() => [w.g.Game.time, 'W1N8']);
    w.step(6);
    assert.notEqual(w.watch().focus, 'W1N8');
    assert.ok(w.watch().focus);
});

test('against a T3 squad no plain guards are sent: a boosted team, or nobody', () => {
    const w = world();
    const p = w.D.plan([[['tough', 'XGHO2', 10], ['ranged_attack', 'XKHO2', 30], ['move', 'XZHO2', 10]]], 12900);
    assert.ok(p === null || p.t3);
});
