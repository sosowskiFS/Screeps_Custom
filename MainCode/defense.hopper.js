// defense.hopper — armed hostiles hopping on an exit beside our ramparts.
//
// shard2 E12N15: an unboosted ranger-healer (4 RANGED_ATTACK, 21 HEAL, 5,000 hits) stepped onto the north
// exit tile and back out every other tick, three layers of ramparts from the core. The drain rules held
// everything back: the towers called it drain bait (one volley, ~2,350, can't kill it, and it heals over
// the border), and no defenders were spawned (a border drain; and unboosted, so "the towers will do").
// But a creep that heals only itself out there gets 252 a tick, and loses more than that to every visit.
// What decides it is whether something waits across the border to heal it. So we look:
//   * update(room, armed): each tick (system.defense) notes every armed hostile within HOP_ZONE of an exit,
//     and, for the room it crosses into, the healing that waits within SUPPORT_RANGE of its crossing
//     (other hostiles with HEAL parts there). Seen by our own vision, else by the observer: observeRequest
//     asks for it (system.observers, ahead of its sweep).
//   * status: 'healer' (healing seen across within HEALER_KEEP ticks), 'clear' (looked within SEEN_CLEAR
//     ticks, none), or null (not seen: the old drain rules stand).
//   * clear hopper: the towers may shoot it on the exit tile and it isn't drain bait while what lands on it
//     a visit (net of its own healing then) beats a tick of its healing outside (tower.Operate). And
//     defendersWanted: unboosted defenders for the ramparts within range 3 of where it stands, as many as
//     a kill in two visits needs (at least 1), no more than there are such posts and MAX_DEFENDERS.
//     They don't boost against it (holdBoosts).
//   * healer across: the drain rules as before (a one-volley kill is still shot).
// Memory.hopWatch[room] = { hops: { id: [x, y, tick, hitsMax, heal] }, seen: { room: [tick, healTick, heal] } }
const runtimeCache = require('runtime.cache');

const HOP_ZONE = 2;          // tiles from an exit (tower drain bait's zone): it steps out from here
const RECENT = 20;           // ticks a hopper counts after it was last seen (defense.watch's quiet period)
const SEEN_CLEAR = 5;        // a look across with no healer counts this long
const HEALER_KEEP = 30;      // a healer seen across counts this long
const SUPPORT_RANGE = 4;     // a healer this close to its crossing heals it as soon as it steps out
const FIRE_RANGE = 3;
const MAX_DEFENDERS = 3;

// Tiles from the nearest exit, and which: [distance, exit direction].
function nearestSide(x, y) {
    const sides = [[y, TOP], [49 - x, RIGHT], [49 - y, BOTTOM], [x, LEFT]];
    return sides.reduce((a, b) => (b[0] < a[0] ? b : a));
}
// Where a hostile at (x, y) comes out over its nearest exit: { room, x, y } in the next room, or null.
function crossing(roomName, x, y) {
    const [, dir] = nearestSide(x, y);
    const exits = (Game.map && typeof Game.map.describeExits === 'function' && Game.map.describeExits(roomName)) || {};
    const room = exits[dir];
    if (!room) return null;
    if (dir === TOP) return { room, x, y: 49 };
    if (dir === BOTTOM) return { room, x, y: 0 };
    if (dir === LEFT) return { room, x: 49, y };
    return { room, x: 0, y };
}

// Healing a tick from its live HEAL parts (boosts counted).
function healOf(creep) {
    const power = typeof HEAL_POWER !== 'undefined' ? HEAL_POWER : 12;
    const table = typeof BOOSTS !== 'undefined' && BOOSTS.heal;
    return (creep.body || []).reduce((n, p) => {
        if (p.type !== HEAL || !(p.hits > 0)) return n;
        return n + power * (p.boost && table && table[p.boost] ? table[p.boost].heal : 1);
    }, 0);
}

function watchOf(roomName) {
    return Memory.hopWatch && Memory.hopWatch[roomName];
}

// Each tick, for a room of ours with towers: its armed hostiles (not whitelisted).
function update(room, armed) {
    const now = Game.time;
    let w = watchOf(room.name);
    for (const h of armed || []) {
        if (!h.body || !h.pos || nearestSide(h.pos.x, h.pos.y)[0] > HOP_ZONE) continue;
        if (!Memory.hopWatch) Memory.hopWatch = {};
        if (!w) w = Memory.hopWatch[room.name] = { hops: {}, seen: {} };
        w.hops[h.id] = [h.pos.x, h.pos.y, now, h.hitsMax, healOf(h)];
    }
    if (!w) return null;
    for (const id in w.hops) {
        if (now - w.hops[id][2] > RECENT) { delete w.hops[id]; continue; }
        // Not here, and not across the border in sight: killed (or gone on). E12N15's dead hopper still
        // had defenders spawned for it for the 20 ticks it was remembered.
        const c = crossing(room.name, w.hops[id][0], w.hops[id][1]);
        if (w.hops[id][2] !== now && c && Game.rooms[c.room] && !Game.getObjectById(id)) delete w.hops[id];
    }
    if (!Object.keys(w.hops).length) {
        delete Memory.hopWatch[room.name];
        return null;
    }
    // Look across every crossing in sight: other hostiles with HEAL near where it comes out (another
    // hopper too: two taking turns heal each other out there).
    const white = Memory.whiteList || [];
    const looked = Object.create(null);
    for (const id in w.hops) {
        const [x, y] = w.hops[id];
        const c = crossing(room.name, x, y);
        const there = c && Game.rooms[c.room];
        if (!there) continue;
        let heal = 0;
        for (const o of runtimeCache.find(there, FIND_HOSTILE_CREEPS)) {
            if (o.id === id || white.includes(o.owner && o.owner.username)) continue;
            if (Math.max(Math.abs(o.pos.x - c.x), Math.abs(o.pos.y - c.y)) > SUPPORT_RANGE) continue;
            heal += healOf(o);
        }
        looked[c.room] = Math.max(looked[c.room] || 0, heal);
    }
    for (const r in looked) {
        const seen = w.seen[r] || [0, 0, 0];
        w.seen[r] = looked[r] > 0 ? [now, now, looked[r]] : [now, seen[1], seen[2]];
    }
    for (const r in w.seen) if (now - w.seen[r][0] > HEALER_KEEP) delete w.seen[r];
    return w;
}

