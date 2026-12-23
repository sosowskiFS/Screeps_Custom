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
    return { g, raw, sends, trade: h.load('system.tabTrade') };
}

function book(fields) {
    return JSON.stringify(Object.assign({ proto: 'tabtrade', v: '0.2', tick: 90, buy: {}, sell: {}, partners: {} }, fields));
}

test('off shardX nothing is traded, and simpleAllies\' segment 90 is emptied and made private once', () => {
    const { g, raw, trade } = setup({ E1N1: {} }, { shard: 'shard2' });
    g.Memory.allySeen = { kirk: {} };
    trade.run();
    // runtime.segments keeps its own segments (80-82) in every request; only TabTrade's are checked here.
    const theirs = () => plain(raw.active).filter(id => id < 80 || id > 82);
    assert.deepEqual(theirs(), [90], 'segment 90 opened to be cleared');
    raw.segments = { 90: '{"requests":{}}' };
    g.Game.time++;
    trade.run();
    assert.equal(raw.segments[90], '');
    assert.deepEqual(plain(raw.pub), []);
    assert.equal(g.Memory.allySeen, undefined);
    g.Game.time++;
    trade.run();
    assert.deepEqual(theirs(), [], 'then closed');
    assert.equal(g.Memory.tabtrade, undefined, 'no TabTrade state off shardX');
    assert.equal(trade.enabled(), false);
    g.Memory.settings.tabTrade = true;
    assert.equal(trade.enabled(), true, 'Memory.settings.tabTrade forces it on');
});

test('shardX: every listed ally are partners with ALLY_LIMIT, an ally who applied is promoted, and the book goes out on segment 99', () => {
    const { g, raw, trade } = setup({ E5N5: {}, E2N2: {} }, { segments: { 99: '' } });
    g.Memory.allySegmentRetired = 1;
    const saved = status => ({ since: 1, status, limit: 0, sentV: 0, recvV: 0, sentU: 0, recvU: 0, net: 0, rep: 50, txs: [] });
    g.Memory.tabtrade = { partners: { kirk: saved('new'), Atanner: saved('active') } };   // Atanner: a partner no more
    trade.run();
    const partners = g.Memory.tabtrade.partners;
    assert.deepEqual(Object.keys(partners).sort(), ['0xDEADFEED', 'Bezoka', 'Digital', 'Screepburner', 'WoodenRobot', 'kirk']);
    for (const name in partners) {
        assert.equal(partners[name].status, 'active');
        assert.equal(partners[name].limit, trade.ALLY_LIMIT);
    }
    const out = JSON.parse(raw.segments[99]);
    assert.equal(out.proto, 'tabtrade');
    assert.deepEqual(out.discovery, { room: 'E2N2', resource: 'energy', qty: 777 }, 'endpoint: first terminal room by name');
    assert.deepEqual(plain(raw.pub), [99]);
    assert.equal(raw.def, 99);
    assert.equal(raw.foreign.length, 1, 'one partner book read a tick');
});

test('bids: T3 ranged, heal, move and tough short of target, to the lab room holding least; a room under attack only XKHO2', () => {
    const { g, trade } = setup({
        E1N1: { labs: true, term: { XKHO2: 3000 } }, E2N2: { labs: true, term: { XKHO2: 1000 } }, E3N3: { labs: true },
    }, { attacked: ['E3N3'], stock: { XKHO2: 4000, XLHO2: 60000, XZHO2: 59500, XGHO2: 0, XUH2O: 0 } });
    // target 20,000 x 3 lab rooms = 60,000
    const bids = plain(trade.boostBids());
    assert.deepEqual(Object.keys(bids).sort(), ['XGHO2', 'XKHO2'], 'XLHO2 at target, XZHO2 under MIN_REQUEST short; attack boost never asked');
    assert.deepEqual(bids.XKHO2, { E3N3: 10000 }, 'ranged boost: the room under attack first');
    assert.deepEqual(bids.XGHO2, { E1N1: 10000 }, 'anything else: never the attacked room; least held, capped per room');
    g.Memory.roomsUnderAttack = [];
    g.Game.rooms.E3N3.terminal.store.XKHO2 = 2000;
    assert.deepEqual(plain(trade.boostBids()).XKHO2, { E2N2: 10000 }, 'no attack: the room holding least');
    g.Game.rooms.E2N2.terminal.store = Object.assign(Object.create({ getFreeCapacity: () => 25000 }), { energy: 0 });
    assert.deepEqual(plain(trade.boostBids()).XKHO2, { E2N2: 5000 }, 'what its terminal can take beyond 20k spare');
});

