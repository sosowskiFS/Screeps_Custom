'use strict';
/*
 * TabTrade v0.2.1 (protocol 0.2): player-to-player trading for Screeps over a public memory segment.
 *
 * Supplier-delivered, like the Screeps market: buyers post bids (a price and a
 * quantity per delivery room), sellers post asks (a price floor, optionally a
 * total quantity) and deliver into bids. Each player publishes their book, their
 * trading partners (reputation, net, sent, received, limit) and a discovery endpoint on one
 * public segment (default 99, also the default public segment). Credits cannot
 * move between players, so trades settle in kind on a running net balance:
 * every delivery carries its price in the description, both sides book it
 * against the same transactionId, and net shrinks as the other side fills your bids.
 * Spec: README.md.
 *
 * Standalone: no imports, no globals besides the Screeps API. Plain ES2017.
 *
 *   const TabTrade = require(<path to this file>);
 *   const tt = TabTrade.create({ username: 'me' });   // see OPTIONS below
 *   module.exports.loop = () => { ...; tt.run(); };
 */
// VERSION is the wire protocol (books and descriptions); RELEASE is this build.
var VERSION = '0.2', RELEASE = '0.2.1', PROTO = 'tabtrade', TAG = PROTO + ' ' + VERSION, QUEUED = 1;
// A price is a number as JavaScript prints it (what every v0.2 sender writes:
// 14000, 2.3, 0.30000000000000004, 1e-7); '1.2.3', 'NaN' or 'Infinity' never parse,
// and booking still rejects anything non-finite.
var PARSE = /^tabtrade 0\.2 fill ([A-Za-z0-9_]{1,30})@((?=[0-9.e+-]{1,32}$)[0-9]+(?:\.[0-9]+)?(?:e[+-]?[0-9]+)?)$/;

// OPTIONS (all optional; functions are read every tick so live changes apply)
//   memory()     object holding TabTrade state (default Memory.tabtrade)
//   username()   our player name (default: owner of the first spawn)
//   segmentByTabTrade  true: TabTrade reads partners' segments and publishes ours;
//                false: your bot does, calling due(), ingest() and payload()
//                (see README). Default true. (io: 'host' is the older spelling of false.)
//   send(room, resource, qty, toRoom, description, done) -> code
//                how deliveries go out (default room.terminal.send when idle).
//                A host terminal queue may return QUEUED (1) and call done(code)
//                later in the same tick; the delivery is recorded only on OK.
//   sourceRooms() names of the rooms allowed to deliver (default: every owned
//                room with a terminal, most stock first)
//   onDelivery(info) called after one of our deliveries succeeds:
//                {partner, resource, qty, price, room, to}
//   onReceipt(info) called when a partner delivery into our bid is booked:
//                {partner, resource, qty, price, value, room, transactionId}
//   activate(id) segmentByTabTrade mode: make segment id active next tick
//                (default RawMemory.setActiveSegments([id]))
//   settings()   returns any of:
//     enabled         on/off (true)
//     segment         public segment for our book, also our default public segment (99)
//     discovery       {room, resource, qty} to apply as a trader (null); discovery() overrides
//     defaultLimit    base credit for a partner you add, in credits (10e6 = 10,000,000)
//     applicantLimit  base credit for a discovery applicant (0: they deliver into
//                     our bids before we deliver to them)
//     maxApplicants   most unapproved applicants kept at once (20); more are ignored
//     trustGrowth     credit earned per credit of honoured trade (0.25): a partner's
//                     limit is base + trustGrowth x min(traded value sent, received),
//                     so it grows with the volume both sides have actually delivered
//                     (booked deliveries only; adjust() and concede() do not count)
//     trustMax        ceiling on any partner's limit (100e6)
//     refreshTicks    re-read each partner's book this often (50)
//     publishEvery    republish our book this often, segmentByTabTrade mode (20)
//     scanEvery       book new transfers this often (5)
//     reconcileEvery  compare ledgers this often; 0 = manual reconcile() only (500)
//     autoFill        true: deliver into bids at or above our ask automatically;
//                     false: deliveries only with fill() (default false)
//     maxFill         largest single automatic delivery of a non-energy resource (10e3)
//     maxFillEnergy   largest single automatic energy delivery (50e3)
//     fillSizes       optional per-resource sizes, overriding both: {XGH2O: 3e3, battery: 20e3}
var DEFAULTS = { enabled: true, segment: 99, discovery: null, defaultLimit: 10e6, applicantLimit: 0, maxApplicants: 20, trustGrowth: 0.25, trustMax: 100e6, refreshTicks: 50, publishEvery: 20, scanEvery: 5, reconcileEvery: 500, autoFill: false, maxFill: 10e3, maxFillEnergy: 50e3, fillSizes: null };
var ACTION_TTL = 300, FILL_TTL = 1000, TABTX = 20, REFLECT = 10, LATE_BID = 300;

