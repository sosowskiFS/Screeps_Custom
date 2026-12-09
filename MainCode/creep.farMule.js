const remoteMining = require('system.remoteMining');
const combat = require('combat.tactics');
const runtimeCache = require('runtime.cache');
let creep_farMule = {
    run: function(creep, doExcessWork) {
        if (remoteMining.cutOff(creep)) return;
        const targetFlag = remoteMining.target(creep);
        const carryUsed = getUsedCarry(creep);
        const carryCapacity = getCarryCapacity(creep);

        // Check if creep is near death
        if ((creep.ticksToLive <= creep.memory.deathWarn || creep.getActiveBodyparts(CARRY) <= 2) && creep.memory.priority != 'farMuleNearDeath') {
            creep.memory.priority = 'farMuleNearDeath';
        }

        // Determine if we should switch to storing mode (when carry is nearly full or when dying with resources)
        // Note: State switching also happens immediately after successful withdraw/transfer
        if (!creep.memory.storing && (carryUsed >= carryCapacity * 0.9 || (carryUsed > 0 && creep.ticksToLive <= 120))) {
            creep.memory.storing = true;
        } else if (creep.memory.storing && carryUsed == 0) {
            creep.memory.storing = false;
        }

        // Its remote on alert (everyone waits at home): whatever it has picked up comes home and is delivered.
        const workRoom = targetFlag ? targetFlag.pos.roomName : creep.memory.destination;
        if (!creep.memory.storing && carryUsed > 0 && workRoom && remoteMining.isDisabled(workRoom)) creep.memory.storing = true;

        // Stay out of fights our guards are not winning; only the outbound trip targets the remote room.
        if (combat.avoidDanger(creep, creep.memory.storing ? null : workRoom)) {
            return;
        }

        if (!creep.memory.storing) {
            // Mode: Go to remote room and collect energy

            // Energy lost in the mining room first: spill beside a full container (late or dead
            // mule), tombstones of haulers killed there, ruins. One shared lookup per room per tick.
            if (creep.room.name === workRoom && carryCapacity - carryUsed >= 100 && collectSalvage(creep)) {
                return;
            }
            
            // Find container target if not already set
            if (!creep.memory.containerTarget) {
                // Look for container near the flag
                const canDoScan = doExcessWork || (Game.time % 5 == 0);
                if (canDoScan && targetFlag && targetFlag.room) {
                    let containers = targetFlag.pos.findInRange(FIND_STRUCTURES, 3, {
                        filter: { structureType: STRUCTURE_CONTAINER }
                    });
                    if (containers.length > 0) {
                        creep.memory.containerTarget = containers[0].id;
                    }
                }
            }

            let targetContainer = Game.getObjectById(creep.memory.containerTarget);
            // Never on the miner's tile (minerTile): it steps off first.
            if (creep.room.name === workRoom && offMinerTile(creep, targetFlag, targetContainer)) {
                // stepped aside this tick
            } else if (targetContainer && creep.pos.isNearTo(targetContainer) && !readyToWithdraw(creep, targetContainer, carryCapacity - carryUsed)) {
                // Parked at a container the miner is still filling: wait instead of
                // paying for a small withdraw every tick.
            } else if (targetContainer) {
                // Withdraw from container
                let withdrawResult = creep.withdraw(targetContainer, RESOURCE_ENERGY);
                if (withdrawResult == ERR_NOT_IN_RANGE) {
                    creep.travelTo(targetContainer);
                } else if (withdrawResult == OK) {
                    // Successfully withdrew - check if we should switch to storing mode and start moving home immediately
                    if (getUsedCarry(creep) >= carryCapacity * 0.9) {
                        creep.memory.storing = true;
                        let storageUnit = Game.getObjectById(creep.memory.storageSource);
                        if (storageUnit) {
                            creep.travelTo(storageUnit);
                        } else {
                            creep.travelTo(new RoomPosition(25, 25, creep.memory.homeRoom));
                        }
                    }
                }
            } else {
                // No container yet: wait 2 tiles from the source (MINE_CLEAR), off its tiles, picking up
                // what the miner drops (collectSalvage) from there.
                if (targetFlag) {
                    creep.travelTo(targetFlag, { range: MINE_CLEAR });
                } else {
                    // Fallback: travel to destination room center
                    creep.travelTo(new RoomPosition(25, 25, creep.memory.destination));
                }
            }
        } else {
            // Mode: Return to home room and deposit energy
            
            let storageUnit = Game.getObjectById(creep.memory.storageSource);
            if (storageUnit) {
                // Transfer to storage
                let transferResult = creep.transfer(storageUnit, RESOURCE_ENERGY);
                if (transferResult == ERR_NOT_IN_RANGE) {
                    creep.travelTo(storageUnit);
                } else if (transferResult == OK) {
                    // Successfully transferred - check if we emptied our carry and start moving back to container immediately
                    if (getUsedCarry(creep) == 0) {
                        creep.memory.storing = false;
                        let targetContainer = Game.getObjectById(creep.memory.containerTarget);
                        if (targetContainer) {
                            creep.travelTo(targetContainer);
                        } else if (targetFlag) {
                            creep.travelTo(targetFlag);
                        } else {
                            creep.travelTo(new RoomPosition(25, 25, creep.memory.destination));
                        }
                    }
                }
            } else {
                // Travel to home room center to find storage
                creep.travelTo(new RoomPosition(25, 25, creep.memory.homeRoom));
            }
        }
    }
};

