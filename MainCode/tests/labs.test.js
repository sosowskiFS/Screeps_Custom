const test = require('node:test');
const assert = require('node:assert/strict');
const { harness, plain } = require('./harness');

// Two lab rooms with 6 labs each; `stores` gives each room's terminal contents.
function world(stores) {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    g.RESOURCE_ENERGY = 'energy';
    const objects = {};
    for (const [name, contents] of Object.entries(stores)) {
        const store = Object.assign({}, contents);
        Object.defineProperty(store, 'getFreeCapacity', { value: () => 300000 - Object.values(contents).reduce((a, b) => a + b, 0) });
        g.Game.rooms[name] = { name, controller: { my: true, level: 8 }, terminal: { store } };
        g.Memory.labList[name] = [1, 2, 3, 4, 5, 6].map(i => name + 'lab' + i);
        for (const id of g.Memory.labList[name]) objects[id] = { id, mineralType: undefined, mineralAmount: 0 };
    }
    g.Game.getObjectById = id => objects[id];
    return { h, g, labs: h.load('system.labs'), objects };
}
const R = name => 'RESOURCE_' + name;

test('planner walks recipe trees and gives each room a reaction it can run, preferring local reagents', () => {
    const { g, labs } = world({
        A: { [R('HYDROGEN')]: 10000, [R('OXYGEN')]: 10000 },
        B: { [R('LEMERGIUM')]: 10000, [R('HYDROGEN')]: 10000, [R('CATALYST')]: 10000 },
    });
    const jobs = plain(labs.plan());
    assert.deepEqual(jobs.A, { p: R('HYDROXIDE'), a: R('HYDROGEN'), b: R('OXYGEN'), since: 1 }, 'OH feeds every acid/alkalide');
    assert.notEqual(jobs.B.p, R('LEMERGIUM_HYDRIDE'), 'no LH towards repair XLH2O while combat boosts are short');

    // Next plan keeps the same reactions (no lab flush), even though OH is still first in line.
    g.Game.time = 100;
    assert.deepEqual(plain(labs.plan()), jobs);
});

test('intermediates on hand move production up the chain; met targets free the labs', () => {
    const { g, labs } = world({
        A: { [R('LEMERGIUM_HYDRIDE')]: 6000, [R('HYDROXIDE')]: 6000 },
        B: { [R('LEMERGIUM_ACID')]: 6000, [R('CATALYST')]: 6000 },
    });
    // Combat boosts fully stocked: repair is next.
    for (const res of labs.COMBAT) g.Game.rooms.B.terminal.store[res] = labs.TARGET_PER_ROOM[res] * 2;
    let jobs = plain(labs.plan());
    assert.equal(jobs.A.p, R('LEMERGIUM_ACID'));
    assert.equal(jobs.B.p, R('CATALYZED_LEMERGIUM_ACID'));

    // Every target met twice over: nothing to make, nothing to make for sale either.
    for (const res of Object.keys(labs.TARGET_PER_ROOM)) g.Game.rooms.A.terminal.store[res] = labs.TARGET_PER_ROOM[res] * 2 * 2;
    g.Game.time = labs.MIN_RUN + 100;   // past the minimum run
    jobs = plain(labs.plan());
    assert.deepEqual(jobs, {});
    assert.ok(labs.surplus(R('CATALYZED_LEMERGIUM_ACID')) > 0, 'the excess above 1.5x target is for sale');
});

