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
const skirmish = require('combat.skirmish');
const scavenge = require('combat.scavenge');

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

// Split squads (dismantlers in front, only the back pair heals): a member under this is healed before any
// pre-heal, and by the healers of another squad of ours beside it when theirs are whole.
const HELP_HITS = 0.9;
const RESET_LONG = 20;        // a split squad's reset ends this late with everyone over LOSING_FLOOR, calm or not
const SAFE_WAIT_LEFT = 500;   // a safe mode is waited out next door only with this much life left after it
const REBOUND_HITS = 0.75;    // one uncovered volley takes less than this leaves: over it, judged on its whole body

let tick = -1, handled = new Set(), views = {}, claims = {};
function begin() { if (tick !== Game.time) { tick = Game.time; handled = new Set(); views = {}; claims = {}; } }
// Tiles squads that acted before this one this tick step onto (claim, from run): { room: Set of KEYs }. With two
// squads in a room, both stepped onto one tile, each lost a member's move and was torn, and the eight of them stood
// tangled up for good (E17N43, test engine, 2026-12-16).
function claimed(room) { return claims[room] || NONE; }
const NONE = new Set();
function claim(members) {
    for (const c of members) {
        const d = c._moved && STEPS[c._dir];
        if (!d || !c.room) continue;
        (claims[c.room.name] || (claims[c.room.name] = new Set())).add(siege.KEY(c.pos.x + d[0], c.pos.y + d[1]));
    }
}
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
    // (dynamic: false: his creeps don't count, they move. Another squad of ours holds its spot: always in the way.)
    for (const c of room.find(FIND_CREEPS)) if (!own.has(c.name) && (opts.dynamic !== false || (c.memory && c.memory.attackSquad))) creeps.add(siege.KEY(c.pos.x, c.pos.y));
    for (const t of claimed(room.name)) creeps.add(t);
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
    for (const t of claimed(room.name)) m.set(...siege.XY(t), 255);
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
        const others = new Set(room.find(FIND_CREEPS).filter(c => !own.has(c.name)).map(c => siege.KEY(c.pos.x, c.pos.y)).concat([...claimed(name)]));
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
    // opts.whole: only by a way that gets there. With none the game's search still gives the way to the nearest tile it could
    // reach: E23N51's squads (shardX, 2026-12-28) took a step of it and one back, 7,47 and 8,47, for the rest of their lives.
    if (opts.whole && result.incomplete) return 'stuck';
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
// The front pair of a dismantler squad: WORK, or ATTACK in its place (combat.siege.arm: against a player whose creeps
// live off the energy dismantling drops). Either works from beside the wall, and can't heal the tick it does.
function breaks(c) { return !!(c.getActiveBodyparts && (c.getActiveBodyparts(WORK) > 0 || c.getActiveBodyparts(ATTACK) > 0)); }
// Only some of the squad heal (a split squad, combat.siege.dismantler): two pre-heals for four members.
function splitSquad(members) {
    const has = (c, type) => (c.body || []).some(p => p.type === type);
    return members.some(c => breaks(c) && !has(c, HEAL)) && members.some(c => has(c, HEAL));
}
// The raw damage a tick member c may stand in on a split squad: what it can be healed back from when a volley
// finds it uncovered (combat.siege.rebounds), by its whole TOUGH. Judged whole, not as it is now: hit once, it
// is on its way back up where this holds, and backing off would only cost the wall.
function reboundRaw(c, heal) {
    if (nerve) return staffing.rawNeeded(wholeOf(c), heal);
    return siege.rebounds((c.body || []).filter(p => p.type === TOUGH && p.boost).length, heal);
}
// Uncovered once more (no heal on it this tick), would the volley after that beat all the squad's healing on it?
function atRisk(c, raw, heal) {
    let lost = staffing.effectiveDamage(c, raw);
    const body = c.body.map(p => { const take = Math.min(p.hits || 0, lost); lost -= take; return { type: p.type, boost: p.boost, hits: (p.hits || 0) - take }; });
    return lost > 0 || staffing.effectiveDamage({ body }, raw) > heal;
}
function wholeOf(c) { return { body: (c.body || []).map(p => ({ type: p.type, boost: p.boost, hits: 100 })) }; }
// The most on the cautious map (liveMap x SAFETY) split-squad member c may stand in. The rebound rule is the worst
// case already, so without the margin. Under REBOUND_HITS, what it holds as it is now counts too: above, judged as
// it was after one uncovered volley, every spot by the wall turned unsafe, and the squad stepped away and back
// every few ticks without breaking anything (E28N33, test engine).
function splitRaw(c, heal) {
    const now = c.hits >= c.hitsMax * REBOUND_HITS ? wholeOf(c) : c;
    return Math.min(staffing.rawNeeded(now, heal), reboundRaw(c, heal) * margin());
}
function formationHeal(members) { return members.reduce((n, c) => n + healOf(c), 0); }
// staffing.damageCurve of a member, kept for the tick (while its hits are the same).
const curves = new WeakMap();
function curveOf(c) {
    const m = curves.get(c);
    if (m && m.t === Game.time && m.hits === c.hits) return m.f;
    const f = staffing.damageCurve(c);
    curves.set(c, { t: Game.time, hits: c.hits, f });
    return f;
}
function anchorUnsafe(members, live, heal) {
    if (splitSquad(members)) {
        const most = new Map(members.map(c => [c.name, splitRaw(c, heal)]));
        return (x, y) => members.some(c => live[siege.KEY(x + off(c)[0], y + off(c)[1])] > most.get(c.name));
    }
    const each = members.map(c => [curveOf(c), off(c)[0], off(c)[1]]);
    // (What can land on each where it would stand sticks past the formation's healing.)
    return (x, y) => each.some(([curve, dx, dy]) => curve(live[siege.KEY(x + dx, y + dy)]) > heal);
}
// splitRaw, kept for the tick as curveOf.
const splitRaws = new WeakMap();
function splitRawNow(c, heal) {
    const m = splitRaws.get(c);
    if (m && m.t === Game.time && m.hits === c.hits && m.heal === heal && m.nerve === nerve) return m.raw;
    const raw = splitRaw(c, heal);
    splitRaws.set(c, { t: Game.time, hits: c.hits, heal, nerve, raw });
    return raw;
}
// What sticks on the member at (x, y) past the heal (for picking the safest place).
function anchorRisk(members, live, heal, x, y) {
    let worst = 0;
    const split = splitSquad(members);
    for (const c of members) {
        const raw = live[siege.KEY(x + off(c)[0], y + off(c)[1])];
        worst = Math.max(worst, split ? raw - splitRawNow(c, heal) : curveOf(c)(raw) - heal);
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
function fire(members, room, wall, focus) {
    if (wall && siege.spared(wall)) wall = null;   // its rampart gone: left for the looters
    const hostiles = hostileCreeps(room);
    // Only what is within 3 of the squad is ever in reach: the rest left out once, not measured from each member again.
    const xs = members.map(c => c.pos.x), ys = members.map(c => c.pos.y);
    const x0 = Math.min(...xs) - 3, x1 = Math.max(...xs) + 3, y0 = Math.min(...ys) - 3, y1 = Math.max(...ys) + 3;
    const about = s => { const p = s.pos, x = p.x, y = p.y; return x >= x0 && x <= x1 && y >= y0 && y <= y1; };
    // Never an ally's (on its way through his room, with somebody else's creep about, a squad shot what of his was in range);
    // walls and ramparts only in the target.
    const white = Memory.whiteList || [], there = !members[0].memory.destination || room.name === members[0].memory.destination;
    const structures = room.find(FIND_HOSTILE_STRUCTURES).filter(s => about(s) && !(s.owner && white.includes(s.owner.username)) && (there || s.structureType !== STRUCTURE_RAMPART) && s.structureType !== STRUCTURE_CONTROLLER &&
        s.structureType !== STRUCTURE_KEEPER_LAIR && s.structureType !== STRUCTURE_POWER_BANK && s.structureType !== STRUCTURE_INVADER_CORE);
    const ramparts = new Set(structures.filter(s => s.structureType === STRUCTURE_RAMPART).map(s => s.pos.x * 50 + s.pos.y));
    const walls = !there ? [] : room.find(FIND_STRUCTURES).filter(s => s.structureType === STRUCTURE_WALL && s.hits && about(s));
    const under = s => ramparts.has(s.pos.x * 50 + s.pos.y);
    const order = attack.order(members[0].memory.destination);
    const planned = new Set((order && order.plan && order.plan.barriers || []).map(b => b[0] * 50 + b[1]));
    const corePriority = s => BREAK_PRIORITY[s.structureType] !== undefined ? BREAK_PRIORITY[s.structureType] : 2;
    const cores = structures.filter(s => s.structureType !== STRUCTURE_RAMPART && under(s));
    // Spared (storage, terminal: combat.siege.spared): never a target itself; the rampart over it is.
    const open = s => s.structureType !== STRUCTURE_RAMPART && !under(s) && !siege.spared(s);
    // For a member that can't reach the wall the squad works on: one of the plan's, else the one nearest that wall (beside
    // it: the breach gets wider), the weakest of those as near. By what is under them, E23N51's second ATTACK member took
    // 24M off 11,42 (an extension's) while the first was on the tower's at 9,42, with 10,42 between the two untouched
    // (2026-12-27). null with no such wall.
    const widen = list => (wall && list.length ? list.slice().sort((a, b) => planned.has(b.pos.x * 50 + b.pos.y) - planned.has(a.pos.x * 50 + a.pos.y) ||
        range(a, wall) - range(b, wall) || a.hits - b.hits)[0] : null);
    // Dismantlers (WORK, combat.defenseProfile 'none'): a member beside the wall it works on dismantles it, else
    // beside an unramparted structure, a planned barrier, a rampart over his core, any rampart or wall. A member
    // dismantling can't heal that tick (heal: only when someone needs it).
    for (const c of members) {
        c._dismantling = false;
        if (!breaks(c)) continue;
        const melee = !c.getActiveBodyparts(WORK);
        const beside = list => list.filter(o => range(c, o) <= 1);
        // With ATTACK: a creep of his beside it off the ramparts, the weakest (on one, the rampart takes it). Not one with
        // ATTACK of its own, which strikes back.
        const prey = melee ? beside(hostiles).filter(h => !intel.onRampart(h) && !intel.assess(h).melee).sort((a, b) => a.hits - b.hits)[0] : null;
        // Open structures beside it first (a few ticks each), then the wall it works on.
        let t = prey || beside(structures).filter(open).sort((a, b) => a.hits - b.hits)[0];
        if (!t && wall && range(c, wall) <= 1) t = wall;
        const barriers = beside(structures.filter(s => s.structureType === STRUCTURE_RAMPART)).concat(beside(walls));
        if (!t) t = widen(barriers) || barriers.filter(b => planned.has(b.pos.x * 50 + b.pos.y)).sort((a, b) => a.hits - b.hits)[0];
        if (!t) t = barriers.filter(b => cores.some(s => s.pos.x === b.pos.x && s.pos.y === b.pos.y)).sort((a, b) => a.hits - b.hits)[0];
        if (!t) t = barriers.sort((a, b) => a.hits - b.hits)[0];
        if (!t || (melee ? c.attack(t) : c.dismantle(t)) !== OK) continue;
        c._dismantling = true; c._worked = Game.time;
        if (!melee) scavenge.dropped(room.name, c, t);
    }
    for (const c of members) {
        if (!c.getActiveBodyparts(RANGED_ATTACK)) continue;
        const near = (list, r = 3) => list.filter(o => range(c, o) <= r);
        let target = null;
        // Any creep of his in range off a rampart, armed ones (or healers) first, then the weakest. Only armed
        // ones were shot: E17N43's filler kept refilling the tower the dismantlers were breaking (2026-12-08).
        const armed = h => (intel.assess(h).dps || intel.assess(h).heal ? 1 : 0);
        const creeps = near(hostiles).filter(h => !intel.onRampart(h));
        if (creeps.length) target = creeps.includes(focus) ? focus : creeps.sort((a, b) => armed(b) - armed(a) || a.hits - b.hits)[0];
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
            target = widen(barriers) || onPlan.sort((a, b) => a.hits - b.hits)[0] || (overCore[0] && overCore[0].r) ||
                barriers.sort((a, b) => a.hits - b.hits)[0] || near(hostiles).sort((a, b) => a.hits - b.hits)[0];
        }
        if (!target) continue;
        c._worked = Game.time;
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
        c._fired = true;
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
// A split squad has two healers for four members, and he picks whom to shoot. By exposure alone the pre-heals
// went to the dismantlers, whole, tick after tick (the tiles nearest his towers); E7N12's towers shot the healer
// instead (shardX, 9300642 and 9301156). So there: first a member that couldn't come back from one more
// volley with no heal on it (atRisk) or is under HELP_HITS, then the healers (without them the rest can't come
// back), then the dismantlers. A graze alone doesn't come first: a healer healed a dismantler missing 108 and took
// the next volley bare (9301163).
const FOCUS_WEIGHT = [1, 0.5];
// Members of other squads of ours in the room, down under HELP_HITS, in reach of healer h: the lowest.
// E7N12's old squad had two healers healing themselves, whole, three tiles from the healer that died.
function neighbour(h, members) {
    if (!h.room || !h.room.find) return null;
    return (h.room.find(FIND_MY_CREEPS) || []).filter(c => c.memory && c.memory.attackSquad && !members.includes(c) &&
        c.hits < c.hitsMax * HELP_HITS && range(h, c) <= 3).sort((a, b) => a.hits - b.hits)[0] || null;
}
function heal(members, now) {
    const same = members.filter(c => c.room.name === members[0].room.name);
    // Every action costs CPU: with nobody hurt and nothing to see coming (travel), no heals.
    if (!now && same.every(c => c.hits >= c.hitsMax)) return;
    const incoming = c => now ? staffing.effectiveDamage(c, now[siege.KEY(c.pos.x, c.pos.y)] || 0) : 0;
    const split = splitSquad(members);
    const all = split ? formationHeal(same) : 0;
    const broken = c => c.hits < c.hitsMax && (c.hits < c.hitsMax * HELP_HITS || !!now && atRisk(c, now[siege.KEY(c.pos.x, c.pos.y)] || 0, all));
    const rank = new Map(same.map(c => [c.name, !split ? 0 : broken(c) ? 2 : healOf(c) > 0 ? 1 : 0]));
    const order = same.slice().sort((a, b) => rank.get(b.name) - rank.get(a.name) || (incoming(b) + b.hitsMax - b.hits) - (incoming(a) + a.hitsMax - a.hits));
    const need = new Map(same.map(c => [c.name, c.hitsMax - c.hits]));
    order.forEach((c, i) => { if (FOCUS_WEIGHT[i]) need.set(c.name, need.get(c.name) + incoming(c) * FOCUS_WEIGHT[i]); });
    const given = {};
    // A dismantler keeps dismantling (a heal cancels it) unless a member is down past DISMANTLE_FLOOR. Its body
    // is sized for the back pair alone to hold the planned damage (siege.tolerance); counting what is about
    // to land too, the towers' every volley had the front pair healing two ticks in three.
    const pressed = same.some(c => c.hits < c.hitsMax * DISMANTLE_FLOOR);
    const needy = same.some(c => c.hits < c.hitsMax * HELP_HITS);
    // Split: the missing hits of a graze don't outbid a pre-heal (ranked order first, then the need left).
    const first = (a, b) => (split ? rank.get(b.name) - rank.get(a.name) : 0) || need.get(b.name) - need.get(a.name);
    for (const h of same.filter(c => c.getActiveBodyparts(HEAL) && (pressed || !c._dismantling)).sort((a, b) => healOf(b) - healOf(a))) {
        const st = intel.assess(h);
        // Nobody of its own down: a member of another squad of ours that is.
        const other = needy ? null : neighbour(h, members);
        if (other) { if (range(h, other) <= 1) h.heal(other); else h.rangedHeal(other); continue; }
        const patients = same.filter(c => range(h, c) <= 3 && need.get(c.name) > 0).sort(first);
        // A heal at range takes the place of its shot (one RANGED_ATTACK or ranged heal a tick; a heal beside it doesn't): only
        // for one that is low. In a 2x2 all are beside each other; in a line over the border the end one never fired (E14N47).
        const p = h._fired && patients[0] && range(h, patients[0]) > 1 && patients[0].hits >= patients[0].hitsMax * RESET_HITS ? patients.find(c => range(h, c) <= 1) : patients[0];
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

// ---------------------------------------------------------------- a line over the border
// His walls stand up against the border (combat.siege.cramped): there is no room for the 2x2, and the border hop has two of
// the four at work every other tick. So all go in at once, side by side (the user's idea, 2026-12-30, for shardX E14N47):
//   - Next door each on its own lane, one tile in from the border; over it together. On the exit tiles in his room they fire,
//     and are carried back by the border itself: one tick there, one volley. Next door they heal each other; in again as soon
//     as each lives through the next volley with LINE_KEEP of its hits left.
//   - Up to the wall, one step further in, where that holds: with RANGED_ATTACK alone if what can land on one is healed as it
//     comes; with ATTACK or WORK, which reach nothing from the border, as long as each lives through the way there and back.
//     Threatened there, back onto the exit tiles and out.
//   - All on one wall: the next of the way in that takes least, two tiles wide, row by row from the border (lineWall).
//   - Lanes too hot for LINE_WAIT ticks: others, away from his defenders. Two squads never share one.
//   - Room made, LINE_ROWS deep with RANGED_ATTACK (up to its reach the line does as much as a 2x2, and is out faster), two with
//     ATTACK or WORK (from there on they have to move up): out, and in again as the 2x2 it was, for the usual siege.
// q.line: { side, staging, lanes: { name: tile along the border }, wall: [x, y], t, hot: since when too dangerous }.
const LINE_KEEP = 0.15, LINE_MARGIN = 1.1, LINE_WAIT = 25, LINE_LOW = 0.6, LINE_ROWS = 3;
const BESIDE_WORTH = 0.5;
function lineRows(members) { return members.some(breaks) ? 2 : LINE_ROWS; }
function lineTiles(side, a) {
    const s = side === 7 || side === 1 ? 1 : 48;
    return { out: edgeTile(side, a, 1, false), exit: edgeTile(side, a, 0, false), edge: edgeTile(side, a, 0, true), up: side === 7 || side === 3 ? [s, a] : [a, s] };
}
function standsOn(c, [x, y]) { return c.pos.x === x && c.pos.y === y; }
// Does it live through `n` volleys of `raw` as it is now?
function outlasts(c, raw, n = 1) { return staffing.effectiveDamage(c, raw * n * LINE_MARGIN) <= c.hits - c.hitsMax * LINE_KEEP; }
// The wall to break from lanes `list`: { wall, cost } or null. Of every two columns side by side whose walls down to that depth
// are his (no rock; a rampart they stand beside is worth more than a wall as thick: a mass attack does it the same damage and
// wears down the ones around it), the pair with the least to break for those in reach of its first one; there, the first in reach. With no
// such pair, the weakest wall in reach.
function lineWall(v, side, list, melee, rows) {
    const from = list.map(a => lineTiles(side, a)[melee ? 'up' : 'edge']), reach = melee ? 1 : 3;
    const ups = list.map(a => lineTiles(side, a).up);
    const beside = ([x, y]) => (!melee && v.ramparted.has(siege.KEY(x, y)) ? BESIDE_WORTH * ups.filter(([ux, uy]) => siege.range(ux, uy, x, y) <= 1).length : 0);
    const inReach = ([x, y]) => from.filter(([fx, fy]) => siege.range(fx, fy, x, y) <= reach).length;
    let best = null;
    for (let a = Math.max(1, list[0] - 3); a <= Math.min(47, list[list.length - 1] + 3); a++) {
        const left = [];
        let open = true;
        for (let d = 1; open && d <= rows; d++) for (const n of [a, a + 1]) {
            const t = siege.sideTile(side, n, d), k = siege.KEY(...t);
            if (siege.standable(v, k)) continue;
            if (!v.barriers.has(k)) { open = false; break; }
            left.push({ t, hits: v.barriers.get(k).hits || 1 });
        }
        const first = open && left.find(b => inReach(b.t));
        if (!first) continue;
        const cost = left.reduce((n, b) => n + b.hits, 0) / (inReach(first.t) + beside(first.t));
        if (!best || cost < best.cost) best = { wall: first.t, cost };
    }
    if (best) return best;
    for (const [k, b] of v.barriers) {
        const t = siege.XY(k), n = inReach(t);
        if (n && (!best || (b.hits || 1) / n < best.cost)) best = { wall: t, cost: (b.hits || 1) / n };
    }
    return best && { wall: best.wall, cost: best.cost + 1e12 };
}
function pickLine(members, o, q, v, live, scale) {
    const side = o.plan.side, staging = o.plan.staging, next = Game.rooms[staging], nv = next && siege.viewOf(next);
    const melee = members.some(breaks), theirs = new Set();
    for (const s of o.squads) if (s.id !== q.id && s.line && s.line.side === side && Game.time - s.line.t <= 5) for (const n in s.line.lanes) theirs.add(s.line.lanes[n]);
    const here = Game.map.getRoomTerrain(staging);
    const open = a => {
        const t = lineTiles(side, a);
        return !theirs.has(a) && siege.standable(v, siege.KEY(...t.edge)) && here.get(...t.exit) !== TERRAIN_MASK_WALL && here.get(...t.out) !== TERRAIN_MASK_WALL &&
            (!nv || siege.standable(nv, siege.KEY(...t.out))) && (!melee || siege.standable(v, siege.KEY(...t.up)));
    };
    const list = ordered(members), k = list.length;
    let best = null;
    for (let a = 1; a + k - 1 <= 48; a++) {
        const lanes = Array.from({ length: k }, (_, i) => a + i);
        if (!lanes.every(open)) continue;
        const w = lineWall(v, side, lanes, melee, lineRows(members));
        if (!w) continue;
        const raw = Math.max(...lanes.map(n => live[siege.KEY(...lineTiles(side, n)[melee ? 'up' : 'edge'])])) * scale;
        const safe = list.every(c => outlasts({ body: wholeOf(c).body, hits: c.hitsMax, hitsMax: c.hitsMax }, raw, melee ? 3 : 1));
        if (!best || safe > best.safe || (safe === best.safe && (safe ? w.cost < best.cost || (w.cost === best.cost && raw < best.raw) : raw < best.raw))) best = { lanes, wall: w.wall, cost: w.cost, raw, safe };
    }
    if (!best) return null;
    // Who breaks walls in the middle, the healers beside them.
    const middle = best.lanes.slice().sort((x, y) => Math.abs(x - best.lanes[0] - (k - 1) / 2) - Math.abs(y - best.lanes[0] - (k - 1) / 2) || x - y);
    const lanes = {};
    if (splitSquad(members)) list.slice().sort((x, y) => breaks(y) - breaks(x)).forEach((c, i) => { lanes[c.name] = middle[i]; });
    else list.forEach((c, i) => { lanes[c.name] = best.lanes[i]; });
    return { side, staging, lanes, wall: best.wall, t: Game.time };
}
// One tick of it. False: not the way here (any more); nothing was ordered.
function lineTick(members, o, q) {
    const target = o.target, room = Game.rooms[target], v = room && view(room);
    const inside = members.filter(c => c.room.name === target), outside = members.filter(c => c.room.name !== target);
    const scale = learn(members, q);
    q.seen = {};
    const live = v && siege.liveMap(v);
    const L0 = q.line, gone = L0 && members.some(c => L0.lanes[c.name] === undefined);
    const broken = v && L0 && !v.barriers.has(siege.KEY(...L0.wall));
    if (!inside.length) {
        if (outside.some(c => c.room.name !== o.plan.staging)) { delete q.line; return false; }
        if (v && !siege.cramped(v, o.plan.side, L0 ? lineRows(members) : 2)) {
            // Off the border first, all of them: forming up on it, one was carried back in alone.
            if (L0 && outside.some(onExit)) {
                for (const c of outside) if (onExit(c) && !c.fatigue) c.move(L0.side);
                heal(outside, null);
                L0.t = Game.time;
                q.phase = 'line';
                return true;
            }
            // In by the gap it made, not where the plan had it (looked at again with the next tick's view).
            if (L0) { o.replan = 1; console.log('[attack] ' + target + ' ' + q.id + ': room made by the border; as a 2x2 again'); }
            delete q.line;
            return false;
        }
        if (!L0 && !v) return false;
        if (!L0 || gone || L0.side !== o.plan.side || L0.staging !== o.plan.staging || (v && (broken || Game.time - L0.hot >= LINE_WAIT))) {
            const L = v && pickLine(members, o, q, v, live, scale);
            if (!L) {
                delete q.line;
                // No lanes left beside another squad's: it waits its turn next door.
                if (!v || !o.squads.some(s => s.id !== q.id && s.line && Game.time - s.line.t <= 5)) return false;
                heal(members, null); selfDefense(members);
                q.phase = 'waiting';
                return true;
            }
            if (!L0) console.log('[attack] ' + target + ' ' + q.id + ': no room for a 2x2 by that border; in a line over it at ' + Object.values(L.lanes).join(',') + ', on ' + L.wall.join(','));
            q.line = L;
        }
    } else if (!L0) return false;
    const L = q.line, side = L.side, into = OPPOSITE[side], tiles = c => lineTiles(side, L.lanes[c.name]);
    // Further in than the line goes (or with no lane): the usual way out.
    if (inside.some(c => L.lanes[c.name] === undefined || !(standsOn(c, tiles(c).up) || onExit(c)))) { delete q.line; return false; }
    L.t = Game.time;
    delete q.hop; delete q.out; delete q.reset;
    q.phase = 'line';
    const melee = members.some(breaks), at = (c, tile) => (live ? live[siege.KEY(...tile)] * scale : 0);
    if (inside.length) {
        if (broken) { const w = lineWall(v, side, Object.values(L.lanes).sort((a, b) => a - b), melee, lineRows(members)); if (w) L.wall = w.wall; }
        const together = !outside.length, tired = members.some(c => c.fatigue || !c.getActiveBodyparts(MOVE)), low = inside.some(c => c.hits < c.hitsMax * LINE_LOW);
        const heals = formationHeal(members) / 2;     // the outer ones of a line are out of reach of half of it
        const holds = (c, n) => outlasts(c, at(c, tiles(c).up), n) && (melee || staffing.effectiveDamage(c, at(c, tiles(c).up)) <= heals);
        const up = inside.filter(c => standsOn(c, tiles(c).up)), free = c => siege.standable(v, siege.KEY(...tiles(c).up));
        // Room for the 2x2 made: out, and in again as one.
        const room2 = !siege.cramped(v, side, lineRows(members));
        if (room2) for (const c of up) { if (!c.fatigue) c.move(side); }
        else if (together && !up.length && !tired && !low && inside.every(c => free(c) && holds(c, melee ? 3 : 2))) for (const c of inside) c.move(into);
        else if (!(together && up.length === inside.length && !low && inside.every(c => holds(c, 2)))) for (const c of up) { if (!c.fatigue) c.move(side); }
        // (Left standing on an exit tile, the border takes it out.)
        for (const c of inside) if (!c._moved) c._bounce = true;
        fire(inside, room, wallAt(room, { x: L.wall[0], y: L.wall[1] }));
        for (const c of inside) q.seen[c.name] = { hits: c.hits, expected: staffing.effectiveDamage(c, live[siege.KEY(c.pos.x, c.pos.y)]) };
        noteHeals(q, heal(inside, siege.nowMap(v)));
    }
    if (!outside.length) return true;
    const placed = c => standsOn(c, tiles(c).out) || standsOn(c, tiles(c).exit);
    const safe = outside.every(c => outlasts(c, at(c, tiles(c)[melee ? 'up' : 'edge']), melee ? 3 : 1));
    const go = !inside.length && safe && outside.every(c => placed(c) && !c.fatigue && c.hits >= c.hitsMax * HOP_HITS);
    if (safe || inside.length || outside.some(c => c.hits < c.hitsMax)) delete L.hot; else if (L.hot === undefined) L.hot = Game.time;
    for (const c of outside) {
        const t = tiles(c), exit = standsOn(c, t.exit);
        if (go) { if (exit) c._bounce = true; else c.move(into); continue; }
        if (c.fatigue || standsOn(c, t.out)) continue;
        if (exit) c.move(side);
        else c.travelTo(pos(t.out[0], t.out[1], L.staging), { range: 0, maxRooms: 1, ignoreCreeps: false, roomCallback: noCrossing(o) });
    }
    heal(outside, null);
    selfDefense(outside.filter(c => !c._worked));
    return true;
}

// ---------------------------------------------------------------- the siege
const PICK_HOLD = 10;
const LEFT_HOLD = 10;
const SENT_MAX = 4;           // times one tile on its way sends it back before it only walks where none does (siegeTick)
const DRIVEN_HOLD = 50;
const ROOMY = 3;              // members in range of a wall another squad is on, for this one to join it there
const ROUND_AGAIN = 200;
// The goal this tick: the anchor to stand on and the wall to fire at. null: nothing to do here.
function choose(members, room, v, o, live, heal, close = false, reckless = false, q = null) {
    // The 2x2's corner, from the first member's place in it (fit): once the corner member aged out, its first
    // member's tile put every spot a tile off, and the squad walked along the wall.
    const a = { x: members[0].pos.x - off(members[0])[0], y: members[0].pos.y - off(members[0])[1] };
    // Another squad of the order in the room: its tiles, and those it is making for, are in the way.
    // (One making way for this one is as good as gone: makeWay.)
    const beside = q ? others(o, q.id, room.name).filter(x => !yielding(x.s)) : [];
    // On two fronts, one on the other front is no company: it neither shares a wall with this one nor crowds it.
    const mine = q && o.pincer && o.plan.barriers ? w => siege.frontOf(o.pincer.at, w.x, w.y) === (q.front || 0) : () => true;
    const company = q && o.pincer ? beside.filter(x => (x.s.front || 0) === (q.front || 0)) : beside;
    const theirs = new Set();
    for (const { s, at } of beside) {
        for (const c of at) theirs.add(siege.KEY(c.pos.x, c.pos.y));
        if (s.spot && Game.time - s.spot.t <= 2) for (const t of siege.footprint(s.spot.x, s.spot.y, 2)) theirs.add(t);
    }
    for (const t of siege.footprint(a.x, a.y, 2)) theirs.delete(t);
    const dist = siege.reach(v, { x: a.x, y: a.y }, 2, theirs.size ? theirs : undefined);
    const tol = OFFSETS.map(() => Infinity);
    const split = splitSquad(members);
    for (const c of members) tol[c._off] = split ? splitRaw(c, heal) : staffing.rawNeeded(c, heal);
    // Short of a member (aged out): its tile neither fires nor takes damage. Counted as one that fires, the
    // three left stepped along the wall after a structure only the empty corner was in range of.
    const slots = members.length < OFFSETS.length ? OFFSETS.map((_, i) => members.some(c => c._off === i)) : undefined;
    const opts = { dist, damage: live, tolerance: tol, slots };
    // Only spots nobody else stands on (the squad before this one may still be at the wall).
    const own = new Set(members.map(c => c.name));
    const taken = new Set(room.find(FIND_CREEPS).filter(c => !own.has(c.name) && !(q && yielded(c, o))).map(c => siege.KEY(c.pos.x, c.pos.y)).concat([...theirs]));
    const free = s => !taken.size || siege.footprint(s.x, s.y, 2).every(t => !taken.has(t));
    // Walls: with no defender about, from beside them where that still holds (opts.close).
    const wallOpts = close ? Object.assign({}, opts, { close: true }) : opts;
    // reckless (pressing, and in its last PRESS_LAST ticks): the best spot, safe or not (safe ones still rank first).
    // Not the anchor it was just driven off (LEFT_HOLD): what it learns of the towers' damage (learn) rises after a volley
    // and eases off over the next ticks, and on the edge of holding it stepped back on two ticks later, again and again.
    const tower = q && !reckless ? towersHold(members, v, q.surprise || 1, heal) : () => true;
    const left = q && q.left && Game.time - q.left.t < LEFT_HOLD ? q.left : null;
    const holds = (x, y) => tower(x, y) && !(left && left.x === x && left.y === y);
    // One it will not be sent off again for his creeps on the ramparts (steady: threatened's own test) before one it
    // steps onto and back from every few ticks. Alone in the room only: two squads keep to a wall by q.pick, below, and
    // with this they worked the same one for half as long (E17N43, test engine).
    const stays = q && !reckless && !company.length ? towersHold(members, v, q.surprise || 1, heal, true) : () => true;
    const wallSpot = k => {
        const list = siege.spots(v, k, wallOpts).filter(s => (s.safe || reckless) && free(s) && holds(s.x, s.y));
        const s = list.find(s => (!list[0].adjacent || s.adjacent) && stays(s.x, s.y));
        return s ? Object.assign(s, { steady: true }) : list[0];
    };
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
    const work = members.some(breaks);
    // The plan's way in all open (nothing left of it to break): any distance. Their body is sized for the fight at
    // its end (combat.siege.planNeed), and there is no wall of the plan to keep to: held to NEARBY_STEPS, a squad
    // stood at the border, 19 steps from a tower in the open, for the rest of its life (E7N12, test engine).
    const barriers = (o.plan.barriers || []).filter(([x, y]) => v.barriers.has(siege.KEY(x, y)) || v.blocking.has(siege.KEY(x, y)));
    const easy = s => s.dist === 0 || s.worst <= heal || (work && (!barriers.length || s.dist <= NEARBY_STEPS));
    let best = null;
    for (const s of v.structures) {
        if (s.ramparted || siege.spared(s)) continue;
        // Dismantlers take it apart from beside it (one RANGED_ATTACK each would take ages from range 3).
        const spot = siege.spots(v, siege.KEY(s.x, s.y), work ? wallOpts : opts).find(sp => sp.safe && easy(sp) && free(sp) && (!work || sp.adjacent > 0) && holds(sp.x, sp.y));
        // "Immediately accessible": a safe spot for it the quad can walk to (only through spots that hold),
        // nothing to break first. Cheap kills before grinding a wall.
        if (!spot || spot.dist > NEAR_STEPS) continue;
        const score = spot.dist + (BREAK_PRIORITY[s.type] !== undefined ? BREAK_PRIORITY[s.type] * 5 - 20 : 0);
        if (!best || score < best.score) best = { spot, score, x: s.x, y: s.y };
    }
    if (best) return { spot: best.spot, wall: null, kind: 'structure', target: { x: best.x, y: best.y } };
    // His workers in the open, before any wall.
    const game = q && !reckless ? hunt(members, room, v, q, beside, work, k => siege.spots(v, k, wallOpts).filter(s => s.safe && free(s) && holds(s.x, s.y)),
        from => walkable(members, v, live, q.surprise || 1, heal, from || a, taken)) : null;
    if (game) return game;
    // The plan's barriers, in order: the first one there is a safe spot for.
    // With another squad in: the wall that one is on, if there is room for (nearly) the whole squad to fire on it;
    // else the plan's walls, then the second breach's, the first with as much room; else the one with the most.
    if (company.length) {
        const standing = ([x, y]) => v.barriers.has(siege.KEY(x, y)) || v.blocking.has(siege.KEY(x, y));
        const shared = company.map(x => x.s.wall && x.s.wall.split(',').map(Number)).filter(w => w && standing(w));
        const second = ((o.plan.fallback && o.plan.fallback.barriers) || []).filter(standing);
        const roomy = Math.min(ROOMY, members.length);
        // It keeps to the wall it picked (q.pick) until that has had no room for PICK_HOLD ticks: the other squad
        // stepping back and in again closed and opened its spot, and it turned round between two walls every few
        // ticks without firing on either (E17N43, test engine). Driven off its spot by the wall within DRIVEN_HOLD
        // ticks, it fires from where it stands if all are in range there, rather than step up and be driven off again.
        const pick = q.pick && standing(q.pick.at) ? q.pick : null;
        const at = ([x, y], spot) => ({ spot, wall: { x, y }, kind: 'barrier' });
        const driven = q.backedAt !== undefined && Game.time - q.backedAt < DRIVEN_HOLD;
        const here = w => siege.spots(v, siege.KEY(w[0], w[1]), opts).find(s => s.x === a.x && s.y === a.y && s.safe && s.inRange >= members.length);
        if (pick) {
            const spot = (driven && here(pick.at)) || wallSpot(siege.KEY(pick.at[0], pick.at[1]));
            if (spot && spot.inRange >= roomy) { pick.ok = Game.time; return at(pick.at, spot); }
        }
        let most = null, choice = null;
        for (const w of shared.concat(barriers, second)) {
            const spot = wallSpot(siege.KEY(w[0], w[1]));
            if (!spot) continue;
            if (spot.inRange >= roomy) { choice = at(w, spot); break; }
            if (!most || spot.inRange > most.spot.inRange) most = at(w, spot);
        }
        choice = choice || most;
        if (pick && choice && Game.time - pick.ok < PICK_HOLD) {
            const k = siege.KEY(a.x, a.y);
            return at(pick.at, { x: a.x, y: a.y, k, inRange: 0, adjacent: 0, worst: live[k], safe: true, dist: 0 });
        }
        if (choice) { q.pick = { at: [choice.wall.x, choice.wall.y], ok: Game.time }; return choice; }
    } else if (q) delete q.pick;
    // Past the plan: the ramparts over its towers, then spawns, then the rest.
    const cores = v.structures.filter(s => s.ramparted).sort((s1, s2) =>
        (BREAK_PRIORITY[s1.type] !== undefined ? BREAK_PRIORITY[s1.type] : 2) - (BREAK_PRIORITY[s2.type] !== undefined ? BREAK_PRIORITY[s2.type] : 2));
    const list = barriers.map(([x, y]) => ({ x, y, kind: 'barrier' })).concat(cores.filter(mine).map(s => ({ x: s.x, y: s.y, kind: 'core' })));
    const picked = pickWall(v, list, wallSpot, work, q || {}, siege.damageOf((q && q.body) || o.body || { ranged: 20 }) || 1, mine);
    if (picked) return picked;
    // Every wall held: what of his is outside his walls (his structures with no rampart over them, containers, his
    // creeps with no weapon: miners, haulers, claimers), from a spot that holds, the nearest. E25N31's second squad
    // stood by the border for its life while a miner, its link and container worked outside his walls (2026-12-17).
    const loose = looseTargets(room, v);
    const ground = loose.length && q && !reckless ? walkable(members, v, live, q.surprise || 1, heal, a, taken) : null;
    let near = null;
    for (const t of loose) {
        const spot = siege.spots(v, siege.KEY(t.x, t.y), opts).find(s => s.safe && free(s) && holds(s.x, s.y) && s.dist <= NEAR_STEPS && (!ground || ground.has(siege.KEY(s.x, s.y))) && siege.footprint(s.x, s.y, 2).every(k => openGround(v)[k]));
        if (spot && (!near || spot.dist < near.spot.dist)) near = { spot, t };
    }
    if (near) return { spot: near.spot, wall: near.t.container ? { x: near.t.x, y: near.t.y } : null, kind: 'loose', target: { x: near.t.x, y: near.t.y },
        held: barriers[0] ? { x: barriers[0][0], y: barriers[0][1] } : null };
    return { spot: null, wall: barriers[0] ? { x: barriers[0][0], y: barriers[0][1] } : null, kind: barriers.length ? 'blocked' : 'none' };
}
// The wall to work on, of `list` (the plan's, then those over his structures: in that order) or, with none of them to
// be had, any other he has: { spot, wall, kind } or null.
//   - One the front pair can stand beside before one only the healers' few RANGED_ATTACK reach (work: a dismantler squad).
//   - It stays with the wall it is on (q.on) while a spot there holds, until the plan's first wall is another one.
//   - ...or, on a wall that is none of the plan's, until the plan's first has had a spot that holds for BACK_HOLD ticks
//     running and is less work, the walk counted. E23N51's squad (shardX, 2026-12-27), driven off 9,42 (17.8M left), took
//     14,38 (51.3M) and stayed with it once 9,42 was safe again, and the next squad would have joined it there.
//   - A wall it lost every spot at is left alone for SHUT_HOLD ticks (q.shut) if there is any other.
// Taking the first wall with a safe spot, afresh every tick, E27N36's squad (shardX, 2026-12-21, 9530126-9530799) walked
// between the walls at 3,18 and 22,14, fifteen tiles apart, for its last 670 ticks: his one boosted defender followed it
// west, each time it turned back east he went back in, and 3,18 was the plan's first and safe again. Nothing came off either.
const SHUT_HOLD = 100;
const BACK_HOLD = 25;
const LOOK_AGAIN = 10;         // ticks between looks at every wall he has while none will do (q.none; it costs CPU)
function pickWall(v, list, wallSpot, work, q, damage, mine = () => true) {
    const id = w => w.x + ',' + w.y;
    const standing = w => v.barriers.has(siege.KEY(w.x, w.y)) || v.blocking.has(siege.KEY(w.x, w.y));
    const spots = new Map();
    const spotOf = w => { if (!spots.has(id(w))) spots.set(id(w), wallSpot(siege.KEY(w.x, w.y)) || null); return spots.get(id(w)); };
    const good = w => { const s = spotOf(w); return !!s && (!work || s.adjacent > 0); };
    const best = w => good(w) && spotOf(w).steady;
    const shut = q.shut || {};
    for (const k in shut) if (Game.time - shut[k] >= SHUT_HOLD) delete shut[k];
    const open = w => shut[id(w)] === undefined;
    const first = list[0] && id(list[0]);
    const take = w => {
        if (!q.on || q.on.x !== w.x || q.on.y !== w.y) q.on = { x: w.x, y: w.y, kind: w.kind };
        q.on.first = first;
        return { spot: spotOf(w), wall: { x: w.x, y: w.y }, kind: w.kind };
    };
    // Back to the plan's first wall from one of none of its own (on.back: since when that would do).
    const hitsOf = w => { const k = siege.KEY(w.x, w.y); return (v.barriers.get(k) || v.blocking.get(k) || {}).hits || 0; };
    const backTo = (all, w) => {
        const to = all[0];
        const pays = to && to.kind === 'barrier' && !all.some(l => l.kind === 'barrier' && id(l) === id(w)) && open(to) && best(to) &&
            hitsOf(to) + spotOf(to).dist * damage < hitsOf(w);
        if (!pays) { delete w.back; return false; }
        if (w.back === undefined) w.back = Game.time;
        return Game.time - w.back >= BACK_HOLD;
    };
    const on = q.on;
    if (on && standing(on)) {
        const moved = on.first !== first && list[0] && good(list[0]) && open(list[0]);
        if (!moved && good(on) && !backTo(list, on)) return take(on);
        if (!spotOf(on)) shut[id(on)] = Game.time;
    }
    if (Object.keys(shut).length) q.shut = shut; else delete q.shut;
    // Any other wall: the least work, the walk to it counted as what the squad would have done meanwhile.
    let rest = null;
    const others = () => rest || (rest = [...v.barriers.keys()].map(k => { const [x, y] = siege.XY(k); return { x, y, kind: 'barrier', hits: v.barriers.get(k).hits || 0 }; })
        .filter(w => mine(w) && !list.some(l => l.x === w.x && l.y === w.y) && spotOf(w)).sort((a, b) => a.hits + spotOf(a).dist * damage - b.hits - spotOf(b).dist * damage));
    let w = list.find(w => open(w) && best(w));
    if (!w && work && !(Game.time - q.none < LOOK_AGAIN)) {
        w = others().find(w => open(w) && best(w));
        if (w) delete q.none; else q.none = Game.time;
    }
    w = w || list.find(w => open(w) && good(w)) || list.find(w => open(w) && spotOf(w)) || list.find(good) || list.find(spotOf);
    if (w) return take(w);
    delete q.on;
    return null;
}
// ---------------------------------------------------------------- his workers
// What brings him his energy, outside his walls with nothing to guard it: his creeps with WORK or CARRY and no weapon, on
// open ground, from a spot that holds by a way that holds all along (walkable: also past his defenders on the ramparts).
// shardX E23N51 (2026-12-27, 9749900): two miners at 9,9 and 13,6 and a hauler took 1,600 into his storage every 100 ticks
// and had his six towers full again, while the squads worked on 15M ramparts at the other end of the room.
//   - Miners first (they stay where they are), then haulers; one within HUNT_NEAR steps before one further off.
//   - A squad sets out for a miner only, or anything near. It leaves its wall for one further off once in HUNT_AGAIN ticks:
//     he spawns the next at once, and it would walk to and fro all its life. A hunt is over after HUNT_MAX ticks.
//   - One squad of the order at a time, whole, and with life left for the way and some more.
//   - No way there from this side: goRound.
//   - With nothing of a wall in its reach (q.idle: his defenders hold them) it goes on hunting, whatever is due.
//   - Sent back SENT_MAX times from one tile on the way there or back, it goes on by its full healing (q.push, setNerve; not with one of
//     his boosted defenders in the room): his towers on the least healed member kept it stepping to and fro at 14,44.
// q.hunt: { since, t }, q.hunted: the tick the last one ended.
const HUNT_STEPS = 60, HUNT_NEAR = 10, HUNT_AGAIN = 300, HUNT_MAX = 200, HUNT_LIFE = 50, HUNT_BACK = 150, HUNT_IDLE = 10;
function hunting(s) { return !!(s && s.hunt && Game.time - s.hunt.t <= 2); }
function hunt(members, room, v, q, beside, work, spotsOf, ways) {
    const over = () => { if (q.hunt) { q.hunted = Game.time; delete q.hunt; } delete q.flank; delete q.penned; return null; };
    if (pressing(q) || q.reset || members.length < (q.size || 4) || beside.some(x => hunting(x.s))) return over();
    if (q.hunt && Game.time - q.hunt.since > HUNT_MAX) return over();
    const open = openGround(v), white = Memory.whiteList || [];
    const live = (c, type) => c.body.some(p => p.type === type && p.hits !== 0);
    const list = room.find(FIND_HOSTILE_CREEPS).filter(c => c.body && !(c.owner && white.includes(c.owner.username)) && open[siege.KEY(c.pos.x, c.pos.y)] &&
        !c.body.some(p => p.type === ATTACK || p.type === RANGED_ATTACK || p.type === HEAL) && (live(c, WORK) || live(c, CARRY)));
    if (!list.length) return over();
    const life = Math.min(...members.map(c => c.ticksToLive || 1500)), far = q.hunt || q.hunted === undefined || Game.time - q.hunted >= HUNT_AGAIN ||
        (q.idle && Game.time - q.idle.t <= 2 && q.idle.t - q.idle.since >= HUNT_IDLE);
    let ground = null, best = null, score = Infinity, shut = null;
    for (const c of list) {
        const miner = live(c, WORK);
        const within = q.hunt || (far && miner) ? HUNT_STEPS : HUNT_NEAR;
        for (const s of spotsOf(siege.KEY(c.pos.x, c.pos.y))) {
            // Those with ATTACK or WORK strike from beside it; the rest shoot, as many as can.
            if (s.dist > within || s.dist + HUNT_LIFE > life || (work && !s.adjacent)) continue;
            const n = s.dist + (work ? 0 : 2 * (members.length - s.inRange)) + (miner || s.dist <= HUNT_NEAR ? 0 : HUNT_STEPS);
            if (n >= score || !siege.footprint(s.x, s.y, 2).every(k => open[k])) continue;
            if (!ground) ground = ways();
            if (ground.has(siege.KEY(s.x, s.y))) { score = n; best = { spot: s, c }; } else if (miner && (!shut || s.dist < shut.dist)) shut = s;
        }
    }
    if (!best) {
        const at = q.penned || Game.time;
        over();
        // A miner there and no way to it from here that holds; at nothing else either for PENNED ticks: round by another side.
        if (shut && far && !beside.length) {
            q.penned = at;
            if (Game.time - Math.max(at, q.struck || 0) >= PENNED) goRound(members, room, v, q, shut, life, ways);
        }
        return null;
    }
    delete q.penned;
    if (!q.hunt) q.hunt = { since: Game.time };
    q.hunt.t = Game.time;
    return { spot: best.spot, wall: null, kind: 'loose', target: { x: best.c.pos.x, y: best.c.pos.y } };
}
// Pinned on the side it came in by, with a miner of his to be had: out, and in by the side with the shortest way (by the
// rooms around, then over ground that holds) to `spot`, where it can be shot from. E23N51 (9750369): a squad came in from the
// south, two of his boosted defenders came to 12,43 and 13,43 over it, and it stood at 7,47 with 850 ticks to live; from the
// west border the miner at 9,9 is a dozen steps off, out of their reach.
// q.flank: { side, staging, entry, since } from then (routeOf) until the hunt is over; q.pendingFlank: until it is out.
const PENNED = 15, FLANK_FOR = 300, CROSS_ROOM = 60;
// (Also for a wall it has no way to: siegeTick.)
function goRound(members, room, v, q, spot, life, ways, to = 'his workers') {
    if (Game.time - q.flankedAt < HUNT_AGAIN) return;
    q.flankedAt = Game.time;
    const { Traveler } = require('traveler'), expansion = require('system.expansion');
    const from = q.staging, me = members[0].owner && members[0].owner.username;
    const shut = name => { const owner = name !== room.name && expansion.ownerOf(name); return name === room.name || Traveler.checkAvoid(name) || (!!owner && owner !== me); };
    const ground = ways(spot), dist = siege.reach(v, spot, 2);
    let best = null;
    for (const side in v.exits) {
        const staging = v.exits[side];
        if (staging === from || shut(staging)) continue;
        // The landing nearest the spot, with both its tiles on that border open.
        let land = null;
        for (let i = 1; i <= 47; i++) {
            const [x, y] = +side === LEFT ? [1, i] : +side === RIGHT ? [47, i] : +side === TOP ? [i, 1] : [i, 47], k = siege.KEY(x, y);
            if (!ground.has(k) || (land && dist[k] >= dist[land.k])) continue;
            const edge = +side === LEFT ? [[0, i], [0, i + 1]] : +side === RIGHT ? [[49, i], [49, i + 1]] : +side === TOP ? [[i, 0], [i + 1, 0]] : [[i, 49], [i + 1, 49]];
            if (edge.every(([ex, ey]) => siege.standable(v, siege.KEY(ex, ey)))) land = { k, x, y };
        }
        if (!land) continue;
        const route = Traveler.findRoute(from, staging, { routeCallback: name => (shut(name) ? Infinity : undefined) });
        if (!route) continue;
        const walk = CROSS_ROOM * Object.keys(route).length + dist[land.k];
        if (walk + 2 * HUNT_LIFE <= life && (!best || walk < best.walk)) best = { walk, side: +side, staging, entry: [land.x, land.y] };
    }
    if (!best) return;
    q.pendingFlank = { side: best.side, staging: best.staging, entry: best.entry };
    q.out = 1;
    console.log('[attack] ' + room.name + ' ' + (q.id || '') + ': pinned; round by ' + best.staging + ' to ' + to + ', about ' + best.walk + ' steps');
}
function openGround(v) { return v._outside || (v._outside = siege.outside(v)); }
// His things the squad can get at outside his walls: { x, y, container } (on open ground or beside it).
function looseTargets(room, v) {
    const out = [], open = openGround(v), white = Memory.whiteList || [];
    const reachable = (x, y) => siege.neighbours(siege.KEY(x, y)).some(k => open[k]) || open[siege.KEY(x, y)];
    for (const s of v.structures) if (!s.ramparted && !siege.spared(s) && reachable(s.x, s.y)) out.push({ x: s.x, y: s.y });
    for (const s of room.find(FIND_STRUCTURES)) if (s.structureType === STRUCTURE_CONTAINER && !v.ramparted.has(siege.KEY(s.pos.x, s.pos.y)) && reachable(s.pos.x, s.pos.y)) out.push({ x: s.pos.x, y: s.pos.y, container: true });
    for (const c of room.find(FIND_HOSTILE_CREEPS)) {
        if (c.owner && white.includes(c.owner.username)) continue;
        if ((c.body || []).some(p => p.type === ATTACK || p.type === RANGED_ATTACK) || !open[siege.KEY(c.pos.x, c.pos.y)]) continue;
        out.push({ x: c.pos.x, y: c.pos.y });
    }
    return out;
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
// On a split squad, also by what a member can't be healed back from once a volley has found it uncovered
// (reboundRaw), which is what counts for a whole one; and the member furthest down is sure of all the healing
// (heal() puts both healers on it), so it is judged on that: half called every uncovered volley a threat and sent
// the squad off a spot that held. Others down at the same time: half, as before.
// Would the towers alone have threatened() send it off the anchor at (x, y)? (Its first test: what each member is
// sure of, half the healing, against what the towers do there.) choose keeps to anchors where they don't: picked by the
// whole healing, a spot by E7N12's wall was stepped onto, backed off from the next tick and stepped onto again, every
// three ticks for a hundred (2026-12-17).
// parked: his creeps on his ramparts or behind them counted too, as threatened() does: a spot it won't be sent off again.
function towersHold(members, v, scale, full, parked = false) {
    const split = splitSquad(members);
    const down = split ? members.filter(c => c.hits < c.hitsMax).sort((a, b) => a.hits - b.hits)[0] : null;
    const towers = siege.towerMap(v);
    const held = parked ? v.hostiles.map(h => [h, siege.heldReach(v, h)]).filter(([, r]) => r) : [];
    const each = members.map(c => ({ dx: off(c)[0], dy: off(c)[1], curve: curveOf(c), most: split ? reboundRaw(c, full) : Infinity,
        heal: split && (c === down || c.hits >= c.hitsMax) ? full : full * sureShare(split) }));
    return (x, y) => each.every(m => {
        const k = siege.KEY(x + m.dx, y + m.dy);
        let tower = towers[k] * scale;
        for (const [h, r] of held) tower += (r.ranged[k] ? h.ranged || 0 : 0) + (r.melee[k] ? h.melee || 0 : 0);
        return !(tower > m.most) && m.curve(tower) <= m.heal;
    });
}
// Would threatened() send the squad off the anchor at (x, y), for the towers or for his creeps on the ramparts where they
// stand now? For the walk: E23N51's squad (shardX, 2026-12-22, from 9568100) had its way to the harvesters in the north-west
// over 19,35, where his six towers do 783 a tick on a member: nothing to the walk's test (unsafe: all the healing, 1,536),
// too much for threatened's (half of it, 768). It stepped on and was sent back to 20,36 every other tick, over 50 times.
function sentBack(members, v, scale, full) {
    const holds = towersHold(members, v, scale, full, true);
    return (x, y) => !holds(x, y);
}
// The anchors the squad can walk to from `a` with none on the way that sends it back or doesn't hold.
function walkable(members, v, live, scale, heal, a, taken) {
    const back = sentBack(members, v, scale, heal), unsafe = anchorUnsafe(members, live, heal);
    const seen = new Set([siege.KEY(a.x, a.y)]), queue = [[a.x, a.y]];
    for (let i = 0; i < queue.length; i++) for (let d = 1; d <= 8; d++) {
        const x = queue[i][0] + STEPS[d][0], y = queue[i][1] + STEPS[d][1], k = siege.KEY(x, y);
        if (!siege.anchorOk(x, y, 2) || seen.has(k)) continue;
        seen.add(k);
        if (siege.footprint(x, y, 2).every(t => siege.standable(v, t) && !taken.has(t)) && !unsafe(x, y) && !back(x, y)) queue.push([x, y]);
    }
    return new Set(queue.map(([x, y]) => siege.KEY(x, y)));
}
function threatened(members, v, scale, full) {
    const split = splitSquad(members);
    const down = split ? members.filter(c => c.hits < c.hitsMax).sort((a, b) => a.hits - b.hits)[0] : null;
    const towers = siege.towerMap(v);
    const K = siege.KEY;
    const dist = (ax, ay, bx, by) => Math.max(Math.abs(ax - bx), Math.abs(ay - by));
    const armed = v.hostiles.filter(h => members.some(c => dist(c.pos.x, c.pos.y, h.x, h.y) <= LOOKAHEAD));
    const steps = LOOKAHEAD - 3;
    const quadDps = members.reduce((n, c) => n + intel.assess(c).ranged, 0);
    for (const c of members) {
        const heal = split && (c === down || c.hits >= c.hitsMax) ? full : full * sureShare(split);
        const most = split ? reboundRaw(c, full) : Infinity;
        const tower = towers[K(c.pos.x, c.pos.y)] * scale;
        if (tower > most || staffing.effectiveDamage(c, tower) > heal) return true;
        let raw = tower, parked = false, open = 0;
        const openHits = new Set();
        for (const h of armed) {
            const r = dist(c.pos.x, c.pos.y, h.x, h.y);
            // On his ramparts or behind them: what it can do from where it can get to over them (siege.heldReach): a
            // melee one only beside his walls. Counted as in the open, a 40-ATTACK one two tiles behind E7N12's wall
            // drove squads off spots it could never have reached (2026-12-17).
            const held = siege.heldReach(v, h);
            if (held) {
                const k = K(c.pos.x, c.pos.y);
                const add = (held.ranged[k] ? h.ranged || 0 : 0) + (held.melee[k] ? h.melee || 0 : 0);
                if (add) { raw += add; parked = true; }
                continue;
            }
            // In the open and able to walk into reach.
            if ((h.ranged && r <= 3 + steps) || (h.melee && r <= 1 + steps)) {
                open += (h.ranged || 0) + (r <= 1 + steps ? h.melee || 0 : 0);
                openHits.add(h);
            }
        }
        if (!(raw + open > most || staffing.effectiveDamage(c, raw + open) > heal)) continue;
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
    const taken = claimed(members[0].room.name);
    if (taken.size && members.some(c => taken.has(siege.KEY(c.pos.x + STEPS[dir][0], c.pos.y + STEPS[dir][1])))) return false;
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
    const live = raw.map(d => d * scale * margin());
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
    // (With nerve, only for a member that is low: backing off for every hard volley, a spare squad spent its life walking
    // away from E7N12's wall and back, test engine.)
    if (!press && !q.reset && ((!nerve && (shock || lost)) || members.some(c => c.hits < c.hitsMax * (nerve ? NERVE_RESET : RESET_HITS)) ||
        (!nerve && q.losing >= LOSING_TICKS && members.some(c => c.hits < c.hitsMax * (splitSquad(members) ? REBOUND_HITS : LOSING_FLOOR))))) {
        q.reset = Game.time;
        console.log('[attack] ' + o.target + ' ' + q.id + ': backing off to reset');
    }
    if (q.reset && members.every(c => c.hits >= c.hitsMax * RESUME_HITS) && q.calm >= CALM_TICKS) delete q.reset;
    // A split squad always has two members uncovered: towers that keep picking one take a little off somebody
    // every other tick, however far it backed off, and it was never calm again (E28N33, test engine).
    if (q.reset && Game.time - q.reset >= RESET_LONG && splitSquad(members) && members.every(c => c.hits >= c.hitsMax * LOSING_FLOOR)) delete q.reset;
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
        const s = here ? { x: p.x, y: p.y } : regroup(members, room, v, live, quadHeal, o, q) || safest(members, v, live, quadHeal);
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
        // (A spare squad stays: walking out past them and in again is how E7N12's lost a member each time, test engine. It
        // backs off to where it holds, below.)
        if (r === 'stuck' && !q.spare) { q.out = 1; return outTick(members, o, q); }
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
        if (!q.reset && s.dir) { q.backedOff = (q.backedOff || 0) + 1; q.backedAt = Game.time; q.left = { x: anchor.x, y: anchor.y, t: Game.time }; if (q.walk && q.walk.t === Game.time - 1) { const at = anchor.x + ',' + anchor.y; q.walk.sent[at] = (q.walk.sent[at] || 0) + 1; if (q.walk.sent[at] >= SENT_MAX && (q.hunt || Game.time - q.hunted < HUNT_BACK)) q.push = 1; } }
        if (!q.reset && stalled(members, o, q, room, anchor, null)) return outTick(members, o, q);
        fire(members, room, null);
        noteHeals(q, heal(members, now));
        q.phase = q.reset ? 'reset' : 'siege';
        return;
    }
    // Walls are fired on from beside them (mass attack) wherever that holds (choose, close).
    // Dismantlers always go beside the wall (they work at range 1).
    const dismantlers = members.some(breaks);
    const c = choose(members, room, v, o, live, quadHeal, bold || press || dismantlers, press && (!!q.charge || lastTicks(members)), q);
    if (q.pendingFlank && q.out) return outTick(members, o, q);
    wall = c.wall;
    let goal = c.spot;
    // Its walls held, it works on what is loose outside them, and gives the wall up to its defenders (shift: only if
    // they do hold it), so the plan goes to the next breach.
    if (c.kind === 'loose' && c.held && !press) attack.shift(o.target, c.held.x, c.held.y);
    // Already beside the wall it is breaking, and not threatened: it stays, however the spots rank this
    // tick (the ranking is cautious about defenders a step away; staying is the threatened test's call).
    // Unless a safe spot a step or two away has more members beside it (both front members mass attacking: one
    // beside the wall, one diagonal): E17N43's quad held at 22-23,4-5 on 24,6, its front pair one beside and
    // one at range 2, with 23-24,4-5 free.
    const besideNow = c.wall ? members.filter(m => range(m, pos(c.wall.x, c.wall.y, room.name)) <= 1).length : 0;
    // ...and only out of every armed creep's reach (two steps: live less the towers): with defenders posted by
    // it, a step closer cost a member (E27N36, test engine, towers 1.5x unseen).
    const towersRaw = siege.towerMap(v);
    const creepsOn = t => live[t] - towersRaw[t] * scale * margin() > 1;
    const better = c.spot && c.spot.safe && c.spot.adjacent > besideNow && (c.spot.dist || 0) <= 2 &&
        !siege.footprint(c.spot.x, c.spot.y, 2).some(creepsOn) && !members.some(m => creepsOn(siege.KEY(m.pos.x, m.pos.y)));
    const wallHere = (bold || press) && c.wall && (c.kind === 'barrier' || c.kind === 'core' || c.kind === 'blocked') &&
        besideNow > 0 && !better && wallAt(room, c.wall);
    if (wallHere) goal = anchor;
    // On the other front's side with nothing to be had from there: the way to its own may be in reach of every defender
    // drawn there (E23N51's south-west corner). Out, and in by its own front's entry.
    const round = () => {
        if (press || !o.pincer || siege.frontOf(o.pincer.at, anchor.x, anchor.y) === (q.front || 0) || Game.time - q.roundAt < ROUND_AGAIN) return false;
        q.roundAt = Game.time;
        q.out = 1;
        return true;
    };
    if (!goal && round()) return outTick(members, o, q);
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
    const there = anchor.x === goal.x && anchor.y === goal.y, still = there && c.kind !== 'structure' && c.kind !== 'loose';
    if (there && !press && stalled(members, o, q, room, anchor, still ? wall : undefined)) return outTick(members, o, q);
    // At its spot: a split squad's dismantlers (combat.siege.dismantler: only the front pair has WORK) change
    // places with a healer beside what it breaks, so they are the ones beside it.
    if (there) { delete q.walk; arrange(members, c.wall || c.target); }
    else {
        // Only through spots that hold; a step is never taken onto one that doesn't. To what is loose outside his walls, nor
        // onto one it would be sent back from the next tick (sentBack; its goal apart, which choose has weighed); to anything
        // else only once one tile has sent it back SENT_MAX times and it hasn't got there. Sent back from one tile and
        // another as his defenders move is no deadlock, and going round from the start took E7N12's raid squads through
        // more fire for less work (test engine). No way through: stalled.
        const keep = (x, y) => x === anchor.x && y === anchor.y;
        const walk = q.walk || (q.walk = { sent: {} });
        const strict = c.kind === 'loose' || Object.values(walk.sent).some(n => n >= SENT_MAX);
        const back = strict ? sentBack(members, v, scale, quadHeal) : () => false;
        const avoid = (x, y) => unsafe(x, y) || (!(x === goal.x && y === goal.y) && back(x, y));
        const r = step(members, room, v, anchor, [{ pos: pos(goal.x, goal.y, room.name), range: 0 }], press ? {} : { unsafe: avoid, keep, whole: true });
        if (range(anchor, goal) > 1) walk.t = Game.time;
        if (r === 'stuck' && round()) return outTick(members, o, q);
        // No way there for PENNED ticks: round by another side, if there is one with a way that holds. E23N51's squad (shardX,
        // 2026-12-28), three of his defenders over the south-west corner and a free wall at 14,35, went out and in at that corner.
        if (r !== 'stuck') delete q.shutIn;
        // (Not on two fronts: there it keeps his defenders where they are, while the other squad works.)
        else if (!press && !q.reset && !o.pincer) {
            if (q.shutIn === undefined) q.shutIn = Game.time;
            if (Game.time - q.shutIn >= PENNED && members.length >= (q.size || 4)) {
                const own = new Set(members.map(m => m.name)), taken = new Set(room.find(FIND_CREEPS).filter(m => !own.has(m.name)).map(m => siege.KEY(m.pos.x, m.pos.y)));
                goRound(members, room, v, q, goal, Math.min(...members.map(m => m.ticksToLive || 1500)), from => walkable(members, v, live, q.surprise || 1, quadHeal, from, taken), 'the wall at ' + (c.wall ? c.wall.x + ',' + c.wall.y : goal.x + ',' + goal.y));
                delete q.shutIn;
                if (q.pendingFlank) return outTick(members, o, q);
            }
        }
        if (!press && stalled(members, o, q, room, anchor, r === 'stuck' ? null : undefined)) return outTick(members, o, q);
    }
    fire(members, room, wallAt(room, wall));
    noteHeals(q, heal(members, now));
    q.phase = q.reset ? 'reset' : 'siege';
    q.wall = wall ? wall.x + ',' + wall.y : undefined;
    q.spot = { x: goal.x, y: goal.y, t: Game.time };
    watchIdle(members, q, wall);
}
// A member with WORK (or ATTACK: breaks) not beside `target` and one without beside it (each still in the 2x2) swap places:
// both move onto the other's tile in one tick. One pair a tick. True if it moved.
function arrange(members, target) {
    if (!target || members.some(c => c.fatigue || !c.getActiveBodyparts(MOVE))) return false;
    const t = { pos: pos(target.x, target.y, members[0].room.name) };
    const works = breaks;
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
    // Going round to his workers by another side (goRound): only the way in is that side's.
    if (q.flank && p && !p.none) return Object.assign({}, p, { side: q.flank.side, staging: q.flank.staging, entry: q.flank.entry, barriers: [], fallback: undefined });
    // Two fronts (system.attackQuads.startPincer): the second one's squad, by its own way in. No fallback on either: a
    // squad keeps to its side.
    if (order.pincer && p && !p.none) return q.front && p.second ? Object.assign({}, p, p.second, { fallback: undefined }) : p.fallback ? Object.assign({}, p, { fallback: undefined }) : p;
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
    const c = choose(members, room, v, o, live, quadHeal, false, false, q);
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
// ---------------------------------------------------------------- in the open
// A force that comes for the squad in the open (combat.skirmish): true when this handled the tick. The squad stays
// a 2x2 throughout: its healing only adds up together, and walking out in single file past them is how E7N12's
// squad was lost (2026-12-16).
//   - Played out, one of ours dies: out over the border they can't cut off, as one, while there are still SPARE_WORK
//     ticks in hand (until then it works on). Cut off: it keeps away from their melee as long as it can, firing.
//   - Nobody dies: it works on until they are ENGAGE tiles off, then fights: all fire on one of them, keeping every
//     member out of their melee's reach (kite), else within range of the one it fires on.
const ENGAGE = 7;
const SPARE_WORK = 8;
const MELEE_CLEAR = 4;
const BESIDE = 5;             // another squad of ours this close fights along
function openFight(members, o, q) {
    const room = members[0].room, v = view(room);
    if (pressing(q)) return false;
    const force = skirmish.foes(room, members, v);
    if (!force) { delete q.foe; delete q.fleeing; delete q.skirmish; return false; }
    const towers = siege.towerMap(v);
    const worker = members.some(breaks);
    // What else lands where it stands: the towers, and his armed creeps on the ramparts in reach (not of the force).
    const posted = v.hostiles.filter(h => v.ramparted.has(siege.KEY(h.x, h.y)));
    const fixed = c => towers[siege.KEY(c.pos.x, c.pos.y)] + posted.reduce((n, h) => {
        const r = Math.max(Math.abs(h.x - c.pos.x), Math.abs(h.y - c.pos.y));
        return n + (r <= 3 ? h.ranged || 0 : 0) + (r <= 1 ? h.melee || 0 : 0);
    }, 0);
    const worst = Math.max(...members.map(fixed)) * (q.surprise || 1);
    const friends = [].concat(...others(o, q.id, room.name).map(x => x.at)).filter(c => members.some(m => range(m, c) <= BESIDE));
    const verdict = skirmish.outlook(members, force.creeps, worst, worker, friends).verdict;
    attack.resisted(o.target, force.creeps, verdict, q);
    const own = new Set(members.map(c => c.name));
    const blocked = new Set(room.find(FIND_CREEPS).filter(c => !own.has(c.name)).map(c => siege.KEY(c.pos.x, c.pos.y)));
    const anchor = anchorOf(members);
    const lose = verdict === 'lose';
    if (!lose) delete q.fleeing;
    if (!lose && force.near > ENGAGE) return false;
    // Nobody to keep away from (no melee among them): the siege rules (threatened) know when to stand and shoot
    // and when to back off. Stepping up to have all in range put the quad between two defenders (E17N43, test engine).
    const melee = force.creeps.some(h => intel.assess(h).melee > 0);
    // A fight begun against melee goes on until the rest of them are gone.
    if (!lose && !melee && !q.skirmish) return false;
    let way = null;
    if (lose && anchor) {
        way = skirmish.flight(v, anchor, force, waysOut(o, v), o.plan.side, blocked);
        if (way && way.spare >= SPARE_WORK && !q.fleeing) return false;
        if (!way && !melee) return false;
        if (!q.fleeing) {
            q.fleeing = Game.time;
            console.log('[attack] ' + o.target + ' ' + q.id + ': outmatched in the open by ' + force.creeps.length + ' creeps; ' + (way ? 'out, as one' : 'cut off, holding together'));
        }
    } else if (lose && force.near > ENGAGE + SPARE_WORK) return false;
    const target = skirmish.focus(members, force.creeps, q.foe);
    q.foe = target ? target.id : undefined;
    const tired = members.some(c => c.fatigue || !c.getActiveBodyparts(MOVE));
    q.phase = lose ? 'fleeing' : 'fighting';
    if (melee) q.skirmish = 1;
    delete q.out; delete q.reset;
    let moved = false;
    if (!anchor) {
        // Torn: back together where they are, not on some safer spot further off.
        const a = rally(members, v, force, blocked);
        if (a) assemble(members, room, v, a.x, a.y, q);
        moved = true;
    } else delete q.form;
    if (!moved && way) {
        if (!way.dir) {
            q.cross = { into: way.side, from: room.name, to: v.exits[way.side], since: Game.time };
            if (crossTick(members, o, q) === 'moving') return true;
        } else { stepDir(members, way.dir); moved = true; }
    }
    if (!moved && !tired) {
        const dir = skirmish.kite(v, anchor, force, towers, blocked);
        if (dir) stepDir(members, dir);
        else if (dir === null && !lose) {
            // Their melee is out of reach: up to where all of ours reach the one to fire on, but never to within a
            // step of their melee's reach (walked up to it, the squad took its first swings on full TOUGH).
            const t = target || force.creeps.slice().sort((a, b) => range(members[0], a) - range(members[0], b))[0];
            const all = members.every(c => range(c, t) <= 3);
            // Nor onto a spot the siege rules call unsafe (towers, his defenders on the ramparts): walking up to one
            // beside E7N12's wall cost two members (9359457-9359464).
            const live = siege.liveMap(v).map(d => d * (q.surprise || 1) * margin()), held = anchorUnsafe(members, live, formationHeal(members));
            if (!all) step(members, room, v, anchor, [{ pos: t.pos, range: 2 }], { unsafe: (x, y) => held(x, y) || siege.footprint(x, y, 2).some(k => force.melee[k] <= MELEE_CLEAR), keep: (x, y) => x === anchor.x && y === anchor.y });
        }
    }
    fire(members, room, null, target);
    noteHeals(q, heal(members, siege.nowMap(v)));
    q.seen = {}; q.hits = {}; delete q.last;
    for (const c of members) q.hits[c.name] = c.hits;
    return true;
}
// The borders the squad may leave over: the plan's, and those to a room nobody hostile holds.
function waysOut(o, v) {
    const { Traveler } = require('traveler');
    const out = {};
    for (const side in v.exits) if (+side === o.plan.side || !Traveler.checkAvoid(v.exits[side])) out[side] = true;
    return out;
}
// Torn with another squad of the order in the room: the free 2x2 that takes the least walking in all, off that squad's
// members and off the spot it is coming together on, one that holds before one that doesn't; kept while it stays
// free. null without another squad, or with none within REGROUP: safest, as ever.
const REGROUP = 8;
function regroup(members, room, v, live, heal, o, q) {
    const near = others(o, q.id, room.name);
    if (!near.length) return null;
    const own = new Set(members.map(c => c.name));
    const blocked = new Set(room.find(FIND_CREEPS).filter(c => !own.has(c.name)).map(c => siege.KEY(c.pos.x, c.pos.y)));
    for (const { s } of near) if (s.form && s.form.room === room.name) for (const t of siege.footprint(s.form.x, s.form.y, 2)) blocked.add(t);
    const free = (x, y) => siege.anchorOk(x, y, 2) && siege.footprint(x, y, 2).every(t => siege.standable(v, t) && !blocked.has(t));
    if (q.form && q.form.room === room.name && free(q.form.x, q.form.y)) return q.form;
    let best = null, score = Infinity;
    const cx = Math.round(members.reduce((n, c) => n + c.pos.x, 0) / members.length), cy = Math.round(members.reduce((n, c) => n + c.pos.y, 0) / members.length);
    const dist = siege.reach(v, members[0].pos, 1);
    for (let x = Math.max(1, cx - REGROUP); x <= Math.min(47, cx + REGROUP); x++) for (let y = Math.max(1, cy - REGROUP); y <= Math.min(47, cy + REGROUP); y++) {
        if (!free(x, y) || dist[siege.KEY(x, y)] < 0) continue;
        const walk = members.reduce((n, c) => n + Math.max(Math.abs(c.pos.x - x), Math.abs(c.pos.y - y)), 0);
        const s = walk + Math.max(0, anchorRisk(members, live, heal, x, y)) / 10;
        if (s < score) { score = s; best = { x, y }; }
    }
    return best;
}
// The 2x2 to come back together on: the least walking in all, then the furthest from their melee.
function rally(members, v, force, blocked) {
    let best = null, score = Infinity;
    const xs = members.map(c => c.pos.x), ys = members.map(c => c.pos.y);
    for (let x = Math.max(1, Math.min(...xs) - 2); x <= Math.min(47, Math.max(...xs) + 2); x++) for (let y = Math.max(1, Math.min(...ys) - 2); y <= Math.min(47, Math.max(...ys) + 2); y++) {
        const tiles = siege.footprint(x, y, 2);
        if (!tiles.every(t => siege.standable(v, t) && !blocked.has(t))) continue;
        const walk = members.reduce((n, c) => n + Math.min(...tiles.map(t => { const [tx, ty] = siege.XY(t); return Math.max(Math.abs(c.pos.x - tx), Math.abs(c.pos.y - ty)); })), 0);
        const s = walk * 10 - Math.min(8, Math.min(...tiles.map(t => force.melee[t])));
        if (s < score) { score = s; best = { x, y }; }
    }
    return best;
}
// Past a force on the way that stays where it is: on to next door by a way that keeps clear of every armed one of them
// (PASS_BY tiles, the first pair of these there is a way for), through other rooms where this one is shut. Without it a squad stepped up to
// EVADE_NEAR of them, back, waited EVADE_WAIT and did it again for as long as they stood there: Atanner's two pairs besieging
// an ally's room, the squad for E5N3 (shardX E2N6, 9874918-9875001, 2026-12-31). True when it is on such a way.
// A boosted squad only stays out of their reach (the user, 2026-12-31), and shoots what of theirs comes into its own.
const PASS_BY = [[8, 8], [5, 5]], PASS_BY_BOOSTED = [[5, 3], [4, 2]], PASS_LOOK = 10;     // [from one with RANGED_ATTACK, from one with ATTACK alone]
const past = Object.create(null);         // squad id -> { sig: where they stand, t, keep: tiles kept from them (null: no way), at: worked out }
function passBy(members, o, q) {
    const staging = o.plan && o.plan.staging;
    if (!staging || members.every(c => c.room.name === staging)) return false;
    const foes = [];
    for (const name of new Set(members.map(c => c.room.name))) for (const h of hostileCreeps(members.find(c => c.room.name === name).room)) {
        const st = intel.assess(h);
        if (st.dps > 0) foes.push({ x: h.pos.x, y: h.pos.y, roomName: name, kind: st.ranged > 0 ? 0 : 1 });
    }
    const clear = keep => !members.some(c => foes.some(p => p.roomName === c.room.name && Math.max(Math.abs(p.x - c.pos.x), Math.abs(p.y - c.pos.y)) < keep[p.kind]));
    const base = noCrossing(o);
    const around = keep => (name, matrix) => {
        const r = base(name, matrix);
        if (r === false || !matrix) return r;
        const m = r || matrix;
        let any = false;
        for (const p of foes) {
            if (p.roomName !== name) continue;
            any = true;
            const n = keep[p.kind] - 1;
            for (let x = Math.max(0, p.x - n); x <= Math.min(49, p.x + n); x++) for (let y = Math.max(0, p.y - n); y <= Math.min(49, p.y + n); y++) m.set(x, y, 0xff);
        }
        return any ? m : r;
    };
    const goal = pos(25, 25, staging), sig = foes.map(p => p.roomName + p.x + ',' + p.y).sort().join('|');
    let was = past[q.id];
    const fresh = !was || was.sig !== sig || (was.keep ? was.t !== Game.time - 1 : Game.time - was.at >= PASS_LOOK) || (was.keep && !clear(was.keep));
    if (fresh) {
        const list = ordered(members), Traveler = require('traveler').Traveler;
        const keep = (members.every(skirmish.boosted) ? PASS_BY_BOOSTED : PASS_BY).find(k => clear(k) && !Traveler.findTravelPath((turned[q.id] ? list[list.length - 1] : list[0]).pos, goal, { range: 3, roomCallback: around(k) }).incomplete) || null;
        was = past[q.id] = { sig, keep, at: Game.time };
    }
    was.t = Game.time;
    if (!was.keep) return false;
    delete q.evading;
    selfDefense(members);
    file(members, goal, o, { roomCallback: around(was.keep), repath: fresh ? 1 : 0 });
    q.phase = 'travel';
    return true;
}
// Out of the target: a force it would lose to, where it stands (they followed it, or wait on the way): past them if there is
// a way (passBy), or back toward home in file, and EVADE_WAIT ticks' wait there before it comes on again. True when this
// handled the tick.
const EVADE_NEAR = 12, EVADE_NEAR_BOOSTED = 6, EVADE_WAIT = 50;
function evade(members, o, q) {
    for (const name of new Set(members.map(c => c.room.name))) {
        const list = members.filter(c => c.room.name === name), room = list[0].room;
        if (name === o.target || name === list[0].memory.homeRoom || !hostileCreeps(room).length) continue;
        const force = skirmish.foes(room, list, view(room));
        if (!force || force.near > (members.every(skirmish.boosted) ? EVADE_NEAR_BOOSTED : EVADE_NEAR)) continue;
        // Those about it: a second pair of theirs at the other end of the room isn't in this fight.
        const about = force.creeps.filter(h => list.some(c => range(c, h) <= EVADE_NEAR));
        if (skirmish.outlook(members, about.length ? about : force.creeps, 0, members.some(breaks)).verdict !== 'lose') continue;
        if (passBy(members, o, q)) return true;
        q.evading = Game.time;
        selfDefense(members);
        file(members, pos(25, 25, members[0].memory.homeRoom), o);
        q.phase = 'evading';
        return true;
    }
    if (q.evading !== undefined && Game.time - q.evading < EVADE_WAIT) { selfDefense(members); q.phase = 'evading'; return true; }
    delete q.evading;
    return false;
}
// ---------------------------------------------------------------- raids (system.attackQuads.raiding)
// His defenders out of his spawns (any of his armed creeps worth the name, not still spawning), in sight now; or,
// out of sight, any still to expire by the order's count (o.guards).
function guardsOut(o) {
    const room = Game.rooms[o.target];
    if (!room) return attack.guardsUntil(o) > Game.time;
    const profiles = require('combat.defenseProfile'), white = Memory.whiteList || [];
    return room.find(FIND_HOSTILE_CREEPS).some(h => !h.spawning && !(h.owner && white.includes(h.owner.username)) && profiles.real(profiles.strength(h)));
}
// The attack is paused while his defenders are out (the next raid squad waits for them to expire). A squad already
// bought is not: q.spare from then on, for its life. It goes in and works on his walls by the siege rules, backing off,
// changing breach and coming back as they say, and its losses don't count (system.attackQuads.countLosses). Made to wait
// next door, E23N51's stood strung out on the border for its last 700 ticks, T3 boosts and all (shardX, 2026-12-20).
//   - A raid squad in the target, once his defenders would force it off the wall (forcedOff).
//   - One next door, his defenders not due to expire within SPARE_WAIT (a raid is timed to come in as they do), or a
//     force in his room it would lose to (outmatchedInside).
// True when this handled the tick: next door, waiting out their last SPARE_WAIT ticks.
const SPARE_WAIT = 50;
function makeSpare(o, q, why) {
    if (q.spare) return;
    q.spare = Game.time;
    delete q.reset;
    console.log('[attack] ' + o.target + ' ' + q.id + ': ' + why + '; it fights on as a spare squad (its losses don\'t count)');
}
function raid(members, o, q, inTarget) {
    if (!attack.raiding(o) || q.spare || !guardsOut(o)) return false;
    if (inTarget.length === members.length) {
        if (forcedOff(members, q)) makeSpare(o, q, 'his defenders force it off the wall');
        return false;
    }
    if (inTarget.length || members.some(c => c.room.name !== o.plan.staging)) return false;
    if (attack.guardsUntil(o) - Game.time > SPARE_WAIT) { makeSpare(o, q, 'his defenders are out'); return false; }
    selfDefense(members);
    file(members, pos(25, 25, o.plan.staging), o);
    q.phase = 'waiting';
    return true;
}
// How a spare squad judges a spot. Against boosted defenders, as ever. With none of them boosted it needn't come back
// whole: without the margins (SAFETY, half the healing, the uncovered volley), only its full healing against what can
// land there. Test engine, defenders following the squad along his ramparts, three rooms: 0.1-0.3M off his walls by the
// usual rules, 6-7M so, no more lost; against boosted ones the usual rules do twice as much.
let nerve = false;
const NERVE_RESET = 0.4;
function margin() { return nerve ? 1 : SAFETY; }
function sureShare(split) { return nerve ? (split ? 0.75 : 1) : 0.5; }
function setNerve(o, q) {
    nerve = false;
    // (Or on a hunt or the way back from one, sent back time and again from one stretch of it: past that by its full healing.)
    if (q && q.push && !(q.walk && (hunting(q) || Game.time - q.hunted < HUNT_BACK))) delete q.push;
    const room = q && (q.spare || q.push) && Game.rooms[o.target];
    if (!room) return;
    const white = Memory.whiteList || [], profiles = require('combat.defenseProfile');
    nerve = !room.find(FIND_HOSTILE_CREEPS).some(h => !(h.owner && white.includes(h.owner.username)) && profiles.armedBody(h) && profiles.strength(h).boosted);
}
// Idle in the target (nothing of his fired on for IDLE_CHARGE ticks) in its last PRESS_LAST ticks: at the wall,
// whatever it takes (q.charge: pressing, and choose takes any spot).
const IDLE_CHARGE = 20;
function lastCharge(members, o, q) {
    if (!q.spare || q.charge || members.some(c => c.room.name !== o.target)) return;
    if (q.workedAt === undefined || q.struck >= Game.time - 1) q.workedAt = Game.time;
    else if (Game.time - q.workedAt >= IDLE_CHARGE && lastTicks(members)) { q.charge = Game.time; delete q.out; delete q.reset; }
}
// Would the siege rules move the squad off its spot this tick (siegeTick: a reset begun, threatened, or its spot
// unsafe while its estimates hold)?
function forcedOff(members, q) {
    const room = members[0].room, v = view(room), anchor = anchorOf(members);
    if (!anchor) return false;
    if (q.reset) return true;
    const scale = q.surprise || 1, heal = formationHeal(members);
    // The towers alone don't send a raid out (the siege rules see to them); his defenders do. E7N12's raid squad left
    // for a defender just out of his spawn ten tiles inside his walls, its spot over the towers' half-healing line.
    if (!towersHold(members, v, scale, heal)(anchor.x, anchor.y)) return false;
    if (threatened(members, v, scale, heal)) return true;
    const live = siege.liveMap(v).map(d => d * scale * margin());
    return scale >= BOLD_SCALE && anchorUnsafe(members, live, heal)(anchor.x, anchor.y);
}

// Next door: a force in the target it would lose to, seen now or in the last look (system.attackQuads.resisted).
function outmatchedInside(members, o) {
    const room = Game.rooms[o.target];
    const worker = members.some(breaks);
    if (room) {
        const v = view(room);
        const list = skirmish.atBorder(v, skirmish.roamers(room, v), o.plan.side);
        if (!list.length) return false;
        return skirmish.outlook(members, list, 0, worker).verdict === 'lose';
    }
    return !!(o.resist && o.resist.verdict === 'lose' && Game.time - o.resist.seen < RESIST_FRESH);
}
const RESIST_FRESH = 30;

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
    const works = breaks;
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
// ---------------------------------------------------------------- walls next door
// He walls off the way into his room from outside it too: shardX E19N26's only side opens on E18N26, where Harabi
// built a line of walls (760,000 hits each) from cliff to cliff, a few tiles short of the border. The spot to form up
// on was picked behind it, and the squad stood at the wall for the rest of its life (2026-12-22).
// The tiles a member can walk to from (x, y) next door (creeps left out): Uint8Array, x * 50 + y.
function walkableFrom(room, members, x, y) {
    const grid = guard.grid(room, members, false, false, true);
    const seen = new Uint8Array(2500), queue = [x * 50 + y];
    seen[queue[0]] = 1;
    for (let i = 0; i < queue.length; i++) {
        const cx = Math.floor(queue[i] / 50), cy = queue[i] % 50;
        for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
            const nx = cx + dx, ny = cy + dy, k = nx * 50 + ny;
            if (nx < 0 || ny < 0 || nx > 49 || ny > 49 || seen[k] || grid.get(nx, ny) >= 255) continue;
            seen[k] = 1;
            queue.push(k);
        }
    }
    return seen;
}
// What the squad takes off a wall a tick.
function wallDamage(members) { return members.reduce((n, c) => { const s = intel.assess(c); return n + s.melee + s.ranged + s.dismantle; }, 0); }
// The way to `goal` ({ x, y }) next door is closed: the first wall to break on the easiest way there (creep.breach.plan,
// the weakest walls first), kept in q.seal until it is gone. False when there is no such way, when it takes the squad
// more than SEAL_TICKS, or when the walls are ours.
const SEAL_TICKS = 1000;
function sealTo(members, o, q, goal) {
    const room = members[0].room, c = room.controller;
    if (c && c.owner && (c.my || (Memory.whiteList || []).includes(c.owner.username))) return false;
    const way = require('creep.breach').plan(members[0], pos(goal.x, goal.y, room.name), 0);
    // Judged by a whole squad's damage: E19N26's last two healers found the wall too much for them, and closed the
    // side for the squad behind them too.
    const body = q.body || o.body;
    if (!way.wall || way.wall.hits + way.rest > Math.max(wallDamage(members), body ? siege.damageOf(body) : 0) * SEAL_TICKS) return false;
    q.seal = { id: way.wall.id, x: way.wall.pos.x, y: way.wall.pos.y, room: room.name };
    delete q.stage;
    console.log('[attack] ' + o.target + ' ' + q.id + ': walled off in ' + room.name + '; breaking the wall at ' + q.seal.x + ',' + q.seal.y + ' (' + way.wall.hits + ')');
    return true;
}
// The 2x2 beside the wall, on the squad's side of it: the most breakers' tiles beside it, then the nearest.
function sealSpot(members, room, wall) {
    const grid = guard.grid(room, members, true, true, true), from = walkableFrom(room, members, members[0].pos.x, members[0].pos.y);
    const taken = claimed(room.name), want = Math.max(1, members.filter(breaks).length);
    let best = null, score = Infinity;
    for (let x = wall.pos.x - 2; x <= wall.pos.x + 1; x++) for (let y = wall.pos.y - 2; y <= wall.pos.y + 1; y++) {
        if (x < 1 || y < 1 || x > 47 || y > 47 || grid.get(x, y) >= 255) continue;
        const tiles = formation.tilesAt(x, y);
        if (tiles.some(t => !from[t.x * 50 + t.y] || taken.has(siege.KEY(t.x, t.y)))) continue;
        const beside = tiles.map(t => Math.max(Math.abs(t.x - wall.pos.x), Math.abs(t.y - wall.pos.y)) <= 1);
        const n = beside.filter(Boolean).length;
        const s = -Math.min(n, want) * 1000 + Math.max(Math.abs(x - members[0].pos.x), Math.abs(y - members[0].pos.y));
        if (s >= score) continue;
        const allowed = (c, i) => breaks(c) ? beside[i] : !beside[i] || n > want;
        const slots = formation.assign(members, tiles, allowed) || formation.assign(members, tiles);
        if (slots) { score = s; best = { x, y, slots }; }
    }
    return best;
}
// One tick of breaking q.seal: formed up beside it, breakers in front, everyone on that wall. False once it is gone.
function sealTick(members, o, q) {
    const room = members[0].room;
    const wall = q.seal.room === room.name && Game.getObjectById(q.seal.id);
    if (!wall) { delete q.seal; return false; }
    // Its breakers gone: out of the way of the next squad's.
    if (q.body && q.body.back && !members.some(breaks)) { selfDefense(members); q.phase = 'waiting'; return true; }
    q.phase = 'breaking';
    const grid = guard.grid(room, members, false, true, true);
    let spot = q.seal.spot;
    if (!spot || members.some(c => spot.slots[c.name] === undefined) || formation.tilesAt(spot.x, spot.y).some(t => grid.get(t.x, t.y) >= 255)) {
        spot = sealSpot(members, room, wall);
        if (spot) q.seal.spot = spot; else delete q.seal.spot;
    }
    if (spot) {
        const m = grid.clone();
        for (let i = 0; i < 50; i++) { m.set(i, 0, 255); m.set(i, 49, 255); m.set(0, i, 255); m.set(49, i, 255); }
        formation.gather(members, room, formation.tilesAt(spot.x, spot.y), spot.slots, m);
    }
    fire(members, room, wall);
    heal(members, null);
    return true;
}
// A hop's border tiles closed off the same way: the wall on the way there comes first.
function sealedHop(members, o, q, h) {
    const room = members[0].room, from = walkableFrom(room, members, members[0].pos.x, members[0].pos.y);
    const grid = guard.grid(room, members, false, false), into = OPPOSITE[o.plan.side];
    let goal = null, best = Infinity;
    for (let a = 1; a < 49; a++) {
        const [x, y] = into === TOP ? [a, 1] : into === BOTTOM ? [a, 48] : into === LEFT ? [1, a] : [48, a];
        if (grid.get(x, y) >= 255) continue;
        if (from[x * 50 + y]) return false;
        const d = Math.abs(a - (into === TOP || into === BOTTOM ? h[0] : h[1]));
        if (d < best) { best = d; goal = { x, y }; }
    }
    return !!goal && sealTo(members, o, q, goal);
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
    // One squad forms up at a time: another that is at it goes over first (two at once crossed each other's ways by
    // the border and jammed there for good: E7N12, test engine, 2026-12-16).
    if (!q.stage && others(o, q.id, staging).some(x => x.s.stage && Game.time - x.s.stage.t <= 2)) { selfDefense(members); q.phase = 'queueing'; return; }
    // The landing nearest the first barrier along the border; with none left to break, where the plan comes in
    // (E7N12, 2026-12-15: its breach open, the squads went in wherever they stood next door, 28 tiles west of it).
    // (The second of two fronts: where its plan comes in, clear of the first.)
    const near = o.pincer && q.front && o.plan.entry ? o.plan.entry : (o.plan.barriers && o.plan.barriers[0]) || o.plan.entry;
    const prefer = near ? (into === TOP || into === BOTTOM ? near[0] : near[1]) : undefined;
    if (!q.stage) {
        const mirror = near ? { x: side === 7 ? 48 : side === 3 ? 1 : near[0], y: side === 1 ? 48 : side === 5 ? 1 : near[1] } : members[0].pos;
        // One it can walk to; with none of those, the wall in the way is broken first (sealTo).
        const all = stagingMatrix(room, members), from = walkableFrom(room, members, members[0].pos.x, members[0].pos.y);
        const reachable = all.clone();
        for (let x = 1; x <= 47; x++) for (let y = 1; y <= 47; y++) if (!from[x * 50 + y]) reachable.set(x, y, 255);
        const pick = m => edgeAnchor(room, m, into, target, tilesIn(staging, members, o), tilesIn(target, members, o), mirror, prefer);
        let a = pick(reachable);
        if (!a && (a = pick(all))) {
            if (sealTo(members, o, q, a)) { sealTick(members, o, q); return; }
            a = null;
        }
        q.stage = a ? { x: a.x, y: a.y, until: Game.time + 60, landing: a.landing } : { none: 1 };
    }
    if (q.stage.none) {
        // No 2x2 against this border with a way over: plan the way in from another side. (Walking in single
        // file would cross whatever the default paths allow, open ramparts included.)
        if (q.flank) delete q.flank; else attack.closeSide(target, side);
        delete q.stage;
        selfDefense(members);
        return;
    }
    q.stage.t = Game.time;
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
    // (A spare squad is held so once: after that it goes in all the same.)
    if (!pressing(q) && !(q.spare && q.heldOnce) && entryCovered(members, o, q, into)) {
        if (q.heldSince === undefined) q.heldSince = Game.time;
        if (Game.time - q.heldSince >= ENTRY_HOLD) {
            q.heldOnce = 1;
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
// Tiles apart on the world map: side by side over a border counts as 1 (range() has no distance between rooms).
function apart(a, b) {
    if (a.pos.roomName === b.pos.roomName) return range(a, b);
    const at = p => {
        const m = /^([WE])(\d+)([NS])(\d+)$/.exec(p.roomName);
        if (!m) return undefined;
        return [(m[1] === 'E' ? +m[2] : -m[2] - 1) * 50 + p.x, (m[3] === 'S' ? +m[4] : -m[4] - 1) * 50 + p.y];
    };
    const p = at(a.pos), q = at(b.pos);
    return p && q ? Math.max(Math.abs(p[0] - q[0]), Math.abs(p[1] - q[1])) : Infinity;
}
// Single file to goal, closed up: the leader picks the step, and each of the others takes the tile the one before it leaves in the
// same tick. They walked with a tile between each two (a follower set out only once it was two behind, and the leader went on up to
// two ahead): strung out over seven tiles, half of their heals out of reach of the one shot at (the user, 2026-12-31).
//   - The leader waits while one is further than FILE_GAP behind the one ahead of it (over a border FILE_GAP_BORDER) or tired:
//     then nobody goes, and the line stays whole. Never on an exit tile: the border would take it back.
//   - Its way leads back through the line: the other end leads from then on (turned, in heap).
//   - One standing still on the tile another steps onto trades places with it. E1N10 (shardX, 2026-12-15): the third
//     member's way was over the fourth's tile, and the fourth stood still, being beside the third already: neither ever moved.
const FILE_GAP = 1, FILE_GAP_BORDER = 3;
const turned = Object.create(null);       // squad id -> true: its last member leads
function inWay(list, c) {
    const d = c._moved && STEPS[c._dir];
    return d ? list.find(m => m !== c && m.room.name === c.room.name && m.pos.x === c.pos.x + d[0] && m.pos.y === c.pos.y + d[1]) : undefined;
}
function file(members, goal, o, way) {
    const cb = (way && way.roomCallback) || noCrossing(o), id = members[0].memory && members[0].memory.attackSquad;
    const list = ordered(members);
    if (turned[id]) list.reverse();
    const strung = list.some((c, i) => i && apart(c, list[i - 1]) > (c.room.name === list[i - 1].room.name ? FILE_GAP : FILE_GAP_BORDER));
    const lead = c => { if (!c.fatigue && (onExit(c) || (!strung && !list.some(m => m.fatigue && m.room.name === c.room.name)))) c.travelTo(goal, { range: 3, roomCallback: cb, repath: way && way.repath }); };
    lead(list[0]);
    if (!strung && inWay(list, list[0]) && list.every(c => c.room.name === list[0].room.name)) {
        const old = list[0];
        old._moved = false;
        if (old.memory) delete old.memory._trav;
        list.reverse();
        turned[id] = !turned[id];
        lead(list[0]);
    }
    for (let i = 1; i < list.length; i++) {
        const c = list[i], ahead = list[i - 1];
        if (c.fatigue) continue;
        if (range(c, ahead) > 1) c.travelTo(ahead.pos, { range: 1, roomCallback: cb });
        else if (ahead._moved && inWay(list, ahead) !== c) c.move(c.pos.getDirectionTo(ahead.pos));
    }
    for (const c of list) {
        const still = inWay(list, c);
        if (still && !still._moved && !still.fatigue) still.move(still.pos.getDirectionTo(c.pos));
    }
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
        c._dir = 0;                 // the direction ordered (file)
        if (c._watched) continue;
        c._watched = true;
        // Only a move ordered counts (Traveler moves through creep.move): a travelTo that found no path, or
        // waited, ordered none. Counted as moved, the back pair of an exit by pairs, left on the exit tiles
        // when the forming-up next door had no path for them, were carried back into the target (test
        // engine; E25N31, 2026-12-06, a member then walked in alone and was killed).
        const move = c.move;
        c.move = function (...args) { this._moved = true; this._dir = args[0]; return move.apply(this, args); };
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
        if (c._moved || c._bounce || c.fatigue || c.spawning || !c.pos || !onExit(c)) continue;   // _bounce: lineTick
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
        nerve = false;
        // The last tick it fired on something of his (the creeps are new objects every tick).
        if (members.some(c => c._worked === Game.time)) {
            const o = attack.order(creep.memory.destination), q = o && o.squads && o.squads.find(s => s.id === id);
            if (q) q.struck = Game.time;
        }
        offEdge(members);
        claim(members);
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
    const spare = o.squads.some(s => s.id === id && s.spare);     // a spare one goes in beside another
    return o.squads.filter(s => {
        if (s.id === id || attack.outdated(o, s)) return false;
        const inside = attack.squadMembers(s.id).filter(c => c.room && c.room.name === o.target);
        return inside.length > 0 && inside.length >= (s.size || 4) && inside.every(c => (c.ticksToLive || 0) > EXPIRING);
    }).length >= (spare ? Math.max(2, attack.abreast(o)) : attack.abreast(o));
}
// ---------------------------------------------------------------- two squads at once (system.attackQuads.abreast)
// The order's other squads in room `name`: { s, at: its creeps there }, in the order's order.
function others(o, id, name) {
    return ((o && o.squads) || []).filter(s => s.id !== id)
        .map(s => ({ s, at: attack.squadMembers(s.id).filter(c => c.room && c.room.name === name && c.pos) })).filter(x => x.at.length);
}
// A squad a member of which aged out presses the attack with what is left: it holds by the wall and fires
// until its members die, whatever the towers and defenders put on it (no reset, no backing off, no going out,
// no held entry). A member killed after that is no loss (system.attackQuads.countLosses). Backing off, the
// remnants of E17N43's squads wandered the room or blinked between two tiles firing at nothing for up to
// 100 ticks; then (briefly) the last two suicided, and the order counted them as killed (2026-12-06).
function pressing(q) { return !!(q.aged && q.aged.length) || !!q.charge; }
// Pressing on, a squad takes spots that don't hold only in its last PRESS_LAST ticks. Anywhere earlier, E7N12's three
// left walked up to the wall beside his defenders and towers and died in four ticks, with up to 150 ticks of fire in
// them (9359174-9359187, 2026-12-17). It still doesn't back off or go out (pressing).
const PRESS_LAST = 60;
function lastTicks(members) { return Math.min(...members.map(c => c.ticksToLive || 1500)) <= PRESS_LAST; }
// ---------------------------------------------------------------- a worn-out squad makes way
// What is left of a squad short of members gives up its place to another squad of the order in the room that breaks more:
// at once with none left of its own that break walls (the healers of a split squad), otherwise once that squad has stood
// YIELD_IDLE ticks with nothing of the wall in reach. Its members go one by one, not as a 2x2, off the way to that squad's
// spot (and off its way out, if there is room) and stay near it: the healers within reach of it, a breaker beside a wall if there is room. Shut in with no way
// off it for SHUT_IN ticks and nearly over (SHUT_IN_TTL), it ends there. E23N51 (shardX, 2026-12-27): its wall can be
// struck from one tile, 10,43. The old squad's two ATTACK members aged out at 9738682 and 9738779, its healers held on
// there until 9738929 (pressing), and the next squad stood behind them from 9738660 on without a blow.
const YIELD_IDLE = 3;
const YIELD_MORE = 1.25;      // ...times what is left of it (the healers' one RANGED_ATTACK each is no reason to change places)
const YIELD_STEPS = 15;       // the furthest a member goes for a place to stand
const SHUT_IN = 10, SHUT_IN_TTL = 200;
function yielding(s) { return !!(s && s.yield && Game.time - s.yield.t <= 2); }
function yielded(c, o) { return !!(c.memory && c.memory.attackSquad) && yielding(((o && o.squads) || []).find(s => s.id === c.memory.attackSquad)); }
// For siegeTick, last: how long the squad has stood where it is with nothing to break in reach (q.idle).
function watchIdle(members, q, wall) {
    const breakers = members.filter(breaks), list = breakers.length ? breakers : members, reach = breakers.length ? 1 : 3;
    const busy = members.some(c => c._moved || c.fatigue) || q.reset || list.some(c => c._worked === Game.time) || (wall && list.some(c => range(c, pos(wall.x, wall.y, c.room.name)) <= reach));
    if (busy) delete q.idle;
    else q.idle = { since: q.idle ? q.idle.since : Game.time, t: Game.time };
}
// The squad to make way for: { s, at }, or null.
function relief(members, o, q) {
    if (members.length >= (q.size || 4)) return null;
    const mine = wallDamage(members), body = q.body || o.body || {};
    const spentOut = !!(body.work || body.attack) && !members.some(breaks);
    return others(o, q.id, o.target).filter(({ s, at }) => !yielding(s) && (!o.pincer || (s.front || 0) === (q.front || 0)) && at.length === attack.squadMembers(s.id).length && wallDamage(at) > mine * YIELD_MORE &&
        (spentOut || (q.yield && q.yield.to === s.id) || (s.idle && Game.time - s.idle.t <= 2 && s.idle.t - s.idle.since >= YIELD_IDLE)))
        .sort((a, b) => wallDamage(b.at) - wallDamage(a.at))[0] || null;
}
// The tiles a 2x2 covers walking from (x, y) to where `dist` (combat.siege.reach) starts.
function covered(dist, x, y, out = new Set()) {
    let d = dist[siege.KEY(x, y)];
    while (d > 0) {
        const next = siege.neighbours(siege.KEY(x, y)).find(k => dist[k] === d - 1);
        if (next === undefined) break;
        [x, y] = siege.XY(next); d--;
        for (const t of siege.footprint(x, y, 2)) out.add(t);
    }
    return out;
}
// keep: the tiles that squad stands on, walks over and is making for; back: those between there and where the plan comes
// in, its way out should it back off.
function wayOf({ s, at }, v, entry) {
    const keep = new Set(at.map(c => siege.KEY(c.pos.x, c.pos.y)));
    for (const t of siege.footprint(s.spot.x, s.spot.y, 2)) keep.add(t);
    const dist = siege.reach(v, s.spot, 2);
    covered(dist, Math.min(...at.map(c => c.pos.x)), Math.min(...at.map(c => c.pos.y)), keep);
    return { keep, back: entry ? covered(dist, entry[0], entry[1]) : new Set() };
}
// True when it handled the tick. All its members are in the target.
function makeWay(members, o, q) {
    const f = relief(members, o, q);
    if (!f) { delete q.yield; return false; }
    if (!q.yield || q.yield.to !== f.s.id) {
        q.yield = { to: f.s.id, since: Game.time };
        console.log('[attack] ' + o.target + ' ' + q.id + ': ' + members.length + ' left, making way for ' + f.s.id);
    }
    q.yield.t = Game.time;
    for (const k of ['spot', 'wall', 'form', 'out', 'reset', 'hop', 'pick', 'on', 'idle', 'walk', 'seen', 'hits', 'last', 'stallAt', 'stallSince']) delete q[k];
    q.phase = 'yielding';
    const room = members[0].room, v = view(room), live = siege.liveMap(v);
    // Until that squad has picked its spot with these out of its reckoning (choose), where it goes isn't known.
    if (f.s.spot && f.s.spot.t > q.yield.since) clearOff(members, f, q, room, v, live, o.plan && o.plan.entry);
    fire(members, room, f.s.wall ? wallAt(room, (([x, y]) => ({ x, y }))(f.s.wall.split(',').map(Number))) : null);
    heal(members, siege.nowMap(v));
    return true;
}
function clearOff(members, f, q, room, v, live, entry) {
    const { keep, back } = wayOf(f, v, entry), goal = f.s.spot, own = new Map(members.map(c => [siege.KEY(c.pos.x, c.pos.y), c]));
    const blocked = new Set(room.find(FIND_CREEPS).map(c => siege.KEY(c.pos.x, c.pos.y)).filter(k => !own.has(k)).concat([...claimed(room.name)]));
    const all = formationHeal(members), taken = new Set(), going = [];
    const away = (x, y) => Math.max(goal.x - x, x - goal.x - 1, goal.y - y, y - goal.y - 1, 0);     // from that 2x2
    let shut = 0;
    for (const c of members) {
        const start = siege.KEY(c.pos.x, c.pos.y), from = { [start]: -1 }, steps = { [start]: 0 }, queue = [start];
        const breaker = breaks(c), curve = curveOf(c);
        let best = null, score = Infinity;
        for (let i = 0; i < queue.length; i++) {
            const k = queue[i], [x, y] = siege.XY(k);
            if (!keep.has(k) && !taken.has(k)) {
                const beside = breaker && siege.neighbours(k).some(n => v.barriers.has(n));
                const s = steps[k] + (beside ? 0 : 5 * Math.max(0, away(x, y) - 1)) + (curve(live[k]) > all ? 40 : 0) + (back.has(k) ? 20 : 0);
                if (s < score) { score = s; best = k; }
            }
            if (steps[k] >= YIELD_STEPS) continue;
            for (const n of siege.neighbours(k)) {
                const [nx, ny] = siege.XY(n);
                if (from[n] !== undefined || nx < 1 || ny < 1 || nx > 48 || ny > 48 || blocked.has(n) || !siege.standable(v, n)) continue;
                from[n] = k; steps[n] = steps[k] + 1; queue.push(n);
            }
        }
        if (best === null) { if (keep.has(start)) { shut++; going.push({ c, shut: true }); } continue; }
        taken.add(best);
        let next = best;
        while (from[next] !== -1 && from[next] !== start) next = from[next];
        going.push({ c, next: best === start ? null : next });
    }
    // One in the way of another and staying where it is changes places with it.
    for (const g of going) {
        const other = g.next && going.find(x => x.c === own.get(g.next));
        if (other && !other.next) other.next = siege.KEY(g.c.pos.x, g.c.pos.y);
    }
    for (const { c, next } of going) if (next && !c.fatigue) { const [x, y] = siege.XY(next); c.move(c.pos.getDirectionTo(pos(x, y, room.name))); }
    q.yield.shut = shut ? (q.yield.shut || 0) + 1 : 0;
    if (q.yield.shut >= SHUT_IN && (q.aged || []).length) {
        for (const g of going) if (g.shut && (g.c.ticksToLive || 1500) <= SHUT_IN_TTL) {
            console.log('[attack] ' + g.c.name + ': shut in by the wall with ' + g.c.ticksToLive + ' ticks left, in the next squad\'s way: ends here');
            g.c.suicide();
        }
    }
}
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
    setNerve(o, q);
    lastCharge(members, o, q);
    // Beaten (system.attackQuads.beaten: the order goes on with ranged squads): what is left of it goes home once out.
    if (q.beaten && !members.some(c => c.room.name === o.target)) { for (const c of members) { c.memory.attackRecall = 1; recall(c); } return; }
    // Safe mode: nothing to do there for 20,000 ticks. Home to unboost and recycle. One about to end is waited out
    // next door: squads are spawned ahead of it (system.attackQuads.blocked), and E7N12's first one, boosted 380
    // ticks before the end with a 500-tick trip to go, was sent back to unboost (9329908, 2026-12-15).
    const safeFor = attack.safeModeLeft(o);
    if (safeFor > 0 && (members.some(c => c.room.name === o.target) || Math.min(...members.map(c => c.ticksToLive || 1500)) < safeFor + SAFE_WAIT_LEFT)) {
        for (const c of members) c.memory.attackRecall = 1;
        for (const c of members) recall(c);
        return;
    }
    // Once a member aged out the rest press on (pressing): no resets, no backing off, no going out.
    if (pressing(q)) { delete q.reset; if (!q.hop) delete q.out; }
    // No way in by the last plan (his defenders weighed in it): on to the room it was going to meanwhile, not standing
    // where it is.
    if (!o.plan || o.plan.none || !o.plan.staging) {
        selfDefense(members);
        if (q.staging && members.every(c => c.room.name !== o.target)) file(members, pos(25, 25, q.staging), o);
        q.phase = 'waiting';
        return;
    }
    q.staging = o.plan.staging;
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
    // A nuke about to land there: out, and next door until it has.
    if (attack.nukeSoon(o)) {
        if (inTarget.length) { q.out = 1; return outTick(members, o, q); }
        if (members.every(c => c.room.name === staging)) {
            if (!evade(members, o, q)) selfDefense(members);
            q.phase = 'waiting';
            return;
        }
    }
    // Short of members, with another squad in that breaks more: out of its way.
    if (!q.line && inTarget.length === members.length && (pressing(q) || (!q.reset && !q.out)) && makeWay(members, o, q)) return;
    if (raid(members, o, q, inTarget)) return;
    // In a line over the border.
    if (q.line && lineTick(members, o, q)) return;
    if (inTarget.length === members.length && !q.out && openFight(members, o, q)) return;
    if (q.out && inTarget.length) return outTick(members, o, q);
    delete q.out;
    if (!inTarget.length && evade(members, o, q)) return;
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
    if (q.pendingFlank) {
        q.flank = Object.assign(q.pendingFlank, { since: Game.time });
        delete q.pendingFlank; delete q.stage; delete q.wall;
        return;
    }
    if (q.flank && Game.time - q.flank.since > FLANK_FOR) { delete q.flank; delete q.stage; return; }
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
    if (safeFor > 0) { selfDefense(members); q.phase = 'waiting'; return; }
    if (!q.spare && outmatchedInside(members, o)) makeSpare(o, q, 'outmatched by what is in his room');
    // Healing next door after a reset, before going back in.
    if (q.reset && !members.every(c => c.hits >= c.hitsMax * RESUME_HITS)) { heal(members, null); selfDefense(members); return; }
    delete q.reset;
    // One quad at a time on the target while the one inside is whole: in once a member of it is gone (it
    // fights on with three; choose keeps the two apart) or it is about to expire. Waiting for its last member
    // kept E17N43's next squad next door through the old one's last 150 ticks (2026-12-06).
    if (holding(o, id)) { selfDefense(members); return; }
    if (q.seal && sealTick(members, o, q)) return;
    // No room for the 2x2 along that border: in a line.
    if (Game.rooms[target] && siege.cramped(view(Game.rooms[target]), o.plan.side) && lineTick(members, o, q)) return;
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
        if (h && sealedHop(members, o, q, first)) { sealTick(members, o, q); return; }
        if (h) { q.hop = h; return hop(members, h, o, q); }
    }
    return enterTick(members, o, q);
}

module.exports = { lineTick, pickLine, makeWay, yielding, pickWall, makeSpare, raid, guardsOut, openFight, evade, passBy, outmatchedInside, run, offEdge, inward, trackAge, holding, pressing, routeOf, canSwitch, switchRoute, arrange, stageSlots, attackBoost, fullyBoosted, waitAtHome, threatened, entryCovered, noCrossing, file, choose, fire, heal, hop, hopLine, edgeAnchor, edgeTile, anchorGrid, step, siegeTick, outTick, enterTick, anchorUnsafe, anchorRisk, safest };
