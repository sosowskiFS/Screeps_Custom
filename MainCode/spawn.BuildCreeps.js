const runtimeCache = require('runtime.cache');
const defenseWatch = require('defense.watch');
var spawn_BuildCreeps = {
    run: function(spawn, bestWorker, thisRoom, RoomCreeps, energyIndex) {

        const roomName = thisRoom.name;
        const strSources = Memory.sourceList[roomName] || [];
        // Bodies are sized to the energy on hand (this tick's budget), not the room's full capacity:
        // a young room spawns as soon as it can afford a useful body instead of waiting for every
        // extension to fill. Only creeps homed here count as the room's own: visiting helpers and
        // guards used to hide that it had none (shardX E29N36 sat at 400/400 spawning nothing).
        const budget = Memory.CurrentRoomEnergy[energyIndex] || 0;
        const ownCreeps = RoomCreeps.filter(c => c && c.memory && c.memory.homeRoom === roomName).length;
        const firstSource = strSources[0];
        const secondSource = strSources[1];

        let harvesterCount = 0;
        let builderCount = 0;
        let upgraderCount = 0;
        let repairerCount = 0;
        let supplierCount = 0;
        let distributorCount = 0;
        let defenderCount = 0;
        let assignedSlot1Count = 0;
        let assignedSlot2Count = 0;

        for (let i = 0; i < RoomCreeps.length; i++) {
            const creep = RoomCreeps[i];
            if (!creep || !creep.memory) {
                continue;
            }

            const priority = creep.memory.priority;
            if (priority == 'harvester') {
                harvesterCount++;
                if (firstSource && creep.memory.sourceLocation == firstSource) {
                    assignedSlot1Count++;
                } else if (secondSource && creep.memory.sourceLocation == secondSource) {
                    assignedSlot2Count++;
                }
            } else if (priority == 'builder') {
                builderCount++;
            } else if (priority == 'upgrader') {
                upgraderCount++;
            } else if (priority == 'repair' && creep.memory.homeRoom === roomName) {
                repairerCount++;
            } else if (priority == 'supplier') {
                supplierCount++;
            } else if (priority == 'distributor') {
                distributorCount++;
            } else if (priority == 'defender') {
                defenderCount++;
            }
        }

        // Dynamic creep limits based on room level and available energy.
        // Harvesters: every source mined to 5 WORK (its full 10 energy/tick). Early bodies (RCL1-2)
        // are too small for 5 WORK, so a source gets more harvesters until it has 5 WORK or no
        // free tile left; one harvester per source used to leave a third or more unmined.
        // Bootstrap (no storage, no container at any source yet): nothing can be picked up but what
        // a harvester carries, so harvesters are carrying generalists (harvest, fill the spawn, build,
        // upgrade) and no distributor or upgrader is made yet; see bootstrap() below.
        const bootstrap = isBootstrap(thisRoom, strSources);
        // Helpers here short of a source tile lately (creep.helper.helperDemand): no more carrying harvesters.
        const harvestSource = bootstrap ? (require('creep.helper').helperDemand(thisRoom, 50) ? undefined : bootstrapSource(thisRoom, strSources, RoomCreeps))
            : sourceShortOfWork(thisRoom, strSources, RoomCreeps);
        // Harvesters at full size (5 WORK) whenever energy still comes in: another harvester at work
        // and a distributor to fill the extensions. Sized to the energy on hand they came out at
        // 1 WORK after a bad patch, filled every tile at their source and kept it a third mined for
        // their whole lives (shardSeason W24N8: four of them, income 13 a tick of 20).
        const fullMiner = getMinerConfig(thisRoom.energyCapacityAvailable, ownCreeps, harvesterCount);
        const harvesting = RoomCreeps.some(c => c && c.memory && (c.memory.priority === 'harvester' || c.memory.priority === 'harvesterNearDeath') &&
            c.memory.homeRoom === roomName && typeof c.getActiveBodyparts === 'function' && c.getActiveBodyparts(WORK) > 0);
        const waitForMiner = !bootstrap && harvesting && distributorCount > 0;
        // A source whose tiles are all taken by undersized harvesters: the smallest makes way for a
        // full one once that is affordable.
        const weak = bootstrap ? undefined : weakHarvester(thisRoom, strSources, RoomCreeps, fullMiner.filter(p => p === WORK).length);
        let builderMax = runtimeCache.find(thisRoom, FIND_CONSTRUCTION_SITES).length > 0 ? 1 : 0;
        let upgraderMax = getUpgraderMax(thisRoom);
        // Walls around the controller: one local repairer keeps strengthening them (claim defense).
        const controllerWalls = require('system.claimDefense').controllerWalls(thisRoom);
        let repairMax = controllerWalls.length ? 1 : getRepairMax(thisRoom);
        let supplierMax = 0;
        let distributorMax = getDistributorMax(thisRoom);

        let bareMinConfig = [MOVE, MOVE, WORK, CARRY, CARRY];
        // The Supply tile is the tower supplier's alone (spawn.BuildCreeps5.supplierDirections).
        let { buildDirections, supplierDirection } = require('spawn.BuildCreeps5').supplierDirections(thisRoom, spawn);

        //For Level 4+ with storage
        if (thisRoom.storage) {
            // The supplier feeds towers from the storage: only with both. Before the storage the
            // distributor fills the towers (it used to be spawned for any Supply flag, and could
            // not even pick up energy).
            const towers = runtimeCache.find(thisRoom, FIND_MY_STRUCTURES, { filter: { structureType: STRUCTURE_TOWER } });
            supplierMax = towers.length ? 1 : 0;

            // Scale upgraders based on energy availability and room level
            if (thisRoom.storage.store[RESOURCE_ENERGY] >= 50000) {
                upgraderMax = Math.min(upgraderMax + 1, 4);
            }
            if (thisRoom.storage.store[RESOURCE_ENERGY] >= 100000) {
                upgraderMax = Math.min(upgraderMax + 1, 5);
            }
        }

        // Before links (this spawner): three roles. Harvesters mine, distributors carry, and workers
        // (the 'builder' role) build, else upgrade, and upgrade first when the downgrade timer runs
        // low (creep.workV2). And one dedicated upgrader, always (reaching RCL8 matters most); more
        // only from what the workers leave (youngUpgraders): five upgraders once took the energy
        // while one small builder worked through the sites (shardSeason W24N8 at RCL3, 9,000 energy
        // on the ground).
        builderMax = workerMax(thisRoom, strSources);
        // Helpers from a sponsor (creep.helper) build and upgrade here: each one present stands in
        // for a worker (the room keeps one of its own).
        const helpers = RoomCreeps.filter(c => c && c.memory && c.memory.priority === 'helper' && c.memory.destination === roomName).length;
        if (helpers) builderMax = Math.max(1, builderMax - helpers);
        upgraderMax = youngUpgraders(thisRoom, builderMax, runtimeCache.find(thisRoom, FIND_CONSTRUCTION_SITES).length > 0);
        // A second distributor while the one there is under half the size this room affords (made
        // when the spawn held little, it stayed that small).
        const distributors = RoomCreeps.filter(c => c && c.memory && c.memory.priority === 'distributor' && typeof c.getActiveBodyparts === 'function');
        const wantCarry = getDistributorConfig(thisRoom.energyCapacityAvailable).filter(p => p === CARRY).length;
        if (distributors.length === 1 && distributors[0].getActiveBodyparts(CARRY) * 2 < wantCarry) distributorMax = 2;
        // Income lost on the ground (system.energyFlow: over a fifth unaccounted): one more, at most 3,
        // but only while every distributor here is kept busy (creep.distributor's idle share). Before
        // the storage the unaccounted energy is mostly full source containers and a stray harvester's
        // spill, which no distributor can carry anywhere with the spawn and extensions full: the rule
        // kept three of them waiting by the spawn, loaded (shardSeason E18S22).
        const flowNow = require('system.energyFlow').staffing(thisRoom, {});
        if (flowNow && flowNow.extraDistributor && distributors.length && distributors.every(distributorBusy)) {
            distributorMax = Math.min(3, Math.max(distributorMax, distributors.length + 1));
        }
        // More than wanted, one of them idle: the oldest idle one is recycled (creep.distributor),
        // one at a time.
        if (!bootstrap && !thisRoom.storage) retireIdleDistributor(distributors, distributorMax);

        if (bootstrap) {
            // Distributors and upgraders take energy only from containers and storage: none yet.
            distributorMax = 0;
            upgraderMax = 0;
            builderMax = 0;
        }

        if (Game.flags[thisRoom.name + "upFocus"]) {
            //Laser focus on upgrading
            upgraderMax = upgraderMax + (controllerWalls.length ? 0 : repairMax);
            repairMax = controllerWalls.length ? 1 : 0;
        }

        // Under attack at RCL8: no upgrader unless the controller's timer is critical (below RCL8 they keep going).
        if (require('system.maintenance').attackHold(thisRoom)) upgraderMax = 0;

        let defenderEnergyLim = 780;
        if (thisRoom.controller.level == 4) {
            defenderEnergyLim = 1170;
        }

        if (ownCreeps == 0 && calculateConfigCost(bareMinConfig) <= budget && !require('creep.helper').helpersIn(thisRoom)) {
            //In case of complete destruction, make a minimum viable worker (not while helpers are here: they carry)
            let configCost = calculateConfigCost(bareMinConfig);
            if (configCost <= Memory.CurrentRoomEnergy[energyIndex]) {
                Memory.CurrentRoomEnergy[energyIndex] = Memory.CurrentRoomEnergy[energyIndex] - configCost;
                spawn.spawnCreep(bareMinConfig, 'harvester_' + spawn.name + '_' + Game.time, {
                    memory: {
                        priority: 'harvester',
                        sourceLocation: strSources[0],
                        homeRoom: thisRoom.name
                    },
					directions: buildDirections
                });
            }

            global.setSpawnBusy(spawn);
        } else if (Memory.roomsUnderAttack.indexOf(thisRoom.name) != -1 && Memory.roomsPrepSalvager.indexOf(thisRoom.name) == -1 && thisRoom.energyCapacityAvailable >= defenderEnergyLim && !harvestSource && !defenseWatch.isDraining(thisRoom.name) &&
            defenderCount < youngDefendersWanted(thisRoom)) {
            //Try to produce millitary units
                // RANGED_ATTACK/MOVE pairs (+ HEAL), ranged parts in front (combat.bodies).
                // No HEAL where towers stand: they heal defenders, and it cost 2 ranged parts.
                // Full size (the room's capacity): sized by the energy on hand it came out at 2 parts
                // (shardX W1N9). The first one may go out at half size rather than wait.
                const bodies = require('combat.bodies');
                const hasTower = runtimeCache.find(thisRoom, FIND_MY_STRUCTURES, { filter: { structureType: STRUCTURE_TOWER } }).length > 0;
                const available = Memory.CurrentRoomEnergy[energyIndex];
                let ChosenCreepSet = bodies.youngDefender(thisRoom.energyCapacityAvailable, !hasTower);
                if (bodies.cost(ChosenCreepSet) > available && defenderCount == 0 && available >= thisRoom.energyCapacityAvailable / 2) {
                    ChosenCreepSet = bodies.youngDefender(available, !hasTower);
                }
                if (bodies.cost(ChosenCreepSet) <= available) {
                    Memory.CurrentRoomEnergy[energyIndex] = available - bodies.cost(ChosenCreepSet);
                    spawn.spawnCreep(ChosenCreepSet, 'defender_' + spawn.name + '_' + Game.time, {
                        memory: {
                            priority: 'defender',
                            fromSpawn: spawn.id,
                            homeRoom: thisRoom.name
                        },
                        directions: buildDirections
                    });
                }
                // Waiting for the energy: nothing else spawns meanwhile.
                global.setSpawnBusy(spawn);
        } else if ((harvestSource || weak || builderCount < builderMax || upgraderCount < upgraderMax || repairerCount < repairMax || supplierCount < supplierMax || distributorCount < distributorMax)) {
            var prioritizedRole = 'harvester';
            var creepSourceID = '';
            // Stores falling under the reserve: spenders (upgrader, workers, repairers) at half size
            // (system.energyFlow.lean); at least the 300-energy body.
            const flowMod = require('system.energyFlow');
            const leanCap = flowMod.lean(thisRoom) ? Math.max(300, thisRoom.energyCapacityAvailable * flowMod.LEAN_SHARE) : Infinity;
            const spend = energy => Math.min(energy, leanCap);

            // Prioritize essential roles first, then support roles
            if (!bootstrap && harvesting && distributorCount === 0 && distributorMax > 0 && thisRoom.energyCapacityAvailable >= 150 &&
                thisRoom.storage && (thisRoom.storage.store[RESOURCE_ENERGY] || 0) >= 100) {
                // Harvesters at work but nobody refilling the spawn and extensions: the distributor
                // first, whatever the spawn holds. Every body after it came out at what the spawn
                // regenerates (shardSeason W24N8: 1-WORK harvesters, energy in the storage).
                prioritizedRole = 'distributor';
                bestWorker = getDistributorConfig(budget, ownCreeps, harvesterCount);
            } else if (harvestSource) {
                prioritizedRole = 'harvester';
                creepSourceID = harvestSource;
                if (bootstrap) bestWorker = getBootstrapConfig(budget);
                else if (calculateConfigCost(fullMiner) <= budget) bestWorker = fullMiner;
                else if (waitForMiner) { holdEnergy(roomName); return; }   // saving up for a full one
                else bestWorker = getMinerConfig(budget, ownCreeps, harvesterCount);
            } else if (distributorCount < distributorMax && thisRoom.energyCapacityAvailable >= 150) {
                prioritizedRole = 'distributor';
                // The first one now (whatever the spawn holds); a replacement at full size.
                bestWorker = getDistributorConfig(distributorCount ? thisRoom.energyCapacityAvailable : budget, ownCreeps, harvesterCount);
                if (distributorCount && calculateConfigCost(bestWorker) > budget) { holdEnergy(roomName); return; }
            } else if (weak && calculateConfigCost(fullMiner) <= budget) {
                weak.creep.suicide();
                prioritizedRole = 'harvester';
                creepSourceID = weak.source;
                bestWorker = fullMiner;
            } else if (upgraderCount < upgraderMax && thisRoom.energyCapacityAvailable >= 200) {
                // The dedicated upgrader: at the size the room affords once a distributor fills the
                // extensions (the first one now, whatever the spawn holds).
                prioritizedRole = 'upgrader';
                const full = distributorCount > 0;
                bestWorker = getWorkerConfig(spend(full ? thisRoom.energyCapacityAvailable : budget), 'upgrader');
                if (full && calculateConfigCost(bestWorker) > budget) return;
            } else if (supplierCount < supplierMax && supplierDirection.length > 0 && thisRoom.energyCapacityAvailable >= 200) {
                prioritizedRole = 'supplier';
                bestWorker = getSupplierConfig(budget);
            } else if (controllerWalls.length && repairerCount < repairMax && upgraderCount >= 1 && budget >= 200) {
                prioritizedRole = 'repair';
                bestWorker = getWorkerConfig(spend(budget), 'repair');
            } else if (builderCount < builderMax && thisRoom.energyCapacityAvailable >= 200) {
                // Workers at the size the room affords, once it has one and a distributor to fill
                // the extensions (the first one now, whatever the spawn holds).
                prioritizedRole = 'builder';
                const full = builderCount > 0 && distributorCount > 0;
                bestWorker = getWorkerConfig(spend(full ? thisRoom.energyCapacityAvailable : budget), 'worker');
                if (full && calculateConfigCost(bestWorker) > budget) return;
            } else if (repairerCount < repairMax && thisRoom.energyCapacityAvailable >= 200) {
                prioritizedRole = 'repair';
                bestWorker = getWorkerConfig(spend(budget), 'repair');
            } else {
                // No valid role to spawn
                return;
            }

            bestWorker = fitBody(bestWorker, budget);
            // A harvester without CARRY drops everything it mines: wait instead.
            if (prioritizedRole === 'harvester' && !bootstrap && !bestWorker.includes(CARRY)) { holdEnergy(roomName); return; }
            let configCost = calculateConfigCost(bestWorker);

            if (bestWorker.length && configCost <= Memory.CurrentRoomEnergy[energyIndex]) {
                Memory.CurrentRoomEnergy[energyIndex] = Memory.CurrentRoomEnergy[energyIndex] - configCost;
				if (prioritizedRole == 'supplier') {
					spawn.spawnCreep(bestWorker, prioritizedRole + '_' + spawn.name + '_' + Game.time, {
						memory: {
							priority: prioritizedRole,
							fromSpawn: spawn.id,
							sourceLocation: creepSourceID,
							homeRoom: thisRoom.name,
							deathWarn: replaceWarn(bestWorker, estimateTravel(bestWorker, spawn.pos, postOf(thisRoom, prioritizedRole, creepSourceID))),
							structureTarget: undefined
						},
						directions: supplierDirection
					});
				} else {
					spawn.spawnCreep(bestWorker, prioritizedRole + '_' + spawn.name + '_' + Game.time, {
						memory: {
							priority: prioritizedRole,
							fromSpawn: spawn.id,
							sourceLocation: creepSourceID,
							homeRoom: thisRoom.name,
							deathWarn: replaceWarn(bestWorker, estimateTravel(bestWorker, spawn.pos, postOf(thisRoom, prioritizedRole, creepSourceID))),
							structureTarget: undefined
						},
						directions: buildDirections
					});
				}
            } else if (prioritizedRole === 'harvester' || prioritizedRole === 'distributor') {
                holdEnergy(roomName);   // the miner or distributor waits for the energy: nobody else takes it
            }
            global.setSpawnBusy(spawn);
        }
    }
};

