// combat.skirmish — an attack squad (creep.attackQuad) against creeps that come for it in the open: raiders, his own
// or an ally's, off the ramparts and able to walk up to it. The siege rules (threatened, safest) are about spots in
// reach of posted defenders; against a force that follows they backed off a step at a time.
//
// shardX E7N12 (2026-12-16, 9348534-9348584): three T3 creeps of Totalschaden's came in by the west border, 34 ticks
// off. The dismantler squad worked on until they were four tiles away, backed into a dead end behind the ramparts,
// and then left in single file (walkOut), each member by its own path, through them. All four died, no kill.
//
//   foes(room, members)      the force: armed creeps (and their healers) off the ramparts that can walk to the squad
//   outlook(members, force)  the fight played out: 'win', 'lose' or 'even' (nobody dies)
//   kite(...)                the next step that keeps every member out of their melee's reach, with room to go on
//   flight(...)              the way over a border they can't cut off, and how many ticks there are to spare
// Pure geometry and arithmetic: the orders are creep.attackQuad's (openFight).
const siege = require('combat.siege');
const staffing = require('defense.staffing');
const intel = require('combat.intel');
const { STEPS } = require('combat.formation');

const PLAY_TICKS = 80;
const MARGIN = 1.15;          // their damage taken this much over
const WEAK = 300;             // a force doing less than this a tick, unboosted, is left to the siege rules
const KITE_STEPS = 12;        // steps looked ahead when keeping away
const RANGED_REACH = 4;       // a ranged creep shoots the tick after from this far: a step, then 3
const MELEE_REACH = 2;

function boosted(c) { return (c.body || []).some(p => p.boost); }
// Steps from the creeps to every tile (several sources; our members are no obstacle). The room's own creeps walk
// over its ramparts, anyone else's don't.
function walkMap(v, creeps, owns) {
    const dist = new Int16Array(2500).fill(-1), queue = [];
    for (const c of creeps) { const k = siege.KEY(c.pos.x, c.pos.y); if (dist[k] < 0) { dist[k] = 0; queue.push(k); } }
    for (let i = 0; i < queue.length; i++) {
        const [x, y] = siege.XY(queue[i]);
        for (let d = 1; d <= 8; d++) {
            const nx = x + STEPS[d][0], ny = y + STEPS[d][1];
            if (nx < 0 || ny < 0 || nx > 49 || ny > 49) continue;
            const k = siege.KEY(nx, ny);
            if (dist[k] >= 0 || !(siege.standable(v, k) || (owns && v.ramparted.has(k) && !v.blocking.has(k) && !v.fixed.has(k) && v.terrain[k] !== 1))) continue;
            dist[k] = dist[queue[i]] + 1;
            queue.push(k);
        }
    }
    return dist;
}
// Armed creeps and their healers off the ramparts, worth the name of a force: boosted, or WEAK damage a tick in all.
function roamers(room, v) {
    const white = Memory.whiteList || [];
    const list = room.find(FIND_HOSTILE_CREEPS).filter(h => {
        if (h.owner && white.includes(h.owner.username)) return false;
        const s = intel.assess(h);
        return (s.dps > 0 || s.heal > 0) && !v.ramparted.has(siege.KEY(h.pos.x, h.pos.y));
    });
    const dps = list.reduce((n, h) => n + intel.assess(h).dps, 0);
    return dps > 0 && (dps >= WEAK || list.some(h => intel.assess(h).dps > 0 && boosted(h))) ? list : [];
}
// Those of them that can walk to the border on `side` without crossing a rampart (not behind his walls): they can
// meet a squad coming in. His own walk his ramparts, but one behind them is a defender the siege rules weigh.
function atBorder(v, creeps, side) {
    const out = [];
    for (const owns of [true, false]) {
        const list = creeps.filter(h => !!(h.owner && h.owner.username === v.owner) === owns);
        if (!list.length) continue;
        const d = walkMap(v, list, false);
        for (let i = 0; i < 50; i++) {
            const [x, y] = side === 1 ? [i, 0] : side === 5 ? [i, 49] : side === 7 ? [0, i] : [49, i];
            if (d[siege.KEY(x, y)] >= 0) { out.push(...list); break; }
        }
    }
    return out;
}
// The force in the room, or null: { creeps, melee, ranged (walkMap of each kind), near (steps to the squad) }.
function foes(room, members, v) {
    const all = roamers(room, v);
    if (!all.length) return null;
    const own = h => !!(h.owner && h.owner.username === v.owner);
    // Those who can get to it without crossing a rampart: steps to a tile beside one of ours. His own walk his ramparts,
    // but one behind them is a defender: the siege rules weigh it (threatened). Counted as one in the open, E7N12's
    // boosted defenders a tile inside the wall drew both squads into kiting for a thousand ticks, firing at nothing,
    // and one up to the wall beside the rest of them and his six towers (shardX, 9358440-9359464, 2026-12-17).
    const maps = [true, false].map(side => { const list = all.filter(h => own(h) === side); return { list, dist: list.length ? walkMap(v, list, false) : null }; });
    const at = members.map(c => siege.KEY(c.pos.x, c.pos.y));
    const creeps = [].concat(...maps.map(m => (m.dist && at.some(k => m.dist[k] >= 0) ? m.list : [])));
    if (!creeps.some(h => intel.assess(h).dps > 0)) return null;
    const dps = creeps.reduce((n, h) => n + intel.assess(h).dps, 0);
    if (dps < WEAK && !creeps.some(boosted)) return null;
    const of = test => {
        const out = new Int16Array(2500).fill(999);
        for (const side of [true, false]) {
            const list = creeps.filter(h => own(h) === side && test(intel.assess(h)));
            if (!list.length) continue;
            const d = walkMap(v, list, side);
            for (let k = 0; k < 2500; k++) if (d[k] >= 0 && d[k] < out[k]) out[k] = d[k];
        }
        return out;
    };
    const melee = of(s => s.melee > 0), ranged = of(s => s.ranged > 0);
    return { creeps, melee, ranged, near: Math.min(...at.map(k => Math.min(melee[k], ranged[k]))) };
}