test('energy: asked only when the shard\'s spare can\'t cover the queue; batteries to a factory room, energy elsewhere', () => {
    const rooms = { E1N1: { energy: 100000, factory: true, term: { battery: 2000 } }, E2N2: { energy: 50000, level: 7 }, E3N3: { energy: 200000, factory: true } };
    const { g, trade } = setup(rooms, { energyNeed: ['E1N1', 'E2N2', 'E3N3'] });
    const bids = plain(trade.energyBids(Object.values(g.Game.rooms)));
    assert.deepEqual(bids.battery, { E1N1: 10000, E3N3: 5000 }, '(250k - storage - batteries held) / 10, capped at 10k');
    assert.deepEqual(bids.energy, { E2N2: 100000 }, 'no factory: raw energy, capped at 100k');
    g.Game.rooms.E3N3.storage.store.energy = 2000000;   // its spare covers the rest
    assert.deepEqual(plain(trade.energyBids(Object.values(g.Game.rooms))), {});
    g.Game.rooms.E3N3.storage.store.energy = 200000;
    g.Game.rooms.E1N1.storage.store.energy = 10000;
    g.Game.rooms.E1N1.terminal.store.energy = 0;
    assert.deepEqual(Object.keys(plain(trade.energyBids(Object.values(g.Game.rooms))).energy).sort(), ['E1N1', 'E2N2'], 'nearly dry: energy, not batteries');
    g.Game.rooms.E1N1.storage.store.energy = 100000;
    g.Memory.roomsUnderAttack = ['E3N3'];
    const hit = plain(trade.energyBids(Object.values(g.Game.rooms)));
    assert.deepEqual(hit.battery, { E1N1: 10000 });
    assert.deepEqual(hit.energy, { E2N2: 100000, E3N3: 50000 }, 'under attack: still asks, raw energy only');
});

test('our book: surplus T3, bars and base minerals above 75k offered at 90% of reference; bids at reference; stale orders cancelled', () => {
    const { g, trade } = setup({ E1N1: { labs: true } }, {
        sellable: ['XUH2O'], surplus: { XUH2O: 30000 }, stock: { utrium_bar: 5000, H: 100000, O: 70000, XKHO2: 0, XLHO2: 20000, XZHO2: 20000, XGHO2: 20000 },
    });
    const t = trade.instance();
    t.sell('L', 1000, 1);
    t.buy('XLHO2', 1000, 1, 'E1N1');
    trade.refreshOrders(t);
    const o = plain(t.orders());
    assert.deepEqual(o.sell, { XUH2O: { ask: 4500, qty: 30000 }, utrium_bar: { ask: 1170, qty: 5000 }, H: { ask: 990, qty: 25000 } });
    assert.deepEqual(o.buy, { XKHO2: { bid: 6000, rooms: { E1N1: 10000 } } });
    assert.ok(g.Memory.tabtrade.lastBid.XLHO2, 'cancelled bid remembered (late deliveries still honoured)');
});

test('fills: the cheapest room delivers; a far bid the transfer eats into below our ask is left; credit caps the amount', () => {
    const { g, trade } = setup({ E10N10: { term: { XUH2O: 20000 } }, E20N20: { term: { XUH2O: 20000 } } }, {
        time: 110, sellable: ['XUH2O'], surplus: { XUH2O: 40000 },
    });
    g.Memory.allySegmentRetired = 1;
    const t = trade.instance();
    trade.ensurePartners(t);
    trade.refreshOrders(t);   // ask 4,500
    t.ingest('Bezoka', book({ buy: { XUH2O: { bid: 4600, rooms: { E11N10: 15000, E40N40: 500 } } } }));
    t.ingest('kirk', book({ buy: { XUH2O: { bid: 4600, rooms: { E80N80: 5000 } } } }));   // ~60 rooms: 173 credits of energy a unit
    t.ingest('Digital', book({ buy: { XUH2O: { bid: 5000, rooms: { E21N20: 9000 } } } }));
    g.Memory.tabtrade.partners.Digital.sentV = trade.ALLY_LIMIT - 400 * 5000;   // owes us all but 400 units' worth
    assert.equal(trade.fillBids(t), 2);
    const actions = plain(g.Memory.tabtrade.actions).map(a => [a.partner, a.to, a.from, a.qty, a.price]);
    assert.deepEqual(actions, [['Digital', 'E21N20', 'E20N20', 400, 5000], ['Bezoka', 'E11N10', 'E10N10', 10000, 4600]]);
    assert.equal(trade.fillBids(t), 0, 'one delivery per partner and resource in flight');
});

