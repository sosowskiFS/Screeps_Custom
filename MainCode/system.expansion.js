// system.expansion — automatic base expansion (one new room at a time per shard).
//
// When: the shard has CPU to spare. Projected CPU = shard average (governor EMA) - harasser CPU
//   (a bonus role that only uses free CPU) + one average room. It must stay at or under
//   CPU_MARGIN of the limit. Room averages come from runtime.roomCpu; global overhead is
//   whatever the shard average holds beyond the rooms. A claim refused for GCL backs off.
// Scouting: from RCL6 (scoutFit: storage, not under attack), whatever the room has stored: the
//   rooms within SEARCH_RANGE are looked at long before a claim is affordable.
// Claiming: only once COVERAGE of the rooms within SEARCH_RANGE of the scouting homes is known
//   (or after SCAN_PATIENCE ticks of scanning, from what is known), so the best candidate is
//   picked from the area and not the first valid room seen.
// Sponsors: "normally operating" rooms (RCL6+, storage with energy, not under attack). The
//   sponsor nearest the target by route sends the claimer, then helpers, until the new room has
//   built its terminal. From then on the room develops itself.
// Candidates (all must hold):
//   * controller, not owned, not reserved by anyone else, 2+ sources, no source keepers
//   * no room owned by us or a whitelisted player within SPACING rooms
//   * no room claimed by anyone else (non-whitelisted) adjacent to it
//   * the base planner can lay out a full base there (terrain + source/controller/mineral)
//   * reachable from a sponsor without crossing claimed rooms, within SUPPORT_ROUTE rooms
// Ranking: farther from our rooms is better (spreads territory, capped by SEARCH_RANGE /
//   SUPPORT_ROUTE), plus remote-mining potential: sources in the rooms around it that nobody
//   owns or reserves and that are not source-keeper rooms.
// Intel: Memory.expandIntel[room] is recorded from any vision (observers, scouts, passing
//   creeps), but only while expansion is eligible, so a CPU-capped shard spends nothing here.
//   Observers in range look at unknown rooms; homes without one send a 1-MOVE scout.
//
// Memory.expansion = { t: target, sp: sponsor, st: 'claim'|'develop', since, next: next
//   evaluation tick, scan: scanning active until, gcl: GCL back-off until, bad: { room: tick } }
// Memory.settings.autoExpand = false switches it off (manual ClaimThis/SendHelper flags still work).
//
// Seasonal World (SEASON below): territory is a race, so it starts and repeats sooner. Homes scout from
// RCL3 (no storage needed) and keep scanning ahead while GCL is still short, so the claim goes out
// the moment GCL allows; RCL4 rooms with 10k stored sponsor; half the area known is enough (or
// 5,000 ticks of scanning); scouts every 300 ticks, evaluations every 100, a GCL refusal backs off 1,000; nearer
// candidates are not ranked below farther ones past 3 rooms, while rooms with an exit onto a highway and
// rooms near a crossroads (trader terminal) rank higher; and support for a new room ends once it
// stands on its own (RCL3, a spawn and a tower), not at its terminal, so the next claim follows.
const roomCpu = require('runtime.roomCpu');
const reachability = require('system.reachability');
const badRooms = require('system.badRooms');
const planner = require('base.planner');
const { Traveler } = require('traveler');

const CPU_MARGIN = 0.85;
const MIN_SAMPLES = 100;          // room CPU averages need this many samples to count
const EVAL_EVERY = 500;
const SPACING = 2;                // no own/whitelisted room within this many rooms
const SEARCH_RANGE = 6;           // candidates up to this far (linear) from a sponsor
const SCAN_RANGE = SEARCH_RANGE + 1;   // neighbours too, for remote counting and adjacency
const SUPPORT_ROUTE = 10;         // max route length sponsor -> target (claimer lives 600 ticks)
const INTEL_REFRESH = 20000;
const INTEL_MAX_AGE = 100000;
const CLAIM_TIMEOUT = 5000;
const CLAIM_CONFIRM = 20;         // ticks after a claim in which an unowned target counts as never claimed
const FAIL_COOLDOWN = 100000;
const GCL_BACKOFF = 20000;
const PLAN_CHECKS = 3;            // planner runs per evaluation
const SCOUT_EVERY = 1500;
const SCOUT_TARGETS = 20;          // a 1-MOVE scout lives 1500 ticks: about 50 a room
const SCOUT_RCL = 6;
const COVERAGE = 0.8;              // share of the rooms in range known before a claim
const SCAN_PATIENCE = 30000;       // scanning this long: claim from what is known (rooms no scout reaches)
const OBSERVER_RANGE = 10;
const HELPERS = 6;
const HAULERS = 3;               // support haulers once the new room has its storage
const SUPPLY_TARGET = 100000;    // trucked until the new room's storage holds this much energy
const SUPPLY_FLOOR = 75000;      // ...and only while the sponsor's storage keeps more than this
const SUPPLY_RESUME = 150000;    // paused at the floor until the sponsor's storage is back to this
const SPONSOR_RCL = 6;
const SPONSOR_ENERGY = 50000;
const DISTANCE_WEIGHT = 1;
const REMOTE_WEIGHT = 1;
const SEASON = {
    SCOUT_RCL: 3, SPONSOR_RCL: 4, SPONSOR_ENERGY: 10000, COVERAGE: 0.5, SCAN_PATIENCE: 5000,
    EVAL_EVERY: 100, GCL_BACKOFF: 1000, DISTANCE_CAP: 3, ON_OWN_RCL: 3, SCOUT_EVERY: 300,
    // Ranking bonus: an exit onto a highway, and nearness to a crossroads (1 room: 6, 2 rooms: 3).
    HIGHWAY_BONUS: 3, CORNER_RANGE: 2, CORNER_WEIGHT: 3,
};

