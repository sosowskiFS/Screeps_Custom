const test = require('node:test');
const assert = require('node:assert/strict');
const { harness, plain } = require('./harness');

const UP = 'RESOURCE_CATALYZED_GHODIUM_ACID', RA = 'RESOURCE_CATALYZED_KEANIUM_ALKALIDE';
const TO = 'RESOURCE_CATALYZED_GHODIUM_ALKALIDE', MO = 'RESOURCE_CATALYZED_ZYNTHIUM_ALKALIDE', HE = 'RESOURCE_CATALYZED_LEMERGIUM_ALKALIDE';
const DI = 'RESOURCE_CATALYZED_ZYNTHIUM_ACID';
const AT = 'RESOURCE_CATALYZED_UTRIUM_ACID';
const QUAD_FULL = { [TO]: 5000, [MO]: 5000, [HE]: 5000, [AT]: 5000, [DI]: 5000 };

function store(contents = {}, free = 100000) {
    return Object.assign({}, contents, { getFreeCapacity: () => free });
}

// players: rooms with a player attack on now (system.defenseBoost.underAttack).
function setup({ shard = 'shardX', players = [], overrides = {} } = {}) {
    const h = harness(Object.assign({ 'combat.intel': { roomIntel: room => ({ players: players.includes(room.name) ? 1 : 0, threats: [] }), isDangerous: () => false } }, overrides));
    const g = h.context;
    h.load('runtime.memory').ensureInitialized();
    g.RESOURCE_ENERGY = 'energy';
    g.BODYPART_COST = { carry: 50, move: 50, work: 100 };
    g.CARRY_CAPACITY = 50;
    g.CREEP_LIFE_TIME = 1500;
    g.LAB_BOOST_MINERAL = 30;
    g.LAB_BOOST_ENERGY = 20;
    g.console = { log() {} };
    g.Game.shard = { name: shard };
    g.Game.time = 1000;
    g.Memory.roomsUnderAttack = players.slice();
    g.RoomPosition = class { constructor(x, y, roomName) { this.x = x; this.y = y; this.roomName = roomName; } };
    return { h, g, xb: h.load('system.xBoost') };
}

// A room of ours: RCL `level`, `labs` boost labs, storage/terminal contents.
function room(g, name, { level = 7, labs = 1, storage = {}, terminal = {}, noTerminal = false, sends } = {}) {
    const labList = [];
    for (let i = 0; i < labs; i++) labList.push({ id: name + 'lab' + i, structureType: g.STRUCTURE_LAB, store: store({ energy: 1000 }, 3000), mineralType: undefined });
    const r = {
        name, controller: { my: true, level }, energyAvailable: 5600, energyCapacityAvailable: 5600,
        storage: { id: name + 's', my: true, store: store(Object.assign({ energy: 100000 }, storage)) },
        terminal: noTerminal ? undefined : { id: name + 't', my: true, cooldown: 0, store: store(Object.assign({ energy: 20000 }, terminal)),
            send: (res, n, to) => { if (sends) sends.push([name, res, n, to]); return g.OK; } },
        labs: labList,
        find: type => (type === g.FIND_MY_STRUCTURES ? labList : type === g.FIND_MY_SPAWNS ? [{ id: name + 'spawn' }] : []),
    };
    g.Game.rooms[name] = r;
    return r;
}

test('a shardX room with a lab, quiet, asks for XGH2O below RCL8 and the quad boosts at any level, up to 5,000 each', () => {
    const { g, xb } = setup();
    assert.deepEqual(plain(xb.needs(room(g, 'W1N9', { storage: Object.assign({ [UP]: 1000 }, QUAD_FULL), terminal: { [RA]: 4000 } }))), { [UP]: 4000, [RA]: 1000 });
    assert.deepEqual(plain(xb.needs(room(g, 'W2N9', { level: 8 }))), { [TO]: 5000, [RA]: 5000, [MO]: 5000, [HE]: 5000, [AT]: 5000, [DI]: 5000 }, 'RCL8: no upgrade boost, the quad boosts (attack and dismantle too) still');
    assert.deepEqual(plain(xb.needs(room(g, 'W6N9', { level: 8, storage: { [TO]: 1200, [MO]: 4500, [HE]: 5000, [RA]: 5000, [AT]: 5000, [DI]: 5000 } }))), { [TO]: 3800, [MO]: 500 }, 'only the short ones');
    assert.equal(xb.needs(room(g, 'W3N9', { storage: Object.assign({ [UP]: 5000 }, QUAD_FULL), terminal: { [RA]: 5000 } })), null, 'stocked');
    assert.equal(xb.needs(room(g, 'W4N9', { labs: 0 })), null, 'no lab built');
    assert.equal(xb.needs(room(g, 'W5N9'), true), null, 'armed players in it, or camped');
    assert.equal(xb.needs(undefined), null, 'out of sight');
});

