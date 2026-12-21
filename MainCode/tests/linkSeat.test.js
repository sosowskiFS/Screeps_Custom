const test = require('node:test');
const assert = require('node:assert/strict');
const { harness, plain } = require('./harness');

// shardSeason E21S28: the upgrade link (22,33) in a pocket, its four open tiles (21-23,34 and 23,33) all
// held by parked upgraders with no energy; the loaded supplier and distributor waited outside for good.
const ROWS = {   // x 14..33, '.' open
    31: '####################', 32: '###########.........', 33: '#########......##...', 34: '###...........####..',
    35: '##.......#########..', 36: '##......###########.', 37: '#.....##############', 38: '.....###############',
};
const SEATS = [[21, 34], [22, 34], [23, 34], [23, 33]];
const DELTA = { 1: [0, -1], 2: [1, -1], 3: [1, 0], 4: [1, 1], 5: [0, 1], 6: [-1, 1], 7: [-1, 0], 8: [-1, -1] };

function world({ seats = SEATS, linkEnergy = 0 } = {}) {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    g.RESOURCE_ENERGY = 'energy';
    g.Game.time = 1001;
    const range = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
    const pos = (x, y) => ({ x, y, roomName: 'R', inRangeTo: (o, r) => range({ x, y }, o.pos || o) <= r, isNearTo: o => range({ x, y }, o.pos || o) <= 1,
        getRangeTo: o => range({ x, y }, o.pos || o), findInRange: () => [],
        getDirectionTo: o => { const t = o.pos || o; return +Object.keys(DELTA).find(d => DELTA[d][0] === Math.sign(t.x - x) && DELTA[d][1] === Math.sign(t.y - y)); } });
    const creeps = [], moves = {}, travels = [];
    const link = { id: 'up', structureType: g.STRUCTURE_LINK, my: true, pos: pos(22, 33), store: { energy: linkEnergy, getFreeCapacity: () => 800 - link.store.energy } };
    const room = {
        name: 'R', controller: { id: 'c', my: true, level: 5, pos: pos(24, 31) }, storage: { id: 'st', pos: pos(5, 27), store: { energy: 300000 } },
        getTerrain: () => ({ get: (x, y) => (ROWS[y] && ROWS[y][x - 14] === '.' ? 0 : 1) }),
        find: (t, o) => { const l = t === g.FIND_MY_CREEPS ? creeps : t === g.FIND_STRUCTURES || t === g.FIND_MY_STRUCTURES ? [link] : []; return o && o.filter ? l.filter(o.filter) : l.slice(); },
        lookForAt: (t, x, y) => creeps.filter(c => c.pos.x === x && c.pos.y === y),
    };
    g.Game.rooms.R = room;
    g.Game.getObjectById = id => ({ up: link, st: room.storage, c: room.controller })[id] || null;
    g.Memory.linkRoles = { R: { up: 'up', senders: [] } };
    const add = (name, x, y, priority, energy, memory = {}) => {
        const c = { name, id: name, my: true, room, fatigue: 0, ticksToLive: 1000, body: [], pos: pos(x, y), store: { energy }, carry: { energy },
            memory: Object.assign({ priority, hasBoosted: true, deathWarn: 1, homeRoom: 'R' }, memory),
            move: d => { moves[name] = d; return g.OK; }, travelTo: (t, o) => { travels.push([name, (t.pos || t).x, (t.pos || t).y, (o && o.range) || 0]); return g.OK; },
            say: () => {}, getActiveBodyparts: () => 0,
            transfer: (t, r) => {
                if (!c.pos.isNearTo(t)) return g.ERR_NOT_IN_RANGE;
                t.store.energy += c.store.energy; c.store.energy = c.carry.energy = 0; return g.OK;
            } };
        creeps.push(c);
        return c;
    };
    seats.forEach(([x, y], i) => add('u' + i, x, y, 'upgrader', 0, { onPoint: true, linkSource: 'up', workParts: 12 }));
    h.load('combat.tactics').unsafeFor = () => false;
    const tick = () => {   // the moves ordered, all at once
        for (const c of creeps) if (moves[c.name]) { const [dx, dy] = DELTA[moves[c.name]]; c.pos = pos(c.pos.x + dx, c.pos.y + dy); delete moves[c.name]; }
        g.Game.time++;
    };
    return { h, g, link, room, creeps, moves, travels, add, tick, seat: h.load('creep.linkSeat') };
}

