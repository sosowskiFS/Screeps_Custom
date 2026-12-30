const mineralBudget = require('system.mineralBudget');

// Cosmetic: idle beside the controller, it signs it once a life when the sign is not ours, or at RCL8
// when ours says something else. Looked at once per creep (memory.signChecked), not every idle tick.
const SIGN = '素早いウサギ 🐇';
function signController(creep) {
    if (creep.memory.signChecked) return false;
    creep.memory.signChecked = 1;
    const controller = creep.room.controller;
    if (!controller || !controller.my || typeof creep.signController !== 'function') return false;
    const sign = controller.sign;
    const mine = sign && creep.owner && sign.username === creep.owner.username;
    if (mine && !(controller.level === 8 && sign.text !== SIGN)) return false;
    return creep.signController(controller, SIGN) === OK;
}

var creep_salvager = {

    /** @param {Creep} creep **/
    run: function(creep) {
        if (creep.ticksToLive <= creep.memory.deathWarn && creep.memory.priority != 'labWorkerNearDeath') {
            creep.memory.priority = 'labWorkerNearDeath';
        }

        if (creep.hits <= 300){
            //Carry = 0
            creep.suicide();
        }

        // Its room attacked: only what it gets at safely (defense.loot), and it stays as long as the attack does.
        const attacked = (Memory.roomsUnderAttack || []).includes(creep.room.name);
        if (attacked) {
            if (typeof creep.repair === 'function' && require('combat.tactics').guardRepairs(creep)) return;   // stepped out of an attacker's reach
            const target = creep.memory.targetId && creep.memory.targetType !== 2 && Game.getObjectById(creep.memory.targetId);
            if (target && !require('defense.loot').safe(creep, target)) {
                creep.memory.targetId = undefined;
                creep.memory.targetType = undefined;
            }
        }

        var newTarget = false;
        var foundObject = findTarget(creep, 0);
        if (foundObject) {
            delete creep.memory.idleSince;
        }
        if (!foundObject && attacked) {
            require('combat.tactics').parkAtHome(creep);
            return;
        }
        if (!foundObject) {
            // Spawned on demand: once there is nothing left to salvage, retire instead of idling
            // (and running every tick) for the rest of its life.
            if (!creep.memory.idleSince) creep.memory.idleSince = Game.time;
            if (Game.time - creep.memory.idleSince >= 100 && !creep.store.getUsedCapacity()) {
                creep.suicide();
                return;
            }
            //Idle
            if (!creep.pos.isNearTo(creep.room.controller)) {
                creep.travelTo(creep.room.controller, {
                    maxRooms: 1,
                    ignoreRoads: true
                });
            } else {
                signController(creep);
                let talkingCreeps = require('traveler').Traveler.talkers(creep)
                if (talkingCreeps.length) {
                    let coords = talkingCreeps[0].saying.split(";");
                    if (coords.length == 2 && creep.pos.x == parseInt(coords[0]) && creep.pos.y == parseInt(coords[1])) {
                        //Standing in the way of a creep
                        let thisDirection = creep.pos.getDirectionTo(talkingCreeps[0].pos);
                        creep.move(thisDirection);
                        creep.say("\uD83D\uDCA6", true);
                    }
                }
            }
            return;
        } else if (foundObject) {
            if (creep.memory.targetType == 0) {
            	if (_.sum(creep.carry) >= creep.carryCapacity) {
            		creep.memory.lastTargetId = creep.memory.targetId;
                    creep.memory.targetId = undefined;
                    creep.memory.targetType = undefined;
                    foundObject = findTarget(creep, _.sum(foundObject.store));
                    newTarget = true;
            	} else if (Object.keys(foundObject.store).length > 1) {
                    if (creep.withdraw(foundObject, Object.keys(foundObject.store)[1]) == ERR_NOT_IN_RANGE) {
                        creep.travelTo(foundObject, {
                            maxRooms: 1
                        });
                    }
                } else {
                    if (_.sum(foundObject.store) <= 0) {
                        creep.memory.lastTargetId = creep.memory.targetId;
                        creep.memory.targetId = undefined;
                        creep.memory.targetType = undefined;
                        foundObject = findTarget(creep, _.sum(foundObject.store));
                        newTarget = true;
                    } else {
                        var withdrawResult = creep.withdraw(foundObject, Object.keys(foundObject.store)[0])
                        if (withdrawResult == ERR_NOT_IN_RANGE) {
                            creep.travelTo(foundObject, {
                                maxRooms: 1
                            });
                        } else if (withdrawResult == OK) {
                            creep.memory.lastTargetId = creep.memory.targetId;
                            creep.memory.targetId = undefined;
                            creep.memory.targetType = undefined;
                            foundObject = findTarget(creep, _.sum(foundObject.store));
                            newTarget = true;
                        }
                    }
                }
            } else if (creep.memory.targetType == 1) {
                var pickupResult = creep.pickup(foundObject);
                if (pickupResult == ERR_NOT_IN_RANGE && !require('room.reach').reachable(foundObject, creep)) {
                    // Nobody can stand next to it (room.reach): give it up.
                    creep.memory.targetId = undefined;
                    creep.memory.targetType = undefined;
                } else if (pickupResult == ERR_NOT_IN_RANGE) {
                    creep.travelTo(foundObject, {
                        maxRooms: 1
                    });
                } else if (pickupResult == OK) {
                    creep.memory.lastTargetId = creep.memory.targetId;
                    creep.memory.targetId = undefined;
                    creep.memory.targetType = undefined;
                    foundObject = findTarget(creep, foundObject.amount);
                    newTarget = true;
                }
            } else if (creep.memory.targetType == 2) {
                if (Object.keys(creep.carry).length > 1) {
                    if (creep.transfer(foundObject, Object.keys(creep.carry)[1]) == ERR_NOT_IN_RANGE) {
                        creep.travelTo(foundObject, {
                            maxRooms: 1
                        });
                    }
                } else {
                    var transferResult = creep.transfer(foundObject, Object.keys(creep.carry)[0]);
                    if (transferResult == ERR_NOT_IN_RANGE) {
                        creep.travelTo(foundObject, {
                            maxRooms: 1
                        });
                    } else if (transferResult == OK) {
                        creep.memory.targetId = undefined;
                        creep.memory.targetType = undefined;
                        foundObject = findTarget(creep, -_.sum(creep.carry));
                        newTarget = true;
                    }
                }
            }
        }
        //travel to new target...or don't if it doesn't exist
        if (newTarget) {
            if (!foundObject) {
                //Idle
                creep.travelTo(creep.room.controller, {
                    maxRooms: 1,
                    ignoreRoads: true
                });
                return;
            } else {
                creep.travelTo(foundObject, {
                    maxRooms: 1
                });
            }
        }
    }
};

