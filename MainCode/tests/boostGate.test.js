const test = require('node:test');
const assert = require('node:assert/strict');
const { harness } = require('./harness');

// Room R under attack: a 10M rampart at 20,10 and a 400k one at 20,30, hit from the event log.
function setup() {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    g.EVENT_ATTACK = 1;
    g.EVENT_OBJECT_DESTROYED = 2;
    const pos = (x, y) => ({ x, y, roomName: 'R' });
    const north = { id: 'north', structureType: g.STRUCTURE_RAMPART, my: true, hits: 10000000, pos: pos(20, 10) };
    const south = { id: 'south', structureType: g.STRUCTURE_RAMPART, my: true, hits: 400000, pos: pos(20, 30) };
    const structures = [north, south];
    let log = [];
    const room = { name: 'R', controller: { my: true, level: 8 }, getEventLog: () => log,
        find: type => (type === g.FIND_STRUCTURES ? structures : []) };
    g.Game.rooms.R = room;
    g.Game.getObjectById = id => structures.find(s => s.id === id) || null;
    g.Game.time = 1000;
    g.Memory.roomsUnderAttack = ['R'];
    g.Memory.defenseWatch = { R: { first: 990, last: 1000, entries: 1, present: 10, border: 0 } };
    const fire = entries => { log = entries.map(([target, damage]) => ({ event: g.EVENT_ATTACK, objectId: 'foe', data: { targetId: target, damage } })); };
    const tick = (entries = []) => { g.Game.time++; fire(entries); };
    return { h, g, room, north, south, structures, fire, tick, setLog: l => { log = l; }, gate: h.load('defense.boostGate') };
}

test('an attack just begun on strong ramparts: no boosts', () => {
    const s = setup();
    s.fire([['north', 2800], ['south', 400]]);         // 3,571 and 1,000 ticks to fall
    assert.equal(s.gate.open(s.room), false);
    assert.equal(s.g.Memory.boostGate, undefined);
});

test('boosts once the attack has gone on 1,500 ticks, and they stay until the room is quiet', () => {
    const s = setup();
    s.g.Memory.defenseWatch.R.first = 1001 - s.gate.LONG_ATTACK;
    s.tick();
    assert.equal(s.gate.open(s.room), true);
    assert.match(s.g.Memory.boostGate.R.why, /attack 1500 ticks/);
    // A fresh incident record does not take them back mid-fight.
    s.g.Memory.defenseWatch.R.first = s.g.Game.time;
    s.tick();
    assert.equal(s.gate.open(s.room), true, 'latched');
    s.g.Memory.roomsUnderAttack = [];
    s.tick();
    assert.equal(s.gate.open(s.room), false, 'off the under-attack list: closed again');
    assert.equal(s.g.Memory.boostGate, undefined);
});

test('boosts for a rampart at critical hits, or one falling within 300 ticks', () => {
    const low = setup();
    low.south.hits = 90000;
    low.fire([['south', 50]]);                          // 1,800 ticks, but under 100k
    assert.equal(low.gate.open(low.room), true);
    assert.match(low.g.Memory.boostGate.R.why, /20,30 90000 hits/);
    const fast = setup();
    fast.fire([['south', 1500]]);                       // 400k at 1,500 a tick: 267 ticks
    assert.equal(fast.gate.open(fast.room), true);
});

test('boosts once a rampart under fire is destroyed', () => {
    const s = setup();
    s.fire([['south', 400]]);
    assert.equal(s.gate.open(s.room), false);
    // Next tick it falls: the destroyed event for a barrier they were hitting.
    s.g.Game.time++;
    s.structures.splice(s.structures.indexOf(s.south), 1);
    s.setLog([{ event: s.g.EVENT_OBJECT_DESTROYED, objectId: 'south', data: { type: s.g.STRUCTURE_RAMPART } }]);
    assert.equal(s.gate.open(s.room), true);
    assert.match(s.g.Memory.boostGate.R.why, /breach/);
});

test('something of ours destroyed that was not under fire is no breach', () => {
    const s = setup();
    s.setLog([{ event: s.g.EVENT_OBJECT_DESTROYED, objectId: 'old', data: { type: s.g.STRUCTURE_RAMPART } }]);
    assert.equal(s.gate.open(s.room), false);
});

test('Memory.settings.boostDefenders = "always": the old policy', () => {
    const s = setup();
    s.g.Memory.settings.boostDefenders = 'always';
    assert.equal(s.gate.open(s.room), true);
});
