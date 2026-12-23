"use strict";
// system.tabTrade — trading with allies through TabTrade (tabtrade.js, vendored unchanged from the allies'
// addon). Replaces simpleAllies (segment 90), which is retired here on every shard.
//
// TabTrade in short: each bot publishes a book on public segment 99 (bids: what it wants delivered, a
// price and a quantity per delivery room; asks: what it delivers, a price floor). A supplier delivers
// into a partner's bid with a priced description; both sides book the transfer against the same
// transactionId, so every partner has a running net in credits (positive: they owe us). Credits never
// move: we earn them by filling allies' bids and spend them when allies fill ours. A partner's limit
// caps what they may owe us; it grows with trade honoured both ways.
//
// Here (SHARDS: shardX, where the allies are; Memory.settings.tabTrade = true / false forces it per shard):
//   partners  ALLIES, whitelisted with ALLY_LIMIT credit. TabTrade's own discovery only lets others apply
//             to us (send exactly DISCOVERY_QTY energy to our endpoint room: they join with 0 credit, so
//             they must deliver first). We publish one, and apply once (and every REAPPLY ticks while
//             they still don't list us) to each ally whose book has one, so they add us too.
//   asks      what the market would sell, now held on shardX (runtime.world.holdMinerals): T3 and products
//             above the labs' sell line (system.labs.surplus), bars, oxidant, reductant and purifier, base
//             minerals above BASE_KEEP, deposit trade goods, and energy / batteries our rooms can spare
//             (spareIn: above reserve + ENERGY_MARGIN, past the energy queue's need; batteries above
//             BATTERY_KEEP). Priced ASK_FACTOR x the market reference price.
//   fills     every FILL_EVERY ticks we deliver into allies' bids for what we offer, highest bid first,
//             from the room whose send costs least, only while the bid less the transfer's energy (at the
//             market energy price) still pays our ask: a far requester gets less, or nothing. Within the
//             partner's credit (limit less what they owe and what is on its way), FILL_SIZE at a time.
//   requests  every DEMAND_EVERY ticks each partner's open bids are checked against what we could send now
//             (Memory.tabTradeDemand, console tradeDemand()): fill, partial, or why not (no surplus, no
//             credit, no stock, too far, we buy it ourselves). Their books are re-read every 50 ticks.
//   bids      requests while under target stockpile, recomputed every REFRESH ticks, at BID_FACTOR x the
//             reference price: T3 ranged, heal, move and tough below the labs' target (guard-boost needs
//             left out: the segment is public), each to the lab room holding least; energy for rooms in
//             the energy queue when the shard's own spare can't cover it, as batteries to a room with a
//             factory to crack them (and RECEIVE_MIN_LIQUID energy on hand), raw energy otherwise. A room
//             under attack or in a siege asks only for raw energy and XKHO2 (UNDER_ATTACK), and is
//             first in line for XKHO2.
// Sends go through `send`, which refuses a terminal another system used this tick (a second send would
// replace the first) and the market's deal ticks. Runs last in the tick.
//
// Memory.tabtrade: TabTrade's own state (orders, partners, ledgers, partners' books). Memory.tabTradeApplied
// [ally] = tick we applied to them. Memory.tabTradeApplications: incoming applications (anyone sending exactly
// our endpoint's qty to its room), each logged to the console once. Console: trade.partners(),
// trade.quotes('XKHO2'), tradeReport().
const TabTrade = require('tabtrade');

