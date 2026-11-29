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
//   - for each step it can take, on its own, the territory it keeps: every tile it could reach from there
//     before any hostile could hit it (plan, territory), safe exits and havens counted extra. The step
//     keeping the most is taken, and the next tick it looks again, so it runs for open ground instead of
//     into a swamp, a corner or a dead end.
// With nowhere safe at all, the step that is hittable latest. null: no step (it cannot move).

const TERRAIN = { road: 1, plain: 2, swamp: 10 };
const HORIZON = 30;          // ticks of its own travel looked ahead
const HAVEN_BONUS = 30;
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
 * The step to take: { dx, dy, hitIn, score, safe } or null (safe: a step it can leave before it is
 * hittable there; score: the territory it keeps, 0 when not safe).
 * room = { cost, walk: Uint8Array (1 = the creep can stand there), firstBlocked: Set of tiles taken by
 *          creeps now, havens: Set of tiles, exits: Set of edge tiles it may leave by }
 * creep = { x, y, weight, power, fatigue }
 * hitAt = threatField(...)
 *
 * Each step it can take is scored on its own by the territory it keeps (territory): every tile the creep
 * could reach from that step, and leave, before any hostile could hit it there. That is what not being
 * trapped means: a step into a pocket keeps only the pocket, a step toward open ground keeps the open
 * ground and the pocket both. The tiles reached used to be shared out between the first steps in one
 * search, whichever got there first, and a pocket the chasers had not reached yet looked as good as
 * open ground: shard2 E39N36's harasser ran from the controller up into the dead end at 5,5 and was
 * surrounded there. Ties go to the step with the most time in hand. A safe exit into a room that is not
 * dangerous is worth EXIT_TERRITORY tiles (a border hop loses most chasers), a haven HAVEN_BONUS.
 */
const EXIT_TERRITORY = 150;
function plan(room, creep, hitAt) {
    if (creep.power <= 0) return null;
    const start = creep.x * 50 + creep.y;
    const startWait = 1 + Math.ceil((creep.fatigue || 0) / creep.power);
    let pick = null, fallback = null;
    const unsafe = [];
    for (let i = 0; i < NEIGHBOURS.length; i++) {
        const [dx, dy] = NEIGHBOURS[i];
        const nx = creep.x + dx, ny = creep.y + dy;
        if (nx < 0 || ny < 0 || nx > 49 || ny > 49) continue;
        const n = nx * 50 + ny;
        if (!room.walk[n] || (room.firstBlocked && room.firstBlocked.has(n))) continue;
        if (!safeOn(room, creep, hitAt, n, startWait)) {
            unsafe.push({ dx, dy, n });
            continue;
        }
        const t = territory(room, creep, hitAt, start, n, startWait);
        const score = t.count + (t.exit ? EXIT_TERRITORY : 0) + (t.haven ? HAVEN_BONUS : 0);
        const inHand = hitAt[n] - startWait;
        if (!pick || score > pick.score || (score === pick.score && inHand > pick.hitIn)) pick = { dx, dy, hitIn: inHand, score };
    }
    if (pick) return { dx: pick.dx, dy: pick.dy, hitIn: pick.hitIn, score: pick.score, safe: true };
    // Nowhere safe this tick: the step on the quickest way out of their reach (escapeCost: a tile it can
    // stand on safely, or a safe exit, over the border the tick it steps on it), a tick in reach on the way
    // counting double. Chased by something as fast as it and already in reach, it never gets clear on this
    // side: the border is the way out, and the hop costs its chaser the crossing. Only with neither in
    // HORIZON, the quickest way to firm ground: on firm ground it keeps moving every tick, and every step it
    // takes into a swamp holds it there for its chaser (shard2 E38N35's harasser waded north-west through
    // the swamp at 33,43, five ticks a step, and was shot down by a ranger keeping pace with it).
    // Firm ground used to end the search, and on plain ground every next tile is firm: shardX E18N44's
    // harasser, in reach of a 5 RANGED_ATTACK guardian, ran along the north edge away from the safe
    // E19N44 border two tiles off, and was shot to death going back and forth at 44,1 and 45,1.
    for (const u of unsafe) {
        const e = escapeCost(room, creep, hitAt, start, u.n, startWait);
        const better = !fallback || (e.out && !fallback.out) ||
            (!!e.out === !!fallback.out && (e.cost < fallback.cost || (e.cost === fallback.cost && hitAt[u.n] - startWait > fallback.slack)));
        if (better) fallback = { dx: u.dx, dy: u.dy, cost: e.cost, out: !!e.out, slack: hitAt[u.n] - startWait };
    }
    return fallback ? { dx: fallback.dx, dy: fallback.dy, hitIn: fallback.slack, score: 0, safe: false } : null;
}

