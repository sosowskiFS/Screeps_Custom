const runtimeCache = require('runtime.cache');
const shelter = require('defense.shelter');
const BOOST_MIN_LIFE = 1000;     // two thirds of a life: what is left of it once the attack is over goes into the walls all the same
const NPC = new Set(['Invader', 'Source Keeper']);
// Hostile creeps of another player (not NPCs, not whitelisted) in the room.
function playerAttack(room) {
    const white = Memory.whiteList || [];
    return runtimeCache.find(room, FIND_HOSTILE_CREEPS).some(c => c.owner && !NPC.has(c.owner.username) && !white.includes(c.owner.username));
}
var creep_repair = {

    BOOST_MIN_LIFE,
    /** @param {Creep} creep **/
    run: function(creep) {
        if (creep.ticksToLive <= creep.memory.deathWarn && creep.memory.priority != 'repairNearDeath') {
            creep.memory.priority = 'repairNearDeath';
        }
        // Under attack: repairs only from tiles no attacker can hit (combat.tactics.guardRepairs).
        if (require('combat.tactics').guardRepairs(creep)) return;   // stepped out of an attacker's reach

        // Repair boosts (XLH2O) only while the room is under attack by a player (not NPC invaders),
        // and only for a repairer with BOOST_MIN_LIFE ticks or more left to use them: they used to be
        // spent on every repairer the moment a lab held them. An unboosted repairer still boosts if
        // such an attack starts during its life.
        const attacked = Memory.roomsUnderAttack.indexOf(creep.room.name) != -1;
        // (Or a nuke is coming that repairers alone can't get ready for: defense.nukes.behind.)
        if (((attacked && playerAttack(creep.room)) || require('defense.nukes').behind(creep.room)) && !creep.memory.hasBoosted && (creep.ticksToLive || 0) >= BOOST_MIN_LIFE && creep.room.controller.level >= 6 && Memory.labList[creep.room.name].length >= 3 && !creep.memory.previousPriority) {
            var mineralCost = creep.getActiveBodyparts(WORK) * LAB_BOOST_MINERAL;
            var energyCost = creep.getActiveBodyparts(WORK) * LAB_BOOST_ENERGY;
            var repairLab = runtimeCache.find(creep.room, FIND_MY_STRUCTURES, {
                filter: (structure) => (structure.structureType == STRUCTURE_LAB && structure.mineralType == RESOURCE_CATALYZED_LEMERGIUM_ACID)
            });
            if (repairLab.length && repairLab[0].mineralAmount >= mineralCost && repairLab[0].energy >= energyCost) {
                const result = repairLab[0].boostCreep(creep);
                if (result == ERR_NOT_IN_RANGE) {
                    creep.travelTo(repairLab[0]);
                    return;
                }
                creep.memory.hasBoosted = true;   // boosted, or it cannot be: work
                if (result == OK) return;
            }
        }
        {
            let repairRange = 2;
            if (attacked) {
                repairRange = 3;
            }

            // The room nearly dry with batteries to crack: one of them hauls for the factory (system.batteries).
            if (attacked && require('system.batteries').helpHaul(creep)) return;
            // Out of energy: what lies in front of the walls before the storage's (defense.loot).
            if (attacked && playerAttack(creep.room) && require('defense.loot').fetch(creep)) return;

            if (creep.carryCapacity > 0) {
                findNewTarget(creep, getUsedCarry(creep), repairRange);
            } else {
                creep.suicide();
            }
        }
    }
};

// Under attack: the barrier under fire that falls soonest (combat.intel.barriersUnderFire), if it is
// within FIRE_HORIZON ticks of breaking: any real fire, not a stray hit or one long over. (It was 3,000:
// W1N6's 9M rampart taking 2,300 a tick was 3,900 off, and an untouched one a little lower came first.) The room's repair target is its least-hit structure, re-picked
// every 50 ticks: the rampart a quad was wearing down at 2,800 a tick became it only once it was the
// weakest, and up to 50 ticks late. A repairer already on a barrier under fire keeps it while that falls
// within FIRE_KEEP of the soonest, so they don't swing between two alike. Returns an id to switch to, or null.
const FIRE_HORIZON = 25000;
const FIRE_URGENT = 3000;       // ahead of the ramparts against a nuke too
const FIRE_KEEP = 1.5;
function fireTarget(creep) {
    if (!creep.room || (Memory.roomsUnderAttack || []).indexOf(creep.room.name) === -1) return null;
    // (Only those it gets to without going out among them: defense.shelter.)
    // The base's walls before a rampart over a link outside them.
    const all = require('combat.intel').barriersUnderFire(creep.room).filter(b => shelter.reaches(creep, b.structure));
    const list = all.some(b => !b.out) ? all.filter(b => !b.out) : all;
    if (!list.length || list[0].ttb > FIRE_HORIZON || list[0].id === creep.memory.structureTarget) return null;
    const mine = list.find(b => b.id === creep.memory.structureTarget);
    if (mine && mine.ttb <= list[0].ttb * FIRE_KEEP) return null;
    return list[0].id;
}