test('a room keeps finishing a loaded batch after the empire runs out, and overrides pin a reaction', () => {
    // B's ZO is what makes OH worth making (partnerCap): ZHO2 = ZO + OH.
    const { g, labs, objects } = world({ A: { [R('HYDROGEN')]: 5000, [R('OXYGEN')]: 5000 }, B: { [R('ZYNTHIUM_OXIDE')]: 5000 } });
    assert.equal(plain(labs.plan()).A.p, R('HYDROXIDE'));
    // Terminal emptied into the labs: no longer a candidate, but the labs still hold a batch.
    g.Game.rooms.A.terminal.store[R('HYDROGEN')] = 0;
    g.Game.rooms.A.terminal.store[R('OXYGEN')] = 0;
    Object.assign(objects.Alab4, { mineralType: R('HYDROGEN'), mineralAmount: 500 });
    Object.assign(objects.Alab5, { mineralType: R('OXYGEN'), mineralAmount: 500 });
    g.Game.time = 100;
    assert.equal(plain(labs.plan()).A.p, R('HYDROXIDE'));

    g.Memory.labOverride = { B: R('GHODIUM') };
    g.Game.time = 200;
    assert.deepEqual(plain(labs.plan()).B, { p: R('GHODIUM'), a: R('ZYNTHIUM_KEANITE'), b: R('UTRIUM_LEMERGITE'), since: 200 });
});

test('lab reactions follow the plan; terminal logistics request its reagents and drop stale requests', () => {
    const { h, g } = world({ A: {} });
    g.Memory.labJobs = { A: { p: R('HYDROXIDE'), a: R('HYDROGEN'), b: R('OXYGEN') } };
    g.Memory.mineralNeed[R('CATALYST')] = ['A'];
    const terminal = g.Game.rooms.A.terminal;
    terminal.store.energy = 0;
    h.load('market.FindBuyers').run(Object.assign(g.Game.rooms.A, { controller: { level: 5 } }), terminal, []);
    assert.deepEqual(plain(g.Memory.mineralNeed[R('HYDROGEN')]), ['A']);
    assert.deepEqual(plain(g.Memory.mineralNeed[R('OXYGEN')]), ['A']);
    assert.deepEqual(plain(g.Memory.mineralNeed[R('CATALYST')]), [], 'previous reaction\'s reagent no longer requested');
});

test('boosts in priority order; repair no longer waits, upgrade does; spare rooms build boosts past target', () => {
    // Shard2-like: heal well below target, the other combat boosts above it, repair/upgrade nearly empty.
    const names = Array.from({ length: 12 }, (_, i) => 'R' + i);
    const stores = {};
    for (const name of names) stores[name] = { [R('CATALYST')]: 20000, [R('LEMERGIUM_ALKALIDE')]: 20000,
        [R('LEMERGIUM_ACID')]: 20000, [R('GHODIUM_ACID')]: 20000, [R('ZYNTHIUM_ALKALIDE')]: 20000, [R('GHODIUM_ALKALIDE')]: 20000 };
    const { g, labs } = world(stores);
    const n = names.length;
    const set = (res, ratio) => { g.Game.rooms.R0.terminal.store[res] = Math.floor(labs.TARGET_PER_ROOM[res] * n * ratio); };
    for (const res of labs.COMBAT) if (res !== R('CATALYZED_LEMERGIUM_ACID')) set(res, 1.6);
    set(R('CATALYZED_LEMERGIUM_ALKALIDE'), 0.3);   // heal
    set(R('CATALYZED_ZYNTHIUM_ALKALIDE'), 1.2);    // move: above target, lowest of the rest
    set(R('GHODIUM'), 2);
    const jobs = Object.values(plain(labs.plan()));
    const count = p => jobs.filter(j => j.p === R(p)).length;
    assert.equal(count('CATALYZED_LEMERGIUM_ALKALIDE'), 3, 'heal takes the most rooms allowed (12 lab rooms / 4)');
    assert.ok(count('CATALYZED_LEMERGIUM_ACID') >= 1, 'repair is ahead of attack and short: made alongside heal');
    assert.equal(count('CATALYZED_GHODIUM_ACID'), 0, 'no upgrade while a boost ahead of it is short');
    assert.ok(count('CATALYZED_ZYNTHIUM_ALKALIDE') >= 1, 'spare rooms build the next-lowest combat boost: ' + JSON.stringify(jobs.map(j => j.p)));

    // Heal and repair stocked: upgrade is made now.
    set(R('CATALYZED_LEMERGIUM_ALKALIDE'), 1.6);
    set(R('CATALYZED_LEMERGIUM_ACID'), 1.6);
    g.Game.time = labs.MIN_RUN + 100;   // past the minimum run
    const after = Object.values(plain(labs.plan()));
    assert.ok(after.some(j => j.p === R('CATALYZED_GHODIUM_ACID')),
        JSON.stringify(after.map(j => j.p)));
});

