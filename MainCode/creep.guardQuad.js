// One controller issues all squad actions. No generic fighter can overwrite its moves.
const squads = require('system.guardSquads');
const boosts = require('system.guardBoosts');
const intel = require('combat.intel');
const tactics = require('combat.tactics');
const { Traveler } = require('traveler');
const OFFSETS = [[0, 0], [1, 0], [0, 1], [1, 1]];
const STEPS = [[0, 0], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]];
let tick = -1, handled = new Set(), matrices = {};
function begin() {
    if (tick !== Game.time) { tick = Game.time; handled = new Set(); matrices = {}; }
}
function position(x, y, roomName) { return new RoomPosition(x, y, roomName); }
function range(a, b) {
    a = a.pos || a; b = b.pos || b;
    return a.roomName === b.roomName ? Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) : Infinity;
}
function atPost(c) { return Game.shard.name === c.memory.guardTargetShard && c.room.name === c.memory.destination; }
// Kept while the room's structures are the same: attack quads ask too, and with no guard quad out (begin) a grid stayed
// for good, a wall broken since still in it. fresh: worked out anew (where creeps stand now), not kept.
function grid(room, members, footprint, dynamic = true, fresh = false) {
    const names = members.map(c => c.name).join(',');
    const id = room.name + names + footprint + dynamic + ':' + room.find(FIND_STRUCTURES).length;
    if (fresh) delete matrices[id];
    if (matrices[id]) return matrices[id];
    const terrain = room.getTerrain ? room.getTerrain() : Game.map.getRoomTerrain(room.name);
    const tiles = new PathFinder.CostMatrix();
    for (let x = 0; x < 50; x++) for (let y = 0; y < 50; y++) {
        const t = terrain.get(x, y);
        tiles.set(x, y, t === TERRAIN_MASK_WALL ? 255 : t === TERRAIN_MASK_SWAMP ? 10 : 2);
    }
    for (const s of room.find(FIND_STRUCTURES)) {
        if (s.structureType === STRUCTURE_ROAD) { if (tiles.get(s.pos.x, s.pos.y) !== 255) tiles.set(s.pos.x, s.pos.y, 1); }
        else if (s.structureType !== STRUCTURE_CONTAINER &&
            !(s.structureType === STRUCTURE_RAMPART && (s.my || s.isPublic))) tiles.set(s.pos.x, s.pos.y, 255);
    }
    // Our construction sites for structures that block movement: Traveler routes around them (a
    // creep on one stops it being built), so a formation tile on one could never be reached and the
    // quad waited to form up forever (shardX W1N22: around a spawn site). Roads, containers and
    // ramparts don't block.
    for (const site of room.find(FIND_MY_CONSTRUCTION_SITES)) {
        const t = site.structureType;
        if (t !== STRUCTURE_ROAD && t !== STRUCTURE_CONTAINER && t !== STRUCTURE_RAMPART && site.pos) tiles.set(site.pos.x, site.pos.y, 255);
    }
    // Sources, minerals, controller and hostile construction sites are not walkable.
    const fixed = room.find(FIND_SOURCES).concat(room.find(FIND_MINERALS));
    if (room.controller) fixed.push(room.controller);
    for (const o of fixed) tiles.set(o.pos.x, o.pos.y, 255);
    if (dynamic) {
        const own = new Set(members.map(c => c.name));
        for (const c of room.find(FIND_CREEPS).concat(room.find(FIND_POWER_CREEPS))) {
            if (!own.has(c.name)) tiles.set(c.pos.x, c.pos.y, 255);
        }
    }
    if (!footprint) return (matrices[id] = tiles);
    const result = new PathFinder.CostMatrix();
    for (let x = 0; x < 50; x++) for (let y = 0; y < 50; y++) {
        // Formation anchors never straddle an exit. Exit traversal is explicit single file.
        let cost = x < 1 || y < 1 || x > 47 || y > 47 ? 255 : 0;
        if (cost !== 255) for (const [dx, dy] of OFFSETS) cost = Math.max(cost, tiles.get(x + dx, y + dy));
        result.set(x, y, cost);
    }
    return (matrices[id] = result);
}
function nearestAnchor(room, members, goal, limit = 3) {
    const matrix = grid(room, members, true);
    let best, score = Infinity;
    for (let x = 1; x <= 47; x++) for (let y = 1; y <= 47; y++) {
        if (matrix.get(x, y) >= 255) continue;
        const p = position(x, y, room.name);
        const distance = Math.max(...OFFSETS.map(([dx, dy]) => range(position(x + dx, y + dy, room.name), goal)));
        const candidate = Math.max(0, distance - limit) * 1000 + range(members[0], p);
        if (candidate < score) { score = candidate; best = p; }
    }
    return best;
}
function ordered(members) { return members.slice().sort((a, b) => a.memory.guardSlot - b.memory.guardSlot); }
function assembled(members, anchor) {
    return members.every((c, i) => c.pos.x === anchor.x + OFFSETS[i][0] && c.pos.y === anchor.y + OFFSETS[i][1] && c.room.name === anchor.roomName);
}
function assemble(members, anchor) {
    if (assembled(members, anchor)) return true;
    for (let i = 0; i < members.length; i++) {
        const target = position(anchor.x + OFFSETS[i][0], anchor.y + OFFSETS[i][1], anchor.roomName);
        if (range(members[i], target) && !members[i].fatigue) members[i].travelTo(target, { range: 0, maxRooms: 1, ignoreCreeps: false });
    }
    return false;
}
function formationMove(members, goal, goalRange, flee = false) {
    for (const c of members) c.memory.guardAssembled = false;
    const room = members[0].room;
    let anchor = members[0].pos;
    if (!assembled(members, anchor)) {
        anchor = nearestAnchor(room, members, members[0].pos, 1);
        if (!anchor) return 'narrow';
        assemble(members, anchor);
        return 'assembling';
    }
    for (const c of members) c.memory.guardAssembled = members.length === 4;
    if (members.some(c => c.fatigue || !c.getActiveBodyparts(MOVE))) return 'waiting';
    const goals = Array.isArray(goal) ? goal : [{ pos: goal.pos || goal, range: goalRange }];
    const search = dynamic => PathFinder.search(anchor, goals, { flee, maxRooms: 1, maxOps: dynamic ? 3000 : 10000,
        roomCallback: name => name === room.name ? grid(room, members, true, dynamic) : false });
    const path = search(true);
    if (!path.path.length) {
        if (!path.incomplete) return 'done';
        // A creep blocking the footprint never makes us break formation.
        return search(false).incomplete ? 'narrow' : 'waiting';
    }
    const step = path.path[0];
    if (grid(room, members, true).get(step.x, step.y) >= 255) return 'waiting';
    const dir = anchor.getDirectionTo(step);
    for (const c of members) c.move(dir);
    return 'moving';
}
// Enemy groups: armed hostiles within GROUP_LINK tiles of each other (chained). An attacker split
// into groups was judged as one: two quads at opposite ends of shardX W1N22 read as "lose" against
// our one quad, which held still by the tower instead of beating either of them.
const GROUP_LINK = 6;
const JOINING = 7;            // other threats this close to us count in the fight too
const SWITCH_GAIN = 0.7;      // another group must die this much sooner to drop the one chased
function groups(threats) {
    const out = [], seen = new Set();
    for (const t of threats) {
        if (seen.has(t)) continue;
        const group = [t];
        seen.add(t);
        for (let i = 0; i < group.length; i++) {
            for (const o of threats) if (!seen.has(o) && range(group[i], o) <= GROUP_LINK) { seen.add(o); group.push(o); }
        }
        out.push(group);
    }
    return out;
}
// The group to fight, and its focus: the tower's target (the hostile it does the most net damage
// to) and its group first, then the group already being chased (no switching back and forth), then
// the group nearest the squad. Returns null without armed hostiles.
function engagement(members, info, room) {
    const list = groups(info.threats);
    if (!list.length) return null;
    const ids = (Memory.towerPickedTarget || {});
    const tower = ids[room.name] && Game.getObjectById(ids[room.name]);
    const chased = members[0].memory.guardFocus && Game.getObjectById(members[0].memory.guardFocus);
    const near = g => Math.min(...g.map(t => Math.min(...members.map(c => range(c, t)))));
    // How soon a group loses a member to us: its fastest kill (against the healing that reaches it in
    // this room) plus the walk there. A pair split from its healers across a border dies fast.
    const cost = g => Math.min(...g.map(t => intel.killTime(t, info))) + near(g);
    const best = list.slice().sort((a, b) => cost(a) - cost(b) || near(a) - near(b))[0];
    const held = chased && list.find(g => g.includes(chased));
    // The group being chased is kept unless another dies clearly sooner (no back and forth).
    const keep = held && !(cost(best) < cost(held) * SWITCH_GAIN);
    const group = (tower && list.find(g => g.includes(tower))) || (keep ? held : best);
    const focus = tower && group.includes(tower) ? tower : intel.bestOf(group, info) || group[0];
    for (const c of members) c.memory.guardFocus = focus.id;
    const fighting = info.threats.filter(t => group.includes(t) || members.some(c => range(c, t) <= JOINING));
    const them = { dps: 0, heal: 0, ehp: 0 };
    for (const t of fighting) {
        const s = intel.assess(t);
        them.dps += s.dps; them.heal += s.heal; them.ehp += s.ehp;
    }
    // No melee among them: nothing punishes closing in (see defend).
    return { group, focus, them, melee: fighting.some(t => intel.assess(t).melee > 0) };
}
// Ticks for a hostile force dealing dps (all on this member) to kill it, against the healing our
// members put on it. Infinity while its boosted TOUGH takes each whole volley (no damage spilling past
// it) and our healing covers what gets through: Harabi's T3 quads (2,800 damage) can't kill a member
// with 9 T3 TOUGH (840 through) and 960 healing on it.
function survival(c, dps, members) {
    if (dps <= 0) return Infinity;
    let toughHits = 0, mult = 1;
    for (const p of c.body || []) {
        if (p.type !== TOUGH || p.hits <= 0) continue;
        toughHits += p.hits;
        const b = p.boost && typeof BOOSTS !== 'undefined' && BOOSTS[TOUGH] && BOOSTS[TOUGH][p.boost];
        if (b && b.damage) mult = Math.min(mult, b.damage);
    }
    let heal = 0;
    for (const o of members) {
        const r = range(o, c), st = intel.assess(o);
        if (r <= 1) heal += st.heal; else if (r <= 3) heal += st.rangedHeal;
    }
    if (toughHits && dps * mult <= toughHits && dps * mult <= heal) return Infinity;
    return intel.assess(c).ehp / Math.max(1, dps - heal);
}
// The fight with one enemy group as a duel: our fastest kill on it (against the healing reaching the
// target) against their fastest kill on one of us (survival). Side totals called a quad's fight
// with a full Harabi quad lost (his healing summed against our damage, our TOUGH ignored), though he
// could not kill any of ours and we could kill his rangers.
function duel(members, fight, info, protectedMode) {
    const ours = Math.min(...fight.group.map(t => intel.killTime(t, info)));
    const theirs = protectedMode ? Infinity : Math.min(...members.map(c => survival(c, fight.them.dps, members)));
    if (ours === Infinity && theirs === Infinity) return 'even';
    if (ours * DECISIVE <= theirs) return 'win';
    if (theirs * DECISIVE <= ours) return 'lose';
    return 'even';
}
const DECISIVE = 1.3;
function combat(members) {
    const room = members[0].room, info = intel.roomIntel(room);
    const same = members.filter(c => c.room.name === room.name);
    const fight = engagement(same.length ? same : members, info, room);
    if (!fight) for (const c of members) delete c.memory.guardFocus;
    const focus = fight ? fight.focus : intel.focusTarget(room) || info.hostiles[0];
    for (const c of same) {
        if (!c.getActiveBodyparts(RANGED_ATTACK)) continue;
        const inRange = info.hostiles.filter(h => range(c, h) <= 3);
        const target = focus && inRange.includes(focus) ? focus : inRange[0];
        if (!target) continue;
        const ranged = intel.assess(c).ranged;
        const mass = inRange.reduce((total, h) => total + ranged * intel.MASS_FACTOR[range(c, h)], 0);
        if (mass > ranged && c.rangedMassAttack) c.rangedMassAttack();
        else c.rangedAttack(target);
    }
    for (const healer of same.filter(c => c.getActiveBodyparts(HEAL))) {
        const patients = same.filter(c => range(healer, c) <= 3);
        patients.sort((a, b) => {
            const risk = c => (c.hitsMax - c.hits + tactics.incomingDamage(c, info.threats)) / Math.max(1, intel.assess(c).ehp);
            return risk(b) - risk(a);
        });
        const patient = patients[0];
        if (patient) {
            if (range(healer, patient) <= 1) healer.heal(patient);
            else healer.rangedHeal(patient);
        }
    }
    // The decision is room-wide: the second defensive quad and our tower are real support. During
    // safe mode hostile combat and healing actions are disabled, so use their HP only as a target.
    const protectedMode = !!(room.controller && room.controller.safeMode);
    // Against the group being fought (plus anyone close enough to join), not every hostile in the room.
    const local = fight ? fight.them : info.them;
    const them = protectedMode ? Object.assign({}, local, { dps: 0, heal: 0 }) : local;
    const verdict = fight && same.length ? duel(same, fight, info, protectedMode) : intel.verdictFor(info.us, them);
    const retreat = !protectedMode && (verdict === 'lose' || same.some(c =>
        c.hits < c.hitsMax * 0.35 || tactics.incomingDamage(c, info.threats) >= intel.assess(c).ehp));
    return { info, focus, retreat, rush: !!fight && !fight.melee };
}
// The single-file order. Slot order made one fixed member lead, and when it stood at the back it
// had to work its way through the others first, wasting ticks. Once the members have come together
// (one room, all within 3 of each other), the one with the shortest path to the goal leads and
// each next is the nearest remaining member to the one before. The order is kept (guardLine) while
// the goal and members stay the same and the line keeps moving; it is picked again otherwise.
function lineOrder(members, goal, options) {
    const names = members.map(c => c.name).sort().join(',');
    const pos = goal.pos || goal, key = pos.roomName + ':' + pos.x + ':' + pos.y;
    const saved = members.map(c => c.memory.guardLine).find(l => l && l.names === names && l.goal === key && Game.time - l.t <= 1);
    const byName = list => list.map(n => members.find(c => c.name === n));
    const together = members.every(c => c.room.name === members[0].room.name && members.every(o => range(c, o) <= 3));
    let line;
    if (saved && (saved.fixed || !together)) line = Object.assign({}, saved, { t: Game.time });
    else if (together) {
        // Steps left for each member (a path each: equal-cost routes make "nearest tile on one path"
        // ambiguous). Only searched when the line is picked, not every tick.
        const steps = new Map(members.map(c => {
            const r = Traveler.findTravelPath(c, pos, Object.assign({}, options)) || {};
            return [c.name, r.incomplete || !r.path ? 1e6 : r.path.length];
        }));
        const rest = members.slice().sort((a, b) => steps.get(a.name) - steps.get(b.name) || a.memory.guardSlot - b.memory.guardSlot);
        const order = [rest.shift()];
        while (rest.length) {
            rest.sort((a, b) => range(a, order[order.length - 1]) - range(b, order[order.length - 1]) || a.memory.guardSlot - b.memory.guardSlot);
            order.push(rest.shift());
        }
        line = { names, goal: key, t: Game.time, fixed: 1, order: order.map(c => c.name) };
    } else line = { names, goal: key, t: Game.time, order: ordered(members).map(c => c.name) };
    for (const c of members) c.memory.guardLine = line;
    return byName(line.order);
}
function snake(members, goal, post) {
    const options = { range: post ? 1 : 0, maxRooms: post ? 1 : 16 };
    const first = ordered(members)[0];
    if (post) options.roomCallback = name => {
        if (name !== first.room.name) return false;
        const matrix = grid(first.room, members, false).clone();
        for (let i = 0; i < 50; i++) { matrix.set(0, i, 255); matrix.set(49, i, 255); matrix.set(i, 0, 255); matrix.set(i, 49, 255); }
        return matrix;
    };
    const list = lineOrder(members, goal, options);
    for (const c of list) c.memory.guardAssembled = false;
    // Follow the previous member's actual tile, never a predicted position after a failed move.
    for (let i = list.length - 1; i >= 1; i--) {
        const c = list[i], previous = list[i - 1];
        if (c.fatigue) continue;
        if (range(c, previous) === 1 && !previous.fatigue) c.move(c.pos.getDirectionTo(previous));
        else if (range(c, previous) > 1) c.travelTo(previous.pos, Object.assign({}, options, { range: 1 }));
    }
    const leader = list[0];
    if (leader.fatigue) return;
    // Wait for stragglers, but never on an exit tile: a leader parked on the border blocks the
    // followers arriving from the other side and the line bounces there.
    const straggling = list.some((c, i) => i && c.room.name === list[i - 1].room.name && (c.fatigue || range(c, list[i - 1]) > 1));
    if (straggling && !onEdge(leader)) return;
    leader.travelTo(goal.pos || goal, options);
}
function onEdge(c) {
    return c.pos.x === 0 || c.pos.y === 0 || c.pos.x === 49 || c.pos.y === 49;
}
function onBorder(x, y) { return x === 0 || y === 0 || x === 49 || y === 49; }

