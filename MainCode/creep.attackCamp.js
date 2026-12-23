// creep.attackCamp — the camp phase of an attack order (system.attackQuads): unboosted campers that hold
// a room whose structures are gone, and the declaimer that runs its controller down.
//
// Camper (combat.bodies.roomGuard: a full-speed ranger with some HEAL), in the target room:
//   - hostiles there: the shared fight (combat.tactics.fight). Beaten (the fight is lost, or under 35%
//     of its hits) it is driven out, and the order ends (system.attackQuads.pushedOut).
//   - else its construction sites: stepped on (a hostile site is destroyed by walking onto it);
//   - else anything of its rebuilt: shot;
//   - else parked: the first camper within 3 of the controller (no upgrading there), the others where his
//     spawns stood (where he would rebuild first), else the room's middle.
// Declaimer (CLAIM/MOVE): to the controller, attackController once the last attack's block is over, then it
// is done (suicide: a CLAIM creep can't attack again within its life). It keeps out of reach of armed hostiles.
// Paths in the target room never cross a rampart (open or not: it can shut behind us).
const attack = require('system.attackQuads');
const siege = require('combat.siege');
const tactics = require('combat.tactics');
const intel = require('combat.intel');

const LOW_HITS = 0.35;
const PARK_RANGE = 3;

function pos(x, y, room) { return new RoomPosition(x, y, room); }
// The target room's tiles no path of ours may cross (combat.siege.standable: every rampart, wall and structure),
// once per tick per room: a list of keys.
function blocked(room) {
    const v = siege.viewOf(room);
    if (v._blockedTiles) return v._blockedTiles;
    const out = [];
    for (let k = 0; k < 2500; k++) if (!siege.standable(v, k)) out.push(k);
    return (v._blockedTiles = out);
}
// Paths through the target room cross no rampart or structure, planned the same way from wherever the creep is:
// Traveler's own matrix there (roads, exit tiles' cost, creeps) with those tiles blocked on top. The rule was
// applied only once inside, on a matrix of its own (roads at plain cost, exits free), so outside the base's
// roads looked cheap and inside they didn't: E17N43's campers and looters, in from the north at 35-38,0, planned
// back out and round to the west, were carried over the border, planned straight back in, and flipped over the
// border every tick for hundreds of ticks (2026-12-09).
function targetCallback(creep) {
    const name = creep.memory.destination, room = name && Game.rooms[name];
    if (!room) return undefined;
    return (roomName, matrix) => {
        if (roomName !== name) return undefined;
        const m = matrix || new PathFinder.CostMatrix();
        for (const k of blocked(room)) { const [x, y] = siege.XY(k); m.set(x, y, 255); }
        return m;
    };
}
function go(creep, target, range) {
    const cb = targetCallback(creep);
    creep.travelTo(target, Object.assign({ range }, cb ? { roomCallback: cb } : {}));
}
function healSelf(creep) {
    if (creep.hits < creep.hitsMax && creep.getActiveBodyparts(HEAL)) creep.heal(creep);
}
function hostiles(room) {
    const white = Memory.whiteList || [];
    return room.find(FIND_HOSTILE_CREEPS).filter(h => !(h.owner && white.includes(h.owner.username)));
}

