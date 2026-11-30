const test = require('node:test');
const assert = require('node:assert/strict');
const { harness } = require('./harness');

// Seasonal World: home E18S22 with a terminal; highway rooms around it (E20, S20).
function storeOf(contents, capacity = 300000) {
    const store = Object.assign({}, contents);
    const used = () => Object.values(store).reduce((a, b) => a + (typeof b === 'number' ? b : 0), 0);
    Object.defineProperties(store, { getFreeCapacity: { value: () => capacity - used() }, getUsedCapacity: { value: () => used() } });
    return store;
}
function world({ shard = 'shardSeason', capacity = 2300, terminal = {}, storage = {}, factory = null, overrides = {} } = {}) {
    const h = harness(overrides), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    g.Game.shard = { name: shard };
    g.Game.time = 10000;
    g.console = { log: () => {} };
    Object.assign(g, { RESOURCE_ENERGY: 'energy', RESOURCE_BATTERY: 'battery', RESOURCE_SILICON: 'silicon', RESOURCE_METAL: 'metal',
        RESOURCE_BIOMASS: 'biomass', RESOURCE_MIST: 'mist', RESOURCE_UTRIUM: 'U', RESOURCE_HYDROGEN: 'H', RESOURCE_OXYGEN: 'O',
        RESOURCE_LEMERGIUM: 'L', RESOURCE_KEANIUM: 'K', RESOURCE_ZYNTHIUM: 'Z', RESOURCE_CATALYST: 'X', RESOURCE_GHODIUM: 'G',
        RESOURCE_UTRIUM_BAR: 'utrium_bar', RESOURCE_WIRE: 'wire', RESOURCE_SWITCH: 'switch', ORDER_BUY: 'buy', ORDER_SELL: 'sell' });
    g.BODYPART_COST = { work: 100, carry: 50, move: 50 };
    g.COMMODITIES = {
        utrium_bar: { amount: 100, cooldown: 20, components: { U: 500, energy: 200 } },
        U: { amount: 500, cooldown: 20, components: { utrium_bar: 100, energy: 200 } },
        wire: { amount: 20, cooldown: 8, components: { utrium_bar: 20, silicon: 100, energy: 40 } },
        switch: { level: 1, amount: 5, cooldown: 70, components: { wire: 40, oxidant: 95, utrium_bar: 35, energy: 20 } },
        battery: { amount: 50, cooldown: 10, components: { energy: 600 } },
        energy: { amount: 500, cooldown: 10, components: { battery: 50 } },
    };
    const coords = name => { const m = /^([WE])(\d+)([NS])(\d+)$/.exec(name); return [(m[1] === 'W' ? -1 : 1) * +m[2], (m[3] === 'N' ? -1 : 1) * +m[4]]; };
    const distance = (a, b) => { const [ax, ay] = coords(a), [bx, by] = coords(b); return Math.max(Math.abs(ax - bx), Math.abs(ay - by)); };
    g.Game.map = { getRoomLinearDistance: distance, findRoute: (a, b) => new Array(distance(a, b)).fill({}), hasTerminalConnection: () => true };
    const objects = {};
    g.Game.getObjectById = id => objects[id] || null;
    const home = { name: 'E18S22', energyCapacityAvailable: capacity, controller: { my: true, level: 6 },
        terminal: { id: 't', my: true, cooldown: 0, store: storeOf(terminal) },
        storage: { id: 's', my: true, store: storeOf(storage, 1000000) }, find: () => [] };
    objects.t = home.terminal;
    objects.s = home.storage;
    if (factory) {
        home.factory = objects.f = Object.assign({ id: 'f', cooldown: 0, produced: [] }, factory, { store: storeOf(factory.store || {}, 50000) });
        home.factory.produce = res => { home.factory.produced.push(res); return g.OK; };
        g.Memory.factoryList = { E18S22: ['f'] };
    }
    g.Game.rooms = { E18S22: home };
    g.Game.creeps = {};
    g.Game.flags = {};
    g.Memory.CurrentRoomEnergy = ['E18S22', capacity];
    g.setSpawnBusy = s => { s.busy = true; };
    g.isSpawnBusy = s => !!s.busy;
    const deals = [];
    g.Game.market = { credits: 0, orders: {}, getAllOrders: () => g.__orders || [], calcTransactionCost: () => 10,
        deal: (id, n, room) => { deals.push([id, n, room]); return g.OK; } };
    return { h, g, home, deals, objects, c: h.load('system.commodities') };
}

