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
//    only through an active node in one of those four, so with all of them down he gets no boosts by terminal from
//    further off. Between squads one creep (BODY) a node is sent, all spawned together (creep.nodeStriker).
//    - Only if all four rooms can be walked to, through neither the target nor any room owned by another player (allies
//      included), and a node is active in one of them. A neighbour owned by another player can't be, by that rule.
//    - T3 attack boost (XUH2O): a node has 2,000,000 hits and repairs 400 a tick, so 25 ATTACK unboosted (750 a tick) take
//      5,700 ticks, more than three lives; boosted (3,000) 770. MOVE isn't boosted: one a part is full speed on plains.
//    - A destroyed node is back after about 5,000 ticks. Then, between squads, they are sent again.
//    - The order's observers look at the four rooms (observeRequest).
//
// On the order: o.nuke (our last launch), o.nodes { room: what was seen there }, o.strike (one under way), o.strikes.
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
const FRESH = 1500;               // ...and plan only on looks this recent
const WALK_AGE = 3000;            // walks are worked out again after this long
const KEEPER_REACH = 5;           // a node this near a lair, source or mineral of a keeper room is guarded
const SPARES = 2;                 // creeps sent for ones lost, a strike
const STRIKE_MAX = 3000;          // a strike not done by then is given up (the first nodes come back after 5,000)
const STRIKE_RETRY = 5000;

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
// Rooms the strikers keep out of, on every route: the target and any owned by somebody else.
function closed(name, home, target) {
    if (name === target) return true;
    const owner = expansion.ownerOf(name);
    return !!owner && owner !== Game.rooms[home].controller.owner.username;
}
function routeCallback(home, target) { return name => (closed(name, home, target) ? Infinity : undefined); }
function nodeIn(room) { return room.find(FIND_STRUCTURES, { filter: s => s.structureType === NODE })[0]; }
function guarded(room, node) {
    if (!room.find(FIND_STRUCTURES, { filter: s => s.structureType === STRUCTURE_KEEPER_LAIR }).length) return false;
    return [].concat(room.find(FIND_SOURCES), room.find(FIND_MINERALS), room.find(FIND_STRUCTURES, { filter: s => s.structureType === STRUCTURE_KEEPER_LAIR }))
        .some(s => s.pos.getRangeTo(node.pos) <= KEEPER_REACH);
}
// Why no striker can do its work there, or null.
function unreachable(o, room, node) {
    const name = room.name;
    if (closed(name, o.home, o.target)) return 'owned by ' + expansion.ownerOf(name);
    if (!require('room.status').open(name)) return 'closed';
    if (node && guarded(room, node)) return 'keepers by its node';
    const spawn = Object.values(Game.spawns).find(s => s.room.name === o.home);
    const route = spawn && (name === o.home ? { [name]: true } :
        require('traveler').Traveler.findRoute(o.home, name, { routeCallback: routeCallback(o.home, o.target) }));
    if (!route) return 'no way there';
    const goal = node ? { pos: node.pos, range: 1 } : { pos: new RoomPosition(25, 25, name), range: 23 };
    return require('system.autoAttack').walk(spawn.pos, goal, route, MAX_WALK) === Infinity ? 'over ' + MAX_WALK + ' ticks away or walled off' : null;
}
// Rooms around in sight now: o.nodes[room] = { t, n: node or null, why: unreachable, or null, w: tick worked out }.
// One walk a tick at most.
function look(o) {
    const nodes = o.nodes || (o.nodes = {});
    let walked = false;
    for (const name of around(o.target)) {
        const room = Game.rooms[name], old = nodes[name];
        if (!room || (old && Game.time - old.t < 50)) continue;
        const node = nodeIn(room);
        const same = old && !closed(name, o.home, o.target) && Game.time - old.w < WALK_AGE && (node ? !!old.n && old.n.id === node.id : !old.n);
        if (!same && walked) continue;
        if (!same) walked = true;
        nodes[name] = { t: Game.time, w: same ? old.w : Game.time, why: same ? old.why : unreachable(o, room, node),
            n: node ? { id: node.id, x: node.pos.x, y: node.pos.y, a: node.isActive() ? 1 : 0 } : null };
    }
}
function hasObserver(name) { return !!(Memory.observerList && Memory.observerList[name] && Memory.observerList[name].length); }
// For system.observers: a room around a draining target this room's observer should look at now, if any.
function observeRequest(home) {
    for (const o of Object.values(attack.orders())) {
        if (!draining(o)) continue;
        for (const name of around(o.target)) {
            const seen = o.nodes && o.nodes[name];
            if (Game.rooms[name] || (seen && Game.time - seen.t < SEE_AGE)) continue;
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

// ---------------------------------------------------------------- the strike
function strikers(o) { return attack.members(o.target).filter(c => c.memory.attackRole === 'nodeStriker'); }
function boosted(c) { return !(c.body || []).some(p => p.type === ATTACK && !p.boost && p.hits !== 0); }
// Rooms of the strike with a node standing and nobody on it.
function open(o) {
    const taken = new Set(strikers(o).map(c => c.memory.nodeRoom));
    return Object.keys(o.strike.rooms).filter(name => {
        const r = o.strike.rooms[name];
        return !r.done && !taken.has(name) && !(Game.time - r.ordered < 2);
    });
}
// The boost still to be applied: strikers to come, and those at home without it. For system.guardBoosts, by boostNeeds.
function boostNeed(o) {
    if (!o.strike) return 0;
    return BOOST_EACH * (open(o).length + strikers(o).filter(c => !boosted(c)).length);
}
function boostStock(o) {
    const boosts = require('system.guardBoosts'), res = BOOST();
    const r = boosts.roomState(o.home);
    // What the guard quads and the next attack squad take of it comes first.
    return boosts.stock(Game.rooms[o.home], res) - ((r && r.guardNeed && r.guardNeed[res]) || 0) - (attack.squadNeed(o)[res] || 0);
}
// Why no strike can start now, or null. (Between squads: none forming, nor one just ordered.)
function held(o) {
    const nodes = o.nodes || {}, names = around(o.target);
    if (names.some(name => !nodes[name] || Game.time - nodes[name].t > FRESH)) return 'looking at the rooms around';
    const shut = names.find(name => nodes[name].why);
    if (shut) return shut + ': ' + nodes[shut].why;
    if (!names.some(name => nodes[name].n && nodes[name].n.a)) return 'all four down';
    if (o.strikeRetry > Game.time) return 'the last strike failed';
    if ((Memory.roomsUnderAttack || []).includes(o.home)) return o.home + ' is under attack';
    if (o.squads.some(q => !q.done)) return 'a squad is forming';
    const need = BOOST_EACH * names.filter(name => nodes[name].n).length;
    if (boostStock(o) < need) return 'short of ' + BOOST();
    return null;
}
function start(o) {
    const rooms = {};
    for (const name of around(o.target)) if (o.nodes[name].n) rooms[name] = {};
    o.strike = { since: Game.time, sent: 0, rooms };
    log(o, 'terminal node strike: one creep each to ' + Object.keys(rooms).join(', '));
}
function finish(o, result, retry) {
    log(o, 'terminal node strike ' + result);
    for (const c of strikers(o)) c.memory.attackRecall = 1;
    if (retry) o.strikeRetry = Game.time + STRIKE_RETRY; else o.strikes = (o.strikes || 0) + 1;
    delete o.strike;
}
function upkeep(o) {
    const s = o.strike, names = Object.keys(s.rooms);
    if (o.phase !== 'assault') return finish(o, 'called off: the assault is over', true);
    if (names.every(name => s.rooms[name].done)) return finish(o, 'done: ' + names.join(', ') + ' down');
    if (Game.time - s.since > STRIKE_MAX) return finish(o, 'given up after ' + STRIKE_MAX + ' ticks', true);
    if (s.sent >= names.length + SPARES && open(o).length) return finish(o, 'given up: ' + s.sent + ' creeps sent', true);
    return undefined;
}
// creep.nodeStriker: the node in this room is gone.
function down(o, name) {
    const r = o.strike && o.strike.rooms[name];
    if (!r || r.done) return;
    r.done = Game.time;
    if (o.nodes && o.nodes[name]) { o.nodes[name].n = null; o.nodes[name].t = Game.time; }
    log(o, 'terminal node in ' + name + ' destroyed');
}
// The next striker to spawn, or null. Under way, a strike goes before the next squad's members, so they leave together;
// the first only once the lab holds the boost for all of them.
function spawnRequest(o, home) {
    if (!o.strike) return null;
    const list = open(o);
    if (!list.length || !labReady(o)) return null;
    return { body: BODY(), name: 'an', order: o, strike: list[0], memory: { priority: 'attackNode', attackRole: 'nodeStriker',
        homeRoom: home, destination: o.target, nodeRoom: list[0] } };
}
function boostLab(home) {
    const r = require('system.guardBoosts').roomState(home);
    const id = r && Object.keys(r.assignments).find(k => r.assignments[k] === BOOST());
    return id ? Game.getObjectById(id) : null;
}
function labReady(o) {
    const lab = boostLab(o.home), n = boostNeed(o) / BOOST_EACH;
    return !!lab && (lab.store[BOOST()] || 0) >= BOOST_EACH * n && (lab.store[RESOURCE_ENERGY] || 0) >= BOOST_ENERGY * n;
}
function spawned(req) {
    const s = req.order.strike;
    s.sent++;
    s.rooms[req.strike].ordered = Game.time;
}
// The home asks the rest of the shard for the boost, as for the squads' (system.attackQuads.supply).
function supply(o) {
    const names = around(o.target);
    if (Game.time % attack.SUPPLY_EVERY || !o.nodes || names.some(name => !o.nodes[name] || o.nodes[name].why)) return;
    const n = names.filter(name => o.nodes[name].n).length;
    if (n && boostStock(o) < BOOST_EACH * n) {
        const res = BOOST();
        require('system.xBoost').gather(Game.rooms[o.home], { [res]: BOOST_EACH * n + (attack.squadNeed(o)[res] || 0) }, new Set(), ' attack on ' + o.target);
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
    if (o.strike) { upkeep(o); return; }
    if (!draining(o)) return;
    launch(o);
    look(o);
    supply(o);
    if (!held(o)) start(o);
}
// For attackQuads(): a line on both, or null.
function describe(o) {
    const lines = [];
    if (o.nuke && o.nuke.lands > Game.time) lines.push('nuke on ' + o.nuke.x + ',' + o.nuke.y + ' lands in ' + (o.nuke.lands - Game.time));
    if (o.strike) lines.push('node strike: ' + Object.keys(o.strike.rooms).map(name => name + (o.strike.rooms[name].done ? ' down' : '')).join(', '));
    else if (draining(o)) lines.push('no node strike: ' + (held(o) || 'starting'));
    return lines.length ? lines.join('; ') : null;
}

module.exports = { run, draining, aim, launch, around, closed, routeCallback, look, nodeIn, observeRequest, held, open, boostNeed, boostLab, boosted, spawnRequest, spawned,
    down, strikers, describe, BODY, BOOST, BOOST_EACH, MAX_WALK, STRIKE_MAX, SPARES };
