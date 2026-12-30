// shardX W1N6, 2026-12-28 (from 9778741): two teams of Atanner's (T3 ATTACK, RANGED_ATTACK and HEAL each) at the south ramparts of
// an RCL7 room of ours, held off by one unboosted defender while the plan said two would do.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { harness } = require('./harness');

const D = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'defense-W1N6.json'), 'utf8'));
const TYPE = { rampart: 'STRUCTURE_RAMPART', constructedWall: 'STRUCTURE_WALL', road: 'STRUCTURE_ROAD', tower: 'STRUCTURE_TOWER', container: 'STRUCTURE_CONTAINER', controller: 'STRUCTURE_CONTROLLER', spawn: 'STRUCTURE_SPAWN' };
const parts = list => [].concat(...list.map(([type, n, boost]) => Array.from({ length: n }, () => ({ type, boost, hits: 100 }))));
const HEALER = [['tough', 10, 'XGHO2'], ['heal', 30, 'XLHO2'], ['move', 10, 'XZHO2']], AXE = [['tough', 13, 'XGHO2'], ['attack', 27, 'XUH2O'], ['move', 10, 'XZHO2']], BOW = [['tough', 10, 'XGHO2'], ['ranged_attack', 30, 'XKHO2'], ['move', 10, 'XZHO2']];
const HIS = [[HEALER, 6, 35], [AXE, 5, 36], [BOW, 5, 37], [HEALER, 7, 34], [AXE, 8, 34], [BOW, 4, 37]];

function world({ his = HIS, defenders = [[9, 33]], stock = 4420, wall = 9.12e6, plain = false } = {}) {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    Object.assign(g, { EVENT_ATTACK: 1, EVENT_OBJECT_DESTROYED: 2, LAB_BOOST_MINERAL: 30, RESOURCE_ENERGY: 'energy', TERRAIN_MASK_SWAMP: 2,
        BOOSTS: { attack: { XUH2O: { attack: 4 } }, ranged_attack: { XKHO2: { rangedAttack: 4 }, [g.RESOURCE_CATALYZED_KEANIUM_ALKALIDE]: { rangedAttack: 4 } }, heal: { XLHO2: { heal: 4, rangedHeal: 4 } }, move: { XZHO2: { fatigue: 4 } }, tough: { XGHO2: { damage: 0.3 } } } });
    const pos = (x, y) => ({ x, y, roomName: 'W1N6', getRangeTo(a, b) { const o = typeof a === 'number' ? { x: a, y: b } : a.pos || a; return Math.max(Math.abs(o.x - x), Math.abs(o.y - y)); }, lookFor: () => [],
        inRangeTo(o, r) { return this.getRangeTo(o) <= r; }, findInRange: () => [] });
    const structures = D.structures.map((s, i) => ({ id: s.t + s.x + ',' + s.y, structureType: TYPE[s.t] ? g[TYPE[s.t]] : s.t, my: s.t !== 'road' && s.t !== 'container' && s.t !== 'constructedWall', pos: pos(s.x, s.y), hits: s.h || 1000, store: { energy: 950 } }));
    const hit = structures.find(s => s.structureType === g.STRUCTURE_RAMPART && s.pos.x === 7 && s.pos.y === 33);
    hit.hits = wall;
    const theirs = his.map(([body, x, y], i) => ({ id: 'h' + i, owner: { username: 'Atanner' }, pos: pos(x, y), hits: 5000, hitsMax: 5000, body: parts(plain ? body.map(([t, n]) => [t, n]) : body), getActiveBodyparts: () => 1 }));
    const ours = defenders.map(([x, y], i) => ({ id: 'd' + i, name: 'd' + i, my: true, pos: pos(x, y), hits: 4800, hitsMax: 4800, fatigue: 0, memory: { priority: 'defender', homeRoom: 'W1N6' }, body: parts([['ranged_attack', 32], ['move', 16]]) }));
    const terrain = { get: (x, y) => +D.terrain[y * 50 + x] };
    const room = { name: 'W1N6', controller: { my: true, level: 7, pos: pos(10, 38) }, storage: { store: { energy: 170000, [g.RESOURCE_CATALYZED_KEANIUM_ALKALIDE]: stock } }, getTerrain: () => terrain,
        getEventLog: () => [{ event: 1, objectId: 'h4', data: { targetId: hit.id, damage: 3240 } }],
        find: (type, o) => {
            const list = type === g.FIND_STRUCTURES ? structures : type === g.FIND_MY_STRUCTURES ? structures.filter(s => s.my) : type === g.FIND_HOSTILE_CREEPS ? theirs : type === g.FIND_MY_CREEPS ? ours : type === g.FIND_CREEPS ? theirs.concat(ours) : [];
            const f = o && o.filter;
            return !f ? list.slice() : list.filter(typeof f === 'function' ? f : s => Object.keys(f).every(k => s[k] === f[k]));
        } };
    g.Game.map = { getRoomTerrain: () => terrain, describeExits: () => ({}) };
    g.Game.rooms.W1N6 = room;
    g.Game.time = 9779126;
    g.Game.getObjectById = id => structures.concat(theirs, ours).find(s => s.id === id) || null;
    g.Memory.roomsUnderAttack = ['W1N6'];
    g.Memory.towerPickedTarget = {};
    g.Memory.defenseWatch = { W1N6: { first: 9778741, last: 9779126, entries: 5, present: 288, border: 13, deep: true, siege: true } };
    return { h, g, room, ours, theirs, gate: h.load('defense.boostGate'), staffing: h.load('defense.staffing') };
}