// ---------------------------------------------------------------- energy hold
// The spawner waiting for energy for a harvester or distributor (saving for a full miner, or one it
// can't afford yet): builders, upgraders and repairers in a room without a storage take nothing
// meanwhile (creep.workV2.findEnergy), so the distributor can fill the spawn and extensions. They
// drained every container while the spawn saved for a 600-energy miner, and the room sat with one
// 2-WORK harvester, empty extensions and no miner at its second source (shardSeason E18S22 at RCL3).
// Heap only, renewed every tick the spawner waits; it lapses HOLD_TICKS after the last one.
const HOLD_TICKS = 2;
const holds = Object.create(null);
function holdEnergy(roomName) {
    holds[roomName] = Game.time;
}
function energyHeld(roomName) {
    return holds[roomName] !== undefined && Game.time - holds[roomName] <= HOLD_TICKS;
}

// Drop parts from the end until the body costs at most `energy` (empty when nothing useful fits).
// Defenders wanted (defense.staffing): enough full-size defenders, with the towers, to beat the
// healing of the easiest armed hostile. It was 2 whatever came.
function youngDefendersWanted(room) {
    const staffing = require('defense.staffing');
    const hasTower = runtimeCache.find(room, FIND_MY_STRUCTURES, { filter: { structureType: STRUCTURE_TOWER } }).length > 0;
    return staffing.needed(room, staffing.rangedDamage(require('combat.bodies').youngDefender(room.energyCapacityAvailable, !hasTower)));
}

