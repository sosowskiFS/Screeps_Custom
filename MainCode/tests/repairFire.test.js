const test = require('node:test');
const assert = require('node:assert/strict');
const { harness, plain } = require('./harness');

// Two ramparts of ours being shot (from the event log): the north one 2,800 a tick at 820k, the south one
// 400 a tick at 50k.
function setup() {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    g.EVENT_ATTACK = 1;
    g.RESOURCE_ENERGY = 'energy';
    const pos = (x, y) => ({ x, y, roomName: 'R', getRangeTo: o => Math.max(Math.abs((o.pos || o).x - x), Math.abs((o.pos || o).y - y)) });
    const north = { id: 'north', structureType: g.STRUCTURE_RAMPART, my: true, hits: 820000, pos: pos(20, 10) };
    const south = { id: 'south', structureType: g.STRUCTURE_RAMPART, my: true, hits: 50000, pos: pos(20, 30) };
    const far = { id: 'far', structureType: g.STRUCTURE_RAMPART, my: true, hits: 5000, pos: pos(45, 45) };   // weakest, not hit
    const structures = [north, south, far];
    let log = [];
    const creeps = [];
    const room = { name: 'R', controller: { my: true, level: 7 }, getEventLog: () => log,
        find: type => (type === g.FIND_STRUCTURES ? structures : type === g.FIND_MY_CREEPS ? creeps : []) };
    g.Game.rooms.R = room;
    g.Game.getObjectById = id => structures.find(s => s.id === id) || null;
    const fire = (entries) => { log = entries.map(([target, damage]) => ({ event: g.EVENT_ATTACK, objectId: 'foe', data: { targetId: target, damage } })); };
    return { h, g, room, north, south, far, fire, creeps, pos, intel: h.load('combat.intel') };
}

test('barriers under fire: soonest to fall first (hits / the damage it takes a tick), fading once the fire stops', () => {
    const s = setup();
    s.g.Game.time = 100;
    s.fire([['north', 2800], ['south', 400]]);
    const list = s.intel.barriersUnderFire(s.room);
    assert.deepEqual(plain(list.map(b => [b.id, Math.round(b.ttb)])), [['south', 125], ['north', 293]]);
    assert.ok(!list.some(b => b.id === 'far'), 'the weakest is not under fire');
    s.fire([]);
    s.g.Game.time = 130;
    assert.ok(s.intel.barriersUnderFire(s.room).every(b => b.ttb > 100000), 'faded: nowhere near breaking');
    s.g.Game.time = 160;
    assert.equal(s.intel.barriersUnderFire(s.room).length, 0, 'gone');
});

test('a repairer under attack goes to the barrier falling soonest, and keeps one within 1.5x of it', () => {
    const s = setup();
    const repair = s.h.load('creep.repair');
    s.g.Memory.roomsUnderAttack = ['R'];
    s.g.Game.time = 200;
    s.fire([['north', 2800], ['south', 400]]);
    const creep = { room: s.room, memory: { structureTarget: 'far' } };
    assert.equal(repair.fireTarget(creep), 'south', 'off the least-hit one to the one about to break');
    creep.memory.structureTarget = 'north';
    assert.equal(repair.fireTarget(creep), 'south', '293 ticks is more than 1.5 x 125');
    s.south.hits = 80000;   // 200 ticks: within 1.5 x of... north is now the one to compare
    s.g.Game.time++;
    s.fire([['north', 2800], ['south', 400]]);
    assert.equal(repair.fireTarget(creep), null, 'north (293) within 1.5 x of south (200): stays');
    s.g.Memory.roomsUnderAttack = [];
    creep.memory.structureTarget = 'far';
    assert.equal(repair.fireTarget(creep), null, 'not under attack: the room target as before');
});

test('a barrier under real fire comes first however far from breaking; a stray hit does not', () => {
    const s = setup();
    const repair = s.h.load('creep.repair');
    s.g.Memory.roomsUnderAttack = ['R'];
    s.g.Game.time = 300;
    s.north.hits = 9000000;     // W1N6: 3,900 ticks off at 2,300 a tick, with an untouched one a little lower
    s.fire([['north', 2300]]);
    assert.equal(repair.fireTarget({ room: s.room, memory: { structureTarget: 'far' } }), 'north');
    const t = setup();
    t.g.Memory.roomsUnderAttack = ['R'];
    t.g.Game.time = 300;
    t.north.hits = 9000000;
    t.fire([['north', 30]]);
    assert.equal(t.h.load('creep.repair').fireTarget({ room: t.room, memory: {} }), null);
});

