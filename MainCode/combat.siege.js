// combat.siege — planning an attack quad's siege of a hostile room (system.attackQuads, creep.attackQuad).
//
// Pure: everything works on a "view" of the room (viewOf for a live room, build for test layouts),
// never on Game, so the planner can be tested on recorded room layouts.
//
// The model:
//   - Every member is alike (composition): TOUGH, RANGED_ATTACK, 10 MOVE and HEAL, all T3. In a 2x2
//     every member is beside every other, so all four heal whichever is focused.
//   - The enemy fights with towers and ranged defenders on its ramparts. A rampart tile a defender
//     can stand on (no building under it) is a post. Planning counts DEFENDER_CAP defenders at most,
//     on the posts within 3 of a tile, each DEFENDER_RANGED unboosted parts, a share of them boosted
//     while the room holds the ranged boost. Live checks use the creeps actually there.
//   - A tile is safe for a member when the damage that can be focused on it (towers plus defenders)
//     sticks less than the quad's healing on it (tolerance, boosted TOUGH as a layer).
//   - Ramparts are never walkable, public or not: a quad that walked through an open rampart can be
//     shut in when it closes.
const staffing = require('defense.staffing');

const KEY = (x, y) => x * 50 + y;
const XY = k => [Math.floor(k / 50), k % 50];
const OFFSETS = [[0, 0], [1, 0], [0, 1], [1, 1]];
const T3 = { heal: 4, ranged: 4, tough: 0.3, move: 4 };
const HEAL_PER_PART = 12 * T3.heal;          // 48 a tick beside it
const RANGED_PER_PART = 10 * T3.ranged;      // 40 a tick
const DISMANTLE_PER_PART = 50 * 4;           // XZH2O: 200 a tick, beside it
const ATTACK_PER_PART = 30 * 4;              // XUH2O: 120 a tick, beside it (instead of WORK: arm)
const DISMANTLERS = 2;                       // members beside a wall: the front pair (heals stop their dismantling)
const TOUGH_SOAK = 100 / T3.tough;           // raw damage one T3 TOUGH part takes before it is gone
const MOVE_PARTS = 10;                       // boosted MOVE carries 4 parts each at full speed on plains
const BODY_PARTS = 50;
const DEFENDER_RANGED = 25;                  // his ranged defenders: 25 RANGED_ATTACK + 25 MOVE
const DEFENDER_CAP = 4;                      // defenders planned on any one tile
const BOOST_SHARE = 0.5;                     // of them boosted, while the room holds the ranged boost
const BOOST_STOCK = 750;                     // XKHO2 for one defender's 25 parts
const MARGIN = 1.15;                         // tolerance kept over the planned damage
const LINE_RATE = 0.3;                        // a line: all of them, in one tick of about three
const LINE_TAKES = 0.7;                      // the share of its hits a member may lose to a volley there
const LINE_TOUGH = 15, LINE_NEED = 5000;     // the TOUGH that takes it, and the planned damage a body with that much is made for
const LINE_WORTH = 20000;                    // ticks a wall may take a line, to be planned on
const HOP_RATE = 0.25;                       // a border hop: two members, firing every other tick
const UNSAFE_RATE = 0.05;                    // a barrier with no safe spot at all: avoided, not impossible
const UNWALKABLE = new Set(['road', 'container', 'rampart', 'constructedWall', 'portal']);
const BATTERY_ENERGY = 10;                   // energy a battery cracks into
const TOWER_REFILL = 1000;                   // energy elsewhere in his room (storage, terminal, extensions...) that refills an empty tower
const SHOT_ENERGY = 10;                      // energy a tower shot takes
const FILLED_FROM = new Set(['storage', 'terminal', 'container', 'link', 'factory']);   // where his fillers load up
const FILL_REACH = 3;                        // one of his carrying energy this close to an empty tower is about to fill it
const OWNED_SKIP = new Set(['controller', 'rampart', 'constructedWall', 'keeperLair', 'portal', 'powerBank', 'invaderCore']);
// His storage and terminal are looted, not destroyed (system.attackQuads camp: looters): only the ramparts
// over them are broken, last. A structure object here or a game one.
const SPARED = new Set(['storage', 'terminal']);
function spared(s) { return SPARED.has(s.type || s.structureType); }
// What is still to break: every structure of his but a spared one with no rampart over it.
function toBreak(v) { return v.structures.filter(s => !spared(s) || s.ramparted); }

function range(ax, ay, bx, by) { return Math.max(Math.abs(ax - bx), Math.abs(ay - by)); }
function towerDamage(r) { return staffing.towerDamage(r); }

// ---------------------------------------------------------------- the view
// objects: { type, x, y, hits, id, owned (another player's), my, energy, store, ranged (dps), melee, boosted }
// terrain(x, y): 0 plain, 1 wall, 2 swamp. exits: { 1|3|5|7: neighbour room } (FIND_EXIT_* = direction).
function build(name, terrain, objects, exits = {}) {
    const v = { name, exits, terrain: new Uint8Array(2500), barriers: new Map(), blocking: new Map(), fixed: new Set(),
        ramparted: new Map(), posts: new Set(), towers: [], spawns: [], structures: [], hostiles: [], carriers: [], energy: 0, refill: 0, reserve: 0, hand: 0, stocks: [],
        boostStock: 0, owner: null, safeMode: 0 };
    for (let x = 0; x < 50; x++) for (let y = 0; y < 50; y++) v.terrain[KEY(x, y)] = terrain(x, y) & 3;
    const under = new Set();
    for (const o of objects) {
        const k = KEY(o.x, o.y);
        switch (o.type) {
            case 'creep':
                if (!o.my && (o.ranged || o.melee)) v.hostiles.push(o);
                if (!o.my && o.energy >= SHOT_ENERGY) v.carriers.push(o);
                continue;
            case 'controller': v.fixed.add(k); v.owner = o.owner || v.owner; v.safeMode = o.safeMode || 0; continue;
            case 'source': case 'mineral': case 'portal': case 'keeperLair': v.fixed.add(k); continue;
            case 'rampart': if (!o.my) { v.ramparted.set(k, o); v.barriers.set(k, o); } continue;
            case 'constructedWall': v.barriers.set(k, o); continue;
            case 'road': continue;
        }
        // (Not his nuker's: nothing takes energy back out of one. E27N36, drained to nothing, read as 330,000 with it.)
        if (o.energy && o.type !== 'nuker') {
            v.energy += o.energy;
            if (o.type !== 'tower') v.refill += o.energy;
            if (o.type !== 'tower' && o.type !== 'lab') v.reserve += o.energy;
            if (FILLED_FROM.has(o.type)) { v.hand += o.energy; if (o.type === 'container') v.stocks.push(o); }
        }
        if (o.battery) v.reserve += o.battery * BATTERY_ENERGY;
        if (o.boostStock) v.boostStock += o.boostStock;
        // A spared one (his storage, terminal) is in the way for good: never broken through.
        if (!UNWALKABLE.has(o.type)) { under.add(k); if (!o.my && !spared(o)) v.blocking.set(k, o); else v.fixed.add(k); }
        if (o.owned && !OWNED_SKIP.has(o.type)) {
            v.structures.push(o);
            if (o.type === 'tower') v.towers.push(o);
            if (o.type === 'spawn') v.spawns.push(o);
        }
    }
    // A rampart with nothing built under it is a post a defender can stand on.
    for (const k of v.ramparted.keys()) if (!under.has(k)) v.posts.add(k);
    for (const s of v.structures) s.ramparted = v.ramparted.has(KEY(s.x, s.y));
    return v;
}

