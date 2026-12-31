// system.autoAttack — opens attack orders by itself, on shardX only: runs attack(home, target)
// (system.attackQuads.command) on a room of a player on PLAYERS, when
//   - home is RCL8 (not a decoy, retiring, or under attack) and runs no attack order, but for one waiting out his safe mode
//     (waiting: SAFE_WAIT ticks of it left or more). Beside that one only rooms below RCL8 are attacked (the user's rule, 2026-12-31).
//   - home holds a whole squad's T3 boosts and a little over (STOCK), above its guard quads' reserve, or can be sent them,
//   - the target is owned (never just reserved), seen so within FRESH ticks (Memory.badRooms), and nobody attacks it,
//   - a squad walks there within MAX_TRAVEL ticks (travel), WEAK_TRAVEL to a room below RCL8 (W11N11 is 500 from W1N9 at best).
// Every CHECK_EVERY ticks, one order at most, of all ready homes and targets: rooms below RCL8 first (weak: few or no towers,
// thin walls, a room still being built up; the user's rule, 2026-12-30), of those the highest level (2026-12-31: it is RCL8 soonest),
// then one a home without an attack can take, then the shortest walk. The order then runs
// like any other: attackQuads() shows it, attackStop() ends it.
// An order opened here on an RCL8 room gives way to a weak one its home reaches (giveWay) as soon as there is one, however the
// attack is going (the user's rule, 2026-12-31): its squads go over to the new target, those with too little life left come home. That goes for a home that isn't
// safe too (system.attackQuads.homeTrouble), with a squad out already: it costs the home nothing. W1N9 worked on W9N8's 130M of
// walls while W4N9, RCL5 without a tower or a wall, was built up beside it.
//
// Attacked again (again): at once where the last order ended for a reason of our own (the home not safe, out of boosts, called off
// for another target), and where the room is another one since: claimed again after it was lost, somebody else's, or at a lower
// level. Otherwise, his defence having held, after RETRY_AFTER ticks (RETRY_WEAK a weak one, RETRY_HELD if two squads got
// nowhere). One stopped from the console (attackStop: Memory.attackQuads.held) not until attack() is run on it by hand, or it
// was seen unclaimed.
// The home's stock counts with what our other rooms can send it (they do once the order is open), and a weak target takes less
// to start on: energy (ENERGY_WEAK) and boosts (weakWanted). W1N9 (2026-12-31) stood idle at 147,900 of 150,000 energy and 1,823 of 2,100 XLHO2, with
// the rest to spare in five other rooms, while W4N9 and W11N11, three and ten rooms off, were being built up.
// An order opened here (order.auto) is ended when its room turns out to be somebody else's by now, or when no squad
// has been in and none could be sent for STUCK ticks (no way in, no body that holds, safe mode): it would keep its
// home from every other target.
//
// Finding them: the regular observer sweep is two rooms wide. On a tick it leaves idle (system.observers: SCAN_AT), an
// RCL8 room's observer looks at the claimable rooms within RANGE in turn, nearest first; listed players' rooms last
// seen over REFRESH ticks ago come first, then the rooms attacked before and unclaimed since (every AGAIN ticks each: who was
// cleared out may come back). The look is on the tick before system.badRooms.update, which records it.
//
// Memory.settings.autoAttack = false switches it off. Console: autoAttack().
const attack = require('system.attackQuads');
const badRooms = require('system.badRooms');
const expansion = require('system.expansion');
const governor = require('runtime.cpuGovernor');

const SHARD = 'shardX';
// ('Atanner' was given as 'Attaner'; no such account exists, and W11N11, attacked from W1N9, is Atanner's.)
const PLAYERS = new Set(['Totalschaden', 'Harabi', 'Drak', 'slowmotionghost', 'DasBrain', 'MadDokMike', 'Trepidimous', 'Kalgen',
    'TheLastPiece', 'Atanner', 'Sneaky_Polar_Bear'].map(n => n.toLowerCase()));