test('an RCL8 room out of the attack boost (XUH2O) only: it asks, and the sponsor sends a full load of it', () => {
    const { g, xb } = setup();
    const need = xb.needs(room(g, 'W1N9', { level: 8, labs: 10, storage: Object.assign({}, QUAD_FULL, { [AT]: 0, [RA]: 5000 }) }));
    assert.deepEqual(plain(need), { [AT]: 5000 });
    const xs = schedule({ W1N9: { cl: 1, tm: 1, r5: 1, bn: need } }, { stock: { [AT]: 9000 } });
    assert.deepEqual(plain(xs.queue.E1N1.memory.load), { [AT]: 1250 });
});

test('no call while under a player attack, nor for ATTACK_HOLD ticks after it', () => {
    const players = ['W1N9'];
    const { g, xb } = setup({ players });
    const r = room(g, 'W1N9');
    assert.equal(xb.needs(r), null);
    players.length = 0;
    g.Memory.roomsUnderAttack = [];
    g.Game.time += xb.ATTACK_HOLD - 1;
    assert.equal(xb.needs(r), null, 'still held');
    g.Game.time += 2;
    assert.ok(xb.needs(r));
});

test('the load: what the sponsor can spare, half each first, within the biggest body; under 500 is no trip', () => {
    const { g, xb } = setup({ shard: 'shard2' });
    const home = room(g, 'E1N1', { level: 8, storage: { [UP]: 3000, [RA]: 300 }, terminal: { [UP]: 1000 } });
    assert.deepEqual(plain(xb.loadFor(home, { [UP]: 4000, [RA]: 5000 }, 5600)), { [UP]: 950, [RA]: 300 }, 'ranged short: its share goes to XGH2O');
    assert.deepEqual(plain(xb.loadFor(home, { [UP]: 600 }, 5600)), { [UP]: 600 });
    assert.equal(xb.loadFor(home, { [UP]: 400 }, 5600), null);
    home.storage.store[RA] = 8000;
    assert.deepEqual(plain(xb.loadFor(home, { [UP]: 4000, [RA]: 5000 }, 5600)), { [UP]: 625, [RA]: 625 });
    assert.deepEqual(plain(xb.loadFor(home, { [UP]: 4000, [RA]: 5000 }, 1000)), { [UP]: 250, [RA]: 250 }, '10 pairs at 1,000 energy');
    assert.deepEqual(plain(xb.body(5600, { [UP]: 600 })), Array(12).fill('carry').concat(Array(12).fill('move')));
    assert.equal(xb.body(5600, { [UP]: 4000 }).length, 50);
});

test('the boost lab holds XGH2O while quiet below RCL8, and swaps back to the ranged boost under attack', () => {
    const players = [];
    const { g, h } = setup({ players });
    const boost = h.load('system.defenseBoost');
    const r = room(g, 'W1N9', { terminal: { [UP]: 2000, [RA]: 2000 } });
    const lab = r.labs[0];
    assert.equal(boost.labMineral(r), UP);
    const calls = [];
    const creep = { room: r, memory: { homeRoom: 'W1N9' }, store: store({}, 500),
        withdraw: (t, res, n) => { calls.push(['withdraw', t.id, res, n]); return g.OK; },
        transfer: (t, res) => { calls.push(['transfer', t.id, res]); return g.OK; }, travelTo() {} };
    boost.loadLab(creep);
    assert.deepEqual(plain(calls.pop()), ['withdraw', 'W1N9t', UP, 500]);
    // Under attack: the XGH2O comes out first, then the ranged boost goes in.
    delete creep.memory.boostLoad;
    lab.mineralType = UP; lab.store[UP] = 1500;
    players.push('W1N9'); g.Memory.roomsUnderAttack = ['W1N9']; g.Game.time++;
    assert.equal(boost.labMineral(r), RA);
    boost.loadLab(creep);
    assert.deepEqual(plain(calls.pop()), ['withdraw', 'W1N9lab0', UP, null]);
    creep.store = store({ [UP]: 500 }, 0);
    boost.loadLab(creep);
    assert.deepEqual(plain(calls.pop()), ['transfer', 'W1N9t', UP], 'back into the terminal');
});

