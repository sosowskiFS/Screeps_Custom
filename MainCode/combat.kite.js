// combat.kite — where a non-combat creep steps to stay alive while armed hostiles chase it, and keep
// them chasing as long as it can.
//
// The old escape fled to the cheapest tile far enough away. A path cost did not tell a swamp step that
// holds a loaded hauler 5 ticks from one that does not, nor a pocket from open ground: creeps ran into
// swamps and corners and were caught there. Now, every tick, on plain data (pure, tested):
//   - hitAt (threatField): for every tile, the earliest tick any hostile can hit it. Each hostile walks
//     at its own speed (its fatigue on road, plain and swamp; our ramparts stop it), and hits within its
//     reach (ranged 3, melee 1) of where it stands. Attacks land where creeps stood at the start of a tick.
//   - the creep's own arrival tick on each tile (its fatigue: a step onto swamp keeps it there until
//     the fatigue is gone), expanding only tiles it is never hittable on for as long as it is there.
//   - for each first step, the region beyond it: the most time it could stand on one of its tiles before
//     being hittable (capped), plus a little for each tile in it it reaches safely (open ground over pockets), plus
//     havens (towers, guards) and safe exits. The best first step is taken; the next tick it looks again,
//     so it slides away just ahead of its chaser instead of bolting into a swamp or a corner.
// With nowhere safe at all, the step that is hittable latest. null: no step (it cannot move).

const TERRAIN = { road: 1, plain: 2, swamp: 10 };
const HORIZON = 30;          // ticks of its own travel looked ahead
const CAP = 25;              // time in hand counted at most, per tile
const GOOD = 1;              // every tile it reaches safely is room to run
const OPEN_WEIGHT = 0.1;     // per such tile beyond a step...
const OPEN_MAX = 200;        // ...up to this many. A chaser as fast as the creep keeps its time in hand the
                             // same across open ground (about 3 ticks), while a pocket the chaser must walk
                             // round to shows more for a while and then traps it: room to run decides.
const HAVEN_BONUS = 30;
const EXIT_BONUS = 10;
const NEVER = 0x7fff;

const NEIGHBOURS = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]];

// Ticks spent on a tile of this terrain cost before the next step (fatigue gone), at least 1.
function waitOn(cost, weight, power) {
    if (power <= 0) return NEVER;
    return Math.max(1, Math.ceil(cost * weight / power));
}

// Earliest tick each hostile group can stand on each tile: walk[k] (0 = wall or blocked for them),
// cost[k] the terrain cost (1, 2, 10). sources: [{ k, t0 }].
function arrival(cost, walk, sources, weight, power) {
    const at = new Int16Array(2500).fill(NEVER);
    const buckets = [];
    const push = (k, t) => { if (t < at[k]) { at[k] = t; (buckets[t] || (buckets[t] = [])).push(k); } };
    for (const s of sources) push(s.k, s.t0);
    for (let t = 0; t < buckets.length; t++) {
        const list = buckets[t];
        if (!list) continue;
        for (const k of list) {
            if (at[k] !== t) continue;
            const step = t + waitOn(cost[k], weight, power);
            if (step >= NEVER) continue;
            const x = (k / 50) | 0, y = k % 50;
            for (const [dx, dy] of NEIGHBOURS) {
                const nx = x + dx, ny = y + dy;
                if (nx < 0 || ny < 0 || nx > 49 || ny > 49) continue;
                const n = nx * 50 + ny;
                if (walk[n]) push(n, step);
            }
        }
    }
    return at;
}

// Square min filter (Chebyshev radius r): the earliest a hostile stands within r of each tile.
function within(at, r) {
    if (r <= 0) return at;
    const row = new Int16Array(2500), out = new Int16Array(2500);
    for (let x = 0; x < 50; x++) for (let y = 0; y < 50; y++) {
        let m = NEVER;
        for (let d = -r; d <= r; d++) { const yy = y + d; if (yy >= 0 && yy <= 49 && at[x * 50 + yy] < m) m = at[x * 50 + yy]; }
        row[x * 50 + y] = m;
    }
    for (let x = 0; x < 50; x++) for (let y = 0; y < 50; y++) {
        let m = NEVER;
        for (let d = -r; d <= r; d++) { const xx = x + d; if (xx >= 0 && xx <= 49 && row[xx * 50 + y] < m) m = row[xx * 50 + y]; }
        out[x * 50 + y] = m;
    }
    return out;
}

/**
 * hitAt[k]: the earliest tick (0 = now) a hostile can hit tile k.
 * room = { cost: Int8Array(2500) terrain cost or 0 for a wall, threatWalk: Uint8Array (1 = a hostile can stand there) }
 * threats = [{ x, y, reach, weight, power }]   x, y may lie just outside the room (seen across a border)
 */