function fitBody(body, energy) {
    const out = body.slice();
    while (out.length && calculateConfigCost(out) > energy) out.pop();
    const has = type => out.includes(type);
    return has(MOVE) && (has(WORK) || has(CARRY)) ? out : [];
}

function calculateConfigCost(bodyConfig) {
    var totalCost = 0;
    for (let thisPart of bodyConfig) {
        totalCost = totalCost + BODYPART_COST[thisPart];
    }
    return totalCost;
}

function getUpgraderMax(room) {
    // Base upgraders on room level and energy availability
    if (room.controller.level < 3) return 2;
    if (room.controller.level < 5) return 3;
    if (room.controller.level < 8) return 2;
    return 1; // RCL 8 needs fewer upgraders
}

// Young-room repair work (creep.workV2) besides the controller walls: what a repairer would
// actually be sent to. Roads are patched by passing creeps; other walls and ramparts are not
// raised here; source containers are kept up by their harvesters, so a container only counts once
// it is below half.
function needsRepair(structure) {
    const type = structure.structureType;
    // A hardened shardX room (system.shardX.hardened): its ramparts and walls are always worth
    // raising, so it keeps a repairer at them.
    if ((type === STRUCTURE_RAMPART || type === STRUCTURE_WALL) && structure.room && require('system.shardX').hardened(structure.room)) {
        return structure.hits < structure.hitsMax;
    }
    // The rampart shell (spawn, towers, storage, Supply tile) up to its cap; no other rampart.
    if (type === STRUCTURE_RAMPART) return !!structure.room && require('system.guardSquads').shellRampartDue(structure.room, structure);
    if (type === STRUCTURE_ROAD || type === STRUCTURE_WALL) return false;
    if (type === STRUCTURE_CONTAINER) return structure.hits < structure.hitsMax / 2;
    return structure.hitsMax - structure.hits >= 200;
}