// A tower's damage multiplier from power effects on it (an operator's OPERATE_TOWER raises it).
function towerPower(s) {
    let power = 1;
    if (typeof PWR_OPERATE_TOWER === 'undefined' || typeof POWER_INFO === 'undefined') return power;
    for (const e of s.effects || []) {
        if ((e.effect === PWR_OPERATE_TOWER || e.effect === PWR_DISRUPT_TOWER) && POWER_INFO[e.effect] && POWER_INFO[e.effect].effect) {
            power *= POWER_INFO[e.effect].effect[(e.level || 1) - 1] || 1;
        }
    }
    return power;
}
// A live room in sight. Everything not ours and not unowned counts as its.
let viewTick = -1, viewCache = {};
function viewOf(room) {
    if (viewTick !== Game.time) { viewTick = Game.time; viewCache = {}; }
    return viewCache[room.name] || (viewCache[room.name] = buildView(room));
}
function buildView(room) {
    const objects = [];
    const mine = s => !!s.my;
    const store = s => (s.store && s.store[RESOURCE_ENERGY]) || 0;
    for (const s of room.find(FIND_STRUCTURES)) {
        const o = { type: s.structureType, x: s.pos.x, y: s.pos.y, hits: s.hits || 0, id: s.id, my: mine(s), owned: !!s.owner && !s.my };
        if (s.structureType === STRUCTURE_CONTROLLER) {
            o.owner = s.owner && s.owner.username; o.safeMode = s.safeMode || 0;
        } else if (!o.my && s.store) {
            o.energy = store(s);
            o.battery = s.store[typeof RESOURCE_BATTERY !== 'undefined' ? RESOURCE_BATTERY : 'battery'] || 0;
            const boost = typeof RESOURCE_CATALYZED_KEANIUM_ALKALIDE !== 'undefined' ? RESOURCE_CATALYZED_KEANIUM_ALKALIDE : 'XKHO2';
            o.boostStock = s.store[boost] || 0;
        }
        if (s.structureType === STRUCTURE_TOWER && !o.my) { o.energy = store(s); o.power = towerPower(s); }
        objects.push(o);
    }
    for (const s of room.find(FIND_SOURCES)) objects.push({ type: 'source', x: s.pos.x, y: s.pos.y });
    for (const s of room.find(FIND_MINERALS)) objects.push({ type: 'mineral', x: s.pos.x, y: s.pos.y });
    const intel = require('combat.intel');
    const white = Memory.whiteList || [];
    for (const c of room.find(FIND_HOSTILE_CREEPS)) {
        if (c.owner && white.includes(c.owner.username)) continue;
        const a = intel.assess(c);
        objects.push({ type: 'creep', x: c.pos.x, y: c.pos.y, id: c.id, ranged: a.ranged, melee: a.melee, heal: a.heal, hits: c.hits,
            boosted: (c.body || []).some(p => p.boost && p.type === RANGED_ATTACK), owner: c.owner && c.owner.username, energy: store(c) });
    }
    // His operators only for the energy they may carry to his towers.
    if (typeof FIND_HOSTILE_POWER_CREEPS !== 'undefined') for (const c of room.find(FIND_HOSTILE_POWER_CREEPS)) {
        if (c.owner && white.includes(c.owner.username)) continue;
        objects.push({ type: 'creep', x: c.pos.x, y: c.pos.y, id: c.id, energy: store(c) });
    }
    const terrain = room.getTerrain();
    const exits = Game.map.describeExits(room.name) || {};
    const v = build(room.name, (x, y) => terrain.get(x, y), objects, exits);
    v.tick = Game.time;
    return v;
}

