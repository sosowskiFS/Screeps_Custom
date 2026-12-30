// simpleAllies (segment 90) and what we ask for and give through it (system.allies).
const test = require('node:test');
const assert = require('node:assert/strict');
const { harness, plain } = require('./harness');

const RES = {
    RESOURCE_ENERGY: 'energy', RESOURCE_BATTERY: 'battery',
    RESOURCE_CATALYZED_KEANIUM_ALKALIDE: 'XKHO2', RESOURCE_CATALYZED_LEMERGIUM_ALKALIDE: 'XLHO2',
    RESOURCE_CATALYZED_ZYNTHIUM_ALKALIDE: 'XZHO2', RESOURCE_CATALYZED_GHODIUM_ALKALIDE: 'XGHO2',
    RESOURCE_CATALYZED_UTRIUM_ACID: 'XUH2O', RESOURCE_UTRIUM_BAR: 'utrium_bar', RESOURCE_HYDROGEN: 'H', RESOURCE_OXYGEN: 'O',
};
const PRICES = { XKHO2: 6000, XLHO2: 6000, XZHO2: 6000, XGHO2: 7000, XUH2O: 5000, energy: 200, battery: 1400, utrium_bar: 1300, H: 1100 };

function xy(name) {
    const m = /^E(\d+)N(\d+)$/.exec(name);
    return [Number(m[1]), Number(m[2])];
}
function dist(a, b) {
    const [ax, ay] = xy(a), [bx, by] = xy(b);
    return Math.max(Math.abs(ax - bx), Math.abs(ay - by));
}

// rooms: { name: { level, energy (storage), term: { res: n } (terminal), free (terminal), labs, factory } }
function setup(rooms, opts = {}) {
    const h = harness(), g = h.context;
    Object.assign(g, RES);
    g.Game.shard.name = opts.shard || 'shardX';
    g.Game.time = opts.time || 100;
    g.Memory.energyNeedRooms = opts.energyNeed || [];
    g.Memory.roomsUnderAttack = opts.attacked || [];
    const sends = [];
    g.Game.market = {
        credits: 1e6, orders: {}, deal() { return 0; }, incomingTransactions: [], outgoingTransactions: [],
        calcTransactionCost: (n, a, b) => Math.ceil(n * (1 - Math.exp(-dist(a, b) / 30))),
    };
    for (const name in rooms) {
        const s = rooms[name];
        const store = (content, free) => Object.assign(Object.create({ getFreeCapacity: () => free }), content);
        g.Game.rooms[name] = {
            name, controller: { my: true, level: s.level || 8, owner: { username: 'Montblanc' } },
            storage: { store: store({ energy: s.energy || 0 }, 500000) },
            terminal: { id: 't' + name, cooldown: 0, store: store(Object.assign({ energy: 50000 }, s.term || {}), s.free === undefined ? 200000 : s.free),
                send(res, qty, to, desc) { sends.push({ from: name, res, qty, to, desc }); return 0; } },
        };
    }
    const raw = { segments: opts.segments || {}, active: null, pub: null, def: null, foreign: [],
        setActiveSegments(ids) { this.active = ids; }, setPublicSegments(ids) { this.pub = ids; },
        setDefaultPublicSegment(id) { this.def = id; }, setActiveForeignSegment(name, id) { this.foreign.push([name, id]); } };
    g.RawMemory = raw;
    h.load('system.bait').isBait = () => false;
    h.load('system.guardBoosts').roomState = () => undefined;
    h.load('base.migrate').evacuating = () => false;
    h.load('system.market').referencePrice = res => PRICES[res];
    h.load('system.energyFlow').RESERVE = level => (level >= 8 ? 250000 : 50000);
    h.load('system.batteries').usable = room => !!(rooms[room.name] && rooms[room.name].factory);
    const labs = h.load('system.labs');
    const stock = opts.stock || {};
    labs.labRooms = () => Object.keys(rooms).filter(n => rooms[n].labs).map(n => g.Game.rooms[n]);
    labs.stockCached = () => stock;
    labs.targetPerRoom = res => (opts.target && opts.target[res]) || 20000;
    labs.sellable = () => opts.sellable || [];
    labs.surplus = res => (opts.surplus && opts.surplus[res]) || 0;
    g.RawMemory.setDefaultPublicSegment = g.RawMemory.setDefaultPublicSegment || (() => {});
    return { h, g, raw, sends, allies: h.load('system.allies'), protocol: h.load('simpleAllies') };
}

// What an ally's segment holds, as the protocol has it.
const segment = requests => ({ requests });
const ask = (resourceType, amount, roomName, priority = 0.5, more = {}) => Object.assign({ priority, roomName, resourceType, amount, terminal: true }, more);
const theirs = raw => plain(raw.active || []).filter(id => id < 80 || id > 82);   // runtime.segments asks for its own

