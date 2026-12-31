// system.attackQuads — attack orders on hostile rooms, from the console, until the room is ours to forget:
//
//   attack('E19N44', 'E17N43')            open an order: E19N44 attacks E17N43 (opts.wall: [x, y] breaks that barrier first)
//   attackStop('E17N43')                  end it now (its creeps go home: quads unboost, all recycle)
//   attackQuads()                         a few lines: the orders now, and the last results
//   attackQuads('E17N43')                 everything on one order
//
// An order runs in two phases.
//   assault   a rolling line of T3 ranged quads (creep.attackQuad) breaks in and destroys its structures.
//             - Intel: our nearest observer within 10 rooms looks every INTEL_EVERY ticks, every tick while
//               a squad waits next door; the squad gives vision once inside.
//             - Plan (combat.siege): the breach of least resistance and the body for it.
//             - One dismantler squad at a time, or RANGED_ABREAST ranged ones (abreast): the next is spawned to
//               arrive as one of them expires. Only with the
//               full T3 stock for a quad at home (after what the guard quads reserve). Each squad keeps the
//               body it was started with. Nobody leaves home with a part not T3-boosted (creep.attackQuad).
//             - The home's boost labs are the attack's for the whole assault (system.guardBoosts leases,
//               loaded by the lab worker and the room's operator), stocked for the next quad before it spawns.
//             - Safe mode: the squad in the field is recalled; nothing spawns until it is about to end.
//             - Once every tower of his is destroyed and his controller can be walked to without breaking
//               anything, declaimers start running its downgrade timer down (assaultDeclaim), between quad members.
//             - Raids (below): against a room whose defenders outgun the squads, one dismantler squad at a time, timed
//               to come as his defenders expire; out as soon as new ones are out of his spawns, back once they are gone.
//             - Scavengers (armSquads): his creeps carrying in the energy our dismantlers drop: the same squads with
//               ATTACK for WORK from then on (combat.scavenge).
//             - Resistance (below): a dismantler squad beaten, or driven out in the open by creeps it can't beat,
//               doesn't end the order: ranged squads come instead, until it has been quiet for a while.
//             - Paused while the home isn't safe (homeTrouble, below).
//             - Two fronts (o.pincer, below): his walls holding with squads in for a whole window, two squads at once from
//               then on, on two sides of his base far apart. Ended if that costs us more than it does him.
//             - Ends: boosts dry (BOOSTS_DRY ticks unable to boost the next quad, none out), or too many
//               losses (LOSS_SQUAD members of one squad, or LOSS_TOTAL since the last change of body, killed; of
//               dismantler squads, the BEATEN_MAXth beaten).
//   camp      once nothing of its is left but ramparts, walls, roads and his storage and terminal (spared:
//             combat.siege.spared): unboosted campers (creep.attackCamp) sit in the room so nothing is rebuilt,
//             and while the room is secure a declaimer is sent each time the controller can be attacked again,
//             to run its downgrade timer down faster, and looters (creep.attackLooter) while his storage,
//             terminal and ruins hold anything: as many as carry it home within their lives, up to LOOTERS.
//             - Ends: the controller is no longer owned (declaimed: done), or a camper is killed or driven
//               out (the room isn't held: give it up before it drains our rooms).
const siege = require('combat.siege');
const runtimeCache = require('runtime.cache');
const scavenge = require('combat.scavenge');

const INTEL_EVERY = 100;          // ticks between observer looks with nothing of ours there
const REPLAN_EVERY = 200;         // ticks between breach plans while the room is in sight
const AVOID_TICKS = 300;          // a spot left for its defenders is avoided this long by the plans
const AVOID_QUIET = 20;           // ...or until no armed creep of his has been in reach of its spots for this long
const MIN_REPLAN = 25;            // ticks between plans asked for by the squad (each costs ~30 CPU)
const SPAWN_TICKS = 150;          // a 50-part member
const BOOST_TICKS = 80;
const LEAD_MARGIN = 50;
const OBSERVER_RANGE = 10;
const MIN_CAPACITY = 5600;        // RCL7: the smallest home that builds a full-size member
const FORMING_TIMEOUT = 900;      // ticks for a squad's four members to spawn before it goes with what it has
const BOOSTS_DRY = 1000;          // ticks the next quad can't be boosted (and none is out) before the order ends
const LOSS_SQUAD = 2;             // members of one squad killed: the plan is wrong about the room
const LOSS_TOTAL = 4;             // members killed over the whole order
const BEATEN_MAX = 3;             // dismantler squads beaten before the order ends
const RESIST_QUIET = 500;         // ticks a ranged squad is in the room with no force seen before dismantlers come again...
const RESIST_QUIET_MAX = 2000;    // ...twice as long each time they had to give way, up to this
const RESIST_FORGET = 5000;       // ticks without a force seen: as if there had never been one
const ROVING_MARGIN = 1.5;        // the ranged squad's body: their damage from range this much over (test engine: 9 TOUGH, 26 RANGED, 5 HEAL
                                  // lost a member to E7N12's three raiders now and then, 11/22/7 to none, nor to six)
const RESIST_FRESH = 300;         // a force the next squad would lose to, seen this lately: none is spawned
const RAID_AFTER = 10;            // a raid arrives this long after his last defender is due to expire
const DRAINED_ENERGY = 20000;     // his room holds this or less to spawn and refill with (combat.siege reserve): drained
const EARLY_OFF = 1500;           // an early raid squad beaten: back to his defenders' expiry for this long
const RAID_WATCH = 150;           // ...and the observer looks every tick from this long before it
const SPAWN_LEFT = 150;           // a defender still spawning: this long left to spawn, at most (50 parts)
const RANGED_ABREAST = 2;         // ranged squads in the target at once
const CAMPERS = 2;
const SECURE_TICKS = 50;          // campers in the room and no armed hostile seen this long: secure
const DECLAIM_FRESH = 2 * INTEL_EVERY;   // in the assault, intel at most this old to send a declaimer on
const LOOTERS = 10;               // looters out at once at most
const CLAIM_BLOCK = 1000;         // CONTROLLER_ATTACK_BLOCKED_UPGRADE: ticks between controller attacks
const HISTORY = 20;
const ROOM_NAME = /^[WE]\d+[NS]\d+$/;

function state() {
    const s = Memory.attackQuads || (Memory.attackQuads = { serial: 0, orders: {} });
    if (!s.done) s.done = [];
    return s;
}
function orders() { return state().orders; }
function order(target) { return orders()[target]; }

// ---------------------------------------------------------------- console
function command(home, target, opts = {}) {
    const room = Game.rooms[home];
    if (!room || !room.controller || !room.controller.my) return 'attack: ' + home + ' is not a room of ours';
    if (!ROOM_NAME.test(target || '') || target === home) return 'attack: ' + target + ' is not a room to attack';
    if (room.energyCapacityAvailable < MIN_CAPACITY) return 'attack: ' + home + ' is below RCL7 (needs ' + MIN_CAPACITY + ' spawn energy)';
    if (order(target)) return 'attack: ' + target + ' is already under attack from ' + order(target).home;
    const o = { target, home, since: Game.time, phase: 'assault', squads: [], intel: {}, status: 'waiting for intel', lost: 0, seen: {} };
    if (Array.isArray(opts.wall)) o.prefer = opts.wall;
    orders()[target] = o;
    if (state().held) delete state().held[target];
    log(o, 'order opened from ' + home);
    return 'attack: ' + home + ' -> ' + target + ' (attackQuads() for progress, attackStop(\'' + target + '\') to end it)';
}
function stop(target) {
    const o = order(target);
    if (!o) return 'attack: no order on ' + target;
    end(o, 'stopped from the console');
    // Not to be attacked again by itself (system.autoAttack) until attack() is run on it.
    (state().held || (state().held = {}))[target] = Game.time;
    return 'attack: ' + target + ' ended';
}
// The squads of an order that can be sent to another target instead: whole and boosted, with life enough left for the way and some
// work. (In the target too: called home they would walk out of it all the same.)
const MOVE_LIFE = 600;
function movable(o) {
    return o.squads.filter(q => {
        const list = squadMembers(q.id);
        return q.done && !q.beaten && list.length >= 3 && list.every(c => !c.spawning && !c.memory.attackRecall && c.room && (c.ticksToLive || 1500) >= MOVE_LIFE);
    });
}
// They go over to order `to` (from the same home).
function handOver(from, to) {
    const list = movable(from);
    for (const q of list) {
        for (const c of squadMembers(q.id)) { c.memory.destination = to.target; if (from.seen) delete from.seen[c.name]; }
        to.squads.push({ id: q.id, created: q.created, spawned: 4, body: q.body, defense: 'unknown', done: 1, moved: from.target,
            staging: to.home });     // the way they go until the new target has been looked at and planned
    }
    from.squads = from.squads.filter(q => !list.includes(q));
    cacheTick = -1;
    return list.length;
}
function log(o, text) { console.log('[attack] ' + o.home + ' -> ' + o.target + ': ' + text); }
// The order is over: every creep of it goes home (quads unboost), and the result is kept: { target, home, result, since, at, lost,
// phase, owner, level: whose room it was and its level, ours: 1 if it ended for a reason of our own (the home not safe, out of
// boosts, called off for another target), nothing his defence did }.
function end(o, result, ours = false) {
    log(o, 'done: ' + result);
    // Declaimed: the looters carry on while there is loot (creep.attackLooter); any other end recalls them too.
    for (const c of members(o.target)) if (c.memory && !(result === 'declaimed' && role(c) === 'looter')) c.memory.attackRecall = 1;
    const s = state();
    const done = { target: o.target, home: o.home, result, since: o.since, at: Game.time, lost: o.lost || 0, phase: o.phase };
    for (const k of ['owner', 'level']) if (o.intel && o.intel[k]) done[k] = o.intel[k];
    if (ours) done.ours = 1;
    s.done.unshift(done);
    // Looked at again from time to time, for somebody moving back in (system.autoAttack.observeRequest).
    (s.fallen || (s.fallen = {}))[o.target] = Game.time;
    s.done.length = Math.min(s.done.length, HISTORY);
    delete s.orders[o.target];
}

// ---------------------------------------------------------------- members
// Every creep of an order carries destination = the target, and attackSquad (quad members) or attackRole
// ('camper', 'declaimer'). Creeps ordered this tick (runtime.cache) count, with no room yet.
let cacheTick = -1, bySquad = {}, byTarget = {};
function index() {
    if (cacheTick === Game.time) return;
    cacheTick = Game.time; bySquad = {}; byTarget = {};
    const add = c => {
        const m = c.memory;
        if (!m || !(m.attackSquad || m.attackRole)) return;
        if (m.attackSquad) (bySquad[m.attackSquad] || (bySquad[m.attackSquad] = [])).push(c);
        (byTarget[m.destination] || (byTarget[m.destination] = [])).push(c);
    };
    for (const name in Game.creeps) add(Game.creeps[name]);
    for (const ghost of runtimeCache.pendingCreeps ? runtimeCache.pendingCreeps() : []) add(ghost);
}
function squadMembers(id) { index(); return bySquad[id] || []; }
function members(target) { index(); return byTarget[target] || []; }
function role(c) { return c.memory.attackRole || 'quad'; }
function campers(o) { return members(o.target).filter(c => role(c) === 'camper'); }
function declaimers(o) { return members(o.target).filter(c => role(c) === 'declaimer'); }
function looters(o) { return members(o.target).filter(c => role(c) === 'looter'); }

