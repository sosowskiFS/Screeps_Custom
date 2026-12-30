// system.harass — push other players off remotes we want: ones they took from us, and ones they hold
// that we would mine.
//
// Lost: a remote one of our homes was mining (in its plan, or under one of its hand-placed FarMining
// flags) that another player reserves, or mines under armed cover, is recorded in Memory.remoteLost[room]
// = { h: home, by: player, res: 1 while they reserve it, t: last seen so, n: next harasser not before }.
// Contested: a room the remote planner (system.remoteMining.planHome) would mine for a home but another
// player reserves (anyone off the whitelist) is recorded the same way, with c: 1 and p: last confirmed by
// the planner. A contest the planner stops confirming (the room struck out, the home no longer wants
// remotes, the reserver whitelisted) goes after CONTEST_TTL.
// Either is forgotten once the room is seen free of them (it is planned again at once), or claimed
// outright (a harasser would only feed towers there), or after LOST_TTL unseen.
//
// That home, and only for its rooms, sends one cheap harasser (creep.harasser) at a time, and the
// next one only HARASS_GAP after that one was ordered (longer, up to 3x, the more often ours are beaten
// there: harassGap; never stopped): a few hundred energy every few thousand ticks
// against their reserver, miners, haulers and the guards they need to keep it. No CLAIM part (it would
// cut its life to 600 ticks). On every shard, shardX included; never while the CPU governor sheds harassers
// (runtime.cpuGovernor 'harasser'), the home is missing an essential creep, or is under attack.
// Taking it over: with a harasser of ours there, no armed hostile or reserver of theirs in sight and
// their reservation short enough for one reserver to wear off (attackController, a tick per CLAIM part per
// tick, on top of its own decay), the home sends one reserver (farClaimer). Once the reservation is gone
// it reserves the room for us, and the planner mines it.
// Observers no longer send harassers at any room they see reserved.
const LOST_TTL = 100000;
const HARASS_GAP = 1500;
const MAX_GAP_FACTOR = 3;     // beaten again and again: a harasser every 4,500 ticks still (harassGap)
const CONTEST_TTL = 5000;     // 2.5 plans (system.remoteMining PLAN_INTERVAL) without the planner confirming
const RESERVER_GAP = 600;     // after a reserver is ordered, the next not before (a CLAIM creep lives 600)
const RESERVER_WORK = 400;    // ticks it works the controller, the trip taken off
const RESERVER_PAIRS = 8;     // CLAIM/MOVE pairs at most, as spawn.BuildFarCreeps' reservers
const WHITE = () => new Set(['Montblanc', 'Invader', 'Source Keeper'].concat(Memory.whiteList || []));

function lost() {
    return Memory.remoteLost || (Memory.remoteLost = {});
}

function white(name) {
    return WHITE().has(name);
}

// The home mining this room: a plan node, a hand-placed FarMining flag named after the home, or the
// home it was already recorded for.
function minerHome(roomName) {
    for (const home in Memory.remotePlan || {}) {
        if ((Memory.remotePlan[home].list || []).some(e => e.r === roomName)) return home;
    }
    for (const name in Game.flags) {
        const flag = Game.flags[name];
        if (!name.includes('FarMining') || flag.pos.roomName !== roomName) continue;
        const home = name.split('FarMining')[0];
        if (Game.rooms[home] && Game.rooms[home].controller && Game.rooms[home].controller.my) return home;
    }
    const known = lost()[roomName];
    return known ? known.h : undefined;
}

function staleContest(entry) {
    return !!entry.c && Game.time - (entry.p || 0) >= CONTEST_TTL;
}

// The planner wants this room for homeName, but `by` reserves it (seen: the intel's tick). A room
// another home already holds a fresh record for stays that home's.
function contest(roomName, homeName, by, seen) {
    const all = lost();
    let entry = all[roomName];
    if (entry && entry.h !== homeName) {
        if (!staleContest(entry)) return;
        entry = undefined;
    }
    if (!entry) entry = all[roomName] = { h: homeName, n: 0, c: 1 };
    entry.p = Game.time;
    entry.by = by;
    entry.res = 1;
    entry.t = Math.max(entry.t || 0, seen || 0);
}