// Ticks in reach on a tile: from arriving there (arrive) until it can step off (wait), those at or
// after the first tick a hostile can hit it there.
function hitTicks(room, creep, hitAt, k, arrive) {
    const leave = arrive + waitOn(room.cost[k], creep.weight, creep.power);
    return Math.max(0, leave - Math.max(arrive, hitAt[k]));
}
// From tile 'from' (arriving at 'arrive'): the cheapest way out of their reach, to a tile it can stand on
// safely or onto a safe exit (gone over the border the tick it gets there: no tick in reach on it),
// { cost, hits, time, out: true }, cost = time + ESCAPE_HIT a tick in reach. None within HORIZON: the
// cheapest way to firm ground (a tile off swamp, past 'from'), out false. The hits count the hostiles
// where they are; they follow, so time matters as much.
const ESCAPE_HIT = 1;            // a tick in reach costs this on top of the tick itself
function escapeCost(room, creep, hitAt, start, from, arrive) {
    const best = new Int32Array(2500).fill(0x7fffffff);
    const heap = [];
    const push = (cost, k, t, hits) => {
        if (cost >= best[k]) return;
        best[k] = cost;
        heap.push([cost, k, t, hits]);
        let i = heap.length - 1;
        while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; }
    };
    const pop = () => {
        const top = heap[0], last = heap.pop();
        if (heap.length) {
            heap[0] = last;
            let i = 0;
            for (;;) {
                const l = 2 * i + 1, r = l + 1;
                let m = i;
                if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
                if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
                if (m === i) break;
                [heap[m], heap[i]] = [heap[i], heap[m]];
                i = m;
            }
        }
        return top;
    };
    const isExit = k => !!(room.exits && room.exits.has(k));
    const h0 = isExit(from) ? 0 : hitTicks(room, creep, hitAt, from, arrive);
    push(h0 * ESCAPE_HIT + arrive, from, arrive, h0);
    let frontier = { cost: Infinity, hits: Infinity, time: Infinity };
    let firm = null;
    while (heap.length) {
        const [cost, k, t, hits] = pop();
        if (cost > best[k]) continue;
        if (isExit(k) || safeOn(room, creep, hitAt, k, t)) return { cost, hits, time: t, out: true };
        if (!firm && k !== from && room.cost[k] < TERRAIN.swamp) firm = { cost, hits, time: t, out: false };
        if (cost < frontier.cost) frontier = { cost, hits, time: t };
        const next = t + waitOn(room.cost[k], creep.weight, creep.power);
        if (next > HORIZON) continue;
        const x = (k / 50) | 0, y = k % 50;
        for (const [dx, dy] of NEIGHBOURS) {
            const nx = x + dx, ny = y + dy;
            if (nx < 0 || ny < 0 || nx > 49 || ny > 49) continue;
            const n = nx * 50 + ny;
            if (n === start || !room.walk[n]) continue;
            const nh = hits + (isExit(n) ? 0 : hitTicks(room, creep, hitAt, n, next));
            push(nh * ESCAPE_HIT + next, n, next, nh);
        }
    }
    return firm || frontier;
}

// On this tile from arrive: off it before a hostile can hit it there (an exit: gone the tick after).
function safeOn(room, creep, hitAt, k, arrive) {
    if (room.exits && room.exits.has(k)) return arrive < hitAt[k];
    return arrive + waitOn(room.cost[k], creep.weight, creep.power) - 1 < hitAt[k];
}

// The tiles the creep could reach from tile 'from' (arriving there at 'arrive') within HORIZON, each
// safely (safeOn): { count, exit, haven }. Its own tile now is not counted (it is leaving it).
function territory(room, creep, hitAt, start, from, arrive) {
    const at = new Int16Array(2500).fill(NEVER);
    const buckets = [];
    const push = (k, t) => { if (t < at[k]) { at[k] = t; (buckets[t] || (buckets[t] = [])).push(k); } };
    push(from, arrive);
    let count = 0, exit = false, haven = false;
    for (let t = 0; t < buckets.length && t <= HORIZON; t++) {
        const list = buckets[t];
        if (!list) continue;
        for (const k of list) {
            if (at[k] !== t) continue;
            count++;
            if (room.havens && room.havens.has(k)) haven = true;
            if (room.exits && room.exits.has(k)) { exit = true; continue; }   // gone over the border from here
            const next = t + waitOn(room.cost[k], creep.weight, creep.power);
            if (next > HORIZON) continue;
            const x = (k / 50) | 0, y = k % 50;
            for (const [dx, dy] of NEIGHBOURS) {
                const nx = x + dx, ny = y + dy;
                if (nx < 0 || ny < 0 || nx > 49 || ny > 49) continue;
                const n = nx * 50 + ny;
                if (n === start || !room.walk[n] || at[n] <= next) continue;
                if (safeOn(room, creep, hitAt, n, next)) push(n, next);
            }
        }
    }
    return { count, exit, haven };
}

module.exports = { escapeCost, territory, threatField, plan, waitOn, arrival, within, TERRAIN, HORIZON, NEVER };
