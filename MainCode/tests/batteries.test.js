const test = require('node:test');
const assert = require('node:assert/strict');
const { harness, plain } = require('./harness');

const BATTERY = 'RESOURCE_BATTERY';

function storeOf(contents, capacity) {
    const store = Object.assign({}, contents);
    const used = () => Object.keys(store).reduce((a, k) => a + (typeof store[k] === 'number' ? store[k] : 0), 0);
    Object.defineProperties(store, {
        getFreeCapacity: { value: () => capacity - used() },
        getUsedCapacity: { value: () => used() },
    });
    return store;
}

// Rooms: { name: { level, storage: {...}, terminal: {...}, factory: {...} | null } }
function world(spec) {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    g.RESOURCE_ENERGY = 'energy';
    const objects = {};
    const produced = [], sent = [];
    for (const [name, r] of Object.entries(spec)) {
        const room = { name, controller: { my: true, level: r.level || 8 } };
        room.storage = { id: name + 's', room, store: storeOf(r.storage || {}, r.storageCap || 1000000) };
        room.terminal = { id: name + 't', room, cooldown: 0, store: storeOf(r.terminal || {}, 300000),
            send: (res, n, to) => { sent.push([name, res, n, to]); room.terminal.cooldown = 10; return g.OK; } };
        objects[room.storage.id] = room.storage;
        objects[room.terminal.id] = room.terminal;
        if (r.factory !== null) {
            const f = { id: name + 'f', room, cooldown: 0, store: storeOf(r.factory || {}, 50000),
                produce: res => { produced.push([name, res]); return g.OK; } };
            objects[f.id] = f;
            g.Memory.factoryList[name] = [f.id];
        }
        g.Game.rooms[name] = room;
    }
    g.Game.getObjectById = id => objects[id] || null;
    g.Game.market.calcTransactionCost = n => Math.ceil(n * 0.3);
    return { h, g, rooms: g.Game.rooms, objects, produced, sent, b: h.load('system.batteries') };
}

test('a rich RCL8 room makes batteries above reserve + 100k and stops at reserve + 50k', () => {
    const { b, rooms, produced } = world({ A: { storage: { energy: 340000 }, terminal: { energy: 20000 }, factory: { energy: 5000 } } });
    assert.equal(b.mode(rooms.A), 'make', '360k liquid: over the 350k line');
    b.runFactory(rooms.A);
    assert.deepEqual(plain(produced), [['A', BATTERY]]);
    rooms.A.storage.store.energy = 290000;   // 310k: inside the band, keeps making
    assert.equal(b.mode(rooms.A), 'make');
    rooms.A.storage.store.energy = 270000;   // 290k: under 300k
    assert.equal(b.mode(rooms.A), null);
    rooms.A.storage.store.energy = 320000;   // 340k: not back over 350k yet
    assert.equal(b.mode(rooms.A), null);
});

test('the stockpile stops at its target, unless the storage is tight (then up to the cap); never below RCL8', () => {
    const full = world({ A: { storage: { energy: 500000, [BATTERY]: 45000 }, terminal: { [BATTERY]: 5000 } } });
    assert.equal(full.b.mode(full.rooms.A), null, '50k batteries: target reached');
    const tight = world({ A: { storage: { energy: 500000, [BATTERY]: 45000, RESOURCE_HYDROGEN: 300000 }, terminal: { [BATTERY]: 5000 } } });
    assert.equal(tight.b.mode(tight.rooms.A), 'make', 'storage under 200k free: keep banking');
    const rcl7 = world({ A: { level: 7, storage: { energy: 500000 } } });
    assert.equal(rcl7.b.mode(rcl7.rooms.A), null);
    const noFactory = world({ A: { storage: { energy: 500000 }, factory: null } });
    assert.equal(noFactory.b.mode(noFactory.rooms.A), null);
});