function season() {
    return require('runtime.world').isSeason();
}
// The setting in force: the season's where it has one.
function setting(name, normal) {
    return season() && SEASON[name] !== undefined ? SEASON[name] : normal;
}

// ---------------------------------------------------------------- rooms and coordinates

function parse(name) {
    const m = /^([WE])(\d+)([NS])(\d+)$/.exec(name);
    if (!m) return null;
    return { x: m[1] === 'W' ? -1 - Number(m[2]) : Number(m[2]), y: m[3] === 'N' ? -1 - Number(m[4]) : Number(m[4]) };
}

function format(x, y) {
    return (x < 0 ? 'W' + (-1 - x) : 'E' + x) + (y < 0 ? 'N' + (-1 - y) : 'S' + y);
}

function linear(a, b) {
    const pa = parse(a), pb = parse(b);
    if (!pa || !pb) return Infinity;
    return Math.max(Math.abs(pa.x - pb.x), Math.abs(pa.y - pb.y));
}

function around(name, range) {
    const p = parse(name);
    const out = [];
    if (!p) return out;
    for (let dx = -range; dx <= range; dx++) {
        for (let dy = -range; dy <= range; dy++) {
            if (dx || dy) out.push(format(p.x + dx, p.y + dy));
        }
    }
    return out;
}

function state() {
    return Memory.expansion || (Memory.expansion = { next: 0, bad: {} });
}

function intelTable() {
    return Memory.expandIntel || (Memory.expandIntel = {});
}

// Shards that never expand automatically: shard1 and shard2 were just cut down to free CPU for
// shardX (their CPU limits can only change every 12 hours).
const NO_EXPAND_SHARDS = new Set(['shard1', 'shard2']);

function shardAllowed() {
    return !NO_EXPAND_SHARDS.has(Game.shard.name);
}

function enabled() {
    return shardAllowed() && !(Memory.settings && Memory.settings.autoExpand === false);
}

// On a shard that may not expand, an expansion already under way is undone: a room it claimed
// goes to system.retire (drained, then unclaimed); an unclaimed target is just dropped.
function abandonOnDisabledShard() {
    const s = Memory.expansion;
    if (!s || !s.t) return;
    const room = Game.rooms[s.t];
    if (room && room.controller && room.controller.my) {
        if (!Memory.retire) Memory.retire = { start: Game.time, n: 0, e: {}, c: {}, rooms: {} };
        if (!Memory.retire.rooms) Memory.retire.rooms = {};
        Memory.retire.rooms[s.t] = { st: 'drain', t: Game.time };
        console.log('[expansion] ' + s.t + ' handed to system.retire: no expansion on ' + Game.shard.name);
    }
    delete s.t;
    delete s.sp;
    delete s.st;
    delete s.since;
}

function friendly(username) {
    return !!(Memory.whiteList && Memory.whiteList.includes(username));
}

function myRooms() {
    const out = [];
    for (const name in Game.rooms) {
        const c = Game.rooms[name].controller;
        if (c && c.my) out.push(name);
    }
    return out;
}

// ---------------------------------------------------------------- CPU budget

const HARASSER_KEY = '~harasser';

function budget() {
    const limit = Game.cpu.limit;
    const gov = Memory.cpuGov;
    const shard = gov && gov.ema > 0 ? gov.ema : (Memory.CPUAverages && Memory.CPUAverages.TotalCPU ? Memory.CPUAverages.TotalCPU.CPU : 0);
    const harasser = roomCpu.average(HARASSER_KEY);
    const target = state().t;
    let sum = 0, count = 0, samples = Infinity;
    const table = Memory.roomCPU || {};
    for (const name of myRooms()) {
        const entry = table[name];
        if (!entry || name === target) continue;
        sum += entry.a;
        count++;
        samples = Math.min(samples, entry.n);
    }
    const avgRoom = count ? sum / count : 0;
    const overhead = Math.max(0, shard - harasser - sum);
    const projected = shard - harasser + avgRoom;
    const ready = count > 0 && samples >= MIN_SAMPLES && shard > 0;
    return {
        limit, shard: round(shard), harasser: round(harasser), rooms: count, avgRoom: round(avgRoom),
        overhead: round(overhead), projected: round(projected), cap: round(limit * CPU_MARGIN),
        allowed: ready && projected <= limit * CPU_MARGIN,
    };
}

function round(n) {
    return Math.round(n * 100) / 100;
}

// ---------------------------------------------------------------- sponsors

function sponsorFit(room) {
    return !!(room && room.controller && room.controller.my && room.controller.level >= setting('SPONSOR_RCL', SPONSOR_RCL) &&
        room.storage && room.storage.store[RESOURCE_ENERGY] >= setting('SPONSOR_ENERGY', SPONSOR_ENERGY) &&
        (Memory.roomsUnderAttack || []).indexOf(room.name) === -1 && !require('system.retire').retiring(room.name) &&
        room.find(FIND_MY_SPAWNS).length > 0);
}

// shardX rooms sponsor nobody: every spare unit goes into the target's own controller (rushing it
// to RCL8), and the shard's other rooms are decoys run by system.bait. W1N9 adopted the bait room
// E2N11 as a young room (no terminal) and sent it helpers and guards for days.
function sponsors() {
    if (Game.shard.name === 'shardX') return [];
    return myRooms().filter(name => sponsorFit(Game.rooms[name]));
}

