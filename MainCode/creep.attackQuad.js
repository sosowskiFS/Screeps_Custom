// creep.attackQuad — one controller issues every action of an attack squad (system.attackQuads), once a tick.
//
//   boosting   at home, every part T3-boosted (attackBoost: no window, no leaving short; the labs are the
//              guard quads' leases, held for the attack for its whole assault: system.guardBoosts)
//   travel     single file to the staging room next to the target (the plan's side)
//   staging    a 2x2 against the border, then in by pairs (creep.guardQuad.breach); or a border hop
//   siege      a 2x2 in the target room: picks a spot, fires, heals, and backs off when it can't hold
//   out        back over the border by pairs, to reset next door
//
// Safety, every tick (combat.siege.liveMap): what can land on each member next tick (the towers, and
// every armed hostile within one step of reach, boosts counted), through its boosted TOUGH, against
// the healing of the whole quad on it. A spot where that is beaten is never stood on or walked
// through: the quad moves to another spot it can hold for the same target, or another barrier of the
// plan, or has the plan shifted away from the defenders set up there. A member under RESET_HITS, or
// the squad losing hits LOSING_TICKS ticks running (split fire the healing doesn't keep up with),
// backs the whole quad off to the safest spot (out of the room if none is safe) until all are healed.
//
// Targets, in order: creeps in range not on a rampart (armed ones first); its structures with no rampart over them
// that the quad can get to; the plan's barriers (the way in); then the ramparts over its towers, its
// spawns, the rest. Mass attack when beside the target or when it does more.
// Ramparts are never walked on, open or not: the target room's matrix blocks every one.
const attack = require('system.attackQuads');
const siege = require('combat.siege');
const boosts = require('system.guardBoosts');
const guard = require('creep.guardQuad');
const intel = require('combat.intel');
const staffing = require('defense.staffing');
const formation = require('combat.formation');

const OFFSETS = siege.OFFSETS;
const STEPS = [[0, 0], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]];
const RESET_HITS = 0.6;       // a member under this share of its hits: the squad backs off
const RESUME_HITS = 0.95;     // ...until every member is back over this
const LOSING_TICKS = 3;       // the squad's hits falling this many ticks running (with a member under LOSING_FLOOR)
const LOSING_FLOOR = 0.85;
const SHOCK = 0.2;            // a member losing this share of its hits in one tick: back off at once
const CALM_TICKS = 5;         // ticks with nobody losing hits before a reset ends
const SURPRISE_MAX = 3;       // danger estimates scaled up at most this much after hits beyond them
const SURPRISE_DECAY = 0.98;  // ...easing back by this a tick
const HOP_HITS = 0.7;         // a hopper under this stays next door until healed
const EXPIRING = 60;          // a squad this close to its end lets the next one in
const AGED_TTL = 5;
const SWITCH_HOLD = 50;       // ticks after a switch of breach before it switches again
const STALL_TICKS = 30;
const DISMANTLE_FLOOR = 0.85; // a dismantler heals (and stops dismantling) once a member is below this       // still, its wall out of reach, this long: that wall is given up (stalled)           // a member gone with this little life left aged out (not killed)
// Lower first; anything else is 2. His storage and terminal are never broken (combat.siege.spared: looted in
// the camp phase), only the ramparts over them, after every other.
const BREAK_PRIORITY = { tower: 0, spawn: 1, storage: 9, terminal: 9 };
const NEAR_STEPS = 40;        // "immediately accessible": an unramparted structure the quad can get to without breaking anything
const NEARBY_STEPS = 10;      // ...this close, for dismantlers any spot that holds will do (otherwise only one its healing alone covers)
// Spots are judged on 25% more than the damage seen coming: a member that drops even once loses its front
// TOUGH until healed back to full, and the next volley lands on it in full.
const SAFETY = 1.25;

let tick = -1, handled = new Set(), views = {};
function begin() { if (tick !== Game.time) { tick = Game.time; handled = new Set(); views = {}; } }
function view(room) { return views[room.name] || (views[room.name] = siege.viewOf(room)); }
function pos(x, y, room) { return new RoomPosition(x, y, room); }
function range(a, b) { return guard.range(a, b); }
function ordered(list) { return list.slice().sort((a, b) => (a.memory.attackSlot || 0) - (b.memory.attackSlot || 0)); }
function healOf(c) { return intel.assess(c).heal; }
function hostileCreeps(room) {
    const white = Memory.whiteList || [];
    return room.find(FIND_HOSTILE_CREEPS).filter(h => !(h.owner && white.includes(h.owner.username)));
}

// ---------------------------------------------------------------- the target room's grids
// Footprint matrix of anchors (2x2 at x..x+1, y..y+1) in a room we have a view of: every rampart, wall,
// structure, source, mineral and controller blocks, and so does any creep not ours (dynamic).
function anchorGrid(room, v, members, opts = {}) {
    const own = new Set(members.map(c => c.name));
    const creeps = new Set();
    if (opts.dynamic !== false) for (const c of room.find(FIND_CREEPS)) if (!own.has(c.name)) creeps.add(siege.KEY(c.pos.x, c.pos.y));
    const m = new PathFinder.CostMatrix();
    for (let x = 0; x < 50; x++) for (let y = 0; y < 50; y++) {
        if (!siege.anchorOk(x, y, 2)) { m.set(x, y, 255); continue; }
        let cost = 0;
        for (const t of siege.footprint(x, y, 2)) {
            if (!siege.standable(v, t) || creeps.has(t)) { cost = 255; break; }
            cost = Math.max(cost, v.terrain[t] === 2 ? 10 : 2);
        }
        if (cost < 255 && opts.unsafe && opts.unsafe(x, y)) cost = opts.keep && opts.keep(x, y) ? cost : 255;
        if (cost < 255 && opts.risk) cost = Math.min(254, cost + opts.risk(x, y));
        m.set(x, y, cost);
    }
    return m;
}
// Single tiles (for re-forming): ramparts and structures block, exits too.
function tileGrid(room, v, exits = false) {
    const m = new PathFinder.CostMatrix();
    for (let x = 0; x < 50; x++) for (let y = 0; y < 50; y++) {
        const k = siege.KEY(x, y);
        const edge = x === 0 || y === 0 || x === 49 || y === 49;
        m.set(x, y, !siege.standable(v, k) || (edge && !exits) ? 255 : v.terrain[k] === 2 ? 10 : 2);
    }
    return m;
}
// Each member's place in the 2x2 (c._off, an OFFSETS index): where it stands when the members form a
// 2x2 in any order (pairs coming in over a border land in whatever order), else its slot order.
function fit(members) {
    const room = members[0].room.name;
    const xs = members.map(c => c.pos.x), ys = members.map(c => c.pos.y);
    const x = Math.min(...xs), y = Math.min(...ys);
    const taken = new Set();
    const formed = members.every(c => {
        if (c.room.name !== room) return false;
        const i = OFFSETS.findIndex(([dx, dy]) => c.pos.x === x + dx && c.pos.y === y + dy);
        if (i < 0 || taken.has(i)) return false;
        taken.add(i); c._off = i; return true;
    });
    if (!formed) members.forEach((c, i) => { c._off = i; });
    return formed ? { x, y } : null;
}
function off(c) { return OFFSETS[c._off !== undefined ? c._off : 0]; }
function anchorOf(members) {
    const box = fit(members);
    return box ? pos(box.x, box.y, members[0].room.name) : null;
}
// Form up on anchor (x, y) of the target room, never over a rampart (combat.formation.gather: each member to
// the tile nearest it, all four moves settled together). The tiles each member takes are kept (q.form) while
// the anchor is the same, so members don't trade tiles back and forth.
function assemble(members, room, v, x, y, q) {
    const tiles = formation.tilesAt(x, y);
    let f = q && q.form;
    if (!f || f.room !== room.name || f.x !== x || f.y !== y || members.some(c => !f.slots || f.slots[c.name] === undefined)) {
        f = { room: room.name, x, y, slots: formation.assign(members, tiles) };
        if (q) q.form = f;
    }
    const m = tileGrid(room, v);
    const own = new Set(members.map(c => c.name));
    for (const c of room.find(FIND_CREEPS)) if (!own.has(c.name)) m.set(c.pos.x, c.pos.y, 255);
    return formation.gather(members, room, tiles, f.slots, m);
}
// Tile costs in room `name` for a member of the squad (255 blocked, 10 swamp, 2 plain), for crossing a border:
// the target as we see it (every rampart and structure blocks, and every creep not ours); next door, its tiles
// (combat: creep.guardQuad.grid); a room out of sight, its terrain.
function tilesIn(name, members, o) {
    const room = Game.rooms[name];
    if (room && name === o.target) {
        const v = view(room);
        const own = new Set(members.map(c => c.name));
        const others = new Set(room.find(FIND_CREEPS).filter(c => !own.has(c.name)).map(c => siege.KEY(c.pos.x, c.pos.y)));
        return (x, y) => {
            const k = siege.KEY(x, y);
            return !siege.standable(v, k) || others.has(k) ? 255 : v.terrain[k] === 2 ? 10 : 2;
        };
    }
    if (room) { const m = guard.grid(room, members, false); return (x, y) => m.get(x, y); }
    const t = Game.map.getRoomTerrain(name);
    return (x, y) => { const v = t.get(x, y); return v & TERRAIN_MASK_WALL ? 255 : v & TERRAIN_MASK_SWAMP ? 10 : 2; };
}
// One formation step toward anchor goal (or away from goals when flee). Returns 'moving', 'done', 'stuck'.
function step(members, room, v, anchor, goals, opts = {}) {
    if (members.some(c => c.fatigue || !c.getActiveBodyparts(MOVE))) return 'waiting';
    const matrix = anchorGrid(room, v, members, opts);
    const result = PathFinder.search(anchor, goals, { flee: !!opts.flee, maxRooms: 1, maxOps: 4000, roomCallback: name => name === room.name ? matrix : false });
    if (!result.path.length) return result.incomplete ? 'stuck' : 'done';
    const next = result.path[0];
    if (matrix.get(next.x, next.y) >= 255) return 'stuck';
    const dir = anchor.getDirectionTo(next);
    for (const c of members) c.move(dir);
    return 'moving';
}