test('a room under its reserve cracks batteries (under 250k, until 275k); mules stop filling its factory', () => {
    const { b, rooms, produced } = world({ A: { storage: { energy: 240000, [BATTERY]: 3000 }, factory: { [BATTERY]: 500 } } });
    assert.equal(b.mode(rooms.A), 'crack');
    b.runFactory(rooms.A);
    assert.deepEqual(plain(produced), [['A', 'energy']]);
    assert.equal(b.factoryEnergyCap(rooms.A), 0);
    rooms.A.storage.store.energy = 270000;
    assert.equal(b.mode(rooms.A), 'crack', 'hysteresis');
    rooms.A.storage.store.energy = 275000;
    assert.equal(b.mode(rooms.A), null);
    assert.equal(b.factoryEnergyCap(rooms.A), b.FACTORY_ENERGY);
    rooms.A.storage.store.energy = 260000;
    assert.equal(b.mode(rooms.A), null, 'over the reserve: not again yet');
    const none = world({ A: { storage: { energy: 80000 } } });
    assert.equal(none.b.mode(none.rooms.A), null, 'no batteries: nothing to crack');
});

test('defending: cracks from reserve + 50k and makes none', () => {
    const { b, g, rooms } = world({ A: { storage: { energy: 280000, [BATTERY]: 10000 } } });
    assert.equal(b.mode(rooms.A), null, '280k: fine in peace');
    g.Memory.roomsUnderAttack = ['A'];
    assert.equal(b.mode(rooms.A), 'crack');
    const rich = world({ A: { storage: { energy: 600000 } } });
    rich.g.Memory.roomsUnderAttack = ['A'];
    assert.equal(rich.b.mode(rich.rooms.A), null);
});

test('lab worker hauling: batteries out of the factory; while cracking, energy out and batteries in', () => {
    const making = world({ A: { storage: { energy: 400000 }, factory: { energy: 5000, [BATTERY]: 1200 } } });
    making.b.mode(making.rooms.A);
    let task = making.b.haulTask(making.rooms.A, 1000);
    assert.deepEqual([task.from.id, task.to.id, task.resource, task.amount], ['Af', 'As', BATTERY, 1000]);
    making.objects.Af.store[BATTERY] = 0;
    making.objects.Af.store.energy = 500;
    task = making.b.haulTask(making.rooms.A, 1000);
    assert.deepEqual([task.from.id, task.to.id, task.resource], ['As', 'Af', 'energy'], 'feeds a dry factory while making');

    const cracking = world({ A: { storage: { energy: 50000, [BATTERY]: 8000 }, factory: { energy: 1500, [BATTERY]: 200 } } });
    cracking.b.mode(cracking.rooms.A);
    task = cracking.b.haulTask(cracking.rooms.A, 1000);
    assert.deepEqual([task.from.id, task.to.id, task.resource, task.amount], ['Af', 'As', 'energy', 1000]);
    cracking.objects.Af.store.energy = 0;
    task = cracking.b.haulTask(cracking.rooms.A, 1000);
    assert.deepEqual([task.from.id, task.to.id, task.resource, task.amount], ['As', 'Af', BATTERY, 1000]);
});

test('lab worker runs a battery move: withdraw, then deliver', () => {
    const { h, g, rooms } = world({ A: { storage: { energy: 400000 }, terminal: { energy: 30000 }, factory: { energy: 5000, [BATTERY]: 1000 } } });
    g.Memory.mineralList.A = [];
    g.Memory.nukerList.A = [];
    h.load('system.batteries').mode(rooms.A);
    const calls = [];
    const creep = { name: 'lw', room: rooms.A, ticksToLive: 1000, carryCapacity: 1000,
        memory: { priority: 'labWorker', deathWarn: 0, factory: 'Af', trimCheck: Infinity },
        carry: {}, store: storeOf({}, 1000),
        pos: { x: 25, y: 25, findInRange: () => [], lookFor: () => [], isNearTo: () => true },
        withdraw: (t, r, n) => { calls.push(['withdraw', t.id, r, n]); return g.OK; },
        transfer: (t, r) => { calls.push(['transfer', t.id, r]); return g.OK; },
        drop: () => g.OK, travelTo: t => calls.push(['travelTo', t.id]), say: () => {}, move: () => {} };
    rooms.A.find = () => [];
    rooms.A.lookForAt = () => [];
    h.load('creep.labWorker').run(creep);
    assert.deepEqual(plain(calls)[0], ['withdraw', 'Af', BATTERY, 1000]);
    assert.equal(creep.memory.batteryTo, 'As');
    creep.carry = { [BATTERY]: 1000 };
    calls.length = 0;
    h.load('creep.labWorker').run(creep);
    assert.deepEqual(plain(calls).find(c => c[0] === 'transfer'), ['transfer', 'As', BATTERY]);
});