test('the lab keeps the ranged boost at RCL8 on shardX, and with too little XGH2O on hand', () => {
    const { g, h } = setup();
    const boost = h.load('system.defenseBoost');
    assert.equal(boost.labMineral(room(g, 'W1N9', { level: 8, terminal: { [UP]: 3000 } })), RA);
    assert.equal(boost.labMineral(room(g, 'W2N9', { terminal: { [UP]: 200 } })), RA);
    assert.equal(boost.labMineral(room(g, 'W3N9', { level: 5, terminal: { [UP]: 3000 } })), RA, 'no lab boosting below RCL6');
});

test('an upgrader boosts from the one boost lab once it holds XGH2O; while it loads, the new upgrader waits', () => {
    const { g, h } = setup();
    const r = room(g, 'W1N9', { terminal: { [UP]: 3000 } });
    g.Memory.labList = { W1N9: [r.labs[0].id] };
    const upgrader = h.load('creep.upgrader');
    const lab = r.labs[0];
    let boosted = 0;
    lab.boostCreep = () => { boosted++; return g.OK; };
    const creep = { name: 'u', room: r, memory: { priority: 'upgrader', homeRoom: 'W1N9' }, ticksToLive: 1490, store: { energy: 0 },
        getActiveBodyparts: () => 10, travelTo() {}, upgradeController: () => g.OK, say() {}, pos: { inRangeTo: () => true, findInRange: () => [], isNearTo: () => false } };
    r.controller.ticksToDowngrade = 100000;
    upgrader.run(creep);
    assert.equal(creep.memory.hasBoosted, undefined, 'lab not loaded yet: it waits, upgrading meanwhile');
    lab.mineralType = UP; lab.store[UP] = 1500; lab.mineralAmount = 1500; lab.energy = 1000;
    g.Game.time++;
    upgrader.run(creep);
    assert.equal(boosted, 1);
    assert.equal(creep.memory.hasBoosted, true);
});

test('shardX RCL8 rooms send their XGH2O to the room below RCL8 shortest of it', () => {
    const sends = [];
    const { g, xb } = setup();
    g.Game.map.getRoomLinearDistance = () => 3;
    g.Game.market.calcTransactionCost = n => Math.ceil(n * 0.1);
    room(g, 'W1N9', { level: 8, labs: 10, terminal: { [UP]: 6000 }, sends });
    room(g, 'W2N9', { level: 7, terminal: { [UP]: 4000 }, sends });
    room(g, 'W3N9', { level: 6, terminal: { [UP]: 1000 }, sends });
    room(g, 'W4N9', { level: 6, labs: 0, sends });   // no lab: doesn't need it
    assert.deepEqual(plain(xb.shareLeftover()), [{ from: 'W1N9', to: 'W3N9', amount: 4000 }]);
    assert.deepEqual(plain(sends), [['W1N9', UP, 4000, 'W3N9']]);
    g.Game.shard.name = 'shard2';
    assert.deepEqual(plain(xb.shareLeftover()), [], 'shardX only');
});

// ---------------------------------------------------------------- scheduling on the sponsor's shard

function home(g, name, stock = {}) {
    room(g, name, { level: 8, storage: Object.assign({ [UP]: 10000, [RA]: 10000 }, stock) });
}

