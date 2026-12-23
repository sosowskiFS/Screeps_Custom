// creep.nodeStriker — 25 ATTACK (T3 boosted), 25 MOVE, sent at one terminal node beside an attack order's target
// (system.attackDrain): boosts at home, walks to memory.nodeRoom round the target and every room owned by another player,
// and hits the node until it is gone. Then, or once the strike or the order is over, home to unboost and recycle.
const attack = require('system.attackQuads');
const drain = require('system.attackDrain');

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

function run(creep) {
    if (creep.spawning) return undefined;
    const m = creep.memory, o = attack.order(m.destination);
    const job = o && o.strike && o.strike.rooms[m.nodeRoom];
    if (m.attackRecall || !job || job.done) return require('creep.recall').recall(creep);
    if (creep.room.name === m.homeRoom && !drain.boosted(creep)) return boost(creep);
    const options = { range: 1, routeCallback: drain.routeCallback(m.homeRoom, m.destination) };
    if (creep.room.name !== m.nodeRoom) {
        const seen = o.nodes && o.nodes[m.nodeRoom] && o.nodes[m.nodeRoom].n;
        if (!seen) options.range = 23;
        return creep.travelTo(new RoomPosition(seen ? seen.x : 25, seen ? seen.y : 25, m.nodeRoom), options);
    }
    const node = drain.nodeIn(creep.room);
    if (!node) return drain.down(o, m.nodeRoom);
    if (creep.pos.getRangeTo(node) > 1) return creep.travelTo(node, options);
    return creep.attack(node);
}

module.exports = { run };
