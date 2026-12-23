var creep_miner = {

    /** @param {Creep} creep **/
    run: function(creep) {
        //TEMP - For setting current creep memory after uploading change.
        /*if (!creep.memory.minePower) {
            let totalWork = 0
            eCreep.body.forEach(function(thisPart) {
                if (thisPart.type = WORK) {
                    totalWork++;
                }
            });
            creep.memory.minePower = totalWork * HARVEST_POWER;
        }*/

        if (creep.ticksToLive <= creep.memory.deathWarn && creep.memory.priority != 'minerNearDeath') {
            creep.memory.priority = 'minerNearDeath';
            creep.memory.jobSpecific = creep.memory.jobSpecific + 'NearDeath';
        }

        // Near death its job reads 'storageMinerNearDeath': still the same tile (it used to find no
        // flag, stop short of its tile and stand in the way for the rest of its life).
        const job = String(creep.memory.jobSpecific || '').replace(/NearDeath$/, '');
        let minerFlag = Game.flags[creep.room.name + job];
        // A second miner for a tile with a healthy miner on it can only stand in the way (shardX E19N44's
        // blocked the one corridor through the base, and every creep behind it, for hundreds of ticks).
        // A replacement waits for one near death as before.
        if (creep.memory.surplus || (minerFlag && !creep.memory.atSpot && creep.memory.priority === 'miner' && tileTaken(creep, minerFlag))) {
            creep.memory.surplus = 1;
            require('creep.recall').recall(creep);
            return;
        }
        if (minerFlag && !creep.memory.atSpot) {
            creep.memory.ignoreTravel = true;
            if (creep.pos.x != minerFlag.pos.x || creep.pos.y != minerFlag.pos.y) {
                relieve(creep, minerFlag);
                creep.travelTo(minerFlag, {
                    maxRooms: 1
                });
            } else {
                creep.memory.atSpot = true;
            }
        }
        //Creep will immediately harvest and store mined materials
        let mineTarget = Game.getObjectById(creep.memory.mineSource);
        if (mineTarget) {
            if (creep.harvest(mineTarget) == ERR_NOT_IN_RANGE && !creep.memory.ignoreTravel) {
                creep.travelTo(mineTarget, {
                    maxRooms: 1
                });
            }

            if (!creep.memory.travelDistance && creep.memory._trav && creep.memory._trav.path) {
                creep.memory.travelDistance = creep.memory._trav.path.length;
                creep.memory.deathWarn = (creep.memory.travelDistance + _.size(creep.body) * 3) + 15;
            }

            if (creep.store.getFreeCapacity(RESOURCE_ENERGY) <= creep.memory.minePower) {
                let storageTarget = Game.getObjectById(creep.memory.linkSource);
                let transferTarget = storageTarget;
                if (job == 'upgradeMiner') {
                    // Any link beside it, the one with most room (system.links sends each on to a
                    // receiver); its assigned link when none is beside it.
                    const best = adjacentLinks(creep).filter(l => l.store.getFreeCapacity(RESOURCE_ENERGY) > 0)
                        .sort((a, b) => b.store.getFreeCapacity(RESOURCE_ENERGY) - a.store.getFreeCapacity(RESOURCE_ENERGY))[0];
                    if (best) transferTarget = best;
                }

                if (transferTarget && creep.transfer(transferTarget, RESOURCE_ENERGY) == ERR_NOT_IN_RANGE && !creep.memory.ignoreTravel) {
                    creep.travelTo(transferTarget);
                }
            }

        }
    }
};

// Another miner with the same job, at work on the tile, and not near death.
function tileTaken(creep, flag) {
    if (creep.pos.x === flag.pos.x && creep.pos.y === flag.pos.y) return false;
    const job = creep.memory.jobSpecific;
    return flag.pos.lookFor(LOOK_CREEPS).some(c => c !== creep && c.my && c.memory && c.memory.atSpot &&
        c.memory.priority === 'miner' && c.memory.jobSpecific === job);
}

// The replacement is beside the tile: the old one, near death, goes now. The new one used to wait out its last
// ticks next to it, and never gave way (walking at the tile every tick, it always counted as moving). shardX
// E19N44's tile is reached by the base's one lane: 40-50 ticks at every change, and with five haulers arriving
// in it the whole core stood still (tick 9,570,655). True when it went.
function relieve(creep, flag) {
    if (creep.spawning || creep.memory.priority !== 'miner' || Math.max(Math.abs(creep.pos.x - flag.pos.x), Math.abs(creep.pos.y - flag.pos.y)) > 1) return false;
    const job = creep.memory.jobSpecific;
    const old = flag.pos.lookFor(LOOK_CREEPS).find(c => c !== creep && c.my && c.memory && c.memory.atSpot &&
        c.memory.priority === 'minerNearDeath' && String(c.memory.jobSpecific || '').replace(/NearDeath$/, '') === job);
    return !!old && old.suicide() === OK;
}

// Links within 1 of the miner on its spot (ids cached ADJ_TTL ticks).
const ADJ_TTL = 500;
function adjacentLinks(creep) {
    if (!creep.memory.atSpot) return [];
    const m = creep.memory;
    if (!m.adj || Game.time - (m.adjAt || 0) >= ADJ_TTL) {
        m.adj = require('runtime.cache').find(creep.room, FIND_MY_STRUCTURES, { filter: { structureType: STRUCTURE_LINK } })
            .filter(l => creep.pos.isNearTo(l)).map(l => l.id);
        m.adjAt = Game.time;
    }
    return m.adj.map(id => Game.getObjectById(id)).filter(Boolean);
}
creep_miner.adjacentLinks = adjacentLinks;

module.exports = creep_miner;