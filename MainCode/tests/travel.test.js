const test = require('node:test');
const assert = require('node:assert/strict');
const { harness, plain } = require('./harness');

function setup() {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    g.RoomPosition = class {
        constructor(x, y, roomName) { this.x = x; this.y = y; this.roomName = roomName; }
        getRangeTo(o) { const p = o.pos || o; return p.roomName === this.roomName ? Math.max(Math.abs(p.x - this.x), Math.abs(p.y - this.y)) : 50; }
        getDirectionTo(o) {
            const p = o.pos || o, dx = Math.sign(p.x - this.x), dy = Math.sign(p.y - this.y);
            return { '0,-1': 1, '1,-1': 2, '1,0': 3, '1,1': 4, '0,1': 5, '-1,1': 6, '-1,0': 7, '-1,-1': 8 }[dx + ',' + dy];
        }
        lookFor() { return (g.lookAt[this.roomName + ':' + this.x + ',' + this.y]) || []; }
    };
    g.lookAt = {};
    g._.defaults = (o, d) => { for (const k in d) if (o[k] === undefined) o[k] = d[k]; return o; };
    g._.round = n => Math.round(n);
    g.Game.cpu.getUsed = () => 0;
    g.PathFinder = { CostMatrix: class { set() {} get() { return 0; } clone() { return this; } }, search: () => ({ path: [], incomplete: false }) };
    // A row of rooms W3N1 - W2N1 - W1N1 - E0N1, plus W2N2 above W2N1.
    const exits = { W1N1: { 7: 'W2N1', 3: 'E0N1' }, W2N1: { 3: 'W1N1', 7: 'W3N1', 1: 'W2N2' }, W3N1: { 3: 'W2N1' }, E0N1: { 7: 'W1N1' }, W2N2: { 5: 'W2N1' } };
    g.Game.map.describeExits = r => exits[r];
    g.Game.map.getRoomLinearDistance = (a, b) => Math.abs(parseInt(a.slice(1), 10) * (a[0] === 'W' ? -1 : 1) - parseInt(b.slice(1), 10) * (b[0] === 'W' ? -1 : 1));
    const routes = [];
    g.Game.map.findRoute = (from, to, opts) => {
        routes.push([from, to]);
        // W1N1 -> W3N1 straight through W2N1 unless the callback blocks it.
        if (opts.routeCallback('W2N1') === Infinity) return -2;
        return [{ room: 'W2N1' }, { room: to }];
    };
    const { Traveler } = h.load('traveler');
    return { h, g, Traveler, routes };
}

test('a trip to the next room plans its room route too (no bounce back through the room just left)', () => {
    const { g, Traveler, routes } = setup();
    let callback;
    g.PathFinder.search = (origin, goal, opts) => { callback = opts.roomCallback; return { path: [], incomplete: false }; };
    Traveler.findTravelPath(new g.RoomPosition(1, 25, 'W1N1'), new g.RoomPosition(25, 25, 'W2N1'), {});
    assert.deepEqual(plain(routes), [['W1N1', 'W2N1']], 'route used for a 1-room trip');
    assert.equal(callback('E0N1'), false, 'rooms off the route are not searched');
});

test('rooms claimed by non-whitelisted players are never routed through; reserved ones are fine', () => {
    const { h, g, Traveler, routes } = setup();
    const badRooms = h.load('system.badRooms');
    g.Memory.whiteList = ['friend'];
    const room = (name, controller) => ({ name, controller });
    badRooms.record(room('W2N1', { owner: { username: 'rival' }, my: false }));
    badRooms.record(room('W2N2', { reservation: { username: 'rival' } }));
    badRooms.record(room('E0N1', { owner: { username: 'friend' }, my: false }));
    assert.deepEqual(Object.keys(plain(g.Memory.badRooms)), ['W2N1'], 'only the hostile claim');

    let searched;
    g.PathFinder.search = (origin, goal, opts) => { searched = opts.roomCallback; return { path: [], incomplete: true }; };
    Traveler.findTravelPath(new g.RoomPosition(1, 25, 'W1N1'), new g.RoomPosition(25, 25, 'W3N1'), {});
    assert.equal(searched('W2N1'), false, 'the claimed room is not part of any search');
    assert.notEqual(searched('W2N2'), false, 'a reserved room is');
    // The destination itself may be a bad room (attackers).
    assert.notEqual(searched('W3N1'), false);

    // Unclaimed again: dropped (and the route cache keys on the change).
    badRooms.record(room('W2N1', { reservation: { username: 'rival' } }));
    assert.deepEqual(plain(g.Memory.badRooms), {});
});