// Memory.mineralTotals read 0 everywhere on a fresh global instance until the next 50-tick
// recount (and counted terminals only): the room view's mineral panel showed zeros now and then.
test('mineral totals: whole on any tick of a fresh instance, terminal and storage both, kept 50 ticks', () => {
    const { harness } = require('./harness');
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    g.RESOURCE_ENERGY = 'energy';
    g.Game.time = 1234567;   // not a multiple of 50
    const room = { name: 'A', controller: { my: true }, terminal: { store: { H: 1000, energy: 5 } }, storage: { store: { H: 500, XGHO2: 300 } } };
    g.Game.rooms = { A: room };
    g.Memory.labList = {};
    const labs = h.load('system.labs');
    let t = labs.stockCached();
    assert.equal(t.H, 1500);
    assert.equal(t.XGHO2, 300);
    assert.equal(t.energy, undefined);
    room.terminal.store.H = 9000;
    g.Game.time += 10;
    assert.equal(labs.stockCached().H, 1500, 'cached');
    g.Game.time += 50;
    assert.equal(labs.stockCached().H, 9500, 'refreshed');
});


// A market: prices (avg over a big volume) per resource.
function withMarket(g, prices) {
    g.Game.market.deal = () => g.OK;
    g.Game.market.getHistory = res => (prices[res] !== undefined ? [{ volume: 100000, avgPrice: prices[res] }] : []);
    g.REACTION_TIME = new Proxy({}, { get: () => 10 });
}

test('every target met: rooms make what pays most per tick for sale, until the shard holds a capped amount of it', () => {
    const { g, labs } = world({ A: {}, B: {} });
    for (const res of Object.keys(labs.TARGET_PER_ROOM)) g.Game.rooms.A.terminal.store[res] = labs.TARGET_PER_ROOM[res] * 2 * 2;
    // Inputs for OH (H + O), LO (L + O) and UH (U + H) on hand; OH pays most, then LO.
    Object.assign(g.Game.rooms.B.terminal.store, { [R('HYDROGEN')]: 20000, [R('OXYGEN')]: 20000, [R('LEMERGIUM')]: 20000, [R('UTRIUM')]: 20000 });
    withMarket(g, { [R('HYDROGEN')]: 1, [R('OXYGEN')]: 1, [R('LEMERGIUM')]: 1, [R('UTRIUM')]: 1,
        [R('HYDROXIDE')]: 10, [R('LEMERGIUM_OXIDE')]: 6, [R('UTRIUM_HYDRIDE')]: 3 });
    let jobs = plain(labs.plan());
    const made = Object.values(jobs).map(j => j.p).sort();
    assert.deepEqual(made, [R('HYDROXIDE'), R('HYDROXIDE')].sort(), 'the best margin per tick, both rooms (two rooms a product)');
    assert.equal(jobs.B.profit, 1);
    assert.ok(g.Memory.labForSale[R('HYDROXIDE')], 'remembered: the market sells it');
    assert.ok(labs.sellable().includes(R('HYDROXIDE')));
    // The shard holds its sell line plus the cap: the rooms move on to the next best.
    g.Game.rooms.A.terminal.store[R('HYDROXIDE')] = labs.PROFIT_KEEP + labs.PROFIT_CAP;
    g.Game.time = labs.MIN_RUN + 100;   // past the minimum run
    jobs = plain(labs.plan());
    assert.ok(Object.values(jobs).every(j => j.p !== R('HYDROXIDE')), JSON.stringify(jobs));
    assert.ok(Object.values(jobs).some(j => j.p === R('LEMERGIUM_OXIDE')));
    assert.equal(labs.surplus(R('HYDROXIDE')), labs.PROFIT_CAP, 'what is above its sell line is for sale');
    assert.equal(labs.surplus(R('ZYNTHIUM_OXIDE')), 0, 'never made for sale: never sold');
});