function num(v) { var n = Number(v); return isFinite(n) ? n : NaN; }
function obj(v) { return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; }
function sum(rooms) { var n = 0, r = obj(rooms); for (var k in r) n += r[k]; return n; }
function cleanRooms(rooms) { var out = {}, r = obj(rooms); for (var k in r) if (num(r[k]) > 0) out[k] = Math.floor(num(r[k])); return out; }
function one(key, value) { var o = {}; o[key] = value; return o; }

// A partner's book as read from their segment, or null. Every field is
// validated and bounded (names, finite numbers, counts at each level), so a
// partner cannot store arbitrary data in our Memory.
var NAME = /^[A-Za-z0-9_-]{1,40}$/, RES = /^[A-Za-z0-9_]{1,30}$/, ROOM = /^[EW][0-9]{1,3}[NS][0-9]{1,3}$/, MAX_RAW = 100000;
function pos(v) { var n = num(v); return n > 0 && n < 1e15 ? n : NaN; }
function fin(v) { var n = num(v); return Math.abs(n) < 1e15 ? n : NaN; }
function take(o, re, n, map) { var out = {}, c = 0; Object.keys(obj(o)).forEach(function (k) { if (c >= n || !re.test(k)) return; var v = map(o[k]); if (v) { out[k] = v; c++; } }); return out; }
function parse(d) {
  if (!d || d.proto !== PROTO || d.v !== VERSION) return null;
  var buy = take(d.buy, RES, 60, function (o) { o = obj(o); var bid = pos(o.bid); if (!(bid > 0)) return null;
    var rooms = take(o.rooms, ROOM, 20, function (q) { var n = pos(q); return n > 0 ? Math.floor(n) : null; }); return { bid: bid, rooms: rooms }; });
  var sell = take(d.sell, RES, 60, function (o) { o = obj(o); var ask = pos(o.ask); if (!(ask > 0)) return null; var out = { ask: ask }, q = pos(o.qty); if (q > 0) out.qty = Math.floor(q); return out; });
  var partners = take(d.partners, NAME, 100, function (o) { o = obj(o); var out = {};
    ['rep', 'net', 'sent', 'received', 'limit'].forEach(function (k) { var n = fin(o[k]); if (isFinite(n)) out[k] = n; }); return out; });
  var book = { v: d.v, tick: Math.floor(fin(d.tick)) || 0, buy: buy, sell: sell, partners: partners }, disc = obj(d.discovery);
  if (typeof disc.room === 'string' && ROOM.test(disc.room) && typeof disc.resource === 'string' && RES.test(disc.resource) && pos(disc.qty) > 0)
    book.discovery = { room: disc.room, resource: disc.resource, qty: Math.floor(pos(disc.qty)) };
  return book;
}