test('energy queue: batteries count toward the target where they can be cracked, not when nearly dry or defending', () => {
    const { b, g, rooms } = world({ A: { storage: { energy: 120000, [BATTERY]: 20000 } } });
    assert.equal(b.stockCredit(rooms.A), 200000);
    rooms.A.storage.store.energy = 40000;
    assert.equal(b.stockCredit(rooms.A), 0, 'under 50k: it needs energy faster than it can crack');
    rooms.A.storage.store.energy = 120000;
    g.Memory.roomsUnderAttack = ['A'];
    assert.equal(b.stockCredit(rooms.A), 0);
});

test('a requesting RCL8 room with a factory is sent batteries, and energy donors leave it to the battery donor', () => {
    const { b, g, rooms, sent } = world({
        D: { storage: { energy: 300000, [BATTERY]: 25000 }, terminal: { energy: 50000, [BATTERY]: 10000 } },
        R: { storage: { energy: 120000 }, terminal: { energy: 10000 } },
        E: { storage: { energy: 400000 }, terminal: { energy: 60000 }, factory: null },
    });
    g.Memory.energyNeedRooms = ['R'];
    assert.equal(b.receives(rooms.R), true);
    assert.equal(b.awaitsBatteries('R'), true, 'energy donor E skips R');
    assert.equal(b.serve(rooms.E, 'R'), false, 'E has no batteries');
    assert.equal(b.serve(rooms.D, 'R'), true);
    assert.deepEqual(plain(sent), [['D', BATTERY, b.BATCH, 'R']]);
    assert.equal(b.spare(rooms.D), 0, 'terminal on cooldown now');
});

test('no batteries for a room nearly dry, defending, holding plenty, or without a factory; donors keep their own', () => {
    const base = () => world({
        D: { storage: { energy: 300000, [BATTERY]: 25000 }, terminal: { energy: 50000, [BATTERY]: 10000 } },
        R: { storage: { energy: 120000 }, terminal: { energy: 10000 } },
        N: { storage: { energy: 120000 }, terminal: { energy: 10000 }, factory: null },
    });
    let w = base();
    w.rooms.R.storage.store.energy = 30000;
    assert.equal(w.b.receives(w.rooms.R), false, 'nearly dry: energy instead');
    assert.equal(w.b.awaitsBatteries('R'), false);
    w = base();
    w.g.Memory.roomsUnderAttack = ['R'];
    assert.equal(w.b.receives(w.rooms.R), false);
    w = base();
    w.rooms.R.storage.store[BATTERY] = 20000;
    assert.equal(w.b.receives(w.rooms.R), false, 'at the receive cap');
    w = base();
    assert.equal(w.b.receives(w.rooms.N), false);
    w = base();
    w.rooms.D.storage.store[BATTERY] = 500;   // 10.5k in all: 500 above the keep
    assert.equal(w.b.spare(w.rooms.D), 0);
    w = base();
    w.g.Memory.energyNeedRooms = ['D'];
    assert.equal(w.b.spare(w.rooms.D), 0, 'a room asking for energy gives none');
});

test('mineral budget never dumps the battery stockpile', () => {
    const { h, rooms } = world({ A: { storage: { energy: 10000, [BATTERY]: 60000 } } });
    assert.equal(h.load('system.mineralBudget').keepFloor(rooms.A, BATTERY), h.load('system.batteries').KEEP_MAX);
});

// A room earning 20 a tick more than it spends (energyFlow averages, trusted).
function profit(g, name, net = 20) {
    g.Memory.energyFlow = g.Memory.energyFlow || {};
    g.Memory.energyFlow[name] = { n: 100, in: 40 + net, sp: 10, up: 15, bu: 5, re: 10, nb: 0, bank: 0, t: 1 };
}
// A market: buy orders, price history, and the calls made.
function withMarket(g, { bids = [], history = {} } = {}) {
    const calls = [];
    Object.assign(g.Game.market, {
        credits: 10000000, orders: {},
        getAllOrders: ({ resourceType, type }) => bids.filter(o => o.resourceType === resourceType && o.type === type),
        getHistory: res => history[res] || [],
        deal: (id, n, room) => { calls.push(['deal', id, n, room]); return g.OK; },
        createOrder: p => { calls.push(['create', plain(p)]); return g.OK; },
        changeOrderPrice: () => g.OK, cancelOrder: id => { calls.push(['cancel', id]); return g.OK; },
    });
    return calls;
}

