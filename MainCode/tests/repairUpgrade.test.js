const test = require('node:test');
const assert = require('node:assert/strict');
const { harness } = require('./harness');

// E18S22 (shardSeason, RCL5): nothing to repair, its repairers stood by the storage carrying energy.
function setup({ level = 5, energy = 450, budget = null } = {}) {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    g.RESOURCE_ENERGY = 'energy';
    g.Game.time = 1000;
    const controller = { my: true, level, pos: { x: 30, y: 10, roomName: 'R' } };
    const room = { name: 'R', controller, find: () => [] };
    g.Game.rooms.R = room;
    g.Game.getObjectById = () => null;
    g.Memory.roomsUnderAttack = [];
    g.Memory.repairTarget = { R: '' };
    h.load('system.energyFlow').budget = () => budget;
    const calls = [];
    let inRange = false;
    const creep = {
        name: 'rep', room, ticksToLive: 1000, carryCapacity: 500, pos: { x: 10, y: 30, roomName: 'R' },
        memory: { priority: 'repair', deathWarn: 50, hasBoosted: true },
        store: { getUsedCapacity: () => energy, getFreeCapacity: () => 500 - energy },
        getActiveBodyparts: () => 3,
        upgradeController: target => { calls.push(['upgrade', target]); return inRange ? g.OK : g.ERR_NOT_IN_RANGE; },
        travelTo: (target, opts) => calls.push(['travel', target, opts && opts.range]),
        repair: () => g.OK,
    };
    const traveler = h.load('traveler').Traveler;
    traveler.giveWay = () => { calls.push(['giveWay']); return false; };
    return { h, g, creep, controller, calls, repair: h.load('creep.repair'), arrive: () => { inRange = true; } };
}

test('a repairer with nothing to repair takes its energy to the controller and upgrades', () => {
    const s = setup();
    s.repair.run(s.creep);
    assert.deepEqual(s.calls.map(c => c[0]), ['upgrade', 'travel'], 'once a tick: on its way to the controller');
    assert.equal(s.calls[1][1], s.controller);
    assert.equal(s.calls[1][2], 3);
    s.calls.length = 0;
    s.arrive();
    s.repair.run(s.creep);
    assert.deepEqual(s.calls.map(c => c[0]), ['upgrade', 'giveWay'], 'upgrading, and making way for traffic within reach');
});

test('no upgrading at RCL8, under attack, with nothing to spare, or without energy: it waits as before', () => {
    for (const [opts, why] of [[{ level: 8 }, 'RCL8'], [{ budget: -5 }, 'energyFlow budget below zero'], [{ energy: 0 }, 'empty']]) {
        const s = setup(opts);
        assert.equal(s.repair.upgradeIdle(s.creep), false, why);
        assert.ok(!s.calls.some(c => c[0] === 'upgrade'), why);
    }
    const s = setup();
    s.g.Memory.roomsUnderAttack = ['R'];
    assert.equal(s.repair.upgradeIdle(s.creep), false, 'under attack');
    s.g.Memory.roomsUnderAttack = [];
    s.controller.upgradeBlocked = 100;
    assert.equal(s.repair.upgradeIdle(s.creep), false, 'upgrade blocked');
});

test('a repair target comes first', () => {
    const s = setup();
    const wall = { id: 'w', hits: 100, hitsMax: 1000, pos: { x: 5, y: 5, roomName: 'R' } };
    s.g.Game.getObjectById = id => (id === 'w' ? wall : null);
    s.g.Memory.repairTarget.R = 'w';
    s.repair.run(s.creep);
    assert.equal(s.creep.memory.structureTarget, 'w');
    assert.ok(!s.calls.some(c => c[0] === 'upgrade'));
});
