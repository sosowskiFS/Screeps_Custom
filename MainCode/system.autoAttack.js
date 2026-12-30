// system.autoAttack — opens attack orders by itself, on shardX only: runs attack(home, target)
// (system.attackQuads.command) on a room of a player on PLAYERS, when
//   - home is RCL8 (not a decoy, retiring, or under attack) and runs no attack order,
//   - home holds a whole squad's T3 boosts and a little over (STOCK), above its guard quads' reserve,
//   - the target is owned (never just reserved), seen so within FRESH ticks (Memory.badRooms), and nobody attacks it,
//   - a squad walks there within MAX_TRAVEL ticks (travel).
// Every CHECK_EVERY ticks, one order at most, of all ready homes and targets: rooms below RCL8 first (weak: few or no towers,
// thin walls, a room still being built up; the user's rule, 2026-12-30), then the shortest walk. The order then runs
// like any other: attackQuads() shows it, attackStop() ends it.
// An order opened here on an RCL8 room gives way to a weak one its home reaches (giveWay) once it has run GIVE_WAY ticks and his
// walls aren't breaking: its squads on their way go over to the new target, the rest come home. That goes for a home that isn't
// safe too (system.attackQuads.homeTrouble), with a squad out already: it costs the home nothing. W1N9 worked on W9N8's 130M of
// walls while W4N9, RCL5 without a tower or a wall, was built up beside it.
//
// Not opened again: a target whose last order ended within RETRY_AFTER ticks (RETRY_WEAK a weak one), and one stopped from the console
// (attackStop: Memory.attackQuads.held) until attack() is run on it by hand.
// An order opened here (order.auto) is ended when its room turns out to be somebody else's by now, or when no squad
// has been in and none could be sent for STUCK ticks (no way in, no body that holds, safe mode): it would keep its
// home from every other target.
//
// Finding them: the regular observer sweep is two rooms wide. On a tick it leaves idle (system.observers: SCAN_AT), an
// RCL8 room's observer looks at the claimable rooms within RANGE in turn, nearest first; listed players' rooms last
// seen over REFRESH ticks ago come first. The look is on the tick before system.badRooms.update, which records it.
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
const RANGE = 10;                 // rooms: what MAX_TRAVEL ticks can cross, and an observer's range
const FRESH = 5000;
const REFRESH = 2000;
const RETRY_AFTER = 5000;
const RETRY_WEAK = 1500;
const GIVE_WAY = 1500;            // ticks an attack on an RCL8 room has before it makes way for a weak one
const RETRY_HELD = 50000;         // ...this long if two squads at once got nowhere (system.attackQuads.tooDear)
const STUCK = 1500;
const CALM = attack.CALM;         // ticks since a player was last in the home (defense.watch keeps it 1,500)
const ENERGY_MIN = 150000;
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
// Why this home starts no attack now, whoever the target; null: it can.
function busy(name, ignore) {
    if (Object.values(attack.orders()).some(o => o.home === name && o !== ignore)) return 'running an attack';
    if ((Memory.roomsUnderAttack || []).includes(name)) return 'under attack';
    // Attacked a while ago, they come back, and it needs what it has: W1N9 opened one 460 ticks after Atanner's first wave, with
    // 115,000 energy, sent four T3 creeps off and had 33,000 left halfway through the second (2026-12-30).
    const watch = Memory.defenseWatch && Memory.defenseWatch[name];
    if (watch && watch.deep && Game.time - watch.last < CALM) return 'attacked ' + (Game.time - watch.last) + ' ticks ago';
    const room = Game.rooms[name], stored = s => (s && s.store && s.store[RESOURCE_ENERGY]) || 0;
    if (room && room.storage && stored(room.storage) + stored(room.terminal) < ENERGY_MIN) return 'short of energy';
    if (attack.cutOff(name)) return 'cut off from our other terminals';
    return null;
}
// The first compound the home is short of against this player: { res, have, want }, or null.
function short(name, owner) {
    const boosts = require('system.guardBoosts');
    const guard = (boosts.roomState(name) || {}).guardNeed || {};
    const want = stockWanted(owner);
    for (const res in want) {
        const have = boosts.stock(Game.rooms[name], res) - (guard[res] || 0);
        if (have < want[res]) return { res, have, want: want[res] };
    }
    return null;
}