// Going in by pairs. dir is the direction into the target (a FIND_EXIT_* constant has the value of
// the direction toward that exit). The front pair stands one step from the exit tiles.
const BREACH_WAIT = 20;    // ticks the back pair waits for the front pair to clear the edge, then goes anyway
const BORDER_HOLD = 5;     // ticks a quad holds still after its last enemy left over the border (defend)
const BREACH_ABORT = 60;   // ticks after which an unfinished entry falls back to single file
function lined(c, dir) { return onBorder(c.pos.x + STEPS[dir][0], c.pos.y + STEPS[dir][1]); }
// How far inside the target a creep is, counted from the border it came in over.
function depth(c, dir) {
    const [dx, dy] = STEPS[dir];
    return dx > 0 ? c.pos.x : dx < 0 ? 49 - c.pos.x : dy > 0 ? c.pos.y : 49 - c.pos.y;
}
// The 2x2 spot against the border into the target: two members one step from exit tiles, and the
// tiles they land on in the target (plus the next one in, to make room) walkable. null: no such spot.
function breachAnchor(room, members, dir, target) {
    const [dx, dy] = STEPS[dir];
    const matrix = grid(room, members, true);
    const here = room.getTerrain ? room.getTerrain() : Game.map.getRoomTerrain(room.name);
    const there = Game.map.getRoomTerrain(target);
    const leader = members[0];
    let best = null, score = Infinity;
    for (let x = 1; x <= 47; x++) for (let y = 1; y <= 47; y++) {
        if (matrix.get(x, y) >= 255) continue;
        const exits = OFFSETS.map(([ox, oy]) => [x + ox + dx, y + oy + dy]).filter(([ex, ey]) => onBorder(ex, ey));
        if (exits.length !== 2) continue;
        const open = exits.every(([ex, ey]) => {
            const lx = dx ? 49 - ex : ex, ly = dy ? 49 - ey : ey;   // the matching tile on the target's side
            return here.get(ex, ey) !== TERRAIN_MASK_WALL && there.get(lx, ly) !== TERRAIN_MASK_WALL &&
                there.get(lx + dx, ly + dy) !== TERRAIN_MASK_WALL;
        });
        if (!open) continue;
        const candidate = Math.max(Math.abs(x - leader.pos.x), Math.abs(y - leader.pos.y)) * 100 +
            Math.abs(x - leader.pos.x) + Math.abs(y - leader.pos.y);
        if (candidate < score) { score = candidate; best = position(x, y, room.name); }
    }
    return best;
}
// The front pair steps in and one tile further (off the edge); the back pair closes up to the
// border once the front has crossed, and follows in once the front has made room. Members inside
// hold there (combat in run shoots and heals) until the whole party is in.
function breach(party, b, target) {
    const inside = c => c.room.name === target;
    const front = party.filter(c => b.front.includes(c.name)), back = party.filter(c => !b.front.includes(c.name));
    for (const c of front) {
        if (!c.fatigue && (!inside(c) || depth(c, b.dir) < 1)) c.move(b.dir);
    }
    const late = Game.time - b.since >= BREACH_WAIT;
    const crossed = late || front.every(inside);
    const clear = late || front.every(c => inside(c) && depth(c, b.dir) >= 1);
    for (const c of back) {
        if (c.fatigue || inside(c)) continue;
        if (lined(c, b.dir) ? clear : crossed) c.move(b.dir);
    }
}