test('a route cut off by walls is widened to neighbouring rooms before giving up', () => {
    const { g, Traveler } = setup();
    const attempts = [];
    g.PathFinder.search = (origin, goal, opts) => {
        const allowed = ['W1N1', 'W2N1', 'W3N1', 'W2N2', 'E0N1'].filter(r => opts.roomCallback(r) !== false);
        attempts.push(allowed);
        return { path: [], incomplete: !allowed.includes('W2N2') };   // needs the detour through W2N2
    };
    const ret = Traveler.findTravelPath(new g.RoomPosition(1, 25, 'W1N1'), new g.RoomPosition(25, 25, 'W3N1'), {});
    assert.equal(ret.incomplete, false);
    assert.equal(attempts.length, 2, 'route first, then widened');
});

test('stuck behind our own idle creep: swap places; parked workers and creeps already moving are left alone', () => {
    const { g, Traveler } = setup();
    const moves = [];
    const creep = { name: 'harasser', pos: new g.RoomPosition(10, 10, 'W1N1') };
    const blocker = (memory, extra = {}) => Object.assign({ name: 'b', my: true, spawning: false, fatigue: 0, memory,
        pos: new g.RoomPosition(11, 10, 'W1N1'), move: d => { moves.push(d); return g.OK; } }, extra);
    g.lookAt['W1N1:11,10'] = [blocker({ priority: 'distributor' })];
    Traveler.pushBlocker(creep, g.RIGHT);
    assert.deepEqual(moves, [g.LEFT], 'distributor swaps into our tile');

    moves.length = 0;
    g.lookAt['W1N1:11,10'] = [blocker({ priority: 'supplier' })];
    Traveler.pushBlocker(creep, g.RIGHT);
    g.lookAt['W1N1:11,10'] = [blocker({ priority: 'miner', atSpot: true })];
    Traveler.pushBlocker(creep, g.RIGHT);
    const moving = blocker({ priority: 'mule' });
    Traveler.markMoved(moving);
    g.lookAt['W1N1:11,10'] = [moving];
    Traveler.pushBlocker(creep, g.RIGHT);
    assert.deepEqual(moves, []);
});

test('repath around creeps that cannot reach the goal is discarded: wait and push, do not walk back', () => {
    const { g, Traveler } = setup();
    const searches = [];
    g.PathFinder.search = (origin, goal, opts) => {
        const aroundCreeps = searches.length === 0;   // the stuck repath comes first
        searches.push(aroundCreeps);
        // Around creeps: only a partial path going back west; ignoring them: straight east.
        return aroundCreeps
            ? { path: [new g.RoomPosition(9, 10, 'W1N1')], incomplete: true }
            : { path: [new g.RoomPosition(11, 10, 'W1N1'), new g.RoomPosition(12, 10, 'W1N1')], incomplete: false };
    };
    const moves = [];
    const creep = { name: 'h', fatigue: 0, pos: new g.RoomPosition(10, 10, 'W1N1'), memory: { _trav: {
        path: '3', state: [10, 10, 1, 0, 30, 10, 'W1N1'] } }, move: d => { moves.push(d); return g.OK; }, say: () => {} };
    Traveler.travelTo(creep, new g.RoomPosition(30, 10, 'W1N1'), { stuckValue: 2 });
    assert.equal(searches.length, 2);
    assert.deepEqual(moves, [g.RIGHT], 'still heading east, not back west');
});

