// system.bait — decoy rooms beside our shardX rooms, to spend the attacker's time, not ours.
//
// Only the rooms directly north, east, south and west of a normally operated room of ours (realRooms: every
// room of ours that is no decoy, and the system.shardX targets, held or being reclaimed), which goes on mining
// them as remotes (system.remoteMining). Any other decoy is given up at the next report (release), freeing its
// GCL slot: they used to be claimed within 3 rooms of a target and all over the scouted map. One that
// system.expansion wants as a real room (its FIRST list) becomes one instead. Each decoy room
// that nobody else owns or reserves gets one cheap creep (creep.xBait): it claims the controller
// (1-source rooms too), then upgrades it. At RCL3 it builds a tower and keeps it supplied, then the
// room's whole planned base, one site at a time (base.builder.decoyNext): an empty decoy stopped
// drawing the attacker. Its spawns make only its own bait creep (keepLocal), one at a time, and it counts
// as nobody's home (isBait checks in system.spawning, remoteMining, roads, badRooms, guardSquads,
// energyFlow), to keep its CPU near nothing. No other creep is sent: no helpers, guards or quads, no
// safe mode (it would take the one-per-shard safe mode from the real targets).
//   - Its sponsor is the room beside it while that can spawn (localSponsor: h 'shardX:ROOM', ordered by shardX
//     itself); else a home on another shard, through the portal (the target's, or the one that scouted it).
//   - One creep per room at a time from its sponsor, and one from the room's own spawn: if both are
//     there they work side by side. A claimer (CLAIM_BODY, 600 ticks of life) is sent only where the
//     trip fits in its life; once the room is ours, replacements are KEEP_BODY (1,500 ticks).
//   - No creep while the controller's upgrade block (after an attack) outlasts the trip: it could
//     do nothing there.
//   - GCL: a claim only while the account has a free room slot, after the targets not held right
//     now (they need theirs to be reclaimed). Every home shard publishes its room count (rc in its
//     'xs' InterShardMemory entry); shardX adds its own, its claimers on the way, and reports the
//     free slots (bf), one kept back for the next expansion (EXPANSION_SLOTS). With no slot left, an expansion
//     has a decoy unclaimed for it (dropFor), and no decoy is claimed while it needs that slot (slotTaken). A
//     claim refused for GCL stops bait claims for GCL_BACKOFF ticks.
//   - The creep flees armed hostiles (combat.tactics.escape) and waits outside its room while they
//     are there, coming back once they leave: the attacker has to keep coming back for it.
//   - Never against a whitelisted player: a room they own, reserve or work in (remoteMining.friendAtWork) is
//     left to them.
//   - CPU: shardX has little of it. No new bait claims while its CPU governor sheds anything or its
//     bucket is under BUCKET_MIN; rooms already held keep their creep.
//   - Walled-in controllers: every bait creep breaking a way to the controller (creep.breach) notes
//     the hits still in the way (noteWalls). From DIG_HITS on (more than a claimer's one WORK part
//     breaks before it dies) the sponsor sends a deconstructor instead of a claimer (memory.dig,
//     digBody: WORK and MOVE only, no CLAIM, so it lives 1,500 ticks and not 600), the claimer there
//     stops (creep.xBait), and its replacement is ordered as it nears the end of its life (DIG_LEAD),
//     so one is always at the walls. Once the way is open the deconstructor goes and claimers come
//     back. shardX E26N31: ~80M hits of someone's old ramparts round the controller.
// shardX reports the rooms (bt: [{ r, t, h, e, cl, ub, n, k, wh }]) every 100 ticks; each room's sponsor
// (its shard) orders the creeps (system.shardX scheduleBait).
//
// Memory.bait (shardX) = { rooms: { room: { t: target, since, gone: unclaimed at } }, real: realRooms at the last report,
//                          block: { room: until }, gcl: until,
//                          wall: { room: { h: hits in the way, t: when noted } } }
const expansion = require('system.expansion');