function getRepairMax(room) {
    // A hardened shardX room: repairers from what it earns (system.energyFlow), else by its storage:
    // 1 under 50k energy, 2 under 150k, else 3.
    if (require('system.shardX').hardened(room)) {
        const work = getWorkerConfig(room.energyCapacityAvailable, 'repair').filter(p => p === WORK).length;
        const flow = require('system.energyFlow').staffing(room, { repair: work });
        if (flow) return flow.repairMax;
        const energy = (room.storage && room.storage.store[RESOURCE_ENERGY]) || 0;
        return energy < 50000 ? 1 : energy < 150000 ? 2 : 3;
    }
    // Only spawn repairers when there is something a repairer would repair (decaying roads used
    // to keep one alive permanently, and it then worked on walls).
    return runtimeCache.find(room, FIND_STRUCTURES, { filter: needsRepair }).length > 0 ? 1 : 0;
}

// Rampart hits per tick this room's repairers keep up (count x WORK x 100, about 30% of their time
// at it: the rest is fetching energy and walking).
function repairCapacity(room) {
    const work = getWorkerConfig(room.energyCapacityAvailable, 'repair').filter(p => p === WORK).length;
    return getRepairMax(room) * work * REPAIR_POWER * 0.3;
}

const UPGRADER_CAP = 6;

