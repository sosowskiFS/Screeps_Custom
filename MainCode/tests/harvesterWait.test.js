const test = require('node:test');
const assert = require('node:assert/strict');
const { harness } = require('./harness');

// shardSeason E18S22: the controller-side source (18,36) has one open tile beside it, 19,35, where its
// container and miner are. The replacement, sent to the source, went to the tile nearest it in a
// straight line (15,39, behind the wall) and walked all the way round once the old one died.

function setup({ oldThere = true, at = [12, 30] } = {}) {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    g.Game.time = 5000;
    g.RoomPosition = function (x, y, roomName) { this.x = x; this.y = y; this.roomName = roomName; };
    const P = (x, y) => ({ x, y, roomName: 'R', inRangeTo: (o, r) => Math.max(Math.abs((o.pos || o).x - x), Math.abs((o.pos || o).y - y)) <= r,
        getRangeTo: o => Math.max(Math.abs((o.pos || o).x - x), Math.abs((o.pos || o).y - y)),
        isNearTo: o => Math.max(Math.abs((o.pos || o).x - x), Math.abs((o.pos || o).y - y)) <= 1,
        isEqualTo: o => (o.pos || o).x === x && (o.pos || o).y === y, lookFor: () => [], findInRange: () => [] });
    const source = { id: 'src', energy: 3000, pos: P(18, 36) };
    const box = { id: 'box', structureType: g.STRUCTURE_CONTAINER, pos: P(19, 35), hits: 250000, hitsMax: 250000, store: { getFreeCapacity: () => 1000 } };
    // Open beside the source: only 19,35 (E18S22's walls).
    const open = new Set(['19,35', '18,34', '19,34', '20,34', '20,35']);
    const creeps = [];
    const room = { name: 'R', storage: { id: 'st' }, controller: { my: true, level: 4 },
        getTerrain: () => ({ get: (x, y) => (open.has(x + ',' + y) || Math.abs(x - 18) > 1 || Math.abs(y - 36) > 1 ? 0 : g.TERRAIN_MASK_WALL) }),
        lookForAt: (look, x, y) => creeps.filter(c => c.pos.x === x && c.pos.y === y),
        find: type => (type === g.FIND_STRUCTURES ? [box] : type === g.FIND_MY_CREEPS ? creeps : type === g.FIND_SOURCES ? [source] : []) };
    if (oldThere) creeps.push({ name: 'old', pos: P(19, 35), memory: { priority: 'harvesterNearDeath' } });
    g.Game.getObjectById = id => ({ src: source, box })[id] || null;
    const went = [];
    const creep = { name: 'new', room, body: [{ type: 'work' }, { type: 'carry' }, { type: 'move' }],
        memory: { priority: 'harvester', homeRoom: 'R', sourceLocation: 'src', deathWarn: 40 }, ticksToLive: 1500 - 60,
        carry: { energy: 0 }, store: { energy: 0, getFreeCapacity: () => 50, getUsedCapacity: () => 0 }, getActiveBodyparts: () => 1,
        pos: P(at[0], at[1]), harvest: () => g.ERR_NOT_IN_RANGE, travelTo: (t, o) => { went.push([(t.pos || t).x, (t.pos || t).y, o && o.range]); return g.OK; } };
    creeps.push(creep);
    h.load('creep.workV2').run(creep, 25);
    return { creep, went, h };
}

test('a replacement harvester waits one step from the held container tile, on the side it is reached from', () => {
    const away = setup();
    assert.deepEqual(away.went, [[19, 35, 1]], 'to beside the container, not to the source');
    const there = setup({ at: [20, 35] });
    assert.deepEqual(there.went, [], 'beside it: waits');
    assert.equal(there.creep.memory.travel, 60, 'arrival noted at the wait (the walk, not the wait as well)');
    const free = setup({ oldThere: false });
    assert.deepEqual(free.went, [[18, 36, undefined]], 'tile free: to the source as before');
});