// Homes that scout for expansion candidates: RCL6+ with a storage, whatever it holds (Seasonal
// World: RCL3+, storage or not).
function scoutFit(room) {
    return !!(room && room.controller && room.controller.my && room.controller.level >= setting('SCOUT_RCL', SCOUT_RCL) && (room.storage || season()) &&
        (Memory.roomsUnderAttack || []).indexOf(room.name) === -1 && !require('system.retire').retiring(room.name) &&
        room.find(FIND_MY_SPAWNS).length > 0);
}

function scoutHomes() {
    if (Game.shard.name === 'shardX') return [];   // shardX grows from its bait rooms (system.shardX promoteBait)
    return myRooms().filter(name => scoutFit(Game.rooms[name]));
}

// Share of the rooms within SEARCH_RANGE of these homes that are known (scouted, or unclaimable by
// name): { known, total, share }.
function coverage(homes) {
    const seen = new Set();
    let n = 0;
    for (const home of homes) {
        for (const name of around(home, SEARCH_RANGE)) {
            if (seen.has(name)) continue;
            seen.add(name);
            if (known(name)) n++;
        }
    }
    return { known: n, total: seen.size, share: seen.size ? n / seen.size : 1 };
}

// A support already under way on shardX (or for a bait room) is dropped, and its helpers go home
// to work there.
function unsupported(roomName) {
    return Game.shard.name === 'shardX' || require('system.bait').isBait(roomName);
}

function recallHelpers(target, home) {
    for (const name in Game.creeps) {
        const m = Game.creeps[name].memory;
        if (m.destination !== target || m.homeRoom !== home) continue;
        if (m.priority === 'helper' || m.priority === 'helperNearDeath') {
            m.destination = home;
            delete m.path;
        }
    }
}

// Route length in rooms (Traveler's route, avoiding claimed rooms); Infinity when unreachable.
function routeLength(from, to) {
    if (!reachability.reachable(from, to)) return Infinity;
    const route = Traveler.findRoute(from, to);
    return route ? Object.keys(route).length - 1 : Infinity;
}

// Nearest fit sponsor by route, within SUPPORT_ROUTE.
function pickSponsor(target, list = sponsors()) {
    let best, bestLength = Infinity;
    for (const name of list.filter(n => linear(n, target) <= SEARCH_RANGE).sort((a, b) => linear(a, target) - linear(b, target))) {
        if (linear(name, target) >= bestLength) break;
        const length = routeLength(name, target);
        if (length < bestLength && length <= SUPPORT_ROUTE) {
            best = name;
            bestLength = length;
        }
    }
    return best;
}

// ---------------------------------------------------------------- intel

function record(room) {
    if (room.controller && room.controller.my) return;
    const c = room.controller;
    const sources = room.find(FIND_SOURCES);
    const entry = { t: Game.time };
    if (sources.length) entry.n = sources.length;
    if (room.find(FIND_STRUCTURES, { filter: { structureType: STRUCTURE_KEEPER_LAIR } }).length) entry.k = 1;
    if (c) {
        if (c.owner) entry.o = c.owner.username;
        if (c.reservation) entry.r = c.reservation.username;
        if (!c.owner && sources.length >= 2) {
            entry.c = [c.pos.x, c.pos.y];
            entry.s = sources.map(s => [s.pos.x, s.pos.y]);
            const mineral = room.find(FIND_MINERALS)[0];
            if (mineral) entry.m = [mineral.pos.x, mineral.pos.y];
            const old = intelTable()[room.name];
            // Layout depends on terrain and these positions only: keep a finished plan check.
            if (old && old.p !== undefined && old.c && old.c[0] === entry.c[0] && old.c[1] === entry.c[1]) entry.p = old.p;
        }
    }
    intelTable()[room.name] = entry;
}

function fresh(entry, age = INTEL_REFRESH) {
    return !!entry && Game.time - entry.t < age;
}

function scanning() {
    return enabled() && state().scan > Game.time;
}

// While scanning: record every visible room whose intel is missing or old.
function observe() {
    if (!scanning()) return;
    const table = intelTable();
    for (const name in Game.rooms) {
        if (!fresh(table[name])) record(Game.rooms[name]);
    }
}

// Who owns a room, as far as we know.
function ownerOf(name) {
    const room = Game.rooms[name];
    if (room) return room.controller && room.controller.owner ? room.controller.owner.username : undefined;
    const entry = Memory.expandIntel && Memory.expandIntel[name];
    if (entry && fresh(entry, INTEL_MAX_AGE)) return entry.o;
    const remote = Memory.remoteIntel && Memory.remoteIntel[name];
    if (remote && remote.o) return remote.o;
    return Memory.badRooms && Memory.badRooms[name] ? Memory.badRooms[name].o : undefined;
}

// Highway and source-keeper rooms can never be claimed: known by their name alone.
function unclaimable(name) {
    if (!require('room.status').open(name)) return true;   // closed / out of borders
    const m =/^[WE](\d+)[NS](\d+)$/.exec(name);
    if (!m) return false;
    const x = Number(m[1]) % 10, y = Number(m[2]) % 10;
    return x === 0 || y === 0 || (x >= 4 && x <= 6 && y >= 4 && y <= 6);
}

function known(name) {
    return unclaimable(name) || !!Game.rooms[name] || fresh(Memory.expandIntel && Memory.expandIntel[name], INTEL_MAX_AGE) || badRooms.isBad(name);
}

