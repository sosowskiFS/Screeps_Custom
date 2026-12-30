// system.attackDrain — what an attack order does about a room that holds by boosting defenders (system.attackQuads):
// squads driven off by them (raids, or dismantlers that gave way) and the progress verdict 'draining' (his walls hold,
// his boosts are being spent). Two things, for as long as that lasts:
//
// 1. Nuke. The home's nuker, once ready, is launched at the spot in his room where it costs him most (aim): spawns,
//    storage and terminal first. What a rampart soaks up is counted off, and so is what nukes already on their way do.
//    It lands NUKE_LAND_TIME (50,000) ticks later and kills every creep in the room, ours too: system.attackQuads keeps
//    ours out from NUKE_CLEAR ticks before any nuke lands (o.nukes).
//
// 2. Terminal nodes. Every room has a neutral terminal node. A room trades past the four rooms sharing a side with it
//    only through an active node in one of those four, so with all of them down he gets no boosts and no energy by
//    terminal from further off. They are taken down once (between squads) and then kept down until the assault ends.
//    - The node's timers (docs.screeps.com/api #StructureTerminalNode): destroyed, it leaves a ruin for 500 ticks; then
//      a new one appears on a random wall tile with 400 hits, repairs 400 a tick and is active only once full, 5,000
//      ticks later. An active one stays active however damaged, until it is destroyed.
//    - Taking a full one down: 2,000,000 hits, so 25 ATTACK unboosted (750 a tick) take 5,700 ticks, more than three
//      lives; boosted (XUH2O, 3,000) 770. MOVE isn't boosted: one a part is full speed on plains.
//    - Keeping it down: a new one is killed as it appears, by the same body unboosted (3,250 energy, no boosts): one
//      creep a room, about every 1,000 ticks. It waits out the ruin there. The next is ordered to arrive as the first
//      node its predecessor doesn't live to destroy appears (covers, wanted), at once for one killed. Only a node left
//      to grow past what an unboosted creep gets through in its life takes a boosted one again.
//    - Only if all four rooms can be walked to, through neither the target nor any room owned by another player (allies
//      included). A neighbour the target's own owner has claimed is closed to us (and he can put it in safe mode), so the
//      nodes behind it are taken instead, its other three sides (ring; up to MAX_RING rooms in all): its own node may then
//      stand. Claimed or lost under way, the strike follows (follow). Shard X E22N51, 2026-12-28. His room is
//      walked through only where there is no other way (E22N52 opens on nothing but E22N51) and it has no towers yet, below
//      level TOWERS (crossable); safe mode stops us attacking there, not walking. One owned by anybody else
//      still means no strike: that would cut off a third party. Under way, a room whose new node can't be
//      got at (walled in, by keepers) gets no more creeps; the other three are held until that node is active.
//    - The order's observers look at those rooms, and at the ones he claimed among them (observeRequest).
//    - His guards: armed creeps seen in one of the rooms at looks POSTED ticks apart (one passing through is gone by then),
//      o.nodes[room].f, and those of the last such look, .p. A creep goes there only with an escort (creep.nodeGuard) made to
//      beat just those (escortFor, design): the cheapest T3 body that does, played out (combat.skirmish.outlook), one creep or,
//      where no single one can (his T3 guards of 26 RANGED_ATTACK and 10 HEAL outheal any), up to MAX_TEAM fighting as one.
//      The escort first, the striker once it is out. Nothing beats them: nobody goes, and no strike starts while such a node
//      is active. As many killed as an escort has creeps: the room is left alone for LOSS_WINDOW ticks, unless another kind
//      would go by now. Rooms without guards get no escort.
//
// On the order: o.nuke (our last launch), o.nodes { room: what was seen there }, o.strike (from the first creep until the
// assault ends or it is given up): { since, held: tick all four were down, lost: [[tick, room]], rooms: { room: { back: tick its
// node was or will be at 0 hits, on: 1 while active, up: 1 while seen standing, ordered } } }; o.strikes: times all were down.
const attack = require('system.attackQuads');
const expansion = require('system.expansion');

const NODE = typeof STRUCTURE_TERMINAL_NODE !== 'undefined' ? STRUCTURE_TERMINAL_NODE : 'terminalNode';
const RETRY = 1000;               // ticks after a launch the game refused
const BODY = () => Array(25).fill(ATTACK).concat(Array(25).fill(MOVE));
const BOOST = () => RESOURCE_CATALYZED_UTRIUM_ACID;
const BOOST_EACH = 750;           // 25 parts x 30
const BOOST_ENERGY = 500;         // 25 parts x 20
const MAX_WALK = 600;             // of a creep's 1,500 ticks: 770 on the node, the rest boosting and to spare
const SEE_AGE = 1000;             // look at a neighbour again after this long...
const GUARD_AGE = 200;            // ...after this long, one his guards are or were in (an escort is made for who is there)
const POSTED = 60;                // seen in the room this long: a guard of it
const GUARD_MEMORY = 3000;        // ticks a room counts as guarded after a guard was last seen there
const FIGHT_TICKS = 80;           // a fight not won by then isn't (combat.skirmish plays that far)
const MAX_TEAM = 3;               // creeps in an escort, every part T3-boosted
const MEND = 4;                   // HEAL at least: it mends the striker too
const HARDER = 1.15;              // their damage taken this much over (as combat.skirmish does)
const QUICK = 25;                 // ticks more than one of them may take over the fight
const SOUND = 0.6;                // the share of its hits the weakest must have left after it
const FRESH = 1500;               // ...and plan only on looks this recent
const WALK_AGE = 3000;            // walks are worked out again after this long
const HITS = 2000000, REPAIR = 400;   // TERMINAL_NODE_HITS, TERMINAL_NODE_REPAIR_PER_TICK
const REACH = 50;                 // ticks from a node's appearing to the creep in the room being beside it
const LEAD = 200;                 // ticks before it has to set out that a creep is ordered: 150 to spawn, and to spare
const KEEPER_REACH = 5;           // a node this near a lair, source or mineral of a keeper room is guarded
const SPARES = 2;                 // creeps sent for ones killed within LOSS_WINDOW ticks, while any of the four is active...
const ROOM_SPARES = 1;            // ...and in each room while all are down (unboosted ones): the others go on being held
const LOSS_WINDOW = 1500;
const TOWERS = 3;                 // the controller level a room can have towers from
const CROSS_COST = 10;            // rooms a striker walks round one of his rather than through it
const MAX_RING = 8;               // nodes to hold at most, with neighbours he owns: two of them
const STRIKE_MAX = 3000;          // given up if any node is active for this long
const STRIKE_RETRY = 5000;
const RESUME = 1500;              // given up with all four still down: taken up again after this long

