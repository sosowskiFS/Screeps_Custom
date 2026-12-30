// system.xBoost — T3 boosts carried to the shardX rooms by creep, and kept in their boost lab.
//
// Terminals can't send across shards, so a shardX room's upgrade boost (XGH2O, x2 upgrading) and the quads'
// boosts (ATTACK_BOOSTS: tough XGHO2, ranged XKHO2, move XZHO2, heal XLHO2,
// attack XUH2O, dismantle XZH2O, all T3) come from its sponsor
// (the target's home, t.h) by hauler:
//   - shardX reports, per target (system.shardX runX, progress.bn): what it is short of GOAL, for a
//     room of ours with a lab built, not a decoy, not camped and not under attack (no armed players in
//     it, and none for ATTACK_HOLD ticks). XGH2O only below RCL8 (the RCL8 limit makes it near useless);
//     the quads' boosts at any level (tough, move and heal from 2026-12-06: the E17N43 attack drained
//     shardX's tough boost; dismantle XZH2O the same day, for dismantler quads: combat.defenseProfile;
//     attack XUH2O from 2026-12-26, for quads with ATTACK in place of WORK, combat.siege.arm: nothing
//     carried it, and shardX was down to 1,400 in nine rooms with 390,000 on shard2).
//     progress.bh: haulers there now.
//   - the sponsor first gathers a full trip's load from the other rooms on its shard by terminal
//     (gather, below), then (system.shardX.scheduleBoostHaul) orders one hauler (creep.xBoostHauler) per
//     target at a time: none reported there, none here on its way or queued, and none crossed the portal
//     in the last REPORT_LAG ticks (shardX doesn't report it yet). It carries what the sponsor can spare
//     (storage + terminal, guard quad reservations kept), up to the body's room: half for XGH2O when it
//     and a quad boost are short, the rest to the quad boosts in ATTACK_BOOSTS order (tough first);
//     MIN_HAUL at least, or no trip. Only the sponsor sends haulers.
//   - the hauler kites anything armed on the way (its cargo is worth far more than its body), drops the
//     load in the terminal (the storage while there is none) and recycles at the room's spawn.
// The boost lab (system.defenseBoost.loadLab: below RCL8 a room has the one lab) holds XGH2O for the
// upgraders while the room is quiet and has some, and the ranged boost while under attack (labMineral):
// the upgrader boosts from it (creep.upgrader). A shardX room at RCL8 uses no XGH2O: its labs leave it
// alone (system.labLayout), its upgraders don't boost, and shareLeftover() sends what it holds to the
// shardX room below RCL8 that is shortest of it.
const runtimeCache = require('runtime.cache');

const X_SHARD = 'shardX';
const GOAL = 5000;            // each boost a shardX room is stocked to
const MIN_HAUL = 500;         // a trip carries at least this much, or isn't made
const MAX_PAIRS = 25;         // CARRY+MOVE pairs: 1,250 carried, full speed on plains
const ATTACK_HOLD = 300;      // a room counts as under attack this long after the last player attack seen
const REPORT_LAG = 300;       // a hauler that crossed this recently may not be in shardX's report yet
const MIN_UPGRADE = 300;      // the boost lab holds XGH2O only with at least this much in the room
const MIN_SEND = 100;

const UPGRADE = () => (typeof RESOURCE_CATALYZED_GHODIUM_ACID !== 'undefined' ? RESOURCE_CATALYZED_GHODIUM_ACID : 'XGH2O');
const RANGED = () => (typeof RESOURCE_CATALYZED_KEANIUM_ALKALIDE !== 'undefined' ? RESOURCE_CATALYZED_KEANIUM_ALKALIDE : 'XKHO2');
const TOUGH = () => (typeof RESOURCE_CATALYZED_GHODIUM_ALKALIDE !== 'undefined' ? RESOURCE_CATALYZED_GHODIUM_ALKALIDE : 'XGHO2');
const MOVE_BOOST = () => (typeof RESOURCE_CATALYZED_ZYNTHIUM_ALKALIDE !== 'undefined' ? RESOURCE_CATALYZED_ZYNTHIUM_ALKALIDE : 'XZHO2');
const HEAL_BOOST = () => (typeof RESOURCE_CATALYZED_LEMERGIUM_ALKALIDE !== 'undefined' ? RESOURCE_CATALYZED_LEMERGIUM_ALKALIDE : 'XLHO2');
const DISMANTLE_BOOST = () => (typeof RESOURCE_CATALYZED_ZYNTHIUM_ACID !== 'undefined' ? RESOURCE_CATALYZED_ZYNTHIUM_ACID : 'XZH2O');
const MELEE_BOOST = () => (typeof RESOURCE_CATALYZED_UTRIUM_ACID !== 'undefined' ? RESOURCE_CATALYZED_UTRIUM_ACID : 'XUH2O');
// The quads' boosts, in the order a trip carries them: what every quad wears first, then the attack boost
// (XUH2O) and the dismantle boost (XZH2O), which only quads with ATTACK or WORK use.
const ATTACK_BOOSTS = () => [TOUGH(), RANGED(), MOVE_BOOST(), HEAL_BOOST(), MELEE_BOOST(), DISMANTLE_BOOST()];
const BOOSTS = () => [UPGRADE()].concat(ATTACK_BOOSTS());