test('inputs only count from storages and terminals, and a job whose inputs never arrive is dropped and not given back for a while', () => {
    const { g, labs, objects } = world({ A: { [R('HYDROGEN')]: 10000, [R('OXYGEN')]: 10000 }, B: {} });
    // B was given OH; its H and O sit in A and (in this test) are never shipped.
    g.Memory.labJobs = { B: { p: R('HYDROXIDE'), a: R('HYDROGEN'), b: R('OXYGEN'), since: 0 } };
    // 5,000 L in a lab of A (not a reagent anyone can ship).
    Object.assign(objects.Alab1, { mineralType: R('LEMERGIUM'), mineralAmount: 5000 });
    const free = labs.freeStock();
    assert.equal(free[R('LEMERGIUM')] || 0, 0);
    g.Game.time = 100;
    labs.plan();
    assert.ok(g.Memory.labStall.B, 'its inputs are not in B: the clock runs');
    g.Game.time = 100 + labs.DRY_TICKS;
    const jobs = plain(labs.plan());
    assert.notEqual(jobs.B && jobs.B.p, R('HYDROXIDE'), 'dropped, and not given back');
    assert.ok(g.Memory.labDry.B[R('HYDROXIDE')] > g.Game.time, 'not for DRY_COOLDOWN');
    assert.equal(jobs.A && jobs.A.p, R('HYDROXIDE'), 'the room holding the inputs makes it');
});


test('a reaction runs its minimum time before demand can take the room away', () => {
    const { g, labs } = world({ A: { [R('HYDROGEN')]: 10000, [R('OXYGEN')]: 10000 }, B: { [R('ZYNTHIUM_OXIDE')]: 10000 } });
    assert.equal(plain(labs.plan()).A.p, R('HYDROXIDE'));
    // Every target met at once: nothing is short any more.
    for (const res of Object.keys(labs.TARGET_PER_ROOM)) g.Game.rooms.B.terminal.store[res] = labs.TARGET_PER_ROOM[res] * 2 * 4;
    g.Game.time = 100;
    assert.equal(plain(labs.plan()).A && plain(labs.plan()).A.p, R('HYDROXIDE'), 'still young: kept');
    g.Game.time = labs.MIN_RUN + 100;
    assert.equal(plain(labs.plan()).A, undefined, 'its time run: released');
});

test('shardX keeps double the T3 boost target (not ghodium) and makes nothing for sale', () => {
    const { g, labs } = world({ A: {}, B: {} });
    const normal = plain(labs.targets(2));
    g.Game.shard.name = 'shardX';
    const war = plain(labs.targets(2));
    for (const res in normal) {
        assert.equal(war[res], res === R('GHODIUM') ? normal[res] : 2 * normal[res], res);
    }
    assert.equal(war[R('CATALYZED_UTRIUM_ACID')], 40000, '10,000 per lab room, doubled');
    assert.deepEqual(plain(labs.profitList({}, {}, war)), []);
    g.Memory.settings = { t3StockFactor: 3 };
    assert.equal(labs.targets(1)[R('CATALYZED_KEANIUM_ALKALIDE')], 30000, 'Memory.settings.t3StockFactor overrides it');
});