// ---------------------------------------------------------------- candidates

// Why a room is not a candidate (null = valid apart from the plan check and route).
// Rooms never to be claimed again, per shard (the failed-recently cooldown runs out). shardSeason E15S21
// (2026-12-09): wiped by Shylo132 from E16S22 next door, and unclaimed by hand.
const NEVER = { shardSeason: ['E15S21'] };
function never(name) {
    const list = NEVER[Game.shard && Game.shard.name];
    return !!list && list.includes(name);
}

function invalidReason(name, entry, ctx) {
    if (never(name)) return 'given up for good';
    if (!entry || !fresh(entry, INTEL_MAX_AGE)) return 'no intel';
    if (!require('room.status').open(name)) return 'closed (cannot be entered)';
    if (!entry.c) return entry.o ? 'owned by ' + entry.o : (entry.n >= 2 ? 'no controller' : 'fewer than 2 sources');
    if (entry.k) return 'source keepers';
    if (entry.r && entry.r !== ctx.me) return 'reserved by ' + entry.r;
    if (ctx.bad[name] !== undefined && Game.time - ctx.bad[name] < FAIL_COOLDOWN) return 'failed recently';
    for (const own of ctx.mine) {
        if (linear(own, name) <= SPACING) return 'within ' + SPACING + ' of our room ' + own;
    }
    for (const near of around(name, SPACING)) {
        const owner = ownerOf(near);
        if (owner && owner !== ctx.me && friendly(owner)) return 'within ' + SPACING + ' of whitelisted ' + near;
    }
    for (const next of around(name, 1)) {
        if (!known(next)) return 'neighbour ' + next + ' not scouted';
        const owner = ownerOf(next);
        if (badRooms.isBad(next) || (owner && owner !== ctx.me && !friendly(owner))) return 'next to claimed ' + next;
    }
    if (entry.p === 0) return 'base does not fit';
    return null;
}

// Sources in the rooms bordering a candidate that could become its remotes.
function remotePotential(name) {
    const exits = Game.map.describeExits(name) || {};
    let total = 0;
    for (const dir in exits) {
        const next = exits[dir];
        const entry = Memory.expandIntel && Memory.expandIntel[next];
        if (!entry || !entry.n || entry.k || entry.o) continue;
        if (entry.r && entry.r !== myName()) continue;
        if (ownerOf(next)) continue;
        total += entry.n;
    }
    return total;
}

function myName() {
    for (const name in Game.spawns) return Game.spawns[name].owner.username;
    return undefined;
}

// Highway room by name (either coordinate a multiple of 10).
function highway(name) {
    const m = /^[WE](\d+)[NS](\d+)$/.exec(name);
    return !!m && (Number(m[1]) % 10 === 0 || Number(m[2]) % 10 === 0);
}

// Rooms to the nearest highway crossroads (both coordinates multiples of 10).
function cornerDistance(name) {
    const m = /^[WE](\d+)[NS](\d+)$/.exec(name);
    if (!m) return Infinity;
    const axis = n => Math.min(n % 10, 10 - n % 10);
    return Math.max(axis(Number(m[1])), axis(Number(m[2])));
}

// Seasonal World: a room with an exit onto a highway, and one near a crossroads (where the trader
// terminal that scores sits), is where we want to be: those highway nodes need constant upkeep
// (units sent out to clear the highway keepers). The crossroads only counts with a highway exit:
// E21S22 borders the E20 highway but has no west exit, so its units would go round through others.
function seasonBonus(name) {
    const exits = Game.map.describeExits(name) || {};
    const onHighway = Object.keys(exits).some(dir => highway(exits[dir]));
    const corner = cornerDistance(name);
    const near = onHighway && corner <= SEASON.CORNER_RANGE ? SEASON.CORNER_WEIGHT * (SEASON.CORNER_RANGE + 1 - corner) : 0;
    return { highway: onHighway, corner, bonus: (onHighway ? SEASON.HIGHWAY_BONUS : 0) + near };
}

function score(name, mine) {
    let distance = Infinity;
    for (const own of mine) distance = Math.min(distance, linear(own, name));
    if (!isFinite(distance)) distance = 0;
    const remote = remotePotential(name);
    const out = { distance, remote, score: DISTANCE_WEIGHT * Math.min(distance, setting('DISTANCE_CAP', SEARCH_RANGE)) + REMOTE_WEIGHT * remote };
    if (season()) {
        const extra = seasonBonus(name);
        out.highway = extra.highway;
        out.corner = extra.corner;
        out.score += extra.bonus;
    }
    return out;
}

// Can the base planner lay out a full base here? Terrain needs no vision.
function planCheck(name, entry) {
    const terrain = Game.map.getRoomTerrain(name);
    const walls = new Uint8Array(2500);
    for (let x = 0; x < 50; x++) {
        for (let y = 0; y < 50; y++) walls[x * 50 + y] = terrain.get(x, y) & TERRAIN_MASK_WALL ? 1 : 0;
    }
    const tile = p => p[0] * 50 + p[1];
    const typeAt = {};
    const sources = entry.s.map(tile);
    for (const t of sources) typeAt[t] = 'source';
    const controller = tile(entry.c);
    typeAt[controller] = 'controller';
    const mineral = entry.m ? tile(entry.m) : undefined;
    if (mineral !== undefined) typeAt[mineral] = 'mineral';
    let result = null;
    try {
        result = planner.plan({ walls, typeAt, sources, controller, mineral });
    } catch (e) {
        result = null;
    }
    // A proper base: storage and the full count of every structure kind the planner places.
    const ok = !!(result && result.structures && (result.structures.storage || []).length >= 1 &&
        Object.keys(planner.COUNTS).every(kind => (result.structures[kind] || []).length >= planner.COUNTS[kind]));
    entry.p = ok ? 1 : 0;
    return ok;
}

