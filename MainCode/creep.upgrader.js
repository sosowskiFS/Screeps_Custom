const runtimeCache = require('runtime.cache');
const speech = require('creep.speech');
const { placeRoadOnPath, clearTravelMemory } = require('creep.movement');
const maintenance = require('system.maintenance');

const IDLE_SAYINGS = ["☝😼", "👌😹"];

var creep_upgrader = {

    /** @param {Creep} creep **/
    run: function(creep) {
        if (creep.ticksToLive <= creep.memory.deathWarn && creep.memory.priority != 'upgraderNearDeath') {
            creep.memory.priority = 'upgraderNearDeath';
        }

        // RCL8 upkeep upgrader: retire once the downgrade timer is topped up.
        if (creep.memory.upkeep && maintenance.upkeepDone(creep.room.controller)) {
            creep.suicide();
            return;
        }

        // Under attack: the energy is for towers and repairs; it waits unless the controller's
        // timer is critical (maintenance.attackHold).
        if (creep.room.name === (creep.memory.homeRoom || creep.room.name) && maintenance.attackHold(creep.room)) {
            return;
        }

        // Any lab: a room below RCL8 has its one boost lab, holding XGH2O while quiet (system.xBoost.labMineral).
        // Not a shardX room at RCL8 (system.xBoost.upgradeBoostUsed): its XGH2O goes to rooms still climbing.
        // Only a new upgrader boosts (in its first BOOST_WAIT ticks): XGH2O is scarce, and a full life
        // gets the most upgrading out of each unit. One that gave up doesn't come back for it later.
        const xBoost = require('system.xBoost');
        let boostPending = false;
        if (!creep.memory.hasBoosted && creep.room.controller.level >= 6 && ((Memory.labList && Memory.labList[creep.room.name]) || []).length >= 1 &&
            !creep.memory.previousPriority && xBoost.upgradeBoostUsed(creep.room)) {
            var mineralCost = creep.getActiveBodyparts(WORK) * LAB_BOOST_MINERAL;
            var energyCost = creep.getActiveBodyparts(WORK) * LAB_BOOST_ENERGY;
            var upgradeLab = runtimeCache.find(creep.room, FIND_MY_STRUCTURES, {
                filter: (structure) => (structure.structureType == STRUCTURE_LAB && structure.mineralType == RESOURCE_CATALYZED_GHODIUM_ACID)
            });
            const ready = upgradeLab.find(lab => lab.mineralAmount >= mineralCost && lab.energy >= energyCost);
            if (ready) {
                creep.travelTo(ready);
                if (ready.boostCreep(creep) == OK) {
                    creep.memory.hasBoosted = true;
                } else {
                    creep.memory.hasBoosted = false;
                }
                return;
            }
            // A flex boost lab being switched to XGH2O (system.labLayout): upgrade meanwhile, for
            // BOOST_WAIT ticks at most.
            const layout = require('system.labLayout');
            const young = (creep.ticksToLive || 0) > CREEP_LIFE_TIME - layout.BOOST_WAIT;
            // The one boost lab of a room below a full lab set being loaded with it (system.defenseBoost) too.
            const pending = layout.boostPending(creep.room, RESOURCE_CATALYZED_GHODIUM_ACID, mineralCost) ||
                require('system.defenseBoost').upgradePending(creep.room, mineralCost, energyCost);
            if (!(young && pending)) {
                creep.memory.hasBoosted = true;
                return;
            }
            boostPending = true;
        }
        if (!creep.memory.hasBoosted && !boostPending) {
            creep.memory.hasBoosted = true;
        }

        const carriedEnergy = creep.store[RESOURCE_ENERGY];
        const workParts = creep.memory.workParts || (creep.memory.workParts = creep.getActiveBodyparts(WORK));

        let attemptedTravel = false, upgrading = false;
        if (carriedEnergy > 0) {
            const result = creep.upgradeController(creep.room.controller);
            upgrading = result === OK;
            if (result == ERR_NOT_IN_RANGE) {
                attemptedTravel = true;
                creep.travelTo(Game.flags[creep.room.name + "Controller"] || creep.room.controller, {
                    maxRooms: 1,
                    stuckValue: 4
                });
            } else {
                speech.say(creep, IDLE_SAYINGS[Game.time % 2], true);
                clearTravelMemory(creep);
            }
        }

        if (carriedEnergy <= workParts && !attemptedTravel) {
            var linkTarget = Game.getObjectById(creep.memory.linkSource);
            if (linkTarget && linkTarget.store[RESOURCE_ENERGY] > 0 && creep.withdraw(linkTarget, RESOURCE_ENERGY) == ERR_NOT_IN_RANGE) {
                attemptedTravel = true;
                creep.travelTo(linkTarget, {
                    maxRooms: 1,
                    stuckValue: 4
                });
            }

            if (!creep.memory.travelDistance && creep.memory._trav && creep.memory._trav.path) {
                creep.memory.travelDistance = creep.memory._trav.path.length;
                creep.memory.deathWarn = (creep.memory.travelDistance + _.size(creep.body) * 3) + 15;
            }
        }

        // In position (next to its link within reach of the controller, or upgrading wherever it upgrades
        // from without a link): parked.
        // Other creeps can't swap it aside or path through it, and it doesn't step aside for them.
        // Upgraders and helpers kept pushing working upgraders off their spot by the link to upgrade
        // there themselves, and the room's upgrading slowed instead of adding up.
        const link = creep.memory.linkSource && Game.getObjectById(creep.memory.linkSource);
        const inRange = creep.pos.inRangeTo(creep.room.controller, 3);
        const placed = link ? creep.pos.isNearTo(link) && inRange : upgrading;   // by the link: also while it refills
        // Not parked on a choke (room.chokepoints): a tile beside the link (or in range) that is not one.
        const chokes = require('room.chokepoints');
        const fits = (x, y) => Math.max(Math.abs(x - creep.room.controller.pos.x), Math.abs(y - creep.room.controller.pos.y)) <= 3 &&
            (!link || Math.max(Math.abs(x - link.pos.x), Math.abs(y - link.pos.y)) <= 1);
        if (placed && !attemptedTravel && chokes.stepOff(creep, fits)) delete creep.memory.onPoint;
        else if (placed && !attemptedTravel) creep.memory.onPoint = true;
        else delete creep.memory.onPoint;

        // Only creeps standing still next to others can be in someone's way.
        if (Game.time % 5 == 0 && !attemptedTravel && !creep.memory.onPoint) {
            let talkingCreeps = creep.pos.findInRange(FIND_MY_CREEPS, 1, {
                filter: (thisCreep) => (creep.id != thisCreep.id && thisCreep.saying && thisCreep.saying.indexOf(";") > 0)
            });
            if (talkingCreeps.length) {
                let coords = talkingCreeps[0].saying.split(";");
                if (coords.length == 2 && creep.pos.x == parseInt(coords[0]) && creep.pos.y == parseInt(coords[1])) {
                    //Standing in the way of a creep
                    creep.move(creep.pos.getDirectionTo(talkingCreeps[0].pos));
                    creep.say("💦", true);
                }
            }
        }

        // placeRoadOnPath is a no-op without an active path, so idle upgraders skip it.
        if (Game.time % 3 == 0) {
            placeRoadOnPath(creep);
        }
    }
};

module.exports = creep_upgrader;