// Deaths: a creep of the order gone before its time (not recalled, not a declaimer done with its attack).
function countLosses(o) {
    const now = {};
    for (const c of members(o.target)) {
        if (c.pending || !c.name || !Game.creeps[c.name]) continue;
        now[c.name] = { t: c.spawning ? 1500 : c.ticksToLive || 1500, r: role(c), q: c.memory.attackSquad, n: c.memory.nodeRoom,
            ok: c.memory.attackRecall || c.memory.attackDone ? 1 : 0 };
    }
    for (const name in o.seen || {}) {
        const s = o.seen[name];
        if (now[name] || Game.creeps[name] || s.ok) continue;
        if (nukeIn(o) <= 0) { log(o, s.r + ' ' + name + ' gone as a nuke landed: not counted'); continue; }
        const sq = s.r === 'quad' && o.squads.find(x => x.id === s.q);
        if (s.t <= 5) {
            // Aged out: its squad presses on with the rest (creep.attackQuad pressing).
            if (sq && !(sq.aged || []).includes(name)) sq.aged = (sq.aged || []).concat(name).slice(-4);
            continue;
        }
        // Killed once a squadmate aged out: the squad was pressing on short of a member, whatever it took.
        if (sq && sq.aged && sq.aged.length) { log(o, 'quad member ' + name + ' killed pressing on after its squad aged out: not counted'); continue; }
        // A spare squad (creep.attackQuad.makeSpare: sent in though the attack was paused for his defenders).
        if (sq && sq.spare) {
            log(o, 'spare quad member ' + name + ' killed: not counted');
            if (sq.early && (sq.earlyLost = (sq.earlyLost || 0) + 1) === LOSS_SQUAD) {
                o.earlyOff = Game.time + EARLY_OFF;
                log(o, sq.id + ' beaten though his room was drained: timed to his defenders\' expiry again for ' + EARLY_OFF + ' ticks');
            }
            continue;
        }
        if (s.r === 'quad') {
            o.lost = (o.lost || 0) + 1;
            const q = o.squads.find(sq => sq.id === s.q);
            if (q) q.lost = (q.lost || 0) + 1;
            log(o, 'quad member ' + name + ' killed (' + o.lost + ' so far)');
            if (q && q.beaten) { o.lostBefore = (o.lostBefore || 0) + 1; continue; }   // already answered
            if (o.lost - (o.lostBefore || 0) >= LOSS_TOTAL || (q && q.lost >= LOSS_SQUAD)) {
                if (beaten(o, q)) continue;
                end(o, 'too many losses (' + o.lost + ' quad members killed)');
                return false;
            }
        } else if (s.r === 'camper' && o.phase === 'camp') {
            end(o, 'a camper was killed: the room is not held');
            return false;
        } else if (s.r === 'nodeStriker' || s.r === 'nodeGuard') {
            require('system.attackDrain').lost(o, name, s.n, s.r === 'nodeGuard');
        } else if (s.r === 'declaimer' || s.r === 'looter') {
            log(o, s.r + ' ' + name + ' killed');
            if (o.camp) o.camp.hostileAt = Game.time;
            else if (o.intel) o.intel.hostileAt = Game.time;   // in the assault: no next declaimer for a while
        }
    }
    o.seen = now;
    return true;
}

// ---------------------------------------------------------------- the side to come in by
// The walk to each side's staging room, in steps (rooms on the room route, a room's width each). The plan picks the
// barriers that take least to break; a squad's work is its life less the walk. E27N36 from E27N39 (2026-12-17): planned
// from the west, 21 rooms round (E26N36 can't be reached nearer, his and Bezoka's rooms in the way), the squads would
// arrive with half their lives gone, when its east side (E28N36) is two rooms from home.
const NEARER = 150;           // steps less a side must be to be weighed against the plan's
const WORK_LIFE = 1500 - BOOST_TICKS;
function tripTo(home, staging) {
    const { Traveler } = require('traveler');
    const route = Traveler.findRoute(home, staging);
    return route ? Object.keys(route).length * 50 : Infinity;
}
function nearer(o, v, r, opts, kindFor) {
    const cost = (p, side) => p.ticks / Math.max(100, WORK_LIFE - tripTo(o.home, v.exits[side]));
    const own = tripTo(o.home, r.plan.staging);
    let best = r, bestCost = cost(r.plan, r.plan.side);
    for (const side of [1, 3, 5, 7]) {
        const name = v.exits[side];
        if (!name || side === r.plan.side || !opts.passable(name, side) || tripTo(o.home, name) > own - NEARER) continue;
        const only = Object.assign({}, opts, kindFor(side), { passable: (n, s) => s === side && opts.passable(n, s) });
        delete v._plan;
        const other = siege.prepare(v, only);
        if (!other || !other.plan || (r.body.feasible && !other.body.feasible)) continue;
        const c = cost(other.plan, side);
        if (c < bestCost) { best = other; bestCost = c; }
    }
    if (best !== r) log(o, 'in by ' + best.plan.staging + ' (' + tripTo(o.home, best.plan.staging) + ' steps), not ' + r.plan.staging + ' (' + own + ')');
    return best;
}

// ---------------------------------------------------------------- raids
// A room whose defenders outgun every squad we can send (o.raid): his defence profile 'heavy' (boosted defenders), no
// ranged body that holds his room by the plan, or a ranged squad beaten there. His defenders come when a squad does
// (Kalgen's: spawned 15-75 ticks after it came in, 150 ticks to spawn) and live CREEP_LIFE_TIME; he spawns none with
// nobody of ours in his room. So: one dismantler squad, timed to come in as his last defender expires (o.guards),
// works until new ones are out of his spawns, then out as one, and waits next door until they are gone
// (creep.attackQuad: raiding). E7N12 (2026-12-17): five defenders, two boosted, 49 ramparts and six towers outgunned
// pairs of ranged squads.
function raiding(o) { return !!(o && o.raid); }
// His armed creeps worth the name (combat.defenseProfile.real) in sight, and when each one expires: o.guards { id: tick }.
function watchGuards(o, room) {
    const profiles = require('combat.defenseProfile'), white = Memory.whiteList || [];
    const g = o.guards || (o.guards = {});
    for (const id in g) if (g[id] <= Game.time) delete g[id];
    for (const h of room.find(FIND_HOSTILE_CREEPS)) {
        if (h.owner && white.includes(h.owner.username)) continue;
        if (!profiles.real(profiles.strength(h)) && !(h.spawning && profiles.armedBody(h))) continue;
        g[h.id] = Game.time + (h.spawning || h.ticksToLive === undefined ? SPAWN_LEFT + CREEP_LIFE : h.ticksToLive);
    }
    // Gone before their time (killed, recycled): what is in sight is what there is.
    const seen = new Set(room.find(FIND_HOSTILE_CREEPS).map(h => h.id));
    for (const id in g) if (!seen.has(id)) delete g[id];
}
const CREEP_LIFE = typeof CREEP_LIFE_TIME === 'number' ? CREEP_LIFE_TIME : 1500;
function guardsUntil(o) { return Math.max(0, ...Object.values(o.guards || {})); }
// His room drained (DRAINED_ENERGY: no refilling towers, no defenders worth a spawn) with nobody boosted out, as of the
// last look, and what is out does less than the next squad holds: a raid needn't wait for anyone to expire. shardX
// E27N36 (2026-12-23): storage, terminal and towers empty, its terminal blocked, and the next squad was still 628 ticks
// from spawning, three unboosted defenders' lives, while he got back on his feet. Not for EARLY_OFF ticks after a squad
// sent so was beaten (countLosses).
function drained(o) {
    const i = o.intel || {};
    return i.reserve !== undefined && i.reserve <= DRAINED_ENERGY && !i.boosted && Game.time - (i.at || 0) <= DECLAIM_FRESH &&
        !(o.earlyOff > Game.time) && !!o.body && (i.guardDps || 0) <= siege.tolerance(o.body);
}
function watchDrained(o, room, v) {
    const profiles = require('combat.defenseProfile'), white = Memory.whiteList || [];
    const armed = room.find(FIND_HOSTILE_CREEPS).filter(h => !(h.owner && white.includes(h.owner.username)) && profiles.armedBody(h)).map(h => profiles.strength(h));
    o.intel.reserve = v.reserve;
    o.intel.boosted = armed.filter(s => s.boosted).length;
    o.intel.guardDps = armed.reduce((n, s) => n + s.ranged + s.melee, 0);
}
// When the next raid squad is due: when it would arrive RAID_AFTER after his last defender expires, or at once (drained).
function raidDue(o) {
    // (A spare squad with less life left than the next one takes to come doesn't hold it up; with his room drained, any.)
    const now = drained(o);
    const ahead = lead(o), gone = q => (q.spare || now) && Math.min(...squadMembers(q.id).map(c => c.ticksToLive || 1500)) <= ahead;
    if (o.squads.some(q => !q.done || (squadMembers(q.id).length && !gone(q)))) return false;
    const until = guardsUntil(o);
    if (!now && Game.time + lead(o) - LEAD_MARGIN < until + RAID_AFTER) {
        o.status = 'raiding: next squad spawns in ' + (until + RAID_AFTER - Game.time - lead(o) + LEAD_MARGIN) + ' ticks, as his defenders expire';
        return false;
    }
    return true;
}
function startRaids(o, why) {
    if (o.raid) return;
    o.raid = { since: Game.time, why };
    delete o.resist;
    o.squads = o.squads.filter(s => s.spawned > 0 || s.done);
    delete o.body;
    o.replan = 1;
    log(o, why + ': raids from now on, timed to his defenders\' expiry');
}

