// combat.defenseProfile — how each player we attack defends (Memory.defenseProfiles[player]), and what that
// means for the next attack quad's body (system.attackQuads.makePlan).
//
// Watched only while a quad of ours is in one of his rooms (observe, from system.attackQuads each tick):
//   - exposure: those ticks, his rooms together.
//   - his defenders: any of his creeps in the room with ATTACK or RANGED_ATTACK worth the name (over NONE_DPS a tick,
//     or boosted), from the tick it is spawned, wherever it stands; a weaker one once it comes within APPROACH of a
//     quad member, or attacks one (the room's event log). Its body is read again every tick (boosted in his labs
//     after it spawned). Between squads the observer's looks count what they see too (note).
//   - peak: the most of them in the room at once.
// What he does now counts, not what he ever did (p.recent, p.peaks): the last RECENT ticks of exposure. His clock
// stands still while we are away, so what he showed last holds until he is watched again. Kalgen sent nothing in
// 75,000 ticks, then four unboosted 25-part defenders at once (shardX E7N12, 9353845, 2026-12-16): counted only from
// within APPROACH, they were noticed 225 ticks after the first was spawned, and would have counted for good.
// Classified (classify) only once it has PROFILE_TICKS of exposure, so the first quads run on the standard
// rules (combat.siege's planned defenders) and he has had his chance to answer:
//   - 'none':  nothing armed came, or only creeps doing NONE_DPS a tick or less, none boosted. The quad is a
//              dismantler: T3 WORK, one RANGED_ATTACK each for whatever turns up (siege.composition 'dismantle').
//   - 'light': unboosted defenders only. 'heavy': boosted ones too. Both planned on the standard rules (4 on the
//              posts, half of them or the share he boosts boosted), with his strongest defender. Light used to be
//              planned as just what he sent, for more RANGED_ATTACK: a squad so sized (13 TOUGH, 19 RANGED, 8 HEAL)
//              holds by the numbers, but backs off the breach by its own margins (creep.attackQuad.threatened). In
//              six rooms against 1, 2 and 4 unboosted defenders it broke 28k, 24k and 8k of wall a tick in all,
//              the standard body (16/11/13) 72k, 69k and 46k (test engine, 2026-12-16).
// E25N31 (Harabi, 2026-12-06): two T3 44-RANGED defenders, an unboosted 44-RANGED one and a 40-ATTACK UH
// one: heavy. E17N43 (Kalgen): one 5-RANGED guardian now and then: none.
const PROFILE_TICKS = 1500;
const APPROACH = 5;
const NONE_DPS = 100;        // a defender this weak (raw damage a tick, unboosted) doesn't count as defence
const RECENT = 1500;         // exposure ticks (a creep's life) what he did counts for
const PEAK_STEP = 100;       // the most at once, kept by this many of them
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

function armedBody(c) { return armed(c); }
function real(s) { return s.boosted ? s.ranged + s.melee > 0 : s.ranged + s.melee > NONE_DPS; }
// The last RECENT ticks of exposure: p.recent { id: [exposure last seen, ranged, melee, boosted] }, p.peaks
// { PEAK_STEP'th of exposure: most at once }. A profile from before they were kept starts from its totals.
function recent(p) {
    if (!p.recent) {
        p.recent = {}; p.peaks = {};
        if (p.boosted > 0) p.recent.before = [p.exposure, p.strongestBoosted || p.strongest || 0, p.strongestMelee || 0, 1];
        else if (p.real > 0) p.recent.before = [p.exposure, p.strongestPlain || 0, p.strongestMelee || 0, 0];
        if (p.recent.before) p.peaks[Math.floor(p.exposure / PEAK_STEP)] = p.peak || 1;
    }
    return p.recent;
}
function forget(p) {
    for (const id in p.recent) if (p.exposure - p.recent[id][0] > RECENT) delete p.recent[id];
    for (const k in p.peaks) if (p.exposure - k * PEAK_STEP > RECENT + PEAK_STEP) delete p.peaks[k];
}
// With no quad in: what is in sight (the observer's look), off his clock.
function note(room, player) { if (room && player) watch(room, player, []); }
// One tick with quad members in his room `room`.
function observe(room, player, quad) {
    if (!room || !player || !quad || !quad.length) return;
    const p = profile(player);
    p.exposure++;
    p.last = Game.time;
    p.rooms[room.name] = Game.time;
    watch(room, player, quad);
}
function watch(room, player, quad) {
    const his = room.find(FIND_HOSTILE_CREEPS).filter(h => h.owner && h.owner.username === player && !NPC.has(player) && armed(h));
    if (!quad.length && !his.some(h => real(strength(h)))) return;    // nothing to note, no profile opened for it
    const p = profile(player);
    for (const id in p.seen) if (Game.time - p.seen[id] > SEEN_KEEP) delete p.seen[id];
    const ours = new Set(quad.map(c => c.id));
    const attackers = new Set();
    const log = quad.length && typeof room.getEventLog === 'function' ? room.getEventLog() : [];
    for (const e of log || []) if (e.event === EVENT_ATTACK && e.data && ours.has(e.data.targetId)) attackers.add(e.objectId);
    let engaged = 0;
    const now = recent(p);
    for (const h of his) {
        const s = strength(h), counts = real(s);
        const near = quad.some(c => c.pos && range(c.pos, h.pos) <= APPROACH);
        if (!counts && !near && !attackers.has(h.id)) continue;
        engaged++;
        const was = now[h.id];
        // As strong as it has been: hurt, it is no weaker a defender to plan for.
        now[h.id] = [p.exposure, Math.max(s.ranged, was ? was[1] : 0), Math.max(s.melee, was ? was[2] : 0), s.boosted || (was && was[3]) ? 1 : 0];
        const boostedNow = s.boosted && was && !was[3];
        const known = p.seen[h.id];
        p.seen[h.id] = Game.time;
        if (known && !boostedNow) continue;
        if (!known) p.defenders++;
        if (s.boosted) p.boosted++;
        p.strongest = Math.max(p.strongest, s.ranged);
        if (s.boosted) p.strongestBoosted = Math.max(p.strongestBoosted || 0, s.ranged);
        else p.strongestPlain = Math.max(p.strongestPlain || 0, s.ranged);
        p.strongestMelee = Math.max(p.strongestMelee, s.melee);
        if (!s.boosted && s.ranged + s.melee > NONE_DPS) p.real = (p.real || 0) + 1;
        for (const b of h.body || []) if (b.boost) p.boosts[b.boost] = (p.boosts[b.boost] || 0) + 30;
    }
    p.peak = Math.max(p.peak, engaged);
    const step = Math.floor(p.exposure / PEAK_STEP);
    if (engaged > (p.peaks[step] || 0)) p.peaks[step] = engaged;
    forget(p);
}

