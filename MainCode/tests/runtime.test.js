const test = require('node:test');
const assert = require('node:assert/strict');
const { harness, plain } = require('./harness');

test('full module graph: fresh memory, interval boundaries, global reset', () => {
    const h = harness();
    const main = h.load('main');
    for (const time of [1, 2, 50, 500, 1000, 5000, 10000]) {
        h.context.Game.time = time;
        main.loop();
        assert.ok(h.context.Memory.CPUAverages.TotalCPU.ticks > 0);
        // Rebuildable caches stay in heap: never serialized with Memory.
        assert.ok(!('roomCreeps' in h.context.Memory) && !('labList' in h.context.Memory) && !('structureScanTick' in h.context.Memory));
    }
    const next = harness();
    next.context.Memory = plain(h.context.Memory);
    next.context.Memory.observationPointers.W1N1 = [1, 2, 'W0N0'];
    next.load('main').loop();
    assert.deepEqual(plain(next.context.Memory.observationPointers.W1N1), [1, 2, 'W0N0']);
});
test('queries share scans, isolate array mutation, rerun predicates and expire', () => {
    const { context: g, load } = harness();
    const cache = load('runtime.cache');
    let scans = 0;
    const a = { structureType: 'tower', energy: 1 }, b = { structureType: 'road', energy: 0 };
    const room = { name: 'W1N1', find: () => { scans++; return [a, b]; } };
    const query = () => cache.find(room, g.FIND_STRUCTURES, { filter: { structureType: 'tower' } });
    query().pop();
    assert.deepEqual(plain(query()), [a]);
    assert.equal(scans, 1);
    a.energy = 0;
    assert.equal(cache.find(room, g.FIND_STRUCTURES, { filter: s => s.energy > 0 }).length, 0);
    g.Game.time++; query(); assert.equal(scans, 2);
    cache.invalidateRoom(room.name); query(); assert.equal(scans, 3);
});
test('construction membership stays live; market queries use resource/type index', () => {
    const { context: g, load } = harness();
    const cache = load('runtime.cache');
    let sites = [];
    const room = { name: 'W1N1', find: () => sites.slice() };
    assert.equal(cache.find(room, g.FIND_CONSTRUCTION_SITES).length, 0);
    sites.push({ id: 'new' });
    assert.equal(cache.find(room, g.FIND_CONSTRUCTION_SITES).length, 1);
    const calls = [];
    g.Game.market.deal = () => g.OK;   // a world with a market (runtime.world)
    g.Game.market.getAllOrders = filter => { calls.push(plain(filter)); return [{ id: 'a', price: 1 }, { id: 'b', price: 2 }]; };
    cache.marketOrders('energy', 'buy').reverse();
    assert.equal(cache.marketOrders('energy', 'buy')[0].id, 'a');
    assert.equal(cache.marketOrders('energy', 'buy', o => o.price >= 2).length, 1);
    assert.equal(cache.marketOrders('energy', 'buy', o => o.price >= 3).length, 0);
    assert.deepEqual(calls, [{ resourceType: 'energy', type: 'buy' }]);
    g.Game.time++; cache.marketOrders('energy', 'buy'); assert.equal(calls.length, 2);
});
test('home index includes remote/spawning creeps and refreshes next tick', () => {
    const { context: g, load } = harness();
    const cache = load('runtime.cache');
    g.Game.creeps = { a: { memory: { homeRoom: 'A' }, room: { name: 'B' } }, b: { memory: { homeRoom: 'B' }, spawning: true } };
    assert.equal(cache.homeCreeps('A')[0], g.Game.creeps.a);
    assert.equal(cache.homeCreeps('B')[0], g.Game.creeps.b);
    g.Game.creeps.a.memory.homeRoom = 'B'; g.Game.time++;
    assert.equal(cache.homeCreeps('A').length, 0);
    assert.equal(cache.homeCreeps('B').length, 2);
});
test('multiple spawns share energy with independent busy reservations', () => {
    const { context: g, load } = harness();
    load('runtime.memory').ensureInitialized();
    const state = load('spawn.state');
    const room = { name: 'A', energyAvailable: 1000, controller: { my: true } };
    g.Game.rooms.A = room;
    const a = { id: 'a', room }, b = { id: 'b', room };
    g.Game.getObjectById = id => ({ a, b })[id];
    const index = state.getEnergyIndex(room);
    g.Memory.CurrentRoomEnergy[index] -= 400;
    assert.equal(g.Memory.CurrentRoomEnergy[state.getEnergyIndex(room)], 600);
    g.setSpawnBusy(a);
    assert.equal(state.isSpawnBusy(a), true);
    assert.equal(!!state.isSpawnBusy(b), false);
    state.cleanupSpawnTracking();
    assert.equal(!!state.isSpawnBusy(a), false);
});
test('power-creep-only attacks do not crash room defense', () => {
    const { context: g, load } = harness();
    load('runtime.memory').ensureInitialized();
    load('system.defense').handleHostileDetection({ name: 'A', controller: {} }, [], [{ owner: { username: 'enemy' } }]);
    assert.deepEqual(plain(g.Memory.roomsUnderAttack), ['A']);
});
test('phase profiling adds CPU reads only when enabled', () => {
    const { context: g, load } = harness();
    let reads = 0, runs = 0;
    g.Game.cpu.getUsed = () => ++reads;
    const metrics = load('runtime.metrics');
    metrics.runPhases([['test', () => runs++]]);
    assert.equal(reads, 0);
    g.Memory.settings.profile = true;
    metrics.runPhases([['test', () => runs++]]);
    assert.equal(runs, 2);
    assert.deepEqual(plain(g.Memory.phaseCPU.test), { ticks: 1, average: 1, max: 1 });
});