test('a queued fill goes out with TabTrade\'s priced description, never on a market deal tick or from a terminal already used', () => {
    const { g, sends, trade } = setup({ E10N10: { term: { XUH2O: 20000 } } }, { time: 110, sellable: ['XUH2O'], surplus: { XUH2O: 40000 } });
    g.Memory.allySegmentRetired = 1;
    const t = trade.instance();
    trade.ensurePartners(t);
    trade.refreshOrders(t);
    t.ingest('Bezoka', book({ buy: { XUH2O: { bid: 4600, rooms: { E11N10: 3000 } } } }));
    trade.fillBids(t);
    g.Game.time = 150;
    t.run();
    assert.equal(sends.length, 0, 'tick % 50: the market deals');
    g.Game.time = 151;
    g.Game.rooms.E10N10.terminal.cooldown = 3;
    t.run();
    assert.equal(sends.length, 0, 'on cooldown');
    g.Game.rooms.E10N10.terminal.cooldown = 0;
    g.Game.time = 152;
    t.run();
    assert.deepEqual(plain(sends), [{ from: 'E10N10', res: 'XUH2O', qty: 3000, to: 'E11N10', desc: 'tabtrade 0.2 fill XUH2O@4600' }]);
    assert.equal(g.Memory.tabtrade.actions.length, 0);
});

test('applies once to an ally whose book has a discovery endpoint and does not list us', () => {
    const { g, sends, trade } = setup({ E10N10: {}, E30N30: {} }, { time: 125 });
    const t = trade.instance();
    trade.ensurePartners(t);
    t.ingest('Screepburner', book({ discovery: { room: 'E31N31', resource: 'energy', qty: 777 } }));
    t.ingest('kirk', book({ discovery: { room: 'E11N11', resource: 'energy', qty: 777 }, partners: { Montblanc: { net: 0 } } }));
    t.ingest('Digital', book({ discovery: { room: 'E11N11', resource: 'energy', qty: 50000 } }));
    assert.equal(trade.applyToAllies(), 'Screepburner');
    assert.deepEqual(plain(sends).map(s => [s.from, s.res, s.qty, s.to]), [['E30N30', 'energy', 777, 'E31N31']]);
    g.Game.time = 225;
    assert.equal(trade.applyToAllies(), null, 'kirk lists us, Digital asks too much, Screepburner done for now');
    const apps = trade.applications();
    assert.equal(apps.kirk, 'listed');
    assert.equal(apps.Screepburner, 'to apply, applied at 125');
    assert.equal(apps.Digital, 'endpoint too costly');
    assert.equal(apps.Bezoka, 'book unread');
    g.Game.time = 125 + 5000;
    assert.equal(trade.applyToAllies(), 'Screepburner', 'sent again while they still do not list us');
});

test('an endpoint asking for another resource is answered while it is cheap enough', () => {
    const { sends, trade } = setup({ E10N10: { term: { H: 500 } } }, { time: 125 });
    const t = trade.instance();
    trade.ensurePartners(t);
    t.ingest('Bezoka', book({ discovery: { room: 'E12N12', resource: 'H', qty: 1 } }));
    t.ingest('WoodenRobot', book({ discovery: { room: 'E12N12', resource: 'H', qty: 2000 } }));   // 2.2M credits
    assert.equal(trade.applyToAllies(), 'Bezoka');
    assert.deepEqual(plain(sends).map(s => [s.res, s.qty, s.to]), [['H', 1, 'E12N12']]);
    assert.equal(trade.applications().WoodenRobot, 'endpoint too costly');
});