const ALLIES = ['Bezoka', '0xDEADFEED', 'Digital', 'kirk', 'Screepburner', 'WoodenRobot'];
// Partners no more (Atanner 2026-12-22: at war, system.autoAttack): off ALLIES alone they would stay partners in
// Memory.tabtrade, credit and all. Taken out again if they apply, or are added by hand.
const FORMER = ['Atanner'];
const SHARDS = new Set(['shardX']);
const SEGMENT = 99;
const OLD_SEGMENT = 90;            // simpleAllies'
const ALLY_LIMIT = 50e6;           // credit an ally may owe us (shardX prices: T3 ~6,000, energy ~200, battery ~1,400)
const TRUST_MAX = 500e6;
const DISCOVERY_QTY = 777;
const REAPPLY = 5000;              // re-sent while their book still doesn't list us
const MAX_APPLY_QTY = 5000;        // energy we always answer an ally's endpoint with, priced or not
const APPLY_VALUE_MAX = 1.5e6;     // any endpoint worth more than this (qty x reference price) is not answered
const APPLICATION_LOG = 50;        // incoming applications kept (Memory.tabTradeApplications.log)
const REFRESH = 100;
const FILL_EVERY = 10;
const ASK_FACTOR = 0.9;
const BID_FACTOR = 1;
const FILL_SIZE = 10000;
const MIN_FILL = 100;
const MIN_OFFER = 1000;
const MIN_REQUEST = 1000;
const BASE_KEEP = 75000;           // base minerals the shard keeps (market.FindBuyers sold above this)
const TERMINAL_FLOOR = 5000;       // terminal energy kept after paying a send
const TERMINAL_SPARE = 20000;      // terminal space a delivery room keeps free
const BOOST_BID_CAP = 10000;       // per room, re-bid every REFRESH
const ENERGY_BID_CAP = 100000;
const BATTERY_BID_CAP = 10000;
const ENERGY_TARGET = 250000;      // storage the energy queue fills a room to (system.rooms)
const RECEIVE_MIN_LIQUID = 50000;  // under this a room needs energy, not batteries (system.batteries)
const BATTERY_ENERGY = 10;
const ENERGY_MARGIN = 100000;      // energy a room keeps above its reserve before giving any
const BATTERY_KEEP = 50000;        // batteries a room keeps (system.batteries.BATTERY_TARGET)
const DEMAND_EVERY = 100;          // allies' requests digested (Memory.tabTradeDemand)

const REQUEST_BOOSTS = [
    RESOURCE_CATALYZED_KEANIUM_ALKALIDE,   // ranged
    RESOURCE_CATALYZED_LEMERGIUM_ALKALIDE, // heal
    RESOURCE_CATALYZED_ZYNTHIUM_ALKALIDE,  // move
    RESOURCE_CATALYZED_GHODIUM_ALKALIDE,   // tough
];
const BASE = [RESOURCE_HYDROGEN, RESOURCE_OXYGEN, RESOURCE_UTRIUM, RESOURCE_LEMERGIUM, RESOURCE_KEANIUM, RESOURCE_ZYNTHIUM];
const NO_KEEP = [RESOURCE_UTRIUM_BAR, RESOURCE_LEMERGIUM_BAR, RESOURCE_ZYNTHIUM_BAR, RESOURCE_KEANIUM_BAR,
    RESOURCE_OXIDANT, RESOURCE_REDUCTANT, RESOURCE_PURIFIER];

function enabled() {
    if (!require('runtime.world').market()) return false;
    const forced = Memory.settings && Memory.settings.tabTrade;
    if (forced === true || forced === false) return forced;
    return !!(Game.shard && SHARDS.has(Game.shard.name));
}

function amount(s, res) {
    return (s && s.store && s.store[res]) || 0;
}
function held(room, res) {
    return amount(room.storage, res) + amount(room.terminal, res);
}
function owned() {
    const bait = require('system.bait');
    return Object.values(Game.rooms).filter(r => r.controller && r.controller.my && !bait.isBait(r.name));
}
// Under attack or in a siege: it asks for nothing, so its need doesn't show on the public segment.
function attacked(room) {
    return (Memory.roomsUnderAttack || []).includes(room.name) || !!require('system.guardBoosts').roomState(room.name);
}
function receiving(room) {
    return !!room.terminal && !require('base.migrate').evacuating(room.terminal);
}
// What a room under attack or in a siege may still ask for: raw energy and the ranged boost.
const UNDER_ATTACK = new Set([RESOURCE_ENERGY, RESOURCE_CATALYZED_KEANIUM_ALKALIDE]);
function price(res) {
    const p = require('system.market').referencePrice(res);
    return p > 0 ? p : undefined;
}
function tidy(p) {
    return Math.round(p * 1000) / 1000;
}