// ---------------------------------------------------------------- danger
// Healing the quad puts on one member: every member beside it heals in full, within 3 at range.
function healOn(members, c) {
    let heal = 0;
    for (const o of members) {
        const r = range(o, c), st = intel.assess(o);
        if (r <= 1) heal += st.heal; else if (r <= 3) heal += st.rangedHeal;
    }
    return heal;
}
function formationHeal(members) { return members.reduce((n, c) => n + healOf(c), 0); }
// Does what can land on member i standing at tile (x, y) stick past the formation's healing?
function beaten(c, live, x, y, heal) {
    return staffing.effectiveDamage(c, live[siege.KEY(x, y)]) > heal;
}
function anchorUnsafe(members, live, heal) {
    return (x, y) => members.some(c => beaten(c, live, x + off(c)[0], y + off(c)[1], heal));
}
// What sticks on the member at (x, y) past the heal (for picking the safest place).
function anchorRisk(members, live, heal, x, y) {
    let worst = 0;
    for (const c of members) {
        worst = Math.max(worst, staffing.effectiveDamage(c, live[siege.KEY(x + off(c)[0], y + off(c)[1])]) - heal);
    }
    return worst;
}

// ---------------------------------------------------------------- fire and heal
function massHits(target) {
    if (!target || target.my) return false;
    if (target.structureType) return !!target.owner;
    return true;
}
// One shot a member: creeps not on ramparts first (armed ones first), then unramparted structures, then `wall`
// (the barrier the squad works on), then the plan's barriers and the ramparts over its core.
function fire(members, room, wall) {
    if (wall && siege.spared(wall)) wall = null;   // its rampart gone: left for the looters
    const hostiles = hostileCreeps(room);
    const structures = room.find(FIND_HOSTILE_STRUCTURES).filter(s => s.structureType !== STRUCTURE_CONTROLLER &&
        s.structureType !== STRUCTURE_KEEPER_LAIR && s.structureType !== STRUCTURE_POWER_BANK && s.structureType !== STRUCTURE_INVADER_CORE);
    const ramparts = new Set(structures.filter(s => s.structureType === STRUCTURE_RAMPART).map(s => s.pos.x * 50 + s.pos.y));
    const walls = room.find(FIND_STRUCTURES).filter(s => s.structureType === STRUCTURE_WALL && s.hits);
    const under = s => ramparts.has(s.pos.x * 50 + s.pos.y);
    const order = attack.order(members[0].memory.destination);
    const planned = new Set((order && order.plan && order.plan.barriers || []).map(b => b[0] * 50 + b[1]));
    const corePriority = s => BREAK_PRIORITY[s.structureType] !== undefined ? BREAK_PRIORITY[s.structureType] : 2;
    const cores = structures.filter(s => s.structureType !== STRUCTURE_RAMPART && under(s));
    // Spared (storage, terminal: combat.siege.spared): never a target itself; the rampart over it is.
    const open = s => s.structureType !== STRUCTURE_RAMPART && !under(s) && !siege.spared(s);
    // Dismantlers (WORK, combat.defenseProfile 'none'): a member beside the wall it works on dismantles it, else
    // beside an unramparted structure, a planned barrier, a rampart over his core, any rampart or wall. A member
    // dismantling can't heal that tick (heal: only when someone needs it).
    for (const c of members) {
        c._dismantling = false;
        if (!c.getActiveBodyparts || !c.getActiveBodyparts(WORK) || !c.dismantle) continue;
        const beside = list => list.filter(o => range(c, o) <= 1);
        // Open structures beside it first (a few ticks each), then the wall it works on.
        let t = beside(structures).filter(open).sort((a, b) => a.hits - b.hits)[0];
        if (!t && wall && range(c, wall) <= 1) t = wall;
        const barriers = beside(structures.filter(s => s.structureType === STRUCTURE_RAMPART)).concat(beside(walls));
        if (!t) t = barriers.filter(b => planned.has(b.pos.x * 50 + b.pos.y)).sort((a, b) => a.hits - b.hits)[0];
        if (!t) t = barriers.filter(b => cores.some(s => s.pos.x === b.pos.x && s.pos.y === b.pos.y)).sort((a, b) => a.hits - b.hits)[0];
        if (!t) t = barriers.sort((a, b) => a.hits - b.hits)[0];
        if (t && c.dismantle(t) === OK) c._dismantling = true;
    }
    for (const c of members) {
        if (!c.getActiveBodyparts(RANGED_ATTACK)) continue;
        const near = (list, r = 3) => list.filter(o => range(c, o) <= r);
        let target = null;
        // Any creep of his in range off a rampart, armed ones (or healers) first, then the weakest. Only armed
        // ones were shot: E17N43's filler kept refilling the tower the dismantlers were breaking (2026-12-08).
        const armed = h => (intel.assess(h).dps || intel.assess(h).heal ? 1 : 0);
        const creeps = near(hostiles).filter(h => !intel.onRampart(h));
        if (creeps.length) target = creeps.sort((a, b) => armed(b) - armed(a) || a.hits - b.hits)[0];
        if (!target) {
            target = near(structures).filter(open).sort((a, b) => corePriority(a) - corePriority(b) || a.hits - b.hits)[0];
        }
        if (!target && wall && range(c, wall) <= 3) target = wall;
        if (!target) {
            const barriers = near(structures.filter(s => s.structureType === STRUCTURE_RAMPART)).concat(near(walls));
            const onPlan = barriers.filter(b => planned.has(b.pos.x * 50 + b.pos.y));
            // Ramparts over its core in range: over a tower first, then a spawn, then the rest.
            const overCore = [];
            for (const s of near(cores)) {
                const r = barriers.find(b => b.structureType === STRUCTURE_RAMPART && b.pos.x === s.pos.x && b.pos.y === s.pos.y);
                if (r) overCore.push({ r, p: corePriority(s) });
            }
            overCore.sort((a, b) => a.p - b.p || a.r.hits - b.r.hits);
            target = onPlan.sort((a, b) => a.hits - b.hits)[0] || (overCore[0] && overCore[0].r) ||
                barriers.sort((a, b) => a.hits - b.hits)[0] || near(hostiles).sort((a, b) => a.hits - b.hits)[0];
        }
        if (!target) continue;
        // Mass attack beside the target (the same damage on it, and some on the rest) or when it does 1.5x
        // a single shot on what is worth hitting: creeps off ramparts and structures with no rampart
        // over them. Ramparts in range don't count: spread over a wall of 45M ramparts it is wasted
        // (shardX E17N43's quad, beside its ring, mass attacked instead of killing an extension in range).
        const ranged = intel.assess(c).ranged;
        let mass = 0;
        for (const h of near(hostiles)) if (!intel.onRampart(h)) mass += ranged * intel.MASS_FACTOR[range(c, h)];
        for (const s of near(structures)) if (open(s)) mass += ranged * intel.MASS_FACTOR[range(c, s)];
        const beside = range(c, target) <= 1 && massHits(target);
        // A mass attack would hit a spared storage or terminal with no rampart over it: single shots.
        const spares = near(structures).some(s => siege.spared(s) && !under(s));
        if ((beside || mass >= 1.5 * ranged) && !spares && !require('combat.tactics').allyNear(c) && c.rangedMassAttack) c.rangedMassAttack();
        else c.rangedAttack(target);
    }
}
// Heals: the most hurt first (what is missing, beside in full, at range a third); with nobody hurt, the
// member the most can land on next tick (healing lands in the same tick as the damage), else itself.
// Healing lands in the same tick as the damage. Each member's need: the hits it is missing, plus what can land on
// it this tick (now: towers and armed hostiles in reach, through its TOUGH as it is now) weighted by how likely it
// is to be the one hit: in full for the member ranked first by that plus its missing hits (fire tends to stay on
// the member it hit last, and goes for the one it hurts most), half for the second, none for the rest. Each heal
// goes to the biggest need and is taken off it; heals with no need left are not used.
//   - Pre-heals by exposure alone: the member the towers kept hitting got one heal a tick, its TOUGH wore away
//     (E17N43, test engine).
//   - Missing hits first, then pre-heals: whole heals (about 624 each) went to members grazed for 30 by a mass
//     attack while the member under fire lost a little TOUGH every tick, until it broke (E27N36, test engine).
//   - Pre-heals spread over all four: more deaths in the test engine's arrival runs, less on the wall.
const FOCUS_WEIGHT = [1, 0.5];
function heal(members, now) {
    const same = members.filter(c => c.room.name === members[0].room.name);
    // Every action costs CPU: with nobody hurt and nothing to see coming (travel), no heals.
    if (!now && same.every(c => c.hits >= c.hitsMax)) return;
    const incoming = c => now ? staffing.effectiveDamage(c, now[siege.KEY(c.pos.x, c.pos.y)] || 0) : 0;
    const order = same.slice().sort((a, b) => (incoming(b) + b.hitsMax - b.hits) - (incoming(a) + a.hitsMax - a.hits));
    const need = new Map(same.map(c => [c.name, c.hitsMax - c.hits]));
    order.forEach((c, i) => { if (FOCUS_WEIGHT[i]) need.set(c.name, need.get(c.name) + incoming(c) * FOCUS_WEIGHT[i]); });
    const given = {};
    // A dismantler keeps dismantling (a heal cancels it) unless a member is down past DISMANTLE_FLOOR. Its body
    // is sized for the back pair alone to hold the planned damage (siege.tolerance); counting what is about
    // to land too, the towers' every volley had the front pair healing two ticks in three.
    const pressed = same.some(c => c.hits < c.hitsMax * DISMANTLE_FLOOR);
    for (const h of same.filter(c => c.getActiveBodyparts(HEAL) && (pressed || !c._dismantling)).sort((a, b) => healOf(b) - healOf(a))) {
        const st = intel.assess(h);
        const patients = same.filter(c => range(h, c) <= 3 && need.get(c.name) > 0).sort((a, b) => need.get(b.name) - need.get(a.name));
        const p = patients[0];
        if (!p) continue;
        const amount = range(h, p) <= 1 ? st.heal : st.rangedHeal;
        if (range(h, p) <= 1) h.heal(p); else h.rangedHeal(p);
        need.set(p.name, need.get(p.name) - amount);
        given[p.name] = (given[p.name] || 0) + amount;
    }
    return given;
}
// Members out of the target room (travel, staging) shoot whatever threatens them and heal.
function selfDefense(members) {
    for (const name of new Set(members.map(c => c.room.name))) {
        const list = members.filter(c => c.room.name === name), room = list[0].room;
        if (hostileCreeps(room).length) fire(list, room, null);
        heal(list, null);
    }
}