const CHECK_EVERY = 50;
const MAX_TRAVEL = 500;
const WEAK_TRAVEL = 700;          // (the user's number, 2026-12-31)
const reachOf = t => (t.weak ? WEAK_TRAVEL : MAX_TRAVEL);
const RANGE = 10;                 // rooms: what MAX_TRAVEL ticks can cross, and an observer's range
const FRESH = 5000;
const REFRESH = 2000;
const RETRY_AFTER = 5000;
const RETRY_WEAK = 1500;
const RETRY_HELD = 50000;         // ...this long if two squads at once got nowhere (system.attackQuads.tooDear)
const STUCK = 1500;
const CALM = attack.CALM;         // ticks since a player was last in the home (defense.watch keeps it 1,500)
const ENERGY_MIN = 150000;
const ENERGY_WEAK = attack.RESUME_ENERGY;      // ...for a weak target: what a paused attack goes on at
const AGAIN = 1000;
const SAFE_WAIT = 3000;
const TRAVEL_TTL = 5000;
const SEARCHES = 2;               // path searches a check
const OPS_PER_ROOM = 2500;
const SCAN_AT = 9;                // of every 20 ticks

// The plan (and so the body) is only made once the order is open, so: the most one squad of any body takes of each
// compound against a towered room (combat.siege.composition, planned damage 3,000 up: tough 2,640, ranged 2,880,
// move 1,200, heal 1,800, dismantle 1,680), and a little over. 3,000 is also what a room keeps when it gives to the
// others (system.xBoost.DONOR_KEEP), so one attack's supply never takes another home below this.
function stockWanted(owner) {
    // Against a player who lives off what dismantling drops, squads carry ATTACK for WORK (combat.scavenge).
    const breach = require('combat.scavenge').known(owner) ? RESOURCE_CATALYZED_UTRIUM_ACID : RESOURCE_CATALYZED_ZYNTHIUM_ACID;
    return {
        [RESOURCE_CATALYZED_GHODIUM_ALKALIDE]: 3000,
        [RESOURCE_CATALYZED_KEANIUM_ALKALIDE]: 3000,
        [RESOURCE_CATALYZED_ZYNTHIUM_ALKALIDE]: 1400,
        [RESOURCE_CATALYZED_LEMERGIUM_ALKALIDE]: 2100,
        [breach]: 2000,
    };
}

// ...and against a room below RCL8 (the user's rule, 2026-12-31): what the squad sent there takes, planned against the towers its
// level allows and WEAK_GUARDS a tick of defenders, never more of anything than above. RCL5: about a third of the tough and
// heal boosts.
const TOWERS_AT = [0, 0, 0, 1, 1, 2, 2, 3];
const WEAK_GUARDS = 1000;
function weakWanted(owner, level) {
    const siege = require('combat.siege'), profile = require('combat.defenseProfile').planFor(owner), full = stockWanted(owner), out = {};
    const kind = profile ? (profile.class === 'heavy' ? 'dismantle' : profile.kind) : undefined;
    const body = siege.arm(siege.composition(600 * (TOWERS_AT[level] || 0) + WEAK_GUARDS, 12900, kind), require('combat.scavenge').known(owner));
    const parts = siege.squadParts(body), of = { [RESOURCE_CATALYZED_GHODIUM_ALKALIDE]: parts.tough, [RESOURCE_CATALYZED_KEANIUM_ALKALIDE]: parts.ranged,
        [RESOURCE_CATALYZED_ZYNTHIUM_ALKALIDE]: parts.move, [RESOURCE_CATALYZED_LEMERGIUM_ALKALIDE]: parts.heal };
    for (const res in full) { const n = 30 * (of[res] !== undefined ? of[res] : parts.work + parts.attack); if (n > 0) out[res] = Math.min(full[res], n); }
    return out;
}

function enabled() {
    if (!Game.shard || Game.shard.name !== SHARD) return false;
    return !(Memory.settings && Memory.settings.autoAttack === false);
}
function listed(owner) {
    return !!owner && PLAYERS.has(owner.toLowerCase()) && !(Memory.whiteList || []).includes(owner);
}
function hasObserver(name) { return !!(Memory.observerList && Memory.observerList[name] && Memory.observerList[name].length); }