function schedule(progress, { creeps = {}, queue, last, stock } = {}) {
    const s = setup({ shard: 'shard2' });
    s.g.InterShardMemory = { getLocal: () => '', setLocal() {}, getRemote: () => null };
    home(s.g, 'E1N1', stock);
    s.g.Game.creeps = creeps;
    s.g.Memory.xs = { queue: queue || {}, last: last || {} };
    const x = s.h.load('system.shardX');
    x.scheduleBoostHaul([{ r: 'W1N9', h: 'shard2:E1N1', e: 'E0N10', t: 300 }], progress);
    return s.g.Memory.xs;
}

test('the sponsor orders one boost hauler for a quiet target short of boosts', () => {
    const xs = schedule({ W1N9: { cl: 1, bn: { [UP]: 4000, [RA]: 5000 } } });
    assert.deepEqual(plain(xs.queue.E1N1), { kind: 'xBoostHauler', memory: { priority: 'xBoostHauler', destination: 'W1N9', homeRoom: 'E1N1',
        xTarget: 1, xShard: { c: 'E0N10' }, load: { [UP]: 625, [RA]: 625 } } });
});

test('no second hauler: one there, one on its way, one queued, or one just over the portal; none into a camped or attacked room', () => {
    const p = { cl: 1, bn: { [UP]: 4000 } };
    assert.deepEqual(plain(schedule({ W1N9: Object.assign({ bh: 1 }, p) }).queue), {});
    const walking = { memory: { priority: 'xBoostHauler', destination: 'W1N9', xShard: { c: 'E0N10' } } };
    assert.deepEqual(plain(schedule({ W1N9: p }, { creeps: { a: walking } }).queue), {});
    const queued = { E2N2: { kind: 'xBoostHauler', memory: { destination: 'W1N9' } } };
    assert.deepEqual(Object.keys(schedule({ W1N9: p }, { queue: queued }).queue), ['E2N2']);
    assert.deepEqual(plain(schedule({ W1N9: p }, { last: { 'W1N9:bx': 900 } }).queue), {}, 'crossed 100 ticks ago');
    assert.ok(schedule({ W1N9: p }, { last: { 'W1N9:bx': 600 } }).queue.E1N1, 'crossed long enough ago to be reported');
    assert.deepEqual(plain(schedule({ W1N9: Object.assign({ cp: 1 }, p) }).queue), {});
    assert.deepEqual(plain(schedule({ W1N9: Object.assign({ hz: 2 }, p) }).queue), {});
    assert.deepEqual(plain(schedule({ W1N9: { cl: 1 } }).queue), {}, 'nothing short');
});

test('the order spawns a CARRY+MOVE body for its load', () => {
    const s = setup({ shard: 'shard2' });
    s.g.InterShardMemory = { getLocal: () => '', setLocal() {}, getRemote: () => null };
    home(s.g, 'E1N1');
    s.g.Memory.settings.shardX = true;
    s.g.Memory.xs = { queue: { E1N1: { kind: 'xBoostHauler', memory: { load: { [UP]: 625, [RA]: 625 } } } } };
    const order = s.h.load('system.shardX').spawnOrder('E1N1');
    assert.deepEqual(plain(order.body), Array(25).fill('carry').concat(Array(25).fill('move')));
});

// ---------------------------------------------------------------- the hauler

function haulerSetup({ shard = 'shardX', escape = false, avoid = false, unsafe = false } = {}) {
    const calls = [];
    const combat = { escape: () => escape, avoidDanger: () => avoid, unsafeToEnter: () => unsafe };
    const s = setup({ shard, overrides: { 'combat.tactics': combat } });
    const hauler = s.h.load('creep.xBoostHauler');
    const creep = (roomObj, contents, memory = {}) => ({
        name: 'bh', body: [], room: roomObj, pos: { x: 25, y: 25, findClosestByRange: list => list[0] },
        memory: Object.assign({ priority: 'xBoostHauler', destination: 'W1N9', homeRoom: 'E1N1' }, memory),
        store: Object.assign(store(contents, 1250 - Object.values(contents).reduce((a, b) => a + b, 0)), contents),
        withdraw: (t, res, n) => { calls.push(['withdraw', t.id, res, n]); return s.g.OK; },
        transfer: (t, res) => { calls.push(['transfer', t.id, res]); return s.g.OK; },
        travelTo: t => { calls.push(['travel', t.roomName || t.id]); return s.g.OK; },
        suicide: () => calls.push(['suicide']),
    });
    return Object.assign(s, { hauler, creep, calls });
}

