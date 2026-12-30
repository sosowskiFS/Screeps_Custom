// defense.staffing — how many defenders a room under attack needs to out-damage the enemy's healing.
//
// The spawners kept fixed counts: at most 2 (spawn.BuildCreeps) or 6 for any hostile at all
// (spawn.BuildCreeps5). shardX W1N9 was hit by a boosted ranged quad: 40 XLHO2 HEAL parts, 1,920
// healing a tick on whichever member was hit (all four adjacent), against ~1,530 from three towers
// 8 tiles away. With two defenders (one of them 2 parts) nothing ever died and the walls took the
// damage for free.
// needed(room, perDefender): for each armed hostile, the raw damage it takes to beat the healing it
// receives this tick (its own and its neighbours', supportHealing) by MARGIN, through its boosted
// TOUGH (rawNeeded); less what our towers do to it at their range (energy permitting). With a closed
// rampart ring that is weighed over every spot the enemy can attack from (plan, below): only the
// defenders the ramparts there can hold count, and boosts only go on where they beat it everywhere it
// can step. At least one defender against a player, at most MAX_DEFENDERS.
const runtimeCache = require('runtime.cache');
const combatIntel = require('combat.intel');

const MARGIN = 1.3;
const MAX_DEFENDERS = 8;
const RANGED_POWER = 10;

// A tower's damage at a range: full to TOWER_OPTIMAL_RANGE (5), a quarter from TOWER_FALLOFF_RANGE
// (20), linear between.
function towerDamage(range) {
    const power = typeof TOWER_POWER_ATTACK !== 'undefined' ? TOWER_POWER_ATTACK : 600;
    const near = typeof TOWER_OPTIMAL_RANGE !== 'undefined' ? TOWER_OPTIMAL_RANGE : 5;
    const far = typeof TOWER_FALLOFF_RANGE !== 'undefined' ? TOWER_FALLOFF_RANGE : 20;
    const falloff = typeof TOWER_FALLOFF !== 'undefined' ? TOWER_FALLOFF : 0.75;
    if (range <= near) return power;
    if (range >= far) return power * (1 - falloff);
    return power * (1 - falloff * (range - near) / (far - near));
}

// What this tower does to something at pos now, with the power effects on it (combat.intel.towerPower): the range first,
// then the effects, rounded down, as the engine does it.
function towerHit(tower, pos) {
    return Math.floor(towerDamage(rangeBetween(tower.pos, pos)) * combatIntel.towerPower(tower));
}

// Boosted TOUGH as the engine applies it (the creep tick): the damage landing on a creep in a tick is
// walked through its body front to back, each part soaking its hits / ratio of it at that ratio (boosted
// TOUGH 0.3 to 0.7, every other part 1). Once the TOUGH is used up the rest lands in full. A part at 0
// hits soaks nothing, and healing refills a body from the back, so a creep missing any hits has lost its
// front TOUGH first. It used to be a flat multiplier on all damage (toughFactor): healing / 0.3 to beat a
// full T3 member (5,120 for 1,536 healing) where healing + 2,333 per 10 TOUGH does it (3,869), and still
// 0.3 with one TOUGH part left at 10 hits, just when a follow-up burst was closest to a kill.
function damageRatio(part) {
    if (part.type !== TOUGH || !part.boost || typeof BOOSTS === 'undefined' || !BOOSTS[TOUGH]) return 1;
    const b = BOOSTS[TOUGH][part.boost];
    return b && b.damage > 0 ? b.damage : 1;
}
// Hits a creep loses to `raw` damage this tick (before its healing).
function effectiveDamage(creep, raw) {
    if (!(raw > 0)) return 0;
    let left = raw, reduce = 0;
    for (const part of creep.body || []) {
        if (left <= 0) break;
        const ratio = damageRatio(part);
        const used = Math.min((part.hits || 0) / ratio, left);
        reduce += used * (1 - ratio);
        left -= used;
    }
    return raw - Math.round(reduce);
}
// effectiveDamage for one creep as it is now, as a function of the raw damage: its body read once, into the few steps
// it makes (boosted TOUGH, then the rest). For grids asking about thousands of tiles: over a squad's walk the body was
// read 20,000 times a tick (shardX, 2026-12-22: about 25 ms).
function damageCurve(creep) {
    const steps = [];              // [raw damage it soaks, share of it ignored]
    for (const part of creep.body || []) {
        const ratio = damageRatio(part), soak = (part.hits || 0) / ratio, last = steps[steps.length - 1];
        if (last && last[1] === 1 - ratio) last[0] += soak; else steps.push([soak, 1 - ratio]);
    }
    while (steps.length && !steps[steps.length - 1][1]) steps.pop();   // nothing ignored from here on
    return raw => {
        if (!(raw > 0)) return 0;
        let left = raw, reduce = 0;
        for (let i = 0; i < steps.length && left > 0; i++) {
            const used = Math.min(steps[i][0], left);
            reduce += used * steps[i][1];
            left -= used;
        }
        return raw - Math.round(reduce);
    };
}
// The raw damage that takes `effective` hits off it this tick (the inverse of effectiveDamage).
function rawNeeded(creep, effective) {
    if (!(effective > 0)) return 0;
    let left = effective, raw = 0;
    for (const part of creep.body || []) {
        if (left <= 0) break;
        const hits = part.hits || 0;
        if (hits <= 0) continue;
        const ratio = damageRatio(part);
        const take = Math.min(hits, left);
        raw += take / ratio;
        left -= take;
    }
    return raw + Math.max(0, left);
}

