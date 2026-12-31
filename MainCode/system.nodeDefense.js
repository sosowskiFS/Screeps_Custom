"use strict";
// system.nodeDefense — an RCL8 room under attack by a player keeps its terminal nodes.
//
// A room trades past the four rooms sharing a side with it only through an active terminal node in one of them
// (system.attackDrain has the node's timers: 2,000,000 hits; destroyed, a new one after 500 ticks, active 5,000 ticks
// later). An attacker sends creeps to break all four and then waits by the ruins to kill each new one as it appears.
// shardX W1N9 (2026-12-30): Atanner had all four down, two unboosted creeps of 25 ATTACK standing at W1N8's ruin.
//
//   - Watch: while the room is under attack (and LINGER ticks after) its observer looks at each of the four rooms every
//     LOOK ticks (observeRequest; system.observers asks here first, on odd ticks only). note() keeps the node and the
//     fighters within FORCE tiles of it, once one of them is at it (REACH; a ruin counts as the node).
//   - Which one (choose): once anybody was seen at any of the four, the guards go to one room: a node still active and
//     being hit first, then any active one, then the nearest. One active node is enough to trade. They stay with it, also
//     while it grows back, until another active one is being hit and theirs isn't.
//   - What it takes (plan), for the fighters last seen there (nobody there now: the last seen at any of the four): our plain
//     room guards (combat.bodies.roomGuard, 5,600 energy, no boosts), the fewest that win the fight played out, MAX_PLAIN at
//     most. Against melee alone, one more than there are of them (outlook).
//     Too few: the T3 team that does (system.attackDrain.design). Nothing wins: nobody goes there.
//   - Who sends them (shares): one more than it takes (ASSIST; not against melee alone, where that one is in it already), half from the room under attack if its way out is clear
//     of the attackers (wayClear) and it has HOME_ENERGY and HOME_LIQUID, the rest by turns from our nearest rooms within MAX_WALK ticks of the node (helpers: not
//     under attack, HELPER_ENERGY stored). Without helpers the room sends all, and shut in, the helpers do.
//     Each is replaced in time to arrive before it dies.
//   - LOSSES killed on the way to or in one room within LOSS_WINDOW ticks: that room is left alone for as long.
// The creeps: creep.nodeDefender. Boost labs for T3 ones: boostNeeds (system.guardBoosts). Console: nodeDefense().
//
// Memory.nodeWatch[home] = { since, seen: last tick under attack, focus: room, lost: [[tick, room]], m: { creep: [its last tick, room] },
//   rooms: { room: { t: looked at, n: { x, y, h: hits, a: active, r: ruin } or null, f: packed bodies, u: tick they were seen } } }
const runtimeCache = require('runtime.cache');
const drain = require('system.attackDrain');

const LOOK = 20;
const LINGER = 1500;
const REACH = 3;
const FORCE = 10;
const RECENT = 1500;              // fighters seen this long ago are still taken to be about...
const EVIDENCE = 3000;            // ...and this long ago to be coming back
const FIGHT_TICKS = 80;
const SOUND = 0.6;                // of its hits the weakest must have left
const MAX_PLAIN = 4;
const ASSIST = 1;
const MAX_WALK = 600;
const HELPER_RANGE = 8;           // rooms
const HELPER_ENERGY = 50000;
const HOME_ENERGY = 40000;        // the room under attack: under this (batteries counted as what they crack to) its defenders need it all
const HOME_LIQUID = 15000;        // ...of that in energy: a factory cracks 50 a tick at most
const LEAD = 200;                 // ticks to spawn one, and to spare
const LOSSES = 4;
const LOSS_WINDOW = 1500;
const WALK_AGE = 3000, NO_WAY_AGE = 300;
const WAY_AGE = 20;
const DANGER = 6;                 // tiles from an attacker the way out keeps
const BOOST_KEEP = 3000;          // XKHO2 the room under attack keeps for its own defenders