test('at home the hauler loads each boost of its load, then sets out', () => {
    const s = haulerSetup({ shard: 'shard2' });
    const r = room(s.g, 'E1N1', { level: 8, storage: { [UP]: 10000 }, terminal: { [RA]: 300 } });
    const c = s.creep(r, {}, { load: { [UP]: 625, [RA]: 625 } });
    assert.equal(s.hauler.homeStep(c), true);
    assert.deepEqual(plain(s.calls.pop()), ['withdraw', 'E1N1s', UP, 625]);
    c.store[UP] = 625;
    assert.equal(s.hauler.homeStep(c), true);
    assert.deepEqual(plain(s.calls.pop()), ['withdraw', 'E1N1t', RA, 300], 'what the home has of it');
    c.store[RA] = 300;
    r.terminal.store[RA] = 0;
    assert.equal(s.hauler.homeStep(c), false, 'loaded: portalStep walks it to the portal');
    assert.equal(c.memory.loaded, 1);
});

test('kites on its way to the portal; with nothing loaded it recycles at home', () => {
    const s = haulerSetup({ shard: 'shard2', escape: true });
    const r = room(s.g, 'E1N1', { level: 8 });
    const loaded = s.creep(r, { [UP]: 500 }, { loaded: 1 });
    assert.equal(s.hauler.homeStep(loaded), true, 'fled');
    const empty = s.creep(r, {}, { load: { [UP]: 600 } });
    let recycled = 0;
    r.find = type => (type === s.g.FIND_MY_SPAWNS ? [{ id: 'sp', recycleCreep: () => { recycled++; return s.g.OK; } }] : []);
    s.hauler.homeStep(empty);
    assert.equal(recycled, 1);
});

test('recalled at home: the cargo goes back into the terminal before it recycles', () => {
    const s = haulerSetup({ shard: 'shard2' });
    const r = room(s.g, 'E1N1', { level: 8 });
    s.hauler.recall(s.creep(r, { [UP]: 500 }));
    assert.deepEqual(plain(s.calls.pop()), ['transfer', 'E1N1t', UP]);
});

test('on shardX: into the terminal, or the storage with none; then recycled at the room\'s spawn', () => {
    const s = haulerSetup();
    const r = room(s.g, 'W1N9');
    s.hauler.run(s.creep(r, { [UP]: 500, [RA]: 500 }));
    assert.deepEqual(plain(s.calls.pop()), ['transfer', 'W1N9t', UP]);
    const bare = room(s.g, 'W2N9', { noTerminal: true });
    s.hauler.run(s.creep(bare, { [RA]: 500 }, { destination: 'W2N9' }));
    assert.deepEqual(plain(s.calls.pop()), ['transfer', 'W2N9s', RA]);
    let recycled = 0;
    r.find = type => (type === s.g.FIND_MY_SPAWNS ? [{ id: 'sp', recycleCreep: () => { recycled++; return s.g.OK; } }] : []);
    s.g.Game.time++;
    s.hauler.run(s.creep(r, {}));
    assert.equal(recycled, 1);
});

test('on shardX it flees first, and waits outside its room while armed hostiles hold it', () => {
    let s = haulerSetup({ avoid: true });
    s.hauler.run(s.creep(room(s.g, 'W1N9'), { [UP]: 500 }));
    assert.deepEqual(s.calls, [], 'avoidDanger moved it');
    s = haulerSetup({ unsafe: true });
    const c = s.creep({ name: 'W1N8', find: () => [] }, { [UP]: 500 });
    c.pos = { x: 25, y: 25 };
    s.hauler.run(c);
    assert.deepEqual(s.calls, [], 'waits where it is, off the border');
    s = haulerSetup();
    s.hauler.run(s.creep({ name: 'W1N8', find: () => [] }, { [UP]: 500 }));
    assert.deepEqual(plain(s.calls.pop()), ['travel', 'W1N9']);
});

