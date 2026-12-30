// creep.nodeStriker — 25 ATTACK, 25 MOVE, for the terminal node of one room beside an attack order's target
// (system.attackDrain): walks to memory.nodeRoom round the target and every room owned by another player, destroys the
// node, waits out its ruin there and destroys each new one as it appears, until it dies or the strike or the order is over
// (then home to recycle). Boosted at home first (memory.nodeBoost, T3 attack) if the node has grown too strong without; a
// boosted one that won't live to see the next node goes home to unboost.
//
// His guards. Kalgen sent two or three a room after them (shardX E23N52 and E24N51, 2026-12-27: 19 RANGED_ATTACK, 6 HEAL,
// 25 MOVE, as fast as a striker): one stood by its ruin for 32 ticks while a guard shot it dead, others walked into them
// or went on hitting a node they could not finish. A guard that has one in reach keeps it there, so it goes before that:
//   - combat.tactics.avoidDanger every tick: the kite planner, out over a border and a wait there before it goes back in,
//     its way round their reach.
//   - Driven out, it stays out until there is a node to hit (keepOut), looking in now and then, and goes in clear of where
//     it last saw them (memory.saw): they park where they lost it, and it walked back into them every 20 ticks.
//   - It hits the node whenever it stands beside it, also on the step away.
//   - It stays, or runs in, only for a node it finishes with STAND_HITS of its hits left (finishes).
const attack = require('system.attackQuads');
const drain = require('system.attackDrain');
const combat = require('combat.tactics');
const intel = require('combat.intel');

let labTick = -1, labUsed = false, labHome;
function boost(creep) {
    const lab = drain.boostLab(creep.memory.homeRoom);
    const parts = creep.body.filter(p => p.type === ATTACK && !p.boost).length;
    if (!lab || (lab.store[drain.BOOST()] || 0) < 30 * parts || (lab.store[RESOURCE_ENERGY] || 0) < 20 * parts) {
        require('system.guardBoosts').parkAway(creep);
        return;
    }
    if (creep.pos.getRangeTo(lab) > 1) { creep.travelTo(lab, { range: 1, maxRooms: 1 }); return; }
    // A lab boosts one creep a tick.
    if (labTick !== Game.time || labHome !== creep.memory.homeRoom) { labTick = Game.time; labHome = creep.memory.homeRoom; labUsed = false; }
    if (!labUsed && lab.boostCreep(creep, parts) === OK) labUsed = true;
}

function onExit(x, y) { return x === 0 || y === 0 || x === 49 || y === 49; }
// Off a border tile, which would carry it into the next room, to one beside it (still beside the node, if there is one).
function stepIn(creep, node) {
    if (!onExit(creep.pos.x, creep.pos.y)) return;
    const terrain = Game.map.getRoomTerrain(creep.room.name);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        const x = creep.pos.x + dx, y = creep.pos.y + dy;
        if (x < 1 || y < 1 || x > 48 || y > 48 || terrain.get(x, y) & TERRAIN_MASK_WALL) continue;
        const to = new RoomPosition(x, y, creep.room.name);
        if (node && node.pos.getRangeTo(to) > 1) continue;
        creep.move(creep.pos.getDirectionTo(to));
        return;
    }
}

const STAND_HITS = 0.5;
const STAND_TICKS = 60;       // looked this far ahead
// Does it destroy the node, the walk there counted, with STAND_HITS left, if every armed creep about comes for it at
// once? Its ATTACK parts go first, and the node repairs all the while.
function finishes(creep, node) {
    const body = creep.body.map(p => ({ type: p.type, boost: p.boost, hits: p.hits }));
    const foes = combat.threatsAround(creep.room.name).map(({ t, x, y }) => {
        const s = intel.assess(t), gap = p => Math.max(Math.abs(p.x - x), Math.abs(p.y - y));
        return { s, d: Math.min(gap(creep.pos), gap(node.pos)) };
    });
    const walk = Math.max(0, creep.pos.getRangeTo(node) - 1);
    let left = node.hits, hits = creep.hits;
    for (let t = 0; t < STAND_TICKS; t++) {
        if (t >= walk) left -= body.reduce((n, p) => n + (p.type === ATTACK && p.hits > 0 ? ATTACK_POWER * intel.boostOf(p, 'attack') : 0), 0);
        if (left <= 0) return true;
        left += drain.REPAIR;
        let raw = 0;
        for (const f of foes) raw += (f.d - t <= 3 ? f.s.ranged : 0) + (f.d - t <= 1 ? f.s.melee : 0);
        if ((hits -= raw) < creep.hitsMax * STAND_HITS) return false;
        for (const p of body) { const take = Math.min(p.hits, raw); p.hits -= take; raw -= take; }
    }
    return false;
}