test('the allies are everyone on the whitelist, each once', () => {
    const { h, g, protocol } = setup({});
    h.load('runtime.memory').ensureInitialized();
    assert.deepEqual(plain(protocol.allies).slice().sort(), [...new Set(plain(g.Memory.whiteList))].sort());
    assert.ok(protocol.allies.length >= 25 && protocol.allies.includes('Bezoka') && protocol.allies.includes('0xDEADFEED'));
});

test('each tick one ally is read in turn, the next asked for; bad or missing data is no error, nor the last one\'s taken for this one\'s', () => {
    const { g, raw, protocol } = setup({ E1N1: {} }, { shard: 'shard2' }), p = protocol.simpleAllies, n = protocol.allies.length;
    g.Game.time = 10 * n;
    p.initRun();
    assert.equal(p.currentAlly, protocol.allies[0]);
    assert.deepEqual(raw.foreign.pop(), [protocol.allies[1], 90]);
    g.Game.time++;
    raw.foreignSegment = { username: protocol.allies[1], id: 90, data: JSON.stringify(segment({ resource: [ask('XKHO2', 5, 'E1N1')] })) };
    p.initRun();
    assert.equal(p.allySegmentData.requests.resource.length, 1);
    g.Game.time++;
    p.initRun();
    assert.equal(p.allySegmentData, undefined, 'still the last one\'s segment');
    g.Game.time++;
    raw.foreignSegment = { username: protocol.allies[3], id: 90, data: '{not json' };
    p.initRun();
    assert.equal(p.allySegmentData, undefined);
});

test('published on segment 90, resource and defense only, and written again only when it changed', () => {
    const { g, raw, protocol } = setup({ E1N1: {} }), p = protocol.simpleAllies;
    g.Game.time = 101;
    p.initRun();
    p.requestDefense({ priority: 1, roomName: 'E1N1' });
    p.requestEcon({ credits: 5 });
    p.requestRoom({ roomName: 'E2N2' });
    assert.equal(p.endRun(), true);
    assert.deepEqual(JSON.parse(raw.segments[90]), { requests: { resource: [], defense: [{ priority: 1, roomName: 'E1N1' }] } });
    assert.deepEqual([plain(raw.pub), raw.def], [[90], 90]);
    g.Game.time++;
    p.initRun();
    p.requestDefense({ priority: 1, roomName: 'E1N1' });
    assert.equal(p.endRun(), false);
    raw.segments = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [i, '']));
    p.initRun();
    assert.equal(p.endRun(), false, 'ten segments open: not one more');
});

test('what we ask for: T3 ranged, heal, move and tough short of target, to the lab room holding least; a room under attack only XKHO2, first', () => {
    const rooms = { E1N1: { labs: true, term: { XKHO2: 5000, XLHO2: 100 } }, E2N2: { labs: true, term: { XKHO2: 100, XLHO2: 5000 } } };
    const stock = { XKHO2: 5100, XLHO2: 5100, XZHO2: 1e6, XGHO2: 1e6 };
    let s = setup(rooms, { stock });
    assert.deepEqual(plain(s.allies.resourceRequests()), [
        { priority: 0.44, roomName: 'E2N2', resourceType: 'XKHO2', amount: 10000, terminal: true },
        { priority: 0.44, roomName: 'E1N1', resourceType: 'XLHO2', amount: 10000, terminal: true }]);
    s = setup(rooms, { stock, attacked: ['E1N1'] });
    assert.deepEqual(plain(s.allies.resourceRequests()).map(r => [r.resourceType, r.roomName, r.priority]), [['XKHO2', 'E1N1', 0.8], ['XLHO2', 'E2N2', 0.44]]);
});

test('energy is asked for only when the shard\'s spare can\'t cover the queue; batteries to a factory room, energy elsewhere', () => {
    const rooms = { E1N1: { energy: 100000, factory: true }, E2N2: { energy: 20000 }, E3N3: { energy: 260000 } };
    const s = setup(rooms, { energyNeed: ['E1N1', 'E2N2'], stock: { XKHO2: 1e6, XLHO2: 1e6, XZHO2: 1e6, XGHO2: 1e6 } });
    assert.deepEqual(plain(s.allies.resourceRequests()).map(r => [r.resourceType, r.roomName, r.amount]).sort(), [['battery', 'E1N1', 10000], ['energy', 'E2N2', 100000]]);
    s.g.Game.rooms.E3N3.storage.store.energy = 1e6;
    assert.deepEqual(plain(s.allies.resourceRequests()), []);
});