function labsIn(room) {
    if (!room || typeof room.find !== 'function') return [];
    return runtimeCache.find(room, FIND_MY_STRUCTURES, { filter: { structureType: STRUCTURE_LAB } });
}

// Storage, terminal and labs.
function stock(room, res) {
    let n = 0;
    for (const s of [room.storage, room.terminal]) if (s && s.store) n += s.store[res] || 0;
    for (const lab of labsIn(room)) if (lab.store) n += lab.store[res] || 0;
    return n;
}

// A player attack on the room now (system.defenseBoost.underAttack), or one within ATTACK_HOLD ticks:
// the boost lab doesn't swap back and forth with every scout that walks in and out.
function underAttack(room) {
    if (!room) return false;
    const seen = Memory.boostAttack || (Memory.boostAttack = {});
    if (require('system.defenseBoost').underAttack(room)) {
        seen[room.name] = Game.time;
        return true;
    }
    if (seen[room.name] === undefined) return false;
    if (Game.time - seen[room.name] < ATTACK_HOLD) return true;
    delete seen[room.name];
    return false;
}

// Does this room use the upgrade boost? Not a shardX room at RCL8 (its compound goes to rooms that
// still climb: shareLeftover).
function upgradeBoostUsed(room) {
    if (!room || !room.controller || !room.controller.my) return false;
    return !(Game.shard && Game.shard.name === X_SHARD && room.controller.level >= 8);
}

// The boost lab's mineral in a room with one (below a full lab set): XGH2O while the room is quiet
// below RCL8 and holds some, else its ranged boost. carried: { res: n } a creep loading the lab holds
// (system.defenseBoost.loadLab), counted with the room's stock.
function labMineral(room, carried) {
    const c = room && room.controller;
    if (c && c.my && c.level >= 6 && c.level < 8 && upgradeBoostUsed(room) && !underAttack(room) &&
        stock(room, UPGRADE()) + ((carried && carried[UPGRADE()]) || 0) >= MIN_UPGRADE) return UPGRADE();
    return require('defense.rangedBoost').forRoom(room);
}

// A shardX room's shortfall: { res: n } (XGH2O below RCL8 only, ATTACK_BOOSTS at any level), or null. hostile: armed players there (seen by
// system.shardX) or the room camped.
function needs(room, hostile) {
    if (!room || !room.controller || !room.controller.my) return null;
    if (hostile || !labsIn(room).length) return null;
    if (!(room.storage && room.storage.my !== false) && !(room.terminal && room.terminal.my !== false)) return null;
    if (require('system.bait').isBait(room.name) || require('system.retire').retiring(room.name)) return null;
    if (underAttack(room)) return null;
    const out = {};
    if (room.controller.level < 8) {
        const n = GOAL - stock(room, UPGRADE());
        if (n > 0) out[UPGRADE()] = n;
    }
    for (const res of ATTACK_BOOSTS()) {
        const n = GOAL - stock(room, res);
        if (n > 0) out[res] = n;
    }
    return Object.keys(out).length ? out : null;
}

// What the sponsor can spare of a boost: storage + terminal, less what guard quads have reserved.
function available(home, res) {
    let n = 0;
    for (const s of [home.storage, home.terminal]) if (s && s.my !== false && s.store) n += s.store[res] || 0;
    return Math.max(0, n - (require('system.guardBoosts').reserved(home.name, res) || 0));
}