test('replanned every tick (repath: 1, round hostiles): a stuck creep still pushes and then paths around creeps', () => {
    const { g, Traveler } = setup();
    const searches = [];
    Traveler.findTravelPath = (origin, goal, options) => {
        searches.push(options.ignoreCreeps);
        return { path: [new g.RoomPosition(11, 10, 'W1N1'), new g.RoomPosition(12, 10, 'W1N1')], incomplete: false };
    };
    const pushes = [];
    const blocker = { name: 'mule2', my: true, spawning: false, fatigue: 0, memory: { priority: 'farMule' },
        pos: new g.RoomPosition(11, 10, 'W1N1'), move: d => { pushes.push(d); return g.ERR_BUSY; } };
    g.lookAt['W1N1:11,10'] = [blocker];
    const creep = { name: 'mule1', fatigue: 0, pos: new g.RoomPosition(10, 10, 'W1N1'), memory: {},
        move: () => g.OK, say: () => {} };
    const dest = new g.RoomPosition(30, 10, 'W1N1');
    for (let t = 0; t < 6; t++) {
        g.Game.time += 1;
        Traveler.travelTo(creep, dest, { repath: 1, stuckValue: 3 });   // never actually gets to move
    }
    assert.ok(pushes.length > 0, 'pushes the creep in its way');
    assert.ok(searches.includes(false), 'plans around creeps once stuck long enough');
});

test('stale claimed rooms: observer homes look, otherwise the nearest home sends a scout', () => {
    const { h, g } = setup();
    const badRooms = h.load('system.badRooms');
    g.Memory.badRooms = { W3N1: { o: 'rival', t: 1 } };
    g.Game.time = 1 + badRooms.RECHECK;
    g.Game.spawns = { a: { room: { name: 'W1N1' } }, b: { room: { name: 'E0N1' } } };
    assert.deepEqual(plain(badRooms.scoutTargets('W1N1')), ['W3N1'], 'W1N1 is the nearest home');
    assert.deepEqual(plain(badRooms.scoutTargets('E0N1')), []);
    g.Memory.observerList = { E0N1: ['obs'] };
    assert.equal(badRooms.observeRequest('E0N1'), 'W3N1');
    assert.deepEqual(plain(badRooms.scoutTargets('W1N1')), [], 'an observer covers it: no scout');
});

test('a creep swapped out of the way while waiting near a spot stays put instead of walking straight back', () => {
    const { g, Traveler } = setup();
    const moves = [];
    const mule = { name: 'mule', fatigue: 0, my: true, spawning: false, memory: { priority: 'mule' },
        pos: new g.RoomPosition(11, 10, 'W1N1'), move: d => { moves.push(d); return g.OK; } };
    g.lookAt['W1N1:11,10'] = [mule];
    assert.equal(Traveler.pushBlocker({ name: 'dist', pos: new g.RoomPosition(10, 10, 'W1N1') }, g.RIGHT), true);
    moves.length = 0;
    mule.pos = new g.RoomPosition(10, 10, 'W1N1');   // swapped
    const spawn = new g.RoomPosition(14, 10, 'W1N1'); // now 4 away, waits within 3
    g.Game.time += 1;
    assert.equal(Traveler.travelTo(mule, spawn, { range: 3 }), g.OK);
    assert.deepEqual(moves, [], 'settles instead of swapping back');
    g.Game.time += 5;
    assert.equal(Traveler.wasPushed(mule), false, 'the hold expires');
});

test('a cached path whose next step is a portal is replanned; the destination portal itself is fine', () => {
    const { g, Traveler } = setup();
    g.Memory.portalTiles = { W1N1: [11 * 50 + 10] };   // seen earlier, out of sight now
    const searches = [];
    g.PathFinder.search = (origin, goal, opts) => {
        searches.push(opts.roomCallback);
        return { path: [new g.RoomPosition(11, 11, 'W1N1')], incomplete: false };
    };
    const moves = [];
    const creep = state => ({ name: 'q', fatigue: 0, pos: new g.RoomPosition(10, 10, 'W1N1'), memory: { _trav: { path: '33', state } },
        move: d => { moves.push(d); return g.OK; }, say: () => {} });
    // Planned toward 30,10 before the portal at 11,10 was known: the next step would enter it.
    Traveler.travelTo(creep([9, 10, 0, 0, 30, 10, 'W1N1']), new g.RoomPosition(30, 10, 'W1N1'));
    assert.equal(searches.length, 1, 'replanned');
    assert.deepEqual(moves, [g.BOTTOM_RIGHT]);
    // Heading for that portal on purpose: the cached step into it is kept.
    moves.length = 0;
    Traveler.travelTo(creep([9, 10, 0, 0, 12, 10, 'W1N1']), new g.RoomPosition(11, 10, 'W1N1'), { range: 0 });
    assert.equal(searches.length, 1);
    assert.deepEqual(moves, [g.RIGHT]);
});

