const test = require('node:test');
const assert = require('node:assert/strict');
const { harness } = require('./harness');

// shardX E23N31: builders and repairers on new ramparts stood in the base's roads; stuck traffic said
// their tile ("x;y") and waited, as builders never answered and repairers only every 5th tick.
function setup({ unsafe = false } = {}) {
    const tactics = { unsafeFor: () => unsafe, guardRepairs: () => false };
    const h = harness({ 'combat.tactics': tactics }), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    g.RESOURCE_ENERGY = 'energy';
    const range = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
    const others = [];
    const moves = [];
    const at = (x, y) => ({ x, y, roomName: 'R' });
    // The room lists our creeps (Traveler.askersFor indexes who asks for which tile, once a tick).
    const room = { name: 'R', find: type => (type === g.FIND_MY_CREEPS ? others : []) };
    const pos = Object.assign(at(10, 10), {
        getRangeTo: o => range(pos, o.pos || o), isNearTo: o => range(pos, o.pos || o) <= 1, lookFor: () => [],
        getDirectionTo: o => ({ '1,0': g.RIGHT, '-1,0': g.LEFT, '0,1': g.BOTTOM, '0,-1': g.TOP })[((o.pos || o).x - 10) + ',' + ((o.pos || o).y - 10)],
        findInRange: (type, r, opts) => (type === g.FIND_MY_CREEPS ? others : []).filter(c => range(pos, c.pos) <= r && (!opts || opts.filter(c))),
    });
    const creep = { id: 'w', name: 'w', my: true, room, pos, fatigue: 0, memory: {},
        move: d => { moves.push(d); return g.OK; }, say: () => {} };
    const asker = (x, y, saying, priority = 'mule') => {
        const c = { id: 'a' + others.length, name: 'a' + others.length, my: true, pos: at(x, y), saying, memory: { priority } };
        others.push(c);
        return c;
    };
    const { Traveler } = h.load('traveler');
    return { h, g, creep, room, moves, asker, Traveler, at };
}

test('a working creep swaps with traffic asking for its tile', () => {
    const s = setup();
    s.asker(11, 10, '10;10');
    assert.equal(s.Traveler.giveWay(s.creep, () => false), true, 'traffic is let past even out of reach of its work');
    assert.deepEqual(s.moves, [s.g.RIGHT], 'onto the asker\'s tile');
    assert.ok(s.Traveler.movedThisTick(s.creep), 'marked moved: nobody pushes it elsewhere this tick');
});

test('only a creep beside it asking for this very tile', () => {
    const s = setup();
    s.asker(11, 10, '10;11');   // wants another tile
    s.asker(9, 10, '💦');   // talking, not asking
    s.asker(13, 10, '10;10');   // asking from out of reach
    assert.equal(s.Traveler.giveWay(s.creep), false);
    assert.deepEqual(s.moves, []);
});

test('a fellow worker only when the swap keeps it in reach of its work', () => {
    const s = setup();
    s.asker(10, 11, '10;10', 'repair');
    assert.equal(s.Traveler.giveWay(s.creep, () => false), false, 'it would be out of reach: stays');
    assert.equal(s.Traveler.giveWay(s.creep, (x, y) => x === 10 && y === 11), true, 'still in reach: swaps');
    assert.deepEqual(s.moves, [s.g.BOTTOM]);
});

test('never onto a tile in an armed hostile\'s reach, and not when tired', () => {
    let s = setup({ unsafe: true });
    s.asker(11, 10, '10;10');
    assert.equal(s.Traveler.giveWay(s.creep), false);
    s = setup();
    s.asker(11, 10, '10;10');
    s.creep.fatigue = 2;
    assert.equal(s.Traveler.giveWay(s.creep), false);
});

test('a builder repairing a new rampart gives way and is not parked that tick; with nobody asking it is', () => {
    const s = setup();
    const rampart = { id: 'ramp', structureType: s.g.STRUCTURE_RAMPART, hits: 300, hitsMax: 1000000, pos: s.at(12, 12) };
    s.room.controller = { my: true, level: 8, ticksToDowngrade: 200000, pos: s.at(30, 30) };
    s.g.CONTROLLER_DOWNGRADE = { 8: 200000 };
    const roomFind = s.room.find;
    s.room.find = type => (type === s.g.FIND_STRUCTURES ? [rampart] : roomFind(type));
    s.creep.pos.findClosestByRange = (type, opts) => [rampart].filter(opts.filter)[0] || null;
    Object.assign(s.creep, { carryCapacity: 200, carry: { energy: 100 }, store: { energy: 100 },
        memory: { priority: 'builder', homeRoom: 'R', structureTarget: 'ramp' },
        build: () => s.g.ERR_INVALID_TARGET, repair: () => s.g.OK, travelTo: () => s.g.OK });
    s.g.Game.getObjectById = id => (id === 'ramp' ? rampart : null);
    const worker = s.h.load('creep.workV2');
    worker.run(s.creep, 25);
    assert.equal(s.creep.memory.onPoint, true, 'repaired, nobody asking: parked');
    assert.deepEqual(s.moves, []);
    s.g.Game.time++;
    s.asker(9, 10, '10;10', 'farMule');
    worker.run(s.creep, 25);
    assert.deepEqual(s.moves, [s.g.LEFT], 'swapped with the far mule');
    assert.equal(s.creep.memory.onPoint, undefined, 'not parked while it steps aside');
});

test('a repairer at its wall answers every tick, not every 5th', () => {
    const s = setup();
    const rampart = { id: 'ramp', structureType: s.g.STRUCTURE_RAMPART, hits: 300, hitsMax: 1000000, pos: s.at(11, 12) };
    s.g.Memory.roomsUnderAttack = [];
    s.g.Memory.repairTarget = {};
    s.g.Game.getObjectById = id => (id === 'ramp' ? rampart : null);
    s.g.Game.time = 7;   // not a 5th tick
    Object.assign(s.creep, { ticksToLive: 1000, carryCapacity: 200, carry: { energy: 100 },
        store: { getUsedCapacity: r => (r === undefined || r === 'energy' ? 100 : 0) },
        memory: { priority: 'repair', deathWarn: 50, structureTarget: 'ramp' },
        getActiveBodyparts: () => 10, repair: () => s.g.OK, travelTo: () => s.g.OK });
    s.asker(10, 9, '10;10', 'mule');
    s.h.load('creep.repair').run(s.creep);
    assert.deepEqual(s.moves, [s.g.TOP], 'stepped onto the mule\'s tile');
});

// CPU: who asks for which tile is indexed once per room per tick, not scanned by every working creep.
test('askers are indexed once a room a tick: only those beside the creep asking for its tile', () => {
    const s = setup();
    let scans = 0;
    const find = s.room.find;
    s.room.find = type => { if (type === s.g.FIND_MY_CREEPS) scans++; return find(type); };
    const near = s.asker(11, 10, '10;10');
    s.asker(13, 10, '10;10');   // asking from out of reach
    s.asker(9, 10, '10;11');    // another tile
    assert.equal(s.Traveler.askersFor(s.creep).map(c => c.name).join(), near.name);
    const other = Object.assign({}, s.creep, { id: 'w2', name: 'w2', pos: Object.assign({}, s.creep.pos, { x: 10, y: 11 }) });
    assert.equal(s.Traveler.askersFor(other).map(c => c.name).join(), 'a2');
    assert.equal(scans, 1, 'one scan for both');
    s.g.Game.time++;
    s.Traveler.askersFor(s.creep);
    assert.equal(scans, 2, 'a new index next tick');
});