test('production order: the quad boosts (ranged, move, heal, tough) scarcest first, then dismantle, repair, attack, then upgrade once all of those are stocked', () => {
    const { labs } = world({ A: {} });
    const T3 = ['CATALYZED_KEANIUM_ALKALIDE', 'CATALYZED_ZYNTHIUM_ALKALIDE', 'CATALYZED_LEMERGIUM_ALKALIDE', 'CATALYZED_GHODIUM_ALKALIDE',
        'CATALYZED_ZYNTHIUM_ACID', 'CATALYZED_LEMERGIUM_ACID', 'CATALYZED_UTRIUM_ACID', 'CATALYZED_GHODIUM_ACID'].map(R);
    assert.deepEqual(plain(labs.PRIORITY), T3);
    const stock = { [R('CATALYST')]: 1e6 };
    for (const p of T3) stock[labs.recipeOf(p).find(x => x !== R('CATALYST'))] = 1e6;   // each one's T2 on hand
    const goal = {};
    for (const p of T3) goal[p] = 1e7;   // everything short; attack nearly empty, ranged nearly full
    stock[R('CATALYZED_UTRIUM_ACID')] = 0;
    stock[R('CATALYZED_KEANIUM_ALKALIDE')] = 9e6;
    const order = plain(labs.candidates(stock, goal, false).list).map(c => c.p).filter(p => T3.includes(p));
    assert.deepEqual(order, [T3[1], T3[2], T3[3], T3[0], T3[4], T3[5], T3[6]],
        'ranged (90% stocked) after the other quad boosts (empty, tied: in PRIORITY order); the rest in fixed order whatever the stock; upgrade waits');
    for (const p of T3.slice(0, 7)) stock[p] = 2e7;
    assert.deepEqual(plain(labs.candidates(stock, goal, false).list).map(c => c.p).filter(p => T3.includes(p)), [T3[7]]);
});

// shardX, 2026-12-06: E17N43's quads drained the tough boost; heal and move were plentiful.
const QB = { tough: R('CATALYZED_GHODIUM_ALKALIDE'), ranged: R('CATALYZED_KEANIUM_ALKALIDE'), move: R('CATALYZED_ZYNTHIUM_ALKALIDE'), heal: R('CATALYZED_LEMERGIUM_ALKALIDE') };
const attackBody = { tough: 16, ranged: 11, move: 10, heal: 13 };   // per member: a quad takes 1,920 / 1,320 / 1,200 / 1,560
function attacking(g) { g.Game.shard.name = 'shardX'; g.Memory.attackQuads = { orders: { E17N43: { phase: 'assault', body: attackBody } } }; }

test('quad boosts in quads\' worth of the running attack: the scarcest first, its whole recipe tree', () => {
    const { g, labs } = world({ A: {} });
    attacking(g);
    const stock = { [QB.tough]: 5320, [QB.ranged]: 30659, [QB.heal]: 55985, [QB.move]: 52390,
        [R('CATALYST')]: 17000, [R('HYDROXIDE')]: 80000, [R('GHODIUM')]: 5000, [R('OXYGEN')]: 20000,
        [R('LEMERGIUM_ALKALIDE')]: 3220, [R('KEANIUM_OXIDE')]: 5000 };
    const supply = plain(labs.quadSupply(stock, labs.targets(3)));
    assert.equal(Math.round(supply[QB.tough] * 10) / 10, 2.8, 'tough: under 3 quads');
    const goal = labs.targets(3);
    const list = plain(labs.candidates(stock, goal, false).list).map(c => c.p);
    assert.equal(list[0], R('GHODIUM_OXIDE'), 'tough\'s line first (GO, for GHO2): ' + JSON.stringify(list));
    assert.ok(list.indexOf(R('KEANIUM_ALKALIDE')) < list.indexOf(R('CATALYZED_LEMERGIUM_ALKALIDE')), 'then ranged, before heal');
    assert.equal(labs.lineOf(R('GHODIUM_OXIDE')), QB.tough);
    assert.equal(labs.lineOf(R('HYDROXIDE')), null, 'OH feeds every line: none');
});

