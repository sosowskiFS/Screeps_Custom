const test = require('node:test');
const assert = require('node:assert/strict');
const { harness, plain } = require('./harness');

function lab(id, x, y, store = {}) {
    const mineral = Object.keys(store).find(r => r !== 'energy' && store[r] > 0);
    return { id, pos: { x, y }, store: Object.assign({ energy: 2000 }, store), mineralType: mineral, mineralAmount: mineral ? store[mineral] : 0,
        energy: 2000, mineralCapacity: 3000, cooldown: 0 };
}

function setup(labs, { creeps = [], level = 7, job = { p: 'RESOURCE_HYDROXIDE', a: 'RESOURCE_HYDROGEN', b: 'RESOURCE_OXYGEN' }, terminal = {} } = {}) {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    g.CREEP_LIFE_TIME = 1500;
    const byId = Object.fromEntries(labs.map(l => [l.id, l]));
    const room = { name: 'R', controller: { my: true, level }, terminal: { id: 'terminal', store: terminal }, storage: { id: 'storage', store: {} },
        find: type => (type === g.FIND_MY_CREEPS ? creeps : []) };
    g.Game.rooms.R = room;
    g.Game.getObjectById = id => byId[id] || null;
    g.Memory.labList.R = labs.map(l => l.id);
    g.Memory.labJobs = job ? { R: job } : {};
    return { h, g, room, layout: h.load('system.labLayout') };
}

test('arrange: the reagent pair that reaches the most labs; labs out of reach hold the boosts', () => {
    // E18N22-like: two clusters; find order put the reagents in different clusters.
    const labs = [lab('a', 4, 35), lab('b', 6, 31), lab('c', 4, 30), lab('d', 5, 28), lab('e', 8, 40),
        lab('f', 2, 38), lab('g', 9, 38), lab('h', 10, 38), lab('i', 7, 40), lab('j', 10, 40)];
    const { layout } = setup(labs);
    const order = layout.arrange(labs, false).map(l => l.id);
    const at = Object.fromEntries(labs.map(l => [l.id, l.pos]));
    const near = (p, q) => Math.max(Math.abs(p.x - q.x), Math.abs(p.y - q.y)) <= 2;
    const reached = order.slice(5).filter(id => near(at[id], at[order[3]]) && near(at[id], at[order[4]]));
    assert.equal(reached.length, 3, 'three outputs in reach (none with the old pair): ' + order);
    assert.deepEqual(order.slice(5, 8).sort(), reached.sort(), 'outputs in reach first');
    for (const id of order.slice(0, 3)) assert.ok(!(near(at[id], at[order[3]]) && near(at[id], at[order[4]])), 'boost lab out of reach: ' + id);
    assert.equal(new Set(order).size, 10);
});

test('arrange keeps a planned stamp pair when no pair reaches more', () => {
    const stamp = [[10, 10], [11, 10], [12, 10], [10, 11], [12, 11], [10, 12], [11, 12]];
    const labs = [lab('b1', 30, 30), lab('b2', 31, 30), lab('b3', 32, 30), ...stamp.map(([x, y], n) => lab('s' + n, x, y))];
    const { layout } = setup(labs);
    assert.deepEqual(plain(layout.arrange(labs, true).map(l => l.id)), labs.map(l => l.id));
});

// A 10-lab block every lab of which is within 2 of the reagents (labs 3 and 4 at the centre).
function block(stores = {}) {
    const tiles = [[10, 10], [11, 10], [12, 10], [11, 11], [11, 12], [10, 11], [12, 11], [10, 12], [12, 12], [13, 11]];
    return tiles.map(([x, y], n) => lab('L' + n, x, y, stores['L' + n] || {}));
}