const EXPANSION_SLOTS = 1;       // free GCL slots decoys leave to system.expansion
const BUCKET_MIN = 4000;
const GAP = 200;                 // between orders for one room
const GCL_BACKOFF = 5000;
const TICKS_PER_ROOM = 50;
const CLAIM_MARGIN = 50;         // ticks a claimer needs at the controller
// The ATTACK part (and the WORK part) break a way in when the controller is walled off
// (creep.breach): the attacker left our own old walls up round lost decoys' controllers.
const CLAIM_BODY = [CLAIM, WORK, CARRY, ATTACK, MOVE, MOVE, MOVE, MOVE];
const KEEP_BODY = [WORK, WORK, WORK, CARRY, CARRY, MOVE, MOVE, MOVE, MOVE, MOVE];
// From the room's own spawn, as large as the energy in the room pays for: its workers keep the spawns and
// extensions filled up to LOCAL_FULL (creep.xBait), and a spawn regains up to 300 by itself. 5 WORK empties
// a source as fast as it refills, so more would be wasted.
const LOCAL_UNIT = [WORK, CARRY, MOVE, MOVE];
const LOCAL_UNIT_COST = 250;
const LOCAL_MAX_UNITS = 5;
const LOCAL_FULL = LOCAL_UNIT_COST * LOCAL_MAX_UNITS;
const LOCAL_MIN = 300;           // what the room always gets back to
const LOCAL_CHECK = 10;          // ticks between looks at a decoy's spawns
const LOCAL_BUCKET = 1000;
// Deconstructors for walled-in controllers (see the header).
const DIG_HITS = 10000;          // in the way: more than a claimer breaks (50 a tick, ~200 ticks there)
const DIG_UNITS = 25;            // WORK+MOVE pairs at most: 1,250 hits a tick, full speed on plains
const DIG_UNIT_COST = 150;
const DIG_LEAD = 250;            // a deconstructor this close to its end (plus the trip) is replaced
const WALL_TTL = 20000;          // a note nobody has refreshed for this long is dropped

function state() {
    const s = Memory.bait || (Memory.bait = {});
    if (!s.rooms) s.rooms = {};
    if (!s.block) s.block = {};
    if (!s.wall) s.wall = {};
    return s;
}

function isBait(roomName) {
    const s = Memory.bait;
    return Game.shard.name === 'shardX' && !!(s && s.rooms && s.rooms[roomName]);
}

// A room with a controller: not a highway, not a source-keeper sector or its centre.
function controllerRoom(name) {
    const m = /^[WE](\d+)[NS](\d+)$/.exec(name);
    if (!m) return false;
    const x = Number(m[1]) % 10, y = Number(m[2]) % 10;
    return x !== 0 && y !== 0 && !(x >= 4 && x <= 6 && y >= 4 && y <= 6);
}

function body(claim) {
    return (claim ? CLAIM_BODY : KEEP_BODY).slice();
}

// A deconstructor as large as the home's capacity pays for: WORK and MOVE one for one (full speed
// on plains, as the claimer; it kites as the decoys do), WORK first so MOVE goes last when shot.
function digBody(capacity) {
    const n = Math.max(1, Math.min(DIG_UNITS, Math.floor((capacity || 0) / DIG_UNIT_COST)));
    return Array(n).fill(WORK).concat(Array(n).fill(MOVE));
}

function me() {
    for (const name in Game.creeps) return Game.creeps[name].owner.username;
    return undefined;
}

function baitCreeps() {
    return Object.values(Game.creeps).filter(c => c.memory.priority === 'xBait');
}
// Rooms that have a creep of their own (baitLocal), once a tick: keepLocal asks for every decoy spawn (about
// 45 on shardX), each scanning every creep.
let localTick = -1, localRooms = new Set();
function localHeld() {
    if (localTick !== Game.time) {
        localTick = Game.time;
        localRooms = new Set(baitCreeps().filter(c => c.memory.baitLocal).map(c => c.memory.destination));
    }
    return localRooms;
}

// Estimated trip from the target's sponsor to the room: the scouted trip from that home, else the
// target's plus 50 a room.
function trip(t, name) {
    const tag = Memory.xs && Memory.xs.tag && Memory.xs.tag[name];
    if (tag && tag.t !== undefined && tag.h === t.h) return tag.t;
    return (t.t || 300) + expansion.linear(t.r, name) * TICKS_PER_ROOM;
}

function mine(name) {
    const room = Game.rooms[name];
    return !!(room && room.controller && room.controller.my);
}

