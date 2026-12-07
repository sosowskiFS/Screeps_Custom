// combat.defenseProfile — how each player we attack defends (Memory.defenseProfiles[player]), and what that
// means for the next attack quad's body (system.attackQuads.makePlan).
//
// Watched only while a quad of ours is in one of his rooms (observe, from system.attackQuads each tick):
//   - exposure: those ticks, his rooms together.
//   - his defenders: any of his creeps with ATTACK or RANGED_ATTACK that comes within APPROACH of a quad
//     member, or attacks one (the room's event log). Each counted once: its body (ranged and melee damage a
//     tick, boosts counted), whether any part is boosted, the compounds its boosts took (30 a part).
//   - peak: the most of them on the quad at once.
// Classified (classify) only once it has PROFILE_TICKS of exposure, so the first quads run on the standard
// rules (combat.siege's planned defenders) and he has had his chance to answer:
//   - 'none':  nothing armed came, or only creeps doing NONE_DPS a tick or less, none boosted. The quad is a
//              dismantler: T3 WORK, one RANGED_ATTACK each for whatever turns up (siege.composition 'dismantle').
//   - 'light': unboosted defenders only, at most LIGHT_PEAK at once. Planned as what he sent: the strongest
//              seen, peak + 1 of them on the posts, none boosted; the body takes more RANGED_ATTACK.
//   - 'heavy': anything else (boosted defenders, or many). The standard rules, with his strongest defender
//              and the share of them he boosts.
// E25N31 (Harabi, 2026-12-06): two T3 44-RANGED defenders, an unboosted 44-RANGED one and a 40-ATTACK UH
// one: heavy. E17N43 (Kalgen): one 5-RANGED guardian now and then: none.
const PROFILE_TICKS = 1500;
const APPROACH = 5;
const NONE_DPS = 100;        // a defender this weak (raw damage a tick, unboosted) doesn't count as defence
const LIGHT_PEAK = 2;
const SEEN_KEEP = 1600;
const NPC = new Set(['Invader', 'Source Keeper']);

function profiles() { return Memory.defenseProfiles || (Memory.defenseProfiles = {}); }
function profile(player) {
    const all = profiles();
    return all[player] || (all[player] = { since: Game.time, exposure: 0, defenders: 0, boosted: 0, strongest: 0, strongestMelee: 0, peak: 0, boosts: {}, rooms: {}, seen: {} });
}
const BOOST_MULT = { XKHO2: 4, KHO2: 3, KHO: 2, XUH2O: 4, UH2O: 3, UH: 2 };
function mult(part) {
    if (!part.boost) return 1;
    return BOOST_MULT[part.boost] || 1;
}
// Raw damage a tick: { ranged (within 3), melee (beside), boosted }.
function strength(creep) {
    let ranged = 0, melee = 0, boosted = false;
    for (const p of creep.body || []) {
        if (p.hits === 0) continue;
        if (p.boost) boosted = true;
        if (p.type === RANGED_ATTACK) ranged += 10 * mult(p);
        else if (p.type === ATTACK) melee += 30 * mult(p);
    }
    return { ranged, melee, boosted };
}
function armed(creep) { return (creep.body || []).some(p => p.type === ATTACK || p.type === RANGED_ATTACK); }
function range(a, b) { return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)); }

// One tick with quad members in his room `room`.
function observe(room, player, quad) {
    if (!room || !player || !quad || !quad.length) return;
    const p = profile(player);
    p.exposure++;
    p.last = Game.time;
    p.rooms[room.name] = Game.time;
    for (const id in p.seen) if (Game.time - p.seen[id] > SEEN_KEEP) delete p.seen[id];
    const ours = new Set(quad.map(c => c.id));
    const attackers = new Set();
    const log = typeof room.getEventLog === 'function' ? room.getEventLog() : [];
    for (const e of log || []) if (e.event === EVENT_ATTACK && e.data && ours.has(e.data.targetId)) attackers.add(e.objectId);
    let engaged = 0;
    for (const h of room.find(FIND_HOSTILE_CREEPS)) {
        if (!h.owner || h.owner.username !== player || NPC.has(h.owner.username) || !armed(h)) continue;
        const near = quad.some(c => c.pos && range(c.pos, h.pos) <= APPROACH);
        if (!near && !attackers.has(h.id)) continue;
        engaged++;
        if (p.seen[h.id]) { p.seen[h.id] = Game.time; continue; }
        p.seen[h.id] = Game.time;
        const s = strength(h);
        p.defenders++;
        if (s.boosted) p.boosted++;
        p.strongest = Math.max(p.strongest, s.ranged);
        if (s.boosted) p.strongestBoosted = Math.max(p.strongestBoosted || 0, s.ranged);
        else p.strongestPlain = Math.max(p.strongestPlain || 0, s.ranged);
        p.strongestMelee = Math.max(p.strongestMelee, s.melee);
        if (!s.boosted && s.ranged + s.melee > NONE_DPS) p.real = (p.real || 0) + 1;
        for (const b of h.body || []) if (b.boost) p.boosts[b.boost] = (p.boosts[b.boost] || 0) + 30;
    }
    p.peak = Math.max(p.peak, engaged);
}

// { class: 'unknown' | 'none' | 'light' | 'heavy', exposure, ... } for a player.
function classify(player) {
    const p = player && profiles()[player];
    if (!p || p.exposure < PROFILE_TICKS) return { class: 'unknown', exposure: p ? p.exposure : 0 };
    const out = { exposure: p.exposure, defenders: p.defenders, boosted: p.boosted, strongest: p.strongest, strongestPlain: p.strongestPlain || 0,
        strongestBoosted: p.strongestBoosted || 0, strongestMelee: p.strongestMelee, peak: p.peak };
    if (!p.boosted && !(p.real > 0)) out.class = 'none';
    else if (!p.boosted && p.peak <= LIGHT_PEAK) out.class = 'light';
    else out.class = 'heavy';
    return out;
}
// What combat.siege plans for his defenders (view.defense: on the posts within 3 of a tile, `cap` of them, a
// `boostShare` of them doing `boosted` a tick, the rest `plain`), and the body kind. null: the standard rules.
function planFor(player) {
    const c = classify(player);
    if (c.class === 'none') return { class: c.class, kind: 'dismantle', defense: { cap: 0, plain: 0, boosted: 0, boostShare: 0 } };
    if (c.class === 'light') return { class: c.class, kind: 'ranged', defense: { cap: Math.min(4, c.peak + 1), plain: Math.max(c.strongestPlain, c.strongestMelee / 3), boosted: 0, boostShare: 0 } };
    if (c.class === 'heavy') {
        const plain = Math.max(250, c.strongestPlain), boosted = Math.max(plain * 4, c.strongestBoosted);
        return { class: c.class, kind: 'ranged', defense: { cap: 4, plain, boosted, boostShare: Math.max(0.5, c.boosted / Math.max(1, c.defenders)) } };
    }
    return null;
}
// For the console report: every profile, its class.
function report() {
    const out = {};
    for (const player in profiles()) {
        const p = profiles()[player];
        out[player] = Object.assign(classify(player), { rooms: Object.keys(p.rooms), boosts: p.boosts, since: p.since, last: p.last });
    }
    return out;
}

module.exports = { observe, classify, planFor, report, profile, strength, PROFILE_TICKS, APPROACH, NONE_DPS, LIGHT_PEAK };