function draining(o) {
    const pr = o.progress;
    return o.phase === 'assault' && !!pr && pr.inside > 0 && pr.verdict === 'draining' && !!(o.raid || (o.resist && o.resist.n));
}
function log(o, text) { console.log('[attack] ' + o.home + ' -> ' + o.target + ': ' + text); }

// ---------------------------------------------------------------- the nuke
// What losing each costs him. Extensions are cheap and quick to rebuild; his stores hold his boosts.
const WORTH = { spawn: 10, storage: 10, terminal: 10, tower: 5, nuker: 4, factory: 3, powerSpawn: 3, lab: 2, observer: 1, link: 1, extension: 0.5 };
const UNDER = 0.1;                // a structure whose rampart holds counts this much, for the share of the rampart gone
const RAMPART = 0.2;
// Where a nuke costs him most: { x, y, score }, or null with nothing to hit.
function aim(room) {
    const size = 50 * 50, ramparts = new Float64Array(size), stand = {}, coming = new Float64Array(size);
    const dmg = typeof NUKE_DAMAGE === 'object' ? NUKE_DAMAGE : { 0: 10000000, 2: 5000000 };
    const spread = (x, y, f) => {
        for (let dx = -2; dx <= 2; dx++) for (let dy = -2; dy <= 2; dy++) {
            const tx = x + dx, ty = y + dy;
            if (tx >= 0 && ty >= 0 && tx <= 49 && ty <= 49) f(tx * 50 + ty, dx || dy ? dmg[2] : dmg[0]);
        }
    };
    for (const s of room.find(FIND_STRUCTURES)) {
        const k = s.pos.x * 50 + s.pos.y;
        if (s.structureType === STRUCTURE_RAMPART) ramparts[k] += s.hits;
        else if (WORTH[s.structureType]) (stand[k] || (stand[k] = [])).push(s);
    }
    for (const n of room.find(FIND_NUKES)) spread(n.pos.x, n.pos.y, (k, d) => { coming[k] += d; });
    // What `d` damage on tile k costs him.
    const cost = (k, d) => {
        if (d <= 0) return 0;
        const wall = ramparts[k], share = wall ? Math.min(1, d / wall) : 0;
        let n = RAMPART * share;
        for (const s of stand[k] || []) n += d - wall >= s.hits ? WORTH[s.structureType] : UNDER * share * WORTH[s.structureType];
        return n;
    };
    const near = new Float64Array(size), centre = new Float64Array(size);
    for (let k = 0; k < size; k++) {
        if (!ramparts[k] && !stand[k]) continue;
        const already = cost(k, coming[k]);
        near[k] = cost(k, coming[k] + dmg[2]) - already;
        centre[k] = cost(k, coming[k] + dmg[0]) - already;
    }
    let best = null;
    for (let x = 0; x < 50; x++) for (let y = 0; y < 50; y++) {
        let score = 0;
        spread(x, y, k => { score += k === x * 50 + y ? centre[k] : near[k]; });
        if (score > 0 && (!best || score > best.score)) best = { x, y, score };
    }
    return best;
}
function nukerOf(home) {
    const id = Memory.nukerList && (Memory.nukerList[home] || [])[0];
    return id ? Game.getObjectById(id) : null;
}
function launch(o) {
    const room = Game.rooms[o.target];
    if (!room || o.nukeRetry > Game.time) return false;
    if (Game.map.getRoomLinearDistance(o.home, o.target) > (typeof NUKE_RANGE === 'number' ? NUKE_RANGE : 10)) return false;
    const nuker = nukerOf(o.home);
    if (!nuker || nuker.cooldown > 0 || nuker.store.getFreeCapacity(RESOURCE_ENERGY) > 0 || nuker.store.getFreeCapacity(RESOURCE_GHODIUM) > 0) return false;
    const spot = aim(room);
    const result = spot ? nuker.launchNuke(new RoomPosition(spot.x, spot.y, o.target)) : 'nothing to hit';
    if (result !== OK) {
        o.nukeRetry = Game.time + RETRY;
        log(o, 'no nuke launched (' + result + ')');
        return false;
    }
    const lands = Game.time + (typeof NUKE_LAND_TIME === 'number' ? NUKE_LAND_TIME : 50000);
    o.nuke = { at: Game.time, x: spot.x, y: spot.y, lands };
    log(o, 'nuke launched at ' + spot.x + ',' + spot.y + ', lands at ' + lands);
    Game.notify('Nuke launched from ' + o.home + ' to ' + o.target + ' (' + spot.x + ',' + spot.y + '): its defenders hold off the attack');
    return true;
}

