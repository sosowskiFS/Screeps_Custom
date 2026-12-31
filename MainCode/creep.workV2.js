const speech = require('creep.speech');
const runtimeCache = require('runtime.cache');
const roads = require('system.roads');
const { returnIfEmptied } = require('creep.logistics');
var creep_workV2 = {

    /** @param {Creep} creep **/
    run: function(creep, moveRecalc) {
        // Under attack: repairs only from tiles no attacker can hit (combat.tactics.guardRepairs).
        if (require('combat.tactics').guardRepairs(creep)) return;   // stepped out of an attacker's reach
        // A nuke coming: builders and repairers on the ramparts against it first (defense.nukes).
        if (NUKE_ROLES.has(creep.memory.priority) && require('defense.nukes').work(creep)) return;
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
            // Beside the controller container with a distributor bringing a load and no free tile
            // beside it: one steps aside and is not parked (yieldUpgradeTile).
            if (yieldUpgradeTile(creep)) delete creep.memory.onPoint;
            // Building or repairing (a new rampart in the base's roads): a stuck creep asking for its
            // tile is let past, a swap (Traveler.giveWay), and it is not parked that tick.
            else if (worked.done && worked.kind !== 'upgrade' && worked.target &&
                require('traveler').Traveler.giveWay(creep, chokes.inRangeOf(worked.target, 3))) delete creep.memory.onPoint;
            else if (worked.done && worked.target && chokes.stepOff(creep, chokes.inRangeOf(worked.target, 3))) delete creep.memory.onPoint;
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
                            // Every tile beside the source taken (the harvester it replaces): wait
                            // one step from that tile, on the side it is reached from (waitBeside).
                            const held = heldSourceTile(creep, mineTarget);
                            if (!held) creep.travelTo(mineTarget);
                            else if (creep.pos.inRangeTo(held, 1)) {
                                if (creep.memory.travel === undefined) noteArrival(creep);   // the walk, not the wait
                            } else creep.travelTo(held, { range: 1, maxRooms: 1 });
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
                    // Its container gone (destroyed or decayed): forget it, so the search below finds
                    // another or puts a new site down on this tile and builds it. Kept, the harvester
                    // mined onto the floor for good beside the ruin (shardSeason E18S22 at RCL4, the
                    // source by the controller, before links).
                    if (!thisUnit) {
                        delete creep.memory.storageUnit;
                        delete creep.memory.onContainer;
                    }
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
                    // The controller container's site and repairs first (room.upgradeContainer).
                    if (tendUpgradeContainer(creep)) {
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
                } else if (takeUpgradeEnergy(creep)) {
                    // From the controller container (room.upgradeContainer).
                } else {
                    // Energy: dropped piles, containers or the storage (findEnergy), like the workers.
                    let source = creep.memory.storageTarget && Game.getObjectById(creep.memory.storageTarget);
                    if (!stillGood(creep, source, 50)) {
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
                            } else if (tendUpgradeContainer(creep)) {
                                // Upgrading: the controller container's repairs first (room.upgradeContainer).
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
                } else if (!runtimeCache.find(creep.room, FIND_CONSTRUCTION_SITES).length && takeUpgradeEnergy(creep)) {
                    // Nothing to build (it will upgrade): from the controller container.
                    creep.memory.structureTarget = undefined;
                } else {
                    // Energy: dropped piles, containers or the storage (findEnergy).
                    creep.memory.structureTarget = undefined;
                    let source = creep.memory.storageTarget && Game.getObjectById(creep.memory.storageTarget);
                    if (!stillGood(creep, source, 50)) {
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
                    delete creep.memory.upFull;   // a controller container haul ends empty (haulToUpgrade)
                    //Get from storage
                    if (creep.memory.storageTarget) {
                        creep.memory.structureTarget = undefined;

                        let thisTarget = Game.getObjectById(creep.memory.storageTarget);
                        if (thisTarget && _.sum(thisTarget.store) > 100 && !boxedIn(creep.room, thisTarget.pos)) {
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
                } else if (haulToUpgrade(creep)) {
                    // Downtime: the load to the controller container (room.upgradeContainer).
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
    // Helpers in the room asking for a source tile (creep.helper.yieldSource): it brings in what it has, then
    // waits clear of the sources while they need them.
    if (!m.delivering && require('creep.helper').yieldSource(creep, source)) {
        if (creep.store[RESOURCE_ENERGY] > 0) m.delivering = true;
        else {
            standAside(creep);
            return;
        }
    }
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

// Out of the way of the sources: more than STAND_CLEAR tiles from each, in this room, off its edges.
const STAND_CLEAR = 2;
function standAside(creep) {
    delete creep.memory.onPoint;
    const sources = runtimeCache.find(creep.room, FIND_SOURCES);
    if (!sources.some(s => creep.pos.inRangeTo(s, STAND_CLEAR))) return;
    const here = creep.room.name;
    const away = PathFinder.search(creep.pos, sources.map(s => ({ pos: s.pos, range: STAND_CLEAR + 1 })),
        { flee: true, maxRooms: 1, maxOps: 500, roomCallback: name => (name === here ? undefined : false) });
    if (away.path.length) creep.move(creep.pos.getDirectionTo(away.path[0]));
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
    // Under attack: the wall being hit that falls soonest, of those it can get to.
    const fire = creepEnergy > 0 && require('creep.repair').fireTarget(creep);
    if (fire) creep.memory.structureTarget = fire;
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

// Energy nobody can walk up to: every tile beside it a terrain wall or a structure creeps can't stand
// on (then only a creep spawned onto its own tile gets there). shardX E27N39: a leftover container
// on the Supply tile (6,27), with the storage, a spawn and towers all round it and the supplier
// parked on it. It held 2,000 energy and was the closest store, so two builders walked at it for
// good, back and forth in front of the storage, blocking everyone else. Per room per tick.
const BLOCKING = () => new Set([STRUCTURE_SPAWN, STRUCTURE_EXTENSION, STRUCTURE_LINK, STRUCTURE_STORAGE, STRUCTURE_TOWER,
    STRUCTURE_OBSERVER, STRUCTURE_POWER_SPAWN, STRUCTURE_LAB, STRUCTURE_TERMINAL, STRUCTURE_NUKER, STRUCTURE_FACTORY,
    STRUCTURE_WALL, STRUCTURE_INVADER_CORE, STRUCTURE_POWER_BANK]);
const blockedTiles = Object.create(null);
function boxedIn(room, pos) {
    if (!room || !pos) return false;
    let c = blockedTiles[room.name];
    if (!c || c.t !== Game.time) {
        const types = BLOCKING(), tiles = new Set();
        for (const s of runtimeCache.find(room, FIND_STRUCTURES)) {
            if (types.has(s.structureType) || (s.structureType === STRUCTURE_RAMPART && !s.my && !s.isPublic)) tiles.add(s.pos.x * 50 + s.pos.y);
        }
        const terrain = room.getTerrain ? room.getTerrain() : (Game.map && Game.map.getRoomTerrain ? Game.map.getRoomTerrain(room.name) : null);
        c = blockedTiles[room.name] = { t: Game.time, tiles, terrain };
    }
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        const x = pos.x + dx, y = pos.y + dy;
        if ((!dx && !dy) || x < 0 || y < 0 || x > 49 || y > 49) continue;
        if (c.terrain && (c.terrain.get(x, y) & TERRAIN_MASK_WALL)) continue;
        if (!c.tiles.has(x * 50 + y)) return false;
    }
    return true;
}
// A saved energy source still worth walking to: enough in it, and a tile beside it to stand on.
function stillGood(creep, source, min) {
    if (!source) return false;
    if (source.resourceType ? source.amount < min : (source.store[RESOURCE_ENERGY] || 0) < min) return false;
    return !boxedIn(creep.room, source.pos);
}

function findEnergy(creep, energyMin) {
    const room = creep.room;
    if (spawnFirst(creep)) return null;
    // The upgrade miner's overflow link first (creep.logistics).
    const overflow = require('creep.logistics').overflowSource(creep);
    if (overflow) return overflow;
    const need = Math.min(energyMin, creep.store ? creep.store.getFreeCapacity(RESOURCE_ENERGY) : energyMin);
    const piles = runtimeCache.find(room, FIND_DROPPED_RESOURCES).filter(r => r.resourceType === RESOURCE_ENERGY && r.amount >= Math.max(50, need) &&
        !boxedIn(room, r.pos));
    // Not the controller container: only the upgraders take from it (room.upgradeContainer).
    const upgradeStore = require('room.upgradeContainer').find(room);
    const stores = runtimeCache.find(room, FIND_STRUCTURES, { filter: { structureType: STRUCTURE_CONTAINER } })
        .filter(s => s !== upgradeStore && (s.store[RESOURCE_ENERGY] || 0) >= energyMin && !boxedIn(room, s.pos));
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
    const upgradeStore = require('room.upgradeContainer').find(room);
    const candidates = runtimeCache.find(room, FIND_STRUCTURES, {
        filter: { structureType: STRUCTURE_CONTAINER }
    }).filter(structure => structure !== upgradeStore && _.sum(structure.store) >= energyMin && !boxedIn(room, structure.pos));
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
// supplier feeds them), and only with the spawns and extensions full, the room under attack, or an
// NPC invader in it (no attack, but the towers are what deals with it). It
// used to fill whichever was closest, and E18S22's tower beside the spawn took the energy for road
// and container repairs while the spawn waited for a miner (RCL3).
function youngTowerFill(room) {
    if (room.storage) return false;
    return room.energyAvailable >= room.energyCapacityAvailable || (Memory.roomsUnderAttack || []).indexOf(room.name) !== -1 ||
        require('runtime.cache').find(room, FIND_HOSTILE_CREEPS).some(c => c.owner && c.owner.username === 'Invader');
}

// Builders, upgraders and repairers in a room without a storage take nothing while the spawner waits
// for energy for a harvester or distributor (spawn.BuildCreeps.energyHeld): the spawn and extensions first.
const SPENDERS = new Set(['builder', 'builderNearDeath', 'upgrader', 'upgraderNearDeath', 'repair', 'repairNearDeath']);
function spawnFirst(creep) {
    const room = creep.room;
    return !!(room && !room.storage && SPENDERS.has(creep.memory.priority) && require('spawn.BuildCreeps').energyHeld(room.name));
}

const NUKE_ROLES = new Set(['builder', 'builderNearDeath', 'repair', 'repairNearDeath']);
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
    const note = (fn, kind) => (...args) => { const r = fn.apply(creep, args); if (r === OK) { state.done = true; state.target = args[0]; state.kind = kind; } return r; };
    if (upgrade) creep.upgradeController = note(upgrade, 'upgrade');
    if (build) creep.build = note(build, 'build');
    // Not the roads it patches in passing: that is on the move.
    if (repair) creep.repair = (target, ...rest) => (target && target.structureType === STRUCTURE_ROAD ? repair.call(creep, target, ...rest) : note(repair, 'repair')(target, ...rest));
    return state;
}

// The controller container (room.upgradeContainer), before links.
// Upgrading creeps look after it: with energy they build its site, and repair it below 80%
// (walking within range when needed). True when that took this tick's work.
const UPGRADE_REPAIR_SHARE = 0.8;
function tendUpgradeContainer(creep) {
    if (!(_.sum(creep.carry) > 0)) return false;
    const mod = require('room.upgradeContainer');
    const site = mod.site(creep.room);
    const box = !site && mod.container(creep.room);
    const target = site || (box && box.hits < box.hitsMax * UPGRADE_REPAIR_SHARE ? box : null);
    if (!target) return false;
    const result = site ? creep.build(site) : creep.repair(box);
    if (result === ERR_NOT_IN_RANGE) creep.travelTo(target, { maxRooms: 1, range: 3 });
    return result === OK || result === ERR_NOT_IN_RANGE;
}

// An empty upgrading creep takes from it first when it holds enough (50, or a full load), else
// from the usual sources (but see lockedSource). Not held back for the spawn (spawnFirst): the distributor brought this
// energy here for upgrading. True when it handled the fetch.
// Once it has set off for another source (memory.storageTarget, from findEnergy while the container
// was empty) it keeps to it while that still holds enough (LOCK_MIN): the container filling up
// meanwhile used to turn it round, sometimes right beside the other source.
const UPGRADE_TAKE_MIN = 50;
const LOCK_MIN = 50;
function lockedSource(creep) {
    const id = creep.memory.storageTarget;
    if (!id) return null;
    const source = Game.getObjectById(id);
    const has = !source ? 0 : source.resourceType ? source.amount : ((source.store && source.store[RESOURCE_ENERGY]) || 0);
    if (has >= LOCK_MIN) return source;
    delete creep.memory.storageTarget;
    return null;
}
function takeUpgradeEnergy(creep) {
    const box = require('room.upgradeContainer').container(creep.room);
    if (!box) return false;
    if (box.id !== creep.memory.storageTarget && lockedSource(creep)) return false;   // on its way elsewhere
    const have = box.store[RESOURCE_ENERGY] || 0;
    if (have < Math.min(UPGRADE_TAKE_MIN, creep.store.getFreeCapacity(RESOURCE_ENERGY))) return false;
    delete creep.memory.storageTarget;
    const result = creep.withdraw(box, RESOURCE_ENERGY);
    if (result === ERR_NOT_IN_RANGE) creep.travelTo(box, { maxRooms: 1, range: 1 });
    else if (result === OK) creep.memory.tookFrom = box.id;
    return true;
}

// Young distributor with a load and nothing to fill (spawn and extensions full; without a storage
// also no tower short, as it fills those then): it tops the controller container up. A partial load
// is topped off first from the usual sources (findEnergy: source containers, piles, the storage).
// Once it sets off with the load (memory.upFull) the trip is committed: it delivers even if the
// spawn and extensions empty meanwhile (a spawn), and only then goes back to them; turning round
// halfway wasted the walk. Ends on delivery, or when the container is gone or full, or it is empty.
// memory.upHaul marks the tick (creep.distributor.trackIdle counts it busy; upgraders beside the
// container make way, yieldUpgradeTile). Rooms with a storage too (RCL4 before links): E18S22's
// distributor sat by the spawn with 352 of 650 while the container stood empty.
const UPGRADE_HAUL_FREE = 100;
const TOWER_SHORT = 100;
function haulToUpgrade(creep) {
    const room = creep.room;
    const stop = () => { delete creep.memory.upFull; return false; };
    if (room.name !== (creep.memory.homeRoom || room.name)) return stop();
    const box = require('room.upgradeContainer').container(room);
    const boxFree = box ? box.store.getFreeCapacity(RESOURCE_ENERGY) : 0;
    const carried = creep.store.getUsedCapacity(RESOURCE_ENERGY);
    if (creep.memory.upFull && boxFree > 0 && carried > 0) return deliverUpgrade(creep, box);
    if (room.energyAvailable < room.energyCapacityAvailable) return stop();
    if (boxFree < UPGRADE_HAUL_FREE) return stop();
    if (!room.storage) {
        const towerShort = runtimeCache.find(room, FIND_MY_STRUCTURES, { filter: { structureType: STRUCTURE_TOWER } })
            .some(t => t.store.getFreeCapacity(RESOURCE_ENERGY) > TOWER_SHORT);
        if (towerShort) return stop();
    }
    creep.memory.upHaul = Game.time;
    creep.memory.structureTarget = undefined;
    const free = creep.store.getFreeCapacity(RESOURCE_ENERGY);
    if (free > 0 && carried < boxFree) {
        // Topping off: not committed yet (the spawn and extensions still come first).
        const source = findEnergy(creep, Math.min(free, UPGRADE_HAUL_FREE));
        if (source && source !== box) {
            const result = takeEnergy(creep, source);
            if (result === OK) creep.memory.upFull = true;
            if (result === OK || result === ERR_NOT_IN_RANGE) return true;
        }
    }
    creep.memory.upFull = true;
    return deliverUpgrade(creep, box);
}
function deliverUpgrade(creep, box) {
    creep.memory.upHaul = Game.time;
    creep.memory.structureTarget = undefined;
    const result = creep.transfer(box, RESOURCE_ENERGY);
    if (result === ERR_NOT_IN_RANGE) creep.travelTo(box, { maxRooms: 1, range: 1 });
    else if (result === OK) delete creep.memory.upFull;
    return true;
}

// An upgrading creep beside the controller container, a distributor on its way there with a load
// (upHaul this tick or the last, within YIELD_RANGE, not beside it yet) and every tile beside the
// container (and the container's own tile) taken: the one of them nearest the distributor steps to a free tile still in range 3
// of the controller and is not parked this tick, so the distributor can reach it. Parked upgraders
// are never swapped aside and paths are planned round them, so a ring of them kept the hauls out.
// True when this creep is making way.
const YIELD_RANGE = 6;
const STAND_ON = () => new Set([STRUCTURE_ROAD, STRUCTURE_CONTAINER, STRUCTURE_RAMPART]);
function yieldUpgradeTile(creep) {
    const room = creep.room;
    if (!room || !room.controller || !creep.pos || typeof room.lookForAt !== 'function') return false;
    const box = require('room.upgradeContainer').container(room);
    if (!box || !creep.pos.inRangeTo(box, 1)) return false;
    const range = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
    const mine = runtimeCache.find(room, FIND_MY_CREEPS);
    const hauler = mine.filter(c => c.memory && /^distributor/.test(c.memory.priority || '') && typeof c.memory.upHaul === 'number' &&
        Game.time - c.memory.upHaul <= 1 && c.store && c.store.getUsedCapacity(RESOURCE_ENERGY) > 0 &&
        range(c.pos, box.pos) > 1 && range(c.pos, box.pos) <= YIELD_RANGE)
        .sort((a, b) => range(a.pos, box.pos) - range(b.pos, box.pos))[0];
    if (!hauler) return false;
    const terrain = room.getTerrain();
    const solid = new Set(runtimeCache.find(room, FIND_STRUCTURES).filter(s => !STAND_ON().has(s.structureType) ||
        (s.structureType === STRUCTURE_RAMPART && !s.my && !s.isPublic)).map(s => s.pos.x * 50 + s.pos.y));
    const open = (x, y) => x >= 1 && y >= 1 && x <= 48 && y <= 48 && !(terrain.get(x, y) & TERRAIN_MASK_WALL) &&
        !solid.has(x * 50 + y) && !room.lookForAt(LOOK_CREEPS, x, y).length;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        if (open(box.pos.x + dx, box.pos.y + dy)) return false;   // a free tile (the container's own too): it can use that
    }
    // Which of the creeps round the container makes way: the nearest the distributor.
    const ring = mine.filter(c => c.memory && WORKING_ROLES.has(c.memory.priority) && range(c.pos, box.pos) <= 1)
        .sort((a, b) => range(a.pos, hauler.pos) - range(b.pos, hauler.pos) || (a.name < b.name ? -1 : 1));
    if (!ring.length || ring[0] !== creep) return false;
    if (creep.fatigue > 0) return true;
    const ctrl = room.controller.pos;
    let best = null;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        const x = creep.pos.x + dx, y = creep.pos.y + dy;
        if ((!dx && !dy) || !open(x, y) || range({ x, y }, ctrl) > 3) continue;
        const d = range({ x, y }, box.pos);
        if (d === 0) continue;   // not onto the container: that is the distributor's way in
        if (!best || d < best.d) best = { dx, dy, d };
    }
    if (best) {
        creep.move(creep.pos.getDirectionTo(creep.pos.x + best.dx, creep.pos.y + best.dy));
        require('traveler').Traveler.markMoved(creep);
    }
    return true;   // nowhere to go: unparked, so the distributor can swap with it
}

// Below this the controller is upgraded before anything is built: 30% of its full timer, at most 10,000.
function downgradeFloor(controller) {
    const full = (typeof CONTROLLER_DOWNGRADE !== 'undefined' && CONTROLLER_DOWNGRADE[controller.level]) || 20000;
    return Math.min(10000, full * 0.3);
}

creep_workV2.findEnergy = findEnergy;
creep_workV2.tendUpgradeContainer = tendUpgradeContainer;
creep_workV2.takeUpgradeEnergy = takeUpgradeEnergy;
creep_workV2.haulToUpgrade = haulToUpgrade;
creep_workV2.yieldUpgradeTile = yieldUpgradeTile;
creep_workV2.heldSourceTile = heldSourceTile;
creep_workV2.downgradeFloor = downgradeFloor;
creep_workV2.bootstrapping = bootstrapping;
creep_workV2.bootstrapHarvester = bootstrapHarvester;
creep_workV2.standAside = standAside;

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

// A replacement harvester whose source has every tile beside it taken by another creep (the one it
// replaces, on the container): the tile to wait beside (the container's first), else null when one
// is free. Told to go to the source, it went to the tile nearest the source in a straight line when
// none was free: shardSeason E18S22's controller-side source (18,36) is reached only from 19,35, and
// the replacement waited at 15,39 behind the wall, a long walk round once the old one died.
function heldSourceTile(creep, source) {
    const room = creep.room;
    if (!room || typeof room.lookForAt !== 'function' || !source.pos) return null;
    const terrain = room.getTerrain();
    const solid = new Set(runtimeCache.find(room, FIND_STRUCTURES).filter(st => !WALKABLE_SITES().has(st.structureType) ||
        (st.structureType === STRUCTURE_RAMPART && !st.my && !st.isPublic)).map(st => st.pos.x * 50 + st.pos.y));
    const held = [];
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        const x = source.pos.x + dx, y = source.pos.y + dy;
        if ((!dx && !dy) || x < 1 || y < 1 || x > 48 || y > 48 || (terrain.get(x, y) & TERRAIN_MASK_WALL) || solid.has(x * 50 + y)) continue;
        if (x === creep.pos.x && y === creep.pos.y) return null;
        const here = room.lookForAt(LOOK_CREEPS, x, y);
        if (!here.length) return null;   // a free tile: go there
        held.push(here[0].pos || new RoomPosition(x, y, room.name));
    }
    if (!held.length) return null;
    const box = runtimeCache.find(room, FIND_STRUCTURES, { filter: { structureType: STRUCTURE_CONTAINER } })
        .find(c => held.some(p => p.x === c.pos.x && p.y === c.pos.y));
    if (box) return box.pos;
    return held.sort((a, b) => creep.pos.getRangeTo(a) - creep.pos.getRangeTo(b))[0];
}

// deathWarn from the walk to the source (spawn.BuildCreeps.noteArrival); an older creep's walk is
// estimated from its spawn, else the room's first.
function noteArrival(creep) {
    const spawn = (creep.memory.fromSpawn && Game.getObjectById(creep.memory.fromSpawn)) ||
        runtimeCache.find(creep.room, FIND_MY_SPAWNS)[0];
    require('spawn.BuildCreeps').noteArrival(creep, spawn && spawn.pos);
}

module.exports = creep_workV2;