test('a tie never flips production: the line in production stays ahead', () => {
    const { g, labs } = world({ A: {} });
    attacking(g);
    // Exactly as many quads of tough as of ranged.
    const stock = { [QB.tough]: 1920 * 5, [QB.ranged]: 1320 * 5, [QB.heal]: 1560 * 40, [QB.move]: 1200 * 40,
        [R('CATALYST')]: 1e5, [R('GHODIUM_ALKALIDE')]: 1e5, [R('KEANIUM_ALKALIDE')]: 1e5 };
    const goal = labs.targets(1);
    const first = () => plain(labs.candidates(stock, goal, false).list).map(c => c.p).find(p => p === QB.tough || p === QB.ranged);
    g.Memory.labJobs = { A: { p: QB.tough, a: R('CATALYST'), b: R('GHODIUM_ALKALIDE'), since: 1 } };
    assert.equal(first(), QB.tough);
    g.Memory.labJobs = { A: { p: QB.ranged, a: R('CATALYST'), b: R('KEANIUM_ALKALIDE'), since: 1 } };
    assert.equal(first(), QB.ranged);
    // Making ranged, tough a little scarcer (under QUAD_STICKY): still ranged.
    stock[QB.tough] = 1920 * 4.5;
    assert.equal(first(), QB.ranged);
});

test('a room on a plentiful quad boost moves to a much scarcer one after its minimum run, and not for a small gap', () => {
    const { g, labs } = world({ A: { [R('CATALYST')]: 50000, [R('LEMERGIUM_ALKALIDE')]: 50000, [R('GHODIUM_ALKALIDE')]: 50000 } });
    attacking(g);
    const store = g.Game.rooms.A.terminal.store;
    store[QB.heal] = 1560 * 10; store[QB.tough] = 1920 * 8; store[QB.ranged] = 1320 * 30; store[QB.move] = 1200 * 30;
    g.Memory.labJobs = { A: { p: QB.heal, a: R('CATALYST'), b: R('LEMERGIUM_ALKALIDE'), since: 1 } };
    g.Game.time = labs.MIN_RUN + 100;
    assert.equal(plain(labs.plan()).A.p, QB.heal, 'tough only 2 quads scarcer: heal kept');
    store[QB.tough] = 1920 * 3;
    g.Game.time = 100 + labs.MIN_RUN - 50;
    g.Memory.labJobs.A.since = 200;
    assert.equal(plain(labs.plan()).A.p, QB.heal, 'young: kept');
    g.Game.time = 200 + labs.MIN_RUN;
    assert.equal(plain(labs.plan()).A.p, QB.tough, '7 quads scarcer, run done: over to tough');
    // Tough made up to just past heal: no switch back.
    store[QB.tough] = 1920 * 10.4;
    g.Game.time += labs.MIN_RUN;
    assert.equal(plain(labs.plan()).A.p, QB.tough);
});

test('the dismantle boost joins the scarcest-first quad boosts while an attack order sends dismantlers, and only then', () => {
    const { g, labs } = world({ A: {} });
    attacking(g);
    const DI = R('CATALYZED_ZYNTHIUM_ACID');
    const stock = { [QB.tough]: 1920 * 20, [QB.ranged]: 1320 * 20, [QB.heal]: 1560 * 20, [QB.move]: 1200 * 20, [DI]: 0 };
    const goal = labs.targets(3);
    assert.equal(plain(labs.quadSupply(stock, goal))[DI], undefined, 'ranged quads: not one of them');
    g.Memory.attackQuads.orders.E17N43.body = { tough: 10, ranged: 1, work: 18, move: 10, heal: 11 };
    assert.equal(plain(labs.quadSupply(stock, goal))[DI], 0, 'dismantlers: in quads\' worth (18 x 30 x 4 a quad)');
    stock[DI] = 18 * 30 * 4 * 2;
    assert.equal(plain(labs.quadSupply(stock, goal))[DI], 2);
    assert.equal(labs.lineOf(R('ZYNTHIUM_ACID')), DI, 'its line');
    // With ATTACK in WORK's place (combat.siege.arm): the attack boost instead.
    const AT = R('CATALYZED_UTRIUM_ACID');
    g.Memory.attackQuads.orders.E17N43.body = { tough: 10, ranged: 1, work: 0, attack: 18, move: 10, heal: 11 };
    assert.deepEqual([plain(labs.quadSupply(stock, goal))[DI], plain(labs.quadSupply(stock, goal))[AT]], [undefined, 0]);
});