// Free of them now: planned again on the homes' next turn, with fresh intel.
// Its strikes go too: they were earned taking it, and would keep our miners out of a room now ours for up to
// 50,000 ticks (E18N44 and E18N43 held 10 each).
function freed(room) {
    if (Memory.remoteStatus) delete Memory.remoteStatus[room.name];
    const remoteMining = require('system.remoteMining');
    remoteMining.recordIntel(room);
    remoteMining.replanNear(room.name);
}

// A visible room we mine (or lost, or contest): record it lost, or forget it. Called with the
// remote-mining checks.
function observe(room) {
    const all = lost();
    const c = room.controller;
    const whiteSet = WHITE();
    if (c && c.my) {
        // Ours now: a shardX decoy held by their armed creeps is guarded (observeDecoy); any other room of
        // ours is a home, nothing to harass.
        if (!observeDecoy(room) && all[room.name]) delete all[room.name];
        return;
    }
    if (c && c.owner && !c.my) {
        delete all[room.name];   // claimed: their towers, not a remote any more
        return;
    }
    const reservedBy = c && c.reservation && !whiteSet.has(c.reservation.username) ? c.reservation.username : undefined;
    const players = room.find(FIND_HOSTILE_CREEPS).filter(h => h.owner && !whiteSet.has(h.owner.username));
    const working = players.find(h => h.body.some(p => p.type === WORK || p.type === CLAIM || p.type === CARRY));
    const by = reservedBy || (working && working.owner.username);
    if (!by) {
        if (all[room.name]) {
            delete all[room.name];
            freed(room);
        }
        return;
    }
    const home = minerHome(room.name);
    if (!home) return;
    const entry = all[room.name] || (all[room.name] = { h: home, n: 0 });
    entry.by = by;
    entry.t = Game.time;
    if (reservedBy) entry.res = 1;
    else if (entry.res) {
        delete entry.res;
        freed(room);   // their reservation is gone (their creeps may linger): ours to reserve and mine
    }
}

// ---------------------------------------------------------------- decoys held by their creeps
// A shardX decoy of ours (system.bait) with armed creeps of another player in it (not whitelisted): recorded
// as Memory.remoteLost[room] = { h, by, decoy: 1, th: { d, h, e } their force (damage, healing, effective HP),
// t } for the nearest home, which keeps guards there (spawnOrder: as many as the remote guard sizing,
// spawn.BuildFarCreeps.guardPlanFor, says beat them, and none if nothing it affords wins), gap or not, until
// they are gone; then forgotten, its strikes with it. A decoy is no remote to harass (nobody reserves or mines
// it), so it used to be forgotten, and its strikes kept it out of the remote guards' rooms: Kalgen parked a
// 5 RANGED_ATTACK + 5 HEAL guard in E18N44, a decoy E19N44 had cleared, and nothing went to clear it while
// the decoy worked up to its tower. True for a decoy (handled).
const DECOY_RANGE = 3;          // homes this far (linear) look after a decoy
function decoyHome(roomName) {
    const known = minerHome(roomName);
    if (known) return known;
    const bait = require('system.bait');
    let best, bestRange = Infinity;
    for (const name in Game.rooms) {
        const r = Game.rooms[name];
        if (!r.controller || !r.controller.my || !r.storage || bait.isBait(name)) continue;
        const range = Game.map.getRoomLinearDistance(name, roomName);
        if (range <= DECOY_RANGE && range < bestRange) { best = name; bestRange = range; }
    }
    return best;
}
function observeDecoy(room) {
    if (!require('system.bait').isBait(room.name)) return false;
    const all = lost();
    const whiteSet = WHITE();
    const fighters = room.find(FIND_HOSTILE_CREEPS).filter(h => h.owner && !whiteSet.has(h.owner.username) &&
        h.owner.username !== 'Source Keeper' && live(h, [ATTACK, RANGED_ATTACK, HEAL]));
    const armed = fighters.filter(h => live(h, [ATTACK, RANGED_ATTACK]));
    if (!armed.length) {
        if (all[room.name] && all[room.name].decoy) {
            delete all[room.name];
            freed(room);
        }
        return true;
    }
    const home = (all[room.name] && all[room.name].h) || decoyHome(room.name);
    if (!home) return true;
    const intel = require('combat.intel');
    const th = { d: 0, h: 0, e: 0 };
    for (const f of fighters) {
        const s = intel.assess(f);
        th.d += s.dps; th.h += s.heal; th.e += s.ehp;
    }
    const entry = all[room.name] || (all[room.name] = { h: home, n: 0, decoy: 1 });
    entry.decoy = 1;
    entry.by = armed[0].owner.username;
    entry.t = Game.time;
    entry.th = th;
    delete entry.res;
    return true;
}