// ---------------------------------------------------------------- the four rooms around
function around(target) {
    const p = expansion.parse(target);
    return [[0, -1], [1, 0], [0, 1], [-1, 0]].map(([dx, dy]) => expansion.format(p.x + dx, p.y + dy));
}
// The rooms whose nodes, all down, cut the target off: the four around, those its owner has claimed replaced by the rooms
// behind them. { rooms, inside: the claimed ones }. The four as they are if that takes more than MAX_RING.
function ring(target) {
    const owner = expansion.ownerOf(target), four = around(target), rooms = [], inside = [];
    const queue = four.slice(), met = new Set(queue.concat(target));
    for (let i = 0; i < queue.length && rooms.length <= MAX_RING; i++) {
        if (!owner || expansion.ownerOf(queue[i]) !== owner) { rooms.push(queue[i]); continue; }
        inside.push(queue[i]);
        for (const next of around(queue[i])) if (!met.has(next)) { met.add(next); queue.push(next); }
    }
    return rooms.length > MAX_RING ? { rooms: four, inside: [] } : { rooms, inside };
}
function watched(o) { const r = ring(o.target); return r.rooms.concat(r.inside); }
// Rooms the strikers keep out of, on every route: the target and any owned by somebody else.
function closed(name, home, target) {
    if (name === target) return true;
    const owner = expansion.ownerOf(name);
    return !!owner && owner !== Game.rooms[home].controller.owner.username;
}
// A room the target's owner has claimed beside it, still without towers as last seen.
function crossable(name, target) {
    if (name === target || !expansion.ownerOf(target) || expansion.ownerOf(name) !== expansion.ownerOf(target)) return false;
    const room = Game.rooms[name], o = attack.order(target), n = o && o.nodes && o.nodes[name];
    const level = room ? room.controller.level : n && Game.time - n.t < FRESH ? n.l : undefined;
    return level > 0 && level < TOWERS;
}
function routeCallback(home, target) { return name => (!closed(name, home, target) ? undefined : crossable(name, target) ? CROSS_COST : Infinity); }
function nodeIn(room) { return room.find(FIND_STRUCTURES, { filter: s => s.structureType === NODE })[0]; }
function guarded(room, node) {
    if (!room.find(FIND_STRUCTURES, { filter: s => s.structureType === STRUCTURE_KEEPER_LAIR }).length) return false;
    return [].concat(room.find(FIND_SOURCES), room.find(FIND_MINERALS), room.find(FIND_STRUCTURES, { filter: s => s.structureType === STRUCTURE_KEEPER_LAIR }))
        .some(s => s.pos.getRangeTo(node.pos) <= KEEPER_REACH);
}
// { why: no striker can do its work there } or { d: ticks to walk there from the home's spawn }.
function way(o, room, node) {
    const name = room.name;
    if (closed(name, o.home, o.target)) return { why: 'owned by ' + expansion.ownerOf(name) };
    if (!require('room.status').open(name)) return { why: 'closed' };
    if (node && guarded(room, node)) return { why: 'keepers by its node' };
    const spawn = Object.values(Game.spawns).find(s => s.room.name === o.home);
    const route = spawn && (name === o.home ? { [name]: true } :
        require('traveler').Traveler.findRoute(o.home, name, { routeCallback: routeCallback(o.home, o.target) }));
    if (!route) return { why: 'no way there' };
    const goal = node ? { pos: node.pos, range: 1 } : { pos: new RoomPosition(25, 25, name), range: 23 };
    const d = require('system.autoAttack').walk(spawn.pos, goal, route, MAX_WALK);
    return d === Infinity ? { why: 'over ' + MAX_WALK + ' ticks away or walled off' } : { d };
}
// Rooms around in sight now: o.nodes[room] = { t, n: node or null, back: tick it was or will be at 0 hits, why: out of
// reach (looked at again sooner), or null, d: walk from home, w: tick worked out, l: level of its owner's controller }. One walk a tick at most.
function look(o) {
    const nodes = o.nodes || (o.nodes = {});
    let walked = false;
    for (const name of watched(o)) {
        const room = Game.rooms[name], old = nodes[name];
        if (!room || (old && Game.time - old.t < 50)) continue;
        const node = nodeIn(room);
        const same = old && !closed(name, o.home, o.target) && !/^owned by/.test(old.why) && Game.time - old.w < (old.why ? GUARD_AGE : WALK_AGE) && (node ? !!old.n && old.n.id === node.id : !old.n);
        if (!same && walked) continue;
        if (!same) walked = true;
        const to = same ? old : way(o, room, node);
        nodes[name] = { t: Game.time, w: same ? old.w : Game.time, why: to.why || null, d: to.d, back: backOf(room, node),
            g: require('combat.tactics').armedThreats(room).length ? 1 : 0, f: guardsIn(room, old && old.f), p: old && old.p,
            l: (room.controller && room.controller.owner && room.controller.level) || 0,
            n: node ? { id: node.id, x: node.pos.x, y: node.pos.y, a: node.isActive() ? 1 : 0 } : null };
        lately(nodes[name]);
        if (o.strike && o.strike.rooms[name]) note(o.strike.rooms[name], node, nodes[name].back);
    }
}
// ---------------------------------------------------------------- his guards, and our escorts
// A body as [[type, boost, parts], ...] front to back, and back.
function pack(body) {
    const out = [];
    for (const p of body) {
        const last = out[out.length - 1], b = p.boost || 0;
        if (last && last[0] === p.type && last[1] === b) last[2]++; else out.push([p.type, b, 1]);
    }
    return out;
}
function unpack(list) {
    const body = [];
    for (const [type, boost, n] of list) for (let i = 0; i < n; i++) body.push({ type, boost: boost || undefined, hits: 100 });
    return { body, hits: 100 * body.length, hitsMax: 100 * body.length };
}
// Those that can fight in the room now: { id: { s: first seen, u: the tick it dies of age, b: body } }.
function guardsIn(room, old) {
    const out = {};
    for (const c of require('combat.intel').roomIntel(room).threats) {
        if (c.body) out[c.id] = { s: old && old[c.id] ? old[c.id].s : Game.time, u: Game.time + (c.ticksToLive || 1500), b: pack(c.body) };
    }
    return out;
}
function posted(n) { return Object.values((n && n.f) || {}).filter(g => g.u > Game.time && n.t - g.s >= POSTED).map(g => g.b); }
function lately(n) {
    const now = posted(n);
    if (n.p && Game.time - n.p.t >= GUARD_MEMORY) delete n.p;
    if (now.length) n.p = { t: Game.time, f: now };
}
// Armed creeps there at the last look, a while ago at most, not yet known to stay: looked at again before anybody is sent.
function unsure(n) { return !!n && Game.time - n.t < GUARD_AGE && Object.values(n.f || {}).some(g => g.u > Game.time && n.t - g.s < POSTED); }
function hasGuards(o, name) { const n = o.nodes && o.nodes[name]; return !!(n && n.p && Game.time - n.p.t < GUARD_MEMORY); }
const T3_OF = () => ({ [TOUGH]: RESOURCE_CATALYZED_GHODIUM_ALKALIDE, [RANGED_ATTACK]: RESOURCE_CATALYZED_KEANIUM_ALKALIDE, [MOVE]: RESOURCE_CATALYZED_ZYNTHIUM_ALKALIDE, [HEAL]: RESOURCE_CATALYZED_LEMERGIUM_ALKALIDE });
function escortBody(b) { return require('combat.siege').parts(b); }
function made(b) {
    const t3 = T3_OF(), body = escortBody(b).map(type => ({ type, boost: t3[type], hits: 100 }));
    return { body, hits: 100 * body.length, hitsMax: 100 * body.length };
}
// n of body b against that lot (packed bodies): the fight played out, all their damage on one of ours.
function against(n, b, list) { return require('combat.skirmish').outlook(Array.from({ length: n }, () => made(b)), list.map(unpack), 0, true); }
// The escort made for that lot: { n: creeps, b: body, kind }, or undefined. The fewest creeps, then the fewest compounds, then the
// quickest. Of more than one, each must hold alone against all of them until the others are up: what gets through its TOUGH
// healed by itself.
function design(list, max) {
    const siege = require('combat.siege'), staffing = require('defense.staffing'), intel = require('combat.intel'), foes = list.map(unpack);
    let raw = 0, heal = 0;
    foes.forEach((f, i) => { const s = intel.assess(Object.assign({ id: 'lot' + JSON.stringify(list) + i }, f)); raw += s.ranged + s.melee; heal += (f.heal = s.heal); });
    for (let n = 1; n <= MAX_TEAM; n++) for (let move = 5; move <= 10; move++) {
        let best = null;
        // With each TOUGH the least HEAL that will do: more of it is less RANGED_ATTACK, and slower.
        for (let tough = 0; tough <= 14; tough += 2) for (let h = MEND; h <= 20; h++) {
            const b = { tough, ranged: 4 * move - tough - h, move, heal: h }, dealt = 40 * n * b.ranged;
            // Never through their healing, on any at first or on each in the end: no fight to play.
            if (b.ranged < 4 || !foes.some(f => staffing.effectiveDamage(f, dealt) > heal) || foes.some(f => staffing.effectiveDamage(f, dealt) <= f.heal)) break;
            if (siege.bodyCost(b) > max || (n > 1 && staffing.effectiveDamage(made(b), raw * HARDER) > 48 * h)) continue;
            const r = against(n, b, list);
            if (r.verdict !== 'win' || r.ticks >= (n > 1 ? QUICK : FIGHT_TICKS) || r.left < SOUND) continue;
            if (!best || r.ticks < best.ticks || (r.ticks === best.ticks && r.left > best.left)) best = { ticks: r.ticks, left: r.left, b };
            break;
        }
        if (best) return { n, b: best.b, kind: n + 'x' + [best.b.tough, best.b.ranged, best.b.move, best.b.heal].join('/') };
    }
    return undefined;
}
// The escort for a guarded room, for the guards last seen there. Worked out again only for others.
const chosen = Object.create(null);
function escortFor(o, name) {
    const max = Game.rooms[o.home].energyCapacityAvailable, list = o.nodes[name].p.f, key = max + JSON.stringify(list);
    if (!(key in chosen)) {
        if (Object.keys(chosen).length > 50) for (const k in chosen) delete chosen[k];
        chosen[key] = design(list, max) || null;
    }
    return chosen[key] || undefined;
}
function escorts(o) { return attack.members(o.target).filter(c => c.memory.attackRole === 'nodeGuard' && !c.memory.attackRecall); }
// Those of a room that live long enough for it.
function onHand(o, name) { return escorts(o).filter(c => c.memory.nodeRoom === name && (c.pending || c.spawning || (c.ticksToLive || 1500) > LEAD + walkTo(o, name))); }
// Do they do for the guards there: as many of the kind made for them, or any that beat them together.
function escorted(o, name) {
    const list = onHand(o, name), want = list.length && escortFor(o, name);
    if (!want) return false;
    if (list.filter(c => c.memory.kind === want.kind).length >= want.n) return true;
    const bodies = list.filter(c => c.body && c.body.length && c.body[0].type);
    return bodies.length === list.length && require('combat.skirmish').outlook(bodies.map(c => made(count(c.body))), o.nodes[name].p.f.map(unpack), 0, true).verdict === 'win';
}
function count(body) {
    const n = type => body.filter(p => p.type === type).length;
    return { tough: n(TOUGH), ranged: n(RANGED_ATTACK), move: n(MOVE), heal: n(HEAL) };
}
// Escort creeps to order now: [{ name: room, b, n, kind, team }]. team: those that go together (creep.nodeGuard).
function wantedEscorts(o, rooms) {
    const out = [];
    for (const name of Object.keys(rooms)) {
        if (!hasGuards(o, name) || Game.time - rooms[name].escort < 2 || resting(o, name) || o.nodes[name].why || (o.strike && escorted(o, name))) continue;
        const want = escortFor(o, name);
        if (!want) continue;
        const have = o.strike ? onHand(o, name).filter(c => c.memory.kind === want.kind) : [], teams = {};
        for (const c of have) teams[c.memory.team] = (teams[c.memory.team] || 0) + 1;
        const team = Object.keys(teams).find(t => teams[t] < want.n) || Game.time;
        for (let i = have.length; i < want.n; i++) out.push({ name, b: want.b, n: want.n, kind: want.kind, team: +team });
    }
    return out;
}
// The compounds escorts still take: those to come, and those out unboosted.
function escortNeed(o, rooms) {
    const req = require('system.guardBoosts').requirements, need = {};
    const add = parts => { const n = req(parts); for (const r in n) need[r] = (need[r] || 0) + n[r]; };
    for (const e of wantedEscorts(o, rooms)) add(escortBody(e.b));
    if (o.strike) for (const c of escorts(o)) if (!c.memory.guardBoostDone && c.body) add(c.body);
    return need;
}
// Everything the strike takes of boosts, for system.attackQuads.boostNeeds.
function needs(o) {
    if (!o.strike) return {};
    const need = escortNeed(o, o.strike.rooms), n = boostNeed(o);
    if (n) need[BOOST()] = (need[BOOST()] || 0) + n;
    return need;
}

