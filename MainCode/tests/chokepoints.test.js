const test = require('node:test');
const assert = require('node:assert/strict');
const { harness } = require('./harness');

// shardX E19N44: the core and the south extensions joined by one single-file way. Here: an open block
// north (y 10..14) and south (y 18..22), x 10..20, joined by a corridor at x 15, y 15..17. Elsewhere
// terrain wall. An extension on each side makes both sides worth reaching; a dead-end pocket off the
// north block (16..17,9) holds nothing.
function corridorRoom({ creeps = [] } = {}) {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    const open = (x, y) => (x >= 10 && x <= 20 && ((y >= 10 && y <= 14) || (y >= 18 && y <= 22))) || (x === 15 && y >= 15 && y <= 17) ||
        (y === 9 && (x === 16 || x === 17));
    const structures = [{ structureType: g.STRUCTURE_EXTENSION, my: true, pos: { x: 12, y: 11 } }, { structureType: g.STRUCTURE_EXTENSION, my: true, pos: { x: 12, y: 21 } }];
    const room = { name: 'R', getTerrain: () => ({ get: (x, y) => (open(x, y) ? 0 : 1) }),
        find: type => (type === g.FIND_STRUCTURES || type === g.FIND_MY_STRUCTURES ? structures : type === g.FIND_MY_CREEPS ? creeps : []),
        lookForAt: (type, x, y) => (type === g.LOOK_CREEPS ? creeps.filter(c => c.pos.x === x && c.pos.y === y) : []) };
    for (const c of creeps) c.room = room;
    g.Game.rooms.R = room;
    return { h, g, room, chokes: h.load('room.chokepoints') };
}

test('the single-file way between two useful parts of a room is a choke; open ground and a useless pocket are not', () => {
    const { room, chokes } = corridorRoom();
    for (const y of [15, 16, 17]) assert.equal(chokes.isChoke(room, 15, y), true, '15,' + y);
    assert.equal(chokes.isChoke(room, 15, 12), false, 'open block');
    assert.equal(chokes.isChoke(room, 16, 10), false, 'the mouth of a pocket nobody needs');
});

test('a builder parked on a choke is no wall in paths and can be swapped aside; off it, it holds its tile; a miner always does', () => {
    const builder = { name: 'b', my: true, pos: { x: 15, y: 16 }, memory: { priority: 'builder', onPoint: true } };
    const off = { name: 'o', my: true, pos: { x: 12, y: 13 }, memory: { priority: 'builder', onPoint: true } };
    const miner = { name: 'm', my: true, pos: { x: 15, y: 17 }, memory: { priority: 'miner', atSpot: true } };
    const { h } = corridorRoom({ creeps: [builder, off, miner] });
    const { Traveler } = h.load('traveler');
    assert.equal(Traveler.holdsTile(builder), false);
    assert.equal(Traveler.holdsTile(off), true);
    assert.equal(Traveler.holdsTile(miner), true);
    assert.deepEqual(Traveler.parkedCreeps(builder.room).map(c => c.name).sort(), ['m', 'o']);
});

test('a worker that worked from a choke steps to a free tile in range of its target that is not one', () => {
    const moves = [];
    const builder = { name: 'b', my: true, fatigue: 0, pos: { x: 15, y: 15 }, memory: { priority: 'builder' }, move: d => { moves.push(d); return 0; } };
    const blocker = { name: 'x', my: true, pos: { x: 14, y: 14 }, memory: {} };
    const { chokes } = corridorRoom({ creeps: [builder, blocker] });
    const site = { pos: { x: 15, y: 12 } };
    assert.equal(chokes.stepOff(builder, chokes.inRangeOf(site, 3)), true);
    assert.ok([1, 2].includes(moves[0]), 'up into the open block (14,14 is taken): ' + moves[0]);
    // Nothing in range off the choke: it stays (and others swap it aside, Traveler.holdsTile).
    moves.length = 0;
    builder.pos = { x: 15, y: 16 };
    assert.equal(chokes.stepOff(builder, chokes.inRangeOf({ pos: { x: 15, y: 17 } }, 0)), false);
    assert.deepEqual(moves, []);
});