// Room E10N10 with XUH2O to give, and requests heard a tick ago.
function giving(requests, opts = {}) {
    const s = setup(Object.assign({ E10N10: { term: { XUH2O: 40000 } }, E1N1: { labs: true, term: { XUH2O: 40000 } } }, opts.rooms), Object.assign({ time: 100, sellable: ['XUH2O'], surplus: { XUH2O: opts.surplus || 60000 },
        stock: { XKHO2: 0, XLHO2: 1e6, XZHO2: 1e6, XGHO2: 1e6, H: 95000 } }, opts.setup));
    s.allies.run();                        // tick 100: what we ask for and what we can give
    s.g.Game.time = 104;
    for (const name in requests) s.allies.listen(name, segment({ resource: requests[name] }));
    s.sends.length = 0;
    s.g.Game.time = 105;
    return s;
}
test('their requests: the most pressing first, from the room it costs least, one send a terminal a tick; not what we want ourselves, nor to one too far', () => {
    const s = giving({ Bezoka: [ask('XUH2O', 3000, 'E11N10', 0.2), ask('XKHO2', 500, 'E11N10', 1)], Digital: [ask('XUH2O', 50000, 'E12N10', 0.9)], mute: [ask('H', 5000, 'E80N80', 1)], ben2: [ask('O', 5000, 'E11N10', 1)] });
    s.g.Game.rooms.E1N1.terminal.store.XUH2O = 0;
    s.g.Game.rooms.E10N10.terminal.store.H = 20000;   // 200 energy at 0.9 a unit to E80N80, for a mineral worth 1,100
    const status = Object.fromEntries(Object.keys(plain(s.allies.heard)).map(n => [n, plain(s.allies.heard[n].resource).map(r => s.allies.evaluate(n, r, s.allies.context()).status)]));
    assert.deepEqual(status, { Bezoka: ['send', 'we want it'], Digital: ['send'], mute: ['too far'], ben2: ['no price'] });
    assert.equal(s.allies.answer(), 1);
    assert.deepEqual(plain(s.sends), [{ from: 'E10N10', res: 'XUH2O', qty: 10000, to: 'E12N10', desc: 'simpleAllies' }]);
    // Ten ticks on, their list as it was read before: what went out counts as given.
    s.g.Game.time = 115;
    s.allies.answer();
    assert.deepEqual(plain(s.sends).slice(1).map(x => [x.to, x.qty]), [['E12N10', 10000]], 'the rest of the 50,000 goes on');
    s.allies.heard.Digital.resource = [];
    s.g.Game.time = 125;
    s.allies.answer();
    assert.deepEqual(plain(s.sends).slice(2).map(x => [x.to, x.qty]), [['E11N10', 3000]]);
    s.g.Game.time = 126;
    assert.equal(s.allies.evaluate('Bezoka', s.allies.heard.Bezoka.resource[0], s.allies.context()).status, 'on its way');
});
test('never on the market\'s deal ticks, nor from a room under attack, nor to one without a terminal, nor for requests long past', () => {
    let s = giving({ Bezoka: [ask('XUH2O', 3000, 'E11N10')] });
    s.g.Game.time = 150;
    assert.equal(s.allies.answer(), 0);
    s = giving({ Bezoka: [ask('XUH2O', 3000, 'E11N10')] });
    s.g.Memory.roomsUnderAttack = ['E10N10', 'E1N1'];
    assert.equal(s.allies.answer(), 0);
    s = giving({ Bezoka: [ask('XUH2O', 3000, 'E11N10', 1, { terminal: false })] });
    assert.equal(s.allies.answer(), 0);
    s = giving({ Bezoka: [ask('XUH2O', 3000, 'E11N10')] });
    s.g.Game.time = 705;
    assert.equal(s.allies.answer(), 0);
});
test('the accounts: goods both ways at the reference price, market deals and strangers left out; an ally too far ahead gets no more until it gives', () => {
    const s = giving({ Bezoka: [ask('XUH2O', 3000, 'E11N10')] }), { g, allies } = s;
    const tx = (time, from, to, amount, more) => Object.assign({ time, sender: { username: from }, recipient: { username: to }, resourceType: 'XUH2O', amount, from: 'E1N1', to: 'E2N2' }, more);
    allies.book();
    g.Memory.allies.scan = 100;
    g.Game.market.outgoingTransactions = [tx(103, 'Montblanc', 'Bezoka', 10000), tx(102, 'Montblanc', 'Bezoka', 999, { order: { id: 'x' } }), tx(102, 'Montblanc', 'Stranger', 5), tx(100, 'Montblanc', 'Bezoka', 777)];
    allies.book();
    assert.deepEqual(plain(g.Memory.allies.ledger), { Bezoka: { in: 0, out: 50e6 } });
    assert.equal(allies.creditOf('Bezoka'), 0);
    assert.equal(allies.answer(), 0);
    allies.book();
    assert.equal(g.Memory.allies.ledger.Bezoka.out, 50e6, 'each once');
    g.Game.time = 115;
    g.Game.market.incomingTransactions = [tx(110, 'Bezoka', 'Montblanc', 4000)];
    allies.book();
    assert.equal(allies.creditOf('Bezoka'), 50e6 + 0.25 * 20e6 - 30e6);
    assert.equal(allies.answer(), 1);
});
test('anything in an ally\'s segment that is no request is dropped', () => {
    const { allies } = setup({ E1N1: {} });
    for (const junk of [null, 5, 'x', {}, { requests: 7 }]) assert.equal(allies.listen('mute', junk), null);
    const h = plain(allies.listen('mute', segment({ resource: [null, 3, {}, ask('XKHO2', -5, 'E1N1'), ask('XKHO2', 'many', 'E1N1'), ask('XKHO2', 5, '__proto__'), ask(7, 5, 'E1N1'), ask('XKHO2', 5.7, 'E1N1', 9)], defense: [{ roomName: 'W5S5', priority: 'high' }, { roomName: 5 }] })));
    assert.deepEqual(h.resource, [{ priority: 1, room: 'E1N1', res: 'XKHO2', amount: 5, terminal: true }]);
    assert.deepEqual(h.defense, [{ priority: 0, room: 'W5S5' }]);
    assert.equal(plain(allies.listen('mute', segment({ resource: Array.from({ length: 5000 }, () => ask('XKHO2', 5, 'E1N1')) }))).resource.length, 100);
});

