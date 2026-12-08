// combat.formation — four creeps moving as one 2x2 (creep.attackQuad).
//
//   cross    over a border as one: every member moves every tick, the same way, a row a tick through the
//            border (the front pair onto the exit tiles while the back pair closes up behind, then all on),
//            by a way planned through both rooms. Straight or diagonal: a wall on the far side is stepped
//            round, never walked into. Nobody is left standing on an exit tile, where the engine would carry
//            it back over at the end of the tick. E17N43 (shardX, 2026-12-08): in by pairs at 30-31,0-1, then
//            one step straight in for all four; 31,2 is a wall, so two moved and two didn't, the 2x2 tore, a
//            member left on the border went back over it, and the squad went out and in every ten ticks.
//   gather   forming up on four given tiles: each member to its own tile, the moves of all four settled
//            together each tick. A member in another's way changes places with it, or moves on ahead of it.
//            Walking each to its tile alone (Traveler, others as obstacles), one moved at a time, round the
//            others, or stood still until its path timed out.
//
// Positions over a border are counted in one frame, the room crossed from extended past its edge: the
// room crossed into at +49 along the way in. The exit row is one row of it, whichever side a member is on.
const OFFSETS = [[0, 0], [1, 0], [0, 1], [1, 1]];
const STEPS = [[0, 0], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]];
const CROSS_DEPTH = 8;         // forward steps searched for a way over
const EXIT_SWAMP = 20;         // what a swamp tile costs in a 2x2 on the exit row (a member slowed there is carried back)
const KEY = (x, y) => x + ',' + y;