// { class: 'unknown' | 'none' | 'light' | 'heavy', exposure, ... } for a player.
function classify(player) {
    const p = player && profiles()[player];
    if (!p || p.exposure < PROFILE_TICKS) return { class: 'unknown', exposure: p ? p.exposure : 0 };
    // Of the last RECENT ticks of exposure (defenders: how many of them); everTotal: since the profile was opened.
    const list = Object.values(recent(p));
    const boosted = list.filter(r => r[3]), plain = list.filter(r => !r[3]);
    const most = (rows, i) => rows.reduce((n, r) => Math.max(n, r[i]), 0);
    const out = { exposure: p.exposure, defenders: list.length, boosted: boosted.length, strongest: most(list, 1), strongestPlain: most(plain, 1),
        strongestBoosted: most(boosted, 1), strongestMelee: most(list, 2), peak: Object.values(p.peaks).reduce((n, x) => Math.max(n, x), 0), everTotal: p.defenders };
    // Those with no RANGED_ATTACK (melee only): they reach only what stands beside their rampart (planFor).
    const melee = list.filter(r => !r[1] && r[2] > 0), ranged = list.filter(r => r[1] > 0);
    out.meleeShare = list.length ? melee.length / list.length : 0;
    out.strongestMeleeOnly = most(melee, 2);
    out.rangedBoostShare = ranged.length ? ranged.filter(r => r[3]).length / ranged.length : 0;
    out.class = boosted.length ? 'heavy' : plain.some(r => r[1] + r[2] > NONE_DPS) ? 'light' : 'none';
    return out;
}
// What combat.siege plans for his defenders (view.defense: on the posts within 3 of a tile, `cap` of them, a
// `boostShare` of them doing `boosted` a tick, the rest `plain`), and the body kind. null: the standard rules.
function planFor(player) {
    const c = classify(player);
    if (c.class === 'none') return { class: c.class, kind: 'dismantle', defense: { cap: 0, plain: 0, boosted: 0, boostShare: 0 } };
    if (c.class === 'light' || c.class === 'heavy') {
        const plain = Math.max(250, c.strongestPlain), boosted = Math.max(plain * 4, c.strongestBoosted);
        // His melee-only ones, planned as what they are (beside their post), not as more ranged ones (from 3 tiles):
        // counted as ranged, Kalgen's 40-ATTACK defenders made every spot two tiles off his wall look as hot as beside it.
        const meleeShare = c.meleeShare || 0, share = meleeShare < 1 ? c.rangedBoostShare : 0;
        return { class: c.class, kind: 'ranged', defense: { cap: 4, plain, boosted, boostShare: Math.max(0.5, share || c.boosted / Math.max(1, c.defenders)),
            meleeShare, melee: c.strongestMeleeOnly || 0 } };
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

module.exports = { real, armedBody, observe, note, classify, planFor, report, profile, strength, PROFILE_TICKS, APPROACH, NONE_DPS, RECENT };