// The tick the node in this room was at 0 hits, repairing all along; with none, when the next appears.
function backOf(room, node) {
    if (node) return Game.time - Math.floor(node.hits / REPAIR);
    const ruin = room.find(FIND_RUINS).find(r => r.structure && r.structure.structureType === NODE);
    return Game.time + (ruin ? ruin.ticksToDecay : 1);
}
function note(r, node, back) {
    r.back = back;
    r.on = node && node.isActive() ? 1 : 0;
    r.up = node ? 1 : 0;
}
function hasObserver(name) { return !!(Memory.observerList && Memory.observerList[name] && Memory.observerList[name].length); }
// For system.observers: a room around a draining target this room's observer should look at now, if any.
function observeRequest(home) {
    for (const o of Object.values(attack.orders())) {
        if (!draining(o) && !o.strike && !resumable(o)) continue;
        for (const name of watched(o)) {
            const seen = o.nodes && o.nodes[name];
            if (Game.rooms[name] || (seen && Game.time - seen.t < (unsure(seen) ? POSTED : seen.g === 0 && !seen.why && !hasGuards(o, name) ? SEE_AGE : GUARD_AGE))) continue;
            let nearest, best = 11;
            for (const other in Game.rooms) {
                const c = Game.rooms[other].controller;
                if (!c || !c.my || !hasObserver(other)) continue;
                const d = Game.map.getRoomLinearDistance(other, name);
                if (d < best) { best = d; nearest = other; }
            }
            if (nearest === home) return name;
        }
    }
    return undefined;
}