// ---------------------------------------------------------------- targets
// Rooms of listed players that may be attacked now: [{ name, owner }].
function targets() {
    const state = attack.state(), held = state.held || {}, out = [];
    for (const name in Memory.badRooms || {}) {
        const { o: owner, t, l: level = 8 } = Memory.badRooms[name], weak = level < 8;
        if (!listed(owner) || Game.time - t > FRESH || attack.order(name) || held[name] !== undefined) continue;
        if (state.done.some(d => d.target === name && Game.time - d.at < (d.held ? RETRY_HELD : weak ? RETRY_WEAK : RETRY_AFTER))) continue;
        if (!require('room.status').open(name)) continue;
        out.push({ name, owner, level, weak });
    }
    return out;
}
function linear(a, b) { return Game.map.getRoomLinearDistance(a, b); }

// Ticks a squad walks from home into the target, at most MAX_TRAVEL (Infinity: further, or no way), by the route its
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
    return walk(spawn.pos, { pos: new RoomPosition(25, 25, target), range: 24 }, route, MAX_TRAVEL);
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
    const list = Object.values(attack.orders()).filter(o => o.home === home), o = list[0];
    return list.length === 1 && o.auto && o.phase === 'assault' && o.intel && o.intel.level >= 8 && Game.time - o.since >= GIVE_WAY && (o.progress || {}).verdict !== 'breaking' &&
        !attack.members(o.target).some(c => c.room && c.room.name === o.target) ? o : undefined;
}
function check() {
    searches = SEARCHES;
    const list = targets();
    if (!list.length) return null;
    const watchers = homes().filter(hasObserver);
    let best = null, untimed = false;
    for (const home of homes()) {
        const old = giveWay(home), squads = old ? attack.movable(old).length : 0;
        if (busy(home, old) && !squads) continue;
        const near = list.filter(t => linear(home, t.name) <= RANGE && (!old || t.weak)).sort((a, b) => b.weak - a.weak || linear(home, a.name) - linear(home, b.name));
        for (const t of near) {
            // The order plans on an observer's look: without one in range it would only wait.
            if (!watchers.some(w => linear(w, t.name) <= RANGE) || (!squads && short(home, t.owner))) continue;
            const ticks = travel(home, t.name);
            if (ticks === undefined) { untimed = true; continue; }
            if (ticks <= MAX_TRAVEL && (!best || t.weak > best.weak || (t.weak === best.weak && ticks < best.ticks))) best = { home, target: t.name, owner: t.owner, ticks, level: t.level, weak: t.weak, old };
        }
    }
    if (!best || untimed) return null;   // the rest is timed at the next checks: the nearest one goes first
    const result = attack.command(best.home, best.target);
    const o = attack.order(best.target);
    if (!o) { console.log('[autoAttack] ' + result); return null; }
    o.auto = 1;
    if (best.old) {
        const n = attack.handOver(best.old, o);
        attack.end(best.old, 'gives way to ' + best.target + ' (RCL' + best.level + ')' + (n ? '; ' + n + ' squads go there' : ''));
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
        const near = list.filter(t => linear(home, t.name) <= RANGE).map(t => {
            const trip = trips[home + '>' + t.name], s = short(home, t.owner);
            return t.name + ' (' + t.owner + ', RCL' + t.level + ', ' + (s ? 'short of ' + s.res + ' ' + s.have + '/' + s.want :
                !trip ? 'not timed yet' : trip.ticks === Infinity ? 'over ' + MAX_TRAVEL + ' ticks away' : trip.ticks + ' ticks') + ')';
        });
        lines.push('  ' + home + ': ' + (near.join(', ') || 'no target within ' + RANGE + ' rooms'));
    }
    const held = Object.keys(attack.state().held || {});
    if (held.length) lines.push('  stopped by hand, left alone until attack() is run on them: ' + held.join(', '));
    return lines.join('\n');
}

module.exports = { giveWay, GIVE_WAY, RETRY_WEAK, run, check, upkeep, enabled, listed, targets, busy, short, stockWanted, travel, walk, observeRequest, report,
    PLAYERS, CHECK_EVERY, MAX_TRAVEL, FRESH, REFRESH, RETRY_AFTER, STUCK, SCAN_AT };