test('a hauler arriving on shardX without published memory is known by its cargo', () => {
    const s = setup();
    const x = s.h.load('system.shardX');
    const c = { store: { [UP]: 500 }, room: { name: 'W1N10' }, getActiveBodyparts: () => 0 };
    assert.deepEqual(plain(x.inferMemory(c, { targets: [{ r: 'W1N9', h: 'shard2:E1N1', e: 'W1N10' }] })),
        { priority: 'xBoostHauler', destination: 'W1N9', homeRoom: 'E1N1', xTarget: 1, loaded: 1 });
});

// ---------------------------------------------------------------- gathering at the sponsor

function gatherSetup({ homeStock = {}, donors = {} } = {}) {
    const sends = [];
    const s = setup({ shard: 'shard2' });
    s.g.InterShardMemory = { getLocal: () => '', setLocal() {}, getRemote: () => null };
    s.g.Game.market.calcTransactionCost = n => Math.ceil(n * 0.1);
    room(s.g, 'E1N1', { level: 8, storage: homeStock, sends });
    for (const name in donors) room(s.g, name, Object.assign({ level: 8, sends }, donors[name]));
    s.g.Memory.xs = { queue: {}, last: {} };
    const x = s.h.load('system.shardX');
    const run = (progress, list = [{ r: 'W1N9', h: 'shard2:E1N1', e: 'E0N10', t: 300 }]) => x.scheduleBoostHaul(list, progress);
    return Object.assign(s, { sends, run });
}

test('the sponsor short of a trip\'s load asks the rooms on its shard first, and orders no hauler until it is in', () => {
    const s = gatherSetup({ homeStock: { [UP]: 200 }, donors: {
        E2N2: { terminal: { [UP]: 4000, [RA]: 9000 } },     // keeps 3,000 of each
        E3N3: { terminal: { [RA]: 2000 } },                 // under DONOR_KEEP: gives none
    } });
    const p = { W1N9: { cl: 1, bn: { [UP]: 4000, [RA]: 5000 } } };
    s.run(p);
    assert.deepEqual(plain(s.sends), [['E2N2', UP, 425, 'E1N1']], 'one send per donor terminal a round');
    assert.deepEqual(plain(s.g.Memory.xs.queue), {}, 'no hauler while more is on its way');
    assert.deepEqual(plain(s.g.Memory.boostHold.E1N1.load), { [UP]: 625, [RA]: 625 });
    // Landed; the next round asks for the ranged boost.
    s.g.Game.rooms.E1N1.terminal.store[UP] = 425; s.g.Game.rooms.E2N2.terminal.store[UP] -= 425;
    s.g.Game.time += 25;
    s.run(p);
    assert.deepEqual(plain(s.sends.pop()), ['E2N2', RA, 625, 'E1N1']);
    s.g.Game.rooms.E1N1.terminal.store[RA] = 625;
    s.g.Game.time += 25;
    s.run(p);
    assert.deepEqual(plain(s.g.Memory.xs.queue.E1N1.memory.load), { [UP]: 625, [RA]: 625 }, 'all in: the sponsor sends the hauler');
});

test('nobody has more to give: the sponsor ships what it holds; other sponsors and rooms under attack never give', () => {
    const s = gatherSetup({ homeStock: { [UP]: 600 }, donors: {
        E2N2: { terminal: { [UP]: 9000 } },
        E3N3: { terminal: { [UP]: 9000 } },
    } });
    s.g.Memory.roomsUnderAttack = ['E3N3'];
    s.h.load('runtime.cache');
    const list = [{ r: 'W1N9', h: 'shard2:E1N1', e: 'E0N10', t: 300 }, { r: 'W5N9', h: 'shard2:E2N2', e: 'E0N10', t: 300 }];
    // combat.intel mock: players only where setup was told; mark E3N3 attacked by a player.
    const intel = s.h.load('combat.intel');
    intel.roomIntel = r => ({ players: r.name === 'E3N3' ? 1 : 0, threats: [] });
    s.run({ W1N9: { cl: 1, bn: { [UP]: 4000 } } }, list);
    assert.deepEqual(plain(s.sends), []);
    assert.deepEqual(plain(s.g.Memory.xs.queue.E1N1.memory.load), { [UP]: 600 });
});