test('typed room queries avoid repeated full-list predicate work', () => {
    const { context: g, load } = harness();
    let reads = 0;
    const values = Array.from({ length: 200 }, (_, i) => ({ get structureType() { reads++; return i % 2 ? 'road' : 'tower'; } }));
    for (let i = 0; i < 30; i++) values.filter(s => s.structureType === 'tower');
    const legacyReads = reads;
    reads = 0;
    const room = { name: 'A', find: () => values };
    for (let i = 0; i < 30; i++) assert.equal(load('runtime.cache').find(room, g.FIND_STRUCTURES, { filter: { structureType: 'tower' } }).length, 100);
    assert.equal(legacyReads, 6000); assert.equal(reads, 200);
});

test('three-spawn room runs management once, shares budgets and survives interrupted scratch state', () => {
    const calls = [];
    let g;
    const h = harness({
        'spawn.BuildCreeps': { run(spawn, body, room, creeps, index) {
            calls.push([spawn.id, g.Memory.CurrentRoomEnergy[index]]);
            g.Memory.CurrentRoomEnergy[index] -= 100;
            g.setSpawnBusy(spawn);
        } },
        // Repairs due every tick: the room is quiet, so its tower runs only on repair ticks (system.defense).
        'tower.Operate': { run(tower) { calls.push(['tower', tower.id]); }, repairDelay: () => 1, noteEnergy() {} },
    });
    g = h.context;
    const room = { name: 'A', energyAvailable: 500, energyCapacityAvailable: 500,
        controller: { my: true, level: 4, owner: { username: 'Montblanc' } },
        find: type => (type === g.FIND_MY_STRUCTURES ? [tower] : []) };
    const tower = { id: 'tower', room, structureType: g.STRUCTURE_TOWER };
    for (const id of ['one', 'two', 'three']) g.Game.spawns[id] = { id, name: id, room, isActive: () => true };
    g.Game.structures.tower = tower;
    g.Game.rooms.A = room;
    g.Game.getObjectById = id => g.Game.spawns[id] || null;
    g.Game.map.getRoomTerrain = () => ({ get: () => 0 });   // every owned room is base-planned now
    const main = h.load('main');
    g.Game.time = 30;
    main.loop();
    assert.deepEqual(calls, [['tower', 'tower'], ['one', 500], ['two', 400], ['three', 300]]);
    assert.equal(h.load('runtime.heapMemory').get('structureScanTick').A, 30);
    calls.length = 0;
    g.Game.time = 31;
    g.Memory.RoomsRun = ['A']; g.Memory.CurrentRoomEnergy = ['A', 0];
    main.loop();
    assert.deepEqual(calls, [['tower', 'tower']]);
    assert.equal(h.load('runtime.cache').current().spawnRoles, undefined);
    assert.equal(h.load('runtime.heapMemory').get('structureScanTick').A, 30, 'valid empty structure lists do not rebuild every tick');
    assert.deepEqual(plain(g.Memory.CurrentRoomEnergy), []);
});
test('unit/room profile: nothing stored while off, bounded sums while on', () => {
    const h = harness();
    const main = h.load('main');
    h.context.Game.time = 1;
    main.loop();
    assert.ok(!('profile' in h.context.Memory));
    h.context.Memory.settings = Object.assign(h.context.Memory.settings || {}, { profile: true });
    for (const time of [2, 3, 10]) {
        h.context.Game.time = time;
        main.loop();
    }
    const p = h.context.Memory.profile;
    assert.equal(p.ticks, 3);
    assert.equal(p.since, 2);
    const profile = h.load('runtime.profile');
    profile.measure('x', () => 1);
    assert.deepEqual(plain(h.context.Memory.profile.fns.x).length, 3);
    h.context.Memory.settings.profile = false;
    assert.equal(profile.measure('y', () => 7), 7);
    assert.ok(!('y' in h.context.Memory.profile.fns));
});