// ---------------------------------------------------------------- crossing the border
// Direction from the target room toward the staging side (FIND_EXIT_* = direction), and back.
const OPPOSITE = { 1: 5, 3: 7, 5: 1, 7: 3 };
// A 2x2 against the border of `room` toward `dir` (anchors over `matrix`), from which the squad crosses into
// room `to` as one (combat.formation.crossPath over tileFrom / tileTo: straight or diagonal, every 2x2 on the
// way standable). Nearest to `near`, then the cheapest way over, landing nearest lateral `prefer`.
// { x, y, landing: { x, y } in `to` } or null. Checking only the two tiles straight across, E17N43's north
// landing at 30-31,0-1 passed with 31,2 a wall behind it (2026-12-08).
function edgeAnchor(room, matrix, dir, to, tileFrom, tileTo, near, prefer) {
    const [dx, dy] = STEPS[dir];
    const cross = { into: dir, from: room.name, to };
    const f = formation.frame(cross);
    let best = null, score = Infinity;
    for (let x = 1; x <= 47; x++) for (let y = 1; y <= 47; y++) {
        if (matrix.get(x, y) >= 255) continue;
        const exits = OFFSETS.map(([ox, oy]) => [x + ox + dx, y + oy + dy]).filter(([ex, ey]) => ex === 0 || ey === 0 || ex === 49 || ey === 49);
        if (exits.length !== 2) continue;
        const s = near ? Math.max(Math.abs(x - near.x), Math.abs(y - near.y)) * 100 : 0;
        if (s >= score) continue;
        const p = formation.crossPath(cross, tileFrom, tileTo, x, y, prefer);
        if (!p) continue;
        const turns = p.dirs.filter(d => d !== dir).length;
        if (s + turns < score) { score = s + turns; best = { x, y, landing: f.inTo(p.landing.X, p.landing.Y) }; }
    }
    return best;
}
function stagingMatrix(room, members) { return guard.grid(room, members, true); }

// ---------------------------------------------------------------- border hop
// Two hoppers on tiles a, a+1 along the target's border: in the room one tick (firing, back out over
// the next edge tile), next door the next (healed by the pair one tile in). Along coordinate `a`.
function edgeTile(side, a, depth, inTarget) {
    // Target side tile (inTarget) or the staging room's mirrored tile `depth` tiles in from its edge.
    if (inTarget) return side === 7 ? [0, a] : side === 3 ? [49, a] : side === 1 ? [a, 0] : [a, 49];
    return side === 7 ? [49 - depth, a] : side === 3 ? [depth, a] : side === 1 ? [a, 49 - depth] : [a, depth];
}
function alongDir(side, sign) { return side === 7 || side === 3 ? (sign > 0 ? BOTTOM : TOP) : (sign > 0 ? RIGHT : LEFT); }
// The hop line for barrier (bx, by): hopper tiles a, a+1 within 3 of it, edge tiles a-1..a+2 open on
// both sides, and the 2x2 two tiles in next door open.
function hopLine(side, bx, by, target, staging) {
    const there = Game.map.getRoomTerrain(target), here = Game.map.getRoomTerrain(staging);
    const open = (t, [x, y]) => x >= 0 && y >= 0 && x <= 49 && y <= 49 && t.get(x, y) !== TERRAIN_MASK_WALL;
    let best = null;
    for (let a = 2; a <= 46; a++) {
        const hop = [a, a + 1].map(n => edgeTile(side, n, 0, true));
        if (!hop.every(([x, y]) => Math.max(Math.abs(x - bx), Math.abs(y - by)) <= 3)) continue;
        if (![a - 1, a, a + 1, a + 2].every(n => open(there, edgeTile(side, n, 0, true)) && open(here, edgeTile(side, n, 0, false)))) continue;
        if (![a, a + 1].every(n => open(here, edgeTile(side, n, 1, false)) && open(here, edgeTile(side, n, 2, false)))) continue;
        const d = Math.max(...hop.map(([x, y]) => Math.max(Math.abs(x - bx), Math.abs(y - by))));
        if (!best || d < best.d) best = { a, d };
    }
    return best && { a: best.a, side, bx, by };
}
// One hop tick. h: { a, side, bx, by }. Slots 0/1 hop, 2/3 heal one tile in.
function hop(members, h, o, q) {
    const target = o.target, staging = o.plan.staging, side = h.side;
    const into = OPPOSITE[side];
    const room = Game.rooms[target];
    const v = room && view(room);
    const live = v && siege.liveMap(v);
    const hoppers = members.slice(0, 2), back = members.slice(2);
    // Hopper i: in the target on edge (a+i), next door on the edge one further out (a-1 or a+2).
    hoppers.forEach((c, i) => {
        const a = h.a + i, sign = i ? 1 : -1;
        const [tx, ty] = edgeTile(side, a, 0, true);
        const [ox, oy] = edgeTile(side, a + sign, 0, false);
        if (c.fatigue) return;
        if (c.room.name === target) {
            // In: fire (fire() below), then back out over the next edge tile.
            c.move(alongDir(side, sign));
            return;
        }
        if (c.room.name !== staging) { c.travelTo(pos(25, 25, staging), { range: 20 }); return; }
        // Next door: go in when healed and what can land there won't take half of it.
        const raw = live ? live[siege.KEY(tx, ty)] : 0;
        const ready = c.hits >= c.hitsMax * HOP_HITS && staffing.effectiveDamage(c, raw) < c.hits * 0.5;
        if (c.pos.x === ox && c.pos.y === oy) { if (ready) c.move(alongDir(side, -sign)); return; }
        const [ix, iy] = edgeTile(side, a, 1, false);
        if (c.pos.x === ix && c.pos.y === iy) { if (ready) c.move(into); return; }
        c.travelTo(pos(ix, iy, staging), { range: 0, maxRooms: 1, ignoreCreeps: false });
    });
    // The healers one tile in, beside where each hopper comes back out; two in while that hopper still
    // waits on the tile one in to make its first hop.
    back.forEach((c, i) => {
        const [ix, iy] = edgeTile(side, h.a + i, 1, false);
        const hopper = hoppers[i];
        const waiting = hopper && hopper.room.name === staging && hopper.pos.x === ix && hopper.pos.y === iy;
        const [x, y] = waiting ? edgeTile(side, h.a + i, 2, false) : [ix, iy];
        if (c.room.name !== staging) { c.travelTo(pos(25, 25, staging), { range: 20 }); return; }
        if (!c.fatigue && (c.pos.x !== x || c.pos.y !== y)) c.travelTo(pos(x, y, staging), { range: 0, maxRooms: 1, ignoreCreeps: false });
    });
    const inside = hoppers.filter(c => c.room.name === target);
    if (inside.length) {
        const wall = room && room.lookForAt(LOOK_STRUCTURES, h.bx, h.by).find(s => s.structureType === STRUCTURE_RAMPART || s.structureType === STRUCTURE_WALL);
        fire(inside, room, wall || null);
        heal(inside, siege.nowMap(v));
    }
    const outside = members.filter(c => c.room.name !== target);
    if (outside.length) heal(outside, null);
    q.phase = 'hop';
}