test('a donor keeps DONOR_KEEP, its guard reservations and its own trip hold; holds lapse HOLD_TTL after the last round', () => {
    const { g, xb } = setup({ shard: 'shard2' });
    const d = room(g, 'E2N2', { storage: { [UP]: 2000 }, terminal: { [UP]: 3000 } });
    assert.equal(xb.donorSpare(d, UP), 2000);
    xb.hold('E2N2', { [UP]: 1250 });
    assert.equal(xb.donorSpare(d, UP), 750);
    assert.equal(xb.held('E2N2', UP), 1250);
    g.Game.time += xb.HOLD_TTL + 1;
    assert.equal(xb.held('E2N2', UP), 0);
    assert.equal(xb.donorSpare(d, UP), 2000);
});

test('the ranged supply to rooms short of a lab set leaves a sponsor\'s held boost alone', () => {
    const sends = [];
    const { g, h, xb } = setup({ shard: 'shard2' });
    room(g, 'W1N9', { level: 7, sends });
    g.Game.rooms.W1N9.terminal.store[RA] = 0;
    room(g, 'E1N1', { level: 8, labs: 10, terminal: { [RA]: 4000 }, sends });
    g.Game.market.calcTransactionCost = () => 0;
    xb.hold('E1N1', { [RA]: 1000 });
    h.load('system.defenseBoost').supply();
    assert.deepEqual(plain(sends), [], '4,000 less 3,000 kept less 1,000 held: nothing to give');
});

test('a distributor sent to the terminal for the boost walks on to it, rather than turning back to its own work', () => {
    const { g, h } = setup();
    const boost = h.load('system.defenseBoost');
    const r = room(g, 'E28N31', { level: 6, terminal: { [UP]: 1250, [RA]: 1250 } });
    const calls = [];
    let near = false;
    const creep = { room: r, memory: { homeRoom: 'E28N31' }, store: store({}, 1000),
        withdraw: (t, res, n) => { calls.push(['withdraw', t.id, res, n]); return near ? g.OK : g.ERR_NOT_IN_RANGE; },
        transfer: (t, res) => { calls.push(['transfer', t.id, res]); return g.OK; }, travelTo: t => calls.push(['travel', t.id]) };
    assert.equal(boost.loadLab(creep), true);
    g.Game.time++;
    assert.equal(boost.loadLab(creep), true, 'still empty-handed on its way: the tick stays the lab\'s');
    assert.deepEqual(plain(calls.slice(-2)), [['withdraw', 'E28N31t', UP, 1000], ['travel', 'E28N31t']]);
    near = true;
    g.Game.time++;
    boost.loadLab(creep);
    creep.store = Object.assign(store({ [UP]: 1000 }, 0), { [UP]: 1000 });
    g.Game.time++;
    boost.loadLab(creep);
    assert.deepEqual(plain(calls.pop()), ['transfer', 'E28N31lab0', UP]);
});

test('only a new upgrader boosts: one that gave up waiting doesn\'t come back once the lab is ready', () => {
    const { g, h } = setup();
    const r = room(g, 'W1N9', { terminal: { [UP]: 3000 } });
    g.Memory.labList = { W1N9: [r.labs[0].id] };
    const lab = r.labs[0];
    lab.mineralType = UP; lab.store[UP] = 1500; lab.mineralAmount = 1500; lab.energy = 1000;
    let boosted = 0;
    lab.boostCreep = () => { boosted++; return g.OK; };
    const creep = { name: 'u', room: r, memory: { priority: 'upgrader', homeRoom: 'W1N9', hasBoosted: true }, ticksToLive: 1200, store: { energy: 0 },
        body: [{ type: 'work' }], getActiveBodyparts: () => 10, travelTo() {}, upgradeController: () => g.OK, say() {},
        pos: { inRangeTo: () => true, findInRange: () => [], isNearTo: () => false } };
    r.controller.ticksToDowngrade = 100000;
    for (let i = 0; i < 20; i++) { g.Game.time++; h.load('creep.upgrader').run(creep); }
    assert.equal(boosted, 0);
});

