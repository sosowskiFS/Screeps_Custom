// defense.boostGate — when a room's defenders may use boosts.
//
// Boosts are spent once and gone, and the labs make them slowly. Spent at the first sight of an attacker,
// a room had little left for a siege that lasted, or came back. Now defenders fight unboosted (ranged
// parts, MOVE, and the MOVE-light body that needs XZHO2) until the attack proves serious, once any of:
//   * long: armed hostiles have been about the room for LONG_ATTACK ticks (defense.watch's incident,
//     which lasts through gaps under 300 ticks);
//   * critical: a rampart or wall under fire (combat.intel.barriersUnderFire) is below CRITICAL_HITS, or
//     falls within CRITICAL_TTB ticks at the fire it is taking;
//   * breached: a barrier the enemy was hitting was destroyed (combat.intel.barrierBreachedAt).
// Then the gate stays open until the room is off Memory.roomsUnderAttack (20 quiet ticks), so boosts
// aren't taken back mid-fight. Until then defense.staffing plans with no boost stock (its "hold" mode in
// place of "boost") and asks for no ranged boosts, and the spawner builds no MOVE-light body.
// Memory.settings.boostDefenders = 'always' opens it everywhere (the old policy).
// Memory.boostGate[room] = { t: tick opened, why }.
const combatIntel = require('combat.intel');

const LONG_ATTACK = 1500;      // a creep lifetime: one wave of unboosted defenders held it, and it stays
const CRITICAL_HITS = 100000;
const CRITICAL_TTB = 300;

// Why the room's defenders should boost now, or null.
function reason(room) {
    const watch = Memory.defenseWatch && Memory.defenseWatch[room.name];
    if (watch && Game.time - watch.first >= LONG_ATTACK) return 'attack ' + (Game.time - watch.first) + ' ticks';
    const breached = combatIntel.barrierBreachedAt(room);
    if (breached && (!watch || breached >= watch.first)) return 'breach at ' + breached;
    for (const b of combatIntel.barriersUnderFire(room)) {
        if (b.structure.hits < CRITICAL_HITS || b.ttb < CRITICAL_TTB) {
            return b.structure.structureType + ' at ' + b.structure.pos.x + ',' + b.structure.pos.y + ' ' + b.structure.hits + ' hits (' + Math.round(b.ttb) + ' ticks to fall)';
        }
    }
    return null;
}

let cache = { t: -1, rooms: Object.create(null) };
// May the room's defenders boost? Cached per room per tick.
function open(room) {
    if (!room) return false;
    if (Memory.settings && Memory.settings.boostDefenders === 'always') return true;
    if (cache.t !== Game.time) cache = { t: Game.time, rooms: Object.create(null) };
    if (cache.rooms[room.name] !== undefined) return cache.rooms[room.name];
    const gates = Memory.boostGate || (Memory.boostGate = {});
    const attacked = (Memory.roomsUnderAttack || []).includes(room.name);
    let result = false;
    if (!attacked) {
        delete gates[room.name];
    } else if (gates[room.name]) {
        result = true;
    } else {
        const why = reason(room);
        if (why) {
            gates[room.name] = { t: Game.time, why };
            console.log('[defense] ' + room.name + ': boosts released (' + why + ')');
            result = true;
        }
    }
    if (!Object.keys(gates).length) delete Memory.boostGate;
    return (cache.rooms[room.name] = result);
}

module.exports = { open, reason, LONG_ATTACK, CRITICAL_HITS, CRITICAL_TTB };