// ---------------------------------------------------------------- bootstrap
// A room with no storage and no container at any of its sources (a fresh RCL1 room without a
// sponsor). The first harvesters used to be cut down to whatever energy the spawn held: at 150 a
// [MOVE, WORK] with no CARRY, which drops everything it harvests, and the 5-WORK-per-source rule kept
// ordering more of them (shardSeason W1N7: six of them and 5,000 energy on the ground, with the
// distributor and upgraders idle because they only take from containers).
const BOOTSTRAP_PER_SOURCE = 3;   // carrying harvesters per source (fewer if fewer free tiles)
const BOOTSTRAP_BLOCK = () => [WORK, CARRY, CARRY, MOVE, MOVE];   // the 300-energy "default unit"

function sourceContainer(room, source) {
    return runtimeCache.find(room, FIND_STRUCTURES, { filter: { structureType: STRUCTURE_CONTAINER } })
        .some(c => source.pos.inRangeTo(c.pos, 2));
}

function isBootstrap(room, sourceIds) {
    if (room.storage) return false;
    const sources = sourceIds.map(id => Game.getObjectById(id)).filter(Boolean);
    return sources.length > 0 && !sources.some(s => sourceContainer(room, s));
}

// The source that needs another carrying harvester, or undefined. Harvesters without CARRY (the
// old cut-down ones) don't count: they cannot bring anything back.
function bootstrapSource(room, sourceIds, roomCreeps) {
    let best, fewest = Infinity;
    for (const id of sourceIds) {
        const source = Game.getObjectById(id);
        if (!source) continue;
        const carriers = roomCreeps.filter(c => c && c.memory && c.memory.priority === 'harvester' && c.memory.sourceLocation === id &&
            (c.pending || typeof c.getActiveBodyparts !== 'function' || c.getActiveBodyparts(CARRY) > 0)).length;
        if (carriers >= Math.min(BOOTSTRAP_PER_SOURCE, harvestSlots(source))) continue;
        if (carriers < fewest) { best = id; fewest = carriers; }
    }
    return best;
}

// Whole [WORK, CARRY, CARRY, MOVE, MOVE] blocks (full speed loaded off-road), up to 3; nothing below
// one block: the spawn waits for 300 instead of making a creep that cannot carry.
function getBootstrapConfig(energy) {
    const blocks = Math.min(3, Math.floor(energy / calculateConfigCost(BOOTSTRAP_BLOCK())));
    if (blocks < 1) return [];
    const body = [];
    for (const type of [WORK, CARRY, MOVE]) {
        const n = BOOTSTRAP_BLOCK().filter(p => p === type).length * blocks;
        for (let i = 0; i < n; i++) body.push(type);
    }
    return body;
}
const SOURCE_WORK = 5;            // WORK parts that harvest a source's full output

// Free tiles around a source (harvest positions), cached per source.
const slotCache = {};
function harvestSlots(source) {
    if (slotCache[source.id] !== undefined) return slotCache[source.id];
    const terrain = source.room.getTerrain();
    let n = 0;
    for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
            if ((dx || dy) && terrain.get(source.pos.x + dx, source.pos.y + dy) !== TERRAIN_MASK_WALL) n++;
        }
    }
    return (slotCache[source.id] = n);
}

// WORK a source with a container is mined to before it gets no more harvesters. Only the one on
// the container harvests into it; a second stands beside it and its overflow used to drop on the
// floor. At RCL2 (550 capacity) a full harvester is 4 WORK, and the 5-WORK rule gave each source a
// second 4-WORK one (shardSeason E18S22: three harvesters, energy on the ground). 4 of 5 is enough:
// a second harvester only while the first is 3 WORK or less (the 300-450 energy bodies).
const CONTAINER_SOURCE_WORK = SOURCE_WORK - 1;

// The source that most needs another harvester: below 5 WORK (4 with a container) with a free
// tile left (fewest WORK first), or undefined. A creep ordered this tick (no body yet) counts as a
// full harvester. One near death does not count: its replacement is ordered in time (deathWarn).
function sourceShortOfWork(room, sourceIds, roomCreeps) {
    let best, bestWork = Infinity;
    for (const id of sourceIds) {
        const source = Game.getObjectById(id);
        if (!source) continue;
        const assigned = roomCreeps.filter(c => c && c.memory && c.memory.priority === 'harvester' && c.memory.sourceLocation === id);
        const work = assigned.reduce((n, c) => n + (c.pending || typeof c.getActiveBodyparts !== 'function' ? SOURCE_WORK : c.getActiveBodyparts(WORK)), 0);
        const enough = sourceContainer(room, source) ? CONTAINER_SOURCE_WORK : SOURCE_WORK;
        if (work >= enough || assigned.length >= harvestSlots(source)) continue;
        if (work < bestWork) { best = id; bestWork = work; }
    }
    return best;
}

// A source short of 5 WORK with every tile taken: { source, creep } with its smallest harvester, if
// that one has fewer WORK than a full harvester would.
function weakHarvester(room, sourceIds, roomCreeps, fullWork) {
    for (const id of sourceIds) {
        const source = Game.getObjectById(id);
        if (!source) continue;
        const assigned = roomCreeps.filter(c => c && c.memory && c.memory.sourceLocation === id &&
            (c.memory.priority === 'harvester' || c.memory.priority === 'harvesterNearDeath'));
        if (assigned.length < harvestSlots(source) || assigned.some(c => c.pending || typeof c.getActiveBodyparts !== 'function')) continue;
        const work = assigned.reduce((n, c) => n + c.getActiveBodyparts(WORK), 0);
        if (work >= SOURCE_WORK) continue;
        const smallest = assigned.slice().sort((a, b) => a.getActiveBodyparts(WORK) - b.getActiveBodyparts(WORK))[0];
        if (smallest.getActiveBodyparts(WORK) < fullWork) return { source: id, creep: smallest };
    }
    return undefined;
}