// ---------------------------------------------------------------- the strike, and keeping them down
function strikers(o) { return attack.members(o.target).filter(c => c.memory.attackRole === 'nodeStriker' && !c.memory.attackRecall); }
function boosted(c) { return !(c.body || []).some(p => p.type === ATTACK && !p.boost && p.hits !== 0); }
// Damage a tick, with the parts it has left.
function power(c) {
    let n = 0;
    for (const p of c.body || []) if (p.type === ATTACK && p.hits !== 0) n += p.boost ? 4 * ATTACK_POWER : ATTACK_POWER;
    return n;
}
const PLAIN = () => 25 * ATTACK_POWER;
function hitsAt(r, t) { return Math.max(0, Math.min(HITS, (t - (r.back || 0)) * REPAIR)); }
// The tick this room's node, or the next one, is destroyed by a creep there from tick `at` with that much damage.
function clearBy(r, at, damage, reach) {
    const start = Math.max(at, r.back || 0) + reach, hits = hitsAt(r, start);
    return damage > REPAIR ? start + Math.ceil(hits / (damage - REPAIR)) : Infinity;
}
function walkTo(o, name) { const n = o.nodes && o.nodes[name]; return n && n.d ? n.d : MAX_WALK; }
// Does this creep live to destroy the node standing in its room, or the next to appear?
function covers(o, name, c) {
    if (c.pending || c.spawning) return true;
    const life = c.ticksToLive || 1500, r = o.strike.rooms[name];
    if (c.room.name !== name) return life > walkTo(o, name);
    const n = r.up && o.nodes && o.nodes[name] && o.nodes[name].n;
    const reach = n ? Math.max(0, Math.ceil(1.5 * (c.pos.getRangeTo(new RoomPosition(n.x, n.y, name)) - 1))) : REACH;
    return clearBy(r, Game.time, power(c), reach) <= Game.time + life;
}
// Too many killed in this room lately to send another (all four down), or an escort.
function resting(o, name) {
    const s = o.strike;
    const want = s && (s.lost || []).some(l => l[2]) && hasGuards(o, name) && escortFor(o, name);
    if (want && s.lost.filter(l => l[1] === name && l[2] === want.kind && Game.time - l[0] < LOSS_WINDOW).length >= want.n) return true;
    return !!(s && s.held) && (s.lost || []).filter(l => l[1] === name && !l[2] && Game.time - l[0] < LOSS_WINDOW).length > ROOM_SPARES;
}
// The creeps to order now: [{ name: room, boost }]. One for each room nobody covers, once it would arrive no sooner than
// the node appears; boosted if the node is by then more than an unboosted one gets through in its life.
// To a guarded room only behind an escort (ahead: as if they were all out).
function wanted(o, rooms, ahead = false) {
    const out = [], list = o.strike ? strikers(o) : [];
    for (const name of Object.keys(rooms)) {
        const r = rooms[name], lead = LEAD + walkTo(o, name);
        if (Game.time - r.ordered < 2 || resting(o, name) || (o.nodes && o.nodes[name] && o.nodes[name].why)) continue;
        if (Game.time < (r.back || 0) - lead || list.some(c => c.memory.nodeRoom === name && covers(o, name, c))) continue;
        if (!ahead && unsure(o.nodes && o.nodes[name])) continue;
        if (hasGuards(o, name) && !(ahead ? escortFor(o, name) : escorted(o, name))) continue;
        out.push({ name, boost: clearBy(r, Game.time + lead, PLAIN(), REACH) > Game.time + LEAD + 1450 });
    }
    return out;
}
// The boost still to be applied: strikers to come, and those at home without it. For system.guardBoosts, by boostNeeds.
function boostNeed(o) {
    if (!o.strike) return 0;
    return BOOST_EACH * (wanted(o, o.strike.rooms, true).filter(w => w.boost).length + strikers(o).filter(c => c.memory.nodeBoost && !boosted(c)).length);
}
function boostStock(o, res = BOOST()) {
    const boosts = require('system.guardBoosts');
    const r = boosts.roomState(o.home);
    // What the guard quads and the next attack squad take of it comes first.
    return boosts.stock(Game.rooms[o.home], res) - ((r && r.guardNeed && r.guardNeed[res]) || 0) - (attack.squadNeed(o)[res] || 0);
}
// The rooms as a strike starts on them, from the last looks.
function roomNow(o, name) {
    const n = o.nodes[name];
    return { back: n.back || 0, on: n.n && n.n.a ? 1 : 0, up: n.n ? 1 : 0 };
}
function roomsNow(o) {
    const rooms = {};
    for (const name of ring(o.target).rooms) rooms[name] = roomNow(o, name);
    return rooms;
}
function boostToStart(o) { return BOOST_EACH * wanted(o, roomsNow(o), true).filter(w => w.boost).length; }
// Why no strike can start now, or null. (Between squads: none forming, nor one just ordered.)
function held(o) {
    const nodes = o.nodes || {}, names = ring(o.target).rooms;
    if (names.some(name => !nodes[name] || Game.time - nodes[name].t > FRESH)) return 'looking at the rooms around';
    const shut = names.find(name => nodes[name].why);
    if (shut) return shut + ': ' + nodes[shut].why;
    const lost = names.find(name => hasGuards(o, name) && nodes[name].n && nodes[name].n.a && !escortFor(o, name));
    if (lost) return lost + ': no escort of ours beats his guards there';
    if (o.strikeRetry > Game.time) return 'the last strike failed';
    if ((Memory.roomsUnderAttack || []).includes(o.home)) return o.home + ' is under attack';
    if (o.squads.some(q => !q.done)) return 'a squad is forming';
    if (boostStock(o) < boostToStart(o)) return 'short of ' + BOOST();
    const take = escortNeed(o, roomsNow(o)), out = Object.keys(take).find(r => boostStock(o, r) < take[r]);
    if (out) return 'short of ' + out + ' for the escorts';
    return null;
}
function start(o) {
    o.strike = { since: Game.time, lost: [], rooms: roomsNow(o) };
    log(o, 'terminal node strike: one creep each to ' + Object.keys(o.strike.rooms).join(', '));
}
// All four still down, as last seen, after the strike was given up: the hold is taken up again, whatever the verdict by now.
// shardX E23N51 (2026-12-27): guards in two of the rooms killed five, the two others were given up with them, and with his
// walls coming down (the verdict no longer 'draining') none would have started again before all four were back.
function resumable(o) {
    if (o.phase !== 'assault' || !o.strikes || o.strike || (Memory.roomsUnderAttack || []).includes(o.home) || Game.time < (o.strikeOff || 0) + RESUME) return false;
    const nodes = o.nodes || {};
    return ring(o.target).rooms.every(name => nodes[name] && !nodes[name].why && !(nodes[name].n && nodes[name].n.a) && Game.time - nodes[name].back < HITS / REPAIR);
}
function giveUp(o, why) {
    log(o, 'terminal node strike ' + why);
    for (const c of strikers(o).concat(escorts(o))) c.memory.attackRecall = 1;
    o.strikeRetry = Game.time + STRIKE_RETRY;
    o.strikeOff = Game.time;
    delete o.strike;
}
// He claimed one of the rooms, or lost one: the strike goes on with the rooms that cut him off now, once all of them have been
// looked at and can be got at. Until then, and if they can't, as it was: over once the node he shut us out of is active.
function follow(o) {
    const s = o.strike, want = ring(o.target).rooms, nodes = o.nodes || {};
    const more = want.filter(name => !s.rooms[name]), less = Object.keys(s.rooms).filter(name => !want.includes(name));
    if (!more.length && !less.length) return;
    if (more.some(name => !nodes[name] || Game.time - nodes[name].t > FRESH || nodes[name].why)) return;
    for (const name of more) s.rooms[name] = roomNow(o, name);
    for (const name of less) delete s.rooms[name];
    for (const c of strikers(o).concat(escorts(o))) if (less.includes(c.memory.nodeRoom)) c.memory.attackRecall = 1;
    s.lost = (s.lost || []).filter(l => !less.includes(l[1]));
    if (more.some(name => s.rooms[name].on)) { delete s.held; s.since = Game.time; }
    log(o, 'terminal node strike: ' + (less.join(', ') || 'none') + ' left, ' + (more.join(', ') || 'none') + ' taken on');
}
function upkeep(o) {
    if (o.phase !== 'assault') return giveUp(o, 'called off: the assault is over');
    follow(o);
    const s = o.strike, names = Object.keys(s.rooms);
    // Out of sight a node grows all the same.
    for (const name of names) if (!s.rooms[name].on && Game.time - (s.rooms[name].back || 0) >= HITS / REPAIR) s.rooms[name].on = 1;
    const active = names.filter(name => s.rooms[name].on);
    const shut = active.find(name => o.nodes && o.nodes[name] && o.nodes[name].why);
    if (shut) return giveUp(o, 'called off: ' + shut + ' is active and out of reach (' + o.nodes[shut].why + ')');
    if (!active.length && !s.held) {
        s.held = Game.time;
        o.strikes = (o.strikes || 0) + 1;
        log(o, 'all ' + names.length + ' terminal nodes down: kept down until the assault ends');
    } else if (active.length && s.held) {
        delete s.held;
        s.since = Game.time;
        log(o, 'terminal node in ' + active.join(', ') + ' active again');
    }
    if (!s.held && Game.time - s.since > STRIKE_MAX) return giveUp(o, 'given up after ' + STRIKE_MAX + ' ticks');
    s.lost = (s.lost || []).filter(l => Game.time - l[0] < LOSS_WINDOW);
    if (s.held ? names.every(name => resting(o, name)) : s.lost.length > SPARES) return giveUp(o, 'given up: ' + s.lost.length + ' creeps killed within ' + LOSS_WINDOW + ' ticks');
    return undefined;
}
// system.attackQuads.countLosses: a striker was killed.
function lost(o, name, room, escort = false) {
    log(o, 'node ' + (escort ? 'escort ' : 'striker ') + name + ' killed' + (room ? ' (' + room + ')' : ''));
    if (o.strike) (o.strike.lost || (o.strike.lost = [])).push(escort ? [Game.time, room, (o.strike.rooms[room] || {}).kind || 1] : [Game.time, room]);
}
// creep.nodeStriker: the node standing in its room...
function seen(o, name, node) {
    const r = o.strike.rooms[name], n = o.nodes && o.nodes[name];
    note(r, node, backOf(Game.rooms[name], node));
    if (n && !(n.n && n.n.id === node.id)) n.t = 0;   // a new one: look works out the way to it
}
// ...or none.
function down(o, name) {
    const r = o.strike && o.strike.rooms[name];
    if (!r) return;
    if (r.on) log(o, 'terminal node in ' + name + ' destroyed');
    note(r, null, backOf(Game.rooms[name], null));
    if (o.nodes && o.nodes[name]) { o.nodes[name].n = null; o.nodes[name].back = r.back; o.nodes[name].t = Game.time; o.nodes[name].w = 0; }
}
// The next striker to spawn, or null. They go before the next squad's members; boosted ones only once the lab holds the
// boost for all of them, so the first leave together.
function spawnRequest(o, home) {
    if (!o.strike) return null;
    // An escort once every compound it takes is in its lab.
    // (On top of what those out of the spawn have yet to take.)
    const waiting = [].concat(...escorts(o).filter(c => !c.memory.guardBoostDone && c.body).map(c => c.body.map(p => p.type || p)));
    for (const e of wantedEscorts(o, o.strike.rooms)) {
        const body = escortBody(e.b);
        if (require('system.guardBoosts').labsReady(home, body.concat(waiting))) continue;
        return { body, name: 'ag', order: o, strike: e.name, escort: e.kind, memory: { priority: 'attackNodeGuard', attackRole: 'nodeGuard', homeRoom: home, destination: o.target, nodeRoom: e.name, kind: e.kind, team: e.team, of: e.n } };
    }
    const list = wanted(o, o.strike.rooms);
    const next = list.find(w => !w.boost) || (labReady(o) ? list[0] : undefined);
    if (!next) return null;
    const memory = { priority: 'attackNode', attackRole: 'nodeStriker', homeRoom: home, destination: o.target, nodeRoom: next.name };
    if (next.boost) memory.nodeBoost = 1;
    return { body: BODY(), name: 'an', order: o, strike: next.name, memory };
}
function boostLab(home) {
    const r = require('system.guardBoosts').roomState(home);
    const id = r && Object.keys(r.assignments).find(k => r.assignments[k] === BOOST());
    return id ? Game.getObjectById(id) : null;
}
// The boost for all of them, or for as many as a lab holds it for (4 of its 3,000; it is filled again as they take it).
function labReady(o) {
    const lab = boostLab(o.home), n = Math.min(4, boostNeed(o) / BOOST_EACH);
    return !!lab && (lab.store[BOOST()] || 0) >= BOOST_EACH * n && (lab.store[RESOURCE_ENERGY] || 0) >= BOOST_ENERGY * n;
}
function spawned(req) {
    const r = req.order.strike.rooms[req.strike];
    r[req.escort ? 'escort' : 'ordered'] = Game.time;
    if (req.escort) r.kind = req.escort;
}
// The home asks the rest of the shard for the boost, as for the squads' (system.attackQuads.supply).
function supply(o) {
    const names = ring(o.target).rooms;
    if (Game.time % attack.SUPPLY_EVERY || (!o.strike && (!o.nodes || names.some(name => !o.nodes[name] || o.nodes[name].why)))) return;
    const need = o.strike ? needs(o) : escortNeed(o, roomsNow(o)), n = o.strike ? 0 : boostToStart(o);
    if (n) need[BOOST()] = n;
    for (const res in need) {
        if (boostStock(o, res) < need[res]) require('system.xBoost').gather(Game.rooms[o.home], { [res]: need[res] + (attack.squadNeed(o)[res] || 0) }, new Set(), ' attack on ' + o.target);
    }
}