// All rooms with intel, valid or not, ranked (valid first, by score).
function candidates() {
    const ctx = { mine: myRooms(), me: myName(), bad: state().bad || {} };
    if (state().t) ctx.mine.push(state().t);
    const out = [];
    const table = Memory.expandIntel || {};
    for (const name in table) {
        const entry = table[name];
        if (!entry.c) continue;
        const reason = invalidReason(name, entry, ctx);
        out.push(Object.assign({ room: name, reason }, reason ? { score: -1 } : score(name, ctx.mine)));
    }
    out.sort((a, b) => (a.reason ? 1 : 0) - (b.reason ? 1 : 0) || b.score - a.score);
    return out;
}

// ---------------------------------------------------------------- scanning requests

const scanQueues = Object.create(null);   // heap: home -> { t, rooms }

// Rooms the home's scout (or observer) should look at, most useful first: rooms never seen that stand next to
// a candidate held back only by unscouted neighbours (blockers), then the rest by distance. Rooms that can
// never be claimed (highways, keeper centres: known by name) are left out. The queue was by distance alone,
// highways included, and shardSeason E19S19's scout set off for E14S14 with E22S24 15th on its list: E22S24
// alone held back five candidates 3-4 rooms from E18S22, and at GCL 3 nothing was claimed for days.
// Unseen room -> how many such candidates it holds back.
function blockers() {
    const out = new Map();
    for (const c of candidates()) {
        if (!c.reason || !/ not scouted$/.test(c.reason)) continue;
        for (const next of around(c.room, 1)) if (!known(next)) out.set(next, (out.get(next) || 0) + 1);
    }
    return out;
}
function scanQueue(home) {
    let queue = scanQueues[home];
    if (!queue || Game.time - queue.t > EVAL_EVERY) {
        const table = intelTable();
        const first = blockers();
        const rooms = around(home, SCAN_RANGE).filter(name => !fresh(table[name]) && !Game.rooms[name] && !unclaimable(name));
        rooms.sort((a, b) => (first.get(b) || 0) - (first.get(a) || 0) || linear(home, a) - linear(home, b));
        queue = scanQueues[home] = { t: Game.time, rooms };
    }
    const table = intelTable();
    while (queue.rooms.length && fresh(table[queue.rooms[0]])) queue.rooms.shift();
    return queue.rooms;
}

// Observer homes: the next room to look at for expansion intel (only while scanning).
function observeRequest(home) {
    if (!scanning() || !scoutFit(Game.rooms[home])) return undefined;
    const rooms = scanQueue(home);
    return rooms.length ? rooms.shift() : undefined;
}

function hasObserver(home) {
    return !!(Memory.observerList && Memory.observerList[home] && Memory.observerList[home].length);
}

function observerCovers(name) {
    for (const home in Memory.observerList || {}) {
        if (hasObserver(home) && linear(home, name) <= OBSERVER_RANGE) return true;
    }
    return false;
}

// Homes without an observer: rooms for a scout to visit, every SCOUT_EVERY ticks while scanning.
function scoutTargets(home) {
    if (!scanning() || Game.time % setting('SCOUT_EVERY', SCOUT_EVERY) !== 0 || hasObserver(home) || !scoutFit(Game.rooms[home])) return [];
    return walkOrder(home, scanQueue(home).filter(name => !observerCovers(name)).slice(0, SCOUT_TARGETS));
}

// A free GCL slot held up only by unseen rooms (blockers): each home without an observer keeps up to
// BURST_SCOUTS 1-MOVE scouts (50 energy, 3 spawn ticks) out on them at once, BURST_ROOMS each: the most
// blocking room still unassigned and the blockers nearest it, walked from home. Checked every BURST_EVERY
// ticks. One scout every 300 ticks with a 20-room list left shardSeason E18S22/E19S19 at GCL 3 with two rooms
// for days. Returns the next scout's rooms, or [].
const BURST_SCOUTS = 4;
const BURST_ROOMS = 5;
const BURST_EVERY = 20;
const burstTick = Object.create(null);   // heap: home -> tick a burst scout was last ordered
function burstScoutTargets(home) {
    if (Game.time % BURST_EVERY !== 0 || burstTick[home] === Game.time) return [];
    if (!scanning() || hasObserver(home) || !scoutFit(Game.rooms[home])) return [];
    if (state().t || myRooms().length >= ((Game.gcl && Game.gcl.level) || 0)) return [];
    const first = blockers();
    if (!first.size) return [];
    const scouts = Object.values(Game.creeps).filter(c => c.memory && c.memory.priority === 'farScout');
    if (scouts.filter(c => c.memory.homeRoom === home && c.memory.expandScout).length >= BURST_SCOUTS) return [];
    const taken = new Set();
    for (const c of scouts) for (const r of c.memory.targets || []) taken.add(r);
    const rooms = scanQueue(home).filter(r => first.has(r) && !taken.has(r) && !observerCovers(r));
    if (!rooms.length) return [];
    const seed = rooms[0];
    const chunk = [seed].concat(rooms.slice(1).sort((a, b) => linear(seed, a) - linear(seed, b)).slice(0, BURST_ROOMS - 1));
    burstTick[home] = Game.time;
    return walkOrder(home, chunk);
}