// Containers beside the sources that are nearly full: harvested energy about to overflow.
function fullSourceContainers(room, sourceIds) {
    const sources = sourceIds.map(id => Game.getObjectById(id)).filter(Boolean);
    return runtimeCache.find(room, FIND_STRUCTURES, { filter: { structureType: STRUCTURE_CONTAINER } })
        .filter(c => c.store[RESOURCE_ENERGY] >= 1500 && sources.some(s => s.pos.inRangeTo(c.pos, 2))).length;
}

// Workers before links: about WORK_PER_SOURCE WORK per source (a source gives 10/tick; upgrading
// spends 1 per WORK, building 5), plus one for every WAITING_PER_WORKER energy waiting (source
// containers, dropped energy, the storage), at most WORKER_CAP.
const WORK_PER_SOURCE = 6, WAITING_PER_WORKER = 3000, WORKER_CAP = 8;
function waitingEnergy(room) {
    const containers = runtimeCache.find(room, FIND_STRUCTURES, { filter: { structureType: STRUCTURE_CONTAINER } });
    const dropped = runtimeCache.find(room, FIND_DROPPED_RESOURCES).filter(r => r.resourceType === RESOURCE_ENERGY);
    return containers.reduce((n, c) => n + (c.store[RESOURCE_ENERGY] || 0), 0) + dropped.reduce((n, r) => n + r.amount, 0) +
        (room.storage ? room.storage.store[RESOURCE_ENERGY] || 0 : 0);
}
function workerMax(room, sourceIds) {
    const work = Math.max(1, getWorkerConfig(room.energyCapacityAvailable, 'worker').filter(p => p === WORK).length);
    // From what the room earns (system.energyFlow) once it has the data: a worker spends about
    // 1.5 per WORK a tick (5 building, 1 upgrading).
    const upgradeWork = getWorkerConfig(room.energyCapacityAvailable, 'upgrader').filter(p => p === WORK).length;
    const flow = require('system.energyFlow').staffing(room, { worker: work * 1.5, reserved: upgradeWork * require('system.energyFlow').DUTY });
    // Before the storage, with sites to build: the stock in containers and on the floor too
    // (stockDraw; with no sites it goes to upgraders instead, youngUpgraders).
    if (flow && !room.storage && runtimeCache.find(room, FIND_CONSTRUCTION_SITES).length) {
        return Math.min(WORKER_CAP, flow.workers + Math.floor(stockDraw(room) / (work * 1.5 * require('system.energyFlow').DUTY)));
    }
    if (flow) return flow.workers;
    const base = Math.max(1, Math.ceil(WORK_PER_SOURCE * Math.max(1, sourceIds.length) / work));
    return Math.min(WORKER_CAP, base + Math.min(3, Math.floor(waitingEnergy(room) / WAITING_PER_WORKER)));
}

// Upgraders before the storage: the first always, then one more for each upgrader's worth of
// energy the workers leave. Energy to spend = income less spawning (system.energyFlow.budget) plus
// a draw on what sits in containers and on the floor (stockEnergy) above STOCK_BUFFER_REFILLS
// refills of the spawn and extensions, spread over STOCK_DRAW_TICKS. The workers (workerMax, from
// income) come first; with no sites they only upgrade, at 1 a WORK instead of the 1.5 they were
// counted at. At most UPGRADER_CAP. A room with a storage keeps the one.
// shardSeason E18S22 (RCL2, 2026-12-01): income 14.8 a tick, 5.4 of it unspent, both source
// containers full at 2,000 and piles on the floor, with one upgrader and three idle-site workers.
// Without income data (the first 300 ticks) only the stock adds upgraders.
const STOCK_DRAW_TICKS = 750;     // half an upgrader's life: the rest of it runs on income
const STOCK_BUFFER_REFILLS = 2;   // left in the containers for the distributor
function stockEnergy(room) {
    const containers = runtimeCache.find(room, FIND_STRUCTURES, { filter: { structureType: STRUCTURE_CONTAINER } });
    const dropped = runtimeCache.find(room, FIND_DROPPED_RESOURCES).filter(r => r.resourceType === RESOURCE_ENERGY);
    return containers.reduce((n, c) => n + ((c.store && c.store[RESOURCE_ENERGY]) || 0), 0) + dropped.reduce((n, r) => n + r.amount, 0);
}
// Energy a tick drawn from that stock.
function stockDraw(room) {
    return Math.max(0, stockEnergy(room) - STOCK_BUFFER_REFILLS * room.energyCapacityAvailable) / STOCK_DRAW_TICKS;
}
function youngUpgraders(room, workers, building) {
    if (room.storage) return 1;
    const flow = require('system.energyFlow');
    const cap = room.energyCapacityAvailable;
    const works = role => Math.max(1, getWorkerConfig(cap, role).filter(p => p === WORK).length);
    const upUse = works('upgrader') * flow.DUTY;
    const workerUse = works('worker') * (building ? 1.5 : 1) * flow.DUTY;
    const draw = stockDraw(room);
    const income = flow.budget(room);
    const spend = (income === null ? upUse + workers * workerUse : income) + draw;
    const left = spend - upUse - workers * workerUse;
    return Math.max(1, Math.min(UPGRADER_CAP, 1 + Math.floor(left / upUse)));
}