// ---------------------------------------------------------------- every tick
// An error here must not stop the tick (the phases after this one run the towers, spawns and creeps): it is kept in
// Memory.attackDrainError { t, stack } and the order is left alone this tick.
function run() {
    for (const o of Object.values(attack.orders())) {
        try { tick(o); } catch (e) {
            Memory.attackDrainError = { t: Game.time, order: o.target, stack: String((e && e.stack) || e).slice(0, 600) };
            if (Game.time % 100 === 0) console.log('[attack] system.attackDrain: ' + Memory.attackDrainError.stack);
        }
    }
}
function tick(o) {
    if (!Game.rooms[o.home]) return;
    const drains = draining(o);
    if (drains) launch(o);
    const again = !o.strike && resumable(o);
    if (!drains && !o.strike && !again) return;
    look(o);
    if (!o.paused) supply(o);              // paused: its home isn't safe (system.attackQuads.homeTrouble)
    if (o.strike) upkeep(o);
    else if (!o.paused && (again || !held(o))) start(o);
}
// For attackQuads(): a line on both, or null.
function describe(o) {
    const lines = [];
    if (o.nuke && o.nuke.lands > Game.time) lines.push('nuke on ' + o.nuke.x + ',' + o.nuke.y + ' lands in ' + (o.nuke.lands - Game.time));
    if (o.strike) lines.push((o.strike.held ? 'terminal nodes held down since ' + o.strike.held : 'terminal node strike') + ': ' + Object.keys(o.strike.rooms).map(name => {
        const r = o.strike.rooms[name], n = strikers(o).filter(c => c.memory.nodeRoom === name).length;
        return name + (r.on ? ' active' : r.back > Game.time ? ' next in ' + (r.back - Game.time) : ' regrowing, ' + Math.round(100 * hitsAt(r, Game.time) / HITS) + '%') + (hasGuards(o, name) ? ', guarded: ' + (escortFor(o, name) ? escorts(o).filter(c => c.memory.nodeRoom === name).length + ' escorts out, ' + escortFor(o, name).kind + ' wanted' : 'none of ours beats them') : '') + (resting(o, name) ? ', left alone after losses' : '') + ' (' + n + ' there or on the way)';
    }).join(', '));
    else if (draining(o)) lines.push('no node strike: ' + (held(o) || 'starting'));
    return lines.length ? lines.join('; ') : null;
}

module.exports = { FIGHT_TICKS, design, against, hasGuards, escorted, escortFor, wantedEscorts, escortBody, escorts, needs, pack, run, draining, aim, launch, around, closed, routeCallback, ring, look, nodeIn, observeRequest, held, wanted, covers, boostNeed, boostLab, boosted, spawnRequest, spawned,
    seen, down, lost, strikers, describe, BODY, BOOST, BOOST_EACH, MAX_WALK, STRIKE_MAX, SPARES, ROOM_SPARES, HITS, REPAIR };