function state() { return Memory.nodeWatch || (Memory.nodeWatch = {}); }
function mine(name) { const r = Game.rooms[name]; return !!(r && r.controller && r.controller.my); }
function attacked(name) { return (Memory.roomsUnderAttack || []).includes(name); }
function hasObserver(name) { return !!(Memory.observerList && Memory.observerList[name] && Memory.observerList[name].length); }
function log(home, text) { console.log('[nodes] ' + home + ': ' + text); }

// ---------------------------------------------------------------- what is seen
function armed(c) { return (c.body || []).some(p => p.hits > 0 && (p.type === ATTACK || p.type === RANGED_ATTACK || p.type === WORK)); }
function fighter(c) { return armed(c) || (c.body || []).some(p => p.type === HEAL || p.type === ATTACK || p.type === RANGED_ATTACK); }
// Where the node is, or stood: { x, y, h, a, r } or null.
function nodeOf(room) {
    const node = drain.nodeIn(room);
    if (node) return { x: node.pos.x, y: node.pos.y, h: node.hits, a: node.isActive() ? 1 : 0 };
    const ruin = room.find(FIND_RUINS).find(r => r.structure && r.structure.structureType === (typeof STRUCTURE_TERMINAL_NODE !== 'undefined' ? STRUCTURE_TERMINAL_NODE : 'terminalNode'));
    return ruin ? { x: ruin.pos.x, y: ruin.pos.y, h: 0, a: 0, r: 1 } : null;
}
// The fighters at the node, and those near enough to join in.
function attackersOf(room, node) {
    if (!node) return [];
    const near = (c, r) => Math.max(Math.abs(c.pos.x - node.x), Math.abs(c.pos.y - node.y)) <= r;
    const list = require('combat.intel').roomIntel(room).hostiles.filter(c => fighter(c) && near(c, FORCE));
    return list.some(c => armed(c) && near(c, REACH)) ? list : [];
}
function note(w, name) {
    const room = Game.rooms[name], old = w.rooms[name];
    if (!room || (old && Game.time - old.t < 5)) return;
    const n = nodeOf(room), foes = attackersOf(room, n);
    // One passing a sound node has done nothing yet.
    const at = foes.length && (!n.a || n.h < 2000000);
    w.rooms[name] = { t: Game.time, n, f: at ? foes.map(c => drain.pack(c.body)) : old && old.f, u: at ? Game.time : old && old.u };
}
function recent(r, age = RECENT) { return !!(r && r.f && r.u !== undefined && Game.time - r.u < age); }
// For system.observers: the one of the four not looked at for longest.
function observeRequest(home) {
    const w = state()[home];
    if (!w || Game.time % 2 === 0) return undefined;
    let best, oldest = Game.time - LOOK;
    for (const name of drain.around(home)) {
        const t = w.rooms[name] ? w.rooms[name].t : -Infinity;
        if (!Game.rooms[name] && t <= oldest && (best === undefined || t < oldest)) { best = name; oldest = t; }
    }
    return best;
}

