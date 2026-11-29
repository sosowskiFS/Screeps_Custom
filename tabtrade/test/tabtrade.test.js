'use strict';
// Self-contained: mocks the few Screeps globals TabTrade touches. Run: node --test test/tabtrade.test.js
const test = require('node:test'), assert = require('node:assert/strict');
// TABTRADE_MODULE points the same tests at another build, e.g. the compiled tabtrade.ts.
const TabTrade = require(process.env.TABTRADE_MODULE || '../tabtrade.js');

function world(username = 'me') {
  const sent = [];
  const terminal = { cooldown: 0, store: { L: 50000, energy: 100000 }, send(r, q, to, d) { sent.push([r, q, to, d]); this.cooldown = 10; return 0; } };
  global.OK = 0; global.ERR_TIRED = -11;
  global.Memory = {};
  global.Game = { time: 1000, shard: { name: 'shardX' }, spawns: { s: { owner: { username } } },
    rooms: { W1N1: { name: 'W1N1', controller: { my: true }, terminal } },
    market: { incomingTransactions: [], outgoingTransactions: [], calcTransactionCost: q => Math.ceil(q / 2) } };
  global.RawMemory = { segments: {}, active: null, public: null, default: null, foreign: [], foreignSegment: undefined,
    setActiveSegments(ids) { this.active = ids; }, setPublicSegments(ids) { this.public = ids; },
    setDefaultPublicSegment(id) { this.default = id; }, setActiveForeignSegment(name, id) { this.foreign.push([name, id]); } };
  return { sent, terminal };
}
const tx = (id, from, to, r, amount, description, dir = 'in') => ({ transactionId: id, time: Game.time, from: 'X', to, resourceType: r, amount, description,
  sender: { username: dir === 'in' ? from : 'me' }, recipient: { username: dir === 'in' ? 'me' : from } });