// ---------------------------------------------------------------- one frame over the border
// cross: { into (TOP, RIGHT, BOTTOM or LEFT: the way over), from, to (room names) }.
function frame(cross) {
    const [dx, dy] = STEPS[cross.into];
    // Where along the way in a frame tile is: < 0 in `from`, 0 the exit row, > 0 in `to`.
    const edge = dx ? (dx > 0 ? 49 : 0) : (dy > 0 ? 49 : 0);
    const along = (X, Y) => ((dx ? X : Y) - edge) * (dx || dy);
    const lateral = (X, Y) => (dx ? Y : X);
    return {
        dx, dy, along, lateral,
        // A creep's frame position, or null (in neither room).
        of(c) {
            const p = c.pos, name = c.room ? c.room.name : p.roomName;
            if (name === cross.from) return { X: p.x, Y: p.y };
            if (name === cross.to) return { X: p.x + 49 * dx, Y: p.y + 49 * dy };
            return null;
        },
        inTo: (X, Y) => ({ x: X - 49 * dx, y: Y - 49 * dy }),
    };
}
// The cost of a frame tile for a member of a 2x2 (255: can't stand there). tileFrom / tileTo: (x, y) => cost in
// that room (255 blocked, 10 swamp, else plain); exit tiles must be open on both sides; nothing on another border.
function tileCost(f, tileFrom, tileTo, X, Y) {
    const lat = f.lateral(X, Y);
    if (lat < 1 || lat > 48) return 255;
    const a = f.along(X, Y);
    if (a < -48 || a > 48) return 255;
    if (a < 0) return tileFrom(X, Y);
    const t = f.inTo(X, Y);
    if (a > 0) return tileTo(t.x, t.y);
    return Math.max(tileFrom(X, Y), tileTo(t.x, t.y));
}
// The anchor (top left tile) of a 2x2 in the frame: its cost, or 255. On the exit row, swamp is dear: a member
// that steps onto it can't step on next tick and is carried back.
function anchorCost(f, tileFrom, tileTo, X, Y) {
    let cost = 0, exit = false, swamp = 0;
    for (const [ox, oy] of OFFSETS) {
        const c = tileCost(f, tileFrom, tileTo, X + ox, Y + oy);
        if (c >= 255) return 255;
        if (f.along(X + ox, Y + oy) === 0) exit = true;
        if (c >= 10) swamp++;
        cost = Math.max(cost, c);
    }
    return exit ? swamp * EXIT_SWAMP : 0;
}
// All four tiles in `to`, off its edge.
function landed(f, X, Y) { return OFFSETS.every(([ox, oy]) => f.along(X + ox, Y + oy) > 0); }
// The three ways forward (straight first).
function forward(into) {
    const [dx, dy] = STEPS[into];
    const out = [into];
    for (let d = 1; d <= 8; d++) if (d !== into && ((dx && STEPS[d][0] === dx) || (dy && STEPS[d][1] === dy))) out.push(d);
    return out;
}
// The way over for a 2x2 anchored at frame (X, Y): forward steps only (so no member is ever left on the exit row
// two ticks), every 2x2 on the way standable, to the first anchor all in `to`. Cheapest first (a diagonal costs a
// little, swamp on the exit row a lot), then landing nearest lateral `prefer`. { dirs, landing: { X, Y } } or null.
function crossPath(cross, tileFrom, tileTo, X, Y, prefer) {
    const f = frame(cross);
    const dirs = forward(cross.into);
    if (landed(f, X, Y)) return { dirs: [], landing: { X, Y } };
    let layer = new Map([[KEY(X, Y), { X, Y, cost: 0, dirs: [] }]]);
    for (let k = 0; k < CROSS_DEPTH && layer.size; k++) {
        const next = new Map(), done = [];
        for (const s of layer.values()) {
            for (const d of dirs) {
                const nX = s.X + STEPS[d][0], nY = s.Y + STEPS[d][1];
                const c = anchorCost(f, tileFrom, tileTo, nX, nY);
                if (c >= 255) continue;
                const n = { X: nX, Y: nY, cost: s.cost + c + (d === cross.into ? 0 : 1), dirs: s.dirs.concat(d) };
                const key = KEY(nX, nY), had = next.get(key);
                if (had && had.cost <= n.cost) continue;
                next.set(key, n);
            }
        }
        for (const n of next.values()) if (landed(f, n.X, n.Y)) done.push(n);
        if (done.length) {
            const off = n => (prefer === undefined ? 0 : Math.abs(f.lateral(n.X, n.Y) - prefer));
            done.sort((a, b) => a.cost - b.cost || off(a) - off(b));
            return { dirs: done[0].dirs, landing: { X: done[0].X, Y: done[0].Y } };
        }
        layer = next;
    }
    return null;
}
// The members as a 2x2 in the frame: { X, Y, off: { name: OFFSETS index } }, or null (torn, or out of both rooms).
function frameAnchor(members, f) {
    const at = members.map(c => f.of(c));
    if (at.some(p => !p)) return null;
    const X = Math.min(...at.map(p => p.X)), Y = Math.min(...at.map(p => p.Y));
    const off = {}, taken = new Set();
    for (let i = 0; i < members.length; i++) {
        const o = OFFSETS.findIndex(([ox, oy]) => at[i].X === X + ox && at[i].Y === Y + oy);
        if (o < 0 || taken.has(o)) return null;
        taken.add(o); off[members[i].name] = o;
    }
    return { X, Y, off };
}
// One tick of a crossing (cross: { into, from, to, since }). Every member moves the same way, or none does.
//   'done'     all four in `to`, off the exit row
//   'moved'    a step taken
//   'waiting'  a member slowed (fatigue), or the ones on the exit row carried back (they come back next tick)
//   'blocked'  no way on from here
//   'torn'     not a 2x2 any more
function crossStep(members, cross, tileFrom, tileTo, prefer) {
    const f = frame(cross);
    const a = frameAnchor(members, f);
    if (!a) return 'torn';
    if (landed(f, a.X, a.Y)) return 'done';
    // A member on the exit row on the `from` side was carried back (it stood there a tick): it can't step on from
    // there, and next tick it is carried over again. The rest wait for it.
    const back = members.some(c => { const p = f.of(c); return f.along(p.X, p.Y) === 0 && (c.room ? c.room.name : c.pos.roomName) !== cross.to; });
    if (back || members.some(c => c.fatigue > 0)) { hold(members); return 'waiting'; }
    const path = crossPath(cross, tileFrom, tileTo, a.X, a.Y, prefer);
    if (!path || !path.dirs.length) { hold(members); return 'blocked'; }
    for (const c of members) c.move(path.dirs[0]);
    return 'moved';
}
// Members held still on purpose this tick (creep.attackQuad.offEdge leaves them be: one stepped in alone tears it).
function hold(members) { for (const c of members) c._moved = true; }