// Guards for a held decoy: { body, count } that beat their force, or null.
function decoyGuards(home, entry) {
    if (!entry.th) return null;
    return require('spawn.BuildFarCreeps').guardPlanFor(entry.th, home.energyCapacityAvailable);
}

function expire() {
    const all = lost();
    for (const room in all) if (Game.time - all[room].t > LOST_TTL || staleContest(all[room])) delete all[room];
}

// The harasser's body: 3 RANGED_ATTACK and a HEAL, a MOVE each (900): full speed off road, shooting from
// range 3 while it kites. Without the energy for that, 2 RANGED_ATTACK and their MOVE (400). Null below.
// Parts are lost front to back: the HEAL goes last, behind the MOVEs, so it is the last part to go and
// the harasser can still mend itself while it delays them (one was left kiting with its HEAL shot off).
// Homes whose harassers must beat more: [RANGED_ATTACK, HEAL] a body (a MOVE each, HEAL last), the usual body
// when the home can't afford it. E19N44 (2026-11-29): Kalgen keeps sending 5 RANGED_ATTACK + 5 HEAL guards
// (50 damage, 60 healing, 2,000 hits each) into its contested remotes. 15 RANGED_ATTACK + 10 HEAL (6,000
// energy, 150 damage, 120 healing, 5,000 hits) beats two of them: their 100 damage never gets through its
// healing, and its 150 gets through their 120. The same body as the link raider (special.linkRaid).
const STRONG = { E19N44: [15, 10] };
function body(energyCapacity, homeName) {
    const strong = homeName && STRONG[homeName];
    const sizes = strong ? [strong, [3, 1], [2, 0]] : [[3, 1], [2, 0]];
    for (const [shoot, heal] of sizes) {
        const out = [];
        for (let i = 0; i < shoot; i++) out.push(RANGED_ATTACK);
        for (let i = 0; i < shoot + heal; i++) out.push(MOVE);
        for (let i = 0; i < heal; i++) out.push(HEAL);
        if (out.reduce((n, p) => n + BODYPART_COST[p], 0) <= energyCapacity) return out;
    }
    return null;
}

// The reserver that takes a room over: CLAIM/MOVE pairs, as many as the home affords (up to 8). Null
// below one pair.
function reserverBody(energyCapacity) {
    const pairs = Math.min(RESERVER_PAIRS, Math.floor(energyCapacity / (BODYPART_COST[CLAIM] + BODYPART_COST[MOVE])));
    if (pairs < 1) return null;
    const out = [];
    for (let i = 0; i < pairs; i++) out.push(CLAIM);
    for (let i = 0; i < pairs; i++) out.push(MOVE);
    return out;
}

// Our fighters that hold a room for a reserver: harassers, and the link raider parked there (special.linkRaid).
const FIGHTER = /^(harasser|linkRaider)/;
const live = (creep, types) => creep.body.some(p => types.includes(p.type) && p.hits > 0);