function pairCost() {
    return BODYPART_COST[CARRY] + BODYPART_COST[MOVE];
}
function maxPairs(capacity) {
    return Math.max(0, Math.min(MAX_PAIRS, Math.floor(capacity / pairCost())));
}

// `want` ({ res: n }) fitted to the biggest body `capacity` spawns: half for XGH2O when a quad boost is
// wanted too, the quad boosts in ATTACK_BOOSTS order (tough first), then whatever still wants more.
// null: under MIN_HAUL in all.
function fit(want, capacity) {
    let left = maxPairs(capacity) * CARRY_CAPACITY;
    const keys = BOOSTS().filter(r => want[r] > 0);
    if (!keys.length || left <= 0) return null;
    const load = {};
    const up = UPGRADE(), attack = ATTACK_BOOSTS().filter(r => want[r] > 0);
    if (want[up] > 0) { load[up] = Math.min(want[up], attack.length ? Math.floor(left / 2) : left); left -= load[up]; }
    for (const res of attack) { load[res] = Math.min(want[res], left); left -= load[res]; }
    for (const res of keys) { const more = Math.min(want[res] - (load[res] || 0), left); load[res] = (load[res] || 0) + more; left -= more; }
    for (const res of keys) if (!load[res]) delete load[res];
    const total = keys.reduce((n, r) => n + (load[r] || 0), 0);
    return total >= MIN_HAUL ? load : null;
}

// What a full trip carries for `need`, whatever the sponsor holds now: what it gathers (gather).
function tripLoad(need, capacity) {
    return need ? fit(need, capacity) : null;
}

// The load to send from `home` for `need` ({ res: n }): { res: n } within the sponsor's spare stock and
// the biggest body it can spawn. null: under MIN_HAUL in all.
function loadFor(home, need, capacity) {
    if (!home || !need) return null;
    const want = {};
    for (const res of BOOSTS()) if (need[res] > 0) want[res] = Math.min(need[res], available(home, res));
    return fit(want, capacity);
}

// ---------------------------------------------------------------- gathering on the sponsor's shard
// The sponsor ships only what it holds, so it first asks its own shard: every scheduling round the rooms
// of ours there (not another sponsor, a decoy, retiring or under attack) send it by terminal what it is
// short of for the next trip (tripLoad), each keeping DONOR_KEEP of the boost and its guard
// reservations. The hauler goes once it is all in, or once nobody has more to give. Other rooms never
// send a hauler: from further off the trip is longer and less safe.
// While a sponsor is gathering, what it holds for the trip (Memory.boostHold[home] = { t, load }, renewed
// every round, gone HOLD_TTL after the last) is left alone by the other senders (market.FindBuyers'
// mineral sends, system.defenseBoost.supply).
const DONOR_KEEP = 3000;
const HOLD_TTL = 100;

function hold(homeName, load) {
    const holds = Memory.boostHold || (Memory.boostHold = {});
    holds[homeName] = { t: Game.time, load };
}
function held(roomName, res) {
    const holds = Memory.boostHold;
    const e = holds && holds[roomName];
    if (!e) return 0;
    if (Game.time - e.t > HOLD_TTL) {
        delete holds[roomName];
        return 0;
    }
    return (e.load && e.load[res]) || 0;
}

// What a donor can send of `res`: from its terminal, keeping DONOR_KEEP (storage + terminal), its guard
// reservations and any hold of its own.
function donorSpare(donor, res) {
    const total = ((donor.storage && donor.storage.store[res]) || 0) + ((donor.terminal && donor.terminal.store[res]) || 0);
    const keep = DONOR_KEEP + (require('system.guardBoosts').reserved(donor.name, res) || 0) + held(donor.name, res);
    return Math.max(0, Math.min((donor.terminal && donor.terminal.store[res]) || 0, total - keep));
}