function camper(creep, o) {
    const target = o.target;
    if (creep.room.name !== target) {
        // On the way: fight only what comes close, then carry on. With the room in sight, straight for where it
        // will park (as inside: making for the room's middle, it came in by a border whose way to its spot led back
        // out, and flipped over it every tick, E17N43 2026-12-09).
        const there = Game.rooms[target];
        const spot = there && parkSpot(creep, o, there);
        if (!tactics.fight(creep, { transit: true })) go(creep, spot || pos(25, 25, target), spot ? PARK_RANGE : 20);
        healSelf(creep);
        return;
    }
    const room = creep.room;
    if (hostiles(room).length) {
        tactics.fight(creep);
        const verdict = intel.roomIntel(room).verdict;
        if (creep.hits < creep.hitsMax * LOW_HITS || (verdict === 'lose' && intel.roomIntel(room).threats.length)) {
            attack.pushedOut(target, creep.name);
        }
        return;
    }
    healSelf(creep);
    const ramparts = new Set(room.find(FIND_STRUCTURES).filter(s => s.structureType === STRUCTURE_RAMPART).map(s => s.pos.x * 50 + s.pos.y));
    // Not one on a tile it can't step onto (a rampart site over his storage: shot once it is built, below).
    const solid = new Set(room.find(FIND_STRUCTURES).filter(s => !['road', 'container', 'rampart'].includes(s.structureType)).map(s => s.pos.x * 50 + s.pos.y));
    const sites = room.find(FIND_HOSTILE_CONSTRUCTION_SITES).filter(s => !ramparts.has(s.pos.x * 50 + s.pos.y) && !solid.has(s.pos.x * 50 + s.pos.y));
    // Each camper takes the site nearest to it; two campers on one site is fine (it's gone either way).
    if (sites.length) { go(creep, creep.pos.findClosestByRange(sites).pos, 0); return; }
    // His storage and terminal are spared (looted: combat.siege.spared), but not a rampart put back over them
    // (the looters can't withdraw under one).
    const mine = room.find(FIND_HOSTILE_STRUCTURES);
    const spare = mine.filter(s => siege.spared(s)).map(s => s.pos.x * 50 + s.pos.y);
    const rebuilt = mine.filter(s => s.structureType !== STRUCTURE_CONTROLLER && s.hits && !siege.spared(s) &&
        (s.structureType === STRUCTURE_RAMPART ? spare.includes(s.pos.x * 50 + s.pos.y) : s.structureType !== STRUCTURE_WALL));
    if (rebuilt.length) {
        const s = creep.pos.findClosestByRange(rebuilt);
        if (creep.pos.getRangeTo(s) > 3) go(creep, s.pos, 3);
        else creep.rangedAttack(s);
        return;
    }
    const spot = parkSpot(creep, o, room);
    if (spot && creep.pos.getRangeTo(spot) > PARK_RANGE) go(creep, spot, PARK_RANGE);
}
function parkSpot(creep, o, room) {
    const others = attack.campers(o).filter(c => c.name && c.name !== creep.name).map(c => c.name).sort();
    const first = others.every(n => n > creep.name);
    if (first && room.controller) return room.controller.pos;
    const core = o.camp && o.camp.core;
    if (core) return pos(core[0], core[1], room.name);
    return pos(25, 25, room.name);
}

function declaimer(creep, o) {
    const target = o.target;
    if (creep.memory.attackDone) { creep.suicide(); return; }
    const threats = creep.room.name === target ? intel.roomIntel(creep.room).threats : [];
    if (threats.some(t => creep.pos.getRangeTo(t) <= 5) && tactics.escape(creep)) return;
    const c = o.intel.controller;
    if (!c) { go(creep, pos(25, 25, target), 20); return; }
    const at = pos(c[0], c[1], target);
    if (creep.room.name !== target || creep.pos.getRangeTo(at) > 1) { go(creep, at, 1); return; }
    const controller = creep.room.controller;
    if (!controller || !controller.owner || controller.safeMode || controller.upgradeBlocked) return;   // wait beside it
    const result = creep.attackController(controller);
    if (result === OK) {
        creep.memory.attackDone = 1;
        attack.attacked(target);
    }
}

// A nuke about to land in the target: out of it, and not in until it has (also creep.attackLooter).
function keepClear(creep, o) {
    if (!attack.nukeSoon(o)) return false;
    // (Off the border tile beyond it too, or the game carries it back in.)
    const { x, y } = creep.pos;
    if (creep.room.name === o.target || x === 0 || y === 0 || x === 49 || y === 49) creep.travelTo(pos(25, 25, creep.memory.homeRoom), { range: 20 });
    return true;
}
function run(creep) {
    const o = attack.order(creep.memory.destination);
    if (!o || creep.memory.attackRecall) return require('creep.recall').recall(creep);
    if (keepClear(creep, o)) return undefined;
    if (creep.memory.attackRole === 'declaimer') return declaimer(creep, o);
    return camper(creep, o);
}

module.exports = { run, camper, declaimer, parkSpot, go, keepClear };