test('findShared hands out the tick\'s own list (read-only callers), find a copy of it', () => {
    const { harness } = require('./harness');
    const h = harness(), g = h.context;
    let calls = 0;
    const room = { name: 'R', find: () => { calls++; return [{ id: 1 }, { id: 2 }]; } };
    const cache = h.load('runtime.cache');
    const shared = cache.findShared(room, g.FIND_STRUCTURES);
    assert.equal(cache.findShared(room, g.FIND_STRUCTURES), shared, 'the same array');
    const copy = cache.find(room, g.FIND_STRUCTURES);
    assert.notEqual(copy, shared);
    assert.deepEqual(copy.map(o => o.id), [1, 2]);
    assert.equal(calls, 1, 'one engine find for all three');
});

// The main loop itself moves the segment keys (runtime.segments) and creeps' travel data out of the saved Memory.
// The first deploy of the segments missed this wiring: every module loaded runtime.segments, but nothing ran it.
test('main loop: segment keys go to their segments, travel data to heap, nothing of either saved with Memory', () => {
    const h = harness(), g = h.context;
    const raw = { segments: {}, active: null, setActiveSegments(ids) { this.active = ids.slice(); } };
    g.RawMemory = raw;
    g.Memory.basePlan = { W1N1: { v: 1 } };
    g.Memory.creeps = {};
    const main = h.load('main');
    main.loop();
    assert.ok(raw.active && [80, 81, 82].every(id => raw.active.includes(id)), 'segments requested');
    assert.deepEqual(plain(g.Memory.basePlan), { W1N1: { v: 1 } }, 'kept in Memory until its segment is loaded');
    raw.segments = { 80: '', 81: '', 82: '' };
    g.Game.time++;
    main.loop();
    assert.equal(g.Memory.basePlan, undefined, 'not saved with Memory');
    assert.deepEqual(JSON.parse(raw.segments[80]), { W1N1: { v: 1 } });
});

test('a profile window runs by itself on its shard and tick range, notes what the game loads, and its results go later', () => {
    const { harness } = require('./harness');
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    const config = h.load('runtime.config'), profile = h.load('runtime.profile');
    config.PROFILE_WINDOW.shardT = [100, 110];
    g.Game.shard = { name: 'shardT' };
    g.Game.time = 99;
    assert.equal(profile.on(), false);
    g.Game.time = 100;
    assert.equal(profile.on(), true);
    const ours = { name: 'A', controller: { my: true } }, left = { name: 'B', controller: {} };
    g.Game.rooms = { A: ours, B: left };
    g.Game.structures = { a: { room: ours }, b: { room: left }, c: { room: left } };
    profile.endTick({ A: 2 });
    assert.equal(g.Memory.profile.ticks, 1);
    assert.equal(JSON.stringify([g.Memory.profile.world.ours, g.Memory.profile.world.structures, g.Memory.profile.world.away, g.Memory.profile.world.awayRooms]), '[1,3,2,1]');
    g.Game.time = 110;
    assert.equal(profile.on(), false);
    profile.endTick({});
    assert.equal(g.Memory.profile.ticks, 1, 'kept to be read');
    g.Game.time = 110 + 5001;
    profile.endTick({});
    assert.equal(g.Memory.profile, undefined);
    g.Game.shard = { name: 'shard2' };
    g.Game.time = 105;
    assert.equal(profile.on(), false);
});