test('applications to our endpoint are logged once: a stranger stays new, an ally is noted', () => {
    const { g, trade } = setup({ E10N10: {}, E20N20: {} }, { time: 205 });
    g.Memory.allySegmentRetired = 1;
    const t = trade.instance();
    trade.ensurePartners(t);
    g.Memory.tabTradeApplications = { last: 199, log: [] };
    const tx = (id, from, time, amount, to) => ({ transactionId: id, time, sender: { username: from }, recipient: { username: 'Montblanc' },
        resourceType: 'energy', amount, from: 'E5N5', to, description: 'tabtrade apply ' + from });
    g.Game.market.incomingTransactions = [
        tx('a', 'Stranger', 203, 777, 'E10N10'),
        tx('b', 'kirk', 202, 777, 'E10N10'),
        tx('c', 'Other', 201, 500, 'E10N10'),    // not the endpoint's qty
        tx('d', 'Other2', 201, 777, 'E20N20'),   // not the endpoint's room
        tx('e', 'Old', 199, 777, 'E10N10'),      // already seen
    ];
    t.scan();
    const found = trade.watchApplications(t);
    assert.deepEqual(plain(found).map(e => [e.name, e.ally, e.status]), [['Stranger', false, 'new'], ['kirk', true, 'active']]);
    assert.equal(g.Memory.tabTradeApplications.last, 204);
    g.Game.time = 215;
    assert.deepEqual(plain(trade.watchApplications(t)), [], 'each logged once');
    assert.equal(g.Memory.tabTradeApplications.log.length, 2);
    assert.match(trade.report(), /applications to us: Stranger \(E5N5, tick 203, new\), kirk/);
});

test('allies\' requests are digested against what we could send: fill, partial, too far, no surplus, we buy it, no credit', () => {
    const { g, trade } = setup({ E10N10: { term: { XUH2O: 4000 } }, E1N1: { labs: true } }, {
        time: 175, sellable: ['XUH2O'], surplus: { XUH2O: 40000 }, stock: { XKHO2: 0, XLHO2: 1e6, XZHO2: 1e6, XGHO2: 1e6 },
    });
    g.Memory.allySegmentRetired = 1;
    const t = trade.instance();
    trade.ensurePartners(t);
    trade.refreshOrders(t);   // ask XUH2O 4,500; we bid for XKHO2
    t.ingest('Bezoka', book({ buy: { XUH2O: { bid: 4600, rooms: { E11N10: 3000 } }, XKHO2: { bid: 9000, rooms: { E11N10: 500 } } } }));
    t.ingest('kirk', book({ buy: { XUH2O: { bid: 4600, rooms: { E80N80: 5000 } } } }));
    t.ingest('Digital', book({ buy: { XUH2O: { bid: 4600, rooms: { E12N10: 9000 } }, power: { bid: 100, rooms: { E12N10: 100 } } } }));
    t.ingest('Screepburner', book({ buy: { XUH2O: { bid: 4600, rooms: { E11N11: 2000 } } } }));
    g.Memory.tabtrade.partners.Screepburner.sentV = trade.ALLY_LIMIT;   // owes us all its credit
    const d = plain(trade.demand(t));
    const view = (n, r) => [d[n][r].status, d[n][r].qty, d[n][r].from];
    assert.deepEqual(view('Bezoka', 'XUH2O'), ['fill', 3000, 'E10N10']);
    assert.deepEqual(view('Digital', 'XUH2O'), ['partial', 4000, 'E10N10'], 'the terminal holds 4,000 of the 9,000 open');
    assert.equal(d.kirk.XUH2O.status, 'too far');
    assert.ok(d.kirk.XUH2O.net < d.kirk.XUH2O.ask);
    assert.equal(d.Bezoka.XKHO2.status, 'we buy it');
    assert.equal(d.Digital.power.status, 'no surplus');
    assert.equal(d.Screepburner.XUH2O.status, 'no credit');
    assert.equal(g.Memory.tabTradeDemand.t, 175);
    assert.equal(g.Memory.tabtrade.actions.length, 0, 'nothing sent or queued by the digest');
});

test('energy and batteries are offered only beyond what our rooms keep and the energy queue needs', () => {
    const { g, trade } = setup({ E10N10: { energy: 500000 }, E20N20: { energy: 300000 }, E30N30: { energy: 100000 } });
    // E10N10: 550k held - 250k reserve - 100k margin = 200k; E20N20: 0; E30N30 in the queue: 0, needs 150k.
    g.Memory.energyNeedRooms = ['E30N30'];
    assert.equal(trade.spareIn(g.Game.rooms.E10N10, 'energy'), 200000);
    assert.equal(trade.spareIn(g.Game.rooms.E30N30, 'energy'), 0);
    assert.equal(plain(trade.offers()).energy, 50000);
    g.Memory.roomsUnderAttack = ['E10N10'];
    assert.equal(plain(trade.offers()).energy, undefined, 'a room under attack gives nothing');
});