test('a boost lab in reach reacts while nobody wants its boost, and switches back for an upgrader', () => {
    const labs = block();
    const upgrader = { memory: { priority: 'upgrader' } };
    const { g, room, layout } = setup(labs, { creeps: [], terminal: { RESOURCE_CATALYZED_GHODIUM_ACID: 3000 } });
    assert.deepEqual([...layout.flexIndices('R')], [0, 1, 2]);
    assert.deepEqual([...layout.reacting('R')].sort(), [0, 1, 2], 'no defenders, repairers or upgraders wanting boosts');
    assert.equal(layout.reactionLabs('R').length, 8, '5 outputs and 3 boost labs');
    // An upgrader is spawning: the XGH2O lab (index 1) goes back to boosting, the others react on.
    room.find = type => (type === g.FIND_MY_CREEPS ? [upgrader] : []);
    g.Game.time++;
    assert.deepEqual([...layout.reacting('R')].sort(), [0, 2]);
    assert.equal(layout.boostPending(room, g.RESOURCE_CATALYZED_GHODIUM_ACID, 450), true, 'not loaded yet');
    // Boosted: it stays a boost lab FLEX_HOLD ticks, then reacts again.
    upgrader.memory.hasBoosted = true;
    g.Game.time++;
    assert.deepEqual([...layout.reacting('R')].sort(), [0, 2], 'held');
    g.Game.time += layout.FLEX_HOLD;
    assert.deepEqual([...layout.reacting('R')].sort(), [0, 1, 2]);
    // Without XGH2O in the room the upgrader cannot be boosted: the lab is not flushed for it.
    upgrader.memory.hasBoosted = false;
    room.terminal.store = {};
    g.Game.time++;
    assert.deepEqual([...layout.reacting('R')].sort(), [0, 1, 2]);
    // War staging: every boost lab holds boosts.
    g.Game.flags.RWarBoosts = {};
    g.Game.time++;
    assert.deepEqual([...layout.reacting('R')], []);
});

test('reactions run in every lab in reach, flex boost labs included; leased labs and labs out of reach do not', () => {
    const labs = block({ L3: { RESOURCE_HYDROGEN: 1000 }, L4: { RESOURCE_OXYGEN: 1000 } });
    labs.push(lab('far', 40, 40));
    const { h, g } = setup(labs);
    const calls = [];
    for (const l of labs) l.runReaction = () => { calls.push(l.id); return 0; };
    h.load('system.industry').manageLabOperations(g.Game.rooms.R);
    assert.deepEqual(plain(calls).sort(), ['L0', 'L1', 'L2', 'L5', 'L6', 'L7', 'L8', 'L9']);
});

test('lab worker: a reacting boost lab is emptied like an output; a switched one gets one trip of its boost', () => {
    const labs = block({ L0: { RESOURCE_HYDROXIDE: 1200 }, L3: { RESOURCE_HYDROGEN: 2500 }, L4: { RESOURCE_OXYGEN: 2500 } });
    const { h, g, room } = setup(labs, { terminal: { RESOURCE_CATALYZED_GHODIUM_ACID: 3000, RESOURCE_HYDROGEN: 0, RESOURCE_OXYGEN: 0 } });
    g.Memory.mineralList.R = [];
    const store = s => Object.assign(s, { getFreeCapacity: () => 100000, getUsedCapacity: () => 0 });
    store(room.terminal.store); store(room.storage.store);
    const calls = [];
    const creep = { name: 'lw', room, ticksToLive: 1000, carryCapacity: 1000, memory: { priority: 'labWorker', deathWarn: 0 },
        carry: {}, store: {}, pos: { x: 11, y: 11, findInRange: () => [], lookFor: () => [], isNearTo: () => true, inRangeTo: () => true },
        withdraw: (t, r, n) => { calls.push(['withdraw', t.id, r, n]); return 0; },
        transfer: (t, r) => { calls.push(['transfer', t.id, r]); return 0; },
        travelTo: () => {}, say: () => {}, move: () => {}, drop: () => {} };
    const worker = h.load('creep.labWorker');
    worker.run(creep);
    assert.deepEqual(plain(calls)[0], ['withdraw', 'L0', 'RESOURCE_HYDROXIDE', null], 'the product out of boost lab 1');

    // An upgrader wants XGH2O: lab index 1 (empty) is loaded with FLEX_FILL, not a full lab.
    room.find = type => (type === g.FIND_MY_CREEPS ? [{ memory: { priority: 'upgrader' } }] : []);
    labs[0].store = { energy: 2000 }; labs[0].mineralType = undefined; labs[0].mineralAmount = 0;
    calls.length = 0;
    creep.memory = { priority: 'labWorker', deathWarn: 0 };
    g.Game.time++;
    worker.run(creep);
    const load = plain(calls).find(c => c[0] === 'withdraw');
    assert.deepEqual(load, ['withdraw', 'terminal', 'RESOURCE_CATALYZED_GHODIUM_ACID', 1000]);
});