test('publishes its book on segment 99 as the default public segment', () => {
  world(); const tt = TabTrade.create({ settings: () => ({ discovery: { room: 'W1N1', resource: 'energy', qty: 777 } }) });
  tt.buy('XGH2O', 5000, 14000, 'W1N1'); tt.sell('L', 0, 800);
  tt.run(); assert.deepEqual(RawMemory.active, [99], 'asks for the segment first');
  assert.deepEqual(RawMemory.public, [99]); assert.equal(RawMemory.default, 99);
  RawMemory.segments[99] = ''; Game.time++; tt.run();
  const book = JSON.parse(RawMemory.segments[99]);
  assert.equal(book.proto, 'tabtrade'); assert.equal(book.v, '0.2');
  assert.deepEqual(book.buy, { XGH2O: { bid: 14000, rooms: { W1N1: 5000 } } }); assert.deepEqual(book.sell, { L: { ask: 800 } });
  assert.deepEqual(book.discovery, { room: 'W1N1', resource: 'energy', qty: 777 });
});
test('order helpers: one bid per resource, rooms added or removed, prices and caps changed, blocks replaced', () => {
  world(); const tt = TabTrade.create();
  tt.buy('K', 1000, 300, 'W1N1'); tt.buy('K', 500, 310, 'W2N1'); tt.setRoom('K', 'W1N1', 0); tt.setPrice('buy', 'K', 305);
  assert.deepEqual(tt.orders().buy.K, { bid: 305, rooms: { W2N1: 500 } });
  tt.sell('L', 20000, 800); tt.setQty('L', 0); tt.setPrice('sell', 'L', 820); assert.deepEqual(tt.orders().sell.L, { ask: 820 });
  tt.replace('buy', 'Z', { bid: 40, rooms: { W1N1: 900 } }); assert.deepEqual(tt.orders().buy.Z, { bid: 40, rooms: { W1N1: 900 } });
});
test('reads partners, quotes their prices and books both sides of a trade on one tab', () => {
  world(); const tt = TabTrade.create({ settings: () => ({ autoFill: false }) }); tt.addPartner('alice');
  tt.run(); assert.deepEqual(RawMemory.foreign.at(-1), ['alice', 99]);
  Game.time++; RawMemory.foreignSegment = { username: 'alice', id: 99,
    data: JSON.stringify({ proto: 'tabtrade', v: '0.2', buy: { L: { bid: 900, rooms: { E1S1: 4000 } } }, sell: { K: { ask: 300 } } }) };
  tt.run();
  assert.equal(tt.best('L', 'sell').bid, 900); assert.equal(tt.best('K', 'buy').ask, 300);
  assert.equal(tt.fill('alice', 'L', 6000).queued.qty, 4000, 'capped at her open room quantity');
  tt.buy('K', 1000, 320, 'W1N1');
  Game.market.outgoingTransactions = [tx('o1', 'alice', 'E1S1', 'L', 4000, 'tabtrade 0.2 fill L@900', 'out')];
  Game.market.incomingTransactions = [tx('i1', 'alice', 'W1N1', 'K', 1000, 'tabtrade 0.2 fill K@330')];
  tt.scan(); const a = tt.partners().alice;
  assert.equal(a.sentV, 3600000); assert.equal(a.recvV, 320000, 'booked at our bid, not their higher claim');
  assert.equal(a.net, 3280000); assert.ok(a.rep < 50, 'alice owes value');
  assert.equal(tt.orders().buy.K, undefined, 'the filled bid is gone');
});
test('auto-fill delivers into a partner bid at or above our ask, within their limit', () => {
  const { sent } = world(); const tt = TabTrade.create({ settings: () => ({ autoFill: true }) }); tt.addPartner('alice', 1e6); tt.sell('L', 0, 800);
  tt.ingest('alice', JSON.stringify({ proto: 'tabtrade', v: '0.2', tick: Game.time, buy: { L: { bid: 850, rooms: { E1S1: 5000 } }, K: { bid: 10, rooms: { E1S1: 5 } } } }));
  tt.run();
  assert.deepEqual(sent, [['L', 1176, 'E1S1', 'tabtrade 0.2 fill L@850']], '1M limit / 850 = 1176 units; no K ask');
});
test('discovery: an exact transfer to the published room adds the sender as a new partner', () => {
  world(); const tt = TabTrade.create({ settings: () => ({ discovery: { room: 'W1N1', resource: 'energy', qty: 777 } }) });
  Game.market.incomingTransactions = [tx('d1', 'bob', 'W1N1', 'energy', 777, ''), tx('d2', 'eve', 'W1N1', 'energy', 700, '')];
  tt.scan(); assert.equal(tt.partners().bob.status, 'new'); assert.equal(tt.partners().eve, undefined);
});
test('helpers: runtime discovery, manual adjustments and the ledger', () => {
  world(); const tt = TabTrade.create(); tt.addPartner('alice');
  tt.discovery('W1N1', 'energy', 555); assert.deepEqual(tt.payload().discovery, { room: 'W1N1', resource: 'energy', qty: 555 });
  tt.adjust('alice', 2000000, 'gift before TabTrade'); tt.adjust('alice', -500000, 'her gift');
  assert.deepEqual(tt.payload().partners.alice, { rep: 13, net: 1500000, sent: 2000000, received: 500000, limit: 10e6 });
  assert.deepEqual(tt.ledger('alice').map(e => e.value), [2000000, -500000]);
});
test('reconcile reports differences with a partner\'s published view; concede adopts it', () => {
  world(); const tt = TabTrade.create(); tt.addPartner('alice'); tt.adjust('alice', 1000, 'sent');
  tt.ingest('alice', JSON.stringify({ proto: 'tabtrade', v: '0.2', tick: Game.time, partners: { me: { sent: 0, received: 1200, net: -1200 } } }));
  const r = tt.reconcile('alice').alice; assert.equal(r.status, 'differs'); assert.deepEqual(r.diff, { sent: -200, received: 0 });
  assert.deepEqual(Memory.tabtrade.reconcile.alice.diff, { sent: -200, received: 0 });
  assert.equal(tt.concede('alice').alice.status, 'agrees'); assert.equal(tt.partners().alice.net, 1200);
});
test('host hooks: sourceRooms limits delivering rooms, a queued send records the fill only when done(OK) arrives, onDelivery/onReceipt fire', () => {
  world(); Game.rooms.W2N1 = { name: 'W2N1', controller: { my: true }, terminal: { cooldown: 0, store: { L: 90000, energy: 100000 }, send() { return 0; } } };
  const pending = [], delivered = [], received = [];
  const tt = TabTrade.create({ settings: () => ({ autoFill: true }), sourceRooms: () => ['W1N1'],
    send: (room, r, q, to, d, done) => { pending.push({ room: room.name, done }); return TabTrade.QUEUED; },
    onDelivery: i => delivered.push(i), onReceipt: i => received.push(i) });
  tt.addPartner('alice', 1e9); tt.sell('L', 0, 800); tt.buy('K', 1000, 320, 'W1N1');
  tt.ingest('alice', JSON.stringify({ proto: 'tabtrade', v: '0.2', tick: Game.time, buy: { L: { bid: 850, rooms: { E1S1: 3000 } } } }));
  tt.run();
  assert.equal(pending.length, 1); assert.equal(pending[0].room, 'W1N1', 'only the allowed source room, though W2N1 holds more L');
  assert.equal(Memory.tabtrade.fills.length, 0, 'nothing recorded while queued');
  tt.run(); assert.equal(pending.length, 1, 'not resubmitted in the same tick');
  pending[0].done(0);
  assert.equal(Memory.tabtrade.fills.length, 1); assert.equal(Memory.tabtrade.actions.length, 0);
  assert.deepEqual(delivered.map(d => [d.partner, d.resource, d.qty, d.price, d.room]), [['alice', 'L', 3000, 850, 'W1N1']]);
  Game.market.incomingTransactions = [tx('k1', 'alice', 'W1N1', 'K', 500, 'tabtrade 0.2 fill K@330')];
  tt.scan(); assert.deepEqual(received.map(r => [r.partner, r.resource, r.qty, r.value]), [['alice', 'K', 500, 160000]]);
});
test('a lost queued delivery is retried on a later tick', () => {
  world(); const calls = [];
  const tt = TabTrade.create({ settings: () => ({ autoFill: true }), send: (room, r, q, to, d, done) => { calls.push(done); return TabTrade.QUEUED; } });
  tt.addPartner('alice', 1e9); tt.sell('L', 0, 800);
  tt.ingest('alice', JSON.stringify({ proto: 'tabtrade', v: '0.2', tick: Game.time, buy: { L: { bid: 850, rooms: { E1S1: 3000 } } } }));
  tt.run(); calls[0](2);
  Game.time++; tt.run(); assert.equal(calls.length, 2, 'resubmitted next tick'); calls[1](0);
  assert.equal(Memory.tabtrade.fills.length, 1);
});