// The tiles a miner works from are its own: the container's tile (built, or a site beside the source), and
// with no container at all, every tile beside the source. A mule waiting there kept the miner out: shardSeason
// E18S21's source at 42,24 has one open tile beside it (41,23, its container site), and a mule waiting
// within 1 of the source stood on it while the miner stood 3 tiles off. True when it stepped away.
const MINE_CLEAR = 2;
function minerTile(creep, source, container) {
    if (container) return creep.pos.x === container.pos.x && creep.pos.y === container.pos.y;
    if (!creep.pos.inRangeTo(source, 1)) return false;
    return true;
}
function offMinerTile(creep, targetFlag, container) {
    const source = targetFlag && targetFlag.pos;
    if (!source || source.roomName !== creep.room.name) return false;
    if (!container) {
        const site = creep.pos.lookFor(LOOK_CONSTRUCTION_SITES).some(s => s.structureType === STRUCTURE_CONTAINER);
        if (!site && !minerTile(creep, source)) return false;
    } else if (!minerTile(creep, source, container)) return false;
    // Off it: to a tile that keeps the container in reach, if there is one; else out to MINE_CLEAR.
    const goal = container ? { pos: container.pos, range: 1 } : null;
    const terrain = creep.room.getTerrain();
    let best = null;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        const x = creep.pos.x + dx, y = creep.pos.y + dy;
        if ((!dx && !dy) || x < 1 || y < 1 || x > 48 || y > 48 || terrain.get(x, y) & TERRAIN_MASK_WALL) continue;
        const d = Math.max(Math.abs(x - source.x), Math.abs(y - source.y));
        if (goal ? (x === goal.pos.x && y === goal.pos.y) || Math.max(Math.abs(x - goal.pos.x), Math.abs(y - goal.pos.y)) > 1 : d < MINE_CLEAR) continue;
        if (creep.room.lookForAt(LOOK_CREEPS, x, y).length) continue;
        if (creep.room.lookForAt(LOOK_STRUCTURES, x, y).some(st => OBSTACLE_TYPES.includes(st.structureType))) continue;
        if (!best || d > best.d) best = { x, y, d };
    }
    if (best) creep.move(creep.pos.getDirectionTo(best.x, best.y));
    else creep.travelTo(source, { range: MINE_CLEAR + 1 });
    return true;
}
const OBSTACLE_TYPES = typeof OBSTACLE_OBJECT_TYPES !== 'undefined' ? OBSTACLE_OBJECT_TYPES : ['constructedWall', 'spawn', 'extension', 'link', 'storage', 'tower', 'observer', 'powerSpawn', 'lab', 'terminal', 'nuker', 'factory'];

// One withdraw per useful load. Takes whatever is there once enough has built up to
// fill the mule (or half a container), when the mule has waited 25 ticks, or when it
// must head home soon.
function readyToWithdraw(creep, container, freeCapacity) {
    const energy = container.store[RESOURCE_ENERGY];
    if (energy <= 0) {
        return false;
    }
    if (energy >= freeCapacity || energy >= CONTAINER_CAPACITY / 2 || creep.ticksToLive <= 150) {
        delete creep.memory.waitSince;
        return true;
    }
    if (!creep.memory.waitSince) {
        creep.memory.waitSince = Game.time;
    }
    if (Game.time - creep.memory.waitSince >= 25) {
        delete creep.memory.waitSince;
        return true;
    }
    return false;
}

const SALVAGE_MIN = 200;

function salvageIn(room) {
    const tick = runtimeCache.current();
    const cache = tick.remoteSalvage || (tick.remoteSalvage = Object.create(null));
    if (!cache[room.name]) {
        const list = runtimeCache.find(room, FIND_DROPPED_RESOURCES, {
            filter: r => r.resourceType === RESOURCE_ENERGY && r.amount >= SALVAGE_MIN
        });
        for (const type of [FIND_TOMBSTONES, FIND_RUINS]) {
            for (const holder of runtimeCache.find(room, type)) {
                if (holder.store[RESOURCE_ENERGY] >= SALVAGE_MIN) list.push(holder);
            }
        }
        cache[room.name] = list;
    }
    return cache[room.name];
}

function collectSalvage(creep) {
    const list = salvageIn(creep.room);
    if (!list.length) return false;
    const target = creep.pos.findClosestByRange(list);
    if (!target) return false;
    const result = target.amount !== undefined ? creep.pickup(target) : creep.withdraw(target, RESOURCE_ENERGY);
    if (result === ERR_NOT_IN_RANGE) {
        creep.travelTo(target, { maxRooms: 1 });
    }
    return result === OK || result === ERR_NOT_IN_RANGE;
}

function getUsedCarry(creep) {
    if (creep.store && creep.store.getUsedCapacity) {
        return creep.store.getUsedCapacity();
    }
    return _.sum(creep.carry);
}

function getCarryCapacity(creep) {
    if (creep.store && creep.store.getCapacity) {
        return creep.store.getCapacity();
    }
    return creep.carryCapacity;
}

creep_farMule.offMinerTile = offMinerTile;
module.exports = creep_farMule;