// What waits across the border from a hopper at (x, y): 'healer', 'clear' or null (not seen lately).
function statusAt(roomName, x, y) {
    const w = watchOf(roomName);
    const c = crossing(roomName, x, y);
    const seen = w && c && w.seen[c.room];
    if (!seen) return null;
    if (seen[1] && Game.time - seen[1] <= HEALER_KEEP) return 'healer';
    return Game.time - seen[0] <= SEEN_CLEAR ? 'clear' : null;
}

// This hostile is a hopper of this room with nothing to heal it across the border.
function clear(room, hostile) {
    const w = room && hostile && watchOf(room.name);
    const hop = w && w.hops[hostile.id];
    if (!hop || !hostile.pos || nearestSide(hostile.pos.x, hostile.pos.y)[0] > HOP_ZONE) return false;
    return statusAt(room.name, hostile.pos.x, hostile.pos.y) === 'clear';
}

// The towers may shoot it although it would step out to heal: nothing heals it there but itself, and a
// visit costs it more (net of its own healing in the room: `net`) than a tick out gives back.
function fireAt(room, hostile, net) {
    return clear(room, hostile) && net > healOf(hostile);
}

// Hoppers seen lately and what waits across from each: [{ id, x, y, hitsMax, heal, status }].
function hops(roomName) {
    const w = watchOf(roomName);
    if (!w) return [];
    return Object.keys(w.hops).map(id => {
        const [x, y, , hitsMax, heal] = w.hops[id];
        return { id, x, y, hitsMax, heal, status: statusAt(roomName, x, y) };
    });
}

// Walkable ramparts of ours (no building on the tile) within FIRE_RANGE of any of these tiles.
function postsNear(room, tiles) {
    const solid = new Set();
    const ramparts = [];
    for (const s of runtimeCache.find(room, FIND_STRUCTURES)) {
        if (s.structureType === STRUCTURE_RAMPART) { if (s.my) ramparts.push(s); }
        else if (s.structureType !== STRUCTURE_ROAD && s.structureType !== STRUCTURE_CONTAINER) solid.add(s.pos.x * 50 + s.pos.y);
    }
    return ramparts.filter(r => !solid.has(r.pos.x * 50 + r.pos.y) &&
        tiles.some(t => Math.max(Math.abs(r.pos.x - t.x), Math.abs(r.pos.y - t.y)) <= FIRE_RANGE));
}

// Unboosted defenders (of `each` ranged damage) to sit on the ramparts by a clear hopper: enough, with the
// towers, to kill it in two visits (each net of its own healing), at least 1, at most the posts in range
// of it and MAX_DEFENDERS. None while any hopper of the room has a healer across (or isn't seen yet), or
// with no rampart in range. Per room per tick.
function defendersWanted(room, each) {
    const list = hops(room.name);
    if (!list.length || list.some(h => h.status !== 'clear')) return 0;
    const posts = postsNear(room, list).length;
    if (!posts) return 0;
    const cap = Math.min(posts, MAX_DEFENDERS);
    const staffing = require('defense.staffing');
    const towers = runtimeCache.find(room, FIND_MY_STRUCTURES, { filter: { structureType: STRUCTURE_TOWER } })
        .filter(t => (t.store ? t.store[RESOURCE_ENERGY] || 0 : t.energy || 0) >= 10);
    let want = cap;
    for (const h of list) {
        const tower = towers.reduce((n, t) => n + staffing.towerDamage(Math.max(Math.abs(t.pos.x - h.x), Math.abs(t.pos.y - h.y))), 0);
        const live = Game.getObjectById(h.id);
        const lands = raw => (live && live.body ? staffing.effectiveDamage(live, raw) : raw) - (h.heal || 0);
        let n = 1;
        while (n < cap && 2 * lands(tower + n * Math.max(1, each || 0)) < (h.hitsMax || 0)) n++;
        want = Math.min(want, n);
    }
    return Math.max(1, want);
}

// Defenders hold their boosts while the room's only threats are clear hoppers on the border.
function holdBoosts(room) {
    const list = hops(room.name);
    if (!list.length || list.some(h => h.status !== 'clear')) return false;
    return !require('defense.watch').hasInnerHostile(room.name);
}

// Where a defender heads with the hopper out of the room: its last tile here, or null.
function anchor(roomName) {
    const list = hops(roomName).filter(h => h.status === 'clear');
    return list.length ? { pos: { x: list[0].x, y: list[0].y } } : null;
}

// A room to observe for roomName's observer: across the border from a hopper, when out of sight.
function observeRequest(roomName) {
    for (const h of hops(roomName)) {
        const c = crossing(roomName, h.x, h.y);
        if (c && !Game.rooms[c.room]) return c.room;
    }
    return null;
}

module.exports = { HOP_ZONE, SUPPORT_RANGE, crossing, update, statusAt, clear, fireAt, hops, postsNear, defendersWanted, holdBoosts, anchor, observeRequest };