test('mineral queue: a head with no terminal is dropped, so the rooms behind it get served', () => {
    const { h, g } = world({ A: {}, B: {} });
    const XK = R('CATALYZED_KEANIUM_ALKALIDE');
    // W1N22-like: a room of ours with no terminal at the head; B behind it.
    g.Game.rooms.LOW = { name: 'LOW', controller: { my: true, level: 2 }, find: () => [] };
    g.Game.rooms.B.controller = Object.assign({}, g.Game.rooms.B.controller, { my: true });
    g.Memory.mineralNeed[XK] = ['LOW', 'B'];
    const A = g.Game.rooms.A, terminal = A.terminal;
    terminal.room = A;
    terminal.store[XK] = 10000; terminal.store.energy = 50000;
    const sent = [];
    terminal.send = (r, n, to) => { sent.push([r, n, to]); return 0; };
    g.Game.time = 1000;   // the queue is served every 100 ticks
    for (let i = 0; i < 2; i++) h.load('market.FindBuyers').run(Object.assign(A, { controller: { my: true, level: 8 } }), terminal, []);
    assert.ok(!g.Memory.mineralNeed[XK].includes('LOW'), 'dropped: ' + JSON.stringify(plain(g.Memory.mineralNeed[XK])));
    assert.ok(sent.some(s => s[0] === XK && s[2] === 'B'), JSON.stringify(sent));
});

// shardX (2026-12-09): E28N31 and E23N31 made OH for days, 222k in stock, because the whole recipe tree
// asked for ~248k of it while the acids' and alkalides' other inputs (the Z, G and L oxides and hydrides)
// were far short. Demand for one input is now capped at what its compound partner can supply.
test('OH is made only as far as the other inputs of the acids and alkalides can match it', () => {
    let w = world({ A: { [R('HYDROGEN')]: 20000, [R('OXYGEN')]: 20000 }, B: {} });
    assert.equal(plain(w.labs.plan()).A, undefined, 'nothing to pair OH with: no OH');
    w = world({ A: { [R('HYDROGEN')]: 20000, [R('OXYGEN')]: 20000 }, B: { [R('ZYNTHIUM')]: 3000 } });
    const jobs = plain(w.labs.plan());
    assert.ok(Object.values(jobs).some(j => j.p === R('HYDROXIDE')), 'Z on hand (ZO, then ZHO2): OH is wanted again');
    // Plenty of OH already for the ZO there is: no more OH, the room makes ZO instead.
    w = world({ A: { [R('HYDROGEN')]: 20000, [R('OXYGEN')]: 20000, [R('HYDROXIDE')]: 50000 }, B: { [R('ZYNTHIUM')]: 3000 } });
    const list = w.labs.candidates(w.labs.empireStock(), w.labs.targets(2), false).list.map(c => c.p);
    assert.ok(!list.includes(R('HYDROXIDE')), 'OH stock covers what Z can match');
    assert.ok(list.includes(R('ZYNTHIUM_OXIDE')));
});

test('partnerCap: a compound partner caps the other input; a base mineral partner (bought) caps nothing', () => {
    const { labs } = world({ A: {} });
    const can = labs.makeable({ [R('ZYNTHIUM')]: 3000, [R('OXYGEN')]: 10000, [R('HYDROGEN')]: 10000 });
    assert.equal(can(R('ZYNTHIUM_OXIDE')), 3000, 'Z limits ZO');
    const zho2 = labs.recipeOf(R('ZYNTHIUM_ALKALIDE'));
    const caps = labs.partnerCap(R('ZYNTHIUM_ALKALIDE'), 20000, can);
    assert.equal(caps[zho2.indexOf(R('HYDROXIDE'))], 3000, 'OH: only as much as ZO can match');
    assert.equal(caps[zho2.indexOf(R('ZYNTHIUM_OXIDE'))], 10000, 'ZO: as much OH as H and O make');
    const zo = labs.recipeOf(R('ZYNTHIUM_OXIDE'));
    assert.deepEqual([...labs.partnerCap(R('ZYNTHIUM_OXIDE'), 20000, can)], [20000, 20000], 'Z + O: both can be bought');
    assert.equal(zo.length, 2);
});