// ---------------------------------------------------------------- terminals used this tick
// A terminal takes one send a tick: a second replaces the first. Every send that went through is noted,
// so ours never displaces another system's.
const used = {};
function install() {
    if (typeof StructureTerminal === 'undefined' || StructureTerminal.prototype.send.__tabTrade) return;
    const original = StructureTerminal.prototype.send;
    const wrapped = function (...args) {
        const code = original.apply(this, args);
        if (code === OK) used[this.id] = Game.time;
        return code;
    };
    wrapped.__tabTrade = true;
    StructureTerminal.prototype.send = wrapped;
}
function busy(terminal) {
    return !terminal || terminal.cooldown > 0 || used[terminal.id] === Game.time;
}
function send(room, res, qty, to, description) {
    const t = room.terminal;
    if (busy(t) || Game.time % 50 === 0) return ERR_TIRED;   // % 50: the market's deals (system.market)
    const code = t.send(res, qty, to, description);
    if (code === OK) used[t.id] = Game.time;
    return code;
}

// ---------------------------------------------------------------- segments
function activeIds() {
    const ids = [];
    if (enabled()) ids.push(SEGMENT);
    if (!Memory.allySegmentRetired) ids.push(OLD_SEGMENT);
    return ids;
}
// simpleAllies' segment 90: emptied and made private once per shard, then closed.
function retireOldSegment() {
    if (Memory.allySegmentRetired) {
        if (RawMemory.segments[OLD_SEGMENT] !== undefined) require('runtime.segments').activate(activeIds());
        return;
    }
    delete Memory.allySeen;
    if (RawMemory.segments[OLD_SEGMENT] === undefined) {
        require('runtime.segments').activate(activeIds());
        return;
    }
    RawMemory.segments[OLD_SEGMENT] = '';
    RawMemory.setPublicSegments(enabled() ? [SEGMENT] : []);
    Memory.allySegmentRetired = Game.time;
}

// ---------------------------------------------------------------- the TabTrade instance
function username() {
    for (const room of Object.values(Game.rooms)) if (room.controller && room.controller.my && room.controller.owner) return room.controller.owner.username;
    for (const k in Game.spawns) return Game.spawns[k].owner.username;
    return undefined;
}
// Our endpoint: the first of our rooms with a terminal by name, so it stays put. Memory.settings.tabTradeDiscovery
// = 'room' pins it.
function discovery() {
    const pinned = Memory.settings && Memory.settings.tabTradeDiscovery;
    const names = owned().filter(r => r.terminal).map(r => r.name).sort();
    const room = pinned && names.includes(pinned) ? pinned : names[0];
    return room ? { room, resource: RESOURCE_ENERGY, qty: DISCOVERY_QTY } : null;
}

let tt = null;
let offerCache = { t: -Infinity, left: {} };   // what refreshOrders offered, less what fills have taken since
function instance() {
    if (tt) return tt;
    tt = TabTrade.create({
        memory: () => Memory.tabtrade || (Memory.tabtrade = {}),
        username,
        segmentByTabTrade: true,
        send,
        activate: () => require('runtime.segments').activate(activeIds()),
        onDelivery: i => console.log('[tabtrade] delivered ' + i.qty + ' ' + i.resource + ' to ' + i.partner + ' ' + i.to + ' from ' + i.room + ' at ' + i.price),
        onReceipt: i => console.log('[tabtrade] ' + i.partner + ' delivered ' + i.qty + ' ' + i.resource + ' to ' + i.room + ' (' + Math.round(i.value) + ' credits)'),
        settings: () => ({
            enabled: enabled(),
            segment: SEGMENT,
            discovery: discovery(),
            defaultLimit: ALLY_LIMIT,
            applicantLimit: 0,
            trustMax: TRUST_MAX,
            autoFill: false,   // fills are ours (fillBids): distance-aware
        }),
    });
    return tt;
}

// Every ally a partner; an ally who applied through discovery is promoted. Blocked stays blocked.
function ensurePartners(t) {
    const partners = t.partners();
    for (const name of ALLIES) {
        const p = partners[name];
        if (!p || p.status === 'new') t.addPartner(name, ALLY_LIMIT);
    }
    for (const name of FORMER) {
        if (!partners[name]) continue;
        t.removePartner(name);
        if (Memory.tabTradeApplied) delete Memory.tabTradeApplied[name];
        console.log('[tabtrade] ' + name + ' is no longer a partner');
    }
}

