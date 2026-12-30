"use strict";
// system.allies — what we ask our allies for, and what we send them when they ask (simpleAllies.js: public segment 90).
//
//   allies    everyone on the whitelist (simpleAllies.allies), read in turn, one a tick.
//   defense   our rooms under attack by a player (not decoys, not by NPCs, not in safe mode), worst first: DEFENSE. On every
//             shard. Not in the Seasonal World.
//   resource  only where our minerals are kept rather than sold (SHARDS: shardX; Memory.settings.allyTrade = true / false
//             forces it per shard):
//     we ask  recomputed every REFRESH ticks: T3 ranged, heal, move and tough below the labs' target (guard-boost needs left
//             out), each to the lab room holding least; energy for rooms in the energy queue when the shard's own spare can't
//             cover it, as batteries to a room with a factory to crack them (and RECEIVE_MIN_LIQUID energy on hand), raw
//             energy otherwise. A room under attack or in a siege asks only for raw energy and XKHO2 (UNDER_ATTACK), and is
//             first in line for XKHO2.
//     we give what the market would sell elsewhere (offers): T3 and products above the labs' sell line (system.labs.surplus),
//             bars, oxidant, reductant and purifier, base minerals above BASE_KEEP, deposit trade goods, and energy / batteries
//             our rooms can spare (spareIn). Every ANSWER_EVERY ticks, their requests of highest priority first, each from
//             the room whose send costs least, at most SEND_MAX, and only while the energy the send burns is worth at most
//             1 - KEEP_SHARE of the goods (a far ally gets nothing that way).
//     credit  there are no prices and no accounts in simpleAllies, so ours: goods both ways at the market reference price
//             (Memory.allies.ledger, from the terminals' transactions). An ally may be ALLY_LIMIT ahead of us, more as it
//             gives in turn.
// Sends go through `send`, which refuses a terminal another system used this tick (a second send would replace the first)
// and the market's deal ticks. Runs last in the tick. Console: allies().
//
// Memory.allies = { scan: transactions booked up to this tick, ledger: { name: { in, out } } (value at the reference price) }.
const protocol = require('simpleAllies');

const SHARDS = new Set(['shardX']);
const ALLY_LIMIT = 50e6;           // what an ally may be ahead of us (shardX prices: T3 ~7,000, energy ~200, battery ~1,400)
const TRUST_SHARE = 0.25;          // ...and this share of what went both ways on top
const TRUST_MAX = 500e6;
const REFRESH = 100;
const ANSWER_EVERY = 10;           // at tick % 10 = 5: off the market's deal ticks (send refuses % 50)
const HEARD_MAX = 500;             // an ally's requests are acted on this long after they were read
const SETTLE = 20;                 // ticks an ally has to take what we sent off its request
const LIST_MAX = 100;              // requests looked at from one ally
const KEEP_SHARE = 0.9;
const SEND_MAX = 10000;
const MIN_SEND = 100;
const MIN_OFFER = 1000;
const MIN_REQUEST = 1000;
const BASE_KEEP = 75000;           // base minerals the shard keeps (market.FindBuyers sold above this)
const TERMINAL_FLOOR = 5000;       // terminal energy kept after paying a send
const TERMINAL_SPARE = 20000;      // terminal space a delivery room keeps free
const BOOST_CAP = 10000;           // asked for at once, a boost
const ENERGY_CAP = 100000;
const BATTERY_CAP = 10000;
const ENERGY_TARGET = 250000;      // storage the energy queue fills a room to (system.rooms)
const RECEIVE_MIN_LIQUID = 50000;  // under this a room needs energy, not batteries (system.batteries)
const BATTERY_ENERGY = 10;
const ENERGY_MARGIN = 100000;      // energy a room keeps above its reserve before giving any
const BATTERY_KEEP = 50000;        // batteries a room keeps (system.batteries.BATTERY_TARGET)

const REQUEST_BOOSTS = [
    RESOURCE_CATALYZED_KEANIUM_ALKALIDE,   // ranged
    RESOURCE_CATALYZED_LEMERGIUM_ALKALIDE, // heal
    RESOURCE_CATALYZED_ZYNTHIUM_ALKALIDE,  // move
    RESOURCE_CATALYZED_GHODIUM_ALKALIDE,   // tough
];
const BASE = [RESOURCE_HYDROGEN, RESOURCE_OXYGEN, RESOURCE_UTRIUM, RESOURCE_LEMERGIUM, RESOURCE_KEANIUM, RESOURCE_ZYNTHIUM];
const NO_KEEP = [RESOURCE_UTRIUM_BAR, RESOURCE_LEMERGIUM_BAR, RESOURCE_ZYNTHIUM_BAR, RESOURCE_KEANIUM_BAR,
    RESOURCE_OXIDANT, RESOURCE_REDUCTANT, RESOURCE_PURIFIER];