test('rooms planned without vision block their remembered portal tiles, except the destination', () => {
    const { g, Traveler } = setup();
    const set = [];
    g.PathFinder.CostMatrix = class { set(x, y, v) { set.push([x, y, v]); } get() { return 0; } clone() { return this; } };
    g.Memory.portalTiles = { W2N1: [20 * 50 + 20, 21 * 50 + 20] };
    let callback;
    g.PathFinder.search = (origin, goal, opts) => { callback = opts.roomCallback; return { path: [], incomplete: false }; };
    Traveler.findTravelPath(new g.RoomPosition(1, 25, 'W1N1'), new g.RoomPosition(21, 20, 'W2N1'), {});
    assert.ok(callback('W2N1'));
    assert.equal(JSON.stringify(set), JSON.stringify([[20, 20, 255]]), 'the other portal tile blocked, the destination one not');
});

test('portal tiles are remembered from rooms in sight and forgotten once gone', () => {
    const { g, h, Traveler } = setup();
    const structures = [{ structureType: g.STRUCTURE_PORTAL, pos: { x: 5, y: 6 } }];
    g.Game.rooms.W0N10 = { name: 'W0N10', find: () => structures };
    assert.equal(Traveler.portalTiles('W0N10').has(5 * 50 + 6), true);
    assert.equal(JSON.stringify(g.Memory.portalTiles.W0N10), JSON.stringify([256]));
    structures.length = 0;
    g.Game.time++;
    h.load('runtime.cache').reset && h.load('runtime.cache').reset();
    assert.equal(Traveler.portalTiles('W0N10').size, 0);
    assert.equal(g.Memory.portalTiles.W0N10, undefined);
});

// shardX E27N39: two decoy creeps routed along E27N40's bottom row (exit tiles) to reach E27N39,
// bounced over the border for good. Exit tiles cost more than plains; edge walls stay walls.
test('exit tiles cost more in every path search; terrain walls and set costs are left alone', () => {
    const { harness } = require('./harness');
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    g.TERRAIN_MASK_WALL = 1;
    g.Game.map.getRoomTerrain = () => ({ get: (x, y) => (y === 0 && x < 10 ? 1 : 0) });
    g.PathFinder = { CostMatrix: function () { const m = {}; this.get = (x, y) => m[x * 50 + y] || 0; this.set = (x, y, v) => { m[x * 50 + y] = v; }; this.clone = () => this; } };
    const { Traveler } = h.load('traveler');
    const base = new g.PathFinder.CostMatrix();
    base.set(20, 49, 0xff);   // a structure on an edge tile
    const m = Traveler.withExitCost('R', base);
    assert.equal(m.get(30, 0), 10, 'an open exit tile');
    assert.equal(m.get(5, 0), 0, 'a terrain wall on the edge is not made walkable');
    assert.equal(m.get(20, 49), 0xff, 'an obstacle there stays');
    assert.equal(m.get(25, 25), 0, 'inside: unchanged');
});

// shardX E28N31 under attack: a distributor briefly blocked replanned around creeps out the north
// exit, to come back in from the west. Trips inside its room stay inside it.
test('a distributor never plans out of its room for a target in it; other roles and other rooms are unchanged', () => {
    const { g, Traveler } = setup();
    const searched = [];
    g.PathFinder.search = (origin, goal, opts) => { searched.push(opts.maxRooms); return { path: [new g.RoomPosition(11, 10, 'W1N1')], incomplete: false }; };
    const creepOf = priority => ({ name: priority, fatigue: 0, pos: new g.RoomPosition(10, 10, 'W1N1'),
        memory: { priority }, move: () => g.OK, say: () => {} });
    Traveler.travelTo(creepOf('distributor'), new g.RoomPosition(30, 10, 'W1N1'));
    Traveler.travelTo(creepOf('distributorNearDeath'), new g.RoomPosition(30, 10, 'W1N1'));
    Traveler.travelTo(creepOf('mule'), new g.RoomPosition(30, 10, 'W1N1'));
    assert.deepEqual(searched, [1, 1, undefined]);

    // Stuck: the replan around creeps keeps the limit.
    searched.length = 0;
    const dist = creepOf('distributor');
    dist.memory._trav = { path: '3', state: [10, 10, 1, 0, 30, 10, 'W1N1'] };
    Traveler.travelTo(dist, new g.RoomPosition(30, 10, 'W1N1'), { stuckValue: 2 });
    assert.ok(searched.length > 0 && searched.every(m => m === 1), 'replanned within the room');
});