const LOOK_IN = 100;          // ticks out of the node's room before it looks in again, with nothing sure to hit there
const EARLY = 10;             // ticks before the next node appears that it goes in
const CLEAR_OF = 8;           // tiles it keeps from where it last saw a guard
const SAW_FOR = 300;
// In the node's room: where his armed creeps stand, for when it is out of it again.
function watch(creep) {
    const at = combat.armedThreats(creep.room).map(t => t.pos.x * 50 + t.pos.y);
    if (at.length) creep.memory.saw = { t: Game.time, at }; else delete creep.memory.saw;
}
// Out of the node's room with guards in it a moment ago: true while it waits here (off the border, away from where it came
// over it).
function keepOut(creep, job) {
    // Its escort (or an observer) sees the room clear: back in.
    const room = Game.rooms[creep.memory.nodeRoom];
    if (room && !combat.armedThreats(room).length) delete creep.memory.saw;
    const saw = creep.memory.saw;
    if (!saw || Game.time >= (!job.up && job.back > Game.time ? job.back - EARLY : saw.t + LOOK_IN)) return false;
    delete creep.memory._trav;
    if (!combat.hopWait(creep, null)) stepIn(creep);
    return true;
}
function clearOf(saw, room) {
    return (name, matrix) => {
        if (name !== room || !matrix) return matrix;
        for (const k of saw.at) for (let dx = -CLEAR_OF; dx <= CLEAR_OF; dx++) for (let dy = -CLEAR_OF; dy <= CLEAR_OF; dy++) {
            const x = Math.floor(k / 50) + dx, y = k % 50 + dy;
            if (x >= 0 && y >= 0 && x <= 49 && y <= 49) matrix.set(x, y, 255);
        }
        return matrix;
    };
}

function run(creep) {
    if (creep.spawning) return undefined;
    const m = creep.memory, o = attack.order(m.destination);
    const job = o && o.strike && o.strike.rooms[m.nodeRoom];
    m.contest = 1;   // it goes whatever the alert on a room (avoidDanger)
    if (m.attackRecall || !job) return combat.avoidDanger(creep, null) ? undefined : require('creep.recall').recall(creep);
    if (m.nodeBoost && creep.room.name === m.homeRoom && m.nodeRoom !== m.homeRoom && !drain.boosted(creep)) return boost(creep);
    const options = { range: 1, routeCallback: drain.routeCallback(m.homeRoom, m.destination) };
    if (creep.room.name !== m.nodeRoom) {
        if (combat.avoidDanger(creep, m.nodeRoom) || keepOut(creep, job)) return undefined;
        if (m.saw && Game.time - m.saw.t < SAW_FOR) options.roomCallback = clearOf(m.saw, m.nodeRoom);
        const known = o.nodes && o.nodes[m.nodeRoom] && o.nodes[m.nodeRoom].n;
        if (!known) options.range = 23;
        return creep.travelTo(new RoomPosition(known ? known.x : 25, known ? known.y : 25, m.nodeRoom), options);
    }
    watch(creep);
    // The ruin is still there: no new node before it is gone.
    if (!job.up && job.back > Game.time) return combat.avoidDanger(creep, m.nodeRoom) ? undefined : stepIn(creep);
    const node = drain.nodeIn(creep.room);
    if (node) {
        drain.seen(o, m.nodeRoom, node);
        const beside = creep.pos.getRangeTo(node) <= 1, guarded = combat.armedThreats(creep.room).length > 0;
        if (beside) creep.attack(node);
        if (!(guarded && finishes(creep, node)) && combat.avoidDanger(creep, m.nodeRoom)) return undefined;
        if (beside) return stepIn(creep, node);
        return creep.travelTo(node, options);
    }
    drain.down(o, m.nodeRoom);
    const walk = o.nodes && o.nodes[m.nodeRoom] && o.nodes[m.nodeRoom].d;
    if (creep.body.some(p => p.boost) && walk && creep.ticksToLive > walk + 50 && !drain.covers(o, m.nodeRoom, creep)) m.attackRecall = 1;
    return combat.avoidDanger(creep, m.nodeRoom) ? undefined : stepIn(creep);
}

module.exports = { run, finishes };