// ---------------------------------------------------------------- homes
function rcl8(room) {
    return !!(room && room.controller && room.controller.my && room.controller.level >= 8 &&
        !require('system.bait').isBait(room.name) && !require('system.retire').retiring(room.name));
}
function homes() { return Object.keys(Game.rooms).filter(name => rcl8(Game.rooms[name])); }
// An order with nothing to do for long: his room is in safe mode, and none of its creeps is still on its way there.
function waiting(o) {
    return o.phase === 'assault' && attack.safeModeLeft(o) >= SAFE_WAIT && !attack.members(o.target).some(c => c.memory && !c.memory.attackRecall);
}
function weakOnly(name) { return Object.values(attack.orders()).some(o => o.home === name && waiting(o)); }
function energyOf(name) {
    const room = Game.rooms[name], stored = s => (s && s.store && s.store[RESOURCE_ENERGY]) || 0;
    return room && room.storage ? stored(room.storage) + stored(room.terminal) : Infinity;
}
// Why this home starts no attack now, whoever the target; null: it can.
function busy(name, ignore) {
    if (Object.values(attack.orders()).some(o => o.home === name && o !== ignore && !waiting(o))) return 'running an attack';
    if ((Memory.roomsUnderAttack || []).includes(name)) return 'under attack';
    // Attacked a while ago, they come back, and it needs what it has: W1N9 opened one 460 ticks after Atanner's first wave, with
    // 115,000 energy, sent four T3 creeps off and had 33,000 left halfway through the second (2026-12-30).
    const watch = Memory.defenseWatch && Memory.defenseWatch[name];
    if (watch && watch.deep && Game.time - watch.last < CALM) return 'attacked ' + (Game.time - watch.last) + ' ticks ago';
    if (energyOf(name) < ENERGY_WEAK) return 'short of energy';
    if (attack.cutOff(name)) return 'cut off from our other terminals';
    return null;
}
// The first compound the home is short of against this player, with what our other rooms can send it (system.xBoost.donorSpare):
// { res, have, want }, or null.
function short(name, owner, level = 8) {
    const boosts = require('system.guardBoosts');
    const guard = (boosts.roomState(name) || {}).guardNeed || {};
    const want = level < 8 ? weakWanted(owner, level) : stockWanted(owner), xBoost = require('system.xBoost'), home = Game.rooms[name];
    const donors = home && home.terminal && !attack.cutOff(name) ? xBoost.donors(home) : [];
    for (const res in want) {
        let have = boosts.stock(home, res) - (guard[res] || 0);
        for (const d of donors) { if (have >= want[res]) break; have += xBoost.donorSpare(d, res); }
        if (have < want[res]) return { res, have, want: want[res] };
    }
    return null;
}

// ---------------------------------------------------------------- targets
// Does the last order on this room keep it from being attacked now? The game's results since go by `done`, the last first.
function resting(name, owner, level) {
    const d = attack.state().done.find(x => x.target === name);
    if (!d || d.ours || d.result === 'declaimed' || d.result === 'the room is not claimed') return false;
    if ((d.owner && d.owner !== owner) || (d.level && level < d.level)) return false;       // not the room it was
    return Game.time - d.at < (d.held ? RETRY_HELD : level < 8 ? RETRY_WEAK : RETRY_AFTER);
}
// Rooms of listed players that may be attacked now: [{ name, owner, level, weak }].
function targets() {
    const state = attack.state(), held = state.held || {}, out = [];
    // Stopped by hand, and seen unclaimed since (system.badRooms drops those): whoever moves in there is a new matter.
    for (const name in held) if (!(Memory.badRooms || {})[name]) delete held[name];
    for (const name in Memory.badRooms || {}) {
        const { o: owner, t, l: level = 8 } = Memory.badRooms[name], weak = level < 8;
        if (!listed(owner) || Game.time - t > FRESH || attack.order(name) || held[name] !== undefined) continue;
        if (resting(name, owner, level)) continue;
        if (!require('room.status').open(name)) continue;
        out.push({ name, owner, level, weak });
    }
    return out;
}
function linear(a, b) { return Game.map.getRoomLinearDistance(a, b); }

// Ticks a squad walks from home into the target, at most WEAK_TRAVEL (Infinity: further, or no way), by the route its
// creeps take (Traveler: round claimed rooms). A quad's boosted MOVE carries it at full speed on plains, and takes 5
// ticks a swamp tile. undefined: not worked out yet, and no search left this check. Kept in heap, worked out again
// after TRAVEL_TTL.
let trips = Object.create(null);
let searches = 0;
function travel(home, target) {
    const key = home + '>' + target, known = trips[key];
    if (known && Game.time - known.t < TRAVEL_TTL) return known.ticks;
    if (searches <= 0 || !governor.allows('planning')) return known ? known.ticks : undefined;
    searches--;
    const ticks = search(home, target);
    trips[key] = { t: Game.time, ticks };
    return ticks;
}
function search(home, target) {
    const { Traveler } = require('traveler');
    const spawn = Object.values(Game.spawns).find(s => s.room.name === home);
    if (!spawn || !require('system.reachability').reachable(home, target)) return Infinity;
    const route = Traveler.findRoute(home, target);
    if (!route) return Infinity;
    return walk(spawn.pos, { pos: new RoomPosition(25, 25, target), range: 24 }, route, WEAK_TRAVEL);
}
// Ticks a creep at full speed on plains walks to `goal` over the rooms of `route`; Infinity: more than `most`, or no way.
// (Also system.attackDrain.)
function walk(from, goal, route, most) {
    const { Traveler } = require('traveler');
    const rooms = Object.keys(route).length;
    const path = PathFinder.search(from, goal, {
        plainCost: 1, swampCost: 5, maxCost: most, maxRooms: Math.min(64, rooms), maxOps: OPS_PER_ROOM * rooms,
        roomCallback: name => {
            if (!route[name]) return false;
            return Game.rooms[name] ? Traveler.getStructureMatrix(Game.rooms[name]) : undefined;
        },
    });
    return path.incomplete || path.cost > most ? Infinity : path.cost;
}

