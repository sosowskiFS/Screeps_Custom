const combat = require('combat.tactics');
const combatIntel = require('combat.intel');
const reachability = require('system.reachability');

const ROUTE_CHECK = 25;   // ticks between "can I still get there" checks while travelling

// Harasser (system.harass): sent only to a remote another player took from its home, to raise what
// keeping it costs them. A cheap ranged raider (3 RANGED_ATTACK and a HEAL) that lives to waste their
// time rather than trade blows. Shooting and moving are separate actions, so every tick:
//  * It shoots whatever is within 3, armed or not, its chase target or not (combat.tactics.act: a single
//    shot, or a mass attack when several are close; a heal when it needs one; a melee body strikes the
//    best adjacent one): reservers first, then miners, then haulers carrying energy (pickPrey), else the
//    best target in reach, scouts included.
//  * It kites anything armed that could hit it within a step or two (combat.tactics.escape, the
//    combat.kite planner: their walking speed, its fatigue, open ground over pockets), still firing
//    while it backs off and drawing their guards after it.
//  * Otherwise it closes to range 2 of unarmed prey (CLAIM, then WORK, then loaded haulers; never a
//    scout), around armed hostiles' reach; with only armed
//    creeps there, to range 3 of the nearest, so they come into its fire and it kites back as they come.
var creep_harasser = {

    run: function(creep) {
        if (creep.ticksToLive <= creep.memory.deathWarn && creep.memory.priority != 'harasserNearDeath') {
            creep.memory.priority = 'harasserNearDeath';
        }

        if (creep.memory.abandon || (creep.room.name !== creep.memory.destination && Game.time % ROUTE_CHECK === 0 &&
            !reachability.reachable(creep.room.name, creep.memory.destination))) {
            // Every way to the target crosses a claimed room: go home and recycle.
            creep.memory.abandon = 1;
            returnAndRecycle(creep);
            return;
        }

        // Where it stood last tick (a border hop shows as a room change right after fleeing).
        const prev = creep.memory.lp;
        creep.memory.lp = [creep.pos.x, creep.pos.y, creep.room.name];

        // Fire (and heal) at whatever is in reach this tick, wherever it is.
        const intel = combatIntel.roomIntel(creep.room);
        const inReach = intel.hostiles.filter(h => creep.pos.inRangeTo(h, 3));
        combat.act(creep, creep.room, pickPrey(creep, inReach));

        // Then move: kite first.
        if (combat.escape(creep)) {
            creep.memory.fled = Game.time;
            return;
        }

        // Fled over a border out of its target room: wait there before going back (hopWait).
        if (prev && prev[2] === creep.memory.destination && creep.room.name !== creep.memory.destination &&
            Game.time - (creep.memory.fled || -Infinity) <= HOP_FLED) {
            creep.memory.hop = { t: Game.time, x: prev[0], y: prev[1] };
        }
        if (hopWait(creep)) return;

        if (creep.room.name !== creep.memory.destination) {
            combat.routeAround(creep);
            creep.travelTo(new RoomPosition(25, 25, creep.memory.destination), { range: 20, allowSK: true });
            if (!creep.memory.travelDistance && creep.memory._trav && creep.memory._trav.path) {
                creep.memory.travelDistance = creep.memory._trav.path.length;
                creep.memory.deathWarn = (creep.memory.travelDistance + _.size(creep.body) * 3) + 15;
            }
            return;
        }

        // Closing in never steps back into danger (combat.tactics.safeApproach): with armed hostiles about
        // it holds rather than walk back into their reach.
        const armed = intel.hostiles.filter(h => combatIntel.assess(h).dps > 0);
        const prey = pickPrey(creep, intel.hostiles.filter(h => !armed.includes(h)));
        if (prey) {
            combat.safeApproach(creep, prey, 2);
            return;
        }
        if (armed.length) {
            const nearest = creep.pos.findClosestByRange(armed);
            if (nearest) combat.safeApproach(creep, nearest, 3);
            return;
        }

        // Nobody there: wait by the controller (their reserver comes there).
        const c = creep.room.controller;
        if (creep.pos.x === 0 || creep.pos.x === 49 || creep.pos.y === 0 || creep.pos.y === 49) {
            creep.travelTo(new RoomPosition(25, 25, creep.room.name), { maxRooms: 1, range: 20 });
        } else if (c && creep.pos.getRangeTo(c) > 3) {
            creep.travelTo(c, { maxRooms: 1, range: 3 });
        }
    }
};