// ---------------------------------------------------------------- damage
// Does this tower count? One with a shot in it, yes. An empty one:
//   - Planning (the body, the way in: a squad there long after): in full while the room holds energy to refill it,
//     his labs' too. E17N43's towers, drained repairing through a safe mode, were planned on empty at 9018600, the
//     squad that came was built for almost no tower damage (3 TOUGH), and full towers killed it at the edge.
//   - In the fight: only if it is about to be filled: energy where his fillers load up (v.hand: not what sits in his
//     labs, extensions and spawns), or one of his carrying some within FILL_REACH of it. shardX E23N51 (2026-12-27, 9742516): six empty towers,
//     storage and terminal at 0, counted in full for the 20,000 in his labs; with them one boosted defender looked
//     like too much, and an unhurt squad left the wall and paced by the border for 300 ticks. Later that day (9743911) 811
//     in his extensions and 201 in his spawns counted as at hand: a ranged squad stood out of range of the wall for 145
//     ticks, nobody in the room but his fillers, until he spent them.
// (Not what lies in containers outside his walls, his miners': it has to be hauled in first. E23N51, 2026-12-28: 1,610 at 13,6 and
//     800 at 9,9, thirty tiles off, and six towers all but empty counted in full: 2,700 a tick. They fired once in 1,000 ticks,
//     and two whole squads paced by the south border with one defender there.)
function handy(v) {
    if (v._handy !== undefined) return v._handy;
    const open = v.hand >= TOWER_REFILL && v.stocks.length ? outside(v) : null;
    return (v._handy = v.hand - (open ? v.stocks.reduce((n, s) => n + (open[KEY(s.x, s.y)] || neighbours(KEY(s.x, s.y)).some(k => open[k]) ? s.energy : 0), 0) : 0));
}
function towerCounts(v, t, plan) {
    if (t.energy === undefined || t.energy >= SHOT_ENERGY) return true;
    if (plan) return v.refill >= TOWER_REFILL;
    return handy(v) >= TOWER_REFILL || (v.carriers || []).some(c => range(c.x, c.y, t.x, t.y) <= FILL_REACH);
}
// Kept across ticks while the towers that count, and their power, are the same (heap, two maps a room). Read only.
// plan: for planning (towerCounts), else what they do in the fight now.
const towerMaps = Object.create(null);
function towerMap(v, plan = false) {
    const mine = plan ? '_towersPlan' : '_towers';
    if (v[mine]) return v[mine];
    const firing = v.towers.filter(t => towerCounts(v, t, plan));
    const same = firing.map(t => t.x + ',' + t.y + ',' + (t.power || 1)).join(' ');
    const slot = v.name + (plan ? '+' : ''), kept = towerMaps[slot];
    if (kept && kept.same === same) return (v[mine] = kept.out);
    const out = new Float32Array(2500);
    const byRange = new Float32Array(50);
    for (let r = 0; r < 50; r++) byRange[r] = towerDamage(r);
    for (const t of firing) {
        const power = t.power || 1;
        for (let x = 0; x < 50; x++) {
            const dx = Math.abs(t.x - x);
            for (let y = 0; y < 50; y++) {
                const dy = Math.abs(t.y - y);
                out[x * 50 + y] += byRange[dx > dy ? dx : dy] * power;
            }
        }
    }
    towerMaps[slot] = { same, out };
    return (v[mine] = out);
}
// Posts within 3 of each tile (2D prefix sums over the post tiles).
function postMap(v) {
    if (v._posts) return v._posts;
    const sum = new Int32Array(51 * 51);
    const at = (x, y) => sum[(x + 1) * 51 + (y + 1)];
    for (let x = 0; x < 50; x++) for (let y = 0; y < 50; y++) {
        sum[(x + 1) * 51 + (y + 1)] = (v.posts.has(KEY(x, y)) ? 1 : 0) + at(x - 1, y) + at(x, y - 1) - at(x - 1, y - 1);
    }
    const out = new Uint8Array(2500);
    for (let x = 0; x < 50; x++) for (let y = 0; y < 50; y++) {
        const x0 = Math.max(0, x - 3) - 1, y0 = Math.max(0, y - 3) - 1, x1 = Math.min(49, x + 3), y1 = Math.min(49, y + 3);
        out[KEY(x, y)] = at(x1, y1) - at(x0, y1) - at(x1, y0) + at(x0, y0);
    }
    return (v._posts = out);
}
// One defender's ranged damage a tick, unboosted and boosted: the strongest seen, at least DEFENDER_RANGED parts.
function defenderDamage(v) {
    let base = DEFENDER_RANGED * 10;
    for (const h of v.hostiles) base = Math.max(base, h.boosted ? h.ranged / T3.ranged : h.ranged);
    return { plain: base, boosted: base * T3.ranged };
}
// Damage planned on a member at tile k: the towers, and up to DEFENDER_CAP defenders on the posts within 3.
// v.defense (combat.defenseProfile.planFor, set by system.attackQuads.makePlan): what he has been seen to send
// instead (cap, plain, boosted, boostShare), never less than the defenders in sight now.
// Posts beside each tile (where his melee ones reach from).
function adjacentPosts(v) {
    if (v._posts1) return v._posts1;
    const out = new Uint8Array(2500);
    for (const k of v.posts) for (const n of neighbours(k).concat(k)) out[n]++;
    return (v._posts1 = out);
}
function planDamage(v, k) {
    const seen = defenderDamage(v), dp = v.defense;
    if (dp) {
        const here = v.hostiles.length;
        // dp.meleeShare of them melee only (dp.melee a tick): on the posts beside the tile, not within 3.
        const cap = Math.max(dp.cap, here ? Math.min(DEFENDER_CAP, here) : 0);
        const meleeCap = dp.meleeShare ? Math.round(cap * dp.meleeShare) : 0;
        const posts = Math.min(postMap(v)[k], cap - meleeCap);
        const plain = Math.max(dp.plain, here ? seen.plain : 0), strong = Math.max(dp.boosted, v.hostiles.some(h => h.boosted) ? seen.boosted : 0);
        const boosted = strong > 0 ? Math.ceil(posts * dp.boostShare) : 0;
        const melee = meleeCap ? Math.min(adjacentPosts(v)[k], meleeCap) * (dp.melee || 0) : 0;
        return towerMap(v, true)[k] + boosted * strong + (posts - boosted) * plain + melee;
    }
    const posts = Math.min(postMap(v)[k], DEFENDER_CAP);
    const boosted = v.boostStock >= BOOST_STOCK || v.hostiles.some(h => h.boosted) ? Math.ceil(posts * BOOST_SHARE) : 0;
    return towerMap(v, true)[k] + boosted * seen.boosted + (posts - boosted) * seen.plain;
}
// What can land on a member at tile k this tick: the towers, and every armed hostile in reach now (ranged
// within 3, melee beside it). For the heals (what each member is about to take).
function nowMap(v) {
    if (v._now) return v._now;
    const out = Float32Array.from(towerMap(v));
    for (const h of v.hostiles) {
        for (let x = Math.max(0, h.x - 3); x <= Math.min(49, h.x + 3); x++) for (let y = Math.max(0, h.y - 3); y <= Math.min(49, h.y + 3); y++) {
            out[KEY(x, y)] += (h.ranged || 0) + (range(h.x, h.y, x, y) <= 1 ? h.melee || 0 : 0);
        }
    }
    return (v._now = out);
}
// What can land on a member at tile k within LIVE_STEPS ticks: the towers, and every armed hostile that can be
// within its reach by then (two steps: ranged within 5, melee within 3), at its live strength (boosts counted).
// Spots are picked and walked to by this, so defenders two steps off are allowed for before they arrive.
const LIVE_STEPS = 2;
// One of his on his ramparts or behind them moves only there (his ramparts, the ground inside): a defender stepping out
// into the open is one the squad shoots (combat.skirmish, threatened's 'open'). Counted as free to step anywhere, his
// boosted defender on E25N31's south-west ramparts made every spot by the unmanned north ones look unsafe, and the
// squads stood off them or walked up and back again (2026-12-17).
function liveMap(v) {
    if (v._live) return v._live;
    const out = Float32Array.from(towerMap(v));
    const reach = 3 + LIVE_STEPS;
    for (const h of v.hostiles) {
        const held = heldReach(v, h);
        if (held) { for (let k = 0; k < 2500; k++) if (held.ranged[k]) out[k] += (h.ranged || 0) + (held.melee[k] ? h.melee || 0 : 0); continue; }
        for (let x = Math.max(0, h.x - reach); x <= Math.min(49, h.x + reach); x++) for (let y = Math.max(0, h.y - reach); y <= Math.min(49, h.y + reach); y++) {
            const r = range(h.x, h.y, x, y);
            out[KEY(x, y)] += (h.ranged || 0) + (r <= 1 + LIVE_STEPS ? h.melee || 0 : 0);
        }
    }
    return (v._live = out);
}
// One of his on his ramparts or behind them: where it can fire on (ranged: within 3) and strike (melee: beside) once it
// has taken LIVE_STEPS steps over his ramparts and the ground inside. null: it is in the open (free to step anywhere).
function behind(v, h) {
    const open = v._outside || (v._outside = outside(v));
    return !open[KEY(h.x, h.y)];
}
function heldReach(v, h) {
    if (!behind(v, h)) return null;
    const cache = v._held || (v._held = new Map()), id = KEY(h.x, h.y);
    if (cache.has(id)) return cache.get(id);
    const open = v._outside;
    const walk = t => !open[t] && !wall(v, t) && !v.fixed.has(t) && (v.ramparted.has(t) || (!v.barriers.has(t) && !v.blocking.has(t)));
    let at = [id];
    const seen = new Set(at);
    for (let n = 0; n < LIVE_STEPS; n++) {
        const next = [];
        for (const k of at) for (const m of neighbours(k)) if (!seen.has(m) && walk(m)) { seen.add(m); next.push(m); }
        at = next;
    }
    const ranged = new Uint8Array(2500), melee = new Uint8Array(2500);
    for (const k of seen) {
        const [x0, y0] = XY(k);
        for (let x = Math.max(0, x0 - 3); x <= Math.min(49, x0 + 3); x++) for (let y = Math.max(0, y0 - 3); y <= Math.min(49, y0 + 3); y++) {
            ranged[KEY(x, y)] = 1;
            if (Math.abs(x - x0) <= 1 && Math.abs(y - y0) <= 1) melee[KEY(x, y)] = 1;
        }
    }
    const r = { ranged, melee };
    cache.set(id, r);
    return r;
}