// Is this barrier one attackers are about to break? (fireTarget answers null for the one the creep is on.)
function urgent(creep, id) {
    if (!id || (Memory.roomsUnderAttack || []).indexOf(creep.room.name) === -1) return false;
    const mine = require('combat.intel').barriersUnderFire(creep.room).find(b => b.id === id);
    return !!mine && mine.ttb <= FIRE_URGENT;
}

// A room under attack by a player and short of energy: only the walls it is about are kept up, those being hit (fireTarget) and
// any under SAVE_HITS. shardX W1N9 (2026-12-30): 41,000 energy of the last 100,000 went into ramparts of 6-7M hits nobody was
// near, 40,000 into those under fire. Repairers with nothing to do keep out of the way, their energy with them.
const SAVE_BELOW = 150000;
const SAVE_HITS = 3e6;
function saving(room) {
    if (!room || !room.storage || (Memory.roomsUnderAttack || []).indexOf(room.name) === -1 || !playerAttack(room)) return false;
    const stored = s => (s && s.store && s.store[RESOURCE_ENERGY]) || 0;
    return stored(room.storage) + stored(room.terminal) < SAVE_BELOW;
}
// Is there anything here to repair now, while saving?
function dueNow(room, structure) {
    if (!structure || !saving(room)) return true;
    return structure.hits < SAVE_HITS || require('combat.intel').barriersUnderFire(room).some(b => b.id === structure.id && b.ttb <= FIRE_HORIZON);
}
function anyDue(room) {
    if (!saving(room) || require('defense.nukes').behind(room)) return true;
    if (require('combat.intel').barriersUnderFire(room).some(b => b.ttb <= FIRE_HORIZON)) return true;
    const pick = Memory.repairTarget && Memory.repairTarget[room.name] && Game.getObjectById(Memory.repairTarget[room.name]);
    return !!pick && pick.hits < SAVE_HITS;
}