function rangeBetween(a, b) {
    return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
}

function activeTowers(room) {
    return runtimeCache.find(room, FIND_MY_STRUCTURES, { filter: { structureType: STRUCTURE_TOWER } })
        .filter(t => !t.store || (t.store[RESOURCE_ENERGY] || 0) >= 10);
}
function towersOn(towers, pos) {
    return towers.reduce((n, t) => n + towerHit(t, pos), 0);
}
// The damage it takes to beat the healing on one hostile this tick by MARGIN, through its TOUGH.
function beatHealing(target, intel) {
    return rawNeeded(target, combatIntel.supportHealing(target, intel) * MARGIN);
}

// ---------------------------------------------------------------- where the enemy can stand
// A quad beaten where it stands does not stay there: it backs off to heal, or shifts along the wall to
// a spot fewer of our ramparts and towers reach (Harabi's squads retreat on a single hit of ~1,000 and
// step straight back in; overpowered, they change target). So a group is sized for the region it can
// attack from, not the tile it is on: every tile outside the ring, within 3 of one of our ramparts and
// within REGION of the group (spotTable). At each such spot, what can land on the group's easiest
// member: the towers' damage there, and one defender on each walkable rampart within 3 of it.
//   deny   every spot in the region is beaten unboosted: defenders enough for its hardest spot.
//   boost  every spot is beaten with the room's ranged boost on the defenders there, some only so: the
//          defenders those spots hold, and the boosted parts the hardest of them needs. Not with the
//          boost stock short of it.
//   hold   some spot in reach is not beaten even fully boosted. The group can always step there, so
//          more defenders or boosts would only move it. No boosts; HOLD_DEFENDERS, or up to HOLD_MAX
//          when that many beat it where it is now (pressure where it stands, cheaply). They still fire,
//          burst with the towers and take dismantlers; the walls are held by repairs.
// It used to order defenders and boosts as if every defender reached the easiest target wherever it
// stood: the cap of 8 (44,800 energy at RCL7, about all a shardX room's storage held) against a quad
// parked by a corner that one rampart reaches, while the repairers waited for them to spawn.
// Harabi with his speech trusted (combat.harabi): the whole force works his committed squad, and what
// moves it is what sticks past its healing on one member: a push under his retreat line within a few ticks,
// or a BURST_MIN burst (moveNeed; a hit it heals the same tick moves nothing), so that is the need. Sized for
// the burst alone, every corner one rampart reaches was out of reach, so shardX E28N31 held and boosted
// nothing while his quad wore 14,29 down from one of them.
// In hold, the defenders that reach where it stands are still boosted if that beats it there: pushed off
// its spot it has to go elsewhere, and the posts by that spot keep it from coming straight back.
// No closed ring (young rooms), or an enemy inside it: the old rule, every defender on the easiest target.
const REGION = 10;
const HOLD_DEFENDERS = 2;
const HOLD_MAX = 4;
const SPOT_TTL = 50;
const GROUP_LINK = 3;
const spotTables = Object.create(null);    // heap: room -> { t, table }
const modes = Object.create(null);         // heap: room -> last logged plan
const lastEach = Object.create(null);      // heap: room -> the defender damage the spawner last sized for
const DEFAULT_EACH = 250;