// A scout visits its rooms in list order: a walk from home, each next room the nearest left (linear; ties to
// the one earlier in the queue, the more useful), not the distance-from-home order that sent it back and
// forth across the area.
function walkOrder(home, rooms) {
    const left = rooms.slice(), out = [];
    let at = home;
    while (left.length) {
        let best = 0;
        for (let i = 1; i < left.length; i++) if (linear(at, left[i]) < linear(at, left[best])) best = i;
        at = left.splice(best, 1)[0];
        out.push(at);
    }
    return out;
}

// ---------------------------------------------------------------- state machine

function start(target, sponsor) {
    const s = state();
    s.t = target;
    s.sp = sponsor;
    s.st = 'claim';
    s.since = Game.time;
    console.log('[expansion] claiming ' + target + ' from ' + sponsor);
}

function finish(message) {
    const s = state();
    console.log('[expansion] ' + s.t + ': ' + message);
    delete s.t;
    delete s.sp;
    delete s.st;
    delete s.since;
    s.next = Game.time + setting('EVAL_EVERY', EVAL_EVERY);
}

// Seasonal World: a claimed room stands on its own (support ends, the next claim may follow) at
// ON_OWN_RCL with a spawn and a tower of its own. Never on the MMO (there: its terminal).
function onOwn(room) {
    if (!season() || !room || !room.controller || !room.controller.my || room.controller.level < SEASON.ON_OWN_RCL) return false;
    return room.find(FIND_MY_SPAWNS).length > 0 &&
        room.find(FIND_MY_STRUCTURES, { filter: { structureType: STRUCTURE_TOWER } }).length > 0;
}

function fail(reason) {
    const s = state();
    if (!s.bad) s.bad = {};
    s.bad[s.t] = Game.time;
    finish('abandoned (' + reason + ')');
}

// The claimer reports back (creep.claimer).
function claimed(roomName) {
    const s = state();
    if (s.t !== roomName) return;
    s.st = 'develop';
    s.since = Game.time;
    console.log('[expansion] ' + roomName + ' claimed; helpers from ' + s.sp + ' until it has a terminal');
}

function claimFailed(roomName, code) {
    const s = state();
    if (s.t !== roomName || s.st !== 'claim') return;
    // A second claimer finding the room already ours is not a failure.
    const room = Game.rooms[roomName];
    if (room && room.controller && room.controller.my) return;
    if (code === ERR_GCL_NOT_ENOUGH) {
        const backoff = setting('GCL_BACKOFF', GCL_BACKOFF);
        s.gcl = Game.time + backoff;
        finish('GCL too low, waiting ' + backoff + ' ticks');
    } else {
        fail('claim refused: ' + code);
    }
}

function progress() {
    const s = state();
    if (unsupported(s.t)) {
        if (s.sp) recallHelpers(s.t, s.sp);
        return finish('dropped (shardX: no sponsored development, bait rooms run on their own)');
    }
    const room = Game.rooms[s.t];
    if (s.st === 'claim') {
        if (room && room.controller && room.controller.my) return claimed(s.t);
        if (room && room.controller && room.controller.owner) return fail('claimed by ' + room.controller.owner.username);
        if (room && room.controller && room.controller.reservation && room.controller.reservation.username !== myName()) {
            return fail('reserved by ' + room.controller.reservation.username);
        }
        // Timed out only while no claimer is on its way: E25N43 (shard3) was dropped on the tick
        // its claimer claimed it, and then got no helpers.
        if (Game.time - s.since > CLAIM_TIMEOUT && !claimerFor(s.t)) return fail('claim timed out');
    } else if (s.st === 'develop') {
        if (!room || !room.controller || !room.controller.my) {
            // Just "claimed" and nobody owns it: the claim never went through (a claimer that died on its claim
            // tick). Back to claiming, no failure. shardSeason E21S23 was marked lost and barred for 100,000 ticks.
            if (Game.time - s.since < CLAIM_CONFIRM && room && room.controller && !room.controller.owner) {
                s.st = 'claim';
                s.since = Game.time;
                return;
            }
            return fail('room lost');
        }
        if (room.terminal && room.terminal.my) return finish('terminal built, the room develops itself now');
        if (onOwn(room)) return finish('RCL' + room.controller.level + ' with a spawn and a tower, the room develops itself now');
    }
    // Keep a fit sponsor (the old one may have come under attack or run low).
    if (Game.time % 100 === 0 && !sponsorFit(Game.rooms[s.sp])) {
        const next = pickSponsor(s.t);
        if (next) s.sp = next;
    }
}

function evaluate() {
    const s = state();
    const every = setting('EVAL_EVERY', EVAL_EVERY);
    s.next = Game.time + every;
    const cpu = budget();
    const scouts = scoutHomes();
    // GCL short of another room: the Seasonal World scans on regardless, ready for the level.
    const gclShort = cpu.allowed && ((s.gcl && Game.time < s.gcl) || myRooms().length >= Game.gcl.level);
    if (!cpu.allowed || !scouts.length || (gclShort && !season())) {
        delete s.scan;
        delete s.scanFrom;
        return;
    }
    s.scan = Game.time + Math.max(every, EVAL_EVERY) * 2;
    if (!s.scanFrom) s.scanFrom = Game.time;
    // Scouting only until enough of the area is known to tell the best candidate.
    const cov = coverage(scouts);
    s.cov = Math.round(cov.share * 100);
    if (gclShort) return;
    if (cov.share < setting('COVERAGE', COVERAGE) && Game.time - s.scanFrom < setting('SCAN_PATIENCE', SCAN_PATIENCE)) return;
    const list = sponsors();
    if (!list.length) return;   // RCL6 homes scouting, none able to sponsor yet
    let checks = 0;
    for (const candidate of candidates()) {
        if (candidate.reason) break;
        const entry = Memory.expandIntel[candidate.room];
        if (entry.p === undefined) {
            if (checks >= PLAN_CHECKS) {
                s.next = Game.time + 10;   // more plan checks shortly
                return;
            }
            checks++;
            if (!planCheck(candidate.room, entry)) continue;
        }
        const sponsor = pickSponsor(candidate.room, list);
        if (!sponsor) continue;
        delete s.scanFrom;
        start(candidate.room, sponsor);
        return;
    }
}