function findNewTarget(creep, creepEnergy, repairRange) {
    if (!anyDue(creep.room) && creep.memory.previousPriority !== 'mule') {
        creep.memory.structureTarget = undefined;
        require('combat.tactics').parkAtHome(creep);
        return;
    }
    const held = creep.memory.structureTarget && Game.getObjectById(creep.memory.structureTarget);
    if (held && held.hits !== undefined && !dueNow(creep.room, held)) creep.memory.structureTarget = undefined;
    if (creepEnergy > 0) {
        const fire = fireTarget(creep);
        // A nuke coming: the ramparts against it before any other repair (defense.nukes), but for a barrier about to fall.
        if (!urgent(creep, fire || creep.memory.structureTarget) && require('defense.nukes').work(creep)) { creep.memory.structureTarget = undefined; return; }
        if (fire) creep.memory.structureTarget = fire;
    }
    if (creepEnergy <= 0) {
        creep.memory.structureTarget = undefined;
        if (creep.memory.previousPriority && creep.memory.previousPriority == 'mule') {
            creep.memory.priority = "mule";
        } else {
            //Get from storage
            var storageTarget = creep.room.storage;
            const overflow = require('creep.logistics').overflowSource(creep);   // the upgrade miner's overflow link first
            const home = require('creep.logistics').homeEnergy(creep.room, 200);   // the terminal first under attack
            if (overflow) {
                storageTarget = overflow;
            } else if (home && home === creep.room.terminal) {
                storageTarget = home;
            } else if (creep.room.terminal && storageTarget && storageTarget.store[RESOURCE_ENERGY] < 250000 && creep.room.terminal.store[RESOURCE_ENERGY] > require('system.siegeWatch').terminalEnergyGoal(creep.room) + 1000) {
                storageTarget = creep.room.terminal;
            }
            if (storageTarget && storageTarget.store[RESOURCE_ENERGY] >= 200 && creep.store.getFreeCapacity(RESOURCE_ENERGY) > 0) {
                var withdrawResult = creep.withdraw(storageTarget, RESOURCE_ENERGY);
                if (withdrawResult == ERR_NOT_IN_RANGE) {
                    creep.travelTo(storageTarget, {
                        maxRooms: 1
                    });
                } else if (withdrawResult == OK) {
                    assignRepairTargetAndAct(creep, repairRange);
                }
            } else if (storageTarget) {
                var spawnTarget = Game.getObjectById(creep.memory.fromSpawn);
                if (spawnTarget && !creep.pos.inRangeTo(spawnTarget, 3)) {
                    creep.travelTo(spawnTarget, {
                        maxRooms: 1,
                        range: 3
                    });
                }
            }
        }
    } else if (creep.memory.structureTarget) {
        let doRepair = true;
        if (creep.memory.previousPriority == 'mule' && getEnergyCarry(creep) > 300 && require('system.links').upgradeLink(creep.room)) {
            let upgraderLink = require('system.links').upgradeLink(creep.room);
            if (upgraderLink && upgraderLink.energy < 100 && getEnergyCarry(creep) > 0 && upgraderLink.store.getFreeCapacity(RESOURCE_ENERGY) > 0) {
                doRepair = false;
                creep.memory.priority = 'mule';
                creep.memory.structureTarget = upgraderLink.id;
                if (creep.transfer(upgraderLink, RESOURCE_ENERGY) == ERR_NOT_IN_RANGE) {
                    require('creep.linkSeat').toLink(creep, upgraderLink);
                }
            }
        }
        if (doRepair) {
            let thisStructure = Game.getObjectById(creep.memory.structureTarget);
            if (thisStructure && !shelter.reaches(creep, thisStructure)) {
                creep.memory.structureTarget = undefined;       // cut off from it since: another, below
            } else if (thisStructure) {
                if (thisStructure.hits == thisStructure.hitsMax) {
                    //No repair needed, clear for reassignment
                    Memory.repairTarget[creep.room.name] = undefined;
                    creep.memory.structureTarget = undefined;
                } else {
                    //If using last bit of energy this tick, find new target
                    if (thisStructure.hits < thisStructure.hitsMax && getEnergyCarry(creep) > 0) {
                        let repairResult = creep.repair(thisStructure);
                        const settleReach = (x, y) => Math.max(Math.abs(x - thisStructure.pos.x), Math.abs(y - thisStructure.pos.y)) <= (repairRange || 1);
                        if (repairResult == ERR_NOT_IN_RANGE) {
                            // (on its way round to a free tile in reach of it: carry on, room.chokepoints.settling)
                            if (!require('room.chokepoints').settling(creep, settleReach)) creep.travelTo(thisStructure, {
                                maxRooms: 1,
                                range: repairRange
                            });
                        } else if (repairResult == OK) {
                            require('traveler').Traveler.noteWork(creep);
                            // Repairing from beside the storage or terminal: on to a free tile still in reach of it
                            // (room.chokepoints.clearTile). One sat on E19N44's storage miner's tile for 100+ ticks.
                            const reach = repairRange || 1;
                            const inReach = (x, y) => Math.max(Math.abs(x - thisStructure.pos.x), Math.abs(y - thisStructure.pos.y)) <= reach;
                            if (require('room.chokepoints').clearTile(creep, inReach)) {
                                // moving off
                            } else if (require('traveler').Traveler.giveWay(creep, inReach)) {
                                // A stuck creep asked for this tile: swapped (every tick; it used to listen
                                // only every 5th, and shardX E23N31's base roads jammed behind repairers).
                            } else if (Game.time % 5 == 0) {
                                creep.travelTo(thisStructure, {
                                    maxRooms: 1,
                                    range: repairRange
                                });
                            }
                        }
                        if (repairResult == OK && creepEnergy <= creep.getActiveBodyparts(WORK)) {
                            creep.memory.structureTarget = undefined;
                        }
                    }
                }
            } else {
                Memory.repairTarget[creep.room.name] = undefined;
                creep.memory.structureTarget = undefined;
            }
        }
    }

    // Carrying energy with no target (also the case the if/else above skips): pick one, or upgrade.
    if (!creep.memory.structureTarget && creepEnergy > 0) {
        assignRepairTargetAndAct(creep, repairRange);
    }
}