// { spots: [{ x, y, posts }], outside } for a room with a closed ring, else null. Kept SPOT_TTL ticks (the
// towers' damage at each spot is reckoned every tick, groupPlan: they run dry mid-siege).
function spotTable(room) {
    const hit = spotTables[room.name];
    if (hit && Game.time >= hit.t && Game.time - hit.t < SPOT_TTL) return hit.table;
    let table = null;
    try { table = buildSpots(room); } catch (e) { table = null; }
    spotTables[room.name] = { t: Game.time, table };
    return table;
}
function buildSpots(room) {
    if (typeof room.getTerrain !== 'function') return null;
    const ring = require('system.safeMode').flood(room);
    if (!ring || ring.open) return null;
    const terrain = room.getTerrain();
    const solid = new Set(), ramparts = [];
    for (const s of runtimeCache.find(room, FIND_STRUCTURES)) {
        if (s.structureType === STRUCTURE_RAMPART) { if (s.my) ramparts.push(s.pos); }
        else if (s.structureType !== STRUCTURE_ROAD && s.structureType !== STRUCTURE_CONTAINER) solid.add(s.pos.x * 50 + s.pos.y);
    }
    if (!ramparts.length) return null;
    const posts = ramparts.filter(r => !solid.has(r.x * 50 + r.y));
    const near = new Uint8Array(2500);
    for (const r of ramparts) for (let dx = -3; dx <= 3; dx++) for (let dy = -3; dy <= 3; dy++) {
        const x = r.x + dx, y = r.y + dy;
        if (x >= 1 && y >= 1 && x <= 48 && y <= 48) near[x * 50 + y] = 1;
    }
    const spots = [];
    for (let k = 0; k < 2500; k++) {
        if (!near[k] || !ring.outside[k] || solid.has(k)) continue;
        const x = Math.floor(k / 50), y = k % 50;
        if (terrain.get(x, y) & TERRAIN_MASK_WALL) continue;
        let n = 0;
        for (const p of posts) if (Math.max(Math.abs(p.x - x), Math.abs(p.y - y)) <= 3) n++;
        spots.push({ x, y, posts: n });
    }
    return { spots, outside: ring.outside };
}

// Enemy groups: threats off the exit tiles within GROUP_LINK of one another. Against Harabi with his speech
// trusted, his committed squad alone (the whole force goes there), its need what moves it (moveNeed) past its healing.
function groupsOf(room, intel) {
    const harabi = require('combat.harabi');
    const o = harabi.observe(room);
    if (o && o.trusted) {
        const squad = harabi.commitSquad(room, o);
        const members = squad ? squad.members.filter(t => !combatIntel.onExit(t.pos)) : [];
        if (members.length) return [{ members, move: harabi.moveNeed }];
    }
    const threats = (intel.threats || []).filter(t => !combatIntel.onExit(t.pos));
    const root = threats.map((_, i) => i);
    const find = i => (root[i] === i ? i : (root[i] = find(root[i])));
    for (let i = 0; i < threats.length; i++) for (let j = i + 1; j < threats.length; j++) {
        if (rangeBetween(threats[i].pos, threats[j].pos) <= GROUP_LINK) root[find(i)] = find(j);
    }
    const groups = new Map();
    threats.forEach((t, i) => {
        const k = find(i);
        if (!groups.has(k)) groups.set(k, { members: [] });
        groups.get(k).members.push(t);
    });
    return [...groups.values()];
}

