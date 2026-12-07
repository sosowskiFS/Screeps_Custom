const { buildExtensionRoads } = require('system.construction');
const runtimeCache = require('runtime.cache');
// system.rooms — Screeps tick subsystem.
const { handleRoomOperations } = require('system.observers');
const { updateRoomStructureLists, manageLinkOperations, manageLabOperations, managePowerSpawnOperations, manageFactoryOperations, manageNukerOperations } = require('system.industry');
const { displayRoomInfo } = require('system.visuals');
const { leastHits } = require('util.common');
const market_buyers = require('market.FindBuyers');
const maintenance = require('system.maintenance');
const profile = require('runtime.profile');

// Walls held (pre-RCL8): once the weakest of a room's ramparts and walls has WALL_HOLD hits, nothing
// more goes into them while it isn't under attack. The repair target leaves them out (so towers,
// repairers, mules and workers skip them), no repairers are staffed (spawn.BuildCreeps5,
// system.energyFlow.staffing), and what the repairs took goes to upgrading: reaching RCL8 matters
// more than walls past 10M. It holds till the weakest is under WALL_RESUME (decay, or a new rampart),
// so it doesn't flip with every tick of decay. Memory.wallHold[room] = 1 while held, checked every
// WALL_CHECK ticks. shardX E19N44 kept 3 repairers on 10M ramparts on a small income.
const WALL_HOLD = 10000000;
const WALL_RESUME = 9000000;
const WALL_CHECK = 100;
function wallsHeld(room) {
    return !!(room && Memory.wallHold && Memory.wallHold[room.name]) && (Memory.roomsUnderAttack || []).indexOf(room.name) === -1;
}
function updateWallHold(room) {
    const hold = Memory.wallHold || (Memory.wallHold = {});
    const was = !!hold[room.name];
    let weakest = Infinity;
    if (room.controller && room.controller.my && room.controller.level < 8) {
        for (const s of runtimeCache.find(room, FIND_STRUCTURES)) {
            if ((s.structureType === STRUCTURE_RAMPART && s.my) || (s.structureType === STRUCTURE_WALL && s.hitsMax)) weakest = Math.min(weakest, s.hits);
        }
    }
    if (weakest !== Infinity && weakest >= WALL_HOLD) hold[room.name] = 1;
    else if (weakest === Infinity || weakest < WALL_RESUME) delete hold[room.name];
    // Changed: the repair target is picked again (it may be a wall, or should be one again).
    if (was !== !!hold[room.name] && Memory.repairTarget) Memory.repairTarget[room.name] = undefined;
    if (!Object.keys(hold).length) delete Memory.wallHold;
}

function processRoomManagement(thisRoom) {
    // Enter/leave low-CPU maintenance mode (finished RCL8 rooms with a healthy stockpile).
    profile.measure('room.maintenance', () => maintenance.update(thisRoom));
    profile.measure('room.visuals', () => displayRoomInfo(thisRoom));
    profile.measure('room.structures', () => manageRoomStructures(thisRoom));
    handleRoomFlags(thisRoom);
    profile.measure('room.observers', () => handleRoomOperations(thisRoom));
}

// RCL5+ on link miners: the containers the early harvesters built at the sources are destroyed once
// that source's link stands (within 2 of it): its link miner no longer uses the container, and
// nothing removed them. A source still without its link keeps its container; the mineral's
// container is never touched. Returns the number destroyed.
function clearSourceContainers(room) {
    if (!room.controller || !room.controller.my || room.controller.level < 5 || !room.storage) return 0;
    // Only once the room runs on link miners (system.state RoomsAt5: RCL5, storage, 2+ links): before
    // that its harvesters (spawn.BuildCreeps) use the containers and would put them back.
    if (!(Memory.RoomsAt5 || []).includes(room.name)) return 0;
    // The young rooms' controller container (room.upgradeContainer) goes with them: upgraders feed
    // from the upgrade link now.
    const removedController = require('room.upgradeContainer').remove(room) ? 1 : 0;
    const links = runtimeCache.find(room, FIND_MY_STRUCTURES, { filter: { structureType: STRUCTURE_LINK } });
    const containers = runtimeCache.find(room, FIND_STRUCTURES, { filter: { structureType: STRUCTURE_CONTAINER } });
    const minerals = runtimeCache.find(room, FIND_MINERALS);
    let removed = 0;
    for (const source of runtimeCache.find(room, FIND_SOURCES)) {
        if (!links.some(l => l.pos.inRangeTo(source, 2))) continue;
        for (const c of containers) {
            if (!c.pos.inRangeTo(source, 1) || minerals.some(m => c.pos.inRangeTo(m, 1))) continue;
            if (c.destroy() === OK) {
                removed++;
                console.log('[rooms] ' + room.name + ': source container at ' + c.pos.x + ',' + c.pos.y + ' removed (the source has its link)');
            }
        }
    }
    return removed + removedController;
}