// Directly north, east, south or west of each other.
function beside(a, b) {
    const p = expansion.parse(a), q = expansion.parse(b);
    return !!p && !!q && Math.abs(p.x - q.x) + Math.abs(p.y - q.y) === 1;
}

// The rooms decoys may stand beside: ours, no decoys, not being retired; and the targets, lost ones too (they are
// reclaimed, and their decoys stay meanwhile).
function realRooms(targets) {
    const out = new Set(targets.map(t => t.r));
    for (const name of Object.keys(Game.rooms)) {
        if (mine(name) && !isBait(name) && !require('system.retire').retiring(name)) out.add(name);
    }
    return Array.from(out);
}

// Is this room worth a decoy creep: ours, or beside a real room (as of the last report)?
function wanted(name) {
    const real = state().real;
    return !real || mine(name) || real.some(r => beside(r, name));
}

// The real room beside this one that sends its creeps itself: an open way there, a spawn, energy for the
// body, a storage, not under attack and with its own essential creeps. The best stocked one, or null.
function localSponsor(name, real, cost) {
    let best = null;
    for (const r of real) {
        const room = Game.rooms[r];
        if (!mine(r) || !beside(r, name) || !room.storage || !(room.energyCapacityAvailable >= cost)) continue;
        if (!Object.values((Game.map.describeExits && Game.map.describeExits(r)) || {}).includes(name)) continue;
        if ((Memory.roomsUnderAttack || []).includes(r) || !room.find(FIND_MY_SPAWNS).length) continue;
        if (!require('spawn.essentials').ok(room)) continue;
        if (!best || room.energyAvailable > best.energyAvailable) best = room;
    }
    return best && best.name;
}
const bodyCost = parts => parts.reduce((n, p) => n + BODYPART_COST[p], 0);

// One room as a bait room for sponsor t ({ r, h, e, t }), with trip k: its entry, or null.
function entryFor(name, t, k, ctx) {
    const s = state();
    if (ctx.taken.has(name) || !controllerRoom(name) || s.block[name]) return null;
    if (require('system.badRooms').isBad(name) || !require('room.status').open(name)) return null;
    const room = Game.rooms[name], c = room && room.controller;
    let cl = 0;
    if (c) {
        if (c.my) {
            if (!s.rooms[name] || s.rooms[name].gone !== undefined) return null;      // one of our real rooms, or just given up
            cl = 1;
        } else if (c.owner || (c.reservation && c.reservation.username !== ctx.user)) return null;
    } else if (room) return null;
    else {
        const intel = Memory.expandIntel && Memory.expandIntel[name];
        if (!intel || !intel.n || intel.k || intel.o || (intel.r && intel.r !== ctx.user)) return null;
    }
    if (!cl && (require('system.remoteMining').ceded(name) || expansion.job(name))) return null;
    const near = localSponsor(name, ctx.real, bodyCost(cl ? KEEP_BODY : CLAIM_BODY));
    if (!near && !t.h) return null;
    const far = k;
    if (near) k = 2 * TICKS_PER_ROOM;
    if (!cl && k + CLAIM_MARGIN > CREEP_CLAIM_LIFE_TIME) return null;
    // A deconstructor near its end doesn't count: its replacement is on the way by the time it dies.
    const n = ctx.creeps.filter(cr => cr.memory.destination === name &&
        !(cr.memory.dig && cr.ticksToLive !== undefined && cr.ticksToLive <= k + DIG_LEAD)).length;
    const entry = { r: name, t: t.r, h: near ? 'shardX:' + near : t.h, e: t.e, cl, k, n };
    if (c && c.upgradeBlocked > 0) entry.ub = c.upgradeBlocked;
    if (!cl && s.wall[name]) entry.wh = s.wall[name].h;
    // How far along a held one is (a focus shift picks the furthest, system.shardX shiftFocus).
    // and its sources: only a 2-source room can become the focus.
    if (cl) { entry.lv = c.level; entry.pg = c.progress || 0; entry.ns = room.find(FIND_SOURCES).length; }
    // Who would build it up from another shard, were it made the focus.
    if (cl && near && t.h) entry.sp = [t.h, far];
    return entry;
}