// ---------------------------------------------------------------- resistance
// o.resist: creeps that come for the squads in the open (combat.skirmish.roamers), whoever's they are. E7N12's order,
// eleven squads in with the room all but stripped, ended when six T3 creeps of an ally of his (Totalschaden) killed
// one dismantler squad (9348581, 2026-12-16); combat.defenseProfile only knows the owner's own creeps.
//   { seen: tick, count, owners, ranged: the most damage from range they did at once, verdict: how the next squad's
//     body would do against them (combat.skirmish.outlook), mode: 'ranged' while ranged squads are sent, n: times
//     dismantlers had to give way, quiet: ticks a ranged squad was in with none seen }
function dismantlers(body) { return !!(body && body.kind === 'dismantle'); }
function beaten(o, q) {
    if (!q) return false;
    // A ranged squad beaten: raids, once.
    if (!dismantlers(q.body)) {
        if (o.raid) return false;
        q.beaten = 1;
        o.lostBefore = o.lost;
        startRaids(o, 'ranged squad ' + q.id + ' beaten');
        return true;
    }
    if ((o.beaten || 0) + 1 >= BEATEN_MAX) return false;
    o.beaten = (o.beaten || 0) + 1;
    q.beaten = 1;
    o.lostBefore = o.lost;
    if (!o.raid) giveWay(o, 'dismantler squad ' + q.id + ' beaten (' + o.beaten + ' of ' + BEATEN_MAX + ')');
    else log(o, 'raid squad ' + q.id + ' beaten (' + o.beaten + ' of ' + BEATEN_MAX + ')');
    return true;
}
// Ranged squads from now on: the next plan sizes one (makePlan).
function giveWay(o, why) {
    if (o.raid) return;
    const r = o.resist || (o.resist = {});
    if (r.mode === 'ranged') return;
    r.mode = 'ranged'; r.n = (r.n || 0) + 1; r.quiet = 0;
    delete r.verdict;
    // A dismantler squad not started yet is not started; one on the way waits next door while the force is in.
    o.squads = o.squads.filter(s => s.spawned > 0 || s.done || !dismantlers(s.body));
    delete o.body;
    o.replan = 1;
    log(o, why + '; ranged squads until it has been quiet for ' + quietFor(r) + ' ticks');
}
function quietFor(r) { return Math.min(RESIST_QUIET_MAX, RESIST_QUIET * Math.pow(2, Math.max(0, (r.n || 1) - 1))); }
function noteForce(o, creeps) {
    const intel = require('combat.intel'), r = o.resist || (o.resist = {});
    r.seen = Game.time; r.quiet = 0;
    r.count = creeps.length;
    r.owners = [...new Set(creeps.map(h => h.owner && h.owner.username).filter(Boolean))].slice(0, 3);
    r.ranged = Math.max(r.ranged || 0, creeps.reduce((n, h) => n + intel.assess(h).ranged, 0));
    return r;
}
// creep.attackQuad.openFight: a force on squad q in the open, and how that would go.
function resisted(target, creeps, verdict, q) {
    const o = order(target);
    if (!o || o.phase !== 'assault') return;
    noteForce(o, creeps);
    if (verdict === 'lose' && q && dismantlers(q.body)) giveWay(o, 'squad ' + q.id + ' outmatched by ' + creeps.length + ' creeps of ' + (o.resist.owners.join(', ') || 'his'));
}
// The squad's bodies as they come out of the labs, for the outlook.
function recruits(body) {
    const boosts = require('system.guardSquads').BOOSTS_BY_PART();
    return [0, 1, 2, 3].map(i => ({ body: siege.parts(siege.memberBody(body, i)).map(type => ({ type, boost: boosts[type], hits: 100 })) }));
}
// Every tick the room is in sight (look).
function watchResistance(o, room, v) {
    const skirmish = require('combat.skirmish');
    const found = skirmish.roamers(room, v);
    const list = found.length && o.plan && o.plan.side ? skirmish.atBorder(v, found, o.plan.side) : found;
    if (list.length) {
        const r = noteForce(o, list);
        if (o.body) r.verdict = skirmish.outlook(recruits(o.body), list, 0, dismantlers(o.body)).verdict;
        return;
    }
    const r = o.resist;
    if (!r) return;
    delete r.verdict;
    if (r.mode === 'ranged') {
        const inside = o.squads.some(q => !dismantlers(q.body) && squadMembers(q.id).some(c => c.room && c.room.name === o.target));
        if (inside) r.quiet = (r.quiet || 0) + 1;
        if (r.quiet < quietFor(r)) return;
        log(o, 'no resistance for ' + r.quiet + ' ticks; dismantlers again');
        delete r.mode; delete r.ranged; r.quiet = 0;
        o.replan = 1;
    } else if (r.seen !== undefined && Game.time - r.seen > RESIST_FORGET) { delete o.resist; delete o.beaten; }
}
// How he defends changed since the plan (combat.defenseProfile: he spawns defenders now, boosts them, or stopped):
// plan again at once, rather than with the next plan due up to REPLAN_EVERY ticks on.
function defenseKey(o, profile) { return profile ? profile.class + JSON.stringify(profile.defense) : 'unknown'; }
function watchDefense(o, room, v) {
    const profiles = require('combat.defenseProfile'), owner = o.intel.owner || v.owner;
    const inside = (room.find(FIND_MY_CREEPS) || []).some(c => c.memory && c.memory.attackSquad);
    if (!inside && !(v.safeMode > 0)) profiles.note(room, owner);
    if (o.plan && o.planned !== undefined && o.planned !== defenseKey(o, profiles.planFor(owner))) o.replan = 1;
}
// A dismantler squad on an order that sends ranged ones now (resistance, or his own defenders): it neither holds up
// the ranged squad's spawning (due) nor, inside, its entry (creep.attackQuad.holding). E7N12's next ranged squad would
// have waited out two dismantler squads' lives, about 1,200 ticks, with the breach held against both.
function outdated(o, q) { return !!(q && dismantlers(q.body) && o.body && !dismantlers(o.body)); }
// How many squads the order keeps in the target at once. Ranged squads break walls at a third of a dismantler squad's
// rate, against a room that defends itself: two of them press it from two spots, and split his towers and defenders
// (creep.attackQuad.choose: the second works on the first's target, or on another where it has room). A spent room
// (single file: no spawn, no energy) takes one.
function abreast(o) { return o.pincer || (o.body && !dismantlers(o.body) && !(o.plan && o.plan.size === 1)) ? RANGED_ABREAST : 1; }
// His creeps taking in what our dismantlers drop (combat.scavenge): SCAVENGED_MIN of it, and he is known for it.
function watchScavengers(o, room, v) {
    const owner = o.intel.owner || v.owner, n = scavenge.watch(room, owner);
    if (!n) return;
    o.scavenged = (o.scavenged || 0) + n;
    if (o.scavenged < scavenge.SCAVENGED_MIN || scavenge.known(owner)) return;
    scavenge.mark(owner, o.target, o.scavenged);
    log(o, owner + "'s creeps take in what our dismantlers drop (" + Math.round(o.scavenged) + ' energy): ATTACK instead of WORK from the next squad on');
}
// The next squad's body, and that of one not started yet, with ATTACK for its WORK against a player known to do that
// (or WORK again: scavenger(name, false)). A squad with a member out keeps what it has.
function armSquads(o) {
    const melee = scavenge.known(o.intel && o.intel.owner);
    const armed = siege.arm(o.body, melee);
    if (armed !== o.body) { o.body = armed; o.replan = 1; }
    for (const q of o.squads) if (!q.spawned && !q.done) q.body = siege.arm(q.body, melee);
}
// The next squad would lose to what was in the room at the last look: none is started.
function outmatched(o) {
    const r = o.resist;
    return !!(r && r.verdict === 'lose' && r.seen !== undefined && Game.time - r.seen < RESIST_FRESH);
}

