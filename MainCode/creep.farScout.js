const remoteMining = require('system.remoteMining');
const badRooms = require('system.badRooms');

// 1-MOVE scout for remote-mining intel. It visits each room its home needs looked at
// (unknown/stale intel, or a disabled remote due a safety check), records it on arrival,
// and retires when done. Source flags are placed by system.remoteMining, not by the scout.
const MAX_ROUTE = 12;          // rooms on the way to a target at most
const TICKS_PER_ROOM = 75;     // a 1-MOVE scout crosses a room in 50 ticks or so

var creep_farScout = {

    /** @param {Creep} creep **/
    run: function(creep) {
        if (!creep.memory.targets) {
            creep.memory.targets = remoteMining.scoutTargets(creep.memory.homeRoom);
        }
        const targets = creep.memory.targets;

        // Whatever room we are in is visible now: record it once per visit (covers rooms on the way too).
        const record = Memory.remoteIntel && Memory.remoteIntel[creep.room.name];
        if (!record || Game.time - record.t > 50) {
            remoteMining.recordIntel(creep.room);
        }
        badRooms.record(creep.room);
        while (targets.length && targets[0] === creep.room.name) {
            targets.shift();
        }

        if (!targets.length && creep.memory.badRoomCheck) {
            creep.suicide();
            return;
        }
        if (!targets.length) {
            Memory.scoutedMiningRooms = Memory.scoutedMiningRooms || [];
            if (Memory.scoutedMiningRooms.indexOf(creep.memory.homeRoom) === -1) {
                Memory.scoutedMiningRooms.push(creep.memory.homeRoom);
            }
            creep.suicide();
            return;
        }

        // Each target: a way there first (a room route; none: skip it), then a time to get there by that
        // route (TICKS_PER_ROOM a room). A target the path search cannot finish gives a partial path that
        // ends at the nearest wall, never ERR_NO_PATH: shardX E32N45's scout stood at its north wall,
        // re-planning every tick, for a room 7 rooms round.
        if (creep.memory.goal !== targets[0]) {
            const rooms = remoteMining.routeLength(creep.room.name, targets[0]);
            if (!(rooms <= MAX_ROUTE)) {
                targets.shift();
                delete creep.memory.goal;
                return;
            }
            creep.memory.goal = targets[0];
            creep.memory.goalBy = Game.time + TICKS_PER_ROOM * (rooms + 1);
        }
        if (Game.time > creep.memory.goalBy) {
            targets.shift();
            delete creep.memory.goal;
            return;
        }
        const result = creep.travelTo(new RoomPosition(25, 25, targets[0]), { range: 20, allowHostile: false, maxOps: 4000 });
        if (result === ERR_NO_PATH) {
            // Unreachable (walled off or blocked): skip it rather than walking in place.
            targets.shift();
            delete creep.memory.goal;
        }
    }
};

module.exports = creep_farScout;