// ---------------------------------------------------------------- what it takes
function unpack(list) {
    const body = [];
    for (const [type, boost, n] of list) for (let i = 0; i < n; i++) body.push({ type, boost: boost || undefined, hits: 100 });
    return { body, hits: 100 * body.length, hitsMax: 100 * body.length };
}
function made(parts, boosts = {}) { return { body: parts.map(type => ({ type, boost: boosts[type], hits: 100 })), hits: 100 * parts.length, hitsMax: 100 * parts.length }; }
// The fight played out (combat.skirmish.outlook). Without a ranged part among them, and ours as fast as they are, their melee
// lands only now and then: then one more of ours than of them does as well (tests/nodeGuards.test.js: two 20-ATTACK creeps chasing
// ours over swamp and round walls are killed by three plain guards every time without a loss; two lost now and then).
function slower(ours, foes) {
    const pace = c => {
        const move = c.body.reduce((n, p) => n + (p.type === MOVE && p.hits > 0 ? (p.boost ? 4 : 1) : 0), 0);
        return move / Math.max(1, c.body.filter(p => p.type !== MOVE).length);
    };
    return Math.min(...ours.map(pace)) < Math.min(1, Math.max(...foes.map(pace)));
}
function outlook(ours, foes) {
    const shot = foes.some(c => c.body.some(p => p.type === RANGED_ATTACK && p.hits > 0));
    const skirmish = require('combat.skirmish'), full = skirmish.outlook(ours, foes, 0, true);
    if (shot || slower(ours, foes) || full.verdict === 'win' || ours.length <= foes.filter(armed).length) return full;
    return skirmish.outlook(ours, foes, 0, false);
}
function plainBody() { return require('combat.bodies').roomGuard(5600); }
// { n, body, key, t3 } or null: nothing of ours beats them. Worked out once for each lot.
const plans = Object.create(null);
function plan(list, max) {
    const key = max + JSON.stringify(list);
    if (key in plans) return plans[key];
    if (Object.keys(plans).length > 50) for (const k in plans) delete plans[k];
    const foes = list.map(unpack), body = plainBody();
    for (let n = 1; n <= MAX_PLAIN; n++) {
        const r = outlook(Array.from({ length: n }, () => made(body)), foes);
        if (r.verdict === 'win' && r.ticks < FIGHT_TICKS && r.left >= SOUND) return (plans[key] = { n, body, key: 'plain', spare: foes.some(c => c.body.some(p => p.type === RANGED_ATTACK)) ? ASSIST : 0 });
    }
    const t3 = drain.design(list, max);
    return (plans[key] = t3 ? { n: t3.n, body: drain.escortBody(t3.b), key: t3.kind, t3: 1, spare: ASSIST } : null);
}
// Those to expect in that room: seen there lately, else the last seen at any of the four.
function expected(w, name) {
    if (recent(w.rooms[name])) return w.rooms[name].f;
    let last = null;
    for (const r of Object.values(w.rooms)) if (recent(r, EVIDENCE) && (!last || r.u > last.u)) last = r;
    return last && last.f;
}
function planFor(w, home, name) {
    const list = expected(w, name);
    return list ? plan(list, Game.rooms[home].energyCapacityAvailable) : null;
}