// A reserver for this room now? Our harasser is there, nothing of theirs that fights or reserves is in
// sight, and one reserver can wear the rest of their reservation off. Otherwise the harassers keep
// their reservers off and the reservation runs down on its own.
function reserverOrder(home, roomName, entry) {
    if (!entry.res || Game.time < (entry.rn || 0)) return null;
    const room = Game.rooms[roomName];
    const c = room && room.controller;
    if (!c || !c.reservation || white(c.reservation.username)) return null;
    // Struck or not: what counts is now (our fighter there, nothing of theirs fighting or reserving). The
    // reserver carries memory.contest, so a struck room's back-off doesn't keep it at home (combat.tactics
    // avoidDanger). E18N44 and E18N43, held by our harassers, got none while their 10 strikes ran.
    const parts = reserverBody(home.energyCapacityAvailable);
    if (!parts) return null;
    const claims = parts.filter(p => p === CLAIM).length;
    if (c.reservation.ticksToEnd > (claims + 1) * RESERVER_WORK) return null;
    const whiteSet = WHITE();
    const theirs = room.find(FIND_HOSTILE_CREEPS).filter(h => h.owner && !whiteSet.has(h.owner.username));
    if (theirs.some(h => live(h, [ATTACK, RANGED_ATTACK, CLAIM]))) return null;
    const ours = Object.values(Game.creeps).filter(cr => cr.memory.destination === roomName);
    if (!Object.values(Game.creeps).some(cr => FIGHTER.test(cr.memory.priority || '') && cr.room && cr.room.name === roomName)) return null;
    if (ours.some(cr => /^farClaimer/.test(cr.memory.priority || ''))) return null;
    return { kind: 'reserver', body: parts, room: roomName, name: 'reserver',
        memory: { priority: 'farClaimer', destination: roomName, homeRoom: home.name, deathWarn: parts.length * 5, contest: 1 } };
}

// Their creeps in the room now (it is in sight). A STRONG home answers at once, gap or not: none of its
// fighters is out for the room (checked next), and every one they send is energy they lose.
function theirsInSight(roomName) {
    const room = Game.rooms[roomName];
    if (!room) return false;
    const whiteSet = WHITE();
    return room.find(FIND_HOSTILE_CREEPS).some(h => h.owner && !whiteSet.has(h.owner.username));
}

// Standing orders, per shard: rooms whose holder's remote mining we disrupt whatever the planner thinks
// of them (not remotes we would mine: E16S23 has no path from E18S22, E15S22 has one source), and the
// homes that send harassers there. One harasser out per room at a time, the usual cheap body, the next
// not before HARASS_GAP after the last was ordered (Memory.harassOrders[room]: that tick): about one per
// harasser life, 900 energy each. Whichever listed home gets to it first sends it, and only those homes
// harass it (a contested or lost record of another home's is left to them). shardSeason (2026-12-07):
// Shylo132 owns E16S22, reserves E16S23, E15S23 and E15S19 and mines E15S22, and has struck our remotes
// round E18S22 and E15S21 (E18S21: 9 strikes) until none was mined. E18S22 takes the three south of
// E15S21; E15S21 takes E15S19 (as asked). Cancelled 2026-12-09 with all harassing there (STOPPED).
const ORDERS = {
    shardSeason: {},
};

// Shards where we harass nobody: no harassers, contest reservers or decoy guards are ordered, and the
// harassers still out go home and are recycled (creep.harasser). shardSeason (2026-12-09): E15S21 was
// wiped by Shylo132 and given up; E18S22 is left alone.
const STOPPED = ['shardSeason'];
// Shards that send no new harassers, contest reservers or decoy guards for now; those out live out their lives.
// Memory.settings.harassers = true there resumes them without a deploy. shardX (2026-12-30): over its CPU for new rooms.
const PAUSED = ['shardX'];
function paused() {
    return PAUSED.includes(Game.shard && Game.shard.name) && !(Memory.settings && Memory.settings.harassers === true);
}
function stopped() {
    return STOPPED.includes(Game.shard && Game.shard.name);
}
function orderedRooms(homeName) {
    const table = ORDERS[Game.shard && Game.shard.name] || {};
    return Object.keys(table).filter(room => table[room].includes(homeName));
}
function ordered(room) {
    const table = ORDERS[Game.shard && Game.shard.name] || {};
    return !!table[room];
}