// ---------------------------------------------------------------- bodies
// Raw damage a tick one member can take, focused, and be healed back in full: all four members' T3
// healing on it, boosted TOUGH soaking 70% until it is used up (defense.staffing.effectiveDamage's layer).
// A dismantler (b.work) is held by its back pair alone: a member dismantling can't heal that tick.
// A split squad (b.back, dismantler): the front pair's body is b, the back pair's b.back; the healing is the
// back pair's, and the squad holds what its weaker body comes back from when a volley finds it uncovered (rebounds).
function holds(tough, heal) {
    const soak = tough * TOUGH_SOAK;
    if (heal <= soak * T3.tough) return heal / T3.tough;
    return soak + heal - tough * 100;
}
// What a member can take every tick when the first volley finds it with no heal on it: that volley strips its
// front TOUGH, and the next one, landing on what is left of it, must be healed back by `heal` (all the squad's
// healing, on it from then on). Over this, one volley the pre-heals guessed wrong is a death: each one after it
// lands in full, past the healing. A split squad has two healers for four members, so two are always uncovered,
// and he picks: shardX E7N12 (2026-12-15, 9301155-9301178), Kalgen's six towers (2,970 raw) probed the two
// dismantlers, then all fired on the healer nobody was healing (-891); the next volley was 2,700 against 1,920
// healing, and the squad died one by one.
//   first volley: r x R of the S hits of TOUGH; second: what is left of it (S - rR) soaks (S - rR)/r, the rest
//   lands in full: R(2 - r) - S(1 - r)/r, at most `heal`.
function rebounds(tough, heal) {
    const r = T3.tough, hits = tough * 100;
    if (heal <= hits / 2) return heal / r;                       // the second volley still all on TOUGH
    if (heal <= hits / r) return (heal + hits * (1 - r) / r) / (2 - r);
    return heal;
}
function tolerance(b, members = b.work || b.attack ? 4 - DISMANTLERS : 4) {
    if (b.back) {
        const all = (DISMANTLERS * (b.heal || 0) + (4 - DISMANTLERS) * b.back.heal) * HEAL_PER_PART;
        return rebounds(Math.min(b.tough, b.back.tough), all);
    }
    return holds(b.tough, members * b.heal * HEAL_PER_PART);
}
// The body of the member in spawn slot `slot` (0-3): a split squad's first DISMANTLERS are its front pair.
function memberBody(b, slot) { return b.back && slot >= DISMANTLERS ? b.back : b; }
// The squad's parts, all four members together: { tough, ranged, move, heal, work, attack }.
function squadParts(b) {
    const out = { tough: 0, ranged: 0, move: 0, heal: 0, work: 0, attack: 0 };
    for (let i = 0; i < 4; i++) { const m = memberBody(b, i); for (const t in out) out[t] += m[t] || 0; }
    return out;
}
function memberCost(b) { return b.tough * 10 + b.ranged * 150 + b.move * 50 + b.heal * 250 + (b.work || 0) * 100 + (b.attack || 0) * 80; }
// One member's energy: a split squad's dearer body (each must fit the spawn).
function bodyCost(b) { return b.back ? Math.max(memberCost(b), memberCost(b.back)) : memberCost(b); }
// A tick on a wall: every member's ranged fire, and the front pair's dismantling beside it.
function damageOf(b, members = 4) {
    const front = Math.min(members, DISMANTLERS);
    const beside = front * ((b.work || 0) * DISMANTLE_PER_PART + (b.attack || 0) * ATTACK_PER_PART);
    if (b.back) return (front * b.ranged + (members - front) * b.back.ranged) * RANGED_PER_PART + beside;
    return members * b.ranged * RANGED_PER_PART + beside;
}
// The same dismantler body with ATTACK for its WORK (melee), or WORK again: part for part, nothing else changed. For a
// player whose creeps live off what dismantling drops (combat.scavenge). Any other body as it is.
function arm(b, melee) {
    if (!b || b.kind !== 'dismantle' || !!b.attack === !!melee) return b;
    const out = Object.assign({}, b, { work: melee ? 0 : b.attack, attack: melee ? b.work : 0 });
    if (!melee) delete out.attack;
    out.damage = damageOf(out);
    return out;
}
// The member body for a planned damage `need` (raw on one member a tick): the most RANGED_ATTACK whose
// tolerance holds need x MARGIN, within the energy. With none that holds, the toughest (feasible false).
// kind 'dismantle' (combat.defenseProfile: a room that sends no real defenders): one RANGED_ATTACK (for what
// turns up), the most WORK (T3 dismantle, 200 a tick each beside the wall: a 30-WORK front pair does 12,000 a
// tick against a 4x20 RANGED quad's 3,200) whose tolerance, on the back pair's healing, holds.
function composition(need, energy = 12900, kind) {
    if (kind === 'dismantle') return dismantler(need, energy);
    let best = null, toughest = null;
    for (let tough = 0; tough <= 16; tough++) for (let heal = 2; heal <= 20; heal++) {
        const ranged = BODY_PARTS - MOVE_PARTS - tough - heal;
        if (ranged < 8) continue;
        const b = { tough, ranged, move: MOVE_PARTS, heal };
        if (bodyCost(b) > energy) continue;
        b.tolerance = Math.round(tolerance(b));
        if (!toughest || b.tolerance > toughest.tolerance) toughest = b;
        if (b.tolerance < need * MARGIN) continue;
        if (!best || b.ranged > best.ranged || (b.ranged === best.ranged && b.tolerance > best.tolerance)) best = b;
    }
    if (best) return Object.assign(best, { feasible: true });
    return toughest ? Object.assign(toughest, { feasible: false }) : null;
}
// Split: only the front pair stands beside the wall, so only it carries WORK (TOUGH, WORK, MOVE: it never
// heals); the back pair is the healers, with as much RANGED_ATTACK as still holds (for what turns up, and
// on the wall from range 2). The most on the wall a tick, then the most held. Each holds a volley that found it
// uncovered, too (rebounds): that takes TOUGH more than healing (up to SPLIT_TOUGH).
// Both pairs carry the TOUGH that soaks a whole planned volley (soaked: its boosted TOUGH never broken
// through in one tick), where that fits; healing alone (no TOUGH, 40 WORK on 35 HEAL) holds the numbers, but
// every volley lands in full and the quad backed off from every spot by the wall (test engine, E17N43).
const SPARE = BODY_PARTS - MOVE_PARTS;
const SPLIT_TOUGH = 24;
const REBOUND_MARGIN = 1.05;                 // over the planned damage: the rule is the worst case already
function dismantler(need, energy) {
    return splitBody(need, energy, true) || splitBody(need, energy, false) || composition(need, energy);
}
function splitBody(need, energy, soaked) {
    const want = need * MARGIN;
    const toughFor = healing => {
        for (let t = 0; t <= SPLIT_TOUGH; t++) if (rebounds(t, healing) >= need * REBOUND_MARGIN && (!soaked || t * TOUGH_SOAK >= want)) return t;
        return -1;
    };
    let best = null;
    for (let heal = 2; heal <= SPARE - 1; heal++) {
        const healing = (4 - DISMANTLERS) * heal * HEAL_PER_PART;
        // Each pair: the least TOUGH that holds, the rest WORK (front) or RANGED (back).
        const tf = toughFor(healing), tb = tf;
        if (tf < 0) continue;
        const ranged = SPARE - heal - tb;
        if (ranged < 1) continue;
        const front = { tough: tf, ranged: 0, work: SPARE - tf, move: MOVE_PARTS, heal: 0 };
        const b = Object.assign(front, { kind: 'dismantle', back: { tough: tb, ranged, move: MOVE_PARTS, heal } });
        if (front.work < 10 || bodyCost(b) > energy) continue;
        b.tolerance = Math.round(tolerance(b));
        b.damage = damageOf(b);
        if (!best || b.damage > best.damage || (b.damage === best.damage && b.tolerance > best.tolerance)) best = b;
    }
    // None holds on two healers: the ranged quad instead (dismantler).
    return best ? Object.assign(best, { feasible: true }) : null;
}
function parts(b) {
    const order = [].concat(Array(b.tough).fill(TOUGH), Array(b.attack || 0).fill(ATTACK), Array(b.work || 0).fill(WORK), Array(b.ranged).fill(RANGED_ATTACK), Array(b.move).fill(MOVE), Array(b.heal).fill(HEAL));
    return require('combat.bodies').order(order);
}