// ---------- abuse cases (each reproduced an exploit before v0.2 hardening) ----------
const inTx = (id, from, to, r, amount, description) => tx(id, from, to, r, amount, description, 'in');
test('a malformed price cannot poison the ledger, and a poisoned ledger is repaired', () => {
  world(); const tt = TabTrade.create(); tt.addPartner('mal'); tt.buy('K', 1000, 5, 'W1N1'); tt.adjust('mal', 5e6, 'debt');
  Game.market.incomingTransactions = [inTx('x1', 'mal', 'W1N1', 'K', 1, 'tabtrade 0.2 fill K@1.2.3')];
  tt.scan(); const p = tt.partners().mal;
  assert.ok(Number.isFinite(p.recvV) && Number.isFinite(p.net)); assert.equal(p.net, 5e6, 'the 1-unit transfer is worth nothing');
  p.recvV = NaN; Game.time++; tt.partners(); assert.equal(tt.partners().mal.recvV, 0, 'NaN reset on the next tick');
  assert.equal(tt.ledger('mal').slice(-1)[0].dir, 'repair');
});
test('lowering a bid just before a delivery still honours the higher published price', () => {
  world(); const tt = TabTrade.create(); tt.addPartner('s'); tt.buy('L', 320000, 900, 'W1N1');
  Game.time++; tt.setPrice('buy', 'L', 1);
  Game.market.incomingTransactions = [inTx('d1', 's', 'W1N1', 'L', 320000, 'tabtrade 0.2 fill L@900')]; tt.scan();
  assert.equal(tt.partners().s.recvV, 320000 * 900);
  // After LATE_BID ticks the lowered price is the price.
  tt.buy('L', 1000, 1, 'W1N1'); Game.time += 400; Game.market.incomingTransactions = [inTx('d2', 's', 'W1N1', 'L', 1000, 'tabtrade 0.2 fill L@900')];
  tt.scan(); assert.equal(tt.partners().s.recvV, 320000 * 900 + 1000);
});
test('deliveries are credited only up to the open quantity of a room we bid for', () => {
  world(); const tt = TabTrade.create(); tt.addPartner('o'); tt.buy('X', 100, 320, 'W1N1'); tt.adjust('o', 16e6, 'debt');
  Game.market.incomingTransactions = [inTx('o1', 'o', 'W1N1', 'X', 50090, 'tabtrade 0.2 fill X@320'), inTx('o2', 'o', 'W9N9', 'X', 500, 'tabtrade 0.2 fill X@320')];
  tt.scan(); assert.equal(tt.partners().o.recvV, 100 * 320, 'only the 100 bid units count');
  assert.equal(tt.orders().buy.X, undefined, 'the filled bid closes');
});
test('discovery applicants get no credit until they trade, and the applicant queue is capped', () => {
  world(); const tt = TabTrade.create({ settings: () => ({ discovery: { room: 'W1N1', resource: 'energy', qty: 777 }, autoFill: true, maxApplicants: 2 }) });
  tt.sell('L', 0, 1);
  Game.market.incomingTransactions = ['a', 'b', 'c'].map((n, i) => inTx('ap' + i, n, 'W1N1', 'energy', 777, ''));
  tt.scan(); assert.deepEqual(Object.keys(tt.partners()).sort(), ['a', 'b'], 'third applicant ignored');
  assert.equal(tt.partners().a.limit, 0);
  tt.ingest('a', JSON.stringify({ proto: 'tabtrade', v: '0.2', tick: Game.time, buy: { L: { bid: 5, rooms: { W2N2: 10000 } } } }));
  Game.time += 10; tt.run(); assert.equal(Memory.tabtrade.actions.length, 0, 'no goods on credit to a stranger');
});
test('a partner book is fully validated before it is stored', () => {
  world(); const tt = TabTrade.create(); tt.addPartner('big');
  const rooms = {}; for (let i = 0; i < 500; i++) rooms['W' + i + 'N1'] = 1;
  const book = { proto: 'tabtrade', v: '0.2', tick: 5, buy: { L: { bid: 2, rooms, junk: 'x'.repeat(5000) }, bad: { bid: 'NaN' } },
    sell: { K: { ask: 3, note: 'y'.repeat(5000) } }, partners: { me: { sent: 1, blob: 'z'.repeat(5000) }, 'bad name!': {} }, discovery: { room: 'nope', resource: 'L', qty: 1 } };
  const stored = tt.ingest('big', JSON.stringify(book));
  assert.equal(Object.keys(stored.buy.L.rooms).length, 20); assert.equal(stored.buy.L.junk, undefined); assert.equal(stored.buy.bad, undefined);
  assert.deepEqual(stored.sell.K, { ask: 3 }); assert.deepEqual(stored.partners.me, { sent: 1 }); assert.equal(stored.partners['bad name!'], undefined);
  assert.equal(stored.discovery, undefined); assert.ok(JSON.stringify(stored).length < 2000);
});
test('a partner\'s limit grows with honoured trade, not with manual adjustments, up to trustMax', () => {
  world(); const tt = TabTrade.create({ settings: () => ({ trustMax: 11e6 }) }); tt.addPartner('t'); tt.buy('L', 1e6, 10, 'W1N1');
  tt.adjust('t', 4e6, 'old gift'); assert.equal(tt.limitOf('t'), 10e6, 'adjustments earn no trust');
  Game.market.incomingTransactions = [inTx('t1', 't', 'W1N1', 'L', 400000, 'tabtrade 0.2 fill L@10')];
  Game.market.outgoingTransactions = [tx('t2', 't', 'W5N5', 'K', 1000, 'tabtrade 0.2 fill K@4000', 'out')]; tt.scan();
  assert.equal(tt.limitOf('t'), 10e6 + 0.25 * 4e6); assert.equal(tt.payload().partners.t.limit, 11e6, 'capped at trustMax');
});
test('every price a v0.2 sender can write books at its value; malformed prices do not', () => {
  world(); const tt = TabTrade.create(); tt.addPartner('c'); tt.buy('L', 10, 1e6, 'W1N1'); tt.buy('K', 10, 1e6, 'W1N1'); tt.buy('Z', 10, 1e6, 'W1N1');
  Game.market.incomingTransactions = [inTx('c1', 'c', 'W1N1', 'L', 1, 'tabtrade 0.2 fill L@' + (0.1 + 0.2)), inTx('c2', 'c', 'W1N1', 'K', 1, 'tabtrade 0.2 fill K@' + 1e-7),
    inTx('c3', 'c', 'W1N1', 'Z', 1, 'tabtrade 0.2 fill Z@1.2.3')];
  tt.scan(); assert.ok(Math.abs(tt.partners().c.recvV - (0.1 + 0.2 + 1e-7)) < 1e-9);
});