function findTarget(creep, amountWithdrawn) {
    var returnObject = undefined;
    if (creep.memory.targetId) {
        returnObject = Game.getObjectById(creep.memory.targetId);
        if (returnObject) {
            if (creep.memory.targetType == 0) {
                if (Object.keys(returnObject.store).length) {
                    return returnObject;
                } else {
                    creep.memory.targetId = undefined;
                    creep.memory.targetType = undefined;
                    returnObject = undefined;
                }
            } else if (creep.memory.targetType == 2 && _.sum(creep.carry) == 0) {
                creep.memory.targetId = undefined;
                creep.memory.targetType = undefined;
                returnObject = undefined;
            } else {
                //Dropped resource wouldn't exist if it expired
                return returnObject;
            }
        }
    }

    const fits = (Memory.roomsUnderAttack || []).includes(creep.room.name) ? o => require('defense.loot').safe(creep, o) : () => true;
    if ((_.sum(creep.carry) + amountWithdrawn) < creep.carryCapacity) {
        if (creep.memory.lastTargetId) {
            returnObject = creep.pos.findClosestByRange(FIND_TOMBSTONES, {
                filter: (thisTombstone) => (_.sum(thisTombstone.store) > 0 && thisTombstone.id != creep.memory.lastTargetId && fits(thisTombstone))
            });
        } else {
            returnObject = creep.pos.findClosestByRange(FIND_TOMBSTONES, {
                filter: (thisTombstone) => (_.sum(thisTombstone.store) > 0 && fits(thisTombstone))
            });
        }
        if (returnObject) {
            creep.memory.targetId = returnObject.id;
            creep.memory.targetType = 0;
            creep.memory.lastTargetId = undefined;
            return returnObject;
        } else {
            if (creep.memory.lastTargetId) {
                returnObject = creep.pos.findClosestByRange(FIND_DROPPED_RESOURCES, {
                    filter: (thisResource) => (thisResource.id != creep.memory.lastTargetId && fits(thisResource) &&
                        !mineralBudget.isDumped(creep.room.name, thisResource.resourceType) && require('room.reach').reachable(thisResource, creep))
                });
            } else {
                // Piles the lab worker dumped on purpose (excess minerals) are left to decay.
                returnObject = creep.pos.findClosestByRange(FIND_DROPPED_RESOURCES, {
                    filter: (thisResource) => fits(thisResource) && !mineralBudget.isDumped(creep.room.name, thisResource.resourceType) && require('room.reach').reachable(thisResource, creep)
                });
            }
            if (returnObject) {
                creep.memory.targetId = returnObject.id;
                creep.memory.targetType = 1;
                creep.memory.lastTargetId = undefined;
                return returnObject;
            }
        }
    }

    creep.memory.lastTargetId = undefined;

    if ((_.sum(creep.carry) + amountWithdrawn > 0 || _.sum(creep.carry) + amountWithdrawn >= creep.carryCapacity || _.sum(creep.carry) >= creep.carryCapacity) && creep.room.storage) {
        // A full storage refused deliveries forever: use the terminal, and when neither has room
        // drop non-energy goods (excess; system.mineralBudget) instead of waiting.
        const carried = _.findKey(creep.carry);
        const amount = carried ? creep.carry[carried] : 0;
        const takes = s => s && s.store.getFreeCapacity(carried) >= Math.min(amount, 1);
        let target = creep.room.storage;
        if (carried && !takes(target)) target = takes(creep.room.terminal) ? creep.room.terminal : null;
        if (!target) {
            if (carried && carried !== RESOURCE_ENERGY) {
                creep.drop(carried);
                mineralBudget.markDumped(creep.room.name, carried);
            }
            return undefined;
        }
        creep.memory.targetId = target.id;
        creep.memory.targetType = 2;
        return target;
    }

    return undefined;
}

module.exports = creep_salvager;
module.exports.signController = signController;