// ---------------------------------------------------------------- asks
// What the market would have sold (market.FindBuyers, system.market.sellCompounds), held on this shard.
function offers() {
    const labs = require('system.labs');
    const stock = labs.stockCached();
    const out = {};
    for (const res of labs.sellable()) {
        const n = labs.surplus(res, stock);
        if (n >= MIN_OFFER) out[res] = n;
    }
    for (const res of NO_KEEP) if ((stock[res] || 0) >= MIN_OFFER) out[res] = stock[res];
    for (const res of BASE) {
        const n = (stock[res] || 0) - BASE_KEEP;
        if (n >= MIN_OFFER) out[res] = n;
    }
    // Deposit trade goods: nothing here uses them (the market sells them too; whoever pays first).
    const budget = require('system.mineralBudget');
    for (const res in stock) if (budget.tradeGood(res) && stock[res] >= MIN_OFFER) out[res] = stock[res];
    // Energy and batteries only beyond what our own rooms keep (spareIn), and energy only past the queue's need.
    const rooms = owned();
    let energy = -queueNeed(rooms), batteries = 0;
    for (const room of rooms) {
        energy += spareIn(room, RESOURCE_ENERGY);
        batteries += spareIn(room, RESOURCE_BATTERY);
    }
    if (energy >= MIN_OFFER) out[RESOURCE_ENERGY] = Math.floor(energy);
    if (batteries >= MIN_OFFER) out[RESOURCE_BATTERY] = Math.floor(batteries);
    return out;
}

// What one room may give of energy or batteries (anything else: no room limit, the shard-wide offer
// decides). Energy: storage + terminal above its reserve and ENERGY_MARGIN, not while it is in the
// energy queue or under attack. Batteries: above BATTERY_KEEP, not while it cracks them.
function spareIn(room, res) {
    if (res === RESOURCE_ENERGY) {
        if (attacked(room) || (Memory.energyNeedRooms || []).includes(room.name)) return 0;
        const level = (room.controller && room.controller.level) || 0;
        return Math.max(0, held(room, RESOURCE_ENERGY) - require('system.energyFlow').RESERVE(level) - ENERGY_MARGIN);
    }
    if (res === RESOURCE_BATTERY) {
        const b = require('system.batteries');
        if (attacked(room)) return 0;
        // Above BATTERY_KEEP: the stockpile, plus what profitable rooms make for trade (system.batteries).
        return Math.min(b.forSale(room), Math.max(0, b.stock(room) - BATTERY_KEEP));
    }
    return Infinity;
}
// Energy the queue's rooms still need to reach ENERGY_TARGET.
function queueNeed(rooms) {
    const byName = new Map(rooms.map(r => [r.name, r]));
    let n = 0;
    for (const name of Memory.energyNeedRooms || []) {
        const room = byName.get(name);
        if (room && room.storage) n += Math.max(0, ENERGY_TARGET - amount(room.storage, RESOURCE_ENERGY));
    }
    return n;
}

// ---------------------------------------------------------------- bids
function boostBids() {
    const labs = require('system.labs');
    const rooms = labs.labRooms().filter(r => !require('system.bait').isBait(r.name) && receiving(r));
    const stock = labs.stockCached();
    const count = Math.max(1, labs.labRooms().length);
    const out = {};
    for (const res of REQUEST_BOOSTS) {
        const missing = labs.targetPerRoom(res) * count - (stock[res] || 0);
        if (missing < MIN_REQUEST) continue;
        let best = null;
        for (const room of rooms) {
            const hit = attacked(room);
            if (hit && !UNDER_ATTACK.has(res)) continue;
            const free = room.terminal.store.getFreeCapacity() - TERMINAL_SPARE;
            const qty = Math.min(missing, BOOST_BID_CAP, free);
            if (qty < MIN_REQUEST) continue;
            // A room under attack first (its defenders boost there), else the one holding least.
            if (!best || hit > best.hit || (hit === best.hit && held(room, res) < held(best.room, res))) best = { room, qty, hit };
        }
        if (best) out[res] = { [best.room.name]: Math.floor(best.qty) };
    }
    return out;
}