test('our rooms a player attacks are listed for help on every shard, worst first; not for NPCs, in safe mode, or long quiet', () => {
    const s = setup({ E1N1: {}, E2N2: {}, E3N3: {}, E4N4: {}, E5N5: {} }, { shard: 'shard2', attacked: ['E1N1', 'E2N2', 'E3N3', 'E4N4'] }), { g, h, raw, allies } = s;
    const intel = h.load('combat.intel'), creep = boost => ({ body: [{ type: 'attack', boost }] });
    const seen = { E1N1: { players: true, threats: [creep()] }, E2N2: { players: true, threats: [creep('XUH2O')] }, E3N3: { players: false, threats: [creep()] }, E4N4: { players: true, threats: [creep()] }, E5N5: { players: true, threats: [creep()] } };
    intel.roomIntel = room => seen[room.name];
    intel.barriersUnderFire = () => [];
    intel.barrierBreachedAt = () => 0;
    g.Game.rooms.E4N4.controller.safeMode = 5000;
    assert.deepEqual(plain(allies.defenseRequests()), [{ priority: 0.6, roomName: 'E2N2' }, { priority: 0.4, roomName: 'E1N1' }]);
    g.Memory.boostGate = { E1N1: { t: 1 } };
    intel.barriersUnderFire = room => (room.name === 'E2N2' ? [{ ttb: 400 }] : []);
    assert.deepEqual(plain(allies.defenseRequests()), [{ priority: 1, roomName: 'E2N2' }, { priority: 0.8, roomName: 'E1N1' }]);
    // The squads out of the room for a while: still listed, then not.
    for (const n in seen) seen[n] = { players: false, threats: [] };
    g.Game.time += 90;
    assert.equal(allies.defenseRequests().length, 2);
    g.Game.time += 20;
    assert.deepEqual(plain(allies.defenseRequests()), []);
    // The whole tick, off shardX: that list and nothing else.
    seen.E1N1 = { players: true, threats: [creep()] };
    g.Game.time = 205;
    allies.run();
    assert.deepEqual(JSON.parse(raw.segments[90]), { requests: { resource: [], defense: [{ priority: 0.8, roomName: 'E1N1' }] } });
    assert.equal(allies.trading(), false);
    g.Memory.settings.allyTrade = true;
    assert.equal(allies.trading(), true, 'forced on');
    assert.deepEqual(theirs(raw), []);
});
test('energy and batteries only beyond what our rooms keep and the energy queue needs', () => {
    const { g, allies } = setup({ E10N10: { energy: 500000 }, E20N20: { energy: 300000 }, E30N30: { energy: 100000 } });
    g.Memory.energyNeedRooms = ['E30N30'];
    assert.equal(allies.spareIn(g.Game.rooms.E10N10, 'energy'), 200000);
    assert.equal(allies.spareIn(g.Game.rooms.E30N30, 'energy'), 0);
    assert.equal(plain(allies.offers()).energy, 50000);
    g.Memory.roomsUnderAttack = ['E10N10'];
    assert.equal(plain(allies.offers()).energy, undefined, 'a room under attack gives nothing');
});
test('the console report', () => {
    const s = giving({ Bezoka: [ask('XUH2O', 3000, 'E11N10')] });
    assert.match(s.allies.report(), /we ask for: 10000 XKHO2|we ask for: nothing/);
    assert.match(s.allies.report(), /Bezoka asks 3000 XUH2O to E11N10 \(0.5\): send 3000 from E10N10/);
});