test('a profitable room with somewhere to sell makes 25k batteries past its stockpile', () => {
    const w = world({ A: { storage: { energy: 400000, [BATTERY]: 50000 } } });
    withMarket(w.g);
    assert.equal(w.b.mode(w.rooms.A), null, 'not profitable: stockpile full');
    profit(w.g, 'A');
    assert.equal(w.b.goalOf(w.rooms.A), w.b.BATTERY_TARGET + w.b.SELL_STOCK);
    assert.equal(w.b.mode(w.rooms.A), 'make');
    w.rooms.A.storage.store[BATTERY] = 75000;
    assert.equal(w.b.mode(w.rooms.A), null, 'sale stock made');
    profit(w.g, 'A', 2);
    assert.equal(w.b.goalOf(w.rooms.A), w.b.BATTERY_TARGET, 'barely breaking even: stockpile only');
    const noMarket = world({ A: { storage: { energy: 400000, [BATTERY]: 50000 } } });
    profit(noMarket.g, 'A');
    assert.equal(noMarket.b.goalOf(noMarket.rooms.A), noMarket.b.BATTERY_TARGET, 'nowhere to sell (no market)');
});

test('batteries for sale: above the stockpile, none while cracking, defending or asking for energy', () => {
    const w = world({ A: { storage: { energy: 400000, [BATTERY]: 60000 }, terminal: { [BATTERY]: 10000 } } });
    assert.equal(w.b.forSale(w.rooms.A), 20000);
    w.g.Memory.energyNeedRooms = ['A'];
    assert.equal(w.b.forSale(w.rooms.A), 0);
    w.g.Memory.energyNeedRooms = [];
    w.g.Memory.roomsUnderAttack = ['A'];
    assert.equal(w.b.forSale(w.rooms.A), 0);
    const low = world({ A: { storage: { energy: 100000, [BATTERY]: 60000 } } });
    low.b.mode(low.rooms.A);
    assert.equal(low.b.forSale(low.rooms.A), 0, 'cracking');
    assert.equal(low.h.load('system.mineralBudget').keepFloor(low.rooms.A, BATTERY), low.b.KEEP_MAX, 'sale stock is not dumped');
});

test('market: surplus batteries go into a bid worth their energy, else a sell order; not on a TabTrade shard', () => {
    const terminalSurplus = () => world({ A: { storage: { energy: 400000, [BATTERY]: 60000 }, terminal: { energy: 50000, [BATTERY]: 10000 } } });
    const history = { energy: [{ avgPrice: 1, volume: 10 }] };   // a battery takes 12 energy: floor 12
    const bid = (id, price) => ({ id, type: 'ORDER_BUY', resourceType: BATTERY, price, amount: 50000, remainingAmount: 50000, roomName: 'B' });

    let w = terminalSurplus();
    let calls = withMarket(w.g, { bids: [bid('cheap', 10), bid('good', 15)], history });
    w.h.load('system.market').sellBatteries();
    assert.deepEqual(plain(calls), [['deal', 'good', 10000, 'A']]);

    w = terminalSurplus();
    calls = withMarket(w.g, { bids: [bid('cheap', 10)], history });
    w.h.load('system.market').sellBatteries();
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], 'create');
    assert.equal(calls[0][1].totalAmount, 10000);
    assert.ok(calls[0][1].price >= 12, 'never under the energy it took');

    w = terminalSurplus();
    calls = withMarket(w.g, { bids: [bid('good', 15)], history });
    w.g.Game.shard.name = 'shardX';
    w.h.load('system.market').sellBatteries();
    assert.deepEqual(plain(calls), [], 'shardX: allies through TabTrade instead');
    assert.equal(w.h.load('system.tabTrade').spareIn(w.rooms.A, BATTERY), 20000, 'offered to the allies');
});