// What keeps their remote going, in order: reservers (working CLAIM parts) hold the reservation, miners
// (WORK) make the income, haulers carrying energy move it. Nothing else is worth chasing: it used to
// score by parts and health and spent its time after a scout. A creep in none of these tiers (a scout)
// is still shot when it comes in reach (combat.tactics.act picks among everything within 3).
function preyTier(hostile) {
    const live = type => hostile.body.some(p => p.type === type && p.hits > 0);
    if (live(CLAIM)) return 3;
    if (live(WORK)) return 2;
    if (live(CARRY) && hostile.store && hostile.store.getUsedCapacity && hostile.store.getUsedCapacity() > 0) return 1;
    return 0;
}

// The best prey: highest tier, nearest within it; null when none is worth chasing.
function pickPrey(creep, hostiles) {
    let best = null, bestTier = 0, bestRange = Infinity;
    for (const hostile of hostiles) {
        const tier = preyTier(hostile);
        if (!tier) continue;
        const range = creep.pos.getRangeTo(hostile);
        if (tier > bestTier || (tier === bestTier && range < bestRange)) {
            best = hostile;
            bestTier = tier;
            bestRange = range;
        }
    }
    return best;
}

// Border hop: fleeing over a room's edge loses its chasers, whose logic often stalls on a target that
// left their sight, and a short wait can see them give up and leave. It used to walk straight back in
// (and a creep left on the exit tile is put back over the border by the game itself), so they had it
// in reach again at once. Now, in the room it hopped to: off the edge on the first tick, then it waits
// HOP_WAIT ticks; with sight of the room it left (our other creeps, an observer), until no armed creep
// stands within REENTRY_SAFE of where it crossed, HOP_MAX at most. Kiting still comes first meanwhile
// (combat.tactics.escape counts hostiles in sight across the border). True while it is waiting.
const HOP_FLED = 3;          // ticks between fleeing and the room change for it to count as a hop
const HOP_WAIT = 4;
const HOP_MAX = 60;
const REENTRY_SAFE = 6;
function hopWait(creep) {
    const m = creep.memory;
    if (!m.hop) return false;
    if (creep.room.name === m.destination || Game.time - m.hop.t > HOP_MAX) {
        delete m.hop;
        return false;
    }
    const { x, y } = creep.pos;
    if (x === 0 || y === 0 || x === 49 || y === 49) {
        stepInward(creep);
        return true;
    }
    if (Game.time - m.hop.t < HOP_WAIT) return true;
    const left = Game.rooms[m.destination];
    if (left) {
        const near = combatIntel.roomIntel(left).threats.some(t => combatIntel.assess(t).dps > 0 &&
            Math.max(Math.abs(t.pos.x - m.hop.x), Math.abs(t.pos.y - m.hop.y)) <= REENTRY_SAFE);
        if (near) return true;
    }
    delete m.hop;
    return false;
}
// Off the exit tile, into the room: straight in, else a diagonal in.
function stepInward(creep) {
    const { x, y } = creep.pos;
    const dx = x === 0 ? 1 : x === 49 ? -1 : 0, dy = y === 0 ? 1 : y === 49 ? -1 : 0;
    const terrain = Game.map.getRoomTerrain(creep.room.name);
    const tries = dx && dy ? [[dx, dy], [dx, 0], [0, dy]] : dx ? [[dx, 0], [dx, -1], [dx, 1]] : [[0, dy], [-1, dy], [1, dy]];
    for (const [ox, oy] of tries) {
        const nx = x + ox, ny = y + oy;
        if (nx < 0 || ny < 0 || nx > 49 || ny > 49 || terrain.get(nx, ny) & TERRAIN_MASK_WALL) continue;
        creep.move(creep.pos.getDirectionTo(nx, ny));
        return;
    }
}

function returnAndRecycle(creep) {
    const home = Game.rooms[creep.memory.homeRoom];
    if (!home || creep.room.name !== home.name) {
        if (!combat.fight(creep, { transit: true })) {
            creep.travelTo(new RoomPosition(25, 25, creep.memory.homeRoom), { stuckValue: 2, allowSK: true });
            selfHeal(creep);
        }
        return;
    }
    const spawn = creep.pos.findClosestByRange(FIND_MY_SPAWNS);
    if (!spawn) {
        creep.suicide();
    } else if (spawn.recycleCreep(creep) === ERR_NOT_IN_RANGE) {
        creep.travelTo(spawn);
    }
}

function selfHeal(creep) {
    if (creep.hits < creep.hitsMax && creep.getActiveBodyparts(HEAL) > 0) {
        creep.heal(creep);
    }
}

creep_harasser.pickPrey = pickPrey; // exposed for tests
creep_harasser.hopWait = hopWait;
creep_harasser.HOP_WAIT = HOP_WAIT;
module.exports = creep_harasser;