test('every tile by the upgrade link held by upgraders: the loaded supplier trades places with one and unloads (E21S28)', () => {
    const w = world();
    const sup = w.add('s', 20, 34, 'upSupplier', 400, { linkTarget: 'up' });
    w.h.load('creep.upsupplier').run(sup);
    assert.deepEqual(w.moves, { u0: 7, s: 3 }, 'a swap with the upgrader at 21,34');
    w.tick();
    assert.deepEqual([sup.pos.x, sup.pos.y], [21, 34]);
    assert.deepEqual([w.creeps[0].pos.x, w.creeps[0].pos.y], [20, 34]);
    w.h.load('creep.upsupplier').run(sup);
    assert.equal(w.link.store.energy, 400, 'delivered');
    // The upgrader it displaced is no longer parked and goes back to the link.
    const u = w.creeps[0];
    u.withdraw = () => w.g.ERR_NOT_IN_RANGE;
    w.travels.length = 0;
    w.h.load('creep.upgrader').run(u);
    assert.equal(u.memory.onPoint, undefined);
    assert.deepEqual(w.travels, [['u0', 22, 33, 0]]);
});

test('the distributor, finishing its run to the upgrade link, gets in the same way', () => {
    const w = world();
    const d = w.add('d', 20, 35, 'distributor', 591, { upLink: 'up' });
    assert.equal(w.h.load('creep.distributor').upLinkTrip(d), true);
    assert.deepEqual(w.moves, { u0: 6, d: 2 });
    assert.equal(d.memory.upLink, 'up', 'the run goes on');
});

test('an upgrader is moved only when there is no other way: an open tile in reach, plain travel', () => {
    const w = world({ seats: [[22, 34], [23, 34], [23, 33]] });
    const sup = w.add('s', 20, 34, 'upSupplier', 400, { linkTarget: 'up' });
    assert.equal(w.seat.approach(sup, w.link), false);
    w.h.load('creep.upsupplier').run(sup);
    assert.deepEqual(w.moves, {});
    assert.deepEqual(w.travels, [['s', 22, 33, 0]]);
    // Open, but only past the held ones (23,33 from the west): that is no way in.
    const b = world({ seats: [[21, 34], [22, 34], [23, 34]] });
    const behind = b.add('s', 20, 34, 'upSupplier', 400);
    assert.equal(b.seat.approach(behind, b.link), true);
    assert.deepEqual(b.moves, { u0: 7, s: 3 });
});

test('far off it heads for a held tile; not beside it yet, or the upgrader tired: no swap', () => {
    const w = world();
    const far = w.add('s', 15, 38, 'upSupplier', 400);
    assert.equal(w.seat.approach(far, w.link), true);
    assert.deepEqual(w.travels, [['s', 21, 34, 1]], 'up to the one on the storage side');
    const near = w.add('n', 18, 34, 'upSupplier', 400);
    w.travels.length = 0;
    assert.equal(w.seat.approach(near, w.link), true);
    assert.deepEqual(w.travels, [['n', 21, 34, 1]]);
    const tired = w.add('t', 20, 34, 'upSupplier', 400);
    w.creeps[0].fatigue = 4;
    assert.equal(w.seat.approach(tired, w.link), true, 'waits beside it');
    assert.deepEqual(plain(w.moves), {});
});

test('nobody is moved for an empty creep, a full link or another link; a second delivery waits for the first', () => {
    const w = world();
    const empty = w.add('e', 20, 34, 'upSupplier', 0);
    assert.equal(w.seat.approach(empty, w.link), false);
    const s = w.add('s', 20, 35, 'upSupplier', 400);
    assert.equal(w.seat.approach(s, Object.assign({}, w.link, { id: 'other' })), false);
    w.link.store.energy = 800;
    assert.equal(w.seat.approach(s, w.link), false);
    assert.deepEqual(w.moves, {});
    // One delivering creep already in: its tile opens up next, no second upgrader is moved.
    const two = world({ seats: [[22, 34], [23, 34], [23, 33]] });
    two.add('first', 21, 34, 'distributor', 500);
    const second = two.add('s', 21, 35, 'upSupplier', 400);
    assert.equal(two.seat.approach(second, two.link), false);
    assert.deepEqual(two.moves, {});
});