function getDistributorMax(room) {
    return 1;
}

// Distributor idle share (creep.distributor.trackIdle: a rolling share of ticks it waited loaded
// with the spawn and extensions full; 1 for a new one until it has shown otherwise).
const IDLE_SHARE = 0.5;
function distributorBusy(creep) {
    const idle = creep.memory.idle;
    return typeof idle === 'number' && idle < IDLE_SHARE;
}
function retireIdleDistributor(distributors, max) {
    if (distributors.length <= max || distributors.some(c => c.memory.recycle)) return undefined;
    const idle = distributors.filter(c => typeof c.memory.idle === 'number' && c.memory.idle >= IDLE_SHARE);
    if (!idle.length) return undefined;
    const oldest = idle.reduce((a, b) => ((b.ticksToLive || 0) < (a.ticksToLive || 0) ? b : a));
    oldest.memory.recycle = true;
    return oldest;
}

// ---------------------------------------------------------------- replacement timing
// A creep's replacement is ordered when its ticksToLive reaches deathWarn (it then turns
// <role>NearDeath and stops counting): the replacement's spawn time, its walk to the post, and
// REPLACE_MARGIN for a spawn busy with something else. It was body size x 6 whatever the walk:
// twice the spawn time near the spawn (an idle overlap), too little for a far source (E18S22's
// 1-MOVE harvester takes ~44 ticks to its source, its warning was 36).
const REPLACE_MARGIN = 15;
const MAX_TRAVEL = 300;           // a longer "walk" from the spawn is an old creep, not a measurement
const spawnTime = () => (typeof CREEP_SPAWN_TIME !== 'undefined' ? CREEP_SPAWN_TIME : 3);
const lifeTime = () => (typeof CREEP_LIFE_TIME !== 'undefined' ? CREEP_LIFE_TIME : 1500);
const partType = p => (p && p.type) || p;

// Ticks per tile on plains (young rooms have no roads): fatigue 2 per WORK/ATTACK/... part and per
// loaded CARRY, less 2 per MOVE each tick.
function ticksPerTile(body, loaded) {
    const types = body.map(partType);
    const move = types.filter(t => t === MOVE).length;
    const heavy = types.filter(t => t !== MOVE && (t !== CARRY || loaded)).length;
    if (!move) return 50;
    return Math.max(1, Math.ceil(heavy / move));
}
function range(a, b) {
    if (!a || !b || typeof a.x !== 'number' || typeof b.x !== 'number') return 0;
    return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
}
// An estimate of the walk from a spawn to a post (straight line; the measured walk replaces it).
function estimateTravel(body, from, to) {
    return range(from, to) * ticksPerTile(body, false);
}
function replaceWarn(body, travel) {
    return body.length * spawnTime() + Math.max(0, travel || 0) + REPLACE_MARGIN;
}
// At its post for the first time: deathWarn from the walk it just took (its age). A creep from
// before this was measured (older than MAX_TRAVEL) gets the estimate from the nearest spawn.
function noteArrival(creep, spawnPos) {
    if (!creep || !creep.memory || creep.memory.travel !== undefined || !creep.body) return;
    const age = lifeTime() - creep.ticksToLive;
    const travel = age >= 0 && age <= MAX_TRAVEL ? age : estimateTravel(creep.body, spawnPos, creep.pos);
    creep.memory.travel = travel;
    creep.memory.deathWarn = replaceWarn(creep.body, travel);
}
// Where a young-room role works, for the spawn-time estimate.
function postOf(room, role, sourceId) {
    if (role === 'harvester' && sourceId) {
        const source = Game.getObjectById(sourceId);
        return source && source.pos;
    }
    if (role === 'upgrader' || role === 'builder' || role === 'repair') return room.controller && room.controller.pos;
    return undefined;
}

// Young rooms have no roads (they come with the terminal, room.stage), so bodies are built for
// unpaved ground. Fatigue per tile is 2 per WORK and per loaded CARRY on plains (10 on swamp),
// and each MOVE removes 2: MOVE = WORK + CARRY keeps a loaded creep at full speed on plains.
// Bodies are whole blocks sized to the energy on hand; the old worker body dropped MOVE parts to
// fit (800 energy: 5 WORK, 5 CARRY, 1 MOVE, one tile per 5-10 ticks off-road).
//   repair    [WORK, CARRY, MOVE]: moves at full speed empty, half loaded; repairs most of the trip
//   upgrader  [WORK, CARRY, MOVE]: stands at the controller most of its life; walks half speed loaded
//   builder   [WORK, CARRY, CARRY, MOVE, MOVE]: walks between sites all day; a load lasts twice as
//             long (a WORK builds 5/tick) and it walks at full speed empty, two-thirds loaded
const WORKER_BLOCKS = {
    repair: { block: [WORK, CARRY, MOVE], max: 6 },
    worker: { block: [WORK, CARRY, MOVE], max: 8 },
    upgrader: { block: [WORK, CARRY, MOVE], max: 8 },
    builder: { block: [WORK, CARRY, CARRY, MOVE, MOVE], max: 5 },
};
function getWorkerConfig(energyCap, role) {
    let spec = WORKER_BLOCKS[role] || WORKER_BLOCKS.upgrader;
    if (energyCap < calculateConfigCost(spec.block)) spec = WORKER_BLOCKS.upgrader;   // not one block yet: the basic one
    const cost = calculateConfigCost(spec.block);
    const blocks = Math.max(1, Math.min(spec.max, Math.floor(energyCap / cost), Math.floor(50 / spec.block.length)));
    // Same part types together: WORK first, MOVE last.
    const body = [];
    for (const type of [WORK, CARRY, MOVE]) {
        const n = spec.block.filter(p => p === type).length * blocks;
        for (let i = 0; i < n; i++) body.push(type);
    }
    return body;
}