function report(targets) {
    const s = state(), user = me();
    const real = s.real = realRooms(targets);
    const taken = new Set(real);
    const creeps = baitCreeps();
    const ctx = { taken, user, creeps, real };
    const out = [];
    for (const name of Object.keys(s.block)) if (Game.time >= s.block[name]) delete s.block[name];
    for (const name of Object.keys(s.wall)) if (Game.time - s.wall[name].t > WALL_TTL) delete s.wall[name];
    for (const name of Object.keys(s.rooms)) {
        // Owned rooms are always visible: gone from sight means lost.
        if (!mine(name) && (s.rooms[name].gone !== undefined || !creeps.some(c => c.memory.destination === name))) delete s.rooms[name];
    }
    if (!targets.length) return out;     // no claim or done mode
    const tags = (Memory.xs && Memory.xs.tag) || {};
    for (const r of real) {
        const p = expansion.parse(r);
        if (!p) continue;
        const target = targets.find(t => t.r === r);
        for (const [dx, dy] of [[0, -1], [1, 0], [0, 1], [-1, 0]]) {
            const name = expansion.format(p.x + dx, p.y + dy);
            if (out.some(o => o.r === name)) continue;
            // A real room that is no target (system.expansion) has no home on another shard: the one that scouted
            // the decoy's room, if any.
            const tag = tags[name] || {};
            const t = target || { r, h: tag.t === undefined ? undefined : tag.h, e: tag.e, t: tag.t };
            const entry = entryFor(name, t, trip(t, name), ctx);
            if (entry) out.push(entry);
        }
    }
    return out.sort((a, b) => b.cl - a.cl || a.k - b.k);
}

// A decoy is given up in two steps. giveUp clears what is kept for it and marks it (gone); leave, every tick, tears it
// down and unclaims it. Its structures can only be destroyed while the room is ours, and left standing they stay ours:
// the room stays in sight (25 rooms and 644 structures after 2026-12-30), and the walls round the controller keep our
// own reservers out. Containers and roads stay, for mining it as a remote.
const LEAVE_PER_TICK = 25;       // destroyed a tick, all rooms together (0.2 CPU each)
const LEAVE_MAX = 50;            // ticks: unclaimed anyway (nothing can be destroyed while others' creeps are there)
// Every shardX room has a neutral terminal node, first in the list: it can't be destroyed, and the teardown used to stop at it.
const NODE = typeof STRUCTURE_TERMINAL_NODE !== 'undefined' ? STRUCTURE_TERMINAL_NODE : 'terminalNode';
const KEPT = () => new Set([STRUCTURE_CONTROLLER, STRUCTURE_CONTAINER, STRUCTURE_ROAD, NODE, 'terminalNode']);
function giveUp(name) {
    const s = state(), room = Game.rooms[name];
    // Still ours for now: the mark stays until the next report after, or it would pass for a normal room.
    s.rooms[name].gone = Game.time;
    // Its sites would still count toward the 100 allowed.
    for (const site of room.find(FIND_MY_CONSTRUCTION_SITES)) site.remove();
    for (const key of ['basePlan', 'baseBuild', 'baseMigrate']) if (Memory[key]) delete Memory[key][name];
    // From now on a remote like any other: reserved to be mined, and not guarded as a room of ours.
    if (Memory.remoteIntel && Memory.remoteIntel[name]) delete Memory.remoteIntel[name].b;
    if (Memory.remoteLost && Memory.remoteLost[name] && Memory.remoteLost[name].decoy) delete Memory.remoteLost[name];
    return true;
}

// Destroys what stands in a room of ours but containers and roads, at most budget of them: { standing, destroyed }.
function strip(room, budget = LEAVE_PER_TICK) {
    const kept = KEPT(), standing = room.find(FIND_STRUCTURES).filter(s => !kept.has(s.structureType));
    let destroyed = 0;
    for (const s of standing) {
        if (destroyed >= budget) break;
        if (typeof s.destroy === 'function' && s.destroy() === OK) destroyed++;   // refused: others' creeps about, or not ours to destroy
    }
    return { standing: standing.length, destroyed };
}