// The last room before the target on the route (avoiding claimed and closed rooms): where the
// squad forms up before going in. Recomputed when the leader changes room.
function stagingRoom(leader, target) {
    const m = leader.memory, from = leader.room.name;
    if (m.guardStaging && m.guardStaging.from === from && m.guardStaging.to === target) return m.guardStaging.room;
    let room = from;
    if (from !== target) {
        const Traveler = require('traveler').Traveler;
        const route = Game.map.findRoute(from, target, {
            routeCallback: name => (name === target || name === from || !Traveler.checkAvoid(name) ? 1 : Infinity),
        });
        if (Array.isArray(route) && route.length >= 2) room = route[route.length - 2].room;
    }
    m.guardStaging = { from, to: target, room };
    return room;
}

const ASSEMBLE_TIMEOUT = 30;     // ticks to form up at the staging spot (after the walk there) before going in anyway

function advance(members, goal, goalRange, post) {
    const leader = members[0], m = leader.memory;
    if (m.guardSnake) {
        const s = m.guardSnake;
        const clear = members.every(c => c.room.name === leader.room.name && range(c, leader) <= 3) &&
            grid(leader.room, members, true).get(leader.pos.x, leader.pos.y) < 255 &&
            (s.room !== leader.room.name || Math.max(Math.abs(s.x - leader.pos.x), Math.abs(s.y - leader.pos.y)) >= 3);
        if (clear) delete m.guardSnake;
        else { snake(members, goal, post); return; }
    }
    const result = formationMove(members, goal, goalRange);
    if (result === 'narrow') {
        m.guardSnake = { x: leader.pos.x, y: leader.pos.y, room: leader.room.name };
        snake(members, goal, post);
    }
}
function portal(members, portalObject) {
    // All four manifests were published at spawn acceptance, before anyone can enter a portal.
    for (const c of members) { c.memory.guardPhase = 'crossing'; c.memory.guardAssembled = false; }
    squads.publish(true);
    snake(members, portalObject.pos, false);
}
// Travel: single file all the way (through portals too) to the staging room, the last room before
// the target. There the squad forms its 2x2 a few tiles from the exit, then crosses in quick single
// file and fights as a quad inside (defend). Moving as a 2x2 through open rooms broke formation
// whenever one member was blocked and the squad bounced in place (shardX E30N40).
function travel(members) {
    const leader = members[0], m = leader.memory;
    for (const c of members) c.memory.guardPhase = 'traveling';
    const corner = m.xShard && m.xShard.c;
    if (corner && Game.shard.name !== m.guardTargetShard) {
        if (leader.room.name === corner) {
            const p = leader.room.find(FIND_STRUCTURES).find(s => s.structureType === STRUCTURE_PORTAL && s.destination && s.destination.shard === m.guardTargetShard);
            if (!p) { m.guardBlocked = 'portal missing'; return; }
            portal(members, p);
            return;
        }
        snake(members, position(25, 25, corner), false);
        return;
    }
    const target = m.destination;
    if (leader.room.name === target) {
        snake(members, position(25, 25, target), false);   // the rest of the line follows in
        return;
    }
    const staging = stagingRoom(leader, target);
    if (!members.every(c => c.room.name === staging)) {
        delete m.guardGo;
        delete m.guardStageAnchor;
        snake(members, position(25, 25, staging), false);
        return;
    }
    // All in the staging room: form up against the border into the target, then go in by pairs.
    // A spot from before pair entry (no v) is dropped, and with it a latched single-file go.
    if (m.guardStageAnchor && !m.guardStageAnchor.v) { delete m.guardStageAnchor; delete m.guardGo; }
    const exit = Game.map.findExit(staging, target);
    const tiles = typeof exit === 'number' && exit > 0 ? leader.room.find(exit) : [];
    // The exit tile nearest the leader; ties (a whole border is often equally far) go to the one
    // straight across, not to whichever comes first (a corner).
    let door = null, best = Infinity;
    for (const t of tiles) {
        const score = range(leader, t) * 100 + Math.abs(t.x - leader.pos.x) + Math.abs(t.y - leader.pos.y);
        if (score < best) { best = score; door = t; }
    }
    if (!door) { m.guardBlocked = 'route unavailable'; return; }
    // Formed (or out of time): go, and stay going. Re-forming once the line has started across
    // would bring the back-and-forth right back.
    if (!m.guardGo) {
        // The formation spot is chosen once and kept: recomputed from the moving leader each tick,
        // the doorway and spot slid along with it and the squad chased them into a corner.
        // It may take the walk there plus ASSEMBLE_TIMEOUT to form up, then the squad goes anyway.
        // Against the border when the terrain allows; otherwise a few tiles back, crossing single file.
        if (!m.guardStageAnchor) {
            const edge = breachAnchor(leader.room, members, exit, target);
            const a = edge || nearestAnchor(leader.room, members, door, 4);
            m.guardStageAnchor = a ? { v: 2, x: a.x, y: a.y, edge: !!edge, until: Game.time + range(leader, a) * 2 + ASSEMBLE_TIMEOUT } : { v: 2, none: 1 };
        }
        const a = m.guardStageAnchor;
        const anchor = !a.none && Game.time < a.until ? position(a.x, a.y, staging) : null;
        if (anchor && !assembled(members, anchor)) {
            assemble(members, anchor);
            return;
        }
        for (const c of members) { c.memory.guardAssembled = members.length === 4; c.memory.guardCommitted = 1; }
        if (anchor && a.edge) {
            const b = { dir: exit, from: staging, since: Game.time, names: members.map(c => c.name),
                front: members.filter(c => lined(c, exit)).map(c => c.name) };
            for (const c of members) c.memory.guardBreach = Object.assign({}, b);
            delete m.guardStageAnchor;
            breach(members, b, target);
            return;
        }
        m.guardGo = Game.time;
    }
    snake(members, position(25, 25, target), false);
}
function defend(members) {
    const leader = members[0], room = leader.room;
    for (const c of members) {
        c.memory.guardPhase = 'arrived'; c.memory.guardCommitted = 1; delete c.memory.xShard;
        if (c.memory.guardArrival === undefined) c.memory.guardArrival = Game.time;
    }
    const { info, focus, retreat, rush } = combat(members);
    // Border hopping: an enemy that steps out over the border, leaving nobody else here, is waited for
    // where the quad stands for BORDER_HOLD ticks (never chased through), not answered by the idle
    // routines walking it away.
    const hold = members.map(c => c.memory.guardHold).find(Boolean);
    if (info.hostiles.length) {
        const edge = info.hostiles.some(h => h.pos.x <= 1 || h.pos.y <= 1 || h.pos.x >= 48 || h.pos.y >= 48);
        for (const c of members) c.memory.guardHold = { seen: Game.time, edge };
    } else if (hold) {
        if (hold.until === undefined && hold.edge && hold.seen === Game.time - 1) hold.until = Game.time + BORDER_HOLD;
        for (const c of members) c.memory.guardHold = hold;
        if (hold.until !== undefined && Game.time < hold.until) return;
        for (const c of members) delete c.memory.guardHold;
    }
    if (retreat && info.threats.length) {
        formationMove(members, info.threats.map(h => ({ pos: h.pos, range: 5 })), 5, true);
        return;
    }
    if (focus) {
        // Ranged-only attackers: run them down to range 1. Stopping at range 3 left them out of
        // reach again after every step they took away, so they always got clear.
        advance(members, focus.pos, rush ? 1 : 3, true);
        return;
    }
    // No hostiles: heal our damaged workers in the room (helpers, builders...), closest first. The
    // members heal each other first (combat above) when any of them is hurt.
    if (!info.hostiles.length) {
        const names = new Set(members.map(c => c.name));
        const hurt = room.find(FIND_MY_CREEPS).filter(c => c.hits < c.hitsMax && !names.has(c.name) && c.pos);
        if (hurt.length) {
            const patient = leader.pos.findClosestByRange(hurt);
            if (!members.some(c => c.hits < c.hitsMax)) {
                for (const c of members) {
                    if (!c.getActiveBodyparts(HEAL)) continue;
                    if (range(c, patient) <= 1) c.heal(patient);
                    else if (range(c, patient) <= 3) c.rangedHeal(patient);
                }
            }
            if (members.some(c => range(c, patient) > 3)) advance(members, patient.pos, 2, true);
            return;
        }
    }
    const goal = room.controller ? room.controller.pos : leader.pos;
    // An idle, formed squad needs no path search or footprint rebuild.
    if (members.every(c => range(c, goal) <= 3) && assembled(members, leader.pos)) {
        for (const c of members) c.memory.guardAssembled = members.length === 4;
        return;
    }
    const anchor = nearestAnchor(room, members, goal);
    if (anchor) {
        advance(members, anchor, 0, true);
    } else snake(members, goal, true);
}
function run(creep) {
    begin();
    const id = creep.memory.guardSquad;
    if (handled.has(id)) return;
    handled.add(id);
    let members = ordered(Object.values(Game.creeps).filter(c => c.memory.guardSquad === id && !c.spawning));
    if (!members.length) return;
    let preparing = false;
    // The boost window (boosts.boost) only starts once the whole squad has spawned: members spawn one
    // after another (~150 ticks each), and the first ones' windows used to run out while the rest
    // were still spawning, so they left with only MOVE boosted.
    const source = Object.values(squads.state().targets).map(t => t.squads.find(q => q.id === id)).find(Boolean);
    const forming = source ? source.slots.some(s => !s.name || s.phase === 'queued' || s.phase === 'spawning' ||
        (Game.creeps[s.name] && Game.creeps[s.name].spawning)) :
        Object.values(Game.creeps).some(c => c.memory.guardSquad === id && c.spawning);
    for (const c of members) if (boosts.boost(c, { forming })) preparing = true;
    // Members done boosting while the rest still are: wait away from the labs (boosts.parkAway).
    if (preparing) for (const c of members) if (c.memory.guardBoostDone && !c.spawning) boosts.parkAway(c);
    const fight = list => { for (const name of new Set(list.map(c => c.room.name))) combat(list.filter(c => c.room.name === name)); };
    // Going in by pairs: the members inside hold and shoot; no defend (its retreat would walk the
    // first pair back out before the second pair is in).
    const holder = members.find(c => c.memory.guardBreach);
    if (holder) {
        const b = holder.memory.guardBreach, target = holder.memory.destination;
        const party = members.filter(c => b.names.includes(c.name));
        const done = party.every(atPost), strayed = party.some(c => !atPost(c) && c.room.name !== b.from);
        if (done || strayed || Game.time - b.since > BREACH_ABORT) {
            for (const c of members) delete c.memory.guardBreach;
        } else {
            fight(party);
            breach(party, b, target);
            const others = members.filter(c => !b.names.includes(c.name) && atPost(c));
            if (others.length) defend(others);
            return;
        }
    }
    // A member that crossed alone before the squad went in (no breach or single-file go yet) comes
    // back out to the others waiting next door, so the squad enters formed.
    const early = members.filter(atPost), waiting = members.filter(c => !atPost(c));
    if (early.length && waiting.length && !members.some(c => c.memory.guardCommitted)) {
        const next = waiting[0].room.name, exits = Game.map.describeExits(next) || {};
        if (waiting.every(c => c.room.name === next) && Object.values(exits).includes(waiting[0].memory.destination)) {
            fight(members);
            for (const c of early) if (!c.fatigue) c.travelTo(position(25, 25, next), { range: 20 });
            return;
        }
    }
    // Posted survivors keep fighting even while their casualty replacement is prepared elsewhere.
    const posted = members.filter(atPost);
    if (posted.length) defend(posted);
    members = members.filter(c => !atPost(c));
    if (!members.length || preparing) return;
    const sourceTarget = Object.values(squads.state().targets).find(t => t.squads.some(q => q.id === id));
    const sourceSquad = sourceTarget && sourceTarget.squads.find(q => q.id === id);
    if (sourceSquad && !sourceSquad.slots.some(s => s.arrived)) {
        if (sourceSquad.slots.some(s => !s.name || s.phase === 'spawning')) return;
    }
    // Portal arrivals wait for their formation, but a casualty cannot strand the survivors forever.
    if (!sourceSquad && members.length < 4 && !posted.length) {
        const m = members[0].memory;
        if (m.guardRegroupAt === undefined) m.guardRegroupAt = Game.time;
        if (Game.time - m.guardRegroupAt < 100) {
            combat(members.filter(c => c.room.name === members[0].room.name));
            return;
        }
    }
    // Transit combat is defensive; it does not replace the squad's movement orders.
    fight(members);
    travel(members);
}
module.exports = { duel, survival, stagingRoom, groups, engagement, run, grid, assembled, formationMove, nearestAnchor, snake, combat, range, breach, depth, OFFSETS, STEPS };