function getSupplierConfig(energyCap) {
    // Suppliers focus on CARRY and MOVE for transportation
    let config = [];
    let remainingEnergy = energyCap;
    
    if (remainingEnergy < 100) return [MOVE, CARRY];
    
    let carryParts = 0;
    let moveParts = 0;
    
    // Add CARRY parts up to a reasonable limit
    while (remainingEnergy >= 100 && carryParts < 8) { // CARRY(50) + MOVE(50) = 100
        carryParts++;
        moveParts++;
        remainingEnergy -= 100;
    }
    
    // Add extra CARRY if we have energy left
    while (remainingEnergy >= 50 && carryParts < 12) {
        carryParts++;
        remainingEnergy -= 50;
    }
    
    // Build the config
    for (let i = 0; i < carryParts; i++) config.push(CARRY);
    for (let i = 0; i < moveParts; i++) config.push(MOVE);
    
    return config;
}

function getMinerConfig(energyCap, numRoomCreeps, numHarvesters) {
    // Miners should be optimized for energy extraction
    // A source generates 10 energy/tick, so we need 5 WORK parts to harvest it all (5 * 2 = 10)
    if (energyCap < 300) return [MOVE, WORK, CARRY];              // 200: the least that can harvest and carry
    if (numRoomCreeps <= 1) return [MOVE, WORK, WORK, CARRY];     // 300: emergency miner
    
    let config = [];
    let workParts = 0;
    let carryParts = 1; // Start with 1 CARRY for basic functionality
    let moveParts = 0;
    
    // Target 5 WORK parts for optimal harvesting (5 * 2 = 10 energy/tick = source output)
    const optimalWorkParts = 5;
    const workCost = 100;
    const carryCost = 50;
    const moveCost = 50;
    
    // Calculate how many WORK parts we can afford, up to optimal
    let maxAffordableWork = Math.min(optimalWorkParts, Math.floor((energyCap - carryCost - moveCost) / workCost));
    workParts = Math.max(2, maxAffordableWork); // At least 2 WORK parts
    
    // Calculate remaining energy after WORK parts and the first CARRY
    let remainingEnergy = energyCap - (workParts * workCost) - carryCost;
    
    // One CARRY only: a harvester stands on its container and harvests straight into it; the CARRY
    // is for building and repairing that container. (A second one was 50 energy for nothing.)

    // Calculate MOVE parts - we want enough to move at normal speed
    // Rule: 1 MOVE per 2 other parts for normal speed on roads, more for off-road
    let totalOtherParts = workParts + carryParts;
    let desiredMoveParts = Math.ceil(totalOtherParts / 2);
    
    // Use remaining energy for MOVE parts
    moveParts = Math.min(desiredMoveParts, Math.floor(remainingEnergy / moveCost));
    moveParts = Math.max(1, moveParts); // At least 1 MOVE part
    
    // Build the config with optimal part ordering (WORK first for efficiency)
    for (let i = 0; i < workParts; i++) config.push(WORK);
    for (let i = 0; i < carryParts; i++) config.push(CARRY);
    for (let i = 0; i < moveParts; i++) config.push(MOVE);
    
    return config;
}

function getDistributorConfig(energyCap, numRoomCreeps, numHarvesters) {
    // CARRY/MOVE 1:1: full speed loaded on unpaved ground. Sized to the energy on hand, up to 16 pairs
    // (800 per trip); it used to stay at 150 carried (5 parts) whatever the room could afford, so
    // an RCL3-4 room needed 6-9 slow trips per refill. Past 8 pairs for the controller container
    // it tops up in its downtime (creep.workV2.haulToUpgrade).
    if (energyCap < 200) return [CARRY, MOVE];
    const pairs = Math.min(16, Math.floor(energyCap / 100));
    return Array(pairs).fill(CARRY).concat(Array(pairs).fill(MOVE));
}

spawn_BuildCreeps.getMinerConfig = getMinerConfig;
spawn_BuildCreeps.getBootstrapConfig = getBootstrapConfig;
spawn_BuildCreeps.isBootstrap = isBootstrap;
spawn_BuildCreeps.sourceContainer = sourceContainer;
spawn_BuildCreeps.getWorkerConfig = getWorkerConfig;
spawn_BuildCreeps.getDistributorConfig = getDistributorConfig;
spawn_BuildCreeps.needsRepair = needsRepair;
spawn_BuildCreeps.getRepairMax = getRepairMax;
spawn_BuildCreeps.repairCapacity = repairCapacity;
spawn_BuildCreeps.sourceShortOfWork = sourceShortOfWork;
spawn_BuildCreeps.fitBody = fitBody;
spawn_BuildCreeps.youngDefendersWanted = youngDefendersWanted;
spawn_BuildCreeps.workerMax = workerMax;
spawn_BuildCreeps.waitingEnergy = waitingEnergy;
spawn_BuildCreeps.replaceWarn = replaceWarn;
spawn_BuildCreeps.estimateTravel = estimateTravel;
spawn_BuildCreeps.noteArrival = noteArrival;
spawn_BuildCreeps.retireIdleDistributor = retireIdleDistributor;
spawn_BuildCreeps.IDLE_SHARE = IDLE_SHARE;
spawn_BuildCreeps.youngUpgraders = youngUpgraders;
spawn_BuildCreeps.stockEnergy = stockEnergy;
spawn_BuildCreeps.energyHeld = energyHeld;
spawn_BuildCreeps.holdEnergy = holdEnergy;
module.exports = spawn_BuildCreeps;