// ---------------------------------------------------------------- the siege
// The goal this tick: the anchor to stand on and the wall to fire at. null: nothing to do here.
function choose(members, room, v, o, live, heal, close = false, reckless = false) {
    // The 2x2's corner, from the first member's place in it (fit): once the corner member aged out, its first
    // member's tile put every spot a tile off, and the squad walked along the wall.
    const a = { x: members[0].pos.x - off(members[0])[0], y: members[0].pos.y - off(members[0])[1] };
    const dist = siege.reach(v, { x: a.x, y: a.y }, 2);
    const tol = OFFSETS.map(() => Infinity);
    for (const c of members) tol[c._off] = staffing.rawNeeded(c, heal);
    // Short of a member (aged out): its tile neither fires nor takes damage. Counted as one that fires, the
    // three left stepped along the wall after a structure only the empty corner was in range of.
    const slots = members.length < OFFSETS.length ? OFFSETS.map((_, i) => members.some(c => c._off === i)) : undefined;
    const opts = { dist, damage: live, tolerance: tol, slots };
    // Only spots nobody else stands on (the squad before this one may still be at the wall).
    const own = new Set(members.map(c => c.name));
    const taken = new Set(room.find(FIND_CREEPS).filter(c => !own.has(c.name)).map(c => siege.KEY(c.pos.x, c.pos.y)));
    const free = s => !taken.size || siege.footprint(s.x, s.y, 2).every(t => !taken.has(t));
    // Walls: with no defender about, from beside them where that still holds (opts.close).
    const wallOpts = close ? Object.assign({}, opts, { close: true }) : opts;
    // reckless (pressing): the best spot, safe or not (safe ones still rank first).
    const wallSpot = k => siege.spots(v, k, wallOpts).find(s => (s.safe || reckless) && free(s));
    // Its structures with no rampart over them that we can get to: towers, then spawns, then the nearest.
    // Only from where the quad stands, or from a spot its healing covers even with the TOUGH broken:
    // walking further into the towers' reach for an extractor is how a member is lost (a member hit once
    // has lost its front TOUGH, and the next volley lands in full). A "no worse than here" rule let the
    // quad creep inland a tile at a time (E27N36 in the test engine).
    // Dismantlers, nearby (NEARBY_STEPS): the same test as the spots it breaks walls from (safe: what lands is
    // held, the 25% margin kept) is enough. E17N43's dismantlers ground on the tower's 29M rampart with labs and
    // extensions (500-1,000 hits, a tick or two each for them) six tiles off, their spots hotter than the healing
    // alone (2026-12-08, the user's rule). A ranged quad keeps to the stricter rule: it kills them far slower,
    // and shoots those within 3 of its wall anyway.
    const work = members.some(m => m.getActiveBodyparts && m.getActiveBodyparts(WORK) > 0);
    const easy = s => s.dist === 0 || s.worst <= heal || (work && s.dist <= NEARBY_STEPS);
    let best = null;
    for (const s of v.structures) {
        if (s.ramparted || siege.spared(s)) continue;
        // Dismantlers take it apart from beside it (one RANGED_ATTACK each would take ages from range 3).
        const spot = siege.spots(v, siege.KEY(s.x, s.y), work ? wallOpts : opts).find(sp => sp.safe && easy(sp) && free(sp) && (!work || sp.adjacent > 0));
        // "Immediately accessible": a safe spot for it the quad can walk to (only through spots that hold),
        // nothing to break first. Cheap kills before grinding a wall.
        if (!spot || spot.dist > NEAR_STEPS) continue;
        const score = spot.dist + (BREAK_PRIORITY[s.type] !== undefined ? BREAK_PRIORITY[s.type] * 5 - 20 : 0);
        if (!best || score < best.score) best = { spot, score, x: s.x, y: s.y };
    }
    if (best) return { spot: best.spot, wall: null, kind: 'structure', target: { x: best.x, y: best.y } };
    // The plan's barriers, in order: the first one there is a safe spot for.
    const barriers = (o.plan.barriers || []).filter(([x, y]) => v.barriers.has(siege.KEY(x, y)) || v.blocking.has(siege.KEY(x, y)));
    for (const [x, y] of barriers) {
        const spot = wallSpot(siege.KEY(x, y));
        if (spot) return { spot, wall: { x, y }, kind: 'barrier' };
    }
    // Past the plan: the ramparts over its towers, then spawns, then the rest.
    const cores = v.structures.filter(s => s.ramparted).sort((s1, s2) =>
        (BREAK_PRIORITY[s1.type] !== undefined ? BREAK_PRIORITY[s1.type] : 2) - (BREAK_PRIORITY[s2.type] !== undefined ? BREAK_PRIORITY[s2.type] : 2));
    for (const s of cores) {
        const spot = wallSpot(siege.KEY(s.x, s.y));
        if (spot) return { spot, wall: { x: s.x, y: s.y }, kind: 'core' };
    }
    return { spot: null, wall: barriers[0] ? { x: barriers[0][0], y: barriers[0][1] } : null, kind: barriers.length ? 'blocked' : 'none' };
}
function wallAt(room, w) {
    if (!w) return null;
    return room.lookForAt(LOOK_STRUCTURES, w.x, w.y).sort((a, b) => (b.structureType === STRUCTURE_RAMPART) - (a.structureType === STRUCTURE_RAMPART))[0] || null;
}
// Backing off: the nearest anchor where nothing sticks past the healing, by the way that takes the least
// on the way (each step through reach costs what sticks there), never past the defenders to a spot
// beyond them. { x, y, risk, dir: the first step } or null. Within RETREAT_STEPS.
const RETREAT_STEPS = 20;
function safest(members, v, live, heal, from) {
    const a = from || members[0].pos;
    const room = members[0].room;
    const others = new Set(room.find(FIND_CREEPS).filter(c => !members.includes(c)).map(c => siege.KEY(c.pos.x, c.pos.y)));
    const ok = (x, y) => siege.anchorOk(x, y, 2) && siege.footprint(x, y, 2).every(t => siege.standable(v, t) && !others.has(t));
    const riskAt = new Map();
    const risk = (x, y) => {
        const k = siege.KEY(x, y);
        if (!riskAt.has(k)) riskAt.set(k, anchorRisk(members, live, heal, x, y));
        return riskAt.get(k);
    };
    const start = siege.KEY(a.x, a.y);
    const cost = new Map([[start, 0]]), steps = new Map([[start, 0]]), first = new Map([[start, 0]]);
    const heap = new siege.Heap();
    heap.push(start, 0);
    let best = null;
    const score = k => { const [x, y] = siege.XY(k), r = risk(x, y); return cost.get(k) + (r > 0 ? 1e6 + r * 100 : live[k] / 50); };
    while (heap.size) {
        const [k, c] = heap.pop();
        if (c > cost.get(k)) continue;
        if (!best || score(k) < score(best)) best = k;
        if (steps.get(k) >= RETREAT_STEPS) continue;
        const [x, y] = siege.XY(k);
        for (let d = 1; d <= 8; d++) {
            const nx = x + STEPS[d][0], ny = y + STEPS[d][1], nk = siege.KEY(nx, ny);
            if (!ok(nx, ny)) continue;
            const nc = c + 1 + Math.max(0, risk(nx, ny)) / 10;
            if (cost.has(nk) && cost.get(nk) <= nc) continue;
            cost.set(nk, nc); steps.set(nk, steps.get(k) + 1); first.set(nk, k === start ? d : first.get(k));
            heap.push(nk, nc);
        }
    }
    if (best === null) return null;
    const [x, y] = siege.XY(best);
    return { x, y, risk: risk(x, y), dir: first.get(best) || 0 };
}
function noteHeals(q, given) {
    for (const name in given || {}) if (q.seen && q.seen[name]) q.seen[name].healed = given[name];
}
// Really threatened where it stands, now or within LOOKAHEAD - 3 steps: for some member, the towers plus every
// armed creep that is, or can be, parked on a rampart in reach of it beat **half** the quad's healing, through its
// TOUGH as it is now; or the towers alone do.
//   - Parked: on a rampart within 3 of the member (melee: beside it).
//   - Coming: a ranged creep within LOOKAHEAD of the quad that can step onto a free rampart post (nothing built
//     under it, nobody on it) within 3 of the member in LOOKAHEAD - 3 steps; each post taken once. Seen coming,
//     the quad leaves before they are all set up: holding until they were in reach, it took the first volley of a
//     line of defenders arriving together, then three ticks of fire to get out of their reach.
//   - In the open (within LOOKAHEAD, so able to walk into reach): counted too, but run from only if the quad
//     can't kill them all within OPEN_KILL_TICKS; a few it kills first are shot (fire), not run from. Two boosted
//     defenders in the open mass attacking the front pair outlived its fire (3 ticks each) and killed a member.
//   - Elsewhere in the room: no threat yet.
// "The healing" is what the member is sure to get: half the quad's (the pre-heals go to the two most exposed
// members, heal()). Against all of it, three boosted defenders on the ramparts beside the quad plus E17N43's
// towers (about 1,900 sticking a tick against 2,500 healing) looked held; the focused member got half, lost its
// front TOUGH, and died before it could get out of their reach (test engine). scale: what landed beyond the
// estimates lately (learn). The hits-based resets (a member low, a hard hit, losing streaks) still apply.
const LOOKAHEAD = 5;
const OPEN_KILL_TICKS = 2;
const BOLD_SCALE = 1.1;       // learnt surprise (learn) above this: no holding beside the wall
function threatened(members, v, scale, heal) {
    heal = heal / 2;
    const towers = siege.towerMap(v);
    const K = siege.KEY;
    const dist = (ax, ay, bx, by) => Math.max(Math.abs(ax - bx), Math.abs(ay - by));
    const armed = v.hostiles.filter(h => members.some(c => dist(c.pos.x, c.pos.y, h.x, h.y) <= LOOKAHEAD));
    const occupied = new Set(v.hostiles.map(h => K(h.x, h.y)));
    const steps = LOOKAHEAD - 3;
    const quadDps = members.reduce((n, c) => n + intel.assess(c).ranged, 0);
    for (const c of members) {
        const tower = towers[K(c.pos.x, c.pos.y)] * scale;
        if (staffing.effectiveDamage(c, tower) > heal) return true;
        let raw = tower, parked = false, open = 0;
        const openHits = new Set();
        const taken = new Set();
        for (const h of armed) {
            const r = dist(c.pos.x, c.pos.y, h.x, h.y);
            if (v.ramparted.has(K(h.x, h.y)) && r <= 3) {
                raw += (h.ranged || 0) + (r <= 1 ? h.melee || 0 : 0);
                parked = true;
                continue;
            }
            // In the open and able to walk into reach.
            if (!v.ramparted.has(K(h.x, h.y)) && ((h.ranged && r <= 3 + steps) || (h.melee && r <= 1 + steps))) {
                open += (h.ranged || 0) + (r <= 1 + steps ? h.melee || 0 : 0);
                openHits.add(h);
                continue;
            }
            if (!h.ranged) continue;
            // A free post within 3 of the member it can reach in `steps`.
            let post = -1;
            for (let dx = -3; dx <= 3 && post < 0; dx++) for (let dy = -3; dy <= 3; dy++) {
                const x = c.pos.x + dx, y = c.pos.y + dy;
                if (x < 0 || y < 0 || x > 49 || y > 49) continue;
                const k = K(x, y);
                if (!v.posts.has(k) || occupied.has(k) || taken.has(k) || dist(h.x, h.y, x, y) > steps) continue;
                post = k;
                break;
            }
            if (post < 0) continue;
            taken.add(post);
            raw += h.ranged;
            parked = true;
        }
        if (!(staffing.effectiveDamage(c, raw + open) > heal)) continue;
        if (parked) return true;
        // Only creeps in the open: run unless they all die first.
        const hits = [...openHits].reduce((n, h) => n + (h.hits || 5000), 0);
        if (open && hits / Math.max(1, quadDps) > OPEN_KILL_TICKS) return true;
    }
    return false;
}
// One formation step in direction dir (all members together, none tired).
function stepDir(members, dir) {
    if (!dir || members.some(c => c.fatigue || !c.getActiveBodyparts(MOVE))) return false;
    for (const c of members) c.move(dir);
    return true;
}
// A spent room (the plan is single file: no spawn, no energy, so no towers firing and no defenders to
// come): single file to the nearest thing left to break, while nothing armed is in sight.
function spent(o, v) {
    return o.plan.size === 1 && !v.hostiles.length && !v.towers.some(t => !(t.energy < 10));
}
function spentTick(members, o, q, room, v) {
    const leader = members[0];
    const left = siege.toBreak(v);
    const order = left.filter(s => !s.ramparted).map(s => [s.x, s.y])
        .concat((o.plan.barriers || []).map(b => [b[0], b[1]]))
        .concat(left.filter(s => s.ramparted).sort((a, b) => siege.spared(a) - siege.spared(b)).map(s => [s.x, s.y]))
        .filter(([x, y]) => v.barriers.has(siege.KEY(x, y)) || left.some(s => s.x === x && s.y === y) ||
            (v.blocking.has(siege.KEY(x, y)) && !siege.spared(v.blocking.get(siege.KEY(x, y)))));
    const next = order[0];
    if (next) {
        const matrix = tileGrid(room, v);
        const cb = name => name === room.name ? matrix.clone() : false;
        const goal = pos(next[0], next[1], room.name);
        if (range(leader, goal) > 2 && !leader.fatigue) leader.travelTo(goal, { range: 2, maxRooms: 1, roomCallback: cb });
        for (let i = 1; i < members.length; i++) {
            const c = members[i], ahead = members[i - 1];
            if (!c.fatigue && range(c, ahead) > 1) c.travelTo(ahead.pos, { range: 1, maxRooms: 1, roomCallback: cb });
        }
    }
    fire(members, room, next ? wallAt(room, { x: next[0], y: next[1] }) : null);
    heal(members, siege.nowMap(v));
    q.phase = 'siege';
}
// Hits lost beyond what the squad saw coming (an operator's tower it didn't see powered, fire from out
// of sight): the ratio of what landed to what it expected on that member scales its danger estimates
// (live) from then on, easing back over time. q.seen: last tick's expected loss and heals given.
function learn(members, q) {
    const seen = q.seen || {};
    let factor = q.surprise || 1;
    for (const c of members) {
        const s = seen[c.name];
        // Back at full hits, the heals may have run over: nothing to learn from it.
        if (!s || c.hits >= c.hitsMax) continue;
        const landed = s.hits - c.hits + (s.healed || 0);
        if (landed > s.expected * 1.2 + 200) factor = Math.max(factor, Math.min(SURPRISE_MAX, landed / Math.max(200, s.expected)));
    }
    q.surprise = factor > 1.01 ? Math.max(1, factor * SURPRISE_DECAY) : undefined;
    return q.surprise || 1;
}
function siegeTick(members, o, q) {
    const room = members[0].room, v = view(room);
    if (spent(o, v) && !q.reset) return spentTick(members, o, q, room, v);
    const scale = learn(members, q);
    const expectedBefore = q.seen || {};
    const raw = siege.liveMap(v);
    const live = raw.map(d => d * scale * SAFETY);
    const now = siege.nowMap(v).map(d => d * scale);
    const quadHeal = formationHeal(members);
    // What this tick should cost each member at most (focused), for the next tick's learn().
    q.seen = {};
    for (const c of members) q.seen[c.name] = { hits: c.hits, expected: staffing.effectiveDamage(c, raw[siege.KEY(c.pos.x, c.pos.y)]) };
    // Reset: a member low, one hit hard in a single tick (more landed than it saw coming), or the squad
    // losing hits tick after tick (split fire outpacing the heals).
    const total = members.reduce((n, c) => n + c.hits, 0);
    q.losing = q.last !== undefined && total < q.last ? (q.losing || 0) + 1 : 0;
    q.last = total;
    const before = q.hits || {};
    // A hard hit: over SHOCK of its hits in one tick, and more than it could see coming there (a full volley it
    // expected, on the member the pre-heals missed, is no shock: one boosted-free volley at E17N43 is 20%).
    const shock = members.some(c => {
        const drop = before[c.name] !== undefined ? before[c.name] - c.hits : 0;
        const seen = expectedBefore[c.name];
        return drop > c.hitsMax * SHOCK && drop > (seen ? seen.expected * 1.2 : 0);
    });
    q.hits = {};
    for (const c of members) q.hits[c.name] = c.hits;
    // A member gone since last tick, killed: one that aged out (q.aged) is no reason to back off. Taken for a
    // loss, each of E17N43's squads backed off at its first old-age death and wandered off west to reset,
    // the next death setting it off again, until the last one died (2026-12-06).
    const lost = Object.keys(before).some(n => !q.hits[n] && !(q.aged || []).includes(n));
    if (q.losing || shock || lost) q.calm = 0; else q.calm = (q.calm || 0) + 1;
    const press = pressing(q);
    if (!press && !q.reset && (shock || lost || members.some(c => c.hits < c.hitsMax * RESET_HITS) ||
        (q.losing >= LOSING_TICKS && members.some(c => c.hits < c.hitsMax * LOSING_FLOOR)))) {
        q.reset = Game.time;
        console.log('[attack] ' + o.target + ' ' + q.id + ': backing off to reset');
    }
    if (q.reset && members.every(c => c.hits >= c.hitsMax * RESUME_HITS) && q.calm >= CALM_TICKS) delete q.reset;
    // Still losing hits where it backed off to: more lands than it can see (operated towers, a nuke,
    // fire from out of sight). Out of the room to heal.
    if (q.reset && Game.time - q.reset >= LOSING_TICKS && (q.losing >= LOSING_TICKS || shock)) { q.out = 1; return outTick(members, o, q); }
    const anchor = anchorOf(members);
    const unsafe = anchorUnsafe(members, live, quadHeal);
    let wall = null;
    if (!anchor) {
        // Re-form on the safest anchor near the first member (pressing: around the first member where it is).
        const p = members[0].pos;
        const here = press && siege.anchorOk(p.x, p.y, 2) && siege.footprint(p.x, p.y, 2).every(t => siege.standable(v, t));
        const s = here ? { x: p.x, y: p.y } : safest(members, v, live, quadHeal);
        if (s) assemble(members, room, v, s.x, s.y, q);
        fire(members, room, null);
        heal(members, now);
        q.phase = 'siege';
        return;
    }
    delete q.form;
    // The 2x2 still touching the border (a crossing broken off with the back pair on exit tiles): one step in
    // first, or the engine moves those two back out at the end of the tick (offEdge can't: the front pair stands
    // in the way). Straight in, or diagonally where that is open: straight in blindly into a wall moved half the
    // squad and tore it (E17N43, 31,2, 2026-12-08). No way in as one: re-formed off the border.
    if (anchor.x <= 0 || anchor.y <= 0 || anchor.x + 1 >= 49 || anchor.y + 1 >= 49) {
        const d = anchor.x <= 0 ? RIGHT : anchor.y <= 0 ? BOTTOM : anchor.x + 1 >= 49 ? LEFT : TOP;
        const others = new Set(room.find(FIND_CREEPS).filter(c => !members.includes(c)).map(c => siege.KEY(c.pos.x, c.pos.y)));
        const ok = (x, y) => x >= 1 && y >= 1 && x <= 48 && y <= 48 && siege.standable(v, siege.KEY(x, y)) && !others.has(siege.KEY(x, y));
        const way = formation.forward(d).find(dir => formation.canShift(members, dir, ok));
        if (way) stepDir(members, way);
        else if (!members.some(c => c.fatigue)) {
            const s = safest(members, v, live, quadHeal);
            if (s) assemble(members, room, v, s.x, s.y, q);
        }
        fire(members, room, null);
        noteHeals(q, heal(members, now));
        q.phase = 'siege';
        return;
    }
    // Back off (by the way that takes least, to the nearest spot that holds; none within reach: out of the
    // room) only when resetting, or when it is really threatened where it stands (threatened). Otherwise it
    // keeps its spot beside the wall: a defender somewhere in the room, or one in the open it can shoot, is no
    // reason to give up the mass attack. That holds only while its estimates prove right (BOLD_SCALE): once more
    // has landed than it expected, any spot its cautious map (live: two steps ahead, 25% over) calls unsafe is
    // left too, and walls are fired on from range as before.
    const bold = scale < BOLD_SCALE;
    const threat = !press && !q.reset && threatened(members, v, scale, quadHeal);
    // Outmatched at this breach with another planned: over to it at once (canSwitch, SWITCH_HOLD), walking there
    // through spots that hold; no way through, or on another side: out, and in by that side.
    if (threat && canSwitch(o, q) && switchRoute(o, q, 'outmatched') === 'out') return outTick(members, o, q);
    if (threat && q.switchedAt !== undefined && Game.time - q.switchedAt < SWITCH_HOLD) {
        const r = headOver(members, room, v, o, q, anchor, live, quadHeal);
        if (r === 'stuck') { q.out = 1; return outTick(members, o, q); }
        if (r === 'moving') { fire(members, room, null); noteHeals(q, heal(members, now)); q.phase = 'siege'; return; }
    }
    if (!press && (q.reset || threat || (!bold && unsafe(anchor.x, anchor.y)))) {
        const s = safest(members, v, live, quadHeal, anchor);
        if (!s || s.risk > 0) {
            // Driven out by defenders set up here: breach somewhere they aren't (the plan shifts).
            if (!q.reset && q.wall) { const [wx, wy] = q.wall.split(',').map(Number); attack.shift(o.target, wx, wy); }
            q.out = 1;
            return outTick(members, o, q);
        }
        if (s.dir) stepDir(members, s.dir);
        if (!q.reset && s.dir) q.backedOff = (q.backedOff || 0) + 1;
        if (!q.reset && stalled(members, o, q, room, anchor, null)) return outTick(members, o, q);
        fire(members, room, null);
        noteHeals(q, heal(members, now));
        q.phase = q.reset ? 'reset' : 'siege';
        return;
    }
    // Walls are fired on from beside them (mass attack) wherever that holds (choose, close).
    // Dismantlers always go beside the wall (they work at range 1).
    const dismantlers = members.some(m => m.getActiveBodyparts(WORK) > 0);
    const c = choose(members, room, v, o, live, quadHeal, bold || press || dismantlers, press);
    wall = c.wall;
    let goal = c.spot;
    // Already beside the wall it is breaking, and not threatened: it stays, however the spots rank this
    // tick (the ranking is cautious about defenders a step away; staying is the threatened test's call).
    // Unless a safe spot a step or two away has more members beside it (both front members mass attacking: one
    // beside the wall, one diagonal): E17N43's quad held at 22-23,4-5 on 24,6, its front pair one beside and
    // one at range 2, with 23-24,4-5 free.
    const besideNow = c.wall ? members.filter(m => range(m, pos(c.wall.x, c.wall.y, room.name)) <= 1).length : 0;
    // ...and only out of every armed creep's reach (two steps: live less the towers): with defenders posted by
    // it, a step closer cost a member (E27N36, test engine, towers 1.5x unseen).
    const towersRaw = siege.towerMap(v);
    const creepsOn = t => live[t] - towersRaw[t] * scale * SAFETY > 1;
    const better = c.spot && c.spot.safe && c.spot.adjacent > besideNow && (c.spot.dist || 0) <= 2 &&
        !siege.footprint(c.spot.x, c.spot.y, 2).some(creepsOn) && !members.some(m => creepsOn(siege.KEY(m.pos.x, m.pos.y)));
    const wallHere = (bold || press) && c.wall && (c.kind === 'barrier' || c.kind === 'core' || c.kind === 'blocked') &&
        besideNow > 0 && !better && wallAt(room, c.wall);
    if (wallHere) goal = anchor;
    if (!goal && !press && canSwitch(o, q) && switchRoute(o, q, 'no safe spot') === 'out') return outTick(members, o, q);
    if (!goal) {
        // Nowhere safe to fire from: the defenders hold this side. Shift the plan elsewhere; with a hop
        // possible on the barrier, hop it from next door; otherwise hold here (it holds) and fire.
        if (press) { goal = anchor; }
        else if (c.wall) attack.shift(o.target, c.wall.x, c.wall.y);
        const h = !press && c.wall && o.plan.staging && hopLine(o.plan.side, c.wall.x, c.wall.y, o.target, o.plan.staging);
        if (h) { q.hop = h; q.out = 1; return outTick(members, o, q); }
        goal = anchor;
    }
    // Standing to strip a structure in reach is work; standing with its wall out of reach is not.
    const still = anchor.x === goal.x && anchor.y === goal.y && c.kind !== 'structure';
    if (!press && stalled(members, o, q, room, anchor, still ? wall : undefined)) return outTick(members, o, q);
    // At its spot: a split squad's dismantlers (combat.siege.dismantler: only the front pair has WORK) change
    // places with a healer beside what it breaks, so they are the ones beside it.
    if (anchor.x === goal.x && anchor.y === goal.y) arrange(members, c.wall || c.target);
    else {
        // Only through spots that hold; a step is never taken onto one that doesn't.
        const keep = (x, y) => x === anchor.x && y === anchor.y;
        step(members, room, v, anchor, [{ pos: pos(goal.x, goal.y, room.name), range: 0 }], press ? {} : { unsafe, keep });
    }
    fire(members, room, wallAt(room, wall));
    noteHeals(q, heal(members, now));
    q.phase = q.reset ? 'reset' : 'siege';
    q.wall = wall ? wall.x + ',' + wall.y : undefined;
}
// A member with WORK not beside `target` and one without WORK beside it (each still in the 2x2) swap places:
// both move onto the other's tile in one tick. One pair a tick. True if it moved.
function arrange(members, target) {
    if (!target || members.some(c => c.fatigue || !c.getActiveBodyparts(MOVE))) return false;
    const t = { pos: pos(target.x, target.y, members[0].room.name) };
    const works = c => c.getActiveBodyparts(WORK) > 0;
    const out = members.filter(c => works(c) && range(c, t) > 1);
    const spare = members.filter(c => !works(c) && range(c, t) <= 1);
    if (!out.length || !spare.length) return false;
    const a = out[0], b = spare[0];
    a.move(a.pos.getDirectionTo(b.pos));
    b.move(b.pos.getDirectionTo(a.pos));
    return true;
}
// ---------------------------------------------------------------- the two breaches
// Each plan has an ideal breach and may have a fallback (o.plan.fallback, system.attackQuads.makePlan: first
// barrier more than 3 tiles off the ideal's). q.route: "x,y" of the fallback's first barrier while the squad
// is on it; a new plan whose fallback starts elsewhere puts it back on the ideal one.
function routeOf(order, q) {
    const p = order.plan, f = p && p.fallback;
    if (!f || !q.route || !f.barriers || !f.barriers.length || f.barriers[0][0] + ',' + f.barriers[0][1] !== q.route) return p;
    return Object.assign({}, p, f, { fallback: f, ideal: false });
}
function onFallback(order, q) { return routeOf(order, q) !== order.plan; }
function canSwitch(order, q) {
    const f = order.plan && order.plan.fallback;
    // Only between breaches on one side (combat.siege.fallback plans it so; an older plan may not be).
    return !!(f && f.barriers && f.barriers.length && order.plan.barriers && order.plan.barriers.length && f.side === order.plan.side) &&
        (q.switchedAt === undefined || Game.time - q.switchedAt >= SWITCH_HOLD);
}
// Over to the other breach at once. Same side: the walk there is the caller's (through spots that hold).
// Another side: out by the side it is on, then in by the other (q.pendingRoute). Returns 'out' or 'here'.
function switchRoute(o, q, why) {
    const order = attack.order(o.target);
    const from = routeOf(order, q);
    const fb = order.plan.fallback;
    const to = onFallback(order, q) ? '' : fb.barriers[0][0] + ',' + fb.barriers[0][1];
    const toPlan = to ? Object.assign({}, order.plan, fb) : order.plan;
    q.switchedAt = Game.time;
    console.log('[attack] ' + o.target + ' ' + q.id + ': ' + why + ' at ' + from.barriers[0][0] + ',' + from.barriers[0][1] +
        '; over to the ' + (to ? 'fallback breach at ' + to : 'ideal breach at ' + toPlan.barriers[0][0] + ',' + toPlan.barriers[0][1]));
    if (toPlan.side !== from.side) { q.pendingRoute = to; q.out = 1; return 'out'; }
    if (to) q.route = to; else delete q.route;
    delete q.wall;
    return 'here';
}
// Just switched (within SWITCH_HOLD) and threatened on the way: a step toward the new breach's spot through
// spots that hold. 'moving', 'there' (at it: the usual rules again), or 'stuck' (no way through: out, and in
// by its side).
function headOver(members, room, v, o, q, anchor, live, quadHeal) {
    const c = choose(members, room, v, o, live, quadHeal, false);
    if (!c.spot) return 'stuck';
    if (c.spot.x === anchor.x && c.spot.y === anchor.y) return 'there';
    // By the way that takes least (as when leaving): every tile by the defenders it is leaving is in their
    // reach, so a walk only over spots that hold had no first step.
    const risk = (x, y) => Math.min(200, Math.max(0, anchorRisk(members, live, quadHeal, x, y)) / 10);
    const r = step(members, room, v, anchor, [{ pos: pos(c.spot.x, c.spot.y, room.name), range: 0 }], { dynamic: false, risk });
    return r === 'stuck' ? 'stuck' : 'moving';
}
// Stalled: the formation hasn't moved, with nothing of its wall in reach (wall: what it fires on standing
// still; null: backing off, undefined: moving), for STALL_TICKS. That wall is given up (attack.shift, while
// his armed creeps do hold it) and the squad goes out, to come back in by the plan's next breach (enterTick
// stages by its first barrier). True: it goes out. E25N31 (shardX, 2026-12-06): backed off from two
// T3-boosted 44-RANGED defenders parked on the very ramparts it was breaking, the quad stood still at
// 15,25 for 800 ticks firing at nothing: still threatened there, it never got back to choosing a wall,
// and the plan kept that wall (every other way in looked as hot).
function stalled(members, o, q, room, anchor, wall) {
    const at = anchor.x + ',' + anchor.y;
    const reach = wall && members.some(m => range(m, pos(wall.x, wall.y, room.name)) <= 3);
    if (wall === undefined || reach || q.stallAt !== at) { q.stallAt = at; q.stallSince = Game.time; return false; }
    if (Game.time - q.stallSince < STALL_TICKS) return false;
    delete q.stallAt; delete q.stallSince;
    if (canSwitch(o, q) && switchRoute(o, q, 'stalled') === 'here') return false;
    if (q.out) return true;
    const w = q.wall ? q.wall.split(',').map(Number) : (o.plan.barriers || [])[0];
    if (w) attack.shift(o.target, w[0], w[1]);
    console.log('[attack] ' + o.target + ' ' + q.id + ': stalled at ' + at + ' (wall ' + (w ? w[0] + ',' + w[1] : 'none') + ' out of reach); out, to come back by the next breach');
    delete q.stallAt; delete q.stallSince;
    q.out = 1;
    return true;
}
// Leaving over the plan's side, to reset or hop next door: the 2x2 walks (as one) to a spot against that
// border it can cross from, then crosses as one (crossTick).
function outTick(members, o, q) {
    const staging = o.plan.staging, side = o.plan.side;
    const inside = members.filter(c => c.room.name === o.target);
    q.phase = 'out';
    if (!inside.length) { delete q.out; return; }
    const room = inside[0].room, v = view(room);
    if (inside.length < members.length) {
        // Some already out (a crossing broken off): the rest walk out after them, over no rampart.
        walkOut(inside, room, v, staging);
        selfDefense(members.filter(c => c.room.name !== o.target));
        return;
    }
    const live = siege.liveMap(v);
    fit(members);
    const matrix = anchorGrid(room, v, members);
    // Nearest the 2x2 as it stands (when formed): one already against the border crosses from where it is.
    const a = edgeAnchor(room, matrix, side, staging, tilesIn(room.name, members, o), tilesIn(staging, members, o), anchorOf(members) || members[0].pos);
    if (!a) {
        // No 2x2 against that border to cross from: single file, over no rampart.
        walkOut(members, room, v, staging);
        return;
    }
    const anchor = anchorOf(members);
    if (!anchor || anchor.x !== a.x || anchor.y !== a.y) {
        const quadHeal = formationHeal(members);
        const risk = (x, y) => Math.min(200, Math.max(0, anchorRisk(members, live, quadHeal, x, y)) / 10);
        if (anchor) step(members, room, v, anchor, [{ pos: pos(a.x, a.y, room.name), range: 0 }], { dynamic: false, risk });
        else assemble(members, room, v, a.x, a.y, q);
        fire(members, room, null); heal(members, siege.nowMap(v));
        return;
    }
    delete q.form;
    q.cross = { into: side, from: room.name, to: staging, since: Game.time };
    return crossTick(members, o, q);
}
function walkOut(list, room, v, staging) {
    const matrix = tileGrid(room, v, true);
    for (const c of list) if (!c.fatigue) c.travelTo(pos(25, 25, staging), { range: 22, roomCallback: name => name === room.name ? matrix.clone() : undefined });
    fire(list, room, null); heal(list, siege.nowMap(v));
}
// One tick over the border as one (q.cross: { into, from, to, since, prefer }; combat.formation.crossStep), the
// members in the target firing and every member healing. 'moving' while under way; 'done' (all four over) or
// 'failed' (torn, or held up CROSS_WAIT ticks): q.cross is gone and the usual rules take it from there (a
// squad split over the border comes back out and goes in again).
const CROSS_WAIT = 10;
function crossTick(members, o, q) {
    const c = q.cross;
    const r = formation.crossStep(members, c, tilesIn(c.from, members, o), tilesIn(c.to, members, o), c.prefer);
    if (r === 'moved') delete c.waitSince;
    else if (r !== 'done' && r !== 'torn' && c.waitSince === undefined) c.waitSince = Game.time;
    if (r === 'done' || r === 'torn' || (c.waitSince !== undefined && Game.time - c.waitSince >= CROSS_WAIT)) {
        if (r !== 'done') console.log('[attack] ' + o.target + ' ' + q.id + ': crossing into ' + c.to + ' ' + (r === 'torn' ? 'torn' : 'held up (' + r + ')') + '; regrouping');
        delete q.cross;
        return r === 'done' ? 'done' : 'failed';
    }
    const inside = members.filter(m => m.room.name === o.target);
    if (inside.length) { const room = Game.rooms[o.target]; fire(inside, room, null); heal(inside, siege.nowMap(view(room))); }
    const outside = members.filter(m => m.room.name !== o.target);
    if (outside.length) heal(outside, null);
    q.phase = c.to === o.target ? 'entering' : 'out';
    return 'moving';
}
// Would the squad, landed in the target from its staging spot (q.stage), be threatened there? Members placed
// on the mirrored tiles, judged as they would be once in (threatened): the towers, defenders parked or able to
// park in reach, and defenders in the open only if it can't kill them first. Without sight of the room: no.
// It used to count every armed creep two steps from reach: E17N43's lone unboosted guardian (2,000 hits,
// about a tick of the quad's fire) walking out to the north landing held the squad next door, and the hold
// moved the plan off the north wall (2026-12-06).
const ENTRY_HOLD = 50;   // ticks held next door before the breach is planned elsewhere
function entryCovered(members, o, q, into) {
    const room = Game.rooms[o.target];
    if (!room || !q.stage || q.stage.none) return false;
    const tiles = formation.tilesAt(q.stage.x, q.stage.y);
    const slots = q.stage.slots || byName(members, stageSlots(members, into, tiles));
    let landing = q.stage.landing;
    if (!landing) {
        const cross = { into, from: o.plan.staging, to: o.target };
        const p = formation.crossPath(cross, tilesIn(cross.from, members, o), tilesIn(cross.to, members, o), q.stage.x, q.stage.y);
        if (!p) return false;
        landing = formation.frame(cross).inTo(p.landing.X, p.landing.Y);
    }
    // Where each member lands: the 2x2 crosses as one, each keeping its place in it.
    const landed = members.filter(c => slots[c.name] !== undefined).map(c => ({ id: c.id, name: c.name, body: c.body, hits: c.hits, hitsMax: c.hitsMax,
        pos: pos(landing.x + OFFSETS[slots[c.name]][0], landing.y + OFFSETS[slots[c.name]][1], o.target) }));
    return landed.length > 0 && threatened(landed, view(room), q.surprise || 1, formationHeal(members));
}
function byName(members, slots) { const out = {}; members.forEach((c, i) => { out[c.name] = slots[i]; }); return out; }
// Each member's tile (an OFFSETS index) in the 2x2 formed next door: the tiles nearest the members (the least
// walking in all), but a split squad's dismantlers (WORK) take the two tiles by the border, so they cross in
// front and land beside the wall. Formed in slot order, E17N43's dismantlers came in behind their healers and
// swapped places under six towers on the first spot (2026-12-07). tiles: the 2x2's (default: where the members
// stand).
function stageSlots(members, into, tiles) {
    const works = c => !!(c.getActiveBodyparts && c.getActiveBodyparts(WORK) > 0);
    const nWork = members.filter(works).length;
    const split = nWork > 0 && nWork < members.length;
    const [dx, dy] = STEPS[into];
    const depth = i => OFFSETS[i][0] * dx + OFFSETS[i][1] * dy;
    const deepest = Math.max(...OFFSETS.map((_, i) => depth(i)));
    const front = i => depth(i) === deepest;
    // Dismantlers by the border; the others behind, or beside a lone dismantler.
    const allowed = (c, i) => !split || (works(c) ? front(i) : !front(i) || nWork < 2);
    const t = tiles || formation.tilesAt(Math.min(...members.map(c => c.pos.x)), Math.min(...members.map(c => c.pos.y)));
    const a = formation.assign(members, t, allowed) || formation.assign(members, t);
    return members.map(c => a[c.name]);
}
// Next door: a 2x2 against the border picked (edgeAnchor: one it can cross from), formed up on it (each member to
// its tile, all moves settled together: combat.formation.gather), held while the landing is covered, then over
// the border as one (crossTick).
function enterTick(members, o, q) {
    const target = o.target, staging = o.plan.staging, side = o.plan.side, into = OPPOSITE[side];
    const room = members[0].room;
    // What it learnt of damage beyond its estimates (learn) eases off next door too: kept at 1.74 from its
    // first tick in E17N43, every landing looked covered and the squad sat next door to the end (2026-12-07).
    if (q.surprise) { q.surprise *= SURPRISE_DECAY; if (q.surprise <= 1.01) delete q.surprise; }
    if (members.every(c => c.room.name === room.name)) fit(members);
    const near = o.plan.barriers && o.plan.barriers[0];
    // The landing nearest the first barrier along the border.
    const prefer = near ? (into === TOP || into === BOTTOM ? near[0] : near[1]) : undefined;
    if (!q.stage) {
        const mirror = near ? { x: side === 7 ? 48 : side === 3 ? 1 : near[0], y: side === 1 ? 48 : side === 5 ? 1 : near[1] } : members[0].pos;
        const a = edgeAnchor(room, stagingMatrix(room, members), into, target, tilesIn(staging, members, o), tilesIn(target, members, o), mirror, prefer);
        q.stage = a ? { x: a.x, y: a.y, until: Game.time + 60, landing: a.landing } : { none: 1 };
    }
    if (q.stage.none) {
        // No 2x2 against this border with a way over: plan the way in from another side. (Walking in single
        // file would cross whatever the default paths allow, open ramparts included.)
        attack.closeSide(target, side);
        delete q.stage;
        selfDefense(members);
        return;
    }
    const tiles = formation.tilesAt(q.stage.x, q.stage.y);
    if (!q.stage.slots || members.some(c => q.stage.slots[c.name] === undefined)) q.stage.slots = byName(members, stageSlots(members, into, tiles));
    const slots = q.stage.slots;
    const formed = members.every(c => c.room.name === room.name && c.pos.x === tiles[slots[c.name]].x && c.pos.y === tiles[slots[c.name]].y);
    if (!formed) {
        const grid = guard.grid(room, members, false);
        if (Game.time >= q.stage.until || tiles.some(t => grid.get(t.x, t.y) >= 255)) {
            // Out of time forming up, or a creep not ours standing on the spot: pick the spot again.
            delete q.stage;
        } else {
            // Over no exit tile (the engine would carry a member over), into the target least of all.
            const m = grid.clone();
            for (let i = 0; i < 50; i++) { m.set(i, 0, 255); m.set(i, 49, 255); m.set(0, i, 255); m.set(49, i, 255); }
            formation.gather(members, room, tiles, slots, m);
        }
        selfDefense(members);
        return;
    }
    // Formed: not in while what is set up (or coming) by the landing would beat half its healing. It went back
    // in to the defenders that had just driven it out, and lost a member coming in.
    if (!pressing(q) && entryCovered(members, o, q, into)) {
        if (q.heldSince === undefined) q.heldSince = Game.time;
        if (Game.time - q.heldSince >= ENTRY_HOLD) {
            const first = (o.plan.barriers || [])[0];
            if (first) attack.shift(target, first[0], first[1], true);
            delete q.heldSince; delete q.stage;
        }
        q.phase = 'held';
        selfDefense(members);
        return;
    }
    delete q.heldSince;
    delete q.stage;
    q.cross = { into, from: staging, to: target, since: Game.time, prefer };
    if (crossTick(members, o, q) === 'failed') selfDefense(members);
}