// A visible highway room with one deposit.
function highwayRoom(g, name, { cd = 5, nest = false, type = 'silicon' } = {}) {
    const flags = g.Game.flags;
    const deposit = { id: 'd1', depositType: type, lastCooldown: cd, ticksToDecay: 40000, pos: { x: 10, y: 20 } };
    const room = { name, find: t => (t === g.FIND_DEPOSITS ? [deposit] : t === g.FIND_HOSTILE_STRUCTURES && nest ? [{}] : []),
        createFlag: (x, y, flagName) => { flags[flagName] = { name: flagName, pos: { x, y, roomName: name } }; return flagName; } };
    g.Game.rooms[name] = room;
    return room;
}

test('a visible highway deposit is recorded and flagged for the nearest home that can mine it', () => {
    const { g, c } = world();
    highwayRoom(g, 'E20S22');
    c.observe();
    assert.equal(g.Memory.deposits.E20S22.list[0].type, 'silicon');
    assert.deepEqual(Object.keys(g.Game.flags), ['E18S22FarMineral']);
    assert.equal(g.Game.flags.E18S22FarMineral.pos.roomName, 'E20S22');
    g.Game.time += 100;
    c.observe();
    assert.equal(Object.keys(g.Game.flags).length, 1, 'one flag per room');
    assert.equal(c.isHighway('E18S22'), false);
    assert.equal(c.isHighway('E20S22') && c.isHighway('E15S20') && c.isHighway('W0N5'), true);
});

test('no deposit flag for a slow deposit, a raider nest, a room too far, or off the Seasonal World', () => {
    let w = world();
    highwayRoom(w.g, 'E20S22', { cd: 40 });
    highwayRoom(w.g, 'E20S23', { nest: true });
    highwayRoom(w.g, 'E30S22');
    w.c.observe();
    assert.equal(Object.keys(w.g.Game.flags).length, 0);
    assert.equal(w.g.Memory.deposits.E20S23.nest, true);
    w = world({ capacity: 800 });
    highwayRoom(w.g, 'E20S22');
    w.c.observe();
    assert.equal(Object.keys(w.g.Game.flags).length, 0, 'a home without energy for a miner mines nothing');
    w = world({ shard: 'shard2' });
    highwayRoom(w.g, 'E20S22');
    w.c.run();
    assert.equal(w.g.Memory.deposits, undefined);
});

test('a home spawns one deposit miner per flag, scaled to its energy, then scouts the highway rooms around it', () => {
    const scoutCalls = [];
    const { g, c } = world({ overrides: {
        'spawn.BuildInstruction': { run: (s, role, params) => { scoutCalls.push([role, params]); s.busy = true; } },
        'spawn.essentials': { ok: () => true },
        'runtime.cpuGovernor': { allows: () => true },
    } });
    const orders = [];
    const spawn = { id: 'sp', name: 'Spawn1', spawnCreep: (body, name, opts) => { orders.push({ body, name, memory: opts.memory }); return g.OK; } };
    g.Game.flags.E18S22FarMineral = { name: 'E18S22FarMineral', pos: { x: 10, y: 20, roomName: 'E20S22' } };
    assert.equal(c.spawn(spawn, g.Game.rooms.E18S22, 1), true);
    assert.equal(orders[0].memory.priority, 'farMineralMiner');
    assert.equal(orders[0].memory.storageSource, 't');
    assert.equal(orders[0].body.length, 30, '2,300 energy: 3 sets (9 WORK, 6 CARRY, 15 MOVE)');
    assert.equal(orders[0].body.filter(p => p === 'work').length, 9);
    g.Game.creeps.m = { memory: orders[0].memory };
    spawn.busy = false;
    const targets = c.scoutTargets('E18S22');
    assert.ok(targets.length > 0 && targets.every(c.isHighway), 'scouts only highway rooms');
    assert.equal(g.Game.map.getRoomLinearDistance('E18S22', targets[0]), 2, 'nearest first');
    assert.ok(!targets.includes('E18S22') && targets.length <= 20);
    g.Memory.observerList = { E18S22: [] };
    assert.equal(c.spawn(spawn, g.Game.rooms.E18S22, 1), true, 'the miner is out: a scout');
    assert.equal(orders.length, 1);
    assert.equal(scoutCalls[0][0], 'farScout');
    assert.deepEqual(scoutCalls[0][1], targets);
    spawn.busy = false;
    assert.equal(c.spawn(spawn, g.Game.rooms.E18S22, 1), false, 'not again for a while');
    g.Game.time += 3000;
    g.Memory.observerList = { E18S22: ['obs'] };
    assert.equal(c.spawn(spawn, g.Game.rooms.E18S22, 1), false, 'a home with an observer needs no scout');
});