// ---------------------------------------------------------------- every tick
// An error here must not stop the tick (the phases after this one run the towers, spawns and creeps).
function run() {
    if (!enabled()) return;
    try {
        upkeep();
        if (Game.time % CHECK_EVERY === 0) check();
    } catch (e) {
        Memory.autoAttackError = { t: Game.time, stack: String((e && e.stack) || e).slice(0, 600) };
        console.log('[autoAttack] ' + Memory.autoAttackError.stack);
    }
}
// The order of this home that is to make way for a weak target, or undefined.
function giveWay(home) {
    const list = Object.values(attack.orders()).filter(o => o.home === home && !waiting(o)), o = list[0];
    return list.length === 1 && o.auto && o.phase === 'assault' && o.intel && o.intel.level >= 8 ? o : undefined;
}
function check() {
    searches = SEARCHES;
    const list = targets();
    // The rooms below RCL8 first, by themselves: the walks to the others needn't be worked out before one of them is attacked (two
    // a check, all over again after every restart: W1N9 waited hundreds of ticks for them with W11N11 to be had).
    for (const weak of [true, false]) {
        const r = pick(list.filter(t => t.weak === weak));
        if (r.untimed) return null;          // the rest is timed at the next checks: the nearest one goes first
        if (r.best) return open(r.best);
    }
    return null;
}
// The best of these targets for a home that is ready: { best, untimed: a walk not worked out yet }. (Of rooms below RCL8 the
// highest level; an RCL8 one is as good as another.)
function better(a, b) {
    if (a.level !== b.level) return a.level > b.level;
    return !a.old !== !b.old ? !a.old : a.ticks < b.ticks;
}
function pick(list) {
    const watchers = homes().filter(hasObserver);
    let best = null, untimed = false;
    if (list.length) for (const home of homes()) {
        const only = weakOnly(home), old = giveWay(home), squads = old ? attack.movable(old).length : 0;
        if (busy(home, old) && !squads) continue;
        const near = list.filter(t => linear(home, t.name) <= RANGE && (!(old || only) || t.weak)).sort((a, b) => linear(home, a.name) - linear(home, b.name));
        for (const t of near) {
            // The order plans on an observer's look: without one in range it would only wait.
            if (!watchers.some(w => linear(w, t.name) <= RANGE) || (!squads && ((!t.weak && energyOf(home) < ENERGY_MIN) || short(home, t.owner, t.level)))) continue;
            const ticks = travel(home, t.name);
            if (ticks === undefined) { untimed = true; continue; }
            const found = { home, target: t.name, owner: t.owner, ticks, level: t.level, old };
            if (ticks <= reachOf(t) && (!best || better(found, best))) best = found;
        }
    }
    return { best, untimed };
}
function open(best) {
    const result = attack.command(best.home, best.target);
    const o = attack.order(best.target);
    if (!o) { console.log('[autoAttack] ' + result); return null; }
    o.auto = 1;
    if (best.old) {
        const n = attack.handOver(best.old, o);
        attack.end(best.old, 'gives way to ' + best.target + ' (RCL' + best.level + ')' + (n ? '; ' + n + ' squads go there' : ''), true);
    }
    console.log('[autoAttack] ' + best.home + ' -> ' + best.target + ' (' + best.owner + '), ' + best.ticks + ' ticks away');
    return best;
}
function upkeep() {
    for (const o of Object.values(attack.orders())) {
        if (!o.auto) continue;
        const owner = o.intel && o.intel.owner;
        if (owner && !listed(owner)) { attack.end(o, 'now a room of ' + owner + ', not on the auto attack list'); continue; }
        const started = o.phase !== 'assault' || (o.progress && o.progress.inside) || attack.members(o.target).length;
        if (started || !attack.blocked(o)) { delete o.stuckAt; continue; }
        if (o.stuckAt === undefined) o.stuckAt = Game.time;
        else if (Game.time - o.stuckAt >= STUCK) attack.end(o, 'no squad could be sent for ' + STUCK + ' ticks (' + o.status + ')');
    }
}