// ---------------------------------------------------------------- the fight played out
// Damage takes parts front to back and healing refills from the back (defense.staffing.effectiveDamage).
function fighter(c) {
    const body = c.body.map(p => ({ type: p.type, boost: p.boost, hits: p.hits === undefined ? 100 : p.hits }));
    return { body, hits: body.reduce((n, p) => n + p.hits, 0), max: body.length * 100, out: null };
}
function output(f) {
    if (f.out) return f.out;
    const out = { melee: 0, ranged: 0, heal: 0 };
    for (const p of f.body) {
        if (p.hits <= 0) continue;
        if (p.type === ATTACK) out.melee += 30 * intel.boostOf(p, 'attack');
        else if (p.type === RANGED_ATTACK) out.ranged += 10 * intel.boostOf(p, 'rangedAttack');
        else if (p.type === HEAL) out.heal += 12 * intel.boostOf(p, 'heal');
    }
    return (f.out = out);
}
function land(f, raw, heal) {
    const hits = f.hits - staffing.effectiveDamage(f, raw);
    f.hits = hits <= 0 ? 0 : Math.min(f.max, hits + heal);
    let left = f.hits;
    for (let p = f.body.length - 1; p >= 0; p--) { f.body[p].hits = Math.max(0, Math.min(100, left)); left -= 100; }
    f.out = null;
}
// All our fire on one of them at a time (the one that dies soonest to a volley's raw), all of theirs on our weakest,
// each side's healing on the one under fire. towers: raw on a member where it stands (the towers, and his defenders
// on the ramparts in reach of it: creep.attackQuad.openFight). closeIn: their melee counted
// (a squad with no reach of its own to keep away with). friends: another squad of ours beside it, which adds its
// fire (not its healing: that goes to its own first). The bodies are copied.
function outlook(members, creeps, towers = 0, closeIn = false, friends = []) {
    const ours = members.map(fighter), theirs = creeps.map(fighter);
    const support = friends.reduce((n, c) => n + output(fighter(c)).ranged, 0);
    const ease = f => staffing.rawNeeded(f, f.hits);
    ours.sort((a, b) => ease(a) - ease(b));
    // left: the share of its hits our weakest ends with.
    const left = () => Math.max(0, Math.min(...ours.map(f => f.hits / f.max)));
    const start = theirs.length;
    for (let t = 0; t < PLAY_TICKS; t++) {
        const alive = theirs.filter(f => f.hits > 0);
        if (!alive.some(f => output(f).melee + output(f).ranged > 0)) return { verdict: 'win', ticks: t, left: left() };
        const focus = alive.sort((a, b) => ease(a) - ease(b))[0];
        const sum = (list, k) => list.reduce((n, f) => n + output(f)[k], 0);
        const raw = (sum(alive, 'ranged') + (closeIn ? sum(alive, 'melee') : 0)) * MARGIN + towers;
        const dealt = sum(ours, 'ranged') + support, theirHeal = sum(alive, 'heal'), heal = sum(ours, 'heal');
        land(focus, dealt, theirHeal);
        land(ours[0], raw, heal);
        if (ours[0].hits <= 0) return { verdict: 'lose', ticks: t, left: 0 };
    }
    return { verdict: theirs.filter(f => f.hits > 0).length < start ? 'win' : 'even', ticks: PLAY_TICKS, left: left() };
}
// The one to fire on: of those in reach, the one our fire finishes soonest against the healing that reaches it
// (kept once chosen, unless another is clearly quicker).
function focus(members, creeps, kept) {
    const range = (a, b) => Math.max(Math.abs(a.pos.x - b.pos.x), Math.abs(a.pos.y - b.pos.y));
    let best = null, least = Infinity;
    for (const h of creeps) {
        const raw = members.reduce((n, c) => n + (range(c, h) <= 3 ? intel.assess(c).ranged : 0), 0);
        if (!raw) continue;
        const heal = creeps.reduce((n, o) => { const r = range(o, h), s = intel.assess(o); return n + (r <= 1 ? s.heal : r <= 3 ? s.rangedHeal : 0); }, 0);
        const f = { body: h.body, hits: h.hits };
        const net = staffing.effectiveDamage(f, raw) - heal;
        const ticks = staffing.rawNeeded(f, h.hits) / raw * (net > 0 ? 1 : 4) * (h.id === kept ? 0.7 : 1);
        if (ticks < least) { least = ticks; best = h; }
    }
    return best;
}