// ---------------------------------------------------------------- terrain and footprints
function wall(v, k) { return v.terrain[k] === 1; }
function standable(v, k) { return !wall(v, k) && !v.fixed.has(k) && !v.barriers.has(k) && !v.blocking.has(k); }
// Tiles of the footprint anchored at (x, y): 2x2, or 1x1 once the room is spent (no spawns, no energy).
function footprint(x, y, size) { return size === 1 ? [KEY(x, y)] : OFFSETS.map(([dx, dy]) => KEY(x + dx, y + dy)); }
// On no exit tile: tiles 1-48. (Until 2026-12-20 it stopped a tile short on the east and south, 1-47: a squad that came
// in to E27N36 at 47-48,41, where the way on runs along column 48, found every wall of the room out of reach and stood
// there; and none could leave over those borders as a 2x2.)
function anchorOk(x, y, size) { return x >= 1 && y >= 1 && x <= 49 - size && y <= 49 - size; }
// Anchors reachable from `from` over standable tiles (exit tiles never part of a 2x2), BFS steps.
function reach(v, from, size = 2, blocked) {
    const dist = new Int16Array(2500).fill(-1);
    if (!from) return dist;
    const ok = (x, y) => anchorOk(x, y, size) && footprint(x, y, size).every(k => standable(v, k) && !(blocked && blocked.has(k)));
    const start = KEY(from.x, from.y);
    dist[start] = 0;
    const queue = [start];
    for (let i = 0; i < queue.length; i++) {
        const [x, y] = XY(queue[i]);
        for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
            const nx = x + dx, ny = y + dy, nk = KEY(nx, ny);
            if ((!dx && !dy) || !anchorOk(nx, ny, size) || dist[nk] !== -1 || !ok(nx, ny)) continue;
            dist[nk] = dist[queue[i]] + 1;
            queue.push(nk);
        }
    }
    return dist;
}

function neighbours(k) {
    const [x, y] = XY(k), out = [];
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        const nx = x + dx, ny = y + dy;
        if ((dx || dy) && nx >= 0 && ny >= 0 && nx < 50 && ny < 50) out.push(KEY(nx, ny));
    }
    return out;
}
// Open ground the quad can reach from the passable sides without breaking anything (1 per tile).
function outside(v, passable = () => true) {
    const out = new Uint8Array(2500), queue = [];
    for (const side of [1, 3, 5, 7]) {
        if (!v.exits[side] || !passable(v.exits[side], side)) continue;
        for (let i = 0; i < 50; i++) {
            const [x, y] = side === 1 ? [i, 0] : side === 5 ? [i, 49] : side === 7 ? [0, i] : [49, i];
            const k = KEY(x, y);
            if (!out[k] && standable(v, k)) { out[k] = 1; queue.push(k); }
        }
    }
    for (let i = 0; i < queue.length; i++) for (const n of neighbours(queue[i])) {
        if (!out[n] && standable(v, n)) { out[n] = 1; queue.push(n); }
    }
    return out;
}

// ---------------------------------------------------------------- siege spots
// Spots to fire on barrier/structure at tile `k` from: anchors whose members are within 3 of it.
// opts: size, damage (map of raw on a member per tile: liveMap or planned), tolerance (per member, or one
// number), dist (reach, or null for planning), members (how many fire: default 4), slots (which footprint
// tiles hold a member, for a squad short of one: an empty tile neither fires nor takes damage).
// Sorted best first: safe ones (every member's tile under its tolerance), the most members in range, the
// least damage, the nearest. opts.close: the most members beside it first (mass attack there does the
// same damage on it and hits what is around it too), for when no defender is there to make that costly.
function spots(v, k, opts = {}) {
    const size = opts.size || 2;
    const [tx, ty] = XY(k);
    const damage = opts.damage || planMap(v);
    const tol = i => Array.isArray(opts.tolerance) ? opts.tolerance[i] : opts.tolerance || Infinity;
    const out = [];
    for (let x = tx - 3 - size + 1; x <= tx + 3; x++) for (let y = ty - 3 - size + 1; y <= ty + 3; y++) {
        if (!anchorOk(x, y, size)) continue;
        const ak = KEY(x, y);
        if (opts.dist && opts.dist[ak] < 0) continue;
        const tiles = footprint(x, y, size);
        if (!tiles.every(t => standable(v, t))) continue;
        let inRange = 0, adjacent = 0, worst = 0, over = 0;
        tiles.forEach((t, i) => {
            if (opts.slots && !opts.slots[i]) return;   // nobody stands there
            const [mx, my] = XY(t);
            const r = range(mx, my, tx, ty);
            if (r <= 3) inRange++;
            if (r <= 1) adjacent++;
            const d = typeof damage === 'function' ? damage(t, i) : damage[t];
            worst = Math.max(worst, d);
            over = Math.max(over, d - tol(i));
        });
        if (!inRange) continue;
        out.push({ x, y, k: ak, inRange, adjacent, worst, safe: over <= 0, dist: opts.dist ? opts.dist[ak] : 0 });
    }
    out.sort((a, b) => (b.safe - a.safe) || (opts.close ? b.adjacent - a.adjacent : 0) || (b.inRange - a.inRange) ||
        (a.worst - b.worst) || (a.dist - b.dist));
    return out;
}
function planMap(v) {
    if (v._plan) return v._plan;
    const out = new Float32Array(2500);
    for (let k = 0; k < 2500; k++) out[k] = planDamage(v, k);
    return (v._plan = out);
}