// CPU: the edge-cost matrix is cached. Out of sight (no portals) it is kept for good; a shared base
// matrix gets one edge copy, never written to itself.
test('exit-cost matrices are cached: terrain-only rooms for good, shared base matrices per object', () => {
    const { harness } = require('./harness');
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    let built = 0;
    g.Game.map.getRoomTerrain = () => ({ get: () => 0 });
    g.PathFinder = { CostMatrix: function () {
        built++;
        const m = {};
        this.get = (x, y) => m[x * 50 + y] || 0;
        this.set = (x, y, v) => { m[x * 50 + y] = v; };
        this.clone = () => { const c = new g.PathFinder.CostMatrix(); for (const k in m) c.set(Math.floor(k / 50), k % 50, m[k]); return c; };
    } };
    const { Traveler } = h.load('traveler');
    const blind = Traveler.withExitCost('R', undefined);
    assert.equal(blind.get(30, 0), 10);
    g.Game.time += 50;
    assert.equal(Traveler.withExitCost('R', undefined), blind, 'the same matrix on a later tick');
    const base = new g.PathFinder.CostMatrix();
    const first = Traveler.withExitCost('S', base);
    const count = built;
    assert.equal(Traveler.withExitCost('S', base), first, 'one copy per base matrix');
    assert.equal(built, count, 'no new matrix the second time');
    assert.equal(base.get(30, 0), 0, 'the base matrix itself is not changed');
    assert.notEqual(Traveler.withExitCost('S', new g.PathFinder.CostMatrix()), first, 'another base matrix: its own copy');
});

test('a target that needed the widened search starts there next time; one that failed everywhere skips the costly retries', () => {
    const { g, Traveler } = setup();
    const attempts = [];
    let needs = 'W2N2';   // reachable only through the detour room
    g.PathFinder.search = (origin, goal, opts) => {
        const allowed = ['W1N1', 'W2N1', 'W3N1', 'W2N2', 'E0N1'].filter(r => opts.roomCallback(r) !== false);
        attempts.push(opts.maxOps);
        return { path: [], incomplete: !needs || !allowed.includes(needs) };
    };
    const go = () => Traveler.findTravelPath(new g.RoomPosition(1, 25, 'W1N1'), new g.RoomPosition(25, 25, 'W3N1'), {});
    assert.equal(go().incomplete, false);
    assert.equal(attempts.length, 2, 'route, then widened');
    attempts.length = 0;
    assert.equal(go().incomplete, false);
    assert.equal(attempts.length, 1, 'straight to the widened search');

    // Cut off entirely now: the remembered search fails, so the whole sequence runs, then it is remembered.
    needs = null;
    attempts.length = 0;
    assert.equal(go().incomplete, true);
    assert.equal(attempts.length, 4, 'remembered widened search, then route, widened, open');
    assert.equal(attempts[3], 40000, 'the open search at twice the ops');
    attempts.length = 0;
    assert.equal(go().incomplete, true);
    assert.equal(attempts.length, 1, 'failed a moment ago: only the route search');
    g.Game.time += 101;
    attempts.length = 0;
    go();
    assert.equal(attempts.length, 3, 'tried in full again once the memory expires');
});

test('searches around creeps never use or set the search memory', () => {
    const { g, Traveler } = setup();
    const attempts = [];
    g.PathFinder.search = (origin, goal, opts) => {
        const allowed = ['W1N1', 'W2N1', 'W3N1', 'W2N2', 'E0N1'].filter(r => opts.roomCallback(r) !== false);
        attempts.push(1);
        return { path: [], incomplete: !allowed.includes('W2N2') };
    };
    const go = () => Traveler.findTravelPath(new g.RoomPosition(1, 25, 'W1N1'), new g.RoomPosition(25, 25, 'W3N1'), { ignoreCreeps: false });
    go();
    go();
    assert.equal(attempts.length, 4, 'route then widened, both times');
    assert.deepEqual(Object.keys(Traveler._searchMemo), []);
});
