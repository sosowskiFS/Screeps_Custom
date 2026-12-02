const speech = require('creep.speech');
const runtimeCache = require('runtime.cache');
const roads = require('system.roads');
const { returnIfEmptied } = require('creep.logistics');
var creep_workV2 = {

    /** @param {Creep} creep **/
    run: function(creep, moveRecalc) {
        // Under attack: repairs only from tiles no attacker can hit (combat.tactics.guardRepairs).
        if (require('combat.tactics').guardRepairs(creep)) return;   // stepped out of an attacker's reach
        // Workers and upgraders: up to the controller or a site only as far as working range (3),
        // and parked (onPoint) on a tick they worked there, so others path round them and can't
        // swap them aside. Two workers in a line to the controller used to swap places every few
        // ticks, the one behind always out of range.
        // Never parked on a choke (room.chokepoints): it steps to a tile still in range instead, so it
        // does not stand in the only way through (shardX E19N44's builder in the way to the south).
        if (WORKING_ROLES.has(creep.memory.priority)) {
            const worked = workTracking(creep);
            this.runRole(creep, moveRecalc);
            const chokes = require('room.chokepoints');
            if (worked.done && worked.target && chokes.stepOff(creep, chokes.inRangeOf(worked.target, 3))) delete creep.memory.onPoint;
            else if (worked.done) creep.memory.onPoint = true;
            else delete creep.memory.onPoint;
            return;
        }
        this.runRole(creep, moveRecalc);
    },

    runRole: function(creep, moveRecalc) {

        if (creep.carry.energy > 0 && creep.memory.priority != 'harvester' && creep.memory.priority != 'harvesterNearDeath') {
            //All creeps check for road under them and repair if needed.
            var someStructure = creep.pos.lookFor(LOOK_STRUCTURES);
            if (someStructure.length && (someStructure[0].hitsMax - someStructure[0].hits >= 600) && someStructure[0].structureType == STRUCTURE_ROAD &&
                roads.isPriority(creep.room.name, creep.pos.x, creep.pos.y)) {
                creep.repair(someStructure[0]);
            }
        }

        switch (creep.memory.priority) {
            case 'harvester':
            case 'harvesterNearDeath':
                if (creep.ticksToLive <= creep.memory.deathWarn && creep.memory.priority != 'harvesterNearDeath') {
                    creep.memory.priority = 'harvesterNearDeath';
                }
                if (bootstrapping(creep)) {
                    bootstrapHarvester(creep);
                    break;
                }
                let mineTarget = undefined;
                let thisUnit = undefined;
                if (offSite(creep)) break;

                if (creep.memory.sourceLocation) {
                    mineTarget = Game.getObjectById(creep.memory.sourceLocation);
                    if (mineTarget) {
                        // At its source it is parked (Traveler.pushBlocker): passing creeps used to
                        // swap it off, and with a few energy carried it then walked home to the
                        // storage (shardSeason W24N8: two small harvesters shuttling 5 energy at a
                        // time, nobody left to build or repair the source container).
                        if (creep.harvest(mineTarget) == ERR_NOT_IN_RANGE) {
                            delete creep.memory.onPoint;
                            creep.travelTo(mineTarget);
                        } else {
                            creep.memory.onPoint = true;
                            // First time at the source: its replacement is timed to the walk it took.
                            if (creep.memory.travel === undefined) noteArrival(creep);
                        }
                    }
                } else {
                    // Fallback: find the closest source if sourceLocation is not set
                    let sources = runtimeCache.find(creep.room, FIND_SOURCES);
                    if (sources.length > 0) {
                        mineTarget = creep.pos.findClosestByPath(sources);
                        if (mineTarget) {
                            creep.memory.sourceLocation = mineTarget.id;
                            if (creep.harvest(mineTarget) == ERR_NOT_IN_RANGE) {
                                creep.travelTo(mineTarget);
                            }
                        }
                    }
                }
                if (creep.memory.storageUnit && (Game.time % 4 == 0 || !creep.memory.onContainer)) {
                    thisUnit = Game.getObjectById(creep.memory.storageUnit);
                }

                if (thisUnit) {
                    if (thisUnit.structureType == STRUCTURE_CONTAINER) {
                        if (thisUnit.hits < thisUnit.hitsMax) {
                            creep.repair(thisUnit);
                        }
                        if (creep.pos.x != thisUnit.pos.x || creep.pos.y != thisUnit.pos.y) {
                            // Another harvester on the container (its replacement arriving early, or
                            // a second one at a small source): mine beside it and hand the load over
                            // instead of pushing at the tile with the overflow dropping to the floor.
                            const holder = creep.pos.inRangeTo(thisUnit, 1) && thisUnit.pos.lookFor(LOOK_CREEPS).some(c => c.id !== creep.id);
                            if (!holder) creep.travelTo(thisUnit);
                            else if (creep.store.getFreeCapacity(RESOURCE_ENERGY) < creep.getActiveBodyparts(WORK) * 2 &&
                                thisUnit.store.getFreeCapacity(RESOURCE_ENERGY) > 0) creep.transfer(thisUnit, RESOURCE_ENERGY);
                        } else {
                            creep.memory.onContainer = true;
                        }
                    } else {
                        //This is a storage Unit
                        if (creep.transfer(thisUnit, RESOURCE_ENERGY) == ERR_NOT_IN_RANGE) {
                            creep.travelTo(thisUnit);
                        } else if (!creep.memory.onContainer) {
                            creep.memory.onContainer = true;
                        }
                    }
                } else if (!creep.memory.storageUnit && mineTarget && creep.pos.inRangeTo(mineTarget, 1)) {
                    let containers = mineTarget.pos.findInRange(FIND_STRUCTURES, 2, {
                        filter: { structureType: STRUCTURE_STORAGE }
                    });
                    if (!containers.length) {
                        containers = mineTarget.pos.findInRange(FIND_STRUCTURES, 2, {
                            filter: { structureType: STRUCTURE_CONTAINER }
                        });
                    }
                    if (containers.length) {
                        if (!creep.pos.isEqualTo(containers[0].pos) && containers[0].structureType == STRUCTURE_CONTAINER) {
                            creep.travelTo(containers[0]);
                        }
                        creep.memory.storageUnit = containers[0].id;
                    } else {
                        if (creep.carry[RESOURCE_ENERGY] >= 36) {
                            let sites = mineTarget.pos.findInRange(FIND_CONSTRUCTION_SITES, 2)
                            if (sites.length) {
                                if (creep.build(sites[0]) == ERR_NOT_IN_RANGE) {
                                    creep.travelTo(sites[0]);
                                }
                            } else if (!sites.length) {
                                //Create new container
                                // Not on a tile the base plan holds for something else (base.builder would
                                // take it down again: E27N39's container stood where its storage goes).
                                if (creep.pos.isNearTo(mineTarget) && !plannedOther(creep.room, creep.pos.x, creep.pos.y)) {
                                    creep.room.createConstructionSite(creep.pos.x, creep.pos.y, STRUCTURE_CONTAINER);
                                } else if (creep.pos.isNearTo(mineTarget)) {
                                    offSite(creep, true);
                                }
                            }
                        }
                    }
                } else if (!creep.memory.storageUnit && creep.store.getFreeCapacity(RESOURCE_ENERGY) === 0 &&
                    !(mineTarget && creep.pos.inRangeTo(mineTarget, 1))) {
                    // Fallback: full, away from its source and with no storage unit: deposit somewhere.
                    let storage = creep.room.storage;
                    if (storage) {
                        if (creep.transfer(storage, RESOURCE_ENERGY) == ERR_NOT_IN_RANGE) {
                            creep.travelTo(storage);
                        }
                    } else {
                        // Find spawn or extension to deposit energy
                        let target = creep.pos.findClosestByPath(FIND_STRUCTURES, {
                            filter: (structure) => {
                                return (structure.structureType == STRUCTURE_EXTENSION ||
                                    structure.structureType == STRUCTURE_SPAWN) && 
                                    structure.energy < structure.energyCapacity;
                            }
                        });
                        if (target) {
                            if (creep.transfer(target, RESOURCE_ENERGY) == ERR_NOT_IN_RANGE) {
                                creep.travelTo(target);
                            }
                        }
                    }
                }
                break;
            case 'supplier':
            case 'supplierNearDeath':
                if (creep.ticksToLive <= creep.memory.deathWarn && creep.memory.priority != 'supplierNearDeath') {
                    creep.memory.priority = 'supplierNearDeath';
                }

                if (!creep.memory.atSpot && Game.flags[creep.room.name + "Supply"] && (creep.pos.x != Game.flags[creep.room.name + "Supply"].pos.x || creep.pos.y != Game.flags[creep.room.name + "Supply"].pos.y)) {
                    creep.travelTo(Game.flags[creep.room.name + "Supply"]);
                } else if (_.sum(creep.carry) == 0) {
                    creep.memory.atSpot = true;
                    //Get from storage (the terminal first when it is in reach and homeEnergy picks it)
                    var storageTarget = supplierSource(creep);
                    if (storageTarget) {
                        if (creep.withdraw(storageTarget, RESOURCE_ENERGY) == ERR_NOT_IN_RANGE) {
                            creep.travelTo(storageTarget);
                        }
                    }
                } else if (Memory.towerNeedEnergy[creep.room.name].length) {
                    var target = Game.getObjectById(Memory.towerNeedEnergy[creep.room.name][0]);
                    if (target) {
                        if (creep.transfer(target, RESOURCE_ENERGY) == ERR_NOT_IN_RANGE) {
                            creep.travelTo(target);
                        }
                    }
                }
                break;
            case 'upgrader':
            case 'upgraderNearDeath':
                if (creep.ticksToLive <= creep.memory.deathWarn && creep.memory.priority != 'upgraderNearDeath') {
                    creep.memory.priority = 'upgraderNearDeath';
                }

                if (_.sum(creep.carry) > 0) {
                    if (creep.upgradeController(creep.room.controller) == ERR_NOT_IN_RANGE) {
                        if (Game.flags[creep.room.name + "Controller"]) {
                            creep.travelTo(Game.flags[creep.room.name + "Controller"], {
                                maxRooms: 1
                            });
                        } else {
                            creep.travelTo(creep.room.controller, {
                                maxRooms: 1
                            });
                        }
                    } else {
                        if (creep.room.controller.sign && creep.room.controller.sign.username != "Montblanc") {
                            creep.travelTo(creep.room.controller, {
                                maxRooms: 1
                            });
                            creep.signController(creep.room.controller, '\u300C\u8F1D\u304F\u732B\u300D(\uFF90\u24DB\u11BD\u24DB\uFF90)\u2727');
                        } else if (!creep.room.controller.sign) {
                            creep.travelTo(creep.room.controller, {
                                maxRooms: 1
                            });
                            creep.signController(creep.room.controller, '\u300C\u8F1D\u304F\u732B\u300D(\uFF90\u24DB\u11BD\u24DB\uFF90)\u2727');
                        }

                        speech.say(creep, Game.time % 2 == 0 ? "\u261D\uD83D\uDE3C" : "\uD83D\uDC4C\uD83D\uDE39", true);
                    }
                } else {
                    // Energy: dropped piles, containers or the storage (findEnergy), like the workers.
                    let source = creep.memory.storageTarget && Game.getObjectById(creep.memory.storageTarget);
                    if (!source || (source.resourceType ? source.amount < 50 : (source.store[RESOURCE_ENERGY] || 0) < 50)) {
                        source = findEnergy(creep, Math.min(creep.carryCapacity, 200));
                        creep.memory.storageTarget = source ? source.id : undefined;
                    }
                    if (source && takeEnergy(creep, source) === OK) delete creep.memory.storageTarget;
                }
                break;
            case 'builder':
            case 'builderNearDeath':
                if (creep.ticksToLive <= creep.memory.deathWarn && creep.memory.priority != 'builderNearDeath') {
                    creep.memory.priority = 'builderNearDeath';
                }

                // Worker (spawn.BuildCreeps, before links): the controller first when its downgrade
                // timer runs low, else build, else upgrade.
                if (_.sum(creep.carry) > 0 && creep.room.controller && creep.room.controller.my &&
                    creep.room.controller.ticksToDowngrade < downgradeFloor(creep.room.controller)) {
                    if (creep.upgradeController(creep.room.controller) == ERR_NOT_IN_RANGE) creep.travelTo(creep.room.controller, { range: 3, maxRooms: 1 });
                } else if (_.sum(creep.carry) > 0) {
                    let needSearch = true;
                    if (creep.memory.structureTarget) {
                        let thisStructure = Game.getObjectById(creep.memory.structureTarget);
                        // A site ranged attackers outside the walls could shoot once built: dropped
                        // while they are here (system.safeMode.buildHeld).
                        if (thisStructure && thisStructure.progressTotal !== undefined &&
                            require('system.safeMode').buildHeld(creep.room, thisStructure.pos, thisStructure.structureType)) {
                            thisStructure = null;
                        }
                        if (thisStructure) {
                            needSearch = false;
                            if (creep.build(thisStructure) == ERR_NOT_IN_RANGE || creep.repair(thisStructure) == ERR_NOT_IN_RANGE) {
                                creep.travelTo(thisStructure);
                            }
                        } else {
                            creep.memory.structureTarget = undefined;
                        }
                    }

                    if (needSearch) {
                        let target = creep.pos.findClosestByRange(FIND_STRUCTURES, {
                            filter: (structure) => structure.structureType == STRUCTURE_RAMPART && structure.hits <= 500
                        });
                        if (target) {
                            creep.memory.structureTarget = target.id;
                            let repairResult = creep.repair(target)
                            if (repairResult == ERR_NOT_IN_RANGE) {
                                creep.travelTo(target);
                            } else if (repairResult == ERR_NO_BODYPART) {
                                creep.suicide();
                            }
                        } else {
                            const safeMode = require('system.safeMode');
                            target = creep.pos.findClosestByRange(FIND_CONSTRUCTION_SITES, {
                                filter: site => !safeMode.buildHeld(creep.room, site.pos, site.structureType)
                            });
                            const held = !target && require('system.maintenance').attackHold(creep.room);
                            const wall = held && Memory.repairTarget && Memory.repairTarget[creep.room.name] && Game.getObjectById(Memory.repairTarget[creep.room.name]);
                            if (target) {
                                creep.memory.structureTarget = target.id;
                                if (creep.build(target) == ERR_NOT_IN_RANGE) {
                                    creep.travelTo(target);
                                } else if (creep.build(target) == ERR_NO_BODYPART) {
                                    creep.suicide();
                                }
                            } else if (held) {
                                // Under attack nothing safe to build: the walls being hit (the room's
                                // repair target), not the controller (maintenance.attackHold).
                                if (wall && wall.hits < wall.hitsMax && creep.repair(wall) == ERR_NOT_IN_RANGE) creep.travelTo(wall, { range: 3, maxRooms: 1 });
                            } else if (creep.upgradeController(creep.room.controller) == ERR_NOT_IN_RANGE) {
                                if (Game.flags[creep.room.name + "Controller"]) {
                                    creep.travelTo(Game.flags[creep.room.name + "Controller"], {
                                        maxRooms: 1
                                    });
                                } else {
                                    creep.travelTo(creep.room.controller, {
                                        maxRooms: 1
                                    });
                                }
                            }
                        }
                    }
                } else {
                    // Energy: dropped piles, containers or the storage (findEnergy).
                    creep.memory.structureTarget = undefined;
                    let source = creep.memory.storageTarget && Game.getObjectById(creep.memory.storageTarget);
                    if (!source || (source.resourceType ? source.amount < 50 : (source.store[RESOURCE_ENERGY] || 0) < 50)) {
                        source = findEnergy(creep, Math.min(creep.carryCapacity, 200));
                        creep.memory.storageTarget = source ? source.id : undefined;
                    }
                    if (source && takeEnergy(creep, source) === OK) delete creep.memory.storageTarget;
                }
                break;
            case 'repair':
            case 'repairNearDeath':
                if (creep.ticksToLive <= creep.memory.deathWarn && creep.memory.priority != 'repairNearDeath') {
                    creep.memory.priority = 'repairNearDeath';
                }

                if (!creep.memory.hasBoosted) {
                    creep.memory.hasBoosted = true;
                }

                if (creep.carryCapacity > 0) {
                    findNewRepairTarget(creep, _.sum(creep.carry));
                } else {
                    creep.suicide();
                }
                break;
            case 'distributor':
            case 'distributorNearDeath':
                if (creep.ticksToLive <= creep.memory.deathWarn && creep.memory.priority != 'distributorNearDeath') {
                    creep.memory.priority = 'distributorNearDeath';
                }
                // Idle share and recycling of a spare one (creep.distributor; read by spawn.BuildCreeps).
                // Young rooms run their distributors here, not in creep.distributor.
                require('creep.distributor').trackIdle(creep);
                if (require('creep.distributor').recycle(creep)) break;
                // The boost lab's XKHO2 and energy (system.defenseBoost).
                if (require('system.defenseBoost').loadLab(creep)) break;

                if (_.sum(creep.carry) == 0) {
                    //Get from storage
                    if (creep.memory.storageTarget) {
                        creep.memory.structureTarget = undefined;

                        let thisTarget = Game.getObjectById(creep.memory.storageTarget);
                        if (thisTarget && _.sum(thisTarget.store) > 100) {
                            let withdrawResult = creep.withdraw(thisTarget, RESOURCE_ENERGY);
                            if (withdrawResult == ERR_NOT_IN_RANGE) {
                                creep.travelTo(thisTarget);
                            } else if (withdrawResult == OK) {
                                creep.memory.storageTarget = undefined;
                                creep.memory.tookFrom = thisTarget.id;
                            }
                        } else {
                            let newContainer = findContainerWithEnergy(creep, 100);
                            if (newContainer) {
                                creep.memory.storageTarget = newContainer.id;
                                if (creep.withdraw(newContainer, RESOURCE_ENERGY) == ERR_NOT_IN_RANGE) {
                                    creep.travelTo(newContainer);
                                }
                            }
                        }
                    } else {
                        creep.memory.structureTarget = undefined;

                        // Dropped energy too (full containers spill beside them).
                        const newSource = findEnergy(creep, 100);
                        if (newSource) {
                            creep.memory.storageTarget = newSource.id;
                            if (takeEnergy(creep, newSource) === OK) creep.memory.storageTarget = undefined;
                        }
                    }
                } else if (stockStorage(creep)) {
                    // Terminal energy into the storage the supplier (towers) draws from.
                } else if (creep.room.energyAvailable < creep.room.energyCapacityAvailable || !creep.room.storage || creep.room.name != creep.memory.homeRoom) {
                    var savedTarget = Game.getObjectById(creep.memory.structureTarget);
                    var getNewStructure = false;
                    var headedBack = false;
                    // A tower picked earlier waits while the spawn or an extension needs energy.
                    if (savedTarget && savedTarget.structureType == STRUCTURE_TOWER && !youngTowerFill(creep.room)) {
                        savedTarget = null;
                        creep.memory.structureTarget = undefined;
                    }
                    if (savedTarget && savedTarget.energy < savedTarget.energyCapacity) {
                        const transferResult = creep.transfer(savedTarget, RESOURCE_ENERGY);
                        if (transferResult == ERR_NOT_IN_RANGE) {
                            creep.travelTo(savedTarget);
                        } else {
                            getNewStructure = true;
                            creep.memory.structureTarget = undefined;
                            headedBack = transferResult == OK && returnDistributor(creep, savedTarget);
                        }
                    } else if (savedTarget) {
                        getNewStructure = true;
                        creep.memory.structureTarget = undefined;
                    }
                    if (!creep.memory.structureTarget && !headedBack) {
                        var target = undefined;
                        // Spawns and extensions first; towers (rooms without a storage) only once
                        // those are full, or under attack (youngTowerFill).
                        const skip = getNewStructure ? savedTarget.id : undefined;
                        const towers = youngTowerFill(creep.room);
                        target = creep.pos.findClosestByPath(FIND_STRUCTURES, {
                            filter: (structure) => (structure.structureType == STRUCTURE_EXTENSION || structure.structureType == STRUCTURE_SPAWN ||
                                (towers && structure.structureType == STRUCTURE_TOWER)) &&
                                structure.energy < structure.energyCapacity && structure.id != skip
                        });
                        if (!target) {
                            //Find closest by path will not return anything if path is blocked
                            if (getNewStructure) {
                                target = creep.pos.findClosestByRange(FIND_STRUCTURES, {
                                    filter: (structure) => {
                                        return (structure.structureType == STRUCTURE_EXTENSION ||
                                            structure.structureType == STRUCTURE_SPAWN) && structure.energy < structure.energyCapacity && structure.id != savedTarget.id;
                                    }
                                });
                            } else {
                                target = creep.pos.findClosestByRange(FIND_STRUCTURES, {
                                    filter: (structure) => {
                                        return (structure.structureType == STRUCTURE_EXTENSION ||
                                            structure.structureType == STRUCTURE_SPAWN) && structure.energy < structure.energyCapacity;
                                    }
                                });
                            }
                        }

                        if (target) {
                            if (getNewStructure) {
                                creep.travelTo(target);
                                creep.memory.structureTarget = target.id;
                            } else {
                                const transferResult = creep.transfer(target, RESOURCE_ENERGY);
                                if (transferResult == ERR_NOT_IN_RANGE) {
                                    creep.travelTo(target);
                                    creep.memory.structureTarget = target.id;
                                } else if (transferResult == OK) {
                                    returnDistributor(creep, target);
                                }
                            }
                        }
                    }
                }
                break;
        }
    }
};