// ---------------------------------------------------------------- ways
const walks = Object.create(null);         // 'room>node room' -> { t, d, path }
let searched = 0;                          // one search a tick
// Ticks from that room's spawn to the node; Infinity: no way; undefined: not worked out yet.
function walk(from, w, name) {
    const node = w.rooms[name] && w.rooms[name].n, id = from + '>' + name + (node ? ':' + node.x + ',' + node.y : '');
    const hit = walks[id];
    if (hit && Game.time - hit.t < (hit.d === Infinity ? NO_WAY_AGE : WALK_AGE)) return hit.d;
    if (searched === Game.time) return hit && hit.d;
    const spawn = Object.values(Game.spawns).find(s => s.room.name === from);
    if (!spawn) return Infinity;
    searched = Game.time;
    const route = require('traveler').Traveler.findRoute(from, name, {});
    const goal = node ? { pos: new RoomPosition(node.x, node.y, name), range: 3 } : { pos: new RoomPosition(25, 25, name), range: 20 };
    const d = route ? require('system.autoAttack').walk(spawn.pos, goal, route, MAX_WALK) : Infinity;
    if (Object.keys(walks).length > 100) for (const k in walks) delete walks[k];
    walks[id] = { t: Game.time, d };
    return d;
}
// Can guards leave the room under attack for that one without passing the attackers?
const ways = Object.create(null);
function wayClear(home, name) {
    const id = home + '>' + name, hit = ways[id];
    if (hit && Game.time - hit.t < WAY_AGE) return hit.ok;
    const room = Game.rooms[home], foes = require('combat.tactics').armedThreats(room);
    let ok = true;
    if (foes.length) {
        const spawn = Object.values(Game.spawns).find(s => s.room.name === home);
        const dir = Object.entries(Game.map.describeExits(home) || {}).find(e => e[1] === name);
        const near = (x, y) => foes.some(c => Math.max(Math.abs(c.pos.x - x), Math.abs(c.pos.y - y)) <= DANGER);
        const goals = [];
        if (dir) {
            const terrain = room.getTerrain();
            for (let i = 1; i < 49; i++) {
                const [x, y] = dir[0] === '1' ? [i, 0] : dir[0] === '3' ? [49, i] : dir[0] === '5' ? [i, 49] : [0, i];
                if (!(terrain.get(x, y) & TERRAIN_MASK_WALL) && !near(x, y)) goals.push({ pos: new RoomPosition(x, y, home), range: 0 });
            }
        }
        const callback = () => {
            const m = require('traveler').Traveler.getStructureMatrix(room).clone();
            for (const c of foes) for (let x = Math.max(0, c.pos.x - DANGER); x <= Math.min(49, c.pos.x + DANGER); x++) for (let y = Math.max(0, c.pos.y - DANGER); y <= Math.min(49, c.pos.y + DANGER); y++) m.set(x, y, 255);
            return m;
        };
        ok = !!spawn && goals.length > 0 && !PathFinder.search(spawn.pos, goals, { maxRooms: 1, plainCost: 2, swampCost: 10, roomCallback: r => (r === home ? callback() : false) }).incomplete;
    }
    ways[id] = { t: Game.time, ok };
    return ok;
}
// Our rooms that could send guards there, nearest first: [{ room, d }].
function helpers(home, w, name, p) {
    const out = [], cost = require('combat.bodies').cost(p.body);
    for (const from in Game.rooms) {
        const room = Game.rooms[from];
        if (from === home || !mine(from) || attacked(from) || room.energyCapacityAvailable < cost || !room.storage || room.storage.store[RESOURCE_ENERGY] < HELPER_ENERGY) continue;
        if (Game.map.getRoomLinearDistance(from, name) > HELPER_RANGE || require('system.bait').isBait(from) || require('system.retire').retiring(from)) continue;
        if (p.t3 && !stocked(from, p)) continue;
        const d = walk(from, w, name);
        if (d <= MAX_WALK) out.push({ room: from, d });
    }
    return out.sort((a, b) => a.d - b.d);
}
// The boosts for one of them, in this room (the one under attack keeps some for its defenders).
function stocked(from, p) {
    const boosts = require('system.guardBoosts'), need = boosts.requirements(p.body), room = Game.rooms[from];
    if (!((Memory.labList && Memory.labList[from]) || []).length) return false;
    return Object.keys(need).every(r => boosts.stock(room, r) >= need[r] + (attacked(from) && r === RESOURCE_CATALYZED_KEANIUM_ALKALIDE ? BOOST_KEEP : 0));
}

// ---------------------------------------------------------------- which node
function resting(w, name) { return (w.lost || []).filter(l => l[1] === name && Game.time - l[0] < LOSS_WINDOW).length >= LOSSES; }
function closed(name) { const owner = require('system.expansion').ownerOf(name); return !!owner && !mine(name); }
function choose(home, w) {
    if (!Object.values(w.rooms).some(r => recent(r, EVIDENCE))) return null;
    const list = [];
    for (const name of drain.around(home)) {
        const r = w.rooms[name];
        if (!r || !r.n || closed(name) || resting(w, name) || !planFor(w, home, name)) continue;
        const d = walk(home, w, name);
        if (d === undefined) return w.focus || null;   // not all worked out yet (one search a tick)
        // From the room itself there may be no way out: then the nearest helper's.
        const far = d <= MAX_WALK ? d : Math.min(Infinity, ...helpers(home, w, name, planFor(w, home, name)).map(h => h.d + MAX_WALK));
        if (far === Infinity) continue;
        list.push({ name, d: far, rank: r.n.a && recent(r, LOOK * 5) ? 0 : r.n.a ? 1 : 2 });
    }
    list.sort((a, b) => a.rank - b.rank || a.d - b.d);
    const now = list.find(e => e.name === w.focus);
    return !list.length ? null : now && now.rank <= Math.max(1, list[0].rank) ? now.name : list[0].name;
}