function create(opts) {
  opts = opts || {};
  var self = {}, published = false, defaultSet = false;
  var settings = function () { return Object.assign({}, DEFAULTS, opts.settings ? opts.settings() : {}); };
  var state = function () {
    var m = opts.memory ? opts.memory() : (Memory.tabtrade = Memory.tabtrade || {});
    ['buy', 'sell', 'partners', 'book', 'lastBid', 'cursor', 'reconcile'].forEach(function (k) { if (!m[k] || typeof m[k] !== 'object') m[k] = {}; });
    ['actions', 'fills', 'seen'].forEach(function (k) { if (!Array.isArray(m[k])) m[k] = []; });
    // Ledgers poisoned by a non-finite booking (older versions) restart that
    // field at 0 once, logged; reconcile()/concede() can restore the true value.
    if (m.healed !== Game.time) { m.healed = Game.time; Object.keys(m.partners).forEach(function (n) { var p = m.partners[n], bad = [];
      ['sentV', 'recvV', 'sentU', 'recvU'].forEach(function (k) { if (!isFinite(p[k])) { p[k] = 0; bad.push(k); } });
      if (bad.length) { if (!Array.isArray(p.log)) p.log = []; p.log.push({ tick: Game.time, dir: 'repair', value: 0, note: 'reset non-finite ' + bad.join(',') }); if (p.log.length > TABTX) p.log.shift(); rate(p); } }); }
    return m;
  };
  // Discovery endpoint: set with discovery(room, resource, qty), cleared with
  // discovery(null); falls back to settings().discovery.
  var discovery = function () { var d = state().discovery; return d === undefined ? settings().discovery || null : d; };
  self.discovery = function (room, resource, qty) {
    if (arguments.length === 0) return { discovery: discovery() };
    if (room === null) { state().discovery = null; return { discovery: null }; }
    if (typeof room !== 'string' || typeof resource !== 'string' || !(num(qty) > 0)) return { error: 'discovery(room, resource, qty)' };
    state().discovery = { room: room, resource: resource, qty: Math.floor(num(qty)) }; return { discovery: state().discovery };
  };
  var me = function () {
    if (opts.username) return opts.username();
    for (var k in Game.spawns) return Game.spawns[k].owner.username;
    return undefined;
  };
  var send = opts.send || function (room, resource, qty, to, description) {
    var t = room.terminal; if (!t || t.cooldown) return ERR_TIRED;
    return t.send(resource, qty, to, description);
  };

  // ---------- our orders ----------
  // lastBid[resource] = {bid, tick, rooms, peak}: the latest bid and its rooms
  // (kept after a cancel), and for LATE_BID ticks after a bid is lowered, the
  // higher price it replaced: deliveries a partner made against our published
  // book are honoured at that price (never above their stated price).
  function noteBid(resource, bid, rooms) {
    var s = state(), prev = s.lastBid[resource], high = 0;
    if (prev) { high = num(prev.bid) || 0; if (prev.peak && Game.time <= prev.peak.until) high = Math.max(high, num(prev.peak.bid) || 0); }
    var entry = { bid: num(bid), tick: Game.time, rooms: Object.assign({}, obj(rooms)) };
    if (high > entry.bid) entry.peak = { bid: high, until: Game.time + LATE_BID };
    s.lastBid[resource] = entry;
  }
  // buy(resource, amount, bid, room): one bid per resource; each call sets the
  // bid and that room's quantity (other rooms keep theirs).
  self.buy = function (resource, amount, bid, room) {
    if (typeof resource !== 'string' || !(num(bid) > 0) || typeof room !== 'string') return { error: 'buy(resource, amount, bid, room)' };
    var s = state(), o = s.buy[resource] || { bid: num(bid), rooms: {} };
    o.bid = num(bid);
    if (num(amount) > 0) o.rooms[room] = Math.floor(num(amount)); else delete o.rooms[room];
    noteBid(resource, o.bid, o.rooms);
    if (!Object.keys(o.rooms).length) { delete s.buy[resource]; return { buy: one(resource, null) }; }
    s.buy[resource] = o; return { buy: one(resource, o) };
  };
  // sell(resource, amount, ask): an ask; bids at or above it are filled. amount
  // caps the total delivered (omit or 0 for no cap).
  self.sell = function (resource, amount, ask) {
    if (typeof resource !== 'string' || !(num(ask) > 0)) return { error: 'sell(resource, amount, ask)' };
    var o = { ask: num(ask) }; if (num(amount) > 0) o.qty = Math.floor(num(amount));
    state().sell[resource] = o; return { sell: one(resource, o) };
  };
  // Helpers for an existing order.
  self.setPrice = function (type, resource, price) {
    var s = state(), o = s[type] && s[type][resource], key = type === 'buy' ? 'bid' : 'ask';
    if (!o) return { error: 'no ' + type + ' order for ' + resource };
    if (!(num(price) > 0)) return { error: 'a positive price is required' };
    o[key] = num(price); if (type === 'buy') noteBid(resource, o.bid, o.rooms);
    return one(type, one(resource, o));
  };
  // setRoom(resource, room, qty): a buy's delivery room quantity; 0 removes the room.
  self.setRoom = function (resource, room, qty) {
    var o = state().buy[resource]; if (!o) return { error: 'no buy order for ' + resource };
    return self.buy(resource, qty, o.bid, room);
  };
  // setQty(resource, qty): a sell's total cap; 0 or null removes the cap.
  self.setQty = function (resource, qty) {
    var o = state().sell[resource]; if (!o) return { error: 'no sell order for ' + resource };
    if (num(qty) > 0) o.qty = Math.floor(num(qty)); else delete o.qty;
    return { sell: one(resource, o) };
  };
  // replace('buy', 'XGH2O', {bid, rooms:{room: qty}}) or replace('sell', 'L', {ask, qty}).
  self.replace = function (type, resource, block) {
    block = obj(block);
    if (type === 'buy') {
      var rooms = cleanRooms(block.rooms);
      if (!(num(block.bid) > 0) || !Object.keys(rooms).length) return { error: 'a buy block needs a bid and rooms' };
      state().buy[resource] = { bid: num(block.bid), rooms: rooms }; noteBid(resource, num(block.bid), rooms);
      return { buy: one(resource, state().buy[resource]) };
    }
    if (type === 'sell') return self.sell(resource, block.qty, block.ask);
    return { error: "type is 'buy' or 'sell'" };
  };
  self.cancel = function (type, resource) {
    if (type !== 'buy' && type !== 'sell') return { error: "type is 'buy' or 'sell'" };
    var s = state(), had = !!s[type][resource];
    if (had && type === 'buy') { var l = s.lastBid[resource]; if (l) { l.tick = Game.time; l.rooms = Object.assign({}, obj(s.buy[resource].rooms)); } }
    delete s[type][resource]; return { cancelled: had };
  };
  self.orders = function () { var s = state(); return { buy: s.buy, sell: s.sell }; };

  // ---------- partners ----------
  function rate(p) {
    // net: value we delivered minus value received; positive means they owe us.
    p.net = Math.round(p.sentV - p.recvV); delete p.tab;
    var big = Math.max(p.sentV, p.recvV); p.rep = big > 0 ? Math.round(50 + 50 * (p.recvV - p.sentV) / big) : 50;
  }
  function partner(name, status) {
    var s = state(), cfg = settings(), base = status === 'new' ? num(cfg.applicantLimit) : num(cfg.defaultLimit);
    if (!(base >= 0)) base = status === 'new' ? DEFAULTS.applicantLimit : DEFAULTS.defaultLimit;
    if (!s.partners[name]) s.partners[name] = { since: Game.time, status: status || 'new', limit: base,
      sentV: 0, recvV: 0, sentU: 0, recvU: 0, net: 0, rep: 50, txs: [] };
    return s.partners[name];
  }
  // Effective credit: the partner's base limit plus trust earned from honoured
  // trade (trustGrowth x the smaller of booked delivery value sent and
  // received: tradeS / tradeR), capped at trustMax.
  function limitOf(p) {
    var cfg = settings(), base = num(p.limit) >= 0 ? num(p.limit) : 0, g = num(cfg.trustGrowth) >= 0 ? num(cfg.trustGrowth) : DEFAULTS.trustGrowth;
    var max = num(cfg.trustMax) >= 0 ? num(cfg.trustMax) : DEFAULTS.trustMax, earned = g * Math.max(0, Math.min(num(p.tradeS) || 0, num(p.tradeR) || 0));
    return Math.round(Math.max(base, Math.min(max, base + earned)));
  }
  self.limitOf = function (name) { var p = state().partners[name]; return p ? limitOf(p) : { error: 'unknown partner ' + name }; };
  var active = function (p) { return !!p && p.status !== 'blocked'; };
  self.partners = function () { return state().partners; };
  self.addPartner = function (name, limit) { var p = partner(name, 'active'); if (p.status === 'new') p.status = 'active'; if (num(limit) >= 0) p.limit = num(limit); return one(name, p); };
  self.setPartner = function (name, fields) {
    var p = state().partners[name]; if (!p) return { error: 'unknown partner ' + name };
    fields = fields || {}; if (fields.limit !== undefined) p.limit = num(fields.limit); if (fields.status !== undefined) p.status = fields.status;
    rate(p); return one(name, p);
  };
  self.setLimit = function (name, limit) { return self.setPartner(name, { limit: limit }); };
  // adjust(name, credits, note): a manual balance entry. Positive credits mean
  // they owe us more (e.g. value we gave before trading through TabTrade);
  // negative means we owe them more.
  self.adjust = function (name, credits, note) {
    var p = state().partners[name]; if (!p) return { error: 'unknown partner ' + name };
    var v = num(credits); if (!isFinite(v) || !v) return { error: 'credits must be a non-zero number' };
    if (v > 0) p.sentV += v; else p.recvV += -v;
    log(p, { tick: Game.time, dir: 'adjust', value: Math.round(v), note: String(note || '').slice(0, 60) });
    rate(p); return one(name, { rep: p.rep, net: p.net, sent: Math.round(p.sentV), received: Math.round(p.recvV), limit: limitOf(p) });
  };
  // ledger(name): recent bookings and adjustments for a partner (newest last).
  self.ledger = function (name) { var p = state().partners[name]; return p ? (p.log || []) : { error: 'unknown partner ' + name }; };
  // update(): book new transfers now instead of waiting for the 5-tick scan.
  self.update = function () {
    self.scan(); var s = state(), out = {};
    Object.keys(s.partners).forEach(function (n) { var p = s.partners[n]; out[n] = { rep: p.rep, net: Math.round(p.sentV - p.recvV), sent: Math.round(p.sentV), received: Math.round(p.recvV), limit: limitOf(p) }; });
    return out;
  };
  self.removePartner = function (name) { var s = state(), had = !!s.partners[name]; delete s.partners[name]; delete s.book[name]; return { removed: had }; };

  // ---------- partners' books ----------
  // ingest(name, rawSegmentString | null, error?): store what a partner published.
  self.ingest = function (name, data, error) {
    var s = state(), d = null; if (typeof data === 'string' && data.length <= MAX_RAW) { try { d = JSON.parse(data); } catch (e) { d = null; } }
    var book = parse(d);
    s.book[name] = book ? Object.assign(book, { seen: Game.time }) : { seen: Game.time, error: error || 'segment is not ' + TAG };
    return s.book[name];
  };
  // Partners whose book is due for a read (oldest first).
  self.due = function () {
    var s = state(), every = num(settings().refreshTicks) || 50, seen = function (n) { return (s.book[n] && s.book[n].seen) || -Infinity; };
    return Object.keys(s.partners).filter(function (n) { return active(s.partners[n]) && !(Game.time - seen(n) < every); })
      .sort(function (a, b) { return seen(a) - seen(b); });
  };
  // Quantity of a partner's bid room still open, net of our deliveries they have not republished yet.
  function open(name, resource, room) {
    var s = state(), b = s.book[name], o = b && b.buy && b.buy[resource], q = o ? num(o.rooms && o.rooms[room]) || 0 : 0, seenTick = (b && b.tick) || 0;
    s.actions.forEach(function (a) { if (a.partner === name && a.resource === resource && a.to === room) q -= a.qty; });
    s.fills.forEach(function (f) { if (f.p === name && f.r === resource && f.room === room && !(seenTick > f.tick + REFLECT)) q -= f.qty; });
    return Math.max(0, q);
  }
  // quotes('L'): partners' asks (cheapest first) and bids (highest first, open qty per room).
  self.quotes = function (resource) {
    var s = state(), asks = [], bids = [];
    Object.keys(s.partners).forEach(function (name) {
      var b = s.book[name]; if (!b || b.error || !active(s.partners[name])) return;
      var age = Game.time - (b.seen || 0), sl = b.sell && b.sell[resource], by = b.buy && b.buy[resource];
      if (sl && num(sl.ask) > 0 && !(num(sl.qty) <= 0)) asks.push({ partner: name, ask: num(sl.ask), qty: num(sl.qty) > 0 ? num(sl.qty) : null, age: age });
      if (by && num(by.bid) > 0) {
        var rooms = {}; Object.keys(obj(by.rooms)).forEach(function (r) { var q = open(name, resource, r); if (q > 0) rooms[r] = q; });
        if (Object.keys(rooms).length) bids.push({ partner: name, bid: num(by.bid), qty: sum(rooms), rooms: rooms, age: age });
      }
    });
    return { asks: asks.sort(function (a, b) { return a.ask - b.ask; }), bids: bids.sort(function (a, b) { return b.bid - a.bid; }) };
  };
  // best('L','buy') -> cheapest ask; best('L','sell') -> highest bid to deliver into.
  self.best = function (resource, type) { var q = self.quotes(resource); return (type === 'sell' ? q.bids : q.asks)[0] || null; };

  // ---------- delivering (executing) ----------
  function stockMax(resource) {
    var best = 0; for (var k in Game.rooms) { var r = Game.rooms[k]; if (r.controller && r.controller.my && r.terminal) best = Math.max(best, r.terminal.store[resource] || 0); }
    return best;
  }
  function exposure(name, p) {
    var s = state(), v = Math.round(p.sentV - p.recvV);
    s.actions.forEach(function (a) { if (a.partner === name) v += a.qty * a.price; });
    s.fills.forEach(function (f) { if (f.p === name && f.tick >= (s.scanned || 0)) v += f.qty * f.price; });
    return v;
  }
  function queue(name, resource, room, qty, price, fromRoom, auto) {
    var a = { partner: name, to: room, resource: resource, qty: qty, price: price, desc: TAG + ' fill ' + resource + '@' + price, tick: Game.time };
    if (fromRoom) a.from = fromRoom; if (auto) a.auto = true;
    state().actions.push(a); return { queued: a };
  }
  // fill(name, resource, qty, fromRoom?): deliver into a partner's bid now (their
  // largest open room), regardless of our ask. They owe qty x their bid.
  self.fill = function (name, resource, qty, fromRoom) {
    var s = state(), p = s.partners[name], b = s.book[name], o = b && b.buy && b.buy[resource];
    if (!active(p)) return { error: name + ' is not an active partner' };
    if (!o || !(num(o.bid) > 0)) return { error: name + ' has no bid for ' + resource };
    var room = null, q = 0; Object.keys(obj(o.rooms)).forEach(function (r) { var x = open(name, resource, r); if (x > q) { q = x; room = r; } });
    var amount = Math.min(Math.floor(num(qty)), q); if (!(amount > 0)) return { error: 'nothing open to fill' };
    return queue(name, resource, room, amount, num(o.bid), fromRoom, false);
  };
  self.cancelFill = function (name, resource) { var s = state(), n = s.actions.length; s.actions = s.actions.filter(function (a) { return !(a.partner === name && (!resource || a.resource === resource)); }); return { cancelled: n - s.actions.length }; };
  // Largest automatic delivery: a per-resource size if set, else maxFillEnergy or maxFill.
  function fillSize(cfg, resource) {
    var o = obj(cfg.fillSizes)[resource];
    var n = num(o) > 0 ? num(o) : resource === 'energy' ? num(cfg.maxFillEnergy) : num(cfg.maxFill);
    return n > 0 ? Math.floor(n) : Infinity;
  }
  // Auto-fill: deliver into partners' bids at or above our ask, within their limit and our stock.
  function autoFill() {
    var s = state(), cfg = settings(); if (cfg.autoFill !== true) return;
    Object.keys(s.partners).forEach(function (name) {
      var p = s.partners[name], b = s.book[name]; if (!active(p) || !b || b.error) return;
      Object.keys(obj(b.buy)).forEach(function (resource) {
        var o = s.sell[resource], bid = num(b.buy[resource] && b.buy[resource].bid);
        if (!o || !(bid >= num(o.ask))) return;
        if (s.actions.some(function (a) { return a.partner === name && a.resource === resource; })) return;
        var room = null, q = 0; Object.keys(obj(b.buy[resource].rooms)).forEach(function (r) { var x = open(name, resource, r); if (x > q) { q = x; room = r; } });
        var amount = Math.min(q, num(o.qty) > 0 ? num(o.qty) : Infinity, fillSize(cfg, resource), stockMax(resource),
          Math.floor((limitOf(p) - exposure(name, p)) / bid));
        if (amount > 0) queue(name, resource, room, Math.floor(amount), bid, null, true);
      });
    });
  }
  // A delivery is recorded once, when it succeeds (now, or when a host queue
  // reports back later in the tick).
  function settle(a, room, code) {
    if (code !== OK || a.settled) return;
    a.settled = true;
    var s = state();
    s.fills.push({ p: a.partner, r: a.resource, room: a.to, qty: a.qty, price: a.price, tick: Game.time });
    var o = a.auto && s.sell[a.resource];
    if (o && num(o.qty) > 0) { o.qty -= a.qty; if (o.qty <= 0) delete s.sell[a.resource]; }
    s.actions = s.actions.filter(function (x) { return x !== a && !(x.tick === a.tick && x.partner === a.partner && x.resource === a.resource && x.to === a.to && x.qty === a.qty); });
    if (opts.onDelivery) opts.onDelivery({ partner: a.partner, resource: a.resource, qty: a.qty, price: a.price, room: room.name, to: a.to });
  }
  function execute() {
    var s = state(), used = {};
    var allowed = opts.sourceRooms ? opts.sourceRooms() : null;
    s.actions.slice().forEach(function (a) {
      if (Game.time - a.tick > ACTION_TTL) { s.actions = s.actions.filter(function (x) { return x !== a; }); return; }
      if (a.queued === Game.time) return;
      var rooms = a.from ? [Game.rooms[a.from]] : (allowed ? allowed.map(function (n) { return Game.rooms[n]; }) :
        Object.keys(Game.rooms).map(function (k) { return Game.rooms[k]; }))
        .filter(function (r) { return r && r.controller && r.controller.my && r.terminal; })
        .sort(function (x, y) { return (y.terminal.store[a.resource] || 0) - (x.terminal.store[a.resource] || 0); });
      var room = rooms.filter(function (r) {
        return r && r.terminal && !used[r.name] && (r.terminal.store[a.resource] || 0) >= a.qty &&
          (r.terminal.store.energy || 0) >= Game.market.calcTransactionCost(a.qty, r.name, a.to) + (a.resource === 'energy' ? a.qty : 0);
      })[0];
      if (!room) return;
      used[room.name] = true;
      var code = send(room, a.resource, a.qty, a.to, a.desc, function (c) { settle(a, room, c); });
      if (code === QUEUED) a.queued = Game.time; else settle(a, room, code);
    });
  }

  // ---------- ledger ----------
  function log(p, entry) { if (!Array.isArray(p.log)) p.log = []; p.log.push(entry); if (p.log.length > TABTX) p.log.shift(); }
  function book(p, dir, tx, value) {
    if (!(isFinite(value) && value >= 0)) value = 0;
    if (dir === 'sent') { p.sentU += tx.amount; p.sentV += value; p.tradeS = (num(p.tradeS) || 0) + value; } else { p.recvU += tx.amount; p.recvV += value; p.tradeR = (num(p.tradeR) || 0) + value; }
    p.txs.push(tx.transactionId); if (p.txs.length > TABTX) p.txs.shift(); p.last = tx.time;
    log(p, { id: tx.transactionId, tick: tx.time, dir: dir, r: tx.resourceType, qty: tx.amount, value: Math.round(value) });
    rate(p);
  }
  // New transfers since the last scan. Game.market lists are newest first, so
  // walk from the front and stop at the cursor (last tick seen, plus the ids
  // already handled on that tick): each scan touches only new transfers.
  function fresh(list, key) {
    var s = state(), c = s.cursor[key], out = [];
    if (!list || !list.length) return out;
    var legacy = c ? null : s.seen;   // pre-cursor dedupe list, used once
    for (var i = 0; i < list.length; i++) {
      var tx = list[i];
      if (c && tx.time < c.tick) break;
      if (c && tx.time === c.tick && c.ids.indexOf(tx.transactionId) >= 0) continue;
      if (legacy && legacy.indexOf(tx.transactionId) >= 0) continue;
      out.push(tx);
    }
    var top = list[0].time, ids = [];
    for (var j = 0; j < list.length && list[j].time === top; j++) ids.push(list[j].transactionId);
    if (c && c.tick === top) ids = ids.concat(c.ids.filter(function (id) { return ids.indexOf(id) < 0; }));
    s.cursor[key] = { tick: top, ids: ids };
    if (legacy) s.seen = [];
    return out;
  }
  // Book partner transfers. Market fills (tx.order) and our own internal sends
  // are skipped before any other work.
  self.scan = function () {
    var s = state(), us = me(), disc = discovery();
    fresh(Game.market.incomingTransactions, 'in').forEach(function (tx) {
      if (tx.order) return;
      var from = tx.sender && tx.sender.username; if (!from || from === us) return;
      var p = s.partners[from];
      if (!p) {
        var waiting = Object.keys(s.partners).filter(function (k) { return s.partners[k].status === 'new'; }).length, cap = num(settings().maxApplicants);
        if (disc && tx.amount === disc.qty && tx.to === disc.room && tx.resourceType === disc.resource && waiting < (cap >= 0 ? cap : DEFAULTS.maxApplicants)) {
          var n = partner(from, 'new'); n.applied = tx.time; book(n, 'recv', tx, 0); }
        return;
      }
      var m = tx.description ? PARSE.exec(tx.description) : null, value = 0;
      if (m && m[1] === tx.resourceType) {
        // A delivery into our bid: valued at the stated price, never above our
        // bid. A bid lowered or cancelled within LATE_BID ticks still honours
        // its higher price. Only the quantity still open in that room is
        // credited; anything beyond it, or to a room we did not bid for, books
        // at 0 (a gift, not debt repayment).
        var o = s.buy[tx.resourceType], last = s.lastBid[tx.resourceType], recent = last && Game.time - last.tick <= LATE_BID;
        var bid = o ? num(o.bid) : recent ? num(last.bid) : 0;
        if (last && last.peak && Game.time <= last.peak.until) bid = Math.max(bid, num(last.peak.bid) || 0);
        var rooms = o ? o.rooms : recent ? obj(last.rooms) : {}, openQty = Math.max(0, num(rooms[tx.to]) || 0);
        var credited = Math.min(tx.amount, openQty), price = Math.min(num(m[2]), bid);
        value = credited > 0 && price > 0 && isFinite(price) ? price * credited : 0;
        if (credited > 0) { rooms[tx.to] = openQty - credited; if (!rooms[tx.to]) delete rooms[tx.to]; }
        if (o && !Object.keys(o.rooms).length) { if (last) { last.tick = Game.time; last.rooms = {}; } delete s.buy[tx.resourceType]; }
      }
      book(p, 'recv', tx, value);
      if (value > 0 && opts.onReceipt) opts.onReceipt({ partner: from, resource: tx.resourceType, qty: tx.amount, price: value / tx.amount, value: value, room: tx.to, transactionId: tx.transactionId });
    });
    fresh(Game.market.outgoingTransactions, 'out').forEach(function (tx) {
      if (tx.order) return;
      var to = tx.recipient && tx.recipient.username, p = to && to !== us && s.partners[to]; if (!p) return;
      var m = tx.description ? PARSE.exec(tx.description) : null;
      book(p, 'sent', tx, m && m[1] === tx.resourceType ? num(m[2]) * tx.amount : 0);
    });
    s.scanned = Game.time;
  };

  // ---------- reconciling ----------
  // Each partner publishes its view of us (partners[<our name>]: sent, received).
  // Their sent should equal our received and their received our sent. Reports
  // are saved by player name in state.reconcile (e.g. Memory.tabtrade.reconcile.alice).
  function compare(name) {
    var s = state(), p = s.partners[name], b = s.book[name], us = me();
    if (!p) return { error: 'unknown partner ' + name };
    var ours = { sent: Math.round(p.sentV), received: Math.round(p.recvV), net: Math.round(p.sentV - p.recvV) };
    var r = { tick: Game.time, ours: ours };
    if (!b || b.error) { r.status = 'no book'; if (b && b.error) r.reason = b.error; return r; }
    var t = b.partners && b.partners[us];
    r.bookAge = Game.time - (b.tick || b.seen || 0);
    if (!t) { r.status = 'not listed'; return r; }   // they don't (yet) trade with us
    r.theirs = { sent: Math.round(num(t.sent) || 0), received: Math.round(num(t.received) || 0), net: Math.round(num(t.net) || 0), limit: num(t.limit), rep: num(t.rep) };
    // diff > 0: we count more than they do.
    r.diff = { sent: ours.sent - r.theirs.received, received: ours.received - r.theirs.sent };
    r.status = r.diff.sent || r.diff.received ? 'differs' : 'agrees';
    return r;
  }
  // reconcile(name?): compare one partner, or all of them, and save the reports.
  self.reconcile = function (name) {
    var s = state(), names = name ? [name] : Object.keys(s.partners).filter(function (n) { return active(s.partners[n]); }), out = {};
    names.forEach(function (n) { var r = compare(n); if (!r.error) s.reconcile[n] = r; out[n] = r; });
    s.reconciled = Game.time; return out;
  };
  // concede(name): adopt the partner's view of our trades (their received becomes
  // our sent, their sent our received). Either side may concede to the other.
  self.concede = function (name) {
    var s = state(), p = s.partners[name], r = compare(name);
    if (r.error) return r;
    if (!r.theirs) return { error: 'nothing to concede to: ' + r.status };
    var before = Math.round(p.sentV - p.recvV);
    p.sentV = r.theirs.received; p.recvV = r.theirs.sent; rate(p);
    log(p, { tick: Game.time, dir: 'concede', value: p.net - before, note: 'matched ' + name + "'s ledger" });
    s.reconcile[name] = compare(name); return one(name, s.reconcile[name]);
  };

  // ---------- publishing ----------
  self.payload = function () {
    var s = state(), cfg = settings(), partners = {};
    Object.keys(s.partners).forEach(function (n) { var p = s.partners[n]; if (p.status !== 'blocked') partners[n] = { rep: p.rep, net: Math.round(p.sentV - p.recvV), sent: Math.round(p.sentV), received: Math.round(p.recvV), limit: limitOf(p) }; });
    var out = { proto: PROTO, v: VERSION, tick: Game.time, buy: s.buy, sell: s.sell, partners: partners };
    var d = discovery(); if (d) out.discovery = d;
    return out;
  };
  // io 'self': read one due partner per tick, publish every publishEvery ticks.
  function io() {
    var s = state(), cfg = settings(), seg = num(cfg.segment);
    var f = RawMemory.foreignSegment, a = s.asked;
    if (a) {
      if (f && f.id === seg && f.username === a.name) { self.ingest(a.name, f.data); delete s.asked; }
      else if (Game.time - a.tick >= 2) { self.ingest(a.name, null, 'no public segment ' + seg); delete s.asked; }
    }
    if (!s.asked) { var next = self.due()[0]; if (next) { RawMemory.setActiveForeignSegment(next, seg); s.asked = { name: next, tick: Game.time }; } }
    if (!published || Game.time - (s.publishedAt || 0) >= (num(cfg.publishEvery) || 20)) {
      if (RawMemory.segments[seg] === undefined) (opts.activate || function (id) { RawMemory.setActiveSegments([id]); })(seg);
      else { RawMemory.segments[seg] = JSON.stringify(self.payload()); s.publishedAt = Game.time; published = true; }
    }
    if (!defaultSet) { RawMemory.setPublicSegments([seg]); RawMemory.setDefaultPublicSegment(seg); defaultSet = true; }
  }
  // Call once per tick.
  self.run = function () {
    var cfg = settings(); if (!cfg.enabled) return;
    var s = state();
    s.fills = s.fills.filter(function (f) { return Game.time - f.tick < FILL_TTL; });
    if (opts.segmentByTabTrade !== false && opts.io !== 'host') io();
    var every = Math.max(1, num(cfg.scanEvery) || 5); if (Game.time - (s.scanned || 0) >= every) self.scan();
    var rec = num(cfg.reconcileEvery); if (rec > 0 && Game.time - (s.reconciled || 0) >= rec) self.reconcile();
    autoFill();
    if (s.actions.length) execute();
  };
  self.settings = settings;
  return self;
}

module.exports = { create: create, parse: parse, VERSION: VERSION, RELEASE: RELEASE, PROTO: PROTO, TAG: TAG, QUEUED: QUEUED };