// ---------------------------------------------------------------- forming up
// Which member goes to which tile: the order with the least walking in all (then the least for the slowest),
// members allowed only the tiles allowed(c, i) gives them. tiles: [{ x, y }] (OFFSETS order). { name: index }.
function assign(members, tiles, allowed = () => true) {
    const dist = (c, t) => Math.max(Math.abs(c.pos.x - t.x), Math.abs(c.pos.y - t.y));
    let best = null, bestSum = Infinity, bestMax = Infinity;
    const used = [], pick = [];
    (function go(i) {
        if (i === members.length) {
            const d = pick.map((t, j) => dist(members[j], tiles[t]));
            const sum = d.reduce((n, v) => n + v, 0), max = Math.max(0, ...d);
            if (sum < bestSum || (sum === bestSum && max < bestMax)) { bestSum = sum; bestMax = max; best = pick.slice(); }
            return;
        }
        for (let t = 0; t < tiles.length; t++) {
            if (used[t] || !allowed(members[i], t)) continue;
            used[t] = true; pick.push(t);
            go(i + 1);
            used[t] = false; pick.pop();
        }
    })(0);
    if (!best) return null;
    const out = {};
    members.forEach((c, j) => { out[c.name] = best[j]; });
    return out;
}
// One tick of forming up in `room`: each member (slots: { name: index into tiles }) toward its tile, by a path
// over `matrix` (tile costs, 255 blocked; our members are not obstacles to each other). Then the moves are
// settled together: two wanting each other's tiles change places; one whose next tile a member is leaving
// follows it; one stepping onto a member standing still (in place, or with no step of its own) changes places
// with it; two after one tile: the one with further to go. 'formed', 'moving' or 'waiting' (not all here).
function gather(members, room, tiles, slots, matrix) {
    const here = members.filter(c => (c.room ? c.room.name : c.pos.roomName) === room.name);
    const goal = c => tiles[slots[c.name]];
    const there = c => goal(c) && c.pos.x === goal(c).x && c.pos.y === goal(c).y;
    if (here.length === members.length && members.every(there)) return 'formed';
    const at = new Map(here.map(c => [KEY(c.pos.x, c.pos.y), c]));
    const dist = c => Math.max(Math.abs(c.pos.x - goal(c).x), Math.abs(c.pos.y - goal(c).y));
    // Round a member already in place if that costs little; through it (changing places) if not.
    const m = matrix.clone();
    for (const c of here) if (there(c) && m.get(c.pos.x, c.pos.y) < 255) m.set(c.pos.x, c.pos.y, Math.min(254, m.get(c.pos.x, c.pos.y) + 6));
    const movers = here.filter(c => goal(c) && !there(c)).sort((a, b) => dist(b) - dist(a));
    const next = new Map();
    for (const c of movers) {
        if (c.fatigue > 0) continue;
        const g = goal(c);
        if (dist(c) === 1) { next.set(c, { x: g.x, y: g.y }); continue; }
        const r = PathFinder.search(c.pos, { pos: new RoomPosition(g.x, g.y, room.name), range: 0 },
            { maxRooms: 1, maxOps: 2000, roomCallback: name => (name === room.name ? m : false) });
        if (r.path && r.path.length) next.set(c, { x: r.path[0].x, y: r.path[0].y });
    }
    const claimed = new Map();
    for (const c of movers) {
        const n = next.get(c);
        if (!n) continue;
        const k = KEY(n.x, n.y);
        if (claimed.has(k)) { next.delete(c); continue; }
        const o = at.get(k);
        if (o && o !== c && !next.has(o)) {
            // Standing still in its way: changes places with it (unless it can't move, or another follows into
            // this member's tile).
            const mine = KEY(c.pos.x, c.pos.y);
            if (o.fatigue > 0 || claimed.has(mine)) { next.delete(c); continue; }
            next.set(o, { x: c.pos.x, y: c.pos.y });
            claimed.set(mine, o);
        }
        claimed.set(k, c);
    }
    for (const [c, n] of next) c.move(c.pos.getDirectionTo(new RoomPosition(n.x, n.y, room.name)));
    return here.length === members.length ? 'moving' : 'waiting';
}
// The four tiles of a 2x2 at (x, y), in OFFSETS order.
function tilesAt(x, y) { return OFFSETS.map(([ox, oy]) => ({ x: x + ox, y: y + oy })); }
// Can every member move one tile `dir` as one (no fatigue; each tile it moves onto open, or a member's that
// moves on too)? ok(x, y): a member can stand there.
function canShift(members, dir, ok) {
    if (!dir || members.some(c => c.fatigue > 0 || (c.getActiveBodyparts && !c.getActiveBodyparts(MOVE)))) return false;
    const [dx, dy] = STEPS[dir];
    const mine = new Set(members.map(c => KEY(c.pos.x, c.pos.y)));
    return members.every(c => { const x = c.pos.x + dx, y = c.pos.y + dy; return mine.has(KEY(x, y)) || ok(x, y); });
}

module.exports = { OFFSETS, STEPS, frame, crossPath, crossStep, frameAnchor, landed, forward, assign, gather, tilesAt, canShift, hold };