test('a T3 force that could be through a 9M rampart within a creep\'s life: boosts are released, and defenders enough to beat it wanted', () => {
    const { g, room, gate, staffing } = world();
    assert.equal(gate.open(room), true);
    assert.match(g.Memory.boostGate.W1N6.why, /4 boosted attackers, 8880 a tick .* 7,33/);
    const p = staffing.plan(room, 320);
    assert.equal(staffing.needed(room, 320), 4);
    assert.ok(p.parts > 60 && p.parts <= 4 * 32, p.parts + ' boosted parts');
    // Without the boosts on hand it still holds with two.
    const poor = world({ stock: 0 });
    assert.equal(poor.staffing.needed(poor.room, 320), 2);
});
test('unboosted attackers, or a rampart that outlasts them: no boosts yet', () => {
    for (const opts of [{ plain: true }, { wall: 60e6 }]) {
        const { room, gate, g } = world(opts);
        assert.equal(gate.open(room), false, JSON.stringify(opts) + ' ' + JSON.stringify(g.Memory.boostGate));
    }
    // Far from the walls being hit: not counted.
    const { room, gate } = world({ his: [HIS[4], [AXE, 30, 5], [BOW, 31, 5], [BOW, 32, 5]] });
    assert.equal(gate.open(room), false);
});
test('the defender beside the attacker steps over beside both it and its healer; a second one takes the next best, neither leaves the ramparts', () => {
    const at = w => {
        const combat = w.h.load('creep.combat'), intel = w.h.load('combat.intel').roomIntel(w.room), posts = combat.rampartPosts(w.room);
        return w.ours.map(c => combat.choosePost(c, w.room, posts, intel, w.theirs[4]));
    };
    const beside = t => [[7, 34], [8, 34]].filter(([x, y]) => Math.max(Math.abs(t.x - x), Math.abs(t.y - y)) <= 1).length;
    const [one] = at(world());
    assert.equal(beside(one), 2, 'at ' + one.x + ',' + one.y);
    const two = at(world({ defenders: [[9, 33], [11, 31]] }));
    assert.ok(two.every(t => !t.open) && two.filter(t => beside(t) === 2).length === 2, JSON.stringify(two));
    // Already there: it stays.
    const [stay] = at(world({ defenders: [[8, 33]] }));
    assert.deepEqual([stay.x, stay.y], [8, 33]);
});
