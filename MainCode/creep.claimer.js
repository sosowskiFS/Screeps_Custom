const expansion = require('system.expansion');

// shardX claimers (claim targets, expansion or flag claims there) and the shardX decoy claimers
// (creep.xBait) sign the controller as they claim it. Once per controller: skipped when it already
// bears this sign from us. Signing is its own intent, so it goes in the same tick as the claim.
const CLAIM_SIGN = 'Automated to be as annoying as possible. Will return in 500 ticks or less!';
function signClaim(creep, c) {
    if (!c || typeof creep.signController !== 'function') return;
    if (c.sign && c.sign.text === CLAIM_SIGN && c.sign.username === creep.owner.username) return;
    if (!creep.pos.isNearTo || !creep.pos.isNearTo(c)) return;
    creep.signController(c, CLAIM_SIGN);
}

// A shardX claim target (system.shardX). Never attacks a room someone else owns: that is reported
// and shard2 picks another room. Another player's reservation is worn down first
// (attackController takes a tick per CLAIM part), then the room is claimed. Anything else that
// stops the claim is reported too; shard2 keeps sending claimers until one succeeds. A whitelisted player's
// reservation is left alone: reported as theirs, so shard2 picks another room.
const friend = name => !!name && (Memory.whiteList || []).includes(name);
function claimX(creep) {
    const shardX = require('system.shardX');
    const room = creep.room, c = room.controller;
    if (c && c.my && creep.memory.claimedAt) {
        // Its claim went through last tick: now the build flag, and its work is done.
        c.pos.createFlag('InitAutoBuild', COLOR_GREEN, COLOR_WHITE);
        creep.suicide();
        return;
    }
    if (!c || c.my) { creep.suicide(); return; }
    if (c.owner) {
        shardX.noteBlock(room.name, { ow: c.owner.username });
        creep.suicide();
        return;
    }
    const reserved = c.reservation && c.reservation.username !== creep.owner.username;
    if (reserved && friend(c.reservation.username)) {
        shardX.noteBlock(room.name, { ow: c.reservation.username });
        creep.suicide();
        return;
    }
    shardX.noteBlock(room.name, reserved ? { rs: c.reservation.username, e: c.reservation.ticksToEnd } : null);
    if (!creep.pos.isNearTo(c)) {
        // Walls or someone's ramparts closing the controller off: broken on the way (creep.breach).
        if (!require('creep.breach').breach(creep, c, 1)) creep.travelTo(c, { range: 1, ignoreRoads: true, offRoad: true });
        return;
    }
    signClaim(creep, c);
    if (reserved) {
        creep.attackController(c);
        return;
    }
    const result = creep.claimController(c);
    if (result !== OK) {
        shardX.noteBlock(room.name, { err: result });
        creep.suicide();
        return;
    }
    // OK only queues the claim: a suicide this tick comes first and the claim is dropped (claimed()).
    creep.memory.claimedAt = Game.time;
}

// The claim queued last tick went through: the build flag, helpers, and the claimer's work is done. A claimer
// used to suicide on the tick claimController answered OK; the suicide is carried out before the claim, so
// the claim never happened while the flags went down and the expansion counted the room as claimed
// (shardSeason E21S23, 2026-12-11: then marked lost and barred for 100,000 ticks).
function claimed(creep, forExpansion) {
    const c = creep.room.controller;
    c.pos.createFlag('InitAutoBuild', COLOR_GREEN, COLOR_WHITE);
    if (forExpansion) expansion.claimed(creep.room.name);
    else creep.room.controller.pos.createFlag(creep.memory.homeRoom + 'SendHelper', COLOR_BLUE, COLOR_WHITE);
    if (Game.flags[creep.memory.homeRoom + 'ClaimThis']) Game.flags[creep.memory.homeRoom + 'ClaimThis'].remove();
    Memory.claimSpawn = false;
    creep.suicide();
}