// ---------------------------------------------------------------- finding them
const areas = Object.create(null);   // home -> the claimable rooms within RANGE, nearest first
function area(home) {
    return areas[home] || (areas[home] = expansion.around(home, RANGE).filter(name => !expansion.unclaimable(name))
        .sort((a, b) => linear(home, a) - linear(home, b)));
}
// For system.observers: the room this home's observer looks at on its scan tick, if any.
function observeRequest(home) {
    if (!enabled() || Game.time % 20 !== SCAN_AT || !rcl8(Game.rooms[home])) return undefined;
    const bad = Memory.badRooms || {};
    let stale;
    for (const name in bad) {
        // (Those whose level isn't known yet first, the nearest of them.)
        if (!listed(bad[name].o) || (bad[name].l !== undefined && Game.time - bad[name].t < REFRESH) || Game.rooms[name] || linear(home, name) > RANGE) continue;
        const rank = n => (bad[n].l === undefined ? linear(home, n) : 1000 + bad[n].t);
        if (!stale || rank(name) < rank(stale)) stale = name;
    }
    if (stale) return stale;
    // Attacked before and nobody's since, as far as we know: has anybody moved in?
    // (From before that was kept: those in the results.)
    const st = attack.state(), fallen = st.fallen || (st.fallen = Object.fromEntries(st.done.map(d => [d.target, 0])));
    let due;
    for (const name in fallen) {
        if (Game.rooms[name]) { fallen[name] = Game.time; continue; }
        if (Game.time - fallen[name] < AGAIN || badRooms.isBad(name) || linear(home, name) > RANGE) continue;
        if (!due || fallen[name] < fallen[due]) due = name;
    }
    if (due) { fallen[due] = Game.time; return due; }
    const list = area(home), scan = Memory.autoAttackScan || (Memory.autoAttackScan = {});
    for (let n = 0; n < list.length; n++) {
        const i = (scan[home] || 0) % list.length;
        scan[home] = i + 1;
        const name = list[i];
        // In sight, or claimed and rechecked by system.badRooms (listed ones above): nothing new to see.
        if (!Game.rooms[name] && !badRooms.isBad(name)) return name;
    }
    return undefined;
}

// ---------------------------------------------------------------- console
function report() {
    if (!enabled()) return 'Auto attack: off (' + SHARD + ' only; Memory.settings.autoAttack = false switches it off)';
    const list = targets(), lines = ['Auto attack: ' + list.length + ' rooms of listed players may be attacked'];
    for (const home of homes()) {
        const why = busy(home);
        if (why) { lines.push('  ' + home + ': ' + why); continue; }
        const only = weakOnly(home);
        const near = list.filter(t => linear(home, t.name) <= RANGE && (!only || t.weak)).map(t => {
            const trip = trips[home + '>' + t.name], s = short(home, t.owner, t.level);
            return t.name + ' (' + t.owner + ', RCL' + t.level + ', ' + (!t.weak && energyOf(home) < ENERGY_MIN ? 'short of energy for an RCL8 room' : s ? 'short of ' + s.res + ' ' + s.have + '/' + s.want :
                !trip ? 'not timed yet' : trip.ticks > reachOf(t) ? 'over ' + reachOf(t) + ' ticks away' : trip.ticks + ' ticks') + ')';
        });
        lines.push('  ' + home + ': ' + (only ? '(waiting out a safe mode: rooms below RCL8 only) ' : '') + (near.join(', ') || 'no target within ' + RANGE + ' rooms'));
    }
    const held = Object.keys(attack.state().held || {});
    if (held.length) lines.push('  stopped by hand, left alone until attack() is run on them: ' + held.join(', '));
    return lines.join('\n');
}

module.exports = { waiting, SAFE_WAIT, weakWanted, resting, energyOf, AGAIN, RETRY_HELD, ENERGY_MIN, ENERGY_WEAK, giveWay, better, RETRY_WEAK, run, check, upkeep, enabled, listed, targets, busy, short, stockWanted, travel, walk, observeRequest, report,
    PLAYERS, CHECK_EVERY, MAX_TRAVEL, WEAK_TRAVEL, FRESH, REFRESH, RETRY_AFTER, STUCK, SCAN_AT };