test('lab worker tops its load up from the other outputs before the terminal trip', () => {
    const labs = block({ L3: { RESOURCE_HYDROGEN: 2500 }, L4: { RESOURCE_OXYGEN: 2500 }, L6: { RESOURCE_HYDROXIDE: 300 }, L7: { RESOURCE_HYDROXIDE: 250 } });
    // Boost labs hold their boosts (wanted: war staging keeps them out of reactions).
    const { h, g, room } = setup(labs);
    g.Memory.mineralList.R = [];
    const store = s => Object.assign(s, { getFreeCapacity: () => 100000, getUsedCapacity: () => 0 });
    store(room.terminal.store); store(room.storage.store);
    const calls = [];
    const creep = { name: 'lw', room, ticksToLive: 1000, carryCapacity: 1000, memory: { priority: 'labWorker', deathWarn: 0 },
        carry: { RESOURCE_HYDROXIDE: 400 }, store: { RESOURCE_HYDROXIDE: 400 },
        pos: { x: 11, y: 11, findInRange: () => [], lookFor: () => [], isNearTo: () => true, inRangeTo: () => true },
        withdraw: (t, r) => { calls.push(['withdraw', t.id, r]); return 0; },
        transfer: (t, r) => { calls.push(['transfer', t.id, r]); return 0; },
        travelTo: () => {}, say: () => {}, move: () => {}, drop: () => {} };
    h.load('creep.labWorker').run(creep);
    assert.deepEqual(plain(calls)[0], ['withdraw', 'L6', 'RESOURCE_HYDROXIDE'], 'more of the product, not the terminal yet');
});


// A lab worker that really carries: withdraw takes all it can from the lab, transfer empties one resource.
function haulCase(labs, { job } = {}) {
    const { h, g, room } = setup(labs, { job: job || { p: 'RESOURCE_HYDROXIDE', a: 'RESOURCE_HYDROGEN', b: 'RESOURCE_OXYGEN' } });
    g.Memory.mineralList.R = [];
    g.Game.flags = {};
    const store = s => Object.assign(s, { getFreeCapacity: () => 100000, getUsedCapacity: () => 0 });
    store(room.terminal.store); store(room.storage.store);
    const held = {};
    const calls = [];
    const creep = { name: 'lw', room, ticksToLive: 1000, carryCapacity: 1000, memory: { priority: 'labWorker', deathWarn: 0 },
        carry: held, store: held, pos: { x: 11, y: 11, findInRange: () => [], lookFor: () => [], isNearTo: () => true, inRangeTo: () => true },
        withdraw: (t, r) => {
            const room_ = 1000 - Object.values(held).reduce((a, b) => a + b, 0);
            const n = Math.min(room_, t.mineralAmount || 0);
            calls.push(['withdraw', t.id, r, n]);
            held[r] = (held[r] || 0) + n;
            t.mineralAmount -= n; t.store[r] -= n;
            if (!t.mineralAmount) t.mineralType = undefined;
            return 0;
        },
        transfer: (t, r) => { calls.push(['transfer', t.id, r]); delete held[r]; return 0; },
        travelTo: () => {}, say: () => {}, move: () => {}, drop: () => {} };
    const worker = h.load('creep.labWorker');
    const run = () => { g.Game.time++; worker.run(creep); };
    return { g, creep, calls, held, run };
}

test('a compound swap empties every lab of its old minerals in one round, several kinds at once, then one terminal trip', () => {
    // The reaction moved to OH; three outputs still hold a little of the old product and an old reagent.
    const labs = block({ L3: { RESOURCE_HYDROGEN: 2500 }, L4: { RESOURCE_OXYGEN: 2500 },
        L6: { RESOURCE_LEMERGIUM_OXIDE: 10 }, L7: { RESOURCE_LEMERGIUM_OXIDE: 40 }, L8: { RESOURCE_LEMERGIUM: 25 } });
    const c = haulCase(labs);
    for (let i = 0; i < 6; i++) c.run();
    const withdrawn = c.calls.filter(x => x[0] === 'withdraw').map(x => x[1]).slice(0, 3).sort();
    assert.deepEqual(withdrawn, ['L6', 'L7', 'L8'], 'all three before any delivery: ' + JSON.stringify(c.calls));
    const firstTransfer = c.calls.findIndex(x => x[0] === 'transfer');
    assert.ok(firstTransfer >= 3, 'no trip to the terminal with 10 in hand');
    assert.deepEqual(c.calls.filter(x => x[0] === 'transfer').map(x => x[2]).sort(), ['RESOURCE_LEMERGIUM', 'RESOURCE_LEMERGIUM_OXIDE']);
    assert.equal(c.calls.filter(x => x[0] === 'transfer')[0][1], 'terminal');
});