test('picking up most of the room\'s XGH2O doesn\'t flip the lab to the ranged boost: the load goes into the lab', () => {
    const { g, h } = setup();
    const boost = h.load('system.defenseBoost');
    const r = room(g, 'E28N31', { level: 6, terminal: { [UP]: 1250, [RA]: 1250 } });
    const calls = [];
    const creep = { room: r, memory: { homeRoom: 'E28N31' }, store: store({}, 1000),
        withdraw: (t, res, n) => { calls.push(['withdraw', t.id, res, n]); return g.OK; },
        transfer: (t, res) => { calls.push(['transfer', t.id, res]); return g.OK; }, travelTo() {} };
    boost.loadLab(creep);
    assert.deepEqual(plain(calls.pop()), ['withdraw', 'E28N31t', UP, 1000]);
    r.terminal.store[UP] = 250;                                   // 250 left in the room, under MIN_UPGRADE
    creep.store = Object.assign(store({ [UP]: 1000 }, 0), { [UP]: 1000 });
    g.Game.time++;
    boost.loadLab(creep);
    assert.deepEqual(plain(calls.pop()), ['transfer', 'E28N31lab0', UP], 'into the lab, not back into the terminal');
});

test('a ranged load goes into the ranged lab whatever tier is best on hand once it is picked up', () => {
    const { g, h } = setup();
    const boost = h.load('system.defenseBoost');
    const KHO2 = 'RESOURCE_KEANIUM_ALKALIDE';
    const r = room(g, 'E28N31', { level: 6, terminal: { [KHO2]: 400 } });
    const calls = [];
    const creep = { room: r, memory: { homeRoom: 'E28N31', boostLoad: KHO2 }, store: Object.assign(store({ [KHO2]: 400 }, 600), { [KHO2]: 400 }),
        transfer: (t, res) => { calls.push(['transfer', t.id, res]); return g.OK; }, travelTo() {} };
    r.terminal.store[KHO2] = 0;   // picked up: the room's best tier reads XKHO2 now
    boost.loadLab(creep);
    assert.deepEqual(plain(calls.pop()), ['transfer', 'E28N31lab0', KHO2]);
});

test('a trip carries tough first, then ranged, move and heal; XGH2O keeps half when it is short too', () => {
    const { g, xb } = setup({ shard: 'shard2' });
    const home = room(g, 'E1N1', { level: 8, storage: { [UP]: 9000, [RA]: 9000, [TO]: 9000, [MO]: 9000, [HE]: 9000 } });
    // 25 pairs: 1,250.
    assert.deepEqual(plain(xb.loadFor(home, { [TO]: 3800, [MO]: 500, [HE]: 200 }, 5600)), { [TO]: 1250 }, 'tough first');
    assert.deepEqual(plain(xb.loadFor(home, { [TO]: 800, [MO]: 500, [HE]: 200 }, 5600)), { [TO]: 800, [MO]: 450 }, 'then move');
    assert.deepEqual(plain(xb.loadFor(home, { [TO]: 300, [RA]: 300, [MO]: 300, [HE]: 300 }, 5600)), { [TO]: 300, [RA]: 300, [MO]: 300, [HE]: 300 });
    assert.deepEqual(plain(xb.loadFor(home, { [UP]: 4000, [TO]: 5000, [HE]: 5000 }, 5600)), { [UP]: 625, [TO]: 625 }, 'half for the upgrade boost');
    // The sponsor short of tough: what it has, then the next in line.
    home.storage.store[TO] = 400;
    assert.deepEqual(plain(xb.loadFor(home, { [TO]: 3800, [MO]: 3000 }, 5600)), { [TO]: 400, [MO]: 850 });
});

test('a creep carrying any of the boosts over the portal is taken for a boost hauler', () => {
    const { g, xb } = setup();
    for (const res of [UP, TO, RA, MO, HE, AT, DI]) assert.ok(xb.BOOSTS().includes(res), res);
    assert.deepEqual(plain(xb.ATTACK_BOOSTS()), [TO, RA, MO, HE, AT, DI], 'attack, then dismantle last');
    void g;
});