// ---------------------------------------------------------------- the guards
function members(home) {
    const tick = runtimeCache.current(), all = tick.nodeDefenders || (tick.nodeDefenders = Object.create(null));
    if (all[home]) return all[home];
    return (all[home] = Object.values(Game.creeps).filter(c => c.memory && c.memory.priority === 'nodeDefender' && c.memory.nodeHome === home));
}
// For creep.nodeDefender: { room, node } to guard, or null: go home.
function jobOf(creep) {
    const w = state()[creep.memory.nodeHome];
    return w && w.focus ? { room: w.focus, node: w.rooms[w.focus] && w.rooms[w.focus].n } : null;
}
function energyIn(room) {
    const cracks = runtimeCache.find(room, FIND_MY_STRUCTURES, { filter: { structureType: STRUCTURE_FACTORY } }).length ? 10 : 0;
    return [room.storage, room.terminal].reduce((n, s) => n + (s ? (s.store[RESOURCE_ENERGY] || 0) + cracks * (s.store[RESOURCE_BATTERY] || 0) : 0), 0);
}
// How many each room keeps out: { room: n }.
function shares(home, w) {
    const p = planFor(w, home, w.focus), out = {};
    if (!p) return out;
    const help = helpers(home, w, w.focus, p), total = p.n + p.spare;
    const can = walk(home, w, w.focus) <= MAX_WALK && wayClear(home, w.focus) && energyIn(Game.rooms[home]) >= HOME_ENERGY && require('system.batteries').liquid(Game.rooms[home]) >= HOME_LIQUID && (!p.t3 || stocked(home, p)) &&
        Game.rooms[home].energyCapacityAvailable >= require('combat.bodies').cost(p.body);
    const own = !can ? 0 : help.length ? Math.ceil(total / 2) : total;
    if (own) out[home] = own;
    if (help.length) for (let i = 0; i < total - own; i++) { const h = help[i % help.length].room; out[h] = (out[h] || 0) + 1; }
    return out;
}
let ordered = { t: -1, n: {} };            // spawned this tick: not in Game.creeps yet
// Spawning hook (system.spawning): { body, name, memory, home } or null.
function spawnOrder(from) {
    for (const home in state()) {
        const w = state()[home];
        if (!w.focus || !mine(home)) continue;
        const share = shares(home, w)[from];
        if (!share) continue;
        const p = planFor(w, home, w.focus), lead = LEAD + (walk(from, w, w.focus) || 0);
        if (p.t3 && require('system.guardBoosts').labsReady(from, p.body.concat(...members(home).filter(c => c.memory.homeRoom === from && c.memory.nodeBoost && !c.memory.guardBoostDone).map(c => c.body.map(b => b.type))))) continue;
        const have = members(home).filter(c => c.memory.homeRoom === from && c.memory.kind === p.key && (c.spawning || c.ticksToLive === undefined || c.ticksToLive > lead)).length;
        if (have + (ordered.t === Game.time ? ordered.n[from + '>' + home] || 0 : 0) >= share) continue;
        const memory = { priority: 'nodeDefender', homeRoom: from, nodeHome: home, nodeRoom: w.focus, kind: p.key };
        if (p.t3) memory.nodeBoost = 1;
        return { body: p.body, name: 'nd' + Game.time.toString(36) + from + (ordered.t === Game.time ? 'b' + (ordered.n[from + '>' + home] || 0) : ''), memory, home };
    }
    return null;
}
function spawned(req) {
    if (ordered.t !== Game.time) ordered = { t: Game.time, n: {} };
    const id = req.memory.homeRoom + '>' + req.home;
    ordered.n[id] = (ordered.n[id] || 0) + 1;
    log(req.home, req.memory.homeRoom + ' sends a guard (' + req.memory.kind + ') to the node in ' + req.memory.nodeRoom);
}
// Boosts wanted at the rooms sending T3 ones, for system.guardBoosts: [{ home, need, lease }].
function boostNeeds() {
    const out = [];
    for (const home in state()) {
        const w = state()[home];
        if (!w.focus || !mine(home)) continue;
        const p = planFor(w, home, w.focus);
        if (!p || !p.t3) continue;
        const share = shares(home, w), req = require('system.guardBoosts').requirements;
        for (const from in share) {
            const own = members(home).filter(c => c.memory.homeRoom === from && c.memory.kind === p.key), need = {};
            const add = n => { for (const r in n) need[r] = (need[r] || 0) + n[r]; };
            for (let i = own.length; i < share[from]; i++) add(req(p.body));
            for (const c of own) if (!c.memory.guardBoostDone) add(req(c.body));
            if (Object.keys(need).length) out.push({ home: from, need, lease: true });
        }
    }
    return out;
}