test('reaction results: the round starts at the fullest output, not the first in list order with a load', () => {
    const labs = block({ L3: { RESOURCE_HYDROGEN: 2500 }, L4: { RESOURCE_OXYGEN: 2500 },
        L5: { RESOURCE_HYDROXIDE: 300 }, L6: { RESOURCE_HYDROXIDE: 1200 }, L7: { RESOURCE_HYDROXIDE: 2600 } });
    const c = haulCase(labs);
    c.run();
    assert.deepEqual(c.calls[0], ['withdraw', 'L7', 'RESOURCE_HYDROXIDE', 1000], 'the fullest first (L6 comes first in the list)');
    c.run();
    assert.equal(c.calls[1][0], 'transfer', 'full: delivered');
});


test('a round delivers every kind it holds before it goes back to the labs, and moves on the tick it fills up or empties', () => {
    const labs = block({ L3: { RESOURCE_HYDROGEN: 2500 }, L4: { RESOURCE_OXYGEN: 2500 },
        L6: { RESOURCE_LEMERGIUM_OXIDE: 10 }, L7: { RESOURCE_LEMERGIUM: 20 } });
    const c = haulCase(labs);
    const moves = [];
    // The labs are beside each other; the terminal is a walk away.
    c.creep.pos.isNearTo = t => t.id !== 'terminal';
    c.creep.travelTo = t => moves.push([c.calls.length, t.id]);
    c.run();   // L6 or L7
    c.run();   // the other: nothing left to take, so this tick it sets off for the terminal
    assert.deepEqual(c.calls.filter(x => x[0] === 'withdraw').map(x => x[1]).sort(), ['L6', 'L7']);
    assert.deepEqual(moves[moves.length - 1], [2, 'terminal'], 'on its way the tick of its last pickup');
    // At the terminal. Meanwhile the reaction made more product in an output.
    c.creep.pos.isNearTo = () => true;
    Object.assign(labs[5], { mineralType: 'RESOURCE_HYDROXIDE', mineralAmount: 150, store: { energy: 2000, RESOURCE_HYDROXIDE: 150 } });
    c.run();
    c.run();
    const after = c.calls.slice(2).map(x => x[0]);
    assert.deepEqual(after, ['transfer', 'transfer'], 'both kinds handed over before any more pickups: ' + JSON.stringify(c.calls));
    assert.deepEqual(Object.keys(c.held), []);
});


test('boost labs hold a boost only when something wants it: with nothing to react, they are emptied, not loaded (E22N19)', () => {
    // No reaction yet (waiting for its X); boost lab L0 holds XKHO2 nobody is going to boost from.
    const labs = block({ L0: { RESOURCE_CATALYZED_KEANIUM_ALKALIDE: 2500 } });
    const c = haulCase(labs, { job: null });
    c.g.Memory.labJobs = {};
    c.run();
    assert.deepEqual(c.calls[0], ['withdraw', 'L0', 'RESOURCE_CATALYZED_KEANIUM_ALKALIDE', 1000], 'taken out: ' + JSON.stringify(c.calls));
    // Emptied, and plenty in the terminal: not loaded back.
    Object.assign(labs[0], { mineralType: undefined, mineralAmount: 0, store: { energy: 2000 } });
    for (const k of Object.keys(c.held)) delete c.held[k];
    c.calls.length = 0;
    c.creep.room.terminal.store.RESOURCE_CATALYZED_KEANIUM_ALKALIDE = 5000;
    c.run();
    assert.ok(!c.calls.some(x => x[0] === 'withdraw' && x[2] === 'RESOURCE_CATALYZED_KEANIUM_ALKALIDE'), JSON.stringify(c.calls));
});


test('a boost lab whose boost is the reaction product reacts like an output while nobody wants the boost (E22N19)', () => {
    const labs = block({ L3: { RESOURCE_CATALYST: 2500 }, L4: { RESOURCE_KEANIUM_ALKALIDE: 2500 } });
    const { room, layout } = setup(labs, { job: { p: 'RESOURCE_CATALYZED_KEANIUM_ALKALIDE', a: 'RESOURCE_CATALYST', b: 'RESOURCE_KEANIUM_ALKALIDE' } });
    assert.equal(layout.boostMineral('R', 0), 'RESOURCE_CATALYZED_KEANIUM_ALKALIDE', 'lab 0 is the ranged boost lab');
    assert.ok(layout.reacting('R').has(0), 'its boost is the product: it reacts all the same');
    assert.ok(layout.reactionLabs('R').includes(labs[0]));
});