// Bootstrap (spawn.BuildCreeps.isBootstrap): no storage and no container at this harvester's
// source yet, and it can carry. Then it does everything itself: picks up energy lying nearby (what
// carry-less harvesters dropped), harvests, and when full fills the spawn and extensions, else
// builds (the container at its source first), else upgrades the controller. Next to its source it
// places the container site if there is none, as before.
function bootstrapping(creep) {
    if (creep.memory.storageUnit || creep.room.storage || !creep.getActiveBodyparts(CARRY)) return false;
    const source = creep.memory.sourceLocation && Game.getObjectById(creep.memory.sourceLocation);
    if (!source || source.room !== creep.room) return false;
    return !require('spawn.BuildCreeps').sourceContainer(creep.room, source);
}

function bootstrapHarvester(creep) {
    const m = creep.memory;
    if (m.delivering && creep.store[RESOURCE_ENERGY] === 0) m.delivering = false;
    if (!m.delivering && creep.store.getFreeCapacity() === 0) m.delivering = true;
    const source = Game.getObjectById(m.sourceLocation);
    if (!m.delivering) {
        const drop = creep.pos.findClosestByRange(FIND_DROPPED_RESOURCES, {
            filter: r => r.resourceType === RESOURCE_ENERGY && r.amount >= 20 });
        if (drop && creep.pos.inRangeTo(drop, 5)) {
            if (creep.pickup(drop) === ERR_NOT_IN_RANGE) creep.travelTo(drop, { range: 1, maxRooms: 1 });
            return;
        }
        if (creep.harvest(source) === ERR_NOT_IN_RANGE) {
            creep.travelTo(source, { range: 1, maxRooms: 1 });
            return;
        }
        // At the source: the container site for the miners that come later.
        if (!source.pos.findInRange(FIND_CONSTRUCTION_SITES, 2, { filter: { structureType: STRUCTURE_CONTAINER } }).length) {
            creep.room.createConstructionSite(creep.pos.x, creep.pos.y, STRUCTURE_CONTAINER);
        }
        return;
    }
    const sink = creep.pos.findClosestByRange(FIND_MY_STRUCTURES, { filter: s =>
        (s.structureType === STRUCTURE_SPAWN || s.structureType === STRUCTURE_EXTENSION) && s.store.getFreeCapacity(RESOURCE_ENERGY) > 0 });
    if (sink) {
        if (creep.transfer(sink, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) creep.travelTo(sink, { range: 1, maxRooms: 1 });
        return;
    }
    const sites = creep.room.find(FIND_MY_CONSTRUCTION_SITES);
    const site = sites.find(s => s.structureType === STRUCTURE_CONTAINER && source && s.pos.inRangeTo(source.pos, 2)) ||
        creep.pos.findClosestByRange(sites);
    if (site) {
        if (creep.build(site) === ERR_NOT_IN_RANGE) creep.travelTo(site, { range: 3, maxRooms: 1 });
        return;
    }
    if (creep.upgradeController(creep.room.controller) === ERR_NOT_IN_RANGE) creep.travelTo(creep.room.controller, { range: 3, maxRooms: 1 });
}

// Young-room distributor emptied by this transfer:walk back to its container (or the next one
// with energy) on the same tick.
function returnDistributor(creep, target) {
    let source = creep.memory.storageTarget ? Game.getObjectById(creep.memory.storageTarget) : null;
    if (!source || _.sum(source.store) <= 100) source = findContainerWithEnergy(creep, 100);
    return returnIfEmptied(creep, target, {}, 0, source);
}

// Young-room repair targets besides the controller walls (as spawn.BuildCreeps counts them): no
// roads, other walls or ramparts.
function repairable(structure) {
    return require('spawn.BuildCreeps').needsRepair(structure);
}

function findNewRepairTarget(creep, creepEnergy) {
    if (creepEnergy > 0 && creep.room.controller && creep.room.controller.level < 5) {
        const walls = require('system.claimDefense').controllerWalls(creep.room).filter(w => w.hits < w.hitsMax);
        walls.sort((a, b) => a.hits - b.hits);
        if (walls.length) creep.memory.structureTarget = walls[0].id;
    }
    if (creepEnergy <= 0) {

        creep.memory.structureTarget = undefined;
        // The spawn and extensions first (spawnFirst): its saved container too.
        if (spawnFirst(creep)) return;
        //Get from storage
        if (creep.memory.storageTarget) {
            let thisTarget = Game.getObjectById(creep.memory.storageTarget);
            if (thisTarget && _.sum(thisTarget.store) > creep.carryCapacity) {
                let withdrawResult = creep.withdraw(thisTarget, RESOURCE_ENERGY);
                if (withdrawResult == ERR_NOT_IN_RANGE) {
                    creep.travelTo(thisTarget);
                } else if (withdrawResult == OK) {
                    moveToNewTarget(creep);
                }
            } else {
                let newContainer = findContainerWithEnergy(creep, creep.carryCapacity);
                if (newContainer) {
                    creep.memory.storageTarget = newContainer.id;
                    let withdrawResult = creep.withdraw(newContainer, RESOURCE_ENERGY);
                    if (withdrawResult == ERR_NOT_IN_RANGE) {
                        creep.travelTo(newContainer);
                    } else if (withdrawResult == OK) {
                        moveToNewTarget(creep);
                    }
                }
            }
        } else {
            let newContainer = findContainerWithEnergy(creep, creep.carryCapacity);
            if (newContainer) {
                creep.memory.storageTarget = newContainer.id;
                let withdrawResult = creep.withdraw(newContainer, RESOURCE_ENERGY);
                if (withdrawResult == ERR_NOT_IN_RANGE) {
                    creep.travelTo(newContainer);
                } else if (withdrawResult == OK) {
                    moveToNewTarget(creep);
                }
            }
        }
    } else if (creep.memory.structureTarget) {
        var thisStructure = Game.getObjectById(creep.memory.structureTarget);
        if (thisStructure) {
            if (thisStructure.hits == thisStructure.hitsMax) {
                creep.memory.structureTarget = undefined;
                findNewRepairTarget(creep, _.sum(creep.carry));
            } else {
                //If using last bit of energy this tick, find new target
                var repairResult = creep.repair(thisStructure);
                if (repairResult == ERR_NOT_IN_RANGE) {
                    creep.travelTo(thisStructure, {
                        maxRooms: 1
                    });
                } else if (repairResult == OK) {
                    //Listen for creeps
                    let talkingCreeps = creep.pos.findInRange(FIND_MY_CREEPS, 1, {
                        filter: (thisCreep) => (creep.id != thisCreep.id && thisCreep.saying)
                    })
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

                if (repairResult == OK && creepEnergy <= creep.getActiveBodyparts(WORK)) {
                    //Used all energy, travel to storage
                    findNewRepairTarget(creep, 0);
                }
            }
        } else {
            creep.memory.structureTarget = undefined;
            findNewRepairTarget(creep, _.sum(creep.carry));
        }
    } else {
        var closestDamagedStructure = [];
        closestDamagedStructure = runtimeCache.find(creep.room, FIND_STRUCTURES, { filter: repairable });

        if (closestDamagedStructure.length > 0) {
            closestDamagedStructure.sort(repairCompare);
            creep.memory.structureTarget = closestDamagedStructure[0].id;
            if (creep.repair(closestDamagedStructure[0]) == ERR_NOT_IN_RANGE) {
                creep.travelTo(closestDamagedStructure[0], {
                    maxRooms: 1,
                    range: 1
                });
            }
        }
    }
}

function moveToNewTarget(creep) {
    var closestDamagedStructure = [];
    closestDamagedStructure = runtimeCache.find(creep.room, FIND_STRUCTURES, { filter: repairable });

    if (closestDamagedStructure.length > 0) {
        closestDamagedStructure.sort(repairCompare);
        creep.memory.structureTarget = closestDamagedStructure[0].id;
        creep.travelTo(closestDamagedStructure[0], {
            maxRooms: 1,
            range: 1
        });
    }
}

function repairCompare(a, b) {
    if (a.hits < b.hits)
        return -1;
    if (a.hits > b.hits)
        return 1;
    return 0;
}

// Callers run this whenever their energy source runs low, often every tick in young
// rooms, so avoid pathfinding: pre-filter storage/containers, pick the nearest by
// range, and back off briefly when nothing qualifies.
// Energy for a worker or distributor before links: the nearest of dropped energy (a pile at least
// energyMin, or one that fills it), a container or the storage with energyMin. Dropped first when
// it is as close: it decays. Returns the object (a Resource is picked up, a store withdrawn from).
// The supplier's source from its tile: the terminal when it stands next to it and the room draws on
// it first (creep.logistics.homeEnergy), else the storage (kept stocked by stockStorage).
function supplierSource(creep) {
    const home = require('creep.logistics').homeEnergy(creep.room, 1);
    if (home && home === creep.room.terminal && creep.pos.isNearTo(home)) return home;
    return creep.room.storage;
}

// A load taken from the terminal goes to the storage while it is short (creep.logistics.storageShort):
// under attack first (the towers' energy comes through the storage), else once spawns and extensions
// are full. Only terminal energy, so a load never goes back where it came from.
function stockStorage(creep) {
    const room = creep.room;
    if (room.name !== (creep.memory.homeRoom || room.name) || !room.terminal || creep.memory.tookFrom !== room.terminal.id) return false;
    if (!require('creep.logistics').storageShort(room)) return false;
    const attacked = (Memory.roomsUnderAttack || []).includes(room.name);
    if (!attacked && room.energyAvailable < room.energyCapacityAvailable) return false;
    if (creep.transfer(room.storage, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) creep.travelTo(room.storage, { maxRooms: 1, range: 1 });
    return true;
}

function findEnergy(creep, energyMin) {
    const room = creep.room;
    if (spawnFirst(creep)) return null;
    // The upgrade miner's overflow link first (creep.logistics).
    const overflow = require('creep.logistics').overflowSource(creep);
    if (overflow) return overflow;
    const need = Math.min(energyMin, creep.store ? creep.store.getFreeCapacity(RESOURCE_ENERGY) : energyMin);
    const piles = runtimeCache.find(room, FIND_DROPPED_RESOURCES).filter(r => r.resourceType === RESOURCE_ENERGY && r.amount >= Math.max(50, need));
    const stores = runtimeCache.find(room, FIND_STRUCTURES, { filter: { structureType: STRUCTURE_CONTAINER } })
        .filter(s => (s.store[RESOURCE_ENERGY] || 0) >= energyMin);
    // The terminal first under attack or with the storage low (creep.logistics.homeEnergy).
    const home = require('creep.logistics').homeEnergy(room, energyMin);
    if (home) stores.push(home);
    const pile = piles.length ? creep.pos.findClosestByRange(piles) : null;
    const store = stores.length ? creep.pos.findClosestByRange(stores) : null;
    if (pile && (!store || creep.pos.getRangeTo(pile) <= creep.pos.getRangeTo(store) + 5)) return pile;
    return store || pile;
}
// Take energy from what findEnergy returned (pickup or withdraw), walking there if needed.
function takeEnergy(creep, target) {
    // A saved pile or container skips findEnergy: the spawn and extensions first here too.
    if (spawnFirst(creep)) return ERR_BUSY;
    const result = target.resourceType ? creep.pickup(target) : creep.withdraw(target, RESOURCE_ENERGY);
    if (result === OK) creep.memory.tookFrom = target.id;
    // Range 1 given: workTracking sends a worker only to range 3 of a structure, and workers stood
    // 2-3 tiles from the storage for good, empty (shardSeason W24N8, 105k stored).
    if (result === ERR_NOT_IN_RANGE) creep.travelTo(target, { maxRooms: 1, range: 1 });
    return result;
}

function findContainerWithEnergy(thisCreep, energyMin) {
    if (spawnFirst(thisCreep)) return undefined;
    if (thisCreep.memory.energySearchAt && Game.time < thisCreep.memory.energySearchAt) {
        return undefined;
    }
    const room = thisCreep.room;
    const candidates = runtimeCache.find(room, FIND_STRUCTURES, {
        filter: { structureType: STRUCTURE_CONTAINER }
    }).filter(structure => _.sum(structure.store) >= energyMin);
    const home = require('creep.logistics').homeEnergy(room, energyMin);
    if (home) candidates.push(home);
    const storageContainer = candidates.length ? thisCreep.pos.findClosestByRange(candidates) : undefined;
    if (storageContainer) {
        delete thisCreep.memory.energySearchAt;
        return storageContainer;
    }
    thisCreep.memory.energySearchAt = Game.time + 5;
    return undefined;
}

// Young-room distributor: may it fill the towers? Only in a room without a storage (with one, the
// supplier feeds them), and only with the spawns and extensions full or the room under attack. It
// used to fill whichever was closest, and E18S22's tower beside the spawn took the energy for road
// and container repairs while the spawn waited for a miner (RCL3).
function youngTowerFill(room) {
    if (room.storage) return false;
    return room.energyAvailable >= room.energyCapacityAvailable || (Memory.roomsUnderAttack || []).indexOf(room.name) !== -1;
}

// Builders, upgraders and repairers in a room without a storage take nothing while the spawner waits
// for energy for a harvester or distributor (spawn.BuildCreeps.energyHeld): the spawn and extensions first.
const SPENDERS = new Set(['builder', 'builderNearDeath', 'upgrader', 'upgraderNearDeath', 'repair', 'repairNearDeath']);
function spawnFirst(creep) {
    const room = creep.room;
    return !!(room && !room.storage && SPENDERS.has(creep.memory.priority) && require('spawn.BuildCreeps').energyHeld(room.name));
}

const WORKING_ROLES = new Set(['builder', 'builderNearDeath', 'upgrader', 'upgraderNearDeath']);
// For this tick: travelTo the controller, a site or a structure goes to range 3 unless a range is
// given; a successful upgrade, build or repair is noted (returned .done).
function workTracking(creep) {
    const state = { done: false };
    const travelTo = creep.travelTo, upgrade = creep.upgradeController, build = creep.build, repair = creep.repair;
    creep.travelTo = (target, options = {}) => {
        const t = target && (target.structureType !== undefined || target.progressTotal !== undefined || target === creep.room.controller);
        return travelTo.call(creep, target, t && options.range === undefined ? Object.assign({}, options, { range: 3 }) : options);
    };
    const note = fn => (...args) => { const r = fn.apply(creep, args); if (r === OK) { state.done = true; state.target = args[0]; } return r; };
    if (upgrade) creep.upgradeController = note(upgrade);
    if (build) creep.build = note(build);
    // Not the roads it patches in passing: that is on the move.
    if (repair) creep.repair = (target, ...rest) => (target && target.structureType === STRUCTURE_ROAD ? repair.call(creep, target, ...rest) : note(repair)(target, ...rest));
    return state;
}

// Below this the controller is upgraded before anything is built: 30% of its full timer, at most 10,000.
function downgradeFloor(controller) {
    const full = (typeof CONTROLLER_DOWNGRADE !== 'undefined' && CONTROLLER_DOWNGRADE[controller.level]) || 20000;
    return Math.min(10000, full * 0.3);
}

creep_workV2.findEnergy = findEnergy;
creep_workV2.downgradeFloor = downgradeFloor;
creep_workV2.bootstrapping = bootstrapping;
creep_workV2.bootstrapHarvester = bootstrapHarvester;

// A harvester standing on a site for a structure creeps cannot stand on (the storage planned beside its
// source, where its container stood): build() fails while anyone is on it, so it steps to another tile
// beside its source. planned: it is on a tile the plan holds for another structure (no site yet), and goes
// to one beside its source the plan leaves free, to put its container there. True when it moved.
const WALKABLE_SITES = () => new Set([STRUCTURE_ROAD, STRUCTURE_CONTAINER, STRUCTURE_RAMPART]);
// Is this tile planned for a structure other than a container (base.builder plan)?
function plannedOther(room, x, y) {
    const plan = require('base.builder').planOf(room.name);
    if (!plan || !plan.structures) return false;
    const t = x * 50 + y;
    for (const kind in plan.structures) if (kind !== 'container' && (plan.structures[kind] || []).includes(t)) return true;
    return false;
}
function offSite(creep, planned) {
    if (typeof creep.pos.lookFor !== 'function') return false;
    const site = creep.pos.lookFor(LOOK_CONSTRUCTION_SITES)[0];
    if (!planned && (!site || WALKABLE_SITES().has(site.structureType))) return false;
    const source = creep.memory.sourceLocation && Game.getObjectById(creep.memory.sourceLocation);
    const terrain = creep.room.getTerrain();
    const taken = new Set(runtimeCache.find(creep.room, FIND_STRUCTURES)
        .filter(s => !WALKABLE_SITES().has(s.structureType)).map(s => s.pos.x * 50 + s.pos.y));
    for (const c of runtimeCache.find(creep.room, FIND_CREEPS)) taken.add(c.pos.x * 50 + c.pos.y);
    for (const s of runtimeCache.find(creep.room, FIND_CONSTRUCTION_SITES)) if (!WALKABLE_SITES().has(s.structureType)) taken.add(s.pos.x * 50 + s.pos.y);
    const centre = source ? source.pos : creep.pos;
    let best = null, bestRange = Infinity;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        const x = centre.x + dx, y = centre.y + dy;
        if ((!dx && !dy) || (x === creep.pos.x && y === creep.pos.y) || (planned && plannedOther(creep.room, x, y)) || x < 1 || y < 1 || x > 48 || y > 48 || terrain.get(x, y) & TERRAIN_MASK_WALL || taken.has(x * 50 + y)) continue;
        const r = Math.max(Math.abs(x - creep.pos.x), Math.abs(y - creep.pos.y));
        if (r < bestRange) { best = { x, y }; bestRange = r; }
    }
    if (!best) return false;
    creep.travelTo(new RoomPosition(best.x, best.y, creep.room.name), { range: 0, maxRooms: 1 });
    delete creep.memory.storageUnit;
    delete creep.memory.onContainer;
    return true;
}

// deathWarn from the walk to the source (spawn.BuildCreeps.noteArrival); an older creep's walk is
// estimated from its spawn, else the room's first.
function noteArrival(creep) {
    const spawn = (creep.memory.fromSpawn && Game.getObjectById(creep.memory.fromSpawn)) ||
        runtimeCache.find(creep.room, FIND_MY_SPAWNS)[0];
    require('spawn.BuildCreeps').noteArrival(creep, spawn && spawn.pos);
}

module.exports = creep_workV2;