// One group's plan: { mode, defenders, parts }. each: one defender's unboosted damage; gain: what the
// room's ranged boost adds a part; stock: boosted parts the room holds the mineral for.
function groupPlan(group, intel, table, towers, each, gain, stock) {
    let target = null, need = Infinity;
    const needs = new Map();
    for (const m of group.members) {
        const n = group.move ? rawNeeded(m, group.move(m) + combatIntel.supportHealing(m, intel)) : beatHealing(m, intel);
        needs.set(m, n);
        if (n < need) { need = n; target = m; }
    }
    if (!target) return { mode: 'deny', defenders: 0, parts: 0 };
    // Not near the walls yet (on its way in): it can go to any of them.
    let region = table.spots.filter(s => group.members.some(m => rangeBetween(s, m.pos) <= REGION));
    if (!region.length) region = table.spots;
    const perPart = each / RANGED_POWER;
    let mode = 'deny', defenders = 0, parts = 0;
    for (const s of region) {
        const short = need - towersOn(towers, s);
        if (short <= 0) continue;
        const cap = Math.min(s.posts, MAX_DEFENDERS);
        if (cap * each >= short) { defenders = Math.max(defenders, Math.ceil(short / each)); continue; }
        const extra = gain > 0 ? Math.ceil((short - cap * each) / gain) : Infinity;
        if (extra <= cap * perPart && extra <= stock) {
            mode = 'boost';
            defenders = Math.max(defenders, cap);
            parts = Math.max(parts, extra);
            continue;
        }
        mode = 'hold';
        break;
    }
    if (mode !== 'hold') return { mode, defenders, parts };
    // Where it stands now: each member in reach of our ramparts, on its own tile; of those the posts there beat, the one that
    // takes no boosts, else the fewest boosted parts, then the fewest defenders. (Sized for the easiest member alone, W1N6's
    // plan was for a ranger waiting at 5,37 behind the others, two ramparts near it: nothing would do, so two unboosted
    // held, with the attacker at 8,34 in reach of six.)
    const at = new Map(region.map(s => [s.x * 50 + s.y, s]));
    let stands = group.members.map(m => ({ s: at.get(m.pos.x * 50 + m.pos.y), n: needs.get(m) })).filter(o => o.s && o.s.posts);
    if (!stands.length) {
        // None of them there: the spot nearest the easiest.
        let here = null;
        for (const s of region) if (!here || rangeBetween(s, target.pos) < rangeBetween(here, target.pos)) here = s;
        stands = here ? [{ s: here, n: need }] : [];
    }
    let best = null;
    for (const { s, n } of stands) {
        const now = Math.max(0, n - towersOn(towers, s)), cap = Math.min(s.posts, HOLD_MAX);
        let o = null;
        if (now <= cap * each) o = { defenders: Math.max(HOLD_DEFENDERS, Math.ceil(now / each)), parts: 0 };
        else if (cap && gain > 0) {
            // Boosted, the posts there beat it where it stands: those defenders, and the boosted parts it takes.
            const extra = Math.ceil((now - cap * each) / gain);
            if (extra <= cap * perPart && extra <= stock) o = { defenders: Math.max(HOLD_DEFENDERS, cap), parts: extra };
        }
        if (o && (!best || o.parts < best.parts || (o.parts === best.parts && o.defenders < best.defenders))) best = o;
    }
    return Object.assign({ mode }, best || { defenders: HOLD_DEFENDERS, parts: 0 });
}

// The room's plan for defenders of damage `each`: { mode, defenders, parts } summed over its groups, or
// null where the geometry does not apply (no closed ring, or an enemy inside it). Cached per tick.
function plan(room, each) {
    const tick = runtimeCache.current();
    const cache = tick.defenseGeometry || (tick.defenseGeometry = Object.create(null));
    const key = room.name + ':' + each;
    if (cache[key] !== undefined) return cache[key];
    const intel = combatIntel.roomIntel(room);
    const table = (intel.threats || []).length ? spotTable(room) : null;
    if (!table || !table.spots.length || intel.threats.some(t => !combatIntel.onExit(t.pos) && !table.outside[t.pos.x * 50 + t.pos.y])) {
        return (cache[key] = null);
    }
    const rangedBoost = require('defense.rangedBoost');
    const tier = rangedBoost.forRoom(room);
    const gain = boostGain(room);
    // No boosts until the attack proves serious (defense.boostGate): planned with none, it holds instead.
    const stock = require('defense.boostGate').open(room)
        ? Math.floor(rangedBoost.stockOf(room, tier) / (typeof LAB_BOOST_MINERAL !== 'undefined' ? LAB_BOOST_MINERAL : 30)) : 0;
    const towers = activeTowers(room);
    const out = { mode: 'deny', defenders: 0, parts: 0, groups: 0 };
    let left = stock;
    for (const group of groupsOf(room, intel)) {
        const p = groupPlan(group, intel, table, towers, Math.max(1, each), gain, left);
        out.defenders += p.defenders;
        out.parts += p.parts;
        left -= p.parts;
        out.groups++;
        if (p.mode === 'hold' || (p.mode === 'boost' && out.mode === 'deny')) out.mode = p.mode;
    }
    return (cache[key] = out);
}
function noteMode(room, p) {
    const was = modes[room.name];
    const now = p ? p.mode + ' ' + p.defenders + (p.parts ? '+' + p.parts + 'b' : '') : 'legacy';
    if (was !== now && p) console.log('[defense] ' + room.name + ': ' + now + ' (' + p.groups + ' group' + (p.groups === 1 ? '' : 's') + ')');
    modes[room.name] = now;
}