// Spawning hook (system.spawning): { kind, body, room, name, memory } for this home, or null.
function spawnOrder(homeName) {
    if (Game.time % 100 === 0) expire();
    if (stopped() || paused()) return null;
    const governor = require('runtime.cpuGovernor');
    if (!governor.allows('harasser')) return null;
    const home = Game.rooms[homeName];
    if (!home || !require('spawn.essentials').ok(home)) return null;
    if ((Memory.roomsUnderAttack || []).includes(homeName)) return null;
    const all = lost();
    const rooms = Object.keys(all).filter(room => all[room].h === homeName && !staleContest(all[room]));
    for (const room of rooms) {
        if (!governor.allows('remoteSpawning') || !require('system.reachability').reachable(homeName, room)) continue;
        const order = reserverOrder(home, room, all[room]);
        if (order) return order;
    }
    for (const room of rooms) {
        const entry = all[room];
        if (!entry.decoy) continue;
        if (!require('system.reachability').reachable(homeName, room)) continue;
        const plan = decoyGuards(home, entry);
        if (!plan) continue;   // nothing it affords wins: don't feed them
        const out = Object.values(Game.creeps).filter(c => FIGHTER.test(c.memory.priority || '') && c.memory.destination === room).length;
        if (out >= plan.count) continue;
        return { kind: 'guard', body: plan.body, room, name: 'harasser', memory: { priority: 'harasser', destination: room, homeRoom: homeName, deathWarn: plan.body.length * 3 } };
    }
    for (const room of rooms) {
        const entry = all[room];
        if (entry.decoy) continue;
        if (ordered(room) && !orderedRooms(homeName).includes(room)) continue;   // another home's standing order
        if (Game.time < (entry.n || 0) && !(STRONG[homeName] && theirsInSight(room))) continue;
        if (Object.values(Game.creeps).some(c => FIGHTER.test(c.memory.priority || '') && c.memory.destination === room)) continue;
        if (!require('system.reachability').reachable(homeName, room)) continue;
        const parts = body(home.energyCapacityAvailable, homeName);
        if (!parts) continue;
        return { kind: 'harasser', body: parts, room, name: 'harasser', memory: { priority: 'harasser', destination: room, homeRoom: homeName, deathWarn: parts.length * 3 } };
    }
    // Standing orders (ORDERS).
    const next = Memory.harassOrders || {};
    for (const room of orderedRooms(homeName)) {
        if (Game.time < (next[room] || 0)) continue;
        if (Object.values(Game.creeps).some(c => FIGHTER.test(c.memory.priority || '') && c.memory.destination === room)) continue;
        if (!require('system.reachability').reachable(homeName, room)) continue;
        const parts = body(home.energyCapacityAvailable, homeName);
        if (!parts) continue;
        return { kind: 'harasser', body: parts, room, name: 'harasser', memory: { priority: 'harasser', destination: room, homeRoom: homeName, deathWarn: parts.length * 3 } };
    }
    return null;
}

// Ticks to the next harasser for a room. HARASS_GAP while ours hold their own there; each time they are
// beaten (a strike: player fighters there and ours not clearly winning, system.remoteMining) it grows by
// HARASS_GAP, up to MAX_GAP_FACTOR times: a harasser every 4,500 ticks however often they lose. Never
// stopped: their miners are never left to harvest in peace. Strikes (alerts in a row) are forgotten after
// 3,000 quiet ticks (system.remoteMining.RECENT).
function harassGap(room) {
    // A home with the stronger body (STRONG) wins its fights there: one every HARASS_GAP whatever the strikes, so
    // one is nearly always on hand while they keep coming (a harasser lives 1,500 ticks).
    const entry = lost()[room];
    if (entry && STRONG[entry.h]) return HARASS_GAP;
    const st = Memory.remoteStatus && Memory.remoteStatus[room];
    const strikes = st ? st.strikes || 0 : 0;
    return HARASS_GAP * Math.min(MAX_GAP_FACTOR, Math.max(1, strikes));
}

// The order went through: the next harasser for that room not before harassGap (the next reserver
// not before RESERVER_GAP).
function spawned(room, kind) {
    if (kind === 'harasser' && ordered(room)) {
        if (!Memory.harassOrders) Memory.harassOrders = {};
        Memory.harassOrders[room] = Game.time + HARASS_GAP;
    }
    const entry = lost()[room];
    if (!entry) return;
    if (kind === 'reserver') entry.rn = Game.time + RESERVER_GAP;
    else entry.n = Game.time + harassGap(room);
}

module.exports = { observeDecoy, decoyHome, decoyGuards, DECOY_RANGE, spawned, observe, contest, white, spawnOrder, body, reserverBody, reserverOrder, minerHome, expire,
    STRONG, ORDERS, orderedRooms, stopped, STOPPED, paused, harassGap, LOST_TTL, HARASS_GAP, MAX_GAP_FACTOR, CONTEST_TTL, RESERVER_GAP };
