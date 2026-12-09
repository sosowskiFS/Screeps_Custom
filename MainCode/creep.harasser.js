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
//  * Against armed hostiles it clearly beats (overpowers: all of them here and just over the border, their
//    healing and towers counted), it fights as a guard does instead: chases the room's focus down and shoots it,
//    and finishes off a fighter it took on even once its weapons are shot off (memory.duel).
//  * Otherwise it kites anything armed that could hit it within a step or two (combat.tactics.escape, the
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

        // Harassing called off on this shard (system.harass.stopped): home and recycled, as below.
        if (require('system.harass').stopped()) creep.memory.abandon = 1;
        if (creep.memory.abandon || (creep.room.name !== creep.memory.destination && Game.time % ROUTE_CHECK === 0 &&
            !reachability.reachable(creep.room.name, creep.memory.destination))) {
            // Every way to the target crosses a claimed room: go home and recycle.
            creep.memory.abandon = 1;
            returnAndRecycle(creep);
            return;
        }

        // A fight it clearly wins comes first, wherever it is: it runs their armed creep down as our guards
        // do (combat.tactics.fight: engage, the room's shared focus, firing and healing as it goes).
        const intel = combatIntel.roomIntel(creep.room);
        const target = overpowers(creep, intel);
        if (target) {
            // A fighter it takes on is finished off (memory.duel), even with its weapons shot off.
            if (fighterBody(target)) creep.memory.duel = target.id;
            combat.fight(creep, { focus: target, commit: true });
            return;
        }
        delete creep.memory.duel;

        // Fire (and heal) at whatever is in reach this tick, wherever it is.
        const inReach = intel.hostiles.filter(h => creep.pos.inRangeTo(h, 3));
        combat.act(creep, creep.room, pickPrey(creep, inReach));

        // Then move: kite first. Fled over a border: wait in the room it hopped to before going back
        // (combat.tactics.hopWait, the multi-room flee civilians use too).
        const fled = combat.escape(creep);
        combat.noteHop(creep, fled);
        if (fled) return;
        if (combat.hopWait(creep, creep.memory.destination)) return;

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

// Can it take on the armed hostiles here and win? Every armed hostile in the room and those just across
// its borders within CHASE_SEEN of it (they join in a tick or two), their healing (on themselves and each
// other) and towers, against our fighters in the room (combat.intel.verdictFor: we must kill them
// decisively faster than they kill us). Not while it is about to die (fight's own retreat line), and only
// with a focus our damage gets through the healing on it. It used to kite every armed creep, even a
// 1 RANGED_ATTACK + 1 HEAL guardian it outguns three to one (shardX E18N44, Kalgen).
//
// The fighter it takes on it keeps after until it dies (duelTarget: memory.duel), even once its weapons are
// shot off: a creep that still has HEAL heals them back. It used to bring Kalgen's guardian down to its
// HEAL, count it unarmed, go for the miner, and turn back when the guardian had healed its RANGED_ATTACK.
// Returns the creep to run down, or null.
const CHASE_SEEN = 6;
const LOW_HEALTH = 0.35;
// Built to fight (any ATTACK, RANGED_ATTACK or HEAL part, working or not: a part shot off can be healed back).
function fighterBody(hostile) {
    return !!hostile.body && hostile.body.some(p => p.type === ATTACK || p.type === RANGED_ATTACK || p.type === HEAL);
}

// The fighter it was finishing off, still alive in this room; memory cleared otherwise.
function duelTarget(creep) {
    const id = creep.memory.duel;
    if (!id) return null;
    const target = Game.getObjectById(id);
    if (target && target.pos && target.pos.roomName === creep.room.name) return target;
    delete creep.memory.duel;
    return null;
}

// Whether it wins is played out tick by tick (combat.intel.simulate): its focus first, against the healing that
// reaches it (healers further off join as they walk up: at range a third, beside it in full), every armed
// hostile's damage on it meanwhile, its front parts (RANGED_ATTACK) going as it is hit, our other fighters here
// alongside. It fights while it can kill the focus before falling to LOW_HEALTH (that line is the margin: it is
// weighed again every tick), then the next focus is weighed afresh. The
// room's totals (verdictFor) turned 'even' as its front parts went and it backed off from a guardian at 600
// hits, which healed up (shardX E18N44, two of Kalgen's guardians).
function overpowers(creep, intel) {
    const duel = duelTarget(creep);
    const armed = intel.threats.filter(t => combatIntel.assess(t).dps > 0);
    if (!armed.length && !duel) return null;
    if (creep.hits < creep.hitsMax * LOW_HEALTH || combat.incomingDamage(creep, intel.threats) >= creep.hits) return null;
    const focus = duel || (armed.length ? combatIntel.focusTarget(creep.room) : null);
    if (!focus || !focus.body) return null;
    // Their side: everyone armed here and those just over the border within CHASE_SEEN, the focus first.
    const foes = [{ t: focus, x: focus.pos.x, y: focus.pos.y }];
    for (const t of intel.threats) if (t !== focus) foes.push({ t, x: t.pos.x, y: t.pos.y });
    for (const v of combat.threatsAround(creep.room.name)) {
        if (v.t.room === creep.room || (v.t.pos && v.t.pos.roomName === creep.room.name)) continue;   // counted already
        if (Math.max(Math.abs(v.x - creep.pos.x), Math.abs(v.y - creep.pos.y)) > CHASE_SEEN) continue;
        foes.push(v);
    }
    const gap = v => Math.max(Math.abs(v.x - focus.pos.x), Math.abs(v.y - focus.pos.y));
    const arrive = foes.map(v => Math.max(0, gap(v) - 1)), near = foes.map(v => Math.max(0, gap(v) - 3));
    let towers = intel.them.dps;
    for (const t of intel.threats) towers -= combatIntel.assess(t).dps;
    const ours = [creep].concat(intel.friends.filter(f => f !== creep && f.body)).map(combatIntel.simFighter);
    const sim = combatIntel.simulate(ours, foes.map(v => combatIntel.simFighter(v.t)),
        { floor: LOW_HEALTH, goal: 'focus', arrive, near, margin: 1, extraDps: Math.max(0, towers) });
    return sim.win ? focus : null;
}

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
creep_harasser.overpowers = overpowers;
creep_harasser.HOP_WAIT = combat.HOP_WAIT;
module.exports = creep_harasser;