// ---------------------------------------------------------------- border hops
// A barrier within 3 of an exit tile can be fired on by members hopping over the border: in the room one
// tick (firing, taking its fire alone), back next door the next (healed by the pair waiting there).
// Exit tiles on the sides whose neighbour `passable` allows, within 3 of k, walkable, with a walkable edge
// tile beside them to hop back out over.
function hopTiles(v, k, passable = () => true) {
    const [tx, ty] = XY(k);
    const out = [];
    for (let x = Math.max(0, tx - 3); x <= Math.min(49, tx + 3); x++) for (let y = Math.max(0, ty - 3); y <= Math.min(49, ty + 3); y++) {
        const side = x === 0 ? 7 : x === 49 ? 3 : y === 0 ? 1 : y === 49 ? 5 : 0;
        if (!side || (x === 0 || x === 49) && (y === 0 || y === 49)) continue;
        if (wall(v, KEY(x, y)) || !v.exits[side] || !passable(v.exits[side], side)) continue;
        const along = side === 7 || side === 3 ? [[x, y - 1], [x, y + 1]] : [[x - 1, y], [x + 1, y]];
        // Back out over a neighbouring edge tile (not a corner): stepping onto it crosses the border.
        const back = along.filter(([ax, ay]) => ax >= 0 && ay >= 0 && ax <= 49 && ay <= 49 &&
            !((ax === 0 || ax === 49) && (ay === 0 || ay === 49)) && !wall(v, KEY(ax, ay)));
        if (!back.length) continue;
        out.push({ x, y, k: KEY(x, y), side, back: back.map(([ax, ay]) => KEY(ax, ay)) });
    }
    return out;
}
// Can a member take one volley alone on hop tile `k` and be healed back by the next? b: member body.
function hopSafe(raw, b) {
    if (!b) return false;
    // A split squad: its weaker TOUGH, and only the back pair's healing (twice: as a pair, the waiting pair once).
    const tough = b.back ? Math.min(b.tough, b.back.tough) : b.tough;
    const soak = tough * TOUGH_SOAK;
    const stick = raw <= soak ? raw * T3.tough : tough * 100 + (raw - soak);
    const hits = BODY_PARTS * 100;
    const healed = (b.back ? 2 * b.back.heal : 2 * b.heal + 2 * b.heal) * HEAL_PER_PART;   // itself both ticks, the waiting pair once
    return stick < hits * 0.5 && stick <= healed;
}

// His walls up against the border on that side: no 2x2 has room to stand anywhere along it (shardX E14N47: walls on the second
// row in, one free row before them). Attacked in a line over the border (creep.attackQuad.lineTick).
// rows: how deep the room must go, two tiles wide (2: the 2x2 itself).
function sideTile(side, a, d) { return side === 7 ? [d, a] : side === 3 ? [49 - d, a] : side === 1 ? [a, d] : [a, 49 - d]; }
function cramped(v, side, rows = 2) {
    const cache = v._cramped || (v._cramped = {}), id = side + ' ' + rows;
    if (cache[id] !== undefined) return cache[id];
    let exits = 0;
    for (let a = 1; a <= 47; a++) {
        if (![a, a + 1].some(n => !wall(v, KEY(...sideTile(side, n, 0))))) continue;
        exits++;
        let free = true;
        for (let d = 1; free && d <= rows; d++) free = [a, a + 1].every(n => standable(v, KEY(...sideTile(side, n, d))));
        if (free) return (cache[id] = false);
    }
    return (cache[id] = exits > 0);
}
// Can a member take one volley there, alone, and live to be healed next door? (All four go in: a line's test, not the border
// hop's, which wants a volley healed back by the next.) b: member body.
function lineSafe(raw, b) {
    if (!b) return false;
    // (The squad planned for it brings LINE_TOUGH at least: planNeed.)
    const tough = Math.max(LINE_TOUGH, b.back ? Math.min(b.tough, b.back.tough) : b.tough), soak = tough * TOUGH_SOAK;
    return (raw <= soak ? raw * T3.tough : tough * 100 + (raw - soak)) <= BODY_PARTS * 100 * LINE_TAKES;
}