test('a tower holding fire mends the barrier under fire: urgent, or alone; never below its burst reserve or from far off', () => {
    const s = setup();
    const towerOp = s.h.load('tower.Operate');
    s.g.Game.time = 400;
    const tower = { pos: s.pos(20, 15), store: { energy: 900 } };   // 5 from north, 15 from south
    let repairers = [{ memory: { priority: 'repair' } }];
    const tick = () => { s.g.Game.time++; s.h.load('runtime.cache').current().roomCreeps = { R: repairers }; };
    tick();
    s.fire([['north', 2800], ['south', 400]]);
    // South: 125 ticks, urgent, but 15 tiles off (efficiency 0.5: allowed).
    assert.equal(towerOp.fireRepair(tower, s.room), s.south);
    s.south.hits = 400000;   // 1,000 ticks: not urgent with a repairer in the room; north 293: urgent and close
    tick();
    s.fire([['north', 2800], ['south', 400]]);
    assert.equal(towerOp.fireRepair(tower, s.room), s.north);
    s.north.hits = 2000000;   // 714 ticks; south 1,000: neither urgent, a repairer on it
    tick();
    s.fire([['north', 2800], ['south', 400]]);
    assert.equal(towerOp.fireRepair(tower, s.room), null);
    repairers = [];
    tick();
    s.fire([['north', 2800], ['south', 400]]);
    assert.equal(towerOp.fireRepair(tower, s.room), s.north, 'no repairer: within 1,500 ticks');
    tower.store.energy = 400;
    assert.equal(towerOp.fireRepair(tower, s.room), null, 'the burst reserve first');
    tower.store.energy = 900;
    tower.pos = s.pos(45, 30);    // 25 from north, 25 from south: a quarter of the hits for the energy
    assert.equal(towerOp.fireRepair(tower, s.room), null);
});

// The rampart over the upgrade miner's link stands out in the open: shot at or broken, it is no breach of the base.
test('fire on a miner link\'s rampart off the ring opens no boosts, counts as no breach, and comes after the walls for repairs', () => {
    const s = setup(), { g, h, intel, room } = s;
    h.load('base.builder').outlying = (r, tile) => tile === 45 * 50 + 45;     // 'far'
    g.Memory.roomsUnderAttack = ['R'];
    const gate = h.load('defense.boostGate');
    g.EVENT_OBJECT_DESTROYED = 2;
    g.Game.time = 500;
    s.fire([['far', 2000]]);
    assert.deepEqual(plain(intel.barriersUnderFire(room).map(b => [b.id, b.out])), [['far', 1]]);
    assert.equal(intel.wallsUnderFire(room).length, 0);
    assert.equal(gate.reason(room), null, '3 ticks to fall, and no reason to boost');
    const creep = { room, memory: { structureTarget: 'north' } }, repair = h.load('creep.repair');
    assert.equal(repair.fireTarget(creep), 'far', 'nothing else under fire: it is mended');
    // Broken.
    g.Game.time = 501;
    room.getEventLog = () => [{ event: 2, objectId: 'far', data: { type: 'rampart' } }];
    assert.equal(intel.barrierBreachedAt(room), 0);
    // A wall beside it under fire as well: that first; and one of those broken is a breach.
    g.Game.time = 600;
    room.getEventLog = () => [['far', 2000], ['south', 400]].map(([targetId, damage]) => ({ event: g.EVENT_ATTACK, objectId: 'foe', data: { targetId, damage } }));
    assert.equal(repair.fireTarget({ room, memory: { structureTarget: 'north' } }), 'south');
    assert.match(gate.reason(room), /20,30/);
    g.Game.time = 601;
    room.getEventLog = () => [{ event: 2, objectId: 'south', data: { type: 'rampart' } }];
    assert.equal(intel.barrierBreachedAt(room), 601);
});
