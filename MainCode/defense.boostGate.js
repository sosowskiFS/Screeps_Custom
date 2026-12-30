// defense.boostGate — when a room's defenders may use boosts.
//
// Boosts are spent once and gone, and the labs make them slowly. Spent at the first sight of an attacker,
// a room had little left for a siege that lasted, or came back. Now defenders fight unboosted (ranged
// parts, MOVE, and the MOVE-light body that needs XZHO2) until the attack proves serious, once any of:
//   * long: armed hostiles have been about the room for LONG_ATTACK ticks (defense.watch's incident,
//     which lasts through gaps under 300 ticks);
//   * critical: a rampart or wall under fire (combat.intel.barriersUnderFire) is below CRITICAL_HITS, or
//     falls within CRITICAL_TTB ticks at the fire it is taking;
//   * breached: a barrier the enemy was hitting was destroyed (combat.intel.barrierBreachedAt);
//   * a boosted force: the boosted creeps about a barrier under fire could be through it within BREAK_IN ticks, all of them
//     at it with all they have (they take turns, so what it takes now says little). shardX W1N6 (2026-12-28, 9778741): two
//     teams of T3 ATTACK, RANGED_ATTACK and HEAL (8,900 a tick on a 9.1M rampart, 2,880 healing) were held off by one
//     unboosted defender for 400 ticks, the second on its way: without boosts no number of them beats that healing.
// Then the gate stays open until the room is off Memory.roomsUnderAttack (20 quiet ticks), so boosts
// aren't taken back mid-fight. Until then defense.staffing plans with no boost stock (its "hold" mode in
// place of "boost") and asks for no ranged boosts, and the spawner builds no MOVE-light body.
// Memory.settings.boostDefenders = 'always' opens it everywhere (the old policy).
// Memory.boostGate[room] = { t: tick opened, why }.
const combatIntel = require('combat.intel');

const LONG_ATTACK = 1500;      // a creep lifetime: one wave of unboosted defenders held it, and it stays
const CRITICAL_HITS = 100000;
const CRITICAL_TTB = 300;
const BREAK_IN = 1500;         // a creep's life
const ABOUT = 7;               // tiles from the barrier under fire that count as at it

// What the creeps with a boosted weapon near this barrier could do to it a tick.
function boostedForce(room, at) {
    let rate = 0, n = 0;
    for (const t of combatIntel.roomIntel(room).threats || []) {
        if (!t.pos || Math.max(Math.abs(t.pos.x - at.x), Math.abs(t.pos.y - at.y)) > ABOUT) continue;
        if (!(t.body || []).some(p => p.boost && (p.type === ATTACK || p.type === RANGED_ATTACK || p.type === WORK))) continue;
        const s = combatIntel.assess(t);
        rate += s.melee + s.ranged + s.dismantle;
        n++;
    }
    return { rate, n };
}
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
        const force = boostedForce(room, b.structure.pos);
        if (force.rate && b.structure.hits / force.rate < BREAK_IN) {
            return force.n + ' boosted attackers, ' + Math.round(force.rate) + ' a tick between them, by ' + b.structure.structureType + ' at ' + b.structure.pos.x + ',' + b.structure.pos.y +
                ' (through it in ' + Math.round(b.structure.hits / force.rate) + ' ticks)';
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