// ---------------------------------------------------------------- the breach plan
// The way in of least resistance, as a list of barriers to break in order.
//   opts.body          member body (composition): firing rate and tolerance
//   opts.size          2 (a 2x2 gap) or 1 (single file: only once the room has no spawn and no energy)
//   opts.passable(room, side)  may the quad stage in the room across that side
//   opts.prefer        a barrier tile to break first (the WallFlag)
//   opts.extraDamage   tile -> damage added (live defenders already posted: shift elsewhere)
// Goals in order: within 3 of a tower; with no tower, a spawn; then any of its structures. A barrier's
// cost is the ticks to break it: hits / rate, where the rate is the whole quad's damage from a safe
// standing spot within 3, a quarter of it by border hop, and almost nothing with neither. Each step also
// pays for the damage planned where the quad would stand.
function plan(v, opts = {}) {
    const b = opts.body || composition(0);
    const size = opts.size || 2;
    const tol = tolerance(b);
    const dps = damageOf(b);
    const passable = opts.passable || (() => true);
    const extra = opts.extraDamage;
    const damageAt = k => planMap(v)[k] + (extra ? extra[k] || 0 : 0);
    // opts.goal(x, y): only goals there (two fronts: each has its side of the base).
    const ours = opts.goal ? list => list.filter(g => opts.goal(g.x, g.y)) : list => list;
    const goals = [v.towers, v.spawns, toBreak(v)].map(ours).find(list => list.length) || [];
    if (!goals.length) return null;
    // Ticks to break each blocked tile.
    const tileCost = new Float32Array(2500);
    const modes = new Map(), lines = new Set();
    const breakable = k => v.barriers.has(k) || v.blocking.has(k);
    const out = outside(v, passable);
    for (let k = 0; k < 2500; k++) {
        if (wall(v, k) || v.fixed.has(k)) { tileCost[k] = Infinity; continue; }
        if (!breakable(k)) continue;
        // opts.forbid(x, y): a barrier this plan may not break (a fallback breach kept off the ideal one).
        if (opts.forbid && opts.forbid(...XY(k))) { tileCost[k] = Infinity; continue; }
        const hits = (v.barriers.get(k) ? v.barriers.get(k).hits || 0 : 0) + (v.blocking.get(k) ? v.blocking.get(k).hits || 0 : 0);
        const [x, y] = XY(k);
        let rate = dps * UNSAFE_RATE, mode = 'none';
        // The best spot for the quad to stand within 3. A barrier on the front line is fought from ground
        // outside (no barrier under the quad); one further in from ground the breach opens (barriers
        // there assumed broken by then).
        const front = neighbours(k).some(n => out[n]);
        const ok = t => front ? out[t] === 1 : !wall(v, t) && !v.fixed.has(t) && t !== k;
        // (Every anchor in these bounds has a member within 3 of the tile.)
        let best = Infinity;
        for (let ax = x - 3 - size + 1; ax <= x + 3; ax++) for (let ay = y - 3 - size + 1; ay <= y + 3; ay++) {
            if (!anchorOk(ax, ay, size)) continue;
            const tiles = footprint(ax, ay, size);
            if (!tiles.every(ok)) continue;
            let worst = 0;
            for (const t of tiles) worst = Math.max(worst, damageAt(t));
            if (worst < best) best = worst;
        }
        if (best <= tol) { rate = dps; mode = 'stand'; }
        else if (hopTiles(v, k, passable).some(h => hopSafe(damageAt(h.k), b))) { rate = dps * HOP_RATE; mode = 'hop'; }
        else if (hits / (dps * LINE_RATE) <= LINE_WORTH && hopTiles(v, k, passable).some(h => cramped(v, h.side) && lineSafe(damageAt(h.k), b))) { rate = dps * LINE_RATE; mode = 'hop'; lines.add(k); }
        if (opts.prefer === k) rate *= 4;
        tileCost[k] = hits / rate;
        modes.set(k, mode);
    }
    // Dijkstra over anchors, from the anchors against a passable side, to any anchor within 3 of a goal.
    const cost = new Float64Array(2500).fill(Infinity);
    const prev = new Int32Array(2500).fill(-1);
    const heap = new Heap();
    const stepCache = new Float64Array(2500).fill(-1);
    const stepCost = (x, y) => {
        const sk = KEY(x, y);
        if (stepCache[sk] >= 0) return stepCache[sk];
        return (stepCache[sk] = rawStep(x, y));
    };
    const rawStep = (x, y) => {
        let c = 1, worst = 0;
        for (const t of footprint(x, y, size)) {
            if (tileCost[t] === Infinity) return Infinity;
            c += tileCost[t] / size;
            worst = Math.max(worst, damageAt(t));
        }
        // opts.shun(x, y): kept away from if there is any other way (the other front, where his defenders are drawn).
        return c + 2 * worst / Math.max(1, tol) + (opts.shun && opts.shun(x, y) ? SHUN : 0);
    };
    const sideOf = (x, y) => x === 1 ? 7 : y === 1 ? 1 : x === 49 - size ? 3 : y === 49 - size ? 5 : 0;
    for (let x = 1; x <= 49 - size; x++) for (let y = 1; y <= 49 - size; y++) {
        const side = sideOf(x, y);
        if (!side || !v.exits[side] || !passable(v.exits[side], side)) continue;
        // The exit tiles in front of the footprint must be open ground to come in over.
        const front = footprint(x, y, size).map(XY).map(([fx, fy]) => side === 7 ? [0, fy] : side === 3 ? [49, fy] : side === 1 ? [fx, 0] : [fx, 49]);
        if (!front.some(([fx, fy]) => !wall(v, KEY(fx, fy)))) continue;
        const c = stepCost(x, y);
        if (c === Infinity) continue;
        const k = KEY(x, y);
        if (c < cost[k]) { cost[k] = c; heap.push(k, c); }
    }
    const goalTile = new Uint8Array(2500), goalAnchor = new Uint8Array(2500);
    for (const g of goals) for (let x = Math.max(0, g.x - 3); x <= Math.min(49, g.x + 3); x++) for (let y = Math.max(0, g.y - 3); y <= Math.min(49, g.y + 3); y++) goalTile[KEY(x, y)] = 1;
    for (let x = 1; x <= 49 - size; x++) for (let y = 1; y <= 49 - size; y++) {
        if (footprint(x, y, size).some(t => goalTile[t])) goalAnchor[KEY(x, y)] = 1;
    }
    let end = -1;
    while (heap.size) {
        const [k, c] = heap.pop();
        if (c > cost[k]) continue;
        if (goalAnchor[k]) { end = k; break; }
        const [x, y] = XY(k);
        for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
            const nx = x + dx, ny = y + dy;
            if ((!dx && !dy) || nx < 1 || ny < 1 || nx > 49 - size || ny > 49 - size) continue;
            const nk = KEY(nx, ny), step = stepCost(nx, ny);
            if (step === Infinity || c + step >= cost[nk]) continue;
            cost[nk] = c + step; prev[nk] = k;
            heap.push(nk, cost[nk]);
        }
    }
    if (end < 0) return null;
    const path = [];
    for (let k = end; k >= 0; k = prev[k]) path.unshift(k);
    const barriers = [], seen = new Set();
    const add = k => { if (!seen.has(k) && breakable(k)) { seen.add(k); barriers.push(k); } };
    for (const a of path) { const [x, y] = XY(a); for (const t of footprint(x, y, size)) add(t); }
    // At the goal: the rampart over the nearest goal structure in range of the end of the path.
    const [ex, ey] = XY(end);
    const goal = goals.slice().sort((g1, g2) => range(ex, ey, g1.x, g1.y) - range(ex, ey, g2.x, g2.y))[0];
    if (goal && goal.ramparted) add(KEY(goal.x, goal.y));
    const [sx, sy] = XY(path[0]);
    return {
        size, side: sideOf(sx, sy), staging: v.exits[sideOf(sx, sy)], entry: path[0], path, goal: goal ? goal.type : null, goalAt: goal ? KEY(goal.x, goal.y) : null,
        barriers: barriers.map(k => { const [x, y] = XY(k); return { x, y, k, mode: modes.get(k) || 'stand', line: lines.has(k), hits: (v.barriers.get(k) || v.blocking.get(k) || {}).hits || 0 }; }),
        ticks: Math.round(cost[end]), tolerance: Math.round(tol),
    };
}
// A second breach, its first barrier more than FALLBACK_APART tiles from the ideal plan's (no barrier within
// that of it broken on the way), that the quad can walk to from the ideal one without leaving the room: from
// the same side, a spot to fire on its first barrier reachable as a 2x2 over open ground outside his walls
// from a spot on the ideal's. Where the squad goes when it is outmatched at the ideal one. null: none.
// E25N31 (2026-12-06): a fallback on the far side sent the quad out and round by another room, and a member
// walked back in alone and was killed. And within FALLBACK_WALK steps of it: E17N43's fallback (36,11) was
// "reachable" from the ideal (25,6) only by a 94-step walk round the room, behind the ridge that splits its
// north side; the quad, outmatched, couldn't walk it, went out and in by the narrow north-east gap, broke
// formation there and was held next door (2026-12-07). A breach too far is passed over for the next one
// (up to FALLBACK_TRIES).
const FALLBACK_APART = 3;
const FALLBACK_WALK = 12;
const FALLBACK_TRIES = 4;
function fallback(v, ideal, opts = {}) {
    const first = ideal && ideal.barriers && ideal.barriers[0];
    if (!first || !ideal.side) return null;
    const pass = opts.passable || (() => true);
    const sameSide = (name, side) => side === ideal.side && pass(name, side);
    const out = outside(v, sameSide);
    const spotsOf = b => spots(v, KEY(b.x, b.y), {}).filter(s => footprint(s.x, s.y, 2).every(t => out[t]));
    const from = spotsOf(first)[0];
    if (!from) return null;
    const dist = reach(v, { x: from.x, y: from.y }, 2);
    const passed = [first];
    for (let i = 0; i < FALLBACK_TRIES; i++) {
        const forbid = (x, y) => passed.some(b => range(x, y, b.x, b.y) <= FALLBACK_APART);
        const p = plan(v, Object.assign({}, opts, { passable: sameSide, forbid }));
        const f = p && p.barriers[0];
        if (!f || p.side !== ideal.side || range(f.x, f.y, first.x, first.y) <= FALLBACK_APART) return null;
        if (spotsOf(f).some(s => dist[KEY(s.x, s.y)] >= 0 && dist[KEY(s.x, s.y)] <= FALLBACK_WALK)) return p;
        passed.push(f);
    }
    return null;
}
// The way in on another side of his base altogether, for a second squad at the same time (system.attackQuads: two fronts): the
// cheapest whose first barrier is at least FRONT_APART tiles from `first` and, seen from the middle of his base, turned
// from it by 120 degrees; 90, then 60 where there is none. { x, y } of its first barrier, or null.
const FRONT_APART = 8;
const SHUN = 50;
const FRONT_TURN = [-0.5, 0, 0.5];           // cosines
function otherSide(v, first, opts = {}) {
    const list = v.structures.filter(s => s.ramparted), of = list.length ? list : v.structures;
    if (!of.length) return null;
    const cx = of.reduce((n, s) => n + s.x, 0) / of.length, cy = of.reduce((n, s) => n + s.y, 0) / of.length;
    const ax = first.x - cx, ay = first.y - cy, al = Math.hypot(ax, ay) || 1, out = outside(v, opts.passable || (() => true));
    for (const most of FRONT_TURN) {
        const near = (x, y) => {
            const bx = x - cx, by = y - cy;
            return range(x, y, first.x, first.y) < FRONT_APART || (ax * bx + ay * by) / (al * (Math.hypot(bx, by) || 1)) > most;
        };
        // (The outer walls and what it goes for; further in, the way is free.)
        const p = plan(v, Object.assign({}, opts, { forbid: (x, y) => near(x, y) && neighbours(KEY(x, y)).some(k => out[k]), goal: (x, y) => !near(x, y) })), b = p && p.barriers[0];
        if (b && !near(b.x, b.y)) return { x: b.x, y: b.y };
    }
    return null;
}
// Two fronts, each by its first wall ([x, y]): which one a tile of his walls belongs to, 0 or 1 (the nearer).
function frontOf(at, x, y) {
    const d = i => Math.hypot(at[i][0] - x, at[i][1] - y);
    return d(1) < d(0) ? 1 : 0;
}
// What the members must hold: the planned damage where the plan's first barriers are fought from, and never less
// than his towers do anywhere on the way in. With the way in open (no barrier left), where the goal is fought from.
// close: dismantlers fight from beside it (creep.attackQuad.choose), nearer his towers than from range 3.
// Counting only the barriers, a plan without any needed 0: E7N12's breach was left open through a safe mode
// (9310284-9330284), and the squads after it came with no TOUGH and 2 HEAL into 900 a tick at the border, 3,180
// at the breach (2026-12-15).
function planNeed(v, p, size = 2, close = false) {
    let need = 0;
    for (const bar of p.barriers.slice(0, 3)) {
        if (bar.mode === 'hop') { if (bar.line) need = Math.max(need, LINE_NEED); continue; }
        const s = spots(v, bar.k, { size, close })[0];
        if (s) need = Math.max(need, s.worst);
    }
    const towers = towerMap(v, true);
    for (const a of p.path) for (const t of footprint(...XY(a), size)) need = Math.max(need, towers[t]);
    if (!p.barriers.length && p.goalAt !== null) {
        const s = spots(v, p.goalAt, { size, close })[0];
        if (s) need = Math.max(need, s.worst);
    }
    return need;
}