// ---------------------------------------------------------------- intel and plan
function observerFor(o) {
    if (o.observer !== undefined && o.observerAt && Game.time - o.observerAt < 1000) return o.observer;
    let best = null, bestDistance = Infinity;
    // The home's own observer first, when it reaches: it looks every tick while a squad waits next door (a raid
    // squad holding off his defenders goes back in by what it sees).
    const home = Game.rooms[o.home];
    if (home && home.controller && home.controller.my && Memory.observerList && (Memory.observerList[o.home] || []).length &&
        Game.map.getRoomLinearDistance(o.home, o.target) <= OBSERVER_RANGE) { o.observer = o.home; o.observerAt = Game.time; return o.home; }
    for (const name in Game.rooms) {
        const room = Game.rooms[name];
        if (!room.controller || !room.controller.my || !(Memory.observerList && (Memory.observerList[name] || []).length)) continue;
        const d = Game.map.getRoomLinearDistance(name, o.target);
        if (d <= OBSERVER_RANGE && d < bestDistance) { best = name; bestDistance = d; }
    }
    o.observer = best; o.observerAt = Game.time;
    return best;
}
// For system.observers: the room this room's observer should look at now, if any.
function observeRequest(roomName) {
    for (const o of Object.values(orders())) {
        if (observerFor(o) !== roomName || Game.rooms[o.target]) continue;
        const near = o.squads.some(q => q.phase === 'staging' || q.phase === 'breaking' || q.phase === 'hop' || q.phase === 'out' || q.phase === 'held' || q.phase === 'waiting');
        // Raids: every tick from RAID_WATCH before his defenders are due to expire (a raid squad may be on its way).
        const raidSoon = o.raid && guardsUntil(o) - Game.time < RAID_WATCH && o.squads.some(q => squadMembers(q.id).length);
        if (near || raidSoon || !o.intel.at || Game.time - o.intel.at >= INTEL_EVERY || o.replan) return o.target;
    }
    return undefined;
}
// A room the squad may stand in next door: reachable from home avoiding claimed rooms.
function passable(home) {
    const reach = require('system.reachability');
    const { Traveler } = require('traveler');
    return name => !Traveler.checkAvoid(name) && reach.reachable(home, name);
}
function capacity(home) {
    const room = Game.rooms[home];
    return room ? room.energyCapacityAvailable : 0;
}
// Look at the target while it is in sight: intel, safe mode, the phase, and a new plan when due.
function look(o) {
    const room = Game.rooms[o.target];
    if (!room) return;
    const v = siege.viewOf(room);
    const intel = o.intel;
    const c = room.controller;
    intel.at = Game.time;
    noteNukes(o, room);
    intel.owner = v.owner;
    intel.towers = v.towers.filter(t => t.energy === undefined || t.energy >= 10).length;
    intel.spawns = v.spawns.length;
    intel.structures = v.structures.length;
    intel.energy = v.energy;
    watchDrained(o, room, v);
    intel.defenders = v.hostiles.length;
    if (o.phase === 'assault') watchProgress(o, room);
    if (v.spawns.length) intel.core = [v.spawns[0].x, v.spawns[0].y];   // where campers park once they're gone
    if (c) {
        intel.controller = [c.pos.x, c.pos.y];
        intel.level = c.level;
        intel.downgrade = c.ticksToDowngrade;
        intel.blockedUntil = Game.time + (c.upgradeBlocked || 0);
    }
    if (v.safeMode > 0) {
        if (!intel.safeModeUntil || intel.safeModeUntil < Game.time) log(o, 'safe mode for ' + v.safeMode + ' ticks; holding off until it ends');
        intel.safeModeUntil = Game.time + v.safeMode;
    }
    // In the assault: what a declaimer needs (assaultDeclaim).
    if (o.phase === 'assault') {
        intel.towersLeft = v.towers.length;
        if (v.hostiles.length) intel.hostileAt = Game.time;
        intel.controllerOpen = !!(c && c.owner && !v.towers.length && controllerOpen(v, c.pos));
    }
    // No owner (any more): nothing left to take.
    if (!c || !c.owner) { end(o, o.phase === 'camp' || o.declaims ? 'declaimed' : 'the room is not claimed'); return; }
    // Nothing left to break (his storage and terminal are spared once their ramparts are gone: looted).
    if (o.phase === 'assault' && !siege.toBreak(v).length) { startCamp(o); return; }
    if (o.phase === 'camp') { watchCamp(o, room, v); return; }
    watchGuards(o, room);
    watchScavengers(o, room, v);
    if (!o.raid) watchResistance(o, room, v);
    watchDefense(o, room, v);
    if (o.avoid) liftAvoid(o, v);
    // The plan's first barrier broken: plan the next step now (a 2x2 gap may still need its neighbour).
    for (const p of [o.plan, o.plan && o.plan.second]) {
        const first = p && p.barriers && p.barriers[0];
        if (first && !v.barriers.has(siege.KEY(first[0], first[1])) && !v.blocking.has(siege.KEY(first[0], first[1]))) o.replan = 1;
    }
    if (!o.pincer && stuck(o)) startPincer(o, v);
    if (!o.plan || Game.time - o.plan.at >= (o.plan.none && o.closed ? REOPEN_ONLY : REPLAN_EVERY) || (o.replan && Game.time - o.plan.at >= MIN_REPLAN)) makePlan(o, v);
}
function hitsOf(p) { return p.barriers.reduce((n, b) => n + (b.hits || 0), 0); }
function makePlan(o, v) {
    delete o.replan;
    const size = !v.spawns.length && !v.energy ? 1 : 2;
    const energy = capacity(o.home) || 12900;
    const extraDamage = avoidance(o);
    const reachable = passable(o.home);
    const closed = (o.closed || []).filter(c => c.until > Game.time).map(c => c.side);
    const pass = (name, side) => !closed.includes(side) && reachable(name);
    const prefer = o.prefer ? siege.KEY(o.prefer[0], o.prefer[1]) : undefined;
    // The body sized for the spots the plan fights from (combat.siege.prepare), against the defenders he has
    // been seen to send (combat.defenseProfile, once watched long enough): fewer, weaker ones plan a body with
    // more RANGED_ATTACK; none at all, a dismantler.
    const profile = require('combat.defenseProfile').planFor(o.intel.owner || v.owner);
    o.planned = defenseKey(o, profile);
    // Resistance in the open (above): ranged squads, able to take what those creeps do on top.
    if (!o.raid && profile && profile.class === 'heavy') startRaids(o, 'his defenders are boosted');
    const resist = !o.raid && o.resist && o.resist.mode === 'ranged' && profile && profile.kind === 'dismantle';
    v.defense = profile ? profile.defense : undefined;
    delete v._plan;
    const opts = { energy, size, passable: pass, extraDamage, prefer, melee: scavenge.known(o.intel.owner || v.owner) };
    // Two fronts: each plan keeps to its own side of his outer walls, whatever the defenders or the first plan do.
    const outer = o.pincer && siege.outside(v, pass);
    const keepTo = f => (x, y) => siege.frontOf(o.pincer.at, x, y) !== f && siege.neighbours(siege.KEY(x, y)).some(k => outer[k]);
    const goalOf = f => (x, y) => siege.frontOf(o.pincer.at, x, y) === f;
    if (o.pincer) { opts.forbid = keepTo(0); opts.goal = goalOf(0); }
    let r = o.raid ? null : siege.prepare(v, Object.assign({}, opts, {
        kind: resist ? 'ranged' : profile && profile.kind, roving: resist ? ROVING_MARGIN * (o.resist.ranged || 0) : 0 }));
    // No ranged body holds his room by the plan: raids (its towers alone are what a raid squad must hold).
    if (!o.raid && r && !r.body.feasible && profile && profile.kind === 'ranged') startRaids(o, 'no ranged body holds ' + Math.round(r.need));
    if (o.raid) {
        v.defense = { cap: 0, plain: 0, boosted: 0, boostShare: 0 };
        delete v._plan;
        r = siege.prepare(v, Object.assign({}, opts, { kind: 'dismantle' }));
    }
    // Nearer is better: a side whose staging room is a long walk away leaves each squad little life to work with.
    if (r && r.plan) r = nearer(o, v, r, opts, () => ({ kind: o.raid ? 'dismantle' : resist ? 'ranged' : profile && profile.kind,
        roving: resist ? ROVING_MARGIN * (o.resist.ranged || 0) : 0 }));
    o.defense = o.raid ? 'raid' : resist ? 'resist' : profile ? profile.class : 'unknown';
    const kindOf = { kind: o.raid ? 'dismantle' : resist ? 'ranged' : profile && profile.kind, roving: resist ? ROVING_MARGIN * (o.resist.ranged || 0) : 0 };
    let second = null;
    if (o.pincer) {
        const other = Object.assign({}, opts, kindOf, { forbid: keepTo(1), goal: goalOf(1),
            shun: (x, y) => siege.range(x, y, o.pincer.at[0][0], o.pincer.at[0][1]) < siege.FRONT_APART });
        // (With no way on that side past the spots his defenders hold: the way it would be without them.)
        for (const x of [other, Object.assign({}, other, { extraDamage: undefined })]) {
            if (second) break;
            delete v._plan;
            second = siege.prepare(v, x);
        }
        if (second) second = nearer(o, v, second, other, () => kindOf);
        // One body for both fronts: the one that holds more.
        if (r && second && second.body.feasible && siege.tolerance(second.body) > siege.tolerance(r.body)) r = Object.assign({}, r, { body: second.body });
        // That side of his has no way in now: its squad works on the other (creep.attackQuad.routeOf).
        if (!r && second) { r = second; second = null; }
    }
    const p = r && r.plan;
    if (r) {
        if (dismantlers(o.body) && !dismantlers(r.body)) log(o, 'ranged squads now (defence: ' + o.defense + ')');
        else if (o.body && !dismantlers(o.body) && dismantlers(r.body)) log(o, 'dismantlers again (defence: ' + o.defense + ')');
        o.body = r.body;
        // One not started yet takes the new body (squadRequest starts it again).
        o.squads = o.squads.filter(s => s.spawned > 0 || s.done || !outdated(o, s));
    }
    // No way in but by a side closed a while ago (closeSide): it is tried again, there is nothing else to wait for.
    if (!p && (o.closed || []).some(c => c.until > Game.time && c.until - Game.time <= CLOSED_SIDE_TICKS - REOPEN_ONLY)) {
        delete o.closed;
        return makePlan(o, v);
    }
    if (!p) {
        o.plan = { at: Game.time, none: 1 };
        o.status = 'no way in';
        return;
    }
    o.plan = { at: Game.time, size: p.size, side: p.side, staging: p.staging, goal: p.goal, ticks: p.ticks,
        tolerance: p.tolerance, entry: siege.XY(p.entry), barriers: p.barriers.map(b => [b.x, b.y, b.mode === 'hop' ? 1 : 0]), left: hitsOf(p) };
    if (second) {
        const s = second.plan;
        o.plan.second = { side: s.side, staging: s.staging, goal: s.goal, ticks: s.ticks, entry: siege.XY(s.entry), barriers: s.barriers.map(b => [b.x, b.y, b.mode === 'hop' ? 1 : 0]), left: hitsOf(s) };
    }
    // The second-place breach, more than 3 tiles off the ideal one (combat.siege.fallback): where a squad
    // outmatched at the ideal goes at once (creep.attackQuad). Not needed to launch.
    const f = siege.fallback(v, p, { body: r.body, size, passable: pass, extraDamage, prefer });
    if (f) o.plan.fallback = { side: f.side, staging: f.staging, goal: f.goal, ticks: f.ticks, barriers: f.barriers.map(b => [b.x, b.y, b.mode === 'hop' ? 1 : 0]) };
    delete v.defense; delete v._plan;   // the rest of the tick plans on the standard rules
    o.status = r.body.feasible ? 'planned' : 'outmatched: no body holds ' + Math.round(r.need);
}
// A region given up to the defenders is planned around until AVOID_TICKS have passed, or until none of his
// armed creeps has been in reach (two steps: siege.liveMap) of a spot to fire on its barrier from outside for
// AVOID_QUIET ticks. Either way the plan is made again at once (MIN_REPLAN). With only the time limit, and a
// new plan only every REPLAN_EVERY, E17N43's quad ground on a 44M west rampart for 300 ticks (2026-12-06):
// the guardian that had held the north landing was dead, and the north one, worn down to 37M, was free.
function liftAvoid(o, v) {
    const kept = o.avoid.filter(a => {
        if (a.until <= Game.time) return false;
        if (defended(v, a.x, a.y)) { delete a.quiet; return true; }
        if (a.quiet === undefined) a.quiet = Game.time;
        return Game.time - a.quiet < AVOID_QUIET;
    });
    if (kept.length < o.avoid.length) {
        o.replan = 1;
        log(o, 'no defender holds ' + o.avoid.filter(a => !kept.includes(a)).map(a => a.x + ',' + a.y).join(' ') + ' any more; planning again');
    }
    if (kept.length) o.avoid = kept; else delete o.avoid;
}
// Do his armed creeps hold the barrier at (x, y): is every spot to fire on it from outside in reach of one
// of them (two steps: siege.liveMap)? Towers don't count: the plan has weighed them already.
function defended(v, x, y) {
    if (!v.hostiles.length) return false;
    const live = siege.liveMap(v), towers = siege.towerMap(v), out = siege.outside(v);
    return !siege.spots(v, siege.KEY(x, y), { damage: t => live[t] - towers[t] })
        .some(s => s.worst <= 0 && siege.footprint(s.x, s.y, 2).every(t => out[t]));
}
// Regions given up for the defenders set up there: a large planned damage so the plan goes elsewhere.
function avoidance(o) {
    if (!o.avoid || !o.avoid.length) return undefined;
    const out = new Float32Array(2500);
    for (const a of o.avoid) {
        if (a.until <= Game.time) continue;
        for (let x = Math.max(0, a.x - a.r); x <= Math.min(49, a.x + a.r); x++)
            for (let y = Math.max(0, a.y - a.r); y <= Math.min(49, a.y + a.r); y++) out[siege.KEY(x, y)] += a.d || 5000;
    }
    return out;
}
// creep.attackQuad: no 2x2 can form against that side's border; plan the way in from another side.
const CLOSED_SIDE_TICKS = 1500;
const REOPEN_ONLY = 100;        // ...but only this long when no other side has a way in (makePlan)
function closeSide(target, side) {
    const o = order(target);
    if (!o) return;
    o.closed = (o.closed || []).filter(c => c.until > Game.time && c.side !== side);
    o.closed.push({ side, until: Game.time + CLOSED_SIDE_TICKS });
    o.replan = 1;
    log(o, 'no room to form up on side ' + side + '; planning another way in');
}
// creep.attackQuad: the defenders hold the spots around (x, y); plan the breach somewhere else. Only while his
// armed creeps do hold them (defended), unless forced (a landing held too long). A spot too hot for the towers
// alone is the squad's own weakness, and no other wall is better for it: the last member of an aging squad
// (its own healing only) found no safe spot by E17N43's north wall, and the plan went west for 300 ticks
// with no defender near (2026-12-06).
function shift(target, x, y, force = false) {
    const o = order(target);
    if (!o) return;
    const room = Game.rooms[target];
    if (!force && room && !defended(siege.viewOf(room), x, y)) return;
    o.avoid = (o.avoid || []).filter(a => a.until > Game.time);
    if (o.avoid.some(a => Math.max(Math.abs(a.x - x), Math.abs(a.y - y)) <= a.r)) return;   // already given up
    o.avoid.push({ x, y, r: 4, until: Game.time + AVOID_TICKS });
    o.replan = 1;
    log(o, 'defenders hold ' + x + ',' + y + '; breaching elsewhere');
}
function safeModeLeft(o) {
    const room = Game.rooms[o.target];
    if (room && room.controller && room.controller.safeMode) return room.controller.safeMode;
    return o.intel && o.intel.safeModeUntil ? Math.max(0, o.intel.safeModeUntil - Game.time) : 0;
}

// Ticks until the next nuke lands in the target, whoever sent it (o.nukes, seen by look): it kills every creep there.
// 0 or less for the few ticks after; Infinity: none on its way. From NUKE_CLEAR ticks before, ours keep out
// (creep.attackQuad, creep.attackCamp, creep.attackLooter).
const NUKE_CLEAR = 50;
const NUKE_AFTER = 3;
function nukeIn(o) {
    return Math.min(Infinity, ...((o && o.nukes) || []).map(t => t - Game.time).filter(t => t >= -NUKE_AFTER));
}
function nukeSoon(o) { const t = nukeIn(o); return t > 0 && t <= NUKE_CLEAR; }
function noteNukes(o, room) {
    const landed = (o.nukes || []).filter(t => t <= Game.time && Game.time - t <= NUKE_AFTER);
    const list = landed.concat(room.find(FIND_NUKES).map(n => Game.time + n.timeToLand));
    if (list.length) o.nukes = [...new Set(list)]; else delete o.nukes;
}