var creep_claimer = {

    /** @param {Creep} creep **/
    run: function(creep) {
        // Left to a neighbour (system.promised): not claimed, whoever sent it.
        if (require('system.promised').promised(creep.memory.destination)) {
            const flag = Game.flags[creep.memory.homeRoom + 'ClaimThis'];
            if (flag && flag.pos.roomName === creep.memory.destination) flag.remove();
            creep.suicide();
            return;
        }
        /*if (creep.room.name != creep.memory.destination) {
            creep.moveTo(new RoomPosition(34, 47, creep.memory.destination));
        } else {
            if (creep.claimController(creep.room.controller) == ERR_NOT_IN_RANGE) {
                creep.moveTo(creep.room.controller);
            }
        }*/

        if (creep.room.name != creep.memory.destination) {
            // A shardX target held by armed players (seen, or recently marked): wait outside, off the
            // border, as the helpers do, and go in once it clears (system.shardX: one at a time there).
            if (creep.memory.xTarget && Game.shard && Game.shard.name === 'shardX' && require('combat.tactics').unsafeToEnter(creep.memory.destination)) {
                const { x, y } = creep.pos;
                if (x <= 1 || y <= 1 || x >= 48 || y >= 48) creep.travelTo(new RoomPosition(25, 25, creep.room.name), { range: 20, maxRooms: 1 });
                return;
            }
            var thisPortal = undefined;
            if (Game.flags["TakePortal"] && Game.flags["TakePortal"].pos.roomName == creep.pos.roomName) {
                var thisPortal = Game.flags["TakePortal"].pos.look(LOOK_STRUCTURES);
            }
            if (thisPortal && thisPortal.length) {
                if (creep.memory.path.length && creep.memory.path[0] == creep.room.name) {
                    creep.memory.path.splice(0, 1);
                }

                creep.travelTo(Game.flags["TakePortal"], {
                    ignoreRoads: true,
                    offRoad: true
                });
            } else if (creep.memory.path && creep.memory.path.length) {
                if (creep.memory.path[0] == creep.room.name) {
                    creep.memory.path.splice(0, 1);
                }
                creep.travelTo(new RoomPosition(25, 25, creep.memory.path[0]), {
                    ignoreRoads: true,
                    offRoad: true
                });
            } else {
                if (Game.flags["ClaimThis"] && Game.flags["ClaimThis"].pos) {
                    creep.travelTo(Game.flags["ClaimThis"], {
                        ignoreRoads: true,
                        offRoad: true
                    });
                } else {
                    creep.travelTo(new RoomPosition(25, 25, creep.memory.destination), {
                        ignoreRoads: true,
                        offRoad: true
                    });
                }
            }
        } else if (creep.memory.xTarget) {
            claimX(creep);
        } else {
            const forExpansion = !!expansion.job(creep.room.name);
            if (creep.room.controller.my) {
                // Ours: claimed last tick by this claimer (or another): flags and helpers, then done.
                if (creep.memory.claimedAt) claimed(creep, forExpansion);
                else creep.suicide();
            } else if (forExpansion && creep.room.controller.owner != undefined && !creep.room.controller.my) {
                // Someone else got there first: system.expansion abandons the target.
                creep.suicide();
            } else if (creep.room.controller.owner != undefined && friend(creep.room.controller.owner.username)) {
                creep.suicide();   // a whitelisted player's room: never attacked
            } else if (creep.room.controller.owner != undefined) {
                //Here to attack
                const attackResult = creep.attackController(creep.room.controller);
                if (attackResult == ERR_NOT_IN_RANGE) {
                    creep.travelTo(creep.room.controller, {
                        ignoreRoads: true,
                        offRoad: true
                    });
                } else if (attackResult == OK) {
                    if (Game.flags[creep.memory.homeRoom + "ClaimThis"]) {
                        Game.flags[creep.memory.homeRoom + "ClaimThis"].pos.createFlag(creep.memory.homeRoom + "ClaimThis;" + (Game.time + 925).toString());
                        Game.flags[creep.memory.homeRoom + "ClaimThis"].remove();
                    }
                    Memory.claimSpawn = false;
                    creep.suicide();
                }
            } else {
                if (Game.shard && Game.shard.name === 'shardX') signClaim(creep, creep.room.controller);
                const claimResult = creep.claimController(creep.room.controller);
                if (claimResult == ERR_NOT_IN_RANGE) {
                    creep.travelTo(creep.room.controller, {
                        ignoreRoads: true,
                        offRoad: true
                    });
                } else if (claimResult != OK) {
                    if (forExpansion) {
                        expansion.claimFailed(creep.room.name, claimResult);
                        creep.suicide();
                    }
                } else {
                    // Queued: the flags and helpers once it has gone through (next tick, claimed()).
                    creep.memory.claimedAt = Game.time;
                }
            }
        }
    }
};

creep_claimer.claimX = claimX;
creep_claimer.claimed = claimed;
creep_claimer.signClaim = signClaim;
creep_claimer.CLAIM_SIGN = CLAIM_SIGN;
module.exports = creep_claimer;