// ---------------------------------------------------------------- every tick
function countLosses(home, w) {
    const alive = {};
    for (const c of members(home)) if (!c.memory.nodeOver) alive[c.name] = [Game.time + (c.spawning ? 1500 : c.ticksToLive || 0), c.memory.nodeRoom];
    for (const name in w.m || {}) {
        if (alive[name] || Game.creeps[name] || w.m[name][0] - Game.time <= 5) continue;
        w.lost = (w.lost || []).filter(l => Game.time - l[0] < LOSS_WINDOW).concat([[Game.time, w.m[name][1]]]);
        log(home, 'guard ' + name + ' killed (' + w.m[name][1] + ')');
    }
    w.m = alive;
}
function tick() {
    const all = state();
    for (const name of Memory.roomsUnderAttack || []) {
        const room = Game.rooms[name];
        if (!mine(name) || room.controller.level < 8 || !hasObserver(name) || require('system.bait').isBait(name) || !require('system.safeMode').armedPlayers(room).length) continue;
        if (!all[name]) { all[name] = { since: Game.time, rooms: {} }; log(name, 'under attack: watching the terminal nodes around'); }
        all[name].seen = Game.time;
    }
    for (const home in all) {
        const w = all[home];
        if (!mine(home) || Game.time - w.seen > LINGER) { delete all[home]; log(home, 'the watch on the terminal nodes is over'); continue; }
        for (const name of drain.around(home)) note(w, name);
        countLosses(home, w);
        if (w.focus && Game.time % 5) continue;
        const focus = choose(home, w);
        if (focus !== (w.focus || null)) {
            if (focus) { w.focus = focus; log(home, 'guarding the terminal node in ' + focus); } else delete w.focus;
        }
    }
}
// An error here must not stop the tick: the phases after it run the towers, spawns and creeps.
function run() {
    try { tick(); } catch (e) {
        Memory.nodeDefenseError = { t: Game.time, stack: String((e && e.stack) || e).slice(0, 600) };
        if (Game.time % 100 === 0) console.log('[nodes] ' + Memory.nodeDefenseError.stack);
    }
}
function report() {
    const lines = [];
    for (const home in state()) {
        const w = state()[home], p = w.focus && planFor(w, home, w.focus);
        lines.push(home + ': since ' + w.since + ', ' + (w.focus ? 'guarding ' + w.focus + ' with ' + members(home).length + ' (' + (p ? p.n + ' x ' + p.key : 'no plan') + ' needed; ' + JSON.stringify(shares(home, w)) + ')' : 'nobody seen at a node, or none we could hold'));
        for (const name in w.rooms) {
            const r = w.rooms[name];
            lines.push('  ' + name + ': ' + (!r.n ? 'no node seen' : r.n.r ? 'destroyed' : (r.n.a ? 'active, ' : 'growing back, ') + r.n.h + ' hits') + (r.u ? ', ' + r.f.length + ' attackers ' + (Game.time - r.u) + ' ticks ago' : '') + (resting(w, name) ? ', left alone after losses' : ''));
        }
    }
    return lines.join('\n') || 'no terminal nodes watched';
}

module.exports = { run, observeRequest, note, choose, plan, planFor, shares, helpers, wayClear, walk, jobOf, members, spawnOrder, spawned, boostNeeds, outlook, slower, report, LOOK, LINGER };
