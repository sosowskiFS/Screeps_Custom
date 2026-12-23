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

test('a creep waiting beside the storage or terminal goes to the nearest free tile beside neither (shardX E19N44)', () => {
    const trips = [];
    // The operator idles at 12,12 beside the storage (12,11); the terminal is at 13,11.
    const op = { name: 'op', my: true, pos: { x: 12, y: 12 }, memory: {}, travelTo: (p, o) => { trips.push([p.x, p.y, o.range]); return 0; } };
    const { g, room, chokes } = corridorRoom({ creeps: [op] });
    g.RoomPosition = function (x, y, r) { this.x = x; this.y = y; this.roomName = r; };
    room.storage = { my: true, pos: { x: 12, y: 11 } };
    room.terminal = { my: true, pos: { x: 13, y: 11 } };
    assert.equal(chokes.serviceTile(room, 14, 12), true, 'beside the terminal');
    assert.equal(chokes.serviceTile(room, 15, 12), false);
    assert.equal(chokes.clearTile(op), true);
    const [x, y, range] = trips[0];
    assert.equal(range, 0);
    assert.equal(chokes.serviceTile(room, x, y), false, 'to a tile beside neither: ' + x + ',' + y);
    assert.ok(Math.max(Math.abs(x - 12), Math.abs(y - 12)) <= 2, 'close by');
    // Not on one: stays. A fit nothing meets: stays.
    trips.length = 0;
    op.pos = { x: 18, y: 13 };
    assert.equal(chokes.clearTile(op), false);
    op.pos = { x: 12, y: 12 };
    assert.equal(chokes.clearTile(op, () => false), false);
    assert.deepEqual(trips, []);
});

// shard2 E18N26, E42N31, shard1 E24N58, shardX E27N39: the way to the free tile left the distributor's idle range,
// it walked back into range, and round again, two tiles for good.
test('a creep clearing a tile keeps to the tile it picked until it stands on it', () => {
    const trips = [];
    const op = { name: 'op', my: true, pos: { x: 12, y: 12 }, memory: {}, travelTo: p => { trips.push([p.x, p.y]); return 0; } };
    const { g, room, chokes } = corridorRoom({ creeps: [op] });
    g.RoomPosition = function (x, y, r) { this.x = x; this.y = y; this.roomName = r; };
    room.storage = { my: true, pos: { x: 12, y: 11 } };
    assert.equal(chokes.settling(op), false, 'nothing picked yet');
    assert.equal(chokes.clearTile(op), true);
    const to = trips[0];
    op.pos = { x: 13, y: 13 };
    g.Game.time++;
    assert.equal(chokes.settling(op), true);
    assert.deepEqual(trips[1], to, 'the same tile');
    assert.equal(chokes.settling(op, () => false), false, 'no longer fits its work: dropped');
    // Arrived: done.
    op.pos = { x: 12, y: 12 };
    chokes.clearTile(op);
    op.pos = { x: to[0], y: to[1] };
    g.Game.time++;
    assert.equal(chokes.settling(op), false);
    // Never gets there: another tile instead of trying for good.
    op.pos = { x: 12, y: 12 };
    chokes.clearTile(op);
    let n = 0;
    while (n < 50) { g.Game.time++; if (!chokes.settling(op)) break; n++; }
    assert.equal(n, 20);
    assert.equal(chokes.clearTile(op), true);
    assert.notDeepEqual(trips[trips.length - 1], to, 'not that one again');
});

// shard2 E42N31: the nearest tile as the crow flies was round the back, past a parked creep.
test('the tile a creep clears to is near in steps, not across a wall', () => {
    const trips = [];
    const op = { name: 'op', my: true, pos: { x: 15, y: 14 }, memory: {}, travelTo: p => { trips.push([p.x, p.y]); return 0; } };
    const plug = { name: 'plug', my: true, pos: { x: 15, y: 15 }, memory: {} };
    const { g, room, chokes } = corridorRoom({ creeps: [op, plug] });
    g.RoomPosition = function (x, y, r) { this.x = x; this.y = y; this.roomName = r; };
    room.storage = { my: true, pos: { x: 15, y: 13 } };
    assert.equal(chokes.clearTile(op, (x, y) => y >= 18), false, 'only past the creep in the single-file way: stays');
    assert.equal(chokes.clearTile(op), true);
    assert.ok(trips[0][1] <= 14 && Math.abs(trips[0][0] - 15) >= 2, JSON.stringify(trips[0]));
});