// ---------------------------------------------------------------- progress
// Is the attack getting anywhere (o.progress)? Every PROGRESS_EVERY ticks in sight: the hits of every rampart and
// wall in the room (damage dealt and repairs between samples, kept PROGRESS_SAMPLES samples), and what his
// armed creeps cost him: each one seen once, its boosted parts' compound (30 a part) and their energy (20),
// and its body's energy. Making him spend T3 boosts on defenders is progress too. pr.inside: ticks with a
// squad member in the room (pr.any: spare squads too). The verdict over the last PROGRESS_WINDOW ticks, with what his
// ramparts lose by themselves (DECAY a tick each) left out: 'breaking' (at that rate the walls of the plan are down within
// BREAK_WITHIN ticks), 'draining' (they hold, his boosts spent), 'slow' (they come down, but not in any time that counts),
// 'nothing'; with squads in for at least half of a whole window and nothing, the order ends (noProgress).
// (Until 2026-12-28 any net loss was 'breaking': E23N51's 98 ramparts decaying 294 a tick kept that order going 79,000 ticks.)
const PROGRESS_EVERY = 100;
const PROGRESS_SAMPLES = 31;          // 3,000 ticks of samples
const PROGRESS_WINDOW = 3000;
const SEEN_KEEP = 1600;               // a creep counted once: its id kept past its life
const DECAY = typeof RAMPART_DECAY_AMOUNT === 'number' && typeof RAMPART_DECAY_TIME === 'number' ? RAMPART_DECAY_AMOUNT / RAMPART_DECAY_TIME : 3;
const BREAK_WITHIN = 20000;
function watchProgress(o, room) {
    const pr = o.progress || (o.progress = { since: Game.time });
    const seen = pr.seen || (pr.seen = {});
    for (const id in seen) if (Game.time - seen[id] > SEEN_KEEP) delete seen[id];
    const white = Memory.whiteList || [];
    pr.boostedNow = 0;
    for (const h of room.find(FIND_HOSTILE_CREEPS)) {
        if (seen[h.id]) { seen[h.id] = Game.time; if ((h.body || []).some(b => b.boost)) pr.boostedNow++; continue; }   // kept while seen: counted once
        if (h.owner && white.includes(h.owner.username)) continue;
        if (!(h.body || []).some(b => b.type === ATTACK || b.type === RANGED_ATTACK || b.type === HEAL)) continue;
        seen[h.id] = Game.time;
        const spent = pr.spent || (pr.spent = { energy: 0, boosts: {} });
        let worth = 0;
        for (const b of h.body || []) {
            const energy = ((typeof BODYPART_COST === 'object' && BODYPART_COST[b.type]) || 0) + (b.boost ? 20 : 0);
            spent.energy += energy; worth += energy;
            if (b.boost) { spent.boosts[b.boost] = (spent.boosts[b.boost] || 0) + 30; worth += 30 * BOOST_WORTH; }
        }
        if (o.pincer) o.pincer.his = (o.pincer.his || 0) + worth;
        if ((h.body || []).some(b => b.boost)) { (pr.boostLog || (pr.boostLog = [])).push(Game.time); pr.boostedNow++; }
    }
    if (pr.boostLog) pr.boostLog = pr.boostLog.filter(t => Game.time - t <= PROGRESS_WINDOW);
    if (pr.at !== undefined && Game.time - pr.at < PROGRESS_EVERY) return;
    let hits = 0, ramparts = 0;
    for (const st of room.find(FIND_STRUCTURES)) if (st.structureType === STRUCTURE_RAMPART || st.structureType === STRUCTURE_WALL) { hits += st.hits || 0; if (st.structureType === STRUCTURE_RAMPART) ramparts++; }
    const last = pr.samples && pr.samples[pr.samples.length - 1];
    pr.ramparts = ramparts;
    if (last) {
        const decayed = ramparts * DECAY * (Game.time - last[0]), change = last[1] - hits - decayed;
        pr.decayed = (pr.decayed || 0) + decayed;
        if (change > 0) pr.dealt = (pr.dealt || 0) + change;
        else pr.repaired = (pr.repaired || 0) - change;
    }
    pr.samples = (pr.samples || []).concat([[Game.time, hits, pr.inside || 0, pr.any || 0, pr.decayed || 0]]).slice(-PROGRESS_SAMPLES);
    pr.at = Game.time;
    pr.left = wallsLeft(o);
    pr.verdict = verdict(pr);
}
// The walls still to break by the plan (of two fronts the nearer done), as of that plan.
function wallsLeft(o) {
    const left = [o.plan, o.plan && o.plan.second].filter(p => p && p.left !== undefined).map(p => p.left);
    return left.length ? Math.min(...left) : undefined;
}
// Over the last PROGRESS_WINDOW: { verdict, net (walls' hits down a tick beyond their decay), inside (ticks with a squad in),
// any (spare ones counted), boosted (his boosted armed creeps seen), span }.
// (Samples from before 2026-12-28 have neither the decay nor `any`: worked out from the ramparts he has now, and unknown.)
function progressWindow(pr) {
    const samples = (pr && pr.samples) || [];
    const end = samples[samples.length - 1];
    if (!end) return { verdict: 'nothing', net: 0, inside: 0, any: 0, boosted: 0, span: 0 };
    const start = samples.find(x => end[0] - x[0] <= PROGRESS_WINDOW) || end;
    const span = end[0] - start[0];
    const decayed = start[4] !== undefined && end[4] !== undefined ? end[4] - start[4] : (pr.ramparts || 0) * DECAY * span;
    const net = span > 0 ? (start[1] - end[1] - decayed) / span : 0, breaks = net > 0 && (pr.left || 0) <= net * BREAK_WITHIN;
    const any = start[3] !== undefined && end[3] !== undefined ? end[3] - start[3] : undefined;
    // His boosted armed creeps spawned in the window, or one still posted (he keeps it there).
    const boosted = (pr.boostLog || []).length + (pr.boostedNow || 0);
    return { verdict: breaks ? 'breaking' : boosted ? 'draining' : net > 0 ? 'slow' : 'nothing', net, inside: end[2] - start[2], any, boosted, span };
}
function verdict(pr) { return progressWindow(pr).verdict; }
// The body follows his defense profile (makePlan: o.defense). When the profile's class changes, the squads
// already out keep the old body, and the next squad brings the new one: no-progress waits for it and gives it
// a whole window of its own (pr.kind, pr.kindAt: the class whose squad was first in, and when), rather than
// end the order on what the old body did. Held at most BODY_WAIT ticks for a squad that never comes.
const BODY_WAIT = 3000;
function bodyIn(o, pr, inside) {
    const want = o.defense || 'unknown';
    if ((pr.kind || 'unknown') === want) return;
    const ids = new Set(inside.map(c => c.memory.attackSquad));
    if (o.squads.some(q => ids.has(q.id) && (q.defense || 'unknown') === want)) { pr.kind = want; pr.kindAt = Game.time; delete pr.waitSince; }
}
function noProgress(o) {
    const pr = o.progress;
    if (!pr) return false;
    if ((pr.kind || 'unknown') !== (o.defense || 'unknown')) {
        if (pr.waitSince === undefined) pr.waitSince = Game.time;
        if (Game.time - pr.waitSince < BODY_WAIT) return false;
    } else delete pr.waitSince;
    const from = pr.kindAt || 0;
    const w = progressWindow(from ? Object.assign({}, pr, { samples: (pr.samples || []).filter(x => x[0] >= from) }) : pr);
    return w.verdict === 'nothing' && w.span >= PROGRESS_WINDOW - PROGRESS_EVERY && w.inside >= PROGRESS_WINDOW / 2;
}
// ---------------------------------------------------------------- two fronts
// His walls hold and his defenders stand wherever the squad is: two squads at once, on two sides of his base far apart, so
// that his towers and defenders have to choose (the user's idea, 2026-12-28). E23N51: three boosted defenders on the south wall
// outgun any one squad there, and nobody is on the east one.
//   - From when his walls have held for a whole PROGRESS_WINDOW with squads in, spare ones too, for half of it (stuck), if his
//     base has another side to break in by (combat.siege.otherSide) and the shard holds the boosts for the squads still missing.
//   - o.pincer { since, at: the first wall of each front, ours, his, in }: each plan keeps to its half of his outer walls
//     (makePlan, o.plan.second), each squad to its front (q.front; creep.attackQuad.routeOf, choose). A squad for a front as
//     soon as the one there is about to expire (openFront), not timed to his defenders.
//   - Two squads cost twice as much, so they are held to it (tooDear): with FAIR_TRIAL squad-ticks in his room (two squads in
//     for a tick count two) and his walls still not breaking, the order ends unless what he has spent on defenders
//     since is worth PAYS of what we have spent on it, all of the order's creeps counted. In energy, a unit of boost as
//     BOOST_WORTH of it (shard X prices, 2026-12: T3 about 7,000 credits, energy 200). Then weighed again every sample.
const BOOST_WORTH = 35;
const FAIR_TRIAL = 4000;
const PAYS = 0.5;
function spend(o, body) {
    if (!o.pincer) return;
    const cost = body.reduce((n, t) => n + ((typeof BODYPART_COST === 'object' && BODYPART_COST[t]) || 0), 0), need = require('system.guardBoosts').requirements(body);
    o.pincer.ours = (o.pincer.ours || 0) + cost + body.length * 20 + Object.values(need).reduce((n, x) => n + x, 0) * BOOST_WORTH;
}
function stuck(o) {
    const pr = o.progress;
    if (o.phase !== 'assault' || !pr || pr.at !== Game.time || !o.body || !o.body.feasible || !o.plan || o.plan.none || o.plan.size === 1 || o.pincerOff > Game.time) return false;
    const w = progressWindow(pr);
    // (Not known from the old samples whether spare squads were in: a raid is on, so they were.)
    const any = w.any !== undefined ? w.any : o.raid ? w.span : w.inside;
    return w.verdict !== 'breaking' && w.span >= PROGRESS_WINDOW - PROGRESS_EVERY && any >= PROGRESS_WINDOW / 2;
}
const PINCER_AGAIN = 1000;        // ticks before it is looked at again, if it can't be done now
function startPincer(o, v) {
    // For the squads still to come: those boosted already, with life enough left, are paid for.
    const ahead = lead(o), there = o.squads.filter(q => q.done && squadMembers(q.id).length && Math.min(...squadMembers(q.id).map(c => c.ticksToLive || 1500)) > ahead).length;
    const forming = o.squads.find(q => !q.done), need = forming ? remainingNeed(o, forming) : {}, next = boostNeed(o.body);
    for (const r in next) need[r] = (need[r] || 0) + next[r] * Math.max(0, 2 - there - (forming ? 1 : 0));
    const short = empireShort(o, need), first = o.plan.barriers[0], reachable = passable(o.home);
    const closed = (o.closed || []).filter(c => c.until > Game.time).map(c => c.side);
    const other = short || !first ? null : siege.otherSide(v, { x: first[0], y: first[1] }, { body: o.body, passable: (name, side) => !closed.includes(side) && reachable(name) });
    if (!other) {
        o.pincerOff = Game.time + PINCER_AGAIN;
        log(o, 'his walls hold; no second front: ' + (short ? 'not enough ' + short + ' for two squads' : 'no other side to break in by'));
        return false;
    }
    o.pincer = { since: Game.time, at: [[first[0], first[1]], [other.x, other.y]], ours: 0, his: 0, in: 0 };
    o.replan = 1;
    // Of the squads there are, every other one takes the new front.
    o.squads.filter(q => q.done && squadMembers(q.id).length).forEach((q, i) => { q.front = i % 2; });
    log(o, 'his walls hold: two fronts from now on, ' + first[0] + ',' + first[1] + ' and ' + other.x + ',' + other.y);
    return true;
}
function tooDear(o) {
    const p = o.pincer, pr = o.progress;
    if (!p || !pr || p.in < FAIR_TRIAL || (p.his || 0) >= PAYS * (p.ours || 0)) return null;
    // By what the walls did since there are two.
    if (progressWindow(Object.assign({}, pr, { samples: (pr.samples || []).filter(x => x[0] >= p.since) })).verdict === 'breaking') return null;
    return 'two fronts don\'t pay: his walls hold after ' + (Game.time - p.since) + ' ticks of them, ' + short(p.ours) + ' spent (energy and boosts) to his ' + short(p.his || 0);
}
// For the report: what the attack has done so far, and at the window's rate how long the plan's walls take.
function progressReport(o) {
    const pr = o.progress;
    if (!pr) return null;
    const w = progressWindow(pr);
    const left = o.plan && o.plan.barriers && Game.rooms[o.target] ? o.plan.barriers.reduce((n, [x, y]) => {
        const st = Game.rooms[o.target].lookForAt(LOOK_STRUCTURES, x, y).find(t => t.structureType === STRUCTURE_RAMPART || t.structureType === STRUCTURE_WALL);
        return n + (st ? st.hits : 0);
    }, 0) : undefined;
    return { verdict: w.verdict, perTick: Math.round(w.net), dealt: pr.dealt || 0, repaired: pr.repaired || 0, insideTicks: pr.inside || 0,
        planLeft: left, eta: left !== undefined && w.net > 0 ? Math.round(left / w.net) : null,
        hisSpend: pr.spent || { energy: 0, boosts: {} }, hisBoostedSeen: w.boosted };
}