// Energy the shard's rooms could pass to each other: storage + terminal above their reserve.
function spareEnergy(rooms) {
    const flow = require('system.energyFlow');
    let n = 0;
    for (const room of rooms) if (room.storage && !attacked(room)) n += Math.max(0, held(room, RESOURCE_ENERGY) - flow.RESERVE(room.controller.level));
    return n;
}
function cracks(room) {
    return !!require('system.batteries').usable(room) && held(room, RESOURCE_ENERGY) >= RECEIVE_MIN_LIQUID;
}
// Rooms in the energy queue, when the shard's own spare can't cover it: batteries where they can be cracked.
function energyBids(rooms) {
    const byName = new Map(rooms.map(r => [r.name, r]));
    const want = [];
    let total = 0;
    for (const name of Memory.energyNeedRooms || []) {
        const room = byName.get(name);
        if (!room || !room.storage || !receiving(room)) continue;
        const battery = !attacked(room) && cracks(room);   // under attack: raw energy, cracking is too slow
        const need = ENERGY_TARGET - amount(room.storage, RESOURCE_ENERGY) - (battery ? held(room, RESOURCE_BATTERY) * BATTERY_ENERGY : 0);
        if (need < MIN_REQUEST) continue;
        total += need;
        want.push({ room, need, battery });
    }
    const out = {};
    if (!want.length || total <= spareEnergy(rooms)) return out;
    for (const w of want) {
        const free = w.room.terminal.store.getFreeCapacity() - TERMINAL_SPARE;
        const res = w.battery ? RESOURCE_BATTERY : RESOURCE_ENERGY;
        const qty = Math.floor(w.battery ? Math.min(Math.ceil(w.need / BATTERY_ENERGY), BATTERY_BID_CAP, free) : Math.min(w.need, ENERGY_BID_CAP, free));
        if (qty < (w.battery ? MIN_REQUEST / BATTERY_ENERGY : MIN_REQUEST)) continue;
        const slots = out[res] || (out[res] = {});
        if (Object.keys(slots).length < 20) slots[w.room.name] = qty;   // TabTrade's cap per bid
    }
    return out;
}

function wanted() {
    return Object.assign(boostBids(), energyBids(owned()));
}

// Our book: asks for what we offer, bids for what we want; anything else is cancelled.
function refreshOrders(t) {
    const current = t.orders();
    const asks = offers();
    for (const res in asks) {
        const p = price(res);
        if (p) t.sell(res, asks[res], tidy(p * ASK_FACTOR));
        else delete asks[res];
    }
    for (const res in current.sell) if (!asks[res]) t.cancel('sell', res);
    const bids = wanted();
    for (const res in bids) {
        const p = price(res);
        if (p) t.replace('buy', res, { bid: tidy(p * BID_FACTOR), rooms: bids[res] });
        else delete bids[res];
    }
    for (const res in current.buy) if (!bids[res]) t.cancel('buy', res);
    offerCache = { t: Game.time, left: asks };
}

// ---------------------------------------------------------------- fills
// What a partner owes us plus what is on its way to them (TabTrade's own exposure, from its state).
function exposure(name) {
    const s = Memory.tabtrade || {};
    const p = (s.partners || {})[name];
    if (!p) return 0;
    let v = Math.round((p.sentV || 0) - (p.recvV || 0));
    for (const a of s.actions || []) if (a.partner === name) v += a.qty * a.price;
    for (const f of s.fills || []) if (f.p === name && f.tick >= (s.scanned || 0)) v += f.qty * f.price;
    return v;
}

// The cheapest room to deliver `qty` of `res` to `to`, after what this run already took from each.
// `limited`: energy and batteries only from what a room may give (spareIn).
function source(res, qty, to, taken, limited = true, min = MIN_FILL) {
    let best = null;
    for (const room of owned()) {
        const t = room.terminal;
        if (!t || busy(t) || attacked(room)) continue;
        const took = taken[room.name] || { res: {}, energy: 0 };
        const cap = limited ? spareIn(room, res) : Infinity;
        const n = Math.min(qty, amount(t, res) - (took.res[res] || 0), cap - (took.res[res] || 0));
        if (n < min) continue;
        const cost = require('runtime.world').transactionCost(n, room.name, to);
        const energy = amount(t, RESOURCE_ENERGY) - took.energy - (res === RESOURCE_ENERGY ? n : 0);
        if (energy - cost < TERMINAL_FLOOR) continue;
        const perUnit = cost / n;
        if (!best || perUnit < best.perUnit || (perUnit === best.perUnit && n > best.qty)) best = { room, qty: n, cost, perUnit };
    }
    return best;
}