// ---------------------------------------------------------------- boosting
// Every TOUGH, RANGED_ATTACK, MOVE and HEAL part with its T3 compound, or the member doesn't leave home.
// The guard quads' boost (system.guardBoosts.boost) gives up on compounds still missing after a window
// and leaves with what it has: E19N44's quads went into E17N43 with only MOVE boosted (2026-12-05) and
// lost two members.
function t3() { return require('system.guardSquads').BOOSTS_BY_PART(); }
function unboosted(c) {
    const map = t3();
    return (c.body || []).filter(p => map[p.type] && p.boost !== map[p.type]);
}
function fullyBoosted(c) { return unboosted(c).length === 0; }
let labTick = -1, labsUsed = new Set();
// A member waiting at home (for a compound, or for the rest of its squad): first it answers a creep of ours
// beside it asking for its tile (Traveler.giveWay: the "x;y" a stuck creep says), then it parks like any
// idle creep (combat.tactics.parkAtHome: 4-8 from the storage, off roads and work tiles). Parked only clear
// of the labs, storage and terminal, members stood in the base's roads and choke tiles, and never gave way
// (E19N44, 2026-12-06).
function waitAtHome(c) {
    if (c.spawning || c.fatigue || !c.room || c.room.name !== c.memory.homeRoom) return;
    const { Traveler } = require('traveler');
    if (Traveler.giveWay(c)) return;
    if (!require('combat.tactics').parkAtHome(c)) boosts.parkAway(c);
}
// One tick of boosting for a member: true while it is not done (it waits at home, out of the labs' way).
function attackBoost(c) {
    const m = c.memory;
    if (c.spawning) return true;
    if (fullyBoosted(c)) {
        if (!m.guardBoostDone) { m.guardBoostDone = true; m.guardPhase = 'assembling'; }
        delete m.guardBlocked;
        return false;
    }
    delete m.guardBoostDone;
    m.guardPhase = 'boosting';
    if (c.room.name !== m.homeRoom) {
        m.guardBlocked = 'not fully boosted: back home';
        c.travelTo(pos(25, 25, m.homeRoom), { range: 20 });
        return true;
    }
    if (labTick !== Game.time) { labTick = Game.time; labsUsed = new Set(); }
    const r = boosts.roomState(m.homeRoom);
    if (!r) { m.guardBlocked = 'no boost labs leased'; waitAtHome(c); return true; }
    const map = t3(), count = {};
    for (const p of unboosted(c)) count[map[p.type]] = (count[map[p.type]] || 0) + 1;
    const move = map[MOVE];
    const order = Object.keys(count).sort((a, b) => (b === move) - (a === move));
    const waiting = [];
    for (const resource of order) {
        const id = Object.keys(r.assignments).find(k => r.assignments[k] === resource);
        const lab = id && Game.getObjectById(id);
        const n = count[resource];
        if (!lab || (lab.store[resource] || 0) < 30 * n || (lab.store[RESOURCE_ENERGY] || 0) < 20 * n ||
            (lab.mineralType && lab.mineralType !== resource)) { waiting.push(resource); continue; }
        if (labsUsed.has(lab.id)) { waitAtHome(c); return true; }   // another member is on it this tick
        if (!c.pos.isNearTo(lab)) { c.travelTo(lab, { range: 1, maxRooms: 1 }); return true; }
        if (lab.boostCreep(c) === OK) labsUsed.add(lab.id);
        return true;
    }
    m.guardBlocked = 'waiting for ' + waiting.join(', ') + ' in its lab';
    waitAtHome(c);
    return true;
}