// ---------------------------------------------------------------- moving
// Breadth first over 2x2 anchors in time, from `from`: ok(tile, step): may a member stand there after `step` moves.
// Returns { at: step of each anchor (-1), prev }.
function sweep(v, from, ok, limit, blocked) {
    const at = new Int16Array(2500).fill(-1), prev = new Int32Array(2500).fill(-1);
    const start = siege.KEY(from.x, from.y), queue = [start];
    at[start] = 0;
    const open = new Map();
    const free = (x, y) => {
        const k = siege.KEY(x, y);
        if (!open.has(k)) open.set(k, x >= 1 && y >= 1 && x <= 47 && y <= 47 && siege.footprint(x, y, 2).every(t => siege.standable(v, t) && !(blocked && blocked.has(t))));
        return open.get(k);
    };
    for (let i = 0; i < queue.length; i++) {
        const [x, y] = siege.XY(queue[i]), n = at[queue[i]] + 1;
        if (n > limit) continue;
        for (let d = 1; d <= 8; d++) {
            const nx = x + STEPS[d][0], ny = y + STEPS[d][1], k = siege.KEY(nx, ny);
            if (nx < 1 || ny < 1 || nx > 47 || ny > 47 || at[k] >= 0 || !free(nx, ny) || !siege.footprint(nx, ny, 2).every(t => ok(t, n))) continue;
            at[k] = n; prev[k] = queue[i];
            queue.push(k);
        }
    }
    return { at, prev };
}
function firstStep(from, prev, k) {
    const start = siege.KEY(from.x, from.y);
    let at = k;
    while (prev[at] >= 0 && prev[at] !== start) at = prev[at];
    const [x, y] = siege.XY(at);
    return STEPS.findIndex(([dx, dy]) => dx === x - from.x && dy === y - from.y);
}
// The step (direction, 0: stay) that keeps every member out of their melee's reach, toward where there is most room
// to go on. towers: map of raw, worth a little. null: their melee is nowhere near.
function kite(v, from, force, towers, blocked) {
    const near = (x, y, n = 0) => Math.min(...siege.footprint(x, y, 2).map(t => force.melee[t])) - n;
    if (near(from.x, from.y) > MELEE_REACH) return null;
    // Each step a tick; the chaser steps too. Caught at once everywhere: the step that leaves the most room anyway.
    for (const reach of [MELEE_REACH, MELEE_REACH - 1, -99]) {
        const s = sweep(v, from, (t, n) => force.melee[t] - (n - 1) > reach, KITE_STEPS, blocked);
        let best = -1, score = -Infinity;
        for (let k = 0; k < 2500; k++) {
            if (s.at[k] < 1) continue;
            const [x, y] = siege.XY(k);
            const value = Math.min(near(x, y, s.at[k]), 8) * 2 + s.at[k] - towers[k] / 400;
            if (value > score) { score = value; best = k; }
        }
        if (best >= 0) return firstStep(from, s.prev, best);
    }
    return 0;
}
// The way out they can't cut off: to an anchor against a border (exits: { direction: true } to use) with every member
// ahead of their reach all the way. { x, y, side, dir (first step; 0: there), spare: ticks in hand } or null.
// Nearest first; prefer: a side worth PREFERRED more steps.
const PREFERRED = 10;
function flight(v, from, force, exits, prefer, blocked) {
    const clear = t => Math.min(force.melee[t] - MELEE_REACH, force.ranged[t] - RANGED_REACH);
    const sideOf = (x, y) => (x === 1 ? 7 : y === 1 ? 1 : x === 47 ? 3 : y === 47 ? 5 : 0);
    const open = (x, y, side) => {
        const out = siege.footprint(x, y, 2).map(siege.XY).filter(([tx, ty]) => (side === 7 ? tx === 1 : side === 1 ? ty === 1 : side === 3 ? tx === 48 : ty === 48))
            .map(([tx, ty]) => [tx + STEPS[side][0], ty + STEPS[side][1]]);
        return out.every(([tx, ty]) => siege.standable(v, siege.KEY(tx, ty)));
    };
    for (const spare of [8, 4, 2, 0]) {
        const s = sweep(v, from, (t, n) => clear(t) - n >= spare, 120, blocked);
        let best = null, score = Infinity;
        for (let i = 1; i <= 47; i++) for (const [x, y] of [[1, i], [47, i], [i, 1], [i, 47]]) {
            const k = siege.KEY(x, y);
            if (s.at[k] < 0) continue;
            const side = sideOf(x, y);
            if (!exits[side] || !open(x, y, side)) continue;
            const c = s.at[k] - (side === prefer ? PREFERRED : 0);
            if (c < score) { score = c; best = { x, y, side, dir: s.at[k] ? firstStep(from, s.prev, k) : 0, spare, steps: s.at[k] }; }
        }
        if (best) return best;
    }
    return null;
}

module.exports = { boosted, atBorder, roamers, foes, outlook, focus, kite, flight, walkMap, WEAK };