function pruneIntel() {
    const table = Memory.expandIntel;
    if (!table) return 0;
    let removed = 0;
    for (const name in table) {
        if (!fresh(table[name], INTEL_MAX_AGE)) {
            delete table[name];
            removed++;
        }
    }
    if (!Object.keys(table).length) delete Memory.expandIntel;
    const bad = Memory.expansion && Memory.expansion.bad;
    for (const name in bad || {}) {
        if (Game.time - bad[name] >= FAIL_COOLDOWN) {
            delete bad[name];
            removed++;
        }
    }
    return removed;
}

function claimerFor(roomName) {
    for (const name in Game.creeps) {
        const m = Game.creeps[name].memory;
        if ((m.priority === 'claimer' || m.priority === 'claimerNearDeath') && m.destination === roomName) return true;
    }
    return false;
}

// Safety net: a room of ours without a terminal yet (claimed by an expansion that lost track of
// it, or by hand) is supported like an expansion until it has one. Retiring rooms are skipped.
function adoptYoungRoom() {
    const s = state();
    for (const name of myRooms()) {
        const room = Game.rooms[name];
        // Established rooms (able to sponsor others) do not need help, terminal or not.
        if ((room.terminal && room.terminal.my) || sponsorFit(room) || onOwn(room) || require('system.retire').retiring(name) || unsupported(name)) continue;
        const sponsor = pickSponsor(name, sponsors().filter(n => n !== name));
        if (!sponsor) continue;
        if (s.bad) delete s.bad[name];
        s.t = name;
        s.sp = sponsor;
        s.st = 'develop';
        s.since = Game.time;
        console.log('[expansion] supporting ' + name + ' (ours, no terminal yet) from ' + sponsor);
        return true;
    }
    return false;
}

// One-off (2026-12-11): E21S23's failure mark from the claim that never went through (creep.claimer suicided
// on its claim tick) is cleared; any other mark stays.
function clearFalseClaimFailure() {
    const bad = Memory.expansion && Memory.expansion.bad;
    if (bad && bad.E21S23 === 271366 && Game.shard && Game.shard.name === 'shardSeason') delete bad.E21S23;
}

function run() {
    clearFalseClaimFailure();
    if (!shardAllowed()) {
        abandonOnDisabledShard();
        return;
    }
    if (!enabled()) return;
    observe();
    const s = state();
    if (s.t) progress();
    else if (Game.time % 100 === 0 && adoptYoungRoom()) return;
    else if (Game.time >= (s.next || 0)) evaluate();
}

// What this home's spawn should make for the expansion: { type, target } or null.
function spawnOrder(roomName) {
    if (!enabled()) return null;
    const s = state();
    if (!s.t || s.sp !== roomName) return null;
    if (s.st === 'claim') return { type: 'claim', target: s.t };
    if (s.st === 'develop') {
        // A guard first (ordered early enough that the next arrives before the last dies), then
        // builders; with a full crew and the new room's storage built, energy trucks.
        if (guardWanted(s, roomName)) return { type: 'roomGuard', target: s.t };
        // All RCL5 structures built: its own miners take full sources, no more helpers (room.stage).
        const helpers = !require('room.stage').rcl5Built(s.t);
        if (helpers && helpersOnStation(s, roomName) < HELPERS) return { type: 'helper', target: s.t, max: HELPERS };
        if (supplyWanted(s.t, roomName) && countFor('supportHauler', s.t) < HAULERS) return { type: 'supportHauler', target: s.t, max: HAULERS };
        return helpers ? { type: 'helper', target: s.t, max: HELPERS } : null;
    }
    return null;
}

function guardWanted(s, sponsorName) {
    if (require('system.guardSquads').escalated(Game.shard.name, s.t)) return false;
    const guard = require('creep.roomGuard');
    const sponsor = Game.rooms[sponsorName];
    if (!sponsor) return false;
    const lead = guard.leadTime(guard.body(sponsor.energyCapacityAvailable).length, s.guardTrip, linear(sponsorName, s.t));
    const ttls = [];
    for (const name in Game.creeps) {
        const c = Game.creeps[name];
        if (c.memory.priority === 'roomGuard' && c.memory.destination === s.t) ttls.push(c.spawning ? Infinity : c.ticksToLive);
    }
    for (const c of require('runtime.cache').pendingCreeps()) {
        if (c.memory && c.memory.priority === 'roomGuard' && c.memory.destination === s.t) ttls.push(Infinity);
    }
    return !guard.covered(ttls, lead);
}