// ---------------------------------------------------------------- the camp
function startCamp(o) {
    o.phase = 'camp';
    o.camp = { since: Game.time, core: o.intel.core };
    if (o.declaims) o.camp.attacks = o.declaims;
    o.status = 'camping';
    // The quads go home to unboost; their job is done.
    for (const c of members(o.target)) if (role(c) === 'quad' && c.memory) c.memory.attackRecall = 1;
    log(o, 'nothing of its left but walls and roads: quads home, campers in');
}
// While in sight in the camp phase: is the room held, and is it secure for a declaimer.
function watchCamp(o, room, v) {
    const camp = o.camp || (o.camp = { since: Game.time });
    const inside = campers(o).filter(c => c.room && c.room.name === o.target);
    if (v.hostiles.length) camp.hostileAt = Game.time;
    if (inside.length) { if (camp.inSince === undefined) camp.inSince = Game.time; }
    else delete camp.inSince;
    const rebuilt = siege.toBreak(v).length;
    if (rebuilt) camp.rebuilt = rebuilt; else delete camp.rebuilt;
    // What is left to loot: his storage, terminal and ruins (creep.attackLooter.stores).
    camp.loot = require('creep.attackLooter').stores(room).reduce((n, s) => n + s.store.getUsedCapacity(), 0);
    camp.lootAt = Game.time;
    o.status = 'camping (' + inside.length + ' in' + (secure(o) ? ', secure' : '') +
        (o.intel.level !== undefined ? ', RCL ' + o.intel.level + ' downgrade ' + o.intel.downgrade : '') + ')';
}
function secure(o) {
    const camp = o.camp;
    if (!camp || camp.inSince === undefined || Game.time - camp.inSince < SECURE_TICKS) return false;
    return camp.hostileAt === undefined || Game.time - camp.hostileAt >= SECURE_TICKS;
}
// creep.attackCamp: a camper beaten in the room (outmatched or badly hurt) is driven out.
function pushedOut(target, name) {
    const o = order(target);
    if (o && o.phase === 'camp') end(o, 'campers driven out (' + name + ')');
}
// creep.attackCamp: a declaimer's attack landed; the next can attack once the block is over.
function attacked(target, blocked) {
    const o = order(target);
    if (!o) return;
    o.intel.blockedUntil = Game.time + (blocked || CLAIM_BLOCK);
    // In the assault (no camp yet): counted on the order, carried into the camp when it starts.
    if (o.camp) o.camp.attacks = (o.camp.attacks || 0) + 1;
    o.declaims = (o.declaims || 0) + 1;
}

// ---------------------------------------------------------------- spawning
function homeSpawns(home) {
    return runtimeCache.spawnsOf(home).length || 1;
}
function travelTicks(o) {
    if (o.travel) return o.travel;
    const route = Game.map.findRoute(o.home, o.target);
    return (Array.isArray(route) ? route.length : 3) * 50 + 50;
}
function lead(o) {
    return Math.ceil(4 / homeSpawns(o.home)) * SPAWN_TICKS + BOOST_TICKS + travelTicks(o) + LEAD_MARGIN;
}
// For the members in spawn slots `slots` (a count: the first that many): a split squad's (combat.siege
// dismantler) front and back pairs differ.
function boostNeed(body, slots = 4) {
    const list = typeof slots === 'number' ? [0, 1, 2, 3].slice(0, slots) : slots;
    const need = {};
    for (const i of list) {
        const one = require('system.guardBoosts').requirements(siege.parts(siege.memberBody(body, i)));
        for (const r in one) need[r] = (need[r] || 0) + one[r];
    }
    return need;
}
// Minerals for the next squad (or what its unboosted members still take), per home; for system.guardBoosts.
function boostNeeds() {
    const out = [];
    for (const o of Object.values(orders())) {
        if (o.phase !== 'assault' || !o.body || !(o.body.ranged || o.body.work || o.body.attack) || !Game.rooms[o.home]) continue;
        const forming = o.squads.find(q => !q.done);
        if (o.paused && !(forming && forming.spawned >= 4)) continue;       // the labs are the home's own again
        const need = forming ? remainingNeed(o, forming) : !blocked(o) ? boostNeed(o.body) : {};
        // Leased for the whole assault, not only once the next squad is due: the labs hold its compounds
        // before its members spawn, and they boost as soon as they are out.
        if (Object.keys(need).length) out.push({ home: o.home, need, lease: true });
    }
    // Strikers at the terminal nodes around a target (system.attackDrain).
    for (const o of Object.values(orders())) {
        const drain = require('system.attackDrain'), need = o.strike && !o.paused && Game.rooms[o.home] ? drain.needs(o) : {};
        if (Object.keys(need).length) out.push({ home: o.home, need, lease: true });
    }
    return out;
}
// What the forming or next squad takes.
function squadNeed(o) {
    if (!o.body) return {};
    const forming = o.squads.find(q => !q.done);
    return forming ? remainingNeed(o, forming) : boostNeed(o.body);
}
// What a forming squad still takes: its members not yet spawned, and the parts not yet boosted.
function remainingNeed(o, q) {
    const out = squadMembers(q.id);
    const missing = Math.max(0, 4 - out.length - (q.lost || 0));
    // Its slots not out yet (the first `missing` of them: a lost one's slot isn't kept).
    const have = new Set(out.map(c => c.memory.attackSlot || 0));
    const need = missing > 0 ? boostNeed(q.body || o.body, [0, 1, 2, 3].filter(i => !have.has(i)).slice(0, missing)) : {};
    for (const c of out) if (!c.memory.guardBoostDone && c.body && c.body.length) {
        const left = require('system.guardBoosts').requirements(c.body);
        for (const r in left) need[r] = (need[r] || 0) + left[r];
    }
    return need;
}
function blocked(o) {
    return o.phase !== 'assault' || !o.plan || o.plan.none || !o.body || !o.body.feasible || safeModeLeft(o) > lead(o);
}
// Is the next squad due: fewer than `want` on the target (or on the way) that don't expire within the lead.
function due(o, want = abreast(o)) {
    if (blocked(o)) return false;
    if (o.pincer) return openFront(o) !== null;
    if (o.raid) return raidDue(o);
    if (outmatched(o)) { o.status = 'waiting for ' + o.resist.count + ' creeps of ' + (o.resist.owners.join(', ') || 'his') + ' to go'; return false; }
    const live = o.squads.filter(q => squadMembers(q.id).length && !outdated(o, q));
    if (o.squads.some(q => !q.done)) return false;
    const ahead = lead(o);
    return live.filter(q => Math.min(...squadMembers(q.id).map(c => c.ticksToLive || 1500)) > ahead).length < want;
}
// Two fronts: the one with no squad that outlives the next one's coming, or null (also while one is forming). Not timed to his
// defenders' expiry (raids): it is their being split that is wanted.
function openFront(o) {
    if (o.squads.some(q => !q.done)) return null;
    const ahead = lead(o), live = o.squads.filter(q => squadMembers(q.id).length && Math.min(...squadMembers(q.id).map(c => c.ticksToLive || 1500)) > ahead);
    const open = [0, 1].filter(f => (f === 0 || (o.plan && o.plan.second)) && !live.some(q => (q.front || 0) === f));
    return open.length ? open[0] : null;
}
// Of `need`, a compound neither the home holds (above the guard quads' reserve) nor the rest of the shard can
// send it (system.xBoost.donors, each keeping its own reserve: donorSpare; on cooldown or not). Only that is
// "dry": in stock elsewhere it is on its way (supply). The order ended as dry with E19N44 at 96 XKHO2 while
// E32N45 alone held 17,800 (2026-12-07).
function empireShort(o, need) {
    const boosts = require('system.guardBoosts'), xBoost = require('system.xBoost');
    const room = Game.rooms[o.home];
    const guard = (Memory.guardBoosts && Memory.guardBoosts.rooms[o.home] && Memory.guardBoosts.rooms[o.home].guardNeed) || {};
    const donors = room ? xBoost.donors(room) : [];
    for (const r in need) {
        let have = boosts.stock(room, r) - (guard[r] || 0);
        for (const d of donors) { if (have >= need[r]) break; have += xBoost.donorSpare(d, r); }
        if (have < need[r]) return r;
    }
    return null;
}
// Every SUPPLY_EVERY ticks in the assault: the home asks the rest of the shard by terminal for SUPPLY_SQUADS
// squads' compounds on top of its reservations (system.xBoost.gather: each donor keeping its own reserve).
// The general mineral queue (market.FindBuyers) sent once per 100 ticks per donor, only from terminal stock
// above 5,000, and stalled behind a queue head that had no terminal.
const SUPPLY_EVERY = 10;
const SUPPLY_SQUADS = 1;          // beyond the reserved (forming or next) squad: two squads' worth in all
function supply(o) {
    if (o.phase !== 'assault' || !o.body || Game.time % SUPPLY_EVERY) return;
    const home = Game.rooms[o.home];
    if (!home || !home.terminal) return;
    const want = boostNeed(o.body);
    for (const r in want) want[r] *= SUPPLY_SQUADS * abreast(o);
    if (require('system.xBoost').gather(home, want, new Set(), ' attack on ' + o.target)) o.supplyAt = Game.time;
}
function stockShort(o, need) {
    const boosts = require('system.guardBoosts');
    const room = Game.rooms[o.home];
    const guard = (Memory.guardBoosts && Memory.guardBoosts.rooms[o.home] && Memory.guardBoosts.rooms[o.home].guardNeed) || {};
    for (const r in need) if (boosts.stock(room, r) - (guard[r] || 0) < need[r]) return r;
    return null;
}
function camperBody(o) { return require('combat.bodies').roomGuard(capacity(o.home)); }
function declaimerBody(o) {
    const pairs = Math.max(1, Math.min(25, Math.floor(capacity(o.home) / 650)));
    return [].concat(Array(pairs).fill(CLAIM), Array(pairs).fill(MOVE));
}
// Campers to send now: CAMPERS in the room or on the way, counting only those that will outlive the trip
// of their replacement.
function camperDue(o) {
    const ahead = camperBody(o).length * 3 + travelTicks(o) + LEAD_MARGIN;
    const holding = campers(o).filter(c => c.pending || c.spawning || (c.ticksToLive || 0) > ahead);
    return holding.length < CAMPERS;
}
// A declaimer to send now: the controller attackable by the time it gets there (CLAIM_BLOCK after the last
// attack), no safe mode, none on its way; and in the camp phase the room secure, in the assault every tower of
// his gone and his controller open (assaultDeclaim).
function declaimerDue(o) {
    if (safeModeLeft(o) > 0 || declaimers(o).length) return false;
    if (o.phase === 'camp' ? !secure(o) : !assaultDeclaim(o)) return false;
    const ahead = declaimerBody(o).length * 3 + travelTicks(o) + LEAD_MARGIN;
    return (o.intel.blockedUntil || 0) - Game.time <= ahead;
}
// Still breaking in, but his controller can be run down already (the user's rule, 2026-12-08): every tower of
// his destroyed (none left at all, not just empty) and a creep can walk to the controller from the border
// without breaking anything (intel.controllerOpen), both as last seen within DECLAIM_FRESH ticks, and no armed
// creep of his seen there for SECURE_TICKS (a declaimer killed counts as one). The quads keep at the rest.
function assaultDeclaim(o) {
    const i = o.intel || {};
    return o.phase === 'assault' && i.towersLeft === 0 && !!i.controllerOpen && i.at !== undefined && Game.time - i.at <= DECLAIM_FRESH &&
        (i.hostileAt === undefined || Game.time - i.hostileAt >= SECURE_TICKS);
}
// Can a creep walk from an exit tile to a tile beside the controller, over what stands (combat.siege.standable:
// every rampart, wall and structure blocks)?
function controllerOpen(v, c) {
    const seen = new Uint8Array(2500), queue = [];
    for (let i = 0; i < 50; i++) for (const [x, y] of [[i, 0], [i, 49], [0, i], [49, i]]) {
        const k = siege.KEY(x, y);
        if (!seen[k] && siege.standable(v, k)) { seen[k] = 1; queue.push(k); }
    }
    for (let n = 0; n < queue.length; n++) {
        const [x, y] = siege.XY(queue[n]);
        if (Math.max(Math.abs(x - c.x), Math.abs(y - c.y)) <= 1) return true;
        for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
            const nx = x + dx, ny = y + dy;
            if (nx < 0 || ny < 0 || nx > 49 || ny > 49) continue;
            const k = siege.KEY(nx, ny);
            if (!seen[k] && siege.standable(v, k)) { seen[k] = 1; queue.push(k); }
        }
    }
    return false;
}
function looterBody(o) {
    const pairs = Math.max(1, Math.min(25, Math.floor(capacity(o.home) / 100)));
    return [].concat(Array(pairs).fill(CARRY), Array(pairs).fill(MOVE));
}
// Looters to send now: the room secure and out of safe mode, loot left (as last seen), and fewer out (with a
// round trip of life left) than carry it home within their lives: each carries 50 a CARRY a round trip
// (twice the walk, and a little to load and unload), as many round trips as its life holds.
function lootersWanted(o) {
    const camp = o.camp;
    if (o.phase !== 'camp' || !camp || !(camp.loot > 0) || !secure(o) || safeModeLeft(o) > 0) return 0;
    const trip = 2 * travelTicks(o) + 20;
    const life = typeof CREEP_LIFE_TIME === 'number' ? CREEP_LIFE_TIME : 1500;
    const trips = Math.max(1, Math.floor((life - looterBody(o).length * 3) / trip));
    const carry = looterBody(o).filter(p => p === CARRY).length * 50;
    return Math.min(LOOTERS, Math.ceil(camp.loot / (carry * trips)));
}
function looterDue(o) {
    const want = lootersWanted(o);
    if (!want) return false;
    const trip = 2 * travelTicks(o) + 20;
    return looters(o).filter(c => c.pending || c.spawning || (c.ticksToLive || 0) > trip).length < want;
}
// The wave a squad's member i spawns in, with n spawns at home.
function waveOf(n) {
    const first = 4 - n * (Math.ceil(4 / n) - 1);
    return i => i < first ? 0 : 1 + Math.floor((i - first) / n);
}
function spawnOrder(home) {
    for (const o of Object.values(orders())) {
        if (o.home !== home) continue;
        if (o.paused || homeTrouble(home)) continue;
        if (capacity(home) < MIN_CAPACITY) { o.status = 'home below RCL7'; continue; }
        if (o.phase === 'camp') {
            const base = { homeRoom: home, destination: o.target };
            if (camperDue(o)) return { body: camperBody(o), memory: Object.assign({ priority: 'attackCamper', attackRole: 'camper' }, base), name: 'ac', order: o };
            if (declaimerDue(o)) return declaimerRequest(o, home);
            if (looterDue(o)) return { body: looterBody(o), memory: Object.assign({ priority: 'attackLooter', attackRole: 'looter' }, base), name: 'al', order: o };
            continue;
        }
        // The terminal nodes around the target: taken down together, then kept down (system.attackDrain).
        const strike = require('system.attackDrain').spawnRequest(o, home);
        if (strike) return strike;
        // A quad member first; with none to spawn now, a declaimer once his towers are gone (declaimerDue).
        const req = squadRequest(o, home);
        if (req) return req;
        if (declaimerDue(o)) return declaimerRequest(o, home);
    }
    return null;
}
function declaimerRequest(o, home) {
    return { body: declaimerBody(o), memory: { priority: 'attackDeclaimer', attackRole: 'declaimer', homeRoom: home, destination: o.target }, name: 'ad', order: o };
}
// The next quad member to spawn for order o, or null (none due, or one waiting: for its wave, its boosts).
function squadRequest(o, home) {
    let q = o.squads.find(s => !s.done);
    if (!q) {
        if (!due(o)) return null;
        const short = stockShort(o, boostNeed(o.body));
        if (short) { o.status = 'waiting for ' + short + (empireShort(o, boostNeed(o.body)) ? '' : ' (on its way from our other rooms)'); return null; }
        // The squad keeps this body: a new plan only changes the next squad's.
        q = { id: 'aq' + (++state().serial).toString(36), created: Game.time, spawned: 0, body: Object.assign({}, o.body), defense: o.defense || 'unknown' };
        if (o.pincer) q.front = openFront(o) || 0;
        else if (o.raid && guardsUntil(o) + RAID_AFTER > Game.time + lead(o) - LEAD_MARGIN) {
            q.early = 1;
            log(o, q.id + ' goes at once: his room is drained (' + Math.round(o.intel.reserve) + ' energy) and none of his defenders is boosted');
        }
        o.squads.push(q);
    }
    if (q.spawned >= 4) return null;
    // In waves that end together: the first takes what doesn't divide among the spawns (4 over 3 spawns:
    // 1, then 3), and each later wave starts once the one before is out. Spawned as they came (three,
    // then the 4th 150 ticks on, for want of a spawn), three members aged out together 150 ticks before
    // the 4th, and the squad fell apart over its last 150 ticks (E17N43, 2026-12-06).
    const wave = waveOf(homeSpawns(home));
    if (squadMembers(q.id).some(c => (c.spawning || c.pending) && wave(c.memory.attackSlot || 0) < wave(q.spawned))) {
        o.status = 'spawning ' + q.id + ' (' + q.spawned + '/4): next wave waits for the first';
        return null;
    }
    // A split squad (dismantler): slots 0-1 the front pair, 2-3 the back (combat.siege.memberBody).
    const sb = siege.memberBody(q.body || o.body, q.spawned);
    const body = siege.parts(sb);
    if (siege.bodyCost(sb) > capacity(home)) { o.status = 'body over the spawn energy'; return null; }
    // Spawned only once every compound it takes is in its lab here (with the energy to apply it), on top of
    // what members already out of the spawn still take: its life starts when it can boost at once.
    const notReady = require('system.guardBoosts').labsReady(home, body);
    if (notReady) { o.status = 'spawning ' + q.id + ' (' + q.spawned + '/4): waiting for ' + notReady + ' in its lab'; return null; }
    const memory = { priority: 'attackQuad', homeRoom: home, destination: o.target, attackSquad: q.id,
        attackSlot: q.spawned, guardSlot: q.spawned, guardPhase: 'boosting' };
    return { body, memory, name: 'aq', order: o, squad: q };
}
// Rooms running an attack order (any phase), once a tick: exempt from CPU shedding (creep.registry.tierOf).
let homesTick = -1, homesSet = new Set();
function homes() {
    if (homesTick !== Game.time) {
        homesTick = Game.time;
        homesSet = new Set(Object.values((Memory.attackQuads && Memory.attackQuads.orders) || {}).map(o => o.home));
    }
    return homesSet;
}
// Is home spawning an attack squad now (its operator speeds the spawns up: creep.baseOp OPERATE_SPAWN)?
function spawningFrom(home) {
    return Object.values(orders()).some(o => o.home === home && o.phase === 'assault' && !o.paused && o.squads.some(q => !q.done && q.spawned < 4));
}
function spawned(req) {
    if (req.body) spend(req.order, req.body);
    if (req.strike) require('system.attackDrain').spawned(req);
    if (req.squad) {
        req.squad.spawned++;
        req.order.status = 'spawning ' + req.squad.id + ' (' + req.squad.spawned + '/4)';
    } else req.order.status = 'spawning a ' + req.memory.attackRole;
}