function assignRepairTargetAndAct(creep, repairRange) {
    const fire = fireTarget(creep);
    const fireStructure = fire && Game.getObjectById(fire);
    if (fireStructure && getEnergyCarry(creep) > 0) {
        creep.memory.structureTarget = fire;
        if (creep.repair(fireStructure) == ERR_NOT_IN_RANGE) creep.travelTo(fireStructure, { maxRooms: 1, range: repairRange || 1 });
        return;
    }
    // The room's pick out of its reach while the room is attacked (outside the walls, or in another walled pocket): the weakest
    // wall within it.
    const pick = Memory.repairTarget[creep.room.name] && Game.getObjectById(Memory.repairTarget[creep.room.name]);
    if (pick && getEnergyCarry(creep) > 0 && !shelter.reaches(creep, pick)) {
        const wall = shelter.wallFor(creep);
        if (wall) {
            creep.memory.structureTarget = wall.id;
            if (creep.repair(wall) == ERR_NOT_IN_RANGE) creep.travelTo(wall, { maxRooms: 1, range: repairRange || 1 });
        } else require('traveler').Traveler.giveWay(creep);
        return;
    }
    if (pick && !dueNow(creep.room, pick)) {
        require('traveler').Traveler.giveWay(creep);
        return;
    }
    if (Memory.repairTarget[creep.room.name]) {
        let closestDamagedStructure = Game.getObjectById(Memory.repairTarget[creep.room.name]);
        if (closestDamagedStructure && closestDamagedStructure.hits < closestDamagedStructure.hitsMax && getEnergyCarry(creep) > 0) {
            creep.memory.structureTarget = Memory.repairTarget[creep.room.name];
            if (creep.repair(closestDamagedStructure) == ERR_NOT_IN_RANGE) {
                creep.travelTo(closestDamagedStructure, {
                    maxRooms: 1,
                    range: repairRange || 1
                });
            }
        } else if (!closestDamagedStructure || closestDamagedStructure.hits == closestDamagedStructure.hitsMax) {
            Memory.repairTarget[creep.room.name] = undefined;
        }
    } else if (!upgradeIdle(creep)) {
        // No repair target found: out of the way of creeps asking for this tile.
        require('traveler').Traveler.giveWay(creep);
    }
}

// Nothing to repair: the energy carried goes into the controller instead of standing idle (young
// rooms cap their ramparts, so E18S22's repairers sat by the storage with 200-450 energy each).
// Below RCL8 only (RCL8's 15 a tick is the upgraders' and upkeep's), not while the room is under
// attack (stay by the defences), and not when the room has nothing to spare (energyFlow budget < 0).
// The next refill comes from the storage as for repairs; a repair target, once picked, comes first.
function upgradeIdle(creep) {
    const controller = creep.room.controller;
    if (!controller || !controller.my || controller.level >= 8 || controller.upgradeBlocked) return false;
    if (getEnergyCarry(creep) <= 0 || (Memory.roomsUnderAttack || []).indexOf(creep.room.name) !== -1) return false;
    const spare = require('system.energyFlow').budget(creep.room);
    if (spare !== null && spare < 0) return false;
    const result = creep.upgradeController(controller);
    if (result === ERR_NOT_IN_RANGE) {
        creep.travelTo(controller, { maxRooms: 1, range: 3 });
    } else if (result === OK) {
        require('traveler').Traveler.giveWay(creep, (x, y) => Math.max(Math.abs(x - controller.pos.x), Math.abs(y - controller.pos.y)) <= 3);
    } else {
        return false;
    }
    return true;
}

function getUsedCarry(creep) {
    if (creep.store && creep.store.getUsedCapacity) {
        return creep.store.getUsedCapacity();
    }
    return _.sum(creep.carry);
}

function getEnergyCarry(creep) {
    if (creep.store && creep.store.getUsedCapacity) {
        return creep.store.getUsedCapacity(RESOURCE_ENERGY) || 0;
    }
    return creep.carry[RESOURCE_ENERGY] || 0;
}

creep_repair.playerAttack = playerAttack;
creep_repair.saving = saving;
creep_repair.anyDue = anyDue;
creep_repair.BOOST_MIN_LIFE = BOOST_MIN_LIFE;
creep_repair.fireTarget = fireTarget;
creep_repair.upgradeIdle = upgradeIdle;
module.exports = creep_repair;