// One partner bid (a quotes() entry) against what we offer: where it would go, how much we could send
// now and from where, or why not. status: 'fill' (all of the open room), 'partial', 'in flight', 'we buy
// it' (we bid for it ourselves), 'no surplus', 'no credit', 'no stock' (no terminal holds 100 of it with
// energy for the send), 'too far' (the bid less the transfer's energy is under our ask; `net` says by how
// much), 'no price'.
function evaluate(t, q, res, ctx) {
    const out = { bid: q.bid, open: q.qty };
    if (ctx.actions.some(a => a.partner === q.partner && a.resource === res)) return Object.assign(out, { status: 'in flight' });
    if (ctx.buy[res]) return Object.assign(out, { status: 'we buy it' });
    const ask = ctx.sell[res];
    const left = ctx.left[res] || 0;
    if (!ask || left < MIN_FILL) return Object.assign(out, { status: 'no surplus' });
    if (!ctx.energyPrice) return Object.assign(out, { status: 'no price' });
    // fill() delivers to the bid's largest open room: the same one, first of the largest.
    let to = null;
    for (const r in q.rooms) if (!to || q.rooms[r] > q.rooms[to]) to = r;
    out.to = to;
    const credit = Math.floor((t.limitOf(q.partner) - exposure(q.partner)) / q.bid);
    const want = Math.min(q.rooms[to], left, FILL_SIZE, credit);
    if (want < MIN_FILL) return Object.assign(out, { status: credit < MIN_FILL ? 'no credit' : 'no surplus' });
    const from = source(res, want, to, ctx.taken);
    if (!from) return Object.assign(out, { status: 'no stock' });
    out.net = tidy(q.bid - from.perUnit * ctx.energyPrice);
    out.ask = ask.ask;
    if (out.net < ask.ask) return Object.assign(out, { status: 'too far', from: from.room.name });
    return Object.assign(out, { status: from.qty >= q.rooms[to] ? 'fill' : 'partial', qty: from.qty, from: from.room.name, source: from });
}
function context(t, taken) {
    const o = t.orders();
    return { buy: o.buy, sell: o.sell, left: offerCache.left, taken, energyPrice: price(RESOURCE_ENERGY),
        actions: (Memory.tabtrade && Memory.tabtrade.actions) || [] };
}

// Deliveries into allies' bids for what we offer: highest bid first, each only while the bid, less the
// transfer's energy at the market price, still pays our ask.
function fillBids(t) {
    const ctx = context(t, {});
    if (!ctx.energyPrice) return 0;
    let queued = 0;
    for (const res in ctx.sell) {
        for (const q of t.quotes(res).bids) {
            const e = evaluate(t, q, res, ctx);
            if (e.status !== 'fill' && e.status !== 'partial') continue;
            const r = t.fill(q.partner, res, e.qty, e.from);
            if (!r.queued) continue;
            if (r.queued.to !== e.to) {
                t.cancelFill(q.partner, res);
                continue;
            }
            const took = ctx.taken[e.from] || (ctx.taken[e.from] = { res: {}, energy: 0 });
            took.res[res] = (took.res[res] || 0) + e.qty;
            took.energy += e.source.cost + (res === RESOURCE_ENERGY ? e.qty : 0);
            ctx.left[res] = (ctx.left[res] || 0) - e.qty;
            queued++;
        }
    }
    return queued;
}

// ---------------------------------------------------------------- allies' requests
// Every partner's bids (their books are re-read every 50 ticks, one partner a tick), each against what we
// could send now: Memory.tabTradeDemand = { t, partners: { name: { res: evaluate() less its source } } }.
// Nothing is reserved or sent here; fillBids acts on the same evaluation.
function demand(t) {
    const s = Memory.tabtrade || {};
    const ctx = context(t, {});
    ctx.left = Object.assign({}, offerCache.left);
    const quotes = {};
    const out = {};
    for (const name of Object.keys(s.partners || {}).sort()) {
        const b = (s.book || {})[name];
        if (!b || b.error || !b.buy) continue;
        for (const res in b.buy) {
            const q = (quotes[res] || (quotes[res] = t.quotes(res).bids)).find(x => x.partner === name);
            if (!q) continue;   // nothing left open in their rooms
            const e = evaluate(t, q, res, ctx);
            delete e.source;
            (out[name] || (out[name] = {}))[res] = e;
        }
    }
    Memory.tabTradeDemand = { t: Game.time, partners: out };
    return out;
}