// ---------------------------------------------------------------- is the home safe
// An attack takes a home's energy, boosts, labs and spawns: none of it while the home needs them itself. Why it does, or null:
//   - under attack, or a player was well inside it within CALM ticks. Off Memory.roomsUnderAttack twenty quiet ticks after each
//     wave, W1N9 (shardX, 2026-12-30) sent a T3 squad to W9N8 between two of Atanner's, with 930 energy left in its storage;
//   - under PAUSE_ENERGY stored (paused, until it has RESUME_ENERGY again);
//   - cut off: its terminal reaches none of our other rooms' (Game.map.hasTerminalConnection), save those sharing a side.
// While it lasts (o.paused { since, why }, every order from there, camps too) nothing is spawned for the order, no boosts are
// gathered and its labs are given back. Squads out go on. One still spawning is recalled after PAUSE_RECALL ticks: its members
// unboost and recycle at home. An order opened by itself (o.auto) with nobody out any more ends after PAUSE_MAX.
const CALM = 1400;
const PAUSE_ENERGY = 60000, RESUME_ENERGY = 100000;
const PAUSE_RECALL = 100, PAUSE_MAX = 3000;
const TROUBLE_TTL = 10;
const troubles = Object.create(null);         // heap: home -> { t, why }
function cutOff(name) {
    const room = Game.rooms[name];
    if (!room || !room.terminal || typeof Game.map.hasTerminalConnection !== 'function') return false;
    const { x, y } = require('system.expansion').parse(name), bait = require('system.bait');
    const others = Object.values(Game.rooms).filter(r => r.name !== name && r.controller && r.controller.my && r.terminal && r.terminal.my !== false && !bait.isBait(r.name))
        .filter(r => { const p = require('system.expansion').parse(r.name); return Math.abs(p.x - x) + Math.abs(p.y - y) > 1; });
    return others.length > 0 && !others.some(r => Game.map.hasTerminalConnection(name, r.name));
}
function homeTrouble(name, paused = false) {
    const id = name + (paused ? '+' : ''), hit = troubles[id];
    if ((Memory.roomsUnderAttack || []).includes(name)) return 'under attack';
    if (hit && Game.time >= hit.t && Game.time - hit.t < TROUBLE_TTL) return hit.why;
    const room = Game.rooms[name], watch = Memory.defenseWatch && Memory.defenseWatch[name], stored = s => (s && s.store && s.store[RESOURCE_ENERGY]) || 0;
    let why = null;
    if (watch && watch.deep && Game.time - watch.last < CALM) why = 'attacked ' + (Game.time - watch.last) + ' ticks ago';
    else if (room && room.storage && stored(room.storage) + stored(room.terminal) < (paused ? RESUME_ENERGY : PAUSE_ENERGY)) why = 'short of energy (' + short(stored(room.storage) + stored(room.terminal)) + ')';
    else if (cutOff(name)) why = 'cut off from our other terminals';
    troubles[id] = { t: Game.time, why };
    return why;
}
// Every tick. False: the order ended.
function watchHome(o) {
    const why = homeTrouble(o.home, !!o.paused);
    if (!why) {
        if (o.paused) { log(o, o.home + ' is safe again; the attack goes on'); delete o.paused; o.replan = 1; }
        return true;
    }
    if (!o.paused) { o.paused = { since: Game.time, why }; log(o, 'paused: ' + o.home + ' is ' + why); }
    o.paused.why = why;
    o.status = 'paused: ' + o.home + ' is ' + why;
    delete o.dryAt;
    if (Game.time - o.paused.since >= PAUSE_RECALL) for (const q of o.squads) {
        if (q.done || q.spawned >= 4) continue;
        for (const c of squadMembers(q.id)) if (c.memory) c.memory.attackRecall = 1;
        q.recalled = 1;
        log(o, q.id + ' was still spawning: its ' + squadMembers(q.id).length + ' members are recalled');
    }
    o.squads = o.squads.filter(q => !q.recalled);
    const out = members(o.target).some(c => c.memory && !c.memory.attackRecall);
    if (o.auto && !out && Game.time - o.paused.since >= PAUSE_MAX) { end(o, o.home + ' is not safe: ' + why, true); return false; }
    return true;
}