// ---------------------------------------------------------------- travel
// Next door to the target, nothing steps onto the border into it (an exit tile there crosses at once):
// a member crossing alone is shot to pieces before the rest come (E17N43, 2026-12-05).
function noCrossing(o) {
    const staging = o.plan && o.plan.staging, into = staging && OPPOSITE[o.plan.side];
    return (name, matrix) => {
        if (name === o.target) return false;
        if (name !== staging || !matrix) return undefined;
        for (let i = 0; i < 50; i++) {
            const [x, y] = into === 1 ? [i, 0] : into === 5 ? [i, 49] : into === 7 ? [0, i] : [49, i];
            matrix.set(x, y, 255);
        }
        return matrix;
    };
}
// Single file to goal: the first member leads (waiting for stragglers), each next follows the one before.
function file(members, goal, o) {
    const cb = noCrossing(o);
    const list = ordered(members);
    for (let i = list.length - 1; i >= 1; i--) {
        const c = list[i], ahead = list[i - 1];
        if (!c.fatigue && range(c, ahead) > 1) c.travelTo(ahead.pos, { range: 1, roomCallback: cb });
    }
    const leader = list[0];
    const straggling = list.some((c, i) => i && c.room.name === leader.room.name && range(c, list[i - 1]) > 2);
    if (!leader.fatigue && !straggling) leader.travelTo(goal, { range: 3, roomCallback: cb });
}