test('the factory makes the best product it holds every input for; bars from minerals only above the keep', () => {
    const w = world({ storage: { energy: 50000, U: 8000, silicon: 1000 }, terminal: { utrium_bar: 100 },
        factory: { store: { energy: 1000, utrium_bar: 20, silicon: 100 } } });
    assert.equal(w.c.plan(w.home), 'wire', 'deposit goods before bars');
    assert.equal(w.c.runFactory(w.home), w.g.OK);
    assert.deepEqual(w.home.factory.produced, ['wire']);
    // No silicon: bars, from the minerals above 5,000.
    const b = world({ storage: { energy: 50000, U: 5600 }, factory: { store: { energy: 1000 } } });
    assert.equal(b.c.plan(b.home), 'utrium_bar');
    const none = world({ storage: { energy: 50000, U: 5200 }, factory: { store: {} } });
    assert.equal(none.c.plan(none.home), null, 'U under 5,500: kept');
    assert.equal(none.c.runFactory(none.home), null);
});

test('the lab worker hauls products out and inputs in', () => {
    const w = world({ storage: { energy: 50000, silicon: 3000 }, terminal: { utrium_bar: 500 },
        factory: { store: { energy: 1000, wire: 400 } } });
    let task = w.c.haulTask(w.home, 500);
    assert.deepEqual([task.from.id, task.to.id, task.resource, task.amount], ['f', 't', 'wire', 400], 'products out first, to the terminal');
    w.home.factory.store.wire = 0;
    task = w.c.haulTask(w.home, 500);
    assert.equal(task.to.id, 'f');
    assert.ok(['utrium_bar', 'silicon'].includes(task.resource));
    assert.ok(task.amount <= 500);
});

test('products are sold to the best connected NPC buy order; inputs the factory can still use are kept', () => {
    const w = world({ terminal: { energy: 10000, wire: 300, utrium_bar: 400, silicon: 5000 }, factory: { store: {} } });
    w.g.__orders = [
        { id: 'cheap', type: 'buy', resourceType: 'wire', amount: 1000, price: 1, roomName: 'E25S25' },
        { id: 'best', type: 'buy', resourceType: 'wire', amount: 100, price: 5, roomName: 'E25S25' },
        { id: 'bars', type: 'buy', resourceType: 'utrium_bar', amount: 1000, price: 9, roomName: 'E25S25' },
        { id: 'raw', type: 'buy', resourceType: 'silicon', amount: 1000, price: 9, roomName: 'E25S25' },
    ];
    w.g.Game.market.getAllOrders = filter => w.g.__orders.filter(o => o.type === filter.type && o.resourceType === filter.resourceType);
    assert.equal(w.c.sell(), 1);
    assert.deepEqual(w.deals[0], ['best', 100, 'E18S22'], 'the best price; bars are kept for wire (silicon here), raw silicon is no product');
    assert.equal(w.c.sellable(w.home, 'utrium_bar'), false);
    w.home.terminal.store.silicon = 0;
    assert.equal(w.c.sellable(w.home, 'utrium_bar'), true, 'no silicon to make wire with: bars sell');
    assert.equal(w.c.sellable(w.home, 'U'), false, 'never a base mineral');
    // A disconnected trader is no buyer.
    w.g.Game.map.hasTerminalConnection = () => false;
    w.home.terminal.cooldown = 0;
    assert.equal(w.c.bestBid('E18S22', 'wire'), null);
    // Off the Seasonal World nothing is sold here.
    const mmo = world({ shard: 'shard2', terminal: { energy: 10000, wire: 300 } });
    mmo.g.__orders = w.g.__orders;
    assert.equal(mmo.c.sell(), 0);
});

test('the deposit miner body scales 3:2:5 sets up to the old 50-part body', () => {
    const { h } = world();
    const far = h.load('spawn.BuildFarCreeps');
    assert.equal(far.depositMinerBody(1300).length, 20);
    const full = far.depositMinerBody(10000);
    assert.equal(full.length, 50);
    assert.deepEqual([full.filter(p => p === 'work').length, full.filter(p => p === 'carry').length, full.filter(p => p === 'move').length], [15, 10, 25]);
});