function manageRoomStructures(thisRoom) {
    const roomName = thisRoom.name;
    if ((Game.time + roomName.length * 37) % 500 === 0) clearSourceContainers(thisRoom);
    // Young rooms: the container by the controller (room.upgradeContainer), placed and kept.
    if ((Game.time + roomName.length * 13) % 50 === 0) require('room.upgradeContainer').run(thisRoom);

    // Empty lists are valid cached results, not a request to rescan every tick.
    const needsStructureRefresh = !Memory.linkList[roomName] ||
        !Memory.structureScanTick || Memory.structureScanTick[roomName] === undefined;
    // Initialize room structure lists if they don't exist
    if (!Memory.linkList[roomName]) {
        Memory.linkList[roomName] = [];
    }
    if (!Memory.labList[roomName]) {
        Memory.labList[roomName] = [];
    }
    if (!Memory.powerSpawnList[roomName]) {
        Memory.powerSpawnList[roomName] = [];
    }
    if (!Memory.factoryList[roomName]) {
        Memory.factoryList[roomName] = [];
    }

    // A retiring room's terminal only ships out (system.retire): no requests, no sales.
    const isRetiring = require('system.retire').retiring(thisRoom.name);

    // A room under a player attack running dry gets energy from every room that can spare it
    // (system.energyAid), every 10 ticks, before the queue below.
    if (thisRoom.terminal) require('system.energyAid').aid(thisRoom);

    // Manage energy need rooms - check if room needs energy assistance
    if (Game.time % 50 == 0 && thisRoom.terminal && thisRoom.storage && !isRetiring) {
        const siege = !!require('system.guardBoosts').roomState(thisRoom.name);
        const storageTarget = siege ? 500000 : 250000;
        const terminalTarget = siege ? 150000 : 50000;
        // Batteries it can crack count toward the storage target (system.batteries.stockCredit: not
        // while defending or nearly dry), so it cracks its own before asking.
        const stored = thisRoom.storage.store[RESOURCE_ENERGY] + require('system.batteries').stockCredit(thisRoom);
        if (Memory.energyNeedRooms.indexOf(thisRoom.name) === -1 && stored < storageTarget && thisRoom.terminal.store[RESOURCE_ENERGY] < terminalTarget) {
            if (siege || thisRoom.storage.store[RESOURCE_ENERGY] < 100000) {
                Memory.energyNeedRooms.unshift(thisRoom.name);
            } else {
                Memory.energyNeedRooms.push(thisRoom.name);
            }
        } else if (Memory.energyNeedRooms.indexOf(thisRoom.name) != -1 &&
            (stored >= storageTarget + 5000 || thisRoom.terminal.store[RESOURCE_ENERGY] >= terminalTarget)) {
            let tempIndex = Memory.energyNeedRooms.indexOf(thisRoom.name);
            Memory.energyNeedRooms.splice(tempIndex, 1);
        }
        // Under attack and running dry: first in the queue.
        const queued = Memory.energyNeedRooms.indexOf(thisRoom.name);
        if (queued > 0 && require('system.energyAid').emergency(thisRoom)) {
            Memory.energyNeedRooms.splice(queued, 1);
            Memory.energyNeedRooms.unshift(thisRoom.name);
        }
    }

    // Review market data, sell to buy orders, and catalog mineral stockpiles
    if (Game.time % 50 == 0 && thisRoom.terminal && !isRetiring) {
        profile.measure('room.terminalMarket', () => market_buyers.run(thisRoom, thisRoom.terminal, Memory.mineralList[thisRoom.name]));

        if (thisRoom.terminal.store.getFreeCapacity() < 5000) {
            Memory.LastNotification = Game.time.toString() + ' : ' + thisRoom.name + " terminal is overloaded!"
        }

    }

    // Update structure lists every 50 ticks or if lists are empty
    if (Game.time % 50 == 0 || needsStructureRefresh) {
        profile.measure('room.structureScan', () => updateRoomStructureLists(thisRoom));
    }

    // Manage links
    profile.measure('room.links', () => manageLinkOperations(thisRoom));

    // Manage labs
    profile.measure('room.labs', () => manageLabOperations(thisRoom));

    // Manage power spawn
    profile.measure('room.powerSpawn', () => managePowerSpawnOperations(thisRoom));

    // Manage factory
    profile.measure('room.factory', () => manageFactoryOperations(thisRoom));

    // Manage nuker
    profile.measure('room.nuker', () => manageNukerOperations(thisRoom));

    if (Game.time % WALL_CHECK === 0) updateWallHold(thisRoom);
    const held = wallsHeld(thisRoom);

    // Find repair target for room
    // An empty result is stored as "" (falsy), which used to force a full structure scan
    // every tick in rooms with nothing to repair. Retry those rooms every 50 ticks instead.
    // Repair creeps clear the target with `undefined`, which still rescans immediately.
    // A hardened shardX room re-picks every 50 ticks: its repairers share the target and used to
    // pour everything into one rampart (up to 3M hits) while the rest of its ring decayed. So does
    // any room with a ring below RCL8: its ramparts are new and low.
    const spread = Game.time % 50 == 0 && (require('system.shardX').hardened(thisRoom) ||
        (thisRoom.controller && thisRoom.controller.level >= require('base.builder').RING_RCL && thisRoom.controller.level < 8));
    if (Game.time % 1000 == 0 || spread || Memory.repairTarget[thisRoom.name] === undefined ||
        (Memory.repairTarget[thisRoom.name] === "" && Game.time % 50 == 0)) {
        Memory.repairTarget[thisRoom.name] = "";
        const guardSquads = require('system.guardSquads');
        // Young rooms: ramparts only their shell, and only below its cap (towers used to raise any
        // rampart toward its maximum as the least-hit structure).
        const young = guardSquads.rampartCap(thisRoom) !== Infinity;
        const repairTarget = leastHits(runtimeCache.find(thisRoom, FIND_STRUCTURES, {
            filter: (structure) => {
                if (young && structure.structureType === STRUCTURE_RAMPART && !guardSquads.shellRampartDue(thisRoom, structure)) return false;
                if (held && (structure.structureType === STRUCTURE_RAMPART || structure.structureType === STRUCTURE_WALL)) return false;   // walls held
                return (structure.structureType != STRUCTURE_ROAD && structure.structureType != STRUCTURE_CONTAINER && structure.hitsMax - structure.hits >= 200) ||
                    (structure.structureType == STRUCTURE_CONTAINER && structure.hitsMax - structure.hits >= 50000);
            }
        }));
        if (repairTarget) {
            Memory.repairTarget[thisRoom.name] = repairTarget.id;
            //Cap energy harvesting if room meets certain minimums
            if (repairTarget.structureType == STRUCTURE_RAMPART) {
                if (repairTarget.hits >= 50000000 && !Game.flags[thisRoom.name + "50mCap"]) {
                    if (Game.flags[thisRoom.name + "25mCap"]) {
                        Game.flags[thisRoom.name + "25mCap"].remove();
                    }
                    Game.rooms[thisRoom.name].createFlag(47, 4, thisRoom.name + "50mCap");
                } else if (repairTarget.hits >= 25000000 && !Game.flags[thisRoom.name + "25mCap"] && !Game.flags[thisRoom.name + "50mCap"]) {
                    Game.rooms[thisRoom.name].createFlag(47, 4, thisRoom.name + "25mCap");
                }
                if (repairTarget.hits < 25000000) {
                    if (Game.flags[thisRoom.name + "25mCap"]) {
                        Game.flags[thisRoom.name + "25mCap"].remove();
                    }
                    if (Game.flags[thisRoom.name + "50mCap"]) {
                        Game.flags[thisRoom.name + "50mCap"].remove();
                    }
                }
            }
        }
    }

    // Clear road construction sites every 1000 ticks if at construction site cap
    if ((Game.time + 1) % 1000 == 0 && !Game.flags["DoNotClear"]) {
        const siteCount = Object.keys(Game.constructionSites).length;
        if (siteCount >= MAX_CONSTRUCTION_SITES) {
            const roadSites = runtimeCache.find(thisRoom, FIND_CONSTRUCTION_SITES, {
                filter: (site) => site.structureType === STRUCTURE_ROAD && site.progress === 0
            });
            roadSites.forEach(site => site.remove());
        }
    }

    // Check all structures for ramparts, add if missing (not in a young room: room.stage)
    if (Game.time % 10000 == 0 && require('room.stage').established(thisRoom)) {
        let constructionLimitReached = false;

        // Find structures that need rampart protection based on room level
        const excludedTypes = thisRoom.controller.level == 8
            ? [STRUCTURE_RAMPART, STRUCTURE_WALL, STRUCTURE_CONTROLLER, STRUCTURE_EXTRACTOR, STRUCTURE_CONTAINER]
            : [STRUCTURE_RAMPART, STRUCTURE_WALL, STRUCTURE_CONTROLLER, STRUCTURE_EXTRACTOR, STRUCTURE_CONTAINER, STRUCTURE_EXTENSION];

        // Below RCL8 the core only (spawns, towers, storage), and no controller ring (base.builder).
        const coreOnly = thisRoom.controller.level < 8;
        const structuresNeedingRamparts = runtimeCache.find(thisRoom, FIND_MY_STRUCTURES, {
            filter: (structure) => coreOnly
                ? [STRUCTURE_SPAWN, STRUCTURE_TOWER, STRUCTURE_STORAGE].includes(structure.structureType)
                : !excludedTypes.includes(structure.structureType)
        });

        // Check each structure for rampart coverage
        for (const structure of structuresNeedingRamparts) {
            const structuresAtPos = structure.pos.lookFor(LOOK_STRUCTURES);
            const hasRampart = structuresAtPos.some(s => s.structureType === STRUCTURE_RAMPART);

            if (!hasRampart) {
                const result = thisRoom.createConstructionSite(structure.pos.x, structure.pos.y, STRUCTURE_RAMPART);
                if (result === ERR_FULL) {
                    constructionLimitReached = true;
                    break; // Stop if construction site limit reached
                } else if (result === OK) {
                    Memory.LastNotification = `${Game.time} : Rampart generated in ${thisRoom.name}.`;
                }
            }
        }

        // No ramparts round the controller: ramparts go over structures and on the ring only
        // (base.builder rampartTiles; others are removed there).
        if (false) {
            const controllerPos = thisRoom.controller.pos;
            outer: for (let dx = -1; dx <= 1; dx++) {
                for (let dy = -1; dy <= 1; dy++) {
                    if (dx === 0 && dy === 0) continue; // Skip controller position itself

                    const x = controllerPos.x + dx;
                    const y = controllerPos.y + dy;

                    // Check if position is within room bounds
                    if (x >= 1 && x <= 48 && y >= 1 && y <= 48) {
                        const pos = new RoomPosition(x, y, thisRoom.name);
                        const structuresAtPos = pos.lookFor(LOOK_STRUCTURES);
                        const hasRampart = structuresAtPos.some(s => s.structureType === STRUCTURE_RAMPART);
                        const isWall = structuresAtPos.some(s => s.structureType === STRUCTURE_WALL);

                        if (!hasRampart && !isWall) {
                            const result = thisRoom.createConstructionSite(x, y, STRUCTURE_RAMPART);
                            if (result === ERR_FULL) {
                                constructionLimitReached = true;
                                break outer; // Stop if construction site limit reached
                            }
                        }
                    }
                }
            }
        }

        // Generate roads in empty tiles surrounded by at least 2 extensions
        if (!constructionLimitReached) {
            buildExtensionRoads(thisRoom);
        }
    }
}

function handleRoomFlags(thisRoom) {
    // This would contain room-specific flag handling
    // For now, keeping this as a placeholder to maintain functionality
}

module.exports = { processRoomManagement, manageRoomStructures, handleRoomFlags, clearSourceContainers, wallsHeld, updateWallHold, WALL_HOLD, WALL_RESUME };