// ---------------------------------------------------------------- the squad
function recall(c) { require('creep.recall').recall(c); }
// A creep left standing on an exit tile is moved over the border by the engine at the end of the tick. The squad
// often leaves members still (waiting next door, holding, healing up): one on an exit tile then went back and
// forth over the border every tick, and the leader, waiting for it whenever it was in its room, crept along at
// half speed (E17N44, about 190 ticks, 2026-12-06). So every member is watched for a move this tick
// (watchMoves), and one on an exit tile that got none steps a tile inward (offEdge).
function watchMoves(members) {
    for (const c of members) {
        c._moved = false;
        if (c._watched) continue;
        c._watched = true;
        // Only a move ordered counts (Traveler moves through creep.move): a travelTo that found no path, or
        // waited, ordered none. Counted as moved, the back pair of an exit by pairs, left on the exit tiles
        // when the forming-up next door had no path for them, were carried back into the target (test
        // engine; E25N31, 2026-12-06, a member then walked in alone and was killed).
        const move = c.move;
        c.move = function (...args) { this._moved = true; return move.apply(this, args); };
    }
}
function onExit(c) { return c.pos.x === 0 || c.pos.y === 0 || c.pos.x === 49 || c.pos.y === 49; }
// The direction off the border (straight in first, then the two diagonals), onto open ground nobody stands on.
function inward(c) {
    const { x, y } = c.pos;
    const straight = x === 0 ? RIGHT : x === 49 ? LEFT : y === 0 ? BOTTOM : TOP;
    const options = { [RIGHT]: [RIGHT, TOP_RIGHT, BOTTOM_RIGHT], [LEFT]: [LEFT, TOP_LEFT, BOTTOM_LEFT],
        [BOTTOM]: [BOTTOM, BOTTOM_RIGHT, BOTTOM_LEFT], [TOP]: [TOP, TOP_RIGHT, TOP_LEFT] }[straight];
    const terrain = c.room.getTerrain ? c.room.getTerrain() : Game.map.getRoomTerrain(c.room.name);
    for (const d of options) {
        const nx = x + STEPS[d][0], ny = y + STEPS[d][1];
        if (nx < 1 || ny < 1 || nx > 48 || ny > 48 || terrain.get(nx, ny) === TERRAIN_MASK_WALL) continue;
        const things = c.room.lookForAt ? [].concat(c.room.lookForAt(LOOK_CREEPS, nx, ny) || [], c.room.lookForAt(LOOK_STRUCTURES, nx, ny) || []) : [];
        if (things.some(t => t.body || (t.structureType && t.structureType !== STRUCTURE_ROAD && t.structureType !== STRUCTURE_CONTAINER &&
            !(t.structureType === STRUCTURE_RAMPART && t.my)))) continue;
        return d;
    }
    return 0;
}
function offEdge(members) {
    for (const c of members) {
        if (c._moved || c.fatigue || c.spawning || !c.pos || !onExit(c)) continue;
        const d = inward(c);
        if (d) c.move(d);
    }
}
function run(creep) {
    begin();
    const id = creep.memory.attackSquad;
    if (handled.has(id)) return;
    handled.add(id);
    const all = attack.squadMembers(id).filter(c => c.body && c.memory);
    const members = ordered(all.filter(c => !c.spawning));
    if (!members.length) return;
    watchMoves(members);
    try {
        runSquad(creep, id, all, members);
    } finally {
        offEdge(members);
    }
}
// Members gone since the last tick with AGED_TTL or less to live aged out (q.aged); q.ttl: each one's life left.
function trackAge(q, members) {
    const ttl = q.ttl || {};
    for (const name in ttl) {
        if (members.some(c => c.name === name)) continue;
        if (ttl[name] <= AGED_TTL && !(q.aged || []).includes(name)) q.aged = (q.aged || []).concat(name).slice(-4);
        delete ttl[name];
    }
    for (const c of members) ttl[c.name] = c.ticksToLive || 1500;
    q.ttl = ttl;
}
// A squad of the order other than `id` in the target, all its members there, none about to expire.
function holding(o, id) {
    return o.squads.some(s => {
        if (s.id === id) return false;
        const inside = attack.squadMembers(s.id).filter(c => c.room && c.room.name === o.target);
        return inside.length > 0 && inside.length >= (s.size || 4) && inside.every(c => (c.ticksToLive || 0) > EXPIRING);
    });
}
// A squad a member of which aged out presses the attack with what is left: it holds by the wall and fires
// until its members die, whatever the towers and defenders put on it (no reset, no backing off, no going out,
// no held entry). A member killed after that is no loss (system.attackQuads.countLosses). Backing off, the
// remnants of E17N43's squads wandered the room or blinked between two tiles firing at nothing for up to
// 100 ticks; then (briefly) the last two suicided, and the order counted them as killed (2026-12-06).
function pressing(q) { return !!(q.aged && q.aged.length); }
function runSquad(creep, id, all, members) {
    members.forEach((c, i) => { c._off = i; });
    const raw = attack.order(creep.memory.destination);
    const q = raw && raw.squads.find(s => s.id === id);
    // o.plan is this squad's breach (routeOf): the ideal one, or the fallback it switched to.
    const o = raw && q ? new Proxy(raw, { get: (t, k) => (k === 'plan' ? routeOf(t, q) : t[k]) }) : raw;
    if (!o || !q || members.some(c => c.memory.attackRecall)) { for (const c of members) { c.memory.attackRecall = 1; recall(c); } return; }
    // Boosting at home: nobody leaves until every member has every part T3-boosted and the squad has
    // spawned (system.attackQuads lets it go with 3 if the 4th never comes).
    const forming = q.spawned < 4 || all.some(c => c.spawning);
    let preparing = false;
    for (const c of members) if (attackBoost(c)) preparing = true;
    if (preparing || forming) {
        for (const c of members) if (c.memory.guardBoostDone) waitAtHome(c);
        q.phase = 'boosting';
        return;
    }
    trackAge(q, members);
    // Safe mode: nothing to do there for 20,000 ticks. Home to unboost and recycle.
    if (attack.safeModeLeft(o) > 0) {
        for (const c of members) c.memory.attackRecall = 1;
        for (const c of members) recall(c);
        return;
    }
    // Once a member aged out the rest press on (pressing): no resets, no backing off, no going out.
    if (pressing(q)) { delete q.reset; if (!q.hop) delete q.out; }
    if (!o.plan || o.plan.none || !o.plan.staging) { selfDefense(members); q.phase = 'waiting'; return; }
    if (q.departed === undefined) { q.departed = Game.time; q.size = members.length; }
    const target = o.target, staging = o.plan.staging;
    const inTarget = members.filter(c => c.room.name === target);
    // Crossing by pairs (before 2026-12-08): left to the usual rules (a squad split over the border regroups).
    delete q.entry; delete q.exit;
    // Over the border as one, in or out.
    if (q.cross) {
        if (crossTick(members, o, q) === 'moving') return;
        // Done or broken off: what to do now, from where they stand.
        return runSquad(creep, id, all, members);
    }
    if (q.out && inTarget.length) return outTick(members, o, q);
    delete q.out;
    if (inTarget.length === members.length) {
        if (q.hop) return outTick(members, o, q);
        return siegeTick(members, o, q);
    }
    if (inTarget.length) {
        if (q.hop) return hop(members, q.hop, o, q);
        // Split over the border (no pair crossing under way): the ones inside come back out and the
        // squad goes in again together. Walking the rest in after them one by one is how a member is
        // left alone in reach of the towers.
        const r = inTarget[0].room, v = view(r);
        fire(inTarget, r, null); heal(inTarget, siege.nowMap(v));
        const matrix = tileGrid(r, v, true);
        for (const c of inTarget) if (!c.fatigue) c.travelTo(pos(25, 25, staging), { range: 22, roomCallback: name => name === r.name ? matrix.clone() : undefined });
        const outside = members.filter(c => c.room.name !== target);
        selfDefense(outside);
        if (outside.some(c => c.room.name !== staging)) file(outside, pos(25, 25, staging), o);
        delete q.stage;
        q.phase = 'regroup';
        return;
    }
    // None in the target: a switch of breach waiting for it to be out (by the old side) takes effect.
    if (q.pendingRoute !== undefined) {
        if (q.pendingRoute) q.route = q.pendingRoute; else delete q.route;
        delete q.pendingRoute;
        return;
    }
    if (!members.every(c => c.room.name === staging)) {
        q.phase = 'travel';
        delete q.stage;
        selfDefense(members);
        file(members, pos(25, 25, staging), o);
        return;
    }
    if (q.arrived === undefined) {
        // The trip, measured: the next squad's lead (system.attackQuads.lead).
        const trip = Game.time - q.departed;
        q.arrived = Game.time;
        o.travel = o.travel ? Math.round((o.travel + trip) / 2) : trip;
    }
    q.phase = 'staging';
    // Healing next door after a reset, before going back in.
    if (q.reset && !members.every(c => c.hits >= c.hitsMax * RESUME_HITS)) { heal(members, null); selfDefense(members); return; }
    delete q.reset;
    // One quad at a time on the target while the one inside is whole: in once a member of it is gone (it
    // fights on with three; choose keeps the two apart) or it is about to expire. Waiting for its last member
    // kept E17N43's next squad next door through the old one's last 150 ticks (2026-12-06).
    if (holding(o, id)) { selfDefense(members); return; }
    if (q.hop) {
        // Hop while its barrier stands; then go back to the plan.
        const r = Game.rooms[target];
        const standing = !r || r.lookForAt(LOOK_STRUCTURES, q.hop.bx, q.hop.by).some(s => s.structureType === STRUCTURE_RAMPART || s.structureType === STRUCTURE_WALL);
        if (standing) return hop(members, q.hop, o, q);
        delete q.hop;
    }
    // The plan starts with a barrier only a hop reaches: hop it (while it stands, as far as we see).
    const seen = Game.rooms[target];
    const first = (o.plan.barriers || []).find(([x, y]) => !seen ||
        seen.lookForAt(LOOK_STRUCTURES, x, y).some(s => s.structureType !== STRUCTURE_ROAD && s.structureType !== STRUCTURE_CONTAINER));
    if (first && first[2]) {
        const h = hopLine(o.plan.side, first[0], first[1], target, staging);
        if (h) { q.hop = h; return hop(members, h, o, q); }
    }
    return enterTick(members, o, q);
}

module.exports = { run, offEdge, inward, trackAge, holding, pressing, routeOf, canSwitch, switchRoute, arrange, stageSlots, attackBoost, fullyBoosted, waitAtHome, threatened, entryCovered, noCrossing, file, choose, fire, heal, hop, hopLine, edgeAnchor, edgeTile, anchorGrid, step, siegeTick, outTick, enterTick, anchorUnsafe, anchorRisk, safest };