// The plan and the body for it, together: the body decides which spots are safe (so the way in), and
// the way in decides what the body must hold. Starting from the guard quad's member (10 TOUGH,
// 8 HEAL: holds 3,869), planned again with the body its spots need, at most twice more.
const REFERENCE_NEED = 3300;
function sameBody(a, b) {
    const key = x => x && [x.tough, x.heal, x.work || 0, x.attack || 0, x.ranged].join(',') + (x.back ? '/' + key(x.back) : '');
    return key(a) === key(b);
}
function prepare(v, opts = {}) {
    const energy = opts.energy || 12900;
    // opts.melee: a dismantler's WORK as ATTACK (arm), so the plan counts what that does to a wall.
    const bodyFor = n => arm(composition(n, energy, opts.kind), !!opts.melee);
    let body = bodyFor(REFERENCE_NEED), p = null, need = 0;
    for (let round = 0; round < 3; round++) {
        const next = plan(v, Object.assign({}, opts, { body }));
        if (!next) break;
        p = next;
        need = planNeed(v, p, opts.size || 2, opts.kind === 'dismantle');
        // opts.roving: what creeps that follow the squad do to it on top, wherever it stands (as much of it as a body
        // holds: the squad itself judges whether to take a fight: combat.skirmish.outlook).
        let fits = bodyFor(need + (opts.roving || 0));
        for (let part = 0.75; opts.roving && part >= 0 && !(fits && fits.feasible); part -= 0.25) fits = bodyFor(need + opts.roving * part);
        if (!fits || sameBody(fits, body)) { body = fits || body; break; }
        body = fits;
    }
    // Never sent on a body that doesn't hold what the plan needs, however it came out of the rounds above.
    if (p && body && tolerance(body) < need) body = Object.assign({}, body, { feasible: false });
    return p ? { plan: p, body, need } : null;
}

// A plain binary heap of [key, priority].
class Heap {
    constructor() { this.items = []; }
    get size() { return this.items.length; }
    push(k, p) {
        const a = this.items; a.push([k, p]);
        for (let i = a.length - 1; i > 0;) { const j = (i - 1) >> 1; if (a[j][1] <= a[i][1]) break; [a[i], a[j]] = [a[j], a[i]]; i = j; }
    }
    pop() {
        const a = this.items, top = a[0], last = a.pop();
        if (a.length) {
            a[0] = last;
            for (let i = 0; ;) {
                const l = 2 * i + 1, r = l + 1; let m = i;
                if (l < a.length && a[l][1] < a[m][1]) m = l;
                if (r < a.length && a[r][1] < a[m][1]) m = r;
                if (m === i) break;
                [a[i], a[m]] = [a[m], a[i]]; i = m;
            }
        }
        return top;
    }
}

module.exports = { sideTile, cramped, lineSafe, range, otherSide, frontOf, FRONT_APART, memberCost, KEY, XY, OFFSETS, build, viewOf, outside, towerMap, postMap, planMap, planDamage, liveMap, nowMap, defenderDamage, tolerance, rebounds, composition,
    parts, bodyCost, damageOf, footprint, anchorOk, standable, reach, spots, hopTiles, hopSafe, plan, fallback, FALLBACK_APART, FALLBACK_WALK, planNeed, prepare, Heap, dismantler, DISMANTLE_PER_PART, DISMANTLERS, memberBody, squadParts, arm, spared, toBreak, SPARED,
    HEAL_PER_PART, RANGED_PER_PART, DEFENDER_CAP, MARGIN, T3, neighbours, behind, heldReach };