// Defenders wanted now. perDefender: the damage one new defender deals a tick (its ranged parts).
function needed(room, perDefender) {
    const intel = combatIntel.roomIntel(room);
    const threats = intel.threats || [];
    if (!threats.length) return 0;
    const each = Math.max(1, perDefender || 0);
    lastEach[room.name] = each;
    const floor = intel.players ? 1 : 0;
    const p = plan(room, each);
    noteMode(room, p);
    if (p) return Math.min(MAX_DEFENDERS, Math.max(floor, p.defenders));
    const towers = activeTowers(room);
    let best = Infinity;
    for (const target of threats) best = Math.min(best, Math.ceil(Math.max(0, beatHealing(target, intel) - towersOn(towers, target.pos)) / each));
    return Math.min(MAX_DEFENDERS, Math.max(floor, best));
}

// Boosted ranged parts the defenders still need: with the geometry, those its plan boosts (only where
// boosting beats the whole region the enemy can attack from), less the boosted ranged parts the room's
// defenders already carry. Without it, what the easiest target's healing still out-lasts after the towers
// and every defender as it is. 0 when they already win, or cannot even boosted: a quad outgunned runs, one
// out of reach steps aside, and shardX E23N31's defenders boosted whole bodies whenever any attacker was
// boosted at all. At the extra damage a part gets from the room's ranged boost (defense.rangedBoost.forRoom:
// 30 for XKHO2, 20 KHO2, 10 KO). Cached per tick.
function boostGain(room) {
    const rangedBoost = require('defense.rangedBoost');
    return RANGED_POWER * rangedBoost.multOf(rangedBoost.forRoom(room)) - RANGED_POWER;
}
function boostShortfall(room) {
    const tick = runtimeCache.current();
    const cache = tick.boostShortfall || (tick.boostShortfall = Object.create(null));
    if (cache[room.name] !== undefined) return cache[room.name];
    const intel = combatIntel.roomIntel(room);
    const threats = intel.threats || [];
    let parts = 0;
    // None until the attack proves serious: long, a rampart critical, or one breached (defense.boostGate).
    if (threats.length && require('defense.boostGate').open(room)) {
        const defenders = runtimeCache.find(room, FIND_MY_CREEPS).filter(c => c.memory && c.memory.priority === 'defender');
        // One defender's unboosted damage: the room's defenders' average.
        const ranged = defenders.reduce((n, c) => n + (c.body || []).filter(b => b.type === RANGED_ATTACK && b.hits > 0).length, 0);
        const boosted = defenders.reduce((n, c) => n + (c.body || []).filter(b => b.type === RANGED_ATTACK && b.hits > 0 && b.boost).length, 0);
        // None out yet: the size the spawner last asked for (needed).
        const each = defenders.length ? Math.round(ranged * RANGED_POWER / defenders.length) : (lastEach[room.name] || DEFAULT_EACH);
        const p = plan(room, Math.max(1, each));
        if (p) parts = Math.max(0, p.parts - boosted);
        else {
            const towers = activeTowers(room);
            const ours = defenders.reduce((n, c) => n + combatIntel.assess(c).ranged, 0);
            let short = Infinity;
            for (const target of threats) short = Math.min(short, beatHealing(target, intel) - towersOn(towers, target.pos) - ours);
            parts = short > 0 ? Math.ceil(short / boostGain(room)) : 0;
        }
    }
    return (cache[room.name] = parts);
}

function rangedDamage(body) {
    return body.filter(p => p === RANGED_ATTACK).length * RANGED_POWER;
}

module.exports = { needed, boostShortfall, plan, spotTable, towerDamage, towerHit, towerPower: combatIntel.towerPower, effectiveDamage, damageCurve, rawNeeded, rangedDamage,
    MARGIN, MAX_DEFENDERS, REGION, HOLD_DEFENDERS, HOLD_MAX };