function username() {
    for (const room of Object.values(Game.rooms)) if (room.controller && room.controller.my && room.controller.owner) return room.controller.owner.username;
    return undefined;
}
function enabled() {
    return require('runtime.world').market();
}
// Asking for resources and sending them (the defense requests go out on every shard).
function trading() {
    if (!enabled()) return false;
    const forced = Memory.settings && Memory.settings.allyTrade;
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
// Under attack or in a siege: it gives nothing, and asks only for what UNDER_ATTACK has.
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

// ---------------------------------------------------------------- terminals used this tick
// A terminal takes one send a tick: a second replaces the first. Every send that went through is noted,
// so ours never displaces another system's.
const used = {};
function install() {
    if (typeof StructureTerminal === 'undefined' || StructureTerminal.prototype.send.__noted) return;
    const original = StructureTerminal.prototype.send;
    const wrapped = function (...args) {
        const code = original.apply(this, args);
        if (code === OK) used[this.id] = Game.time;
        return code;
    };
    wrapped.__noted = true;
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

// ---------------------------------------------------------------- what we can give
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

// ---------------------------------------------------------------- what we ask for
function boostRequests() {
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
            const qty = Math.min(missing, BOOST_CAP, free);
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
function energyRequests(rooms) {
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
        const qty = Math.floor(w.battery ? Math.min(Math.ceil(w.need / BATTERY_ENERGY), BATTERY_CAP, free) : Math.min(w.need, ENERGY_CAP, free));
        if (qty < (w.battery ? MIN_REQUEST / BATTERY_ENERGY : MIN_REQUEST)) continue;
        const slots = out[res] || (out[res] = {});
        slots[w.room.name] = qty;
    }
    return out;
}

// As simpleAllies requests. The priority of a boost: how much of the target is missing, up to 0.5; more in a room under attack.
function resourceRequests() {
    const labs = require('system.labs'), rooms = owned(), out = [];
    const ask = (wanted, priority) => {
        for (const res in wanted) for (const roomName in wanted[res]) {
            out.push({ priority: Math.round(100 * priority(res, Game.rooms[roomName])) / 100, roomName, resourceType: res, amount: wanted[res][roomName], terminal: true });
        }
    };
    const stock = labs.stockCached(), count = Math.max(1, labs.labRooms().length);
    ask(boostRequests(), (res, room) => (attacked(room) ? 0.8 : 0.5 * Math.min(1, Math.max(0.1, 1 - (stock[res] || 0) / (labs.targetPerRoom(res) * count)))));
    ask(energyRequests(rooms), (res, room) => (attacked(room) ? 0.9 : 0.6));
    return out;
}

// ---------------------------------------------------------------- rooms under attack
// Rooms of ours on Memory.roomsUnderAttack a player attacked within SEEN_FOR ticks (squads step out and back in). Priority: 1
// with a barrier breached or falling within FALLING ticks, 0.8 once the defenders may boost (defense.boostGate), 0.6 against
// boosted creeps, else 0.4.
const SEEN_FOR = 100, FALLING = 1000;
const attackedBy = Object.create(null);    // heap: room -> last tick a player's armed creep was in it
function defenseRequests() {
    const intel = require('combat.intel'), out = [];
    for (const room of owned()) {
        if (!(Memory.roomsUnderAttack || []).includes(room.name) || room.controller.safeMode) { delete attackedBy[room.name]; continue; }
        const seen = intel.roomIntel(room), boosted = (seen.threats || []).some(t => (t.body || []).some(p => p.boost));
        if (seen.players && (seen.threats || []).length) attackedBy[room.name] = { t: Game.time, boosted: boosted || !!(attackedBy[room.name] || {}).boosted };
        const last = attackedBy[room.name];
        if (!last || Game.time - last.t > SEEN_FOR) continue;
        const soonest = intel.barriersUnderFire(room)[0], breached = intel.barrierBreachedAt(room);
        const priority = (breached && Game.time - breached <= SEEN_FOR) || (soonest && soonest.ttb <= FALLING) ? 1 : (Memory.boostGate || {})[room.name] ? 0.8 : last.boosted ? 0.6 : 0.4;
        out.push({ priority, roomName: room.name });
    }
    return out.sort((a, b) => b.priority - a.priority || (a.roomName < b.roomName ? -1 : 1));
}

// ---------------------------------------------------------------- what they ask for
// Their segments are theirs to fill: anything that isn't a request as the protocol has it is dropped.
const heard = Object.create(null);         // heap: ally -> { t, resource: [{ priority, room, res, amount, terminal }], defense: [{ priority, room }] }
const ROOM = /^[WE]\d{1,3}[NS]\d{1,3}$/;
function listen(name, data) {
    const requests = data && typeof data === 'object' && data.requests;
    if (!requests || typeof requests !== 'object') return null;
    const list = kind => (Array.isArray(requests[kind]) ? requests[kind].slice(0, LIST_MAX) : []).filter(r => r && typeof r === 'object' && ROOM.test(r.roomName));
    const priority = r => Math.min(1, Math.max(0, Number(r.priority) || 0));
    return (heard[name] = { t: Game.time,
        resource: list('resource').filter(r => typeof r.resourceType === 'string' && Number(r.amount) > 0 && Number.isFinite(Number(r.amount)))
            .map(r => ({ priority: priority(r), room: r.roomName, res: r.resourceType, amount: Math.floor(Number(r.amount)), terminal: r.terminal !== false })),
        defense: list('defense').map(r => ({ priority: priority(r), room: r.roomName })) });
}

// ---------------------------------------------------------------- the accounts
function state() {
    const s = Memory.allies || (Memory.allies = {});
    if (!s.ledger) s.ledger = {};
    if (s.scan === undefined) s.scan = Game.time - 1;
    return s;
}
// Goods between us and allies since the last look, at the reference price. (Market deals carry an order: not these.)
function book() {
    const s = state(), last = s.scan, me = username(), names = new Set(protocol.allies);
    s.scan = Game.time - 1;            // the lists hold what went through before this tick
    const take = (list, who, side) => {
        for (const tx of list || []) {
            if (tx.time <= last) break;    // newest first
            const name = tx[who] && tx[who].username;
            if (tx.order || !name || name === me || !names.has(name)) continue;
            const l = s.ledger[name] || (s.ledger[name] = { in: 0, out: 0 });
            l[side] += Math.round(tx.amount * (price(tx.resourceType) || 0));
            if (side === 'in') console.log('[allies] ' + name + ' sent ' + tx.amount + ' ' + tx.resourceType + ' to ' + tx.to);
        }
    };
    take(Game.market.outgoingTransactions, 'recipient', 'out');
    take(Game.market.incomingTransactions, 'sender', 'in');
}
// What this ally may still get, in credits.
function creditOf(name) {
    const l = state().ledger[name] || { in: 0, out: 0 };
    return Math.min(TRUST_MAX, ALLY_LIMIT + TRUST_SHARE * Math.min(l.in, l.out)) - (l.out - l.in);
}

// ---------------------------------------------------------------- sending
let own = { t: -Infinity, requests: [], left: {} };    // heap: what we ask for, and what is left of what we can give
const sent = Object.create(null);                      // heap: 'ally room res' -> [{ t, n }], for requests read before it arrived
// The cheapest room to send `qty` of `res` to `to`, after what this run already took from each.
// `limited`: energy and batteries only from what a room may give (spareIn).
function source(res, qty, to, taken, limited = true, min = MIN_SEND) {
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


// One request against what we can give now: { status, ... }. status: 'send' (all of it, or as much as goes at once), 'we want it'
// (we ask for it ourselves), 'no surplus', 'on its way' (sent, not off the request yet), 'no credit', 'no stock' (no terminal
// holds MIN_SEND of it with the energy to send it), 'too far', 'no price', 'no terminal' (we don't haul).
function evaluate(name, r, ctx) {
    const at = heard[name].t, gone = (sent[name + ' ' + r.room + ' ' + r.res] || []).reduce((n, x) => n + (x.t + SETTLE > at ? x.n : 0), 0);
    if (!r.terminal) return { status: 'no terminal' };
    if (ctx.wanted.has(r.res)) return { status: 'we want it' };
    const value = price(r.res), energy = price(RESOURCE_ENERGY), left = own.left[r.res] || 0;
    if (!value || !energy) return { status: 'no price' };
    if (left < MIN_SEND) return { status: 'no surplus' };
    if (r.amount - gone < MIN_SEND) return { status: gone ? 'on its way' : 'too little' };
    const credit = Math.floor((creditOf(name) - (ctx.spent[name] || 0)) / value);
    const n = Math.min(r.amount - gone, left, SEND_MAX, credit);
    if (n < MIN_SEND) return { status: 'no credit' };
    const from = source(r.res, n, r.room, ctx.taken);
    if (!from) return { status: 'no stock' };
    if (from.perUnit * energy > (1 - KEEP_SHARE) * value) return { status: 'too far', from: from.room.name };
    return { status: 'send', qty: from.qty, from: from.room.name, source: from, value: from.qty * value };
}
function context() { return { wanted: new Set(own.requests.map(r => r.resourceType)), taken: {}, spent: {} }; }
// Every request read lately, the most pressing first.
function requests() {
    const out = [];
    for (const name of protocol.allies) if (heard[name] && Game.time - heard[name].t <= HEARD_MAX) for (const r of heard[name].resource) out.push([name, r]);
    return out.sort((a, b) => b[1].priority - a[1].priority);
}
function answer() {
    const ctx = context();
    let n = 0;
    for (const [name, r] of requests()) {
        const e = evaluate(name, r, ctx);
        if (e.status !== 'send' || send(e.source.room, r.res, e.qty, r.room, 'simpleAllies') !== OK) continue;
        own.left[r.res] -= e.qty;
        ctx.spent[name] = (ctx.spent[name] || 0) + e.value;
        const key = name + ' ' + r.room + ' ' + r.res;
        sent[key] = (sent[key] || []).filter(x => Game.time - x.t <= HEARD_MAX).concat({ t: Game.time, n: e.qty });
        console.log('[allies] ' + e.qty + ' ' + r.res + ' to ' + name + ' ' + r.room + ' from ' + e.from);
        n++;
    }
    return n;
}

// ---------------------------------------------------------------- tick
let threatened = { t: -Infinity, list: [] };
// Once: what the addon before this one left in Memory, and its public segment. (To be taken out once every shard has run it.)
let cleared = false;
function clearOld() {
    if (cleared) return;
    cleared = true;
    for (const k of ['tabtrade', 'tabTradeApplied', 'tabTradeApplications', 'tabTradeDemand', 'allySegmentRetired']) delete Memory[k];
    if (typeof RawMemory !== 'undefined' && RawMemory.segments) RawMemory.segments[99] = '';
}
function run() {
    try {
        clearOld();
        if (!enabled()) return;
        const p = protocol.simpleAllies;
        p.initRun();
        if (p.allySegmentData) listen(p.currentAlly, p.allySegmentData);
        const recovering = require('runtime.cpuGovernor').recovering();   // an empty bucket: only the rooms under attack
        if (trading() && !recovering) {
            install();
            if (Game.time % REFRESH === 0 || own.t === -Infinity) own = { t: Game.time, requests: resourceRequests(), left: offers() };
            if (Game.time % ANSWER_EVERY === 5) { book(); answer(); }
        }
        if (Game.time % 5 === 0 || threatened.t === -Infinity) threatened = { t: Game.time, list: defenseRequests() };
        if (trading()) for (const r of own.requests) p.requestResource(r);
        for (const r of threatened.list) p.requestDefense(r);
        p.endRun();
    } catch (err) {
        console.log('[allies] ' + (err && err.stack || err));
    }
}

// Console: allies() — what we publish, whom we hear, their requests and what we do about each, the accounts.
function report() {
    if (!enabled()) return 'simpleAllies is off here';
    const lines = ['simpleAllies, segment ' + protocol.allySegmentID + (trading() ? '' : ' (defense requests only on this shard)') + ':'];
    lines.push('  we ask for: ' + (own.requests.map(r => r.amount + ' ' + r.resourceType + ' to ' + r.roomName + ' (' + r.priority + ')').join(', ') || 'nothing'));
    lines.push('  our rooms under attack: ' + (threatened.list.map(r => r.roomName + ' (' + r.priority + ')').join(', ') || 'none'));
    lines.push('  we can give: ' + (Object.keys(own.left).filter(r => own.left[r] >= MIN_SEND).map(r => Math.floor(own.left[r]) + ' ' + r).join(', ') || 'nothing'));
    const names = protocol.allies.filter(n => heard[n]);
    lines.push('  heard from: ' + (names.map(n => n + ' ' + (Game.time - heard[n].t) + ' ticks ago').join(', ') || 'nobody yet'));
    const ctx = context();
    for (const [name, r] of requests()) {
        const e = evaluate(name, r, ctx);
        lines.push('    ' + name + ' asks ' + r.amount + ' ' + r.res + ' to ' + r.room + ' (' + r.priority + '): ' + e.status + (e.qty ? ' ' + e.qty + ' from ' + e.from : ''));
    }
    for (const n of names) for (const r of heard[n].defense) lines.push('    ' + n + ' is under attack in ' + r.room + ' (' + r.priority + ')');
    const ledger = state().ledger;
    for (const n in ledger) lines.push('  ' + n + ': gave us ' + ledger[n].in + ', got ' + ledger[n].out + ' credits\' worth, may get ' + Math.round(creditOf(n)) + ' more');
    return lines.join('\n');
}
function reset() {
    own = { t: -Infinity, requests: [], left: {} };
    threatened = { t: -Infinity, list: [] };
    for (const o of [heard, sent, attackedBy]) for (const k in o) delete o[k];
}

module.exports = { run, enabled, trading, spareIn, offers, boostRequests, energyRequests, resourceRequests, defenseRequests, listen, book, creditOf, evaluate, answer, context, report, reset,
    heard, SHARDS, ALLY_LIMIT, KEEP_SHARE, SEND_MAX };