// Sends `home` what it is short of `want` from the other rooms of ours on this shard. exclude: room
// names that never give (other sponsors). True while more is on its way: something was sent this
// round, or a donor with some to spare is on cooldown.
// The rooms of ours on this shard that may give `home` boosts: a terminal, not excluded, a decoy, retiring
// or under attack.
function donors(home, exclude = new Set()) {
    const bait = require('system.bait'), retire = require('system.retire');
    return Object.values(Game.rooms).filter(r => r !== home && r.name !== home.name && r.controller && r.controller.my &&
        r.terminal && r.terminal.my !== false && !exclude.has(r.name) && !bait.isBait(r.name) && !retire.retiring(r.name) && !underAttack(r));
}
// label: what the send is for (the terminal's description). Also used for attack homes (system.attackQuads).
function gather(home, want, exclude = new Set(), label) {
    if (!home || !want || !home.terminal || home.terminal.my === false) return false;
    const donorList = donors(home, exclude);
    const used = new Set();
    let pending = false;
    // (And whatever else is wanted.)
    for (const res of new Set([...BOOSTS(), ...Object.keys(want)])) {
        let short = (want[res] || 0) - available(home, res);
        if (short < MIN_SEND) continue;
        const list = donorList.map(d => ({ d, spare: donorSpare(d, res) })).filter(x => x.spare >= MIN_SEND).sort((a, b) => b.spare - a.spare);
        for (const { d, spare } of list) {
            if (short < MIN_SEND) break;
            if (d.terminal.cooldown || used.has(d.name)) { pending = true; continue; }
            let n = Math.min(short, spare);
            const energy = d.terminal.store[RESOURCE_ENERGY] || 0;
            const cost = require('runtime.world').transactionCost(n, d.name, home.name);
            if (cost > energy) n = Math.floor(n * energy / Math.max(1, cost));
            if (n < MIN_SEND) continue;
            if (d.terminal.send(res, n, home.name, res + ' for ' + home.name + (label || "'s shardX trip")) !== OK) continue;
            used.add(d.name);
            short -= n;
            pending = true;
        }
    }
    return pending;
}

// CARRY for the load, a MOVE each: CARRY first, so hits wear the cargo space before the legs it flees on.
function body(capacity, load) {
    const total = Object.values(load || {}).reduce((n, v) => n + v, 0);
    const n = Math.max(1, Math.min(maxPairs(capacity), Math.ceil(total / CARRY_CAPACITY)));
    return Array(n).fill(CARRY).concat(Array(n).fill(MOVE));
}

// shardX, every 100 ticks: rooms at RCL8 send the XGH2O in their terminal (the storage's comes up to it:
// system.mineralBudget.terminalBalance) to the room below RCL8 shortest of it. Returns the sends.
function shareLeftover() {
    if (!Game.shard || Game.shard.name !== X_SHARD) return [];
    const res = UPGRADE();
    const mine = Object.values(Game.rooms).filter(r => r.controller && r.controller.my && r.terminal && r.terminal.my !== false);
    const donors = mine.filter(r => r.controller.level >= 8 && !r.terminal.cooldown && (r.terminal.store[res] || 0) >= MIN_SEND);
    if (!donors.length) return [];
    const takers = mine.filter(r => r.controller.level < 8)
        .map(r => ({ room: r, n: ((needs(r) || {})[res]) || 0 }))
        .filter(t => t.n >= MIN_SEND)
        .sort((a, b) => b.n - a.n);
    const sent = [];
    for (const d of donors) {
        const taker = takers.find(t => t.n >= MIN_SEND);
        if (!taker) break;
        let amount = Math.min(d.terminal.store[res] || 0, taker.n);
        const energy = d.terminal.store[RESOURCE_ENERGY] || 0;
        const cost = require('runtime.world').transactionCost(amount, d.name, taker.room.name);
        if (cost > energy) amount = Math.floor(amount * energy / Math.max(1, cost));
        if (amount < MIN_SEND) continue;
        if (d.terminal.send(res, amount, taker.room.name, 'upgrade boost from RCL8 ' + d.name) !== OK) continue;
        taker.n -= amount;
        sent.push({ from: d.name, to: taker.room.name, amount });
        console.log('[xBoost] ' + d.name + ' (RCL8) sent ' + amount + ' ' + res + ' to ' + taker.room.name);
    }
    return sent;
}

module.exports = { needs, loadFor, tripLoad, gather, donors, hold, held, donorSpare, body, available, stock, underAttack, upgradeBoostUsed, labMineral, shareLeftover,
    UPGRADE, RANGED, TOUGH, MOVE_BOOST, HEAL_BOOST, MELEE_BOOST, DISMANTLE_BOOST, ATTACK_BOOSTS, BOOSTS, GOAL, MIN_HAUL, MAX_PAIRS, ATTACK_HOLD, REPORT_LAG, MIN_UPGRADE, DONOR_KEEP, HOLD_TTL };