// Helpers for the room that will still be there when a new one would arrive: one with less life left than a
// helper takes to spawn and walk there (the guards' measured trip, else 50 ticks a room) is not counted, so its
// replacement is ordered in time. Counted only once dead, the next arrived 250-300 ticks after it, and
// shardSeason E19S19 ran on 2-4 of its 6 while its sources refilled with up to 1,400 energy unmined.
const HELPER_BODY = 32;
function helpersOnStation(s, sponsorName) {
    const lead = require('creep.roomGuard').leadTime(HELPER_BODY, s.guardTrip, linear(sponsorName, s.t));
    let n = 0;
    for (const name in Game.creeps) {
        const c = Game.creeps[name], m = c.memory;
        if (m.destination !== s.t || (m.priority !== 'helper' && m.priority !== 'helperNearDeath')) continue;
        if (c.spawning || !(c.ticksToLive <= lead)) n++;
    }
    for (const c of require('runtime.cache').pendingCreeps()) {
        if (c.memory && c.memory.priority === 'helper' && c.memory.destination === s.t) n++;
    }
    return n;
}

function countFor(role, roomName) {
    let n = 0;
    for (const name in Game.creeps) {
        const m = Game.creeps[name].memory;
        if (m.destination === roomName && (m.priority === role || m.priority === role + 'NearDeath')) n++;
    }
    return n;
}

// Should energy be trucked from `sponsorName` into `roomName`? Its own storage is built and holds
// less than SUPPLY_TARGET, and the sponsor can spare it: a sponsor down to SUPPLY_FLOOR pauses until
// its storage is back to SUPPLY_RESUME (Memory.expansion.supplyPaused). Without the gap, trucking
// restarted the moment the sponsor crept back over the floor and kept it pinned there.
function supplyWanted(roomName, sponsorName) {
    const room = Game.rooms[roomName];
    const sponsor = Game.rooms[sponsorName];
    if (!room || !room.storage || !room.storage.my || !sponsor || !sponsor.storage) return false;
    // Nothing to spare (system.energyFlow budget below zero): no energy goes out.
    const spare = require('system.energyFlow').budget(sponsor);
    if (spare !== null && spare < 0) return false;
    const s = state(), paused = s.supplyPaused || (s.supplyPaused = {});
    const reserve = sponsor.storage.store[RESOURCE_ENERGY] || 0;
    if (reserve <= SUPPLY_FLOOR && !paused[sponsorName]) {
        paused[sponsorName] = Game.time;
        console.log('[expansion] ' + sponsorName + ' down to ' + reserve + ' energy: energy hauling paused until ' + SUPPLY_RESUME);
    } else if (paused[sponsorName] && reserve >= SUPPLY_RESUME) {
        delete paused[sponsorName];
        console.log('[expansion] ' + sponsorName + ' back to ' + reserve + ' energy: energy hauling resumes');
    }
    return (room.storage.store[RESOURCE_ENERGY] || 0) < SUPPLY_TARGET && !paused[sponsorName];
}

// Console: expansion() prints budget, state and the best candidates.
function report(limit = 10) {
    const s = state();
    const cpu = budget();
    const lines = ['Expansion ' + (enabled() ? '' : '(disabled) ') + 'on ' + Game.shard.name,
        'CPU: shard ' + cpu.shard + ' - harasser ' + cpu.harasser + ' + room ' + cpu.avgRoom + ' (' + cpu.rooms + ' rooms, overhead ' +
        cpu.overhead + ') = ' + cpu.projected + ' vs cap ' + cpu.cap + ' (' + Math.round(CPU_MARGIN * 100) + '% of ' + cpu.limit + '): ' +
        (cpu.allowed ? 'room to expand' : 'no room to expand'),
        'GCL ' + Game.gcl.level + ', rooms here ' + myRooms().length + (s.gcl > Game.time ? ', GCL back-off until ' + s.gcl : ''),
        s.t ? 'In progress: ' + s.t + ' (' + s.st + ' since ' + s.since + ', sponsor ' + s.sp + ')' : 'Nothing in progress; next evaluation at ' + s.next,
        'Scanning: ' + (scanning() ? 'until ' + s.scan + ' (since ' + s.scanFrom + ', ' + s.cov + '% of the area known, ' + Math.round(setting('COVERAGE', COVERAGE) * 100) + '% needed)' : 'off') +
        ', scouting homes: ' + scoutHomes().join(', ') + ', sponsors: ' + sponsors().join(', ')];
    const list = candidates();
    lines.push('Candidates (' + list.filter(c => !c.reason).length + ' valid of ' + list.length + ' with a free controller):');
    for (const c of list.slice(0, limit)) {
        lines.push('  ' + c.room + ': ' + (c.reason ? c.reason : 'score ' + c.score + ' (distance ' + c.distance + ', remote sources ' + c.remote +
            (c.corner !== undefined ? ', highway exit ' + (c.highway ? 'yes' : 'no') + ', crossroads ' + c.corner + ' away' : '') +
            (Memory.expandIntel[c.room].p === undefined ? ', plan not checked yet' : '') + ')'));
    }
    console.log(lines.join('\n'));
    return list.length + ' candidates';
}

module.exports = {
    helpersOnStation, blockers, scanQueue, walkOrder, burstScoutTargets, BURST_SCOUTS, BURST_ROOMS,
    run, budget, sponsors, sponsorFit, scoutFit, scoutHomes, coverage, pickSponsor, candidates, invalidReason, score, remotePotential, planCheck, seasonBonus, cornerDistance,
    record, observe, observeRequest, scoutTargets, spawnOrder, claimed, claimFailed, pruneIntel, report, supplyWanted,
    onOwn, SEASON, parse, format, linear, around, unclaimable, ownerOf, HARASSER_KEY, CPU_MARGIN, HELPERS, HAULERS, COVERAGE, SCAN_PATIENCE, SPACING,
};