// ---------------------------------------------------------------- applying to allies
// TabTrade on the ally's side only recognises us once we've sent exactly their endpoint's qty of its
// resource to its room (they then list us, as 'new' until they approve). Every ally whose book has an
// endpoint and doesn't list us gets one, again every REAPPLY ticks until they do, one ally a call, from
// the room it costs least. Endpoints worth more than APPLY_VALUE_MAX aren't answered (energy up to
// MAX_APPLY_QTY always is).
function applyCheck(name, me) {
    const b = ((Memory.tabtrade || {}).book || {})[name];
    if (!b) return { status: 'book unread' };
    if (b.error) return { status: 'book unreadable', reason: b.error };
    if (b.partners && b.partners[me]) return { status: 'listed' };
    const d = b.discovery;
    if (!d || !d.room || !d.resource || !(d.qty > 0)) return { status: 'no endpoint' };
    const value = d.qty * (price(d.resource) || Infinity);
    if (!(d.resource === RESOURCE_ENERGY && d.qty <= MAX_APPLY_QTY) && !(value <= APPLY_VALUE_MAX)) return { status: 'endpoint too costly', d };
    return { status: 'to apply', d };
}
function applyToAllies() {
    const me = username();
    const applied = Memory.tabTradeApplied || (Memory.tabTradeApplied = {});
    for (const name of ALLIES) {
        const c = applyCheck(name, me);
        if (c.status !== 'to apply') continue;
        if (applied[name] && Game.time - applied[name] < REAPPLY) continue;
        const d = c.d;
        const from = source(d.resource, d.qty, d.room, {}, false, 1);
        if (!from || from.qty !== d.qty) continue;
        if (send(from.room, d.resource, d.qty, d.room, 'tabtrade apply ' + me) === OK) {
            applied[name] = Game.time;
            console.log('[tabtrade] applied to ' + name + ': ' + d.qty + ' ' + d.resource + ' to ' + d.room + ' from ' + from.room.name);
            return name;
        }
    }
    return null;
}
// Where our application to each ally stands (tradeReport()).
function applications() {
    const me = username(), applied = Memory.tabTradeApplied || {}, out = {};
    for (const name of ALLIES) {
        const c = applyCheck(name, me);
        out[name] = c.status + (c.status !== 'listed' && applied[name] ? ', applied at ' + applied[name] : '') + (c.reason ? ' (' + c.reason + ')' : '');
    }
    return out;
}

// ---------------------------------------------------------------- applications to us
// Anyone sending exactly our endpoint's qty of its resource to its room has applied (TabTrade lists a
// stranger as 'new', with applicantLimit credit; an ally is a partner already and is simply logged). Each
// is logged to the console once and kept in Memory.tabTradeApplications.log, newest last.
function watchApplications(t) {
    const d = discovery();
    const mem = Memory.tabTradeApplications || (Memory.tabTradeApplications = { last: Game.time - 1, log: [] });
    const last = mem.last;
    mem.last = Game.time - 1;   // incomingTransactions holds what completed before this tick
    if (!d) return [];
    const me = username(), found = [];
    for (const tx of Game.market.incomingTransactions || []) {
        if (tx.time <= last) break;   // newest first
        const from = tx.sender && tx.sender.username;
        if (tx.order || !from || from === me) continue;
        if (tx.amount !== d.qty || tx.to !== d.room || tx.resourceType !== d.resource) continue;
        const p = t.partners()[from];
        const entry = { name: from, tick: tx.time, room: tx.from, ally: ALLIES.includes(from), status: p ? p.status : 'not added' };
        found.push(entry);
        mem.log.push(entry);
        console.log('[tabtrade] application from ' + from + ' (' + tx.from + ', tick ' + tx.time + '): ' +
            (entry.ally ? 'an ally, already a partner' : entry.status === 'new'
                ? "listed as 'new' with no credit; trade.addPartner('" + from + "', 50e6) to accept, trade.setPartner('" + from + "', {status: 'blocked'}) to refuse"
                : 'status ' + entry.status));
    }
    if (mem.log.length > APPLICATION_LOG) mem.log.splice(0, mem.log.length - APPLICATION_LOG);
    return found;
}

