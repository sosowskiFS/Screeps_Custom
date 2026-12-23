const { placeRoadOnPath, clearTravelMemory } = require('creep.movement');
const { withdrawEnergy, transferEnergy, getStorageTarget, findEnergySink, findAndMoveToDistributionTarget, returnIfEmptied } = require('creep.logistics');
const { operatorPresent } = require('creep.baseOp');

const IDLE_RANGE = 3;              // idle wait distance from the home spawn
const POWER_SPAWN_ENERGY_LOW = 4000;

function powerSpawnOf(room) {
    const list = Memory.powerSpawnList && Memory.powerSpawnList[room.name];
    return list && list.length ? Game.getObjectById(list[0]) : null;
}

// Keep the power spawn stocked when no operator is here to do it (the operator is otherwise
// the only creep that loads power). Only uses spare time: the room's spawns and extensions
// come first. Returns true when it acted this tick.
function servicePowerSpawn(creep) {
    const room = creep.room;
    const carriedPower = creep.store[RESOURCE_POWER] || 0;
    const powerSpawn = carriedPower || room.energyAvailable >= room.energyCapacityAvailable ? powerSpawnOf(room) : null;
    if (carriedPower) {
        // Deliver it; if the power spawn is gone or full, put it back.
        let target = powerSpawn && powerSpawn.store.getFreeCapacity(RESOURCE_POWER) > 0 ? powerSpawn : null;
        if (!target) target = room.storage && room.storage.store.getFreeCapacity() > 0 ? room.storage : room.terminal;
        if (!target) {
            creep.drop(RESOURCE_POWER);
            return true;
        }
        if (creep.transfer(target, RESOURCE_POWER) === ERR_NOT_IN_RANGE) creep.travelTo(target);
        return true;
    }
    if (!powerSpawn || operatorPresent(room.name) || Memory.roomsUnderAttack.indexOf(room.name) !== -1) return false;
    const used = creep.store.getUsedCapacity();
    if (used === 0) {
        const free = powerSpawn.store.getFreeCapacity(RESOURCE_POWER);
        if (free < 50) return false;
        const source = [room.storage, room.terminal].find(s => s && (s.store[RESOURCE_POWER] || 0) > 0);
        if (!source) return false;
        const amount = Math.min(free, creep.store.getFreeCapacity(), source.store[RESOURCE_POWER]);
        if (creep.withdraw(source, RESOURCE_POWER, amount) === ERR_NOT_IN_RANGE) creep.travelTo(source);
        return true;
    }
    if (creep.store[RESOURCE_ENERGY] === used && powerSpawn.store[RESOURCE_ENERGY] < POWER_SPAWN_ENERGY_LOW &&
        (powerSpawn.store[RESOURCE_POWER] || 0) > 0) {
        if (creep.transfer(powerSpawn, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) creep.travelTo(powerSpawn);
        return true;
    }
    return false;
}

// Rooms without a storage (the young spawner, spawn.BuildCreeps): the rolling share of ticks this
// distributor waited loaded with the spawns and extensions full, i.e. nothing to do. A new one
// starts at 1 (idle until shown otherwise; ~35 busy ticks bring it under a half). The spawner adds
// an extra distributor only while every one is busy, and recycles an idle one beyond its count.
const IDLE_ALPHA = 0.02;
function trackIdle(creep) {
    const room = creep.room;
    if (!room || room.storage) {
        if (creep.memory.idle !== undefined) delete creep.memory.idle;
        return;
    }
    // Hauling to the controller container (creep.workV2.haulToUpgrade) is work.
    const hauling = typeof creep.memory.upHaul === 'number' && Game.time - creep.memory.upHaul <= 1;
    const idle = !hauling && room.energyAvailable >= room.energyCapacityAvailable && creep.store.getUsedCapacity(RESOURCE_ENERGY) > 0 ? 1 : 0;
    const prev = typeof creep.memory.idle === 'number' ? creep.memory.idle : 1;
    creep.memory.idle = Math.round((prev + (idle - prev) * IDLE_ALPHA) * 1000) / 1000;
}

// Marked for recycling (spawn.BuildCreeps.retireIdleDistributor): it delivers what it carries as
// usual (no topping up), then is recycled at its spawn. Returns true when it acted this tick.
function recycle(creep) {
    if (!creep.memory.recycle || creep.store.getUsedCapacity() > 0) return false;
    const spawn = Game.getObjectById(creep.memory.fromSpawn) || creep.pos.findClosestByRange(FIND_MY_SPAWNS);
    if (!spawn) return false;
    if (spawn.recycleCreep(creep) === ERR_NOT_IN_RANGE) creep.travelTo(spawn, { range: 1, maxRooms: 1 });
    return true;
}

// Where a distributor with the spawns and extensions full takes energy for the upgraders (below RCL8),
// or null. With a storage link (built third, at RCL6: base.builder.linkBuildOrder) it is that link
// beside the storage, while it is feeding the upgrade link (system.links.feedUpgrade: the upgrade link
// low with an upgrader by it), so the link carries the load across instead of the distributor walking
// it to the controller; otherwise nothing (the link is then everyone's first pick-up, overflowSource).
// Without one, the upgrade link itself, as before.
function upgradeDrop(creep) {
    const room = creep.room, links = require('system.links');
    if (!room.controller || room.controller.level >= 8) return null;
    const up = links.upgradeLink(room);
    if (!up) return null;
    const st = links.storageLink(room);
    if (st) return links.feedUpgrade(room) && st.store.getFreeCapacity(RESOURCE_ENERGY) > 0 ? st : null;
    return up;
}

// A load on its way to the upgrader link (or the storage link feeding it) is delivered before the distributor turns back to refill
// the spawns and extensions. The link run only happens with them full, and the choice was made
// again every tick: in E18S22 (RCL6) a spawn started as it neared the link, and it turned round
// with the load, again and again, and the link never got it. Only a room under attack, a full or
// missing link, or an empty creep ends the trip early. Returns true when it acted this tick.
function upLinkTrip(creep) {
    const id = creep.memory.upLink;
    if (!id) return false;
    const link = Game.getObjectById(id);
    if (!link || (creep.store[RESOURCE_ENERGY] || 0) <= 0 || (Memory.roomsUnderAttack || []).indexOf(creep.room.name) !== -1 ||
        link.store.getFreeCapacity(RESOURCE_ENERGY) <= 0) {
        delete creep.memory.upLink;
        return false;
    }
    const result = creep.transfer(link, RESOURCE_ENERGY);
    if (result === ERR_NOT_IN_RANGE) {
        require('creep.linkSeat').toLink(creep, link);
        return true;
    }
    delete creep.memory.upLink;
    return result === OK;
}

module.exports = {
    upgradeDrop,
    upLinkTrip,
    servicePowerSpawn,
    trackIdle,
    recycle,
    run: function(creep) {
        if (creep.ticksToLive <= creep.memory.deathWarn && creep.memory.priority != 'distributorNearDeath') {
            creep.memory.priority = 'distributorNearDeath';
        }
        trackIdle(creep);
        if (recycle(creep)) return;
        // The boost lab's XKHO2 and energy in a room short of a full lab set (system.defenseBoost).
        if (creep.memory.previousPriority != 'labWorker' && require('system.defenseBoost').loadLab(creep)) return;
        // A lab worker on loan, needed back for boosting: put the load away and go back at once.
        const boosts = require('system.guardBoosts');
        if (creep.memory.previousPriority == 'labWorker' && boosts.mineralsUrgent(creep.room)) {
            const carried = Object.keys(creep.store).find(r => creep.store[r] > 0);
            if (!carried) {
                creep.memory.priority = 'labWorker';
                return;
            }
            const home = [creep.room.storage, creep.room.terminal].find(s => s && s.store.getFreeCapacity(carried) > 0);
            if (home && creep.transfer(home, carried) === ERR_NOT_IN_RANGE) creep.travelTo(home);
            return;
        }
        if (servicePowerSpawn(creep)) return;
        // A lab worker on loan with the spawns and extensions full: nothing here for it. Put any load
        // away and go back to the labs. It used to top itself up and wait by the spawn, full, as a
        // distributor for good while its labs went without.
        if (creep.memory.previousPriority == 'labWorker' && creep.room.energyAvailable >= creep.room.energyCapacityAvailable) {
            const carried = Object.keys(creep.store).find(r => creep.store[r] > 0);
            if (!carried) {
                creep.memory.priority = 'labWorker';
                return;
            }
            const home = [creep.room.storage, creep.room.terminal].find(s => s && s.store.getFreeCapacity(carried) > 0);
            if (home && creep.transfer(home, carried) === ERR_NOT_IN_RANGE) creep.travelTo(home, { maxRooms: 1 });
            else if (!home) creep.memory.priority = 'labWorker';
            return;
        }
        // A terminal or factory being emptied to move (base.migrate): its energy to the storage, with
        // the spawns and extensions full. The lab worker carries its goods.
        if (creep.room.energyAvailable >= creep.room.energyCapacityAvailable && creep.room.storage) {
            const evac = require('base.migrate').evacuationEnergy(creep.room);
            if (evac) {
                const carried = Object.keys(creep.store).find(r => creep.store[r] > 0);
                if (carried) {
                    if (creep.transfer(creep.room.storage, carried) === ERR_NOT_IN_RANGE) creep.travelTo(creep.room.storage, { maxRooms: 1 });
                } else if (creep.withdraw(evac, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
                    creep.travelTo(evac, { maxRooms: 1 });
                }
                return;
            }
        }

        if (_.sum(creep.carry) <= 0) {
            if (creep.memory.previousPriority == 'labWorker' && creep.memory.hasDistributed) {
                creep.memory.priority = 'labWorker';
                return;
            }
            creep.memory.structureTarget = undefined;
            delete creep.memory.upLink;
            //Get from storage
            //Look for dropped energy to use
            let locatedTarget = false;
            if (creep.memory.groundEnergy) {
                let groundTarget = Game.getObjectById(creep.memory.groundEnergy)
                // A pile nobody can stand next to (room.reach) is given up.
                if (groundTarget && require('room.reach').reachable(groundTarget, creep)) {
                    if (creep.pickup(groundTarget) == ERR_NOT_IN_RANGE && groundTarget.amount >= 100) {
                        creep.travelTo(groundTarget, {
                            ignoreRoads: true
                        });
                        locatedTarget = true;
                    } else {
                        creep.memory.groundEnergy = undefined;
                    }
                } else {
                    creep.memory.groundEnergy = undefined;
                }
            }
            if (!locatedTarget && Memory.roomsUnderAttack.indexOf(creep.room.name) === -1) {
                let groundItems = creep.pos.findInRange(FIND_DROPPED_RESOURCES, 10, {
                    filter: (thisResource) => {
                        return (thisResource.resourceType == RESOURCE_ENERGY && thisResource.amount >= 100 && require('room.reach').reachable(thisResource, creep));
                    }
                });
                if (groundItems.length > 0) {
                    if (creep.pickup(groundItems[0]) == ERR_NOT_IN_RANGE) {
                        creep.travelTo(groundItems[0], {
                            ignoreRoads: true
                        });
                        creep.memory.groundEnergy = groundItems[0].id;
                        locatedTarget = true;
                    }
                }
            }
            if (!locatedTarget) {
                // The upgrade miner's overflow link first (creep.logistics), then its own link.
                const overflow = require('creep.logistics').overflowSource(creep);
                var linkTarget = overflow || undefined;
                if (!linkTarget && creep.memory.linkSource) {
                    linkTarget = Game.getObjectById(creep.memory.linkSource)
                }
                if (linkTarget && (linkTarget === overflow || linkTarget.energy >= 600)) {
                    const withdrawResult = creep.withdraw(linkTarget, RESOURCE_ENERGY);
                    if (withdrawResult == ERR_NOT_IN_RANGE) {
                        creep.travelTo(linkTarget, {
                            ignoreRoads: true
                        });
                    } else if (withdrawResult == OK) {
                        // Immediately start moving to distribution target
                        findAndMoveToDistributionTarget(creep);
                    }
                } else {
                    // The terminal first under attack or with the storage low (creep.logistics).
                    var storageTarget = getStorageTarget(creep);
                    if (storageTarget) {
                        const withdrawResult = creep.withdraw(storageTarget, RESOURCE_ENERGY);
                        if (withdrawResult == ERR_NOT_IN_RANGE) {
                            creep.travelTo(storageTarget, {
                                ignoreRoads: true
                            });
                        } else if (withdrawResult == OK) {
                            // Immediately start moving to distribution target
                            findAndMoveToDistributionTarget(creep);
                        }
                    }
                }
            }
        } else if (upLinkTrip(creep)) {
            // finishing the run to the upgrader link
        } else if (creep.room.energyAvailable < creep.room.energyCapacityAvailable) {
            if (creep.memory.previousPriority == 'labWorker' && !creep.memory.hasDistributed) {
                creep.memory.hasDistributed = true;
            }
            var savedTarget = Game.getObjectById(creep.memory.structureTarget);
            var getNewStructure = false;
            if (savedTarget && savedTarget.energy < savedTarget.energyCapacity) {
                const transferResult = creep.transfer(savedTarget, RESOURCE_ENERGY);
                if (transferResult == ERR_NOT_IN_RANGE) {
                    creep.travelTo(savedTarget);
                    placeRoadOnPath(creep);
                } else {
                    if (transferResult == OK) {
                        clearTravelMemory(creep);
                    }
                    creep.memory.structureTarget = undefined;
                    // Emptied by this transfer: head straight back to the energy source.
                    if (transferResult != OK || !returnIfEmptied(creep, savedTarget, { ignoreRoads: true })) {
                        getNewStructure = true;
                    }
                }
            } else if (savedTarget) {
                getNewStructure = true;
                creep.memory.structureTarget = undefined;
            }
            if (!creep.memory.structureTarget) {
                // Skip the structure just filled; its store does not update until next tick.
                var target = findEnergySink(creep, undefined, getNewStructure ? savedTarget.id : undefined);

                if (target) {
                    if (getNewStructure) {
                        creep.travelTo(target);
                        placeRoadOnPath(creep);
                        creep.memory.structureTarget = target.id;
                    } else {
                        const transferResult = creep.transfer(target, RESOURCE_ENERGY);
                        if (transferResult == ERR_NOT_IN_RANGE) {
                            creep.travelTo(target);
                            placeRoadOnPath(creep);
                            creep.memory.structureTarget = target.id;
                        } else if (transferResult == OK) {
                            clearTravelMemory(creep);
                            returnIfEmptied(creep, target, { ignoreRoads: true });
                        }
                    }
                }
            }
        } else if (creep.store[RESOURCE_ENERGY] > 0 && creep.memory.previousPriority != 'labWorker' && require('creep.supplier').strayTower(creep.room)) {
            // A tower off the core, out of the supplier's reach.
            const tower = require('creep.supplier').strayTower(creep.room);
            if (creep.transfer(tower, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) creep.travelTo(tower, { range: 1, maxRooms: 1 });
        } else if (creep.store[RESOURCE_ENERGY] > 0 && boosts.labNeedingEnergy(creep)) {
            // Spawns and extensions full: the energy the leased boost labs need (the lab worker
            // stays on the compounds).
            const lab = boosts.labNeedingEnergy(creep);
            if (creep.transfer(lab, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) creep.travelTo(lab);
        } else if ((Memory.roomsUnderAttack.indexOf(creep.room.name) == -1 && creep.room.terminal && creep.room.storage && creep.room.storage.store[RESOURCE_ENERGY] < 250000 && creep.room.terminal.store[RESOURCE_ENERGY] > require('system.siegeWatch').terminalEnergyGoal(creep.room) + 1000 &&
            !require('creep.logistics').reverses(creep.room, creep.room.terminal, creep.room.storage)) ||
            require('creep.logistics').storageShort(creep.room)) {
            // Also under attack while the storage is short: the supplier feeds the towers from it.
            // Not straight back after the terminal was topped up from the storage (logistics.reverses).
            if (creep.memory.previousPriority == 'labWorker' && !creep.memory.hasDistributed) {
                creep.memory.hasDistributed = true;
            }
            if (transferEnergy(creep, creep.room.storage)) require('creep.logistics').noteEnergyMove(creep.room, creep.room.terminal, creep.room.storage);
        } else if (upgradeDrop(creep)) {
            if (creep.memory.previousPriority == 'labWorker' && !creep.memory.hasDistributed) {
                creep.memory.hasDistributed = true;
            }
            const drop = upgradeDrop(creep);
            if (transferEnergy(creep, drop)) creep.memory.upLink = drop.id;   // committed: upLinkTrip
        } else if (_.sum(creep.carry) < creep.carryCapacity && !creep.memory.recycle) {
            if (creep.memory.previousPriority == 'labWorker' && !creep.memory.hasDistributed) {
                creep.memory.hasDistributed = true;
            }
            let linkTarget = creep.memory.linkSource ? Game.getObjectById(creep.memory.linkSource) : undefined;
            if (!withdrawEnergy(creep, linkTarget)) {
                let storageTarget = getStorageTarget(creep);
                if (storageTarget) {
                    withdrawEnergy(creep, storageTarget);
                }
            }
        } else {
            if (creep.memory.previousPriority == 'labWorker' && !creep.memory.hasDistributed) {
                creep.memory.hasDistributed = true;
            }
            var homeSpawn = Game.getObjectById(creep.memory.fromSpawn)
            if (homeSpawn) {
                const chokes = require('room.chokepoints');
                const nearHome = (x, y) => Math.max(Math.abs(x - homeSpawn.pos.x), Math.abs(y - homeSpawn.pos.y)) <= IDLE_RANGE;
                if (chokes.settling(creep, nearHome)) {
                    // on its way to the tile clearTile picked, out of range of the spawn or not
                } else if (!creep.pos.inRangeTo(homeSpawn, IDLE_RANGE)) {
                    // Wait nearby, not on the tiles next to the spawn: other idle creeps (the mule)
                    // want those too, and two creeps swapping over one tile never settle.
                    creep.travelTo(homeSpawn, { range: IDLE_RANGE });
                } else if (!chokes.clearTile(creep, nearHome)) {
                    // Off the storage's and terminal's tiles (clearTile: it waited beside E19N44's terminal). Then
                    // make sure you're not in the way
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
            }
        }

    }
};
