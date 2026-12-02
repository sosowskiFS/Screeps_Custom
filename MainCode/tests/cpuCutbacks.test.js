// CPU cutbacks from the 2026-12-01 profile: quiet tower rooms, routing round standing hostiles,
// the per-shard remote mining switch.
const test = require('node:test');
const assert = require('node:assert/strict');
const { harness } = require('./harness');

test('quiet rooms: towers act only on repair ticks, the energy list kept up between; a hostile wakes them', () => {
    const calls = [];
    const h = harness({ 'tower.Operate': { run() { calls.push('run'); }, repairDelay: () => 10, noteEnergy() { calls.push('note'); } } });
    const g = h.context;
    h.load('runtime.memory').ensureInitialized();
    const hostiles = [];
    const tower = { id: 't', structureType: g.STRUCTURE_TOWER };
    const room = { name: 'A', controller: { my: true, level: 8, owner: { username: 'Montblanc' } },
        find: type => (type === g.FIND_MY_STRUCTURES ? [tower] : type === g.FIND_HOSTILE_CREEPS ? hostiles : []) };
    tower.room = room;
    g.Game.rooms.A = room;
    const defense = h.load('system.defense');
    g.Game.time = 21;
    defense.handleTowersAndRooms();
    assert.deepEqual(calls, ['note'], 'quiet, no repair due: only the energy list');
    calls.length = 0;
    g.Game.time = 30;
    defense.handleTowersAndRooms();
    assert.deepEqual(calls, ['run'], 'repair tick: the towers run');
    calls.length = 0;
    hostiles.push({ id: 'x', name: 'x', owner: { username: 'Foe' }, body: [{ type: g.ATTACK, hits: 100 }], getActiveBodyparts: () => 1, pos: { x: 5, y: 5, roomName: 'A', findInRange: () => [] }, hits: 100, hitsMax: 100 });
    g.Game.time = 31;
    defense.handleTowersAndRooms();
    assert.deepEqual(calls, ['run'], 'a hostile: every tick');
});

test('routing round armed hostiles replans only when they move, come or go', () => {
    const h = harness();
    const g = h.context;
    h.load('runtime.memory').ensureInitialized();
    const hostile = { id: 'h1', owner: { username: 'Foe' }, body: [{ type: g.ATTACK, hits: 100 }], pos: { x: 10, y: 10, roomName: 'A' }, hits: 100, hitsMax: 100 };
    const room = { name: 'A', find: type => (type === g.FIND_HOSTILE_CREEPS ? [hostile] : []) };
    g.Game.rooms.A = room;
    const tactics = h.load('combat.tactics');
    const cache = h.load('runtime.cache');
    const step = time => {
        g.Game.time = time;
        if (cache.reset) cache.reset();
        const opts = [];
        const creep = { name: 'c1', room, memory: {}, travelTo(target, o) { opts.push(o); } };
        tactics.routeAround(creep);
        creep.travelTo({}, {});
        return opts[0].repath;
    };
    assert.equal(step(100), 1, 'first tick round them: a fresh plan');
    assert.notEqual(step(101), 1, 'they stood still: the path stays');
    hostile.pos = { x: 11, y: 10, roomName: 'A' };
    assert.equal(step(102), 1, 'one moved: replanned');
    assert.equal(step(110), 1, 'not routed round them last tick: replanned');
});

test('remote mining switched off on a shard stops the automatic nodes', () => {
    const h = harness();
    const g = h.context;
    const config = h.load('runtime.config');
    assert.equal(config.remoteMiningEnabled(), true);
    g.Memory.settings = { remoteMining: false };
    assert.equal(config.remoteMiningEnabled(), false);
    g.Game.rooms.H = { name: 'H', controller: { my: true } };
    assert.equal(h.load('system.remoteMining').enabled('H'), false);
});