// shardX, every tick: see giveUp.
function leave() {
    const rooms = Memory.bait && Memory.bait.rooms;
    let budget = LEAVE_PER_TICK;
    for (const name in rooms) {
        if (rooms[name].gone === undefined || rooms[name].left || !mine(name)) continue;
        const room = Game.rooms[name];
        if (Game.time - rooms[name].gone < LEAVE_MAX) {
            const { standing, destroyed } = strip(room, budget);
            budget -= destroyed;
            if (standing) continue;       // again next tick
        }
        const result = room.controller.unclaim();
        if (result === OK) rooms[name].left = Game.time;
        else console.log('[shardX] decoy ' + name + ': unclaim failed (' + result + ')');
    }
}

// The decoys we hold, but those just given up.
function held() {
    const rooms = state().rooms;
    return Object.keys(rooms).filter(name => mine(name) && rooms[name].gone === undefined);
}

// No GCL slot left for an expansion's room: one decoy gives up its own. One next to that room if there is one
// (sharing an edge first), then the lowest level, the nearest. The room unclaimed, or null.
function dropFor(target) {
    const near = name => (beside(name, target) ? 0 : expansion.linear(name, target) <= 1 ? 1 : 2);
    const level = name => Game.rooms[name].controller.level || 0;
    const list = held().sort((a, b) => near(a) - near(b) || level(a) - level(b) || expansion.linear(a, target) - expansion.linear(b, target));
    const name = list.find(giveUp);
    if (!name) return null;
    const text = '[shardX] decoy ' + name + ' unclaimed: its GCL slot goes to ' + target;
    console.log(text);
    if (Game.notify) Game.notify(text);
    return name;
}

// The free GCL slots left are all an expansion's, on its way to claim: no decoy claim may take one.
function slotTaken() {
    const pending = expansion.pendingClaims();
    return pending > 0 && !!Game.gcl && expansion.roomsOwned() + pending >= Game.gcl.level;
}

// shardX, before each report: decoys beside no real room are given up. Not while there are no targets (none
// read from shard2, or no claim going): then nothing says which rooms count. Returns the rooms unclaimed.
function release(targets) {
    const s = state(), out = [];
    if (!targets.length) return out;
    let real = realRooms(targets);
    const far = () => held().filter(name => !real.some(r => beside(r, name)));
    // First the ones that become real rooms: the decoys beside those stay.
    for (const name of far()) {
        if (!expansion.takeOver(name, real)) continue;
        delete s.rooms[name];
        require('base.builder').markPromoted(name);
        real = realRooms(targets);
        const text = '[shardX] decoy ' + name + ' is a normal room now';
        console.log(text);
        if (Game.notify) Game.notify(text);
    }
    for (const name of far()) if (giveUp(name)) out.push(name);
    if (out.length) {
        const text = '[shardX] ' + out.length + ' decoy(s) beside none of our rooms unclaimed: ' + out.join(', ');
        console.log(text);
        if (Game.notify) Game.notify(text);
    }
    return out;
}

// shardX: free room slots for bait claims (see the header). homeCounts: rc of each home shard,
// undefined when unknown.
function freeSlots(homeCounts, targets, progress) {
    const s = state();
    if (s.gcl && Game.time < s.gcl) return 0;
    if (!Game.gcl) return 0;
    if (Game.cpu && Game.cpu.bucket < BUCKET_MIN) return 0;
    if (require('runtime.cpuGovernor').shedLevel() > 0) return 0;
    const owned = homeCounts.reduce((a, b) => a + (b || 0), 0) +
        Object.values(Game.rooms).filter(r => r.controller && r.controller.my).length;
    const unheld = targets.filter(t => !(progress[t.r] && progress[t.r].cl)).length;
    const claiming = baitCreeps().filter(c => c.getActiveBodyparts(CLAIM) &&
        !(Game.rooms[c.memory.destination] && Game.rooms[c.memory.destination].controller.my)).length;
    const spare = expansion.enabled() ? EXPANSION_SLOTS + expansion.pendingClaims() : 0;
    return Math.max(0, Game.gcl.level - owned - unheld - claiming - spare);
}