// ---------------------------------------------------------------- tick
function run() {
    try {
        retireOldSegment();
        if (!enabled()) return;
        install();
        const t = instance();
        if (Game.time % REFRESH === 0 || offerCache.t === -Infinity) {
            ensurePartners(t);
            refreshOrders(t);
        }
        if (Game.time % FILL_EVERY === 0) fillBids(t);
        if (Game.time % REFRESH === 25) applyToAllies();   // off the market's deal ticks (send refuses % 50)
        if (Game.time % DEMAND_EVERY === 75) demand(t);
        t.run();
        if (Game.time % FILL_EVERY === 5) watchApplications(t);   // after TabTrade's scan has booked them
    } catch (err) {
        console.log('tabTrade: ' + (err && err.stack || err));
    }
}

// Console: trade.<method>(...) prints TabTrade's answer as JSON; tradeReport() a summary.
const CONSOLE = ['buy', 'sell', 'setPrice', 'setRoom', 'setQty', 'replace', 'cancel', 'orders', 'partners', 'addPartner',
    'setPartner', 'setLimit', 'limitOf', 'removePartner', 'adjust', 'ledger', 'update', 'quotes', 'best', 'fill',
    'cancelFill', 'discovery', 'reconcile', 'concede'];
function consoleApi() {
    const api = {};
    for (const name of CONSOLE) api[name] = (...args) => JSON.stringify(instance()[name](...args));
    return api;
}
function report() {
    if (!enabled()) return 'TabTrade is off on ' + (Game.shard && Game.shard.name);
    const t = instance(), s = Memory.tabtrade || {}, lines = ['TabTrade (net > 0: they owe us):'];
    const partners = t.partners();
    for (const name of Object.keys(partners).sort()) {
        const p = partners[name], b = (s.book || {})[name];
        lines.push('  ' + name + ' [' + p.status + '] net ' + Math.round(p.net || 0) + ', limit ' + t.limitOf(name) + ', rep ' + p.rep +
            ', book ' + (!b ? 'unread' : b.error ? b.error : Object.keys(b.buy || {}).length + ' bids, ' + Object.keys(b.sell || {}).length + ' asks'));
    }
    const o = t.orders();
    lines.push('  our bids: ' + (Object.keys(o.buy).map(r => r + '@' + o.buy[r].bid + ' ' + JSON.stringify(o.buy[r].rooms)).join(', ') || 'none'));
    lines.push('  our asks: ' + (Object.keys(o.sell).map(r => r + '@' + o.sell[r].ask + ' x' + (o.sell[r].qty || '-')).join(', ') || 'none'));
    lines.push('  queued deliveries: ' + (s.actions || []).length);
    const apps = applications();
    lines.push('  our applications: ' + Object.keys(apps).map(n => n + ' ' + apps[n]).join('; '));
    const d = discovery();
    lines.push('  our endpoint: ' + (d ? d.qty + ' ' + d.resource + ' to ' + d.room : 'none'));
    const log = (Memory.tabTradeApplications && Memory.tabTradeApplications.log) || [];
    lines.push('  applications to us: ' + (log.slice(-10).map(e => e.name + ' (' + e.room + ', tick ' + e.tick + ', ' + (e.ally ? 'ally' : e.status) + ')').join(', ') || 'none'));
    return lines.join('\n');
}
// Console: tradeDemand() — allies' open requests and what we can do about each (Memory.tabTradeDemand).
function demandReport() {
    if (!enabled()) return 'TabTrade is off on ' + (Game.shard && Game.shard.name);
    const d = demand(instance());
    const lines = ['Allies\' requests (open qty @ bid -> what we can do):'];
    for (const name in d) for (const res in d[name]) {
        const e = d[name][res];
        lines.push('  ' + name + ' ' + res + ' ' + e.open + ' @' + e.bid + (e.to ? ' to ' + e.to : '') + ': ' + e.status +
            (e.qty ? ' ' + e.qty + ' from ' + e.from : '') + (e.status === 'too far' ? ' (net ' + e.net + ' < ask ' + e.ask + ' from ' + e.from + ')' : ''));
    }
    if (lines.length === 1) lines.push('  none read yet');
    return lines.join('\n');
}

function reset() {
    tt = null;
    offerCache = { t: -Infinity, left: {} };
}

module.exports = { demand, demandReport, evaluate, spareIn, run, enabled, offers, boostBids, energyBids, refreshOrders, fillBids, applyToAllies, applications, watchApplications, retireOldSegment,
    ensurePartners, instance, exposure, consoleApi, report, reset, ALLIES, SHARDS, SEGMENT, ALLY_LIMIT, ASK_FACTOR, BID_FACTOR };