// ---------------------------------------------------------------- upkeep
function run() {
    state();
    for (const o of Object.values(orders())) {
        if (!o.phase) o.phase = 'assault';
        if (o.lost === undefined) o.lost = 0;
        if (!countLosses(o)) continue;
        if (!watchHome(o)) continue;
        const inside = o.phase === 'assault' ? members(o.target).filter(c => role(c) === 'quad' && c.room && c.room.name === o.target && !c.spawning) : [];
        if (inside.length) {
            const pr = o.progress || (o.progress = { since: Game.time });
            // Spare squads don't count: the attack itself is paused (no-progress would end it on them).
            pr.any = (pr.any || 0) + 1;
            if (o.pincer) o.pincer.in += new Set(inside.map(c => c.memory.attackSquad)).size;
            if (inside.some(c => !(o.squads.find(q => q.id === c.memory.attackSquad) || {}).spare)) pr.inside = (pr.inside || 0) + 1;
            bodyIn(o, pr, inside);
            // How he defends (combat.defenseProfile): watched only while a quad is in his room.
            const room = Game.rooms[o.target];
            const owner = room && room.controller && room.controller.owner && room.controller.owner.username;
            if (owner) require('combat.defenseProfile').observe(room, owner, inside);
        }
        look(o);
        if (!order(o.target)) continue;
        if (o.phase === 'assault') armSquads(o);
        if (!o.paused) supply(o);
        const dear = o.phase === 'assault' && tooDear(o);
        if (dear) { end(o, dear); state().done[0].held = 1; continue; }
        if (o.phase === 'assault' && !o.pincer && noProgress(o)) { end(o, 'no progress (' + PROGRESS_WINDOW + ' ticks with squads in: no wall damage, none of his boosts spent)'); continue; }
        for (const q of o.squads) {
            const out = squadMembers(q.id);
            // A member counted as spawned that never came (its order failed when the tick resolved):
            // count it again as missing, so it is ordered again.
            if (!q.done && q.spawned > out.length + (q.lost || 0)) q.spawned = out.length + (q.lost || 0);
            if (q.spawned >= 4 && out.length >= 4 && out.every(c => c.memory.guardBoostDone)) q.done = 1;
            // A squad that lost members before forming up goes with what it has once spawning is over.
            if (q.spawned >= 4 && !out.some(c => c.spawning || !c.memory.guardBoostDone) && Game.time - q.created > 400) q.done = 1;
            // The rest never came (the home stopped spawning for it): go with three, rather than let the
            // boosted ones wait out their lives at home.
            if (q.spawned < 4 && Game.time - q.created > FORMING_TIMEOUT && out.filter(c => !c.spawning).length >= 3) q.spawned = 4;
        }
        // Squads with nobody left (spawning counts as somebody) are forgotten.
        o.squads = o.squads.filter(q => squadMembers(q.id).length || Game.time - q.created < 50 || (q.spawned < 4 && !q.done && Game.time - q.created < 1500));
        // Boosts dry: what the forming squad still takes (or the next one, when it is due) is neither in the
        // home's stock nor to be had from our other rooms on the shard (empireShort), for BOOSTS_DRY ticks, with
        // no boosted quad out. Members waiting at home are recalled (they unboost what they have).
        if (o.phase === 'assault' && !o.paused) {
            const forming = o.squads.find(q => !q.done);
            // (Of the first squad: short of a second one only, the order goes on with one.)
            const short = forming ? empireShort(o, remainingNeed(o, forming)) : due(o, 1) ? empireShort(o, boostNeed(o.body)) : null;
            if (!short) delete o.dryAt;
            else if (o.dryAt === undefined) { o.dryAt = Game.time; o.dryOf = short; }
            const out = members(o.target).some(c => role(c) === 'quad' && c.memory.guardBoostDone && c.room && c.room.name !== o.home);
            if (o.dryAt !== undefined && Game.time - o.dryAt >= BOOSTS_DRY && !out) end(o, 'boosts dry (no ' + (short || o.dryOf) + ' for the next quad)', true);
        }
    }
}
// attackQuads(): a line or two an order, then the orders that ended.
const PARTS = [['tough', 'TOUGH'], ['work', 'WORK'], ['attack', 'ATTACK'], ['ranged', 'RANGED'], ['heal', 'HEAL'], ['move', 'MOVE']];
function bodyText(b) { return PARTS.filter(([k]) => b[k] > 0).map(([k, name]) => b[k] + ' ' + name).join(' '); }
function squadText(b) {
    if (!b) return 'none yet';
    return b.back ? '2x (' + bodyText(b) + ') + 2x (' + bodyText(b.back) + ')' : '4x (' + bodyText(b) + ')';
}
function short(n) { const a = Math.abs(n); return a >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : a >= 1e3 ? Math.round(n / 1e3) + 'k' : String(Math.round(n)); }
function summary() {
    const s = state(), lines = [];
    const list = Object.values(orders());
    lines.push('Attack orders: ' + (list.length || 'none') + (list.length ? "  (attackQuads('" + list[0].target + "') for everything on one)" : ''));
    for (const o of list) {
        lines.push('  ' + o.home + ' -> ' + o.target + (o.intel && o.intel.owner ? ' (' + o.intel.owner + ')' : '') + ', ' + (Game.time - o.since) + ' ticks: ' +
            (o.phase === 'camp' ? '' : (o.pincer ? 'two fronts, ' : '') + (o.raid ? 'raids, ' : 'assault, ')) + o.status + '; lost ' + (o.lost || 0));
        if (o.phase === 'camp') continue;
        const pr = o.progress && progressWindow(o.progress);
        lines.push('      body ' + squadText(o.body) + (pr ? '; walls ' + (pr.net > 0 ? 'down ' + short(pr.net) + ' a tick' : 'holding') + ', ' + short(o.progress.dealt || 0) + ' dealt' : ''));
        if (o.pincer) lines.push('      fronts at ' + o.pincer.at.map(a => a.join(',')).join(' and ') + ' for ' + (Game.time - o.pincer.since) + ' ticks: ' + short(o.pincer.ours || 0) + ' spent to his ' + short(o.pincer.his || 0) + ' (energy and boosts)');
        const drain = require('system.attackDrain').describe(o);
        if (drain) lines.push('      ' + drain);
        for (const q of o.squads) {
            const out = squadMembers(q.id), lives = out.map(c => c.ticksToLive).filter(n => n > 0);
            lines.push('      ' + q.id + ': ' + (q.done ? q.phase || 'ready' : 'forming ' + q.spawned + '/4') + (q.spare ? ' (spare)' : '') + (o.pincer ? ', front ' + ((q.front || 0) + 1) : '') + ', ' + out.length + ' alive' +
                (lives.length ? ', ' + Math.min(...lives) + ' ticks left' : '') + (q.wall ? ', on ' + q.wall : ''));
        }
    }
    if (s.done.length) lines.push('Ended:');
    for (const d of s.done.slice(0, SUMMARY_DONE)) lines.push('  ' + d.home + ' -> ' + d.target + ', ' + (Game.time - d.at) + ' ticks ago after ' + (d.at - d.since) + ': ' + d.result + '; lost ' + d.lost);
    if (s.done.length > SUMMARY_DONE) lines.push('  ... and ' + (s.done.length - SUMMARY_DONE) + ' before');
    return lines.join('\n');
}
const SUMMARY_DONE = 8;
// attackQuads(target): everything on one order (or all).
function report(target) {
    const s = state();
    return {
        orders: Object.values(orders()).filter(o => !target || o.target === target).map(o => ({
            target: o.target, home: o.home, phase: o.phase, status: o.status, since: o.since, lost: o.lost || 0, progress: progressReport(o),
            defense: o.intel.owner ? require('combat.defenseProfile').classify(o.intel.owner) : undefined,
            paused: o.paused, pincer: o.pincer, raid: o.raid, guardsUntil: o.raid ? guardsUntil(o) : undefined, resist: o.resist, beaten: o.beaten || 0, observer: o.observer, safeModeLeft: safeModeLeft(o), intel: o.intel, body: o.body, lead: lead(o), travel: o.travel,
            plan: o.phase === 'assault' && o.plan && !o.plan.none ? { side: o.plan.side, staging: o.plan.staging, goal: o.plan.goal, size: o.plan.size,
                ticks: o.plan.ticks, barriers: o.plan.barriers.map(b => b[0] + ',' + b[1] + (b[2] ? ' hop' : '')),
                fallback: o.plan.fallback ? { side: o.plan.fallback.side, staging: o.plan.fallback.staging, barriers: o.plan.fallback.barriers.map(b => b[0] + ',' + b[1] + (b[2] ? ' hop' : '')) } : null } : o.plan,
            squads: o.squads.map(q => ({ id: q.id, phase: q.phase, spare: !!q.spare, route: q.route ? 'fallback ' + q.route : 'ideal', spawned: q.spawned, done: !!q.done, lost: q.lost || 0,
                members: squadMembers(q.id).map(c => ({ name: c.name, room: c.room && c.room.name, hits: c.hits, ttl: c.ticksToLive })) })),
            camp: o.camp && Object.assign({}, o.camp, { secure: secure(o), looters: looters(o).length, lootersWanted: lootersWanted(o),
                campers: campers(o).map(c => ({ name: c.name, room: c.room && c.room.name, hits: c.hits, ttl: c.ticksToLive })),
                declaimers: declaimers(o).map(c => ({ name: c.name, room: c.room && c.room.name, ttl: c.ticksToLive })) }),
        })),
        done: s.done.filter(d => !target || d.target === target),
        scavengers: Memory.scavengers,
    };
}

module.exports = { movable, handOver, homeTrouble, cutOff, watchHome, CALM, PAUSE_ENERGY, RESUME_ENERGY, PAUSE_RECALL, PAUSE_MAX, stuck, startPincer, tooDear, openFront, FAIR_TRIAL, PAYS, BREAK_WITHIN, summary, armSquads, watchScavengers, raiding, raidDue, drained, watchDrained, DRAINED_ENERGY, startRaids, watchGuards, guardsUntil, abreast, outdated, watchDefense, resisted, watchResistance, giveWay, outmatched, quietFor, state, orders, order, command, stop, end, run, spawningFrom, homes, remainingNeed, look, makePlan, shift, closeSide, spawnOrder, spawned, boostNeeds,
    observeRequest, squadMembers, members, campers, declaimers, looters, looterDue, lootersWanted, looterBody, travelTicks, lead, blocked, due, waveOf, liftAvoid, defended, secure, camperDue, declaimerDue, assaultDeclaim, controllerOpen, declaimerRequest, squadRequest, pushedOut, attacked,
    nukeIn, nukeSoon, noteNukes, NUKE_CLEAR, squadNeed, safeModeLeft, report, countLosses, empireShort, supply, SUPPLY_EVERY, startCamp, watchProgress, progressWindow, progressReport, noProgress, bodyIn, BODY_WAIT, PROGRESS_WINDOW, PROGRESS_EVERY };