// The sponsor's shard (shardX itself for a room beside one that can spawn): which bait rooms to order a creep
// for now. bt: shardX's report; free: its bf; here
// and homes: this shard and its home rooms; inFlight: our bait creeps still on this shard; queued:
// destinations of bait orders waiting to spawn; last: per-room order times (updated); busy: homes
// with an order already waiting (the spawn queue holds one per home: at most one more each).
function due(bt, free, here, homes, inFlight, queued, last, busy = []) {
    const used = new Set(busy);
    let claims = inFlight.filter(c => c.memory.claim).length + queued.filter(q => q.claim).length;
    const out = [];
    for (const b of bt || []) {
        const [shard, home] = String(b.h).split(':');
        if (shard !== here || !homes.includes(home) || used.has(home)) continue;
        if (b.n || inFlight.some(c => c.memory.destination === b.r) || queued.some(q => q.r === b.r)) continue;
        // Walled in past what a claimer breaks: a deconstructor (no claim, no GCL slot, and the
        // controller's upgrade block doesn't stop it).
        const dig = !b.cl && (b.wh || 0) >= DIG_HITS;
        if (!dig && (b.ub || 0) > b.k) continue;          // blocked past its arrival
        if (Game.time - (last['b:' + b.r] || 0) < GAP) continue;
        if (!b.cl && !dig) {
            if (claims >= (free || 0)) continue;
            claims++;
        }
        last['b:' + b.r] = Game.time;
        used.add(home);
        const memory = { priority: 'xBait', destination: b.r, baitFor: b.t, homeRoom: home, claim: b.cl || dig ? 0 : 1 };
        if (here !== 'shardX') memory.xShard = { c: b.e };     // through the portal
        if (dig) memory.dig = 1;
        out.push({ home, memory });
    }
    return out;
}

// A decoy's spawn keeps one creep of its own going, on the same job. Not while armed hostiles are in the
// room (it would be shot leaving the spawn; the creep flees them anyway). A sponsor's creep does not
// count: they work alongside each other. True when one was ordered.
const localOrdered = Object.create(null);    // room -> tick: a new creep is not in Game.creeps until next tick
function keepLocal(spawn) {
    if (Game.time % LOCAL_CHECK !== 0 || spawn.spawning) return false;
    const room = spawn.room, name = room.name;
    if (localOrdered[name] === Game.time || Game.cpu.bucket < LOCAL_BUCKET || !spawn.isActive()) return false;
    if (localHeld().has(name)) return false;
    if (require('combat.tactics').armedThreats(room).length) return false;
    if (room.energyAvailable < LOCAL_MIN) return false;
    const mark = state().rooms[name];
    const memory = { priority: 'xBait', destination: name, baitFor: mark && mark.t, homeRoom: name, claim: 0, baitLocal: 1 };
    if (spawn.spawnCreep(localBody(room.energyAvailable), 'xb' + name + Game.time, { memory }) !== OK) return false;
    localOrdered[name] = Game.time;
    return true;
}

// The body this much energy pays for; what is left over from the last unit adds a CARRY and a MOVE.
function localBody(energy) {
    const units = Math.min(LOCAL_MAX_UNITS, Math.floor(energy / LOCAL_UNIT_COST));
    const parts = [];
    for (let n = 0; n < units; n++) parts.push(...LOCAL_UNIT);
    if (units < LOCAL_MAX_UNITS && energy - units * LOCAL_UNIT_COST >= 100) parts.push(CARRY, MOVE);
    return parts;
}

function noteBlock(roomName, until) {
    state().block[roomName] = until;
}

function noteGcl() {
    state().gcl = Game.time + GCL_BACKOFF;
}

function claimed(roomName, target) {
    const s = state();
    s.rooms[roomName] = { t: target, since: Game.time };
    delete s.wall[roomName];
}

// shardX: the hits still between a bait creep and its room's controller (creep.breach left), 0 once
// the way is open.
function noteWalls(roomName, hits) {
    const s = state();
    if (hits > 0) s.wall[roomName] = { h: hits, t: Game.time };
    else delete s.wall[roomName];
}

module.exports = { isBait, wanted, realRooms, beside, localSponsor, release, held, leave, strip, LEAVE_MAX, dropFor, slotTaken, keepLocal, localBody, LOCAL_FULL, LOCAL_MIN, LOCAL_CHECK, report, freeSlots, due, body, digBody, noteBlock, noteGcl, claimed, noteWalls, controllerRoom, state,
    CLAIM_BODY, KEEP_BODY, GAP, EXPANSION_SLOTS, BUCKET_MIN, DIG_HITS, DIG_LEAD };