function threatField(room, threats) {
    const hitAt = new Int16Array(2500).fill(NEVER);
    const groups = new Map();
    for (const t of threats) {
        const key = t.reach + '|' + t.weight + '|' + t.power;
        const g = groups.get(key) || { reach: t.reach, weight: t.weight, power: t.power, sources: [] };
        groups.set(key, g);
        const cx = Math.min(49, Math.max(0, t.x)), cy = Math.min(49, Math.max(0, t.y));
        // Across a border: on our edge tile once it has walked there.
        const out = Math.max(Math.abs(cx - t.x), Math.abs(cy - t.y));
        g.sources.push({ k: cx * 50 + cy, t0: out * waitOn(TERRAIN.plain, t.weight, t.power) });
    }
    for (const g of groups.values()) {
        const near = within(arrival(room.cost, room.threatWalk, g.sources, g.weight, g.power), g.reach);
        for (let k = 0; k < 2500; k++) if (near[k] < hitAt[k]) hitAt[k] = near[k];
    }
    return hitAt;
}

/**
 * The step to take: { dx, dy, hitIn } or null.
 * room = { cost, walk: Uint8Array (1 = the creep can stand there), firstBlocked: Set of tiles taken by
 *          creeps now, havens: Set of tiles, exits: Set of edge tiles it may leave by }
 * creep = { x, y, weight, power, fatigue }
 * hitAt = threatField(...)
 */
function plan(room, creep, hitAt) {
    const start = creep.x * 50 + creep.y;
    if (creep.power <= 0) return null;
    const startWait = 1 + Math.ceil((creep.fatigue || 0) / creep.power);
    const at = new Int16Array(2500).fill(NEVER);
    const first = new Int8Array(2500).fill(-1);
    const buckets = [];
    const push = (k, t, f) => {
        if (t >= at[k]) return;
        at[k] = t; first[k] = f;
        (buckets[t] || (buckets[t] = [])).push(k);
    };
    const neighbours = k => {
        const x = (k / 50) | 0, y = k % 50, out = [];
        NEIGHBOURS.forEach(([dx, dy], i) => {
            const nx = x + dx, ny = y + dy;
            if (nx >= 0 && ny >= 0 && nx <= 49 && ny <= 49) out.push([nx * 50 + ny, i]);
        });
        return out;
    };
    // Safe on a tile: off it before a hostile can hit it there.
    const safe = (k, arrive) => arrive + waitOn(room.cost[k], creep.weight, creep.power) - 1 < hitAt[k] ||
        (room.exits && room.exits.has(k) && arrive < hitAt[k]);   // an exit: gone the tick after
    let fallback = null;
    for (const [n, i] of neighbours(start)) {
        if (!room.walk[n] || (room.firstBlocked && room.firstBlocked.has(n))) continue;
        if (safe(n, startWait)) push(n, startWait, i);
        else {
            const slack = hitAt[n] - startWait;
            if (!fallback || slack > fallback.slack) fallback = { i, slack };
        }
    }
    for (let t = 0; t < buckets.length && t <= HORIZON; t++) {
        const list = buckets[t];
        if (!list) continue;
        for (const k of list) {
            if (at[k] !== t || (room.exits && room.exits.has(k))) continue;
            const next = t + waitOn(room.cost[k], creep.weight, creep.power);
            if (next > HORIZON) continue;
            for (const [n] of neighbours(k)) {
                if (n === start || !room.walk[n]) continue;
                if (safe(n, next)) push(n, next, first[k]);
            }
        }
    }
    const score = new Float64Array(8), best = new Float64Array(8).fill(-1), good = new Int16Array(8);
    let any = false;
    for (let k = 0; k < 2500; k++) {
        if (at[k] === NEVER || first[k] < 0) continue;
        any = true;
        let value = Math.min(CAP, hitAt[k] - at[k]);
        if (room.havens && room.havens.has(k)) value += HAVEN_BONUS;
        if (room.exits && room.exits.has(k)) value += EXIT_BONUS;
        const f = first[k];
        if (value > best[f]) best[f] = value;
        if (value >= GOOD) good[f]++;
    }
    if (any) {
        let pick = -1, top = -Infinity;
        for (let f = 0; f < 8; f++) {
            if (best[f] < 0) continue;
            score[f] = best[f] + OPEN_WEIGHT * Math.min(OPEN_MAX, good[f]);
            if (score[f] > top) { top = score[f]; pick = f; }
        }
        const [dx, dy] = NEIGHBOURS[pick];
        const n = (creep.x + dx) * 50 + creep.y + dy;
        return { dx, dy, hitIn: hitAt[n] - at[n] };
    }
    if (!fallback) return null;
    const [dx, dy] = NEIGHBOURS[fallback.i];
    return { dx, dy, hitIn: fallback.slack };
}

module.exports = { threatField, plan, waitOn, arrival, within, TERRAIN, HORIZON, NEVER };
