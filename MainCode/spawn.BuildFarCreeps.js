const runtimeCache = require('runtime.cache');
const combatIntel = require('combat.intel');
const remoteMining = require('system.remoteMining');
var spawn_BuildFarCreeps = {
    run: function(spawn, thisRoom, energyIndex) {
        if (!spawn.spawning && !global.isSpawnBusy(spawn) && thisRoom.storage && Memory.roomsUnderAttack.indexOf(thisRoom.name) == -1) {
            let controlledCreeps = runtimeCache.homeCreeps(thisRoom.name);

            let Flag25 = false;
            let Flag50 = false;
            let greatNeed = false;
            if ((thisRoom.storage.store[RESOURCE_POWER] && thisRoom.storage.store[RESOURCE_POWER] >= 100) || thisRoom.storage.store[RESOURCE_ENERGY] < 100000) {
                greatNeed = true;
            }
            if (!greatNeed && Game.flags[thisRoom.name + "25mCap"] && !Game.flags[thisRoom.name + "RunningAssault"]) {
                Flag25 = true;
            } else if (!greatNeed && Game.flags[thisRoom.name + "50mCap"] && !Game.flags[thisRoom.name + "RunningAssault"]) {
                Flag25 = true;
                if (!Memory.powerCheckList[thisRoom.name]) {
                    Flag50 = true;
                }
            }

            // Initialize mining operations data structures
            const miningOps = initializeMiningOperations(thisRoom, controlledCreeps, Flag25, Flag50);

            let farMinerConfig = [MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, WORK, WORK, WORK, WORK, WORK, WORK, CARRY, ATTACK];

            //760 Points (Level 3)
            let farGuardConfig = [TOUGH, MOVE, MOVE, MOVE, MOVE, ATTACK, ATTACK, ATTACK, MOVE, HEAL];

            // Default guard when no enemy force has been recorded for the room (alternating
            // melee/ranged). With a recorded force the guard is sized to beat it (guardPlanFor).
            {
                if (Memory.guardType) {
                    if (thisRoom.energyCapacityAvailable >= 1900) {
                        farGuardConfig = [MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, ATTACK, ATTACK, HEAL];
                    } else if (thisRoom.energyCapacityAvailable >= 1280) {
                        farGuardConfig = [MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, ATTACK, ATTACK, HEAL];
                    }
                } else {
                    if (thisRoom.energyCapacityAvailable >= 1790) {
                        farGuardConfig = [TOUGH, TOUGH, TOUGH, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, ATTACK, ATTACK, ATTACK, ATTACK, ATTACK, ATTACK, ATTACK, RANGED_ATTACK, RANGED_ATTACK, MOVE, HEAL];
                    } else if (thisRoom.energyCapacityAvailable >= 1270) {
                        farGuardConfig = [TOUGH, TOUGH, TOUGH, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, ATTACK, ATTACK, ATTACK, ATTACK, ATTACK, ATTACK, MOVE, HEAL];
                    }
                }
            }

            // Default guards: damage parts in front of MOVE, HEAL last (combat.bodies.order).
            farGuardConfig = require('combat.bodies').order(farGuardConfig);

            var prioritizedRole = '';
            var roomTarget = '';
            var flagName = '';
            var storageID = '';
            var healTarget;

            // Same-tick duplicates (several spawns in this room running this census on one tick)
            // are prevented per job: creeps ordered this tick are already in controlledCreeps
            // (runtime.cache notePending). The old role-wide blockedRole check compared a
            // space-joined list with '!=' and never blocked anything.

            // Every way out but onto the Supply tile, the tower supplier's alone (spawn.BuildCreeps5.supplierDirections).
            let buildDirections = require('spawn.BuildCreeps5').supplierDirections(spawn.room, spawn).buildDirections;


            // Check far guards using condensed logic
            const guardConfigs = [
                { index: 0, flag: "FarGuard", temp: "FarGuardTEMP", condition: true },
                { index: 1, flag: "FarGuard2", temp: "FarGuard2TEMP", condition: true },
                { index: 2, flag: "FarGuard3", temp: "FarGuard3TEMP", condition: !Flag50 },
                { index: 3, flag: "FarGuard4", temp: "FarGuard4TEMP", condition: !Flag50 },
                { index: 4, flag: "FarGuard5", temp: "FarGuard5TEMP", condition: !Flag25 },
                { index: 5, flag: "FarGuard6", temp: "FarGuard6TEMP", condition: !Flag25 },
                { index: 6, flag: "FarGuard7", temp: "FarGuard7TEMP", condition: !Flag25 },
                { index: 7, flag: "FarGuard8", temp: "FarGuard8TEMP", condition: !Flag25 },
                { index: 8, flag: "FarGuard9", temp: "FarGuard9TEMP", condition: !Flag25 }
            ];

            let sizedGuard = null;
            for (let config of guardConfigs) {
                const guardFlagName = thisRoom.name + config.flag;
                const tempFlagName = thisRoom.name + config.temp;
                // Any recorded enemy force (players or invaders, last 1500 ticks): send the cheapest
                // ranged/heal kiter the fight estimate says beats it, or a pair. If none is affordable,
                // send nothing: a guard that loses is just fed to them. Disabled remotes only get a
                // guard when such a winning body exists. (Replaces the empire-wide "war mode", which
                // built big fixed bodies long after a threat had passed.)
                const guardRoom = Game.flags[guardFlagName] && Game.flags[guardFlagName].pos.roomName;
                const threat = guardRoom && combatIntel.remoteThreat(guardRoom);
                const threatPlan = threat ? guardPlanFor(threat, thisRoom.energyCapacityAvailable) : null;
                const threatBody = threatPlan ? threatPlan.body : null;
                if (threat && !threatBody) continue;
                if (guardRoom && !remoteMining.reachable(thisRoom.name, guardRoom)) continue;
                if (config.condition && prioritizedRole === '' && !(guardRoom && remoteMining.isDisabled(guardRoom) && !threatBody) &&
                    ((Game.flags[guardFlagName] && Memory.FarRoomsUnderAttack.indexOf(Game.flags[guardFlagName].pos.roomName) != -1) || Game.flags[tempFlagName])) {
                    const guards = miningOps.farGuards[config.index] || [];
                    // A guard that judged its fight unwinnable marks the room outmatched: send a second one.
                    const guardTarget = Math.max(threatPlan ? threatPlan.count : 1,
                        Game.flags[guardFlagName] && combatIntel.isOutmatched(Game.flags[guardFlagName].pos.roomName) ? 2 : 1);
                    if (guards.length < guardTarget && Game.flags[guardFlagName]) {
                        prioritizedRole = 'farGuard';
                        roomTarget = Game.flags[guardFlagName].pos.roomName;
                        flagName = Game.flags[guardFlagName].name;
                        sizedGuard = threatBody;
                        break;
                    }
                }
            }

            var jobSpecific = undefined;
            var node = undefined;   // a mining node (system.remoteMining) instead of a flag

            // Check mining operations using helper function
            if (prioritizedRole === '') {
                const miningConfigs = [
                    { index: 0, flag: "FarMining", condition: true },
                    { index: 1, flag: "FarMining2", condition: true },
                    { index: 2, flag: "FarMining3", condition: !Flag50 },
                    { index: 3, flag: "FarMining4", condition: !Flag50 },
                    { index: 4, flag: "FarMining5", condition: !Flag25 },
                    { index: 5, flag: "FarMining6", condition: !Flag25 },
                    { index: 6, flag: "FarMining7", condition: !Flag25 },
                    { index: 7, flag: "FarMining8", condition: !Flag25 },
                    { index: 8, flag: "FarMining9", condition: !Flag25 }
                ];

                // Remote mining switched off on this shard (runtime.config.remoteMiningEnabled): flags too.
                const flagsOn = require('runtime.config').remoteMiningEnabled();
                for (let config of miningConfigs) {
                    if (flagsOn && config.condition && Game.flags[thisRoom.name + config.flag] && !remoteMining.isDisabled(Game.flags[thisRoom.name + config.flag].pos.roomName) &&
                        remoteMining.reachable(thisRoom.name, Game.flags[thisRoom.name + config.flag].pos.roomName)) {
                        const miners = (miningOps.farMining[config.index] && miningOps.farMining[config.index].miners) || [];
                        const mules = (miningOps.farMining[config.index] && miningOps.farMining[config.index].mules) || [];
                        const claimers = (miningOps.farMining[config.index] && miningOps.farMining[config.index].claimers) || [];
                        
                        if (miners.length < 1) {
                            prioritizedRole = 'farMiner';
                            roomTarget = Game.flags[thisRoom.name + config.flag].pos.roomName;
                            flagName = Game.flags[thisRoom.name + config.flag].name;
                            
                            if (Game.flags[Game.flags[thisRoom.name + config.flag].pos.roomName + "SKRoom"]) {
                                jobSpecific = "SKMiner";
                                if (config.flag === "FarMining8" && Game.flags[thisRoom.name + "8Expensive"]) {
                                    farMinerConfig = [WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, CARRY, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL];
                                } else {
                                    farMinerConfig = [WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, CARRY, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL];
                                }
                            } else if (Game.flags[Game.flags[thisRoom.name + config.flag].pos.roomName + "NoSKRoom"]) {
                                farMinerConfig = [WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, CARRY, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE];
                            }
                            break;
                        } else if (mules.length < remoteMining.haulFor(thisRoom, Game.flags[thisRoom.name + config.flag]).mules) {
                            prioritizedRole = 'farMule';
                            roomTarget = Game.flags[thisRoom.name + config.flag].pos.roomName;
                            flagName = Game.flags[thisRoom.name + config.flag].name;
                            storageID = thisRoom.storage.id;
                            break;
                        } else if (claimers.length < 1 && Memory.FarClaimerNeeded[Game.flags[thisRoom.name + config.flag].pos.roomName] &&
                            !(Game.flags[thisRoom.name + config.flag].room && Game.flags[thisRoom.name + config.flag].room.controller &&
                                Game.flags[thisRoom.name + config.flag].room.controller.my)) {
                            prioritizedRole = 'farClaimer';
                            roomTarget = Game.flags[thisRoom.name + config.flag].pos.roomName;
                            flagName = Game.flags[thisRoom.name + config.flag].name;
                            break;
                        }
                    }
                }
            }

            // Mining nodes (system.remoteMining's plan): guards for attacked node rooms, then a miner,
            // its mules and the room's reserver per node, nearest first. Hand-placed flags above
            // come first.
            if (prioritizedRole === '') {
                const job = nodeJob(thisRoom, controlledCreeps, Flag25, Flag50);
                if (job) {
                    prioritizedRole = job.role;
                    roomTarget = job.room;
                    node = job.node;
                    flagName = undefined;
                    if (job.role === 'farMule') storageID = thisRoom.storage.id;
                    if (job.role === 'farGuard') sizedGuard = job.body;
                }
            }

            // Check mineral mining operations (Seasonal World: system.commodities spawns these itself,
            // without the remote-mining conditions this spawner runs under).
            if (prioritizedRole === '' && thisRoom.terminal && !require('runtime.world').isSeason()) {
                const mineralConfigs = [
                    { index: 0, flag: "FarMineral" },
                    { index: 1, flag: "FarMineral2" },
                    { index: 2, flag: "FarMineral3" }
                ];

                for (let config of mineralConfigs) {
                    const miners = miningOps.farMineralMiners[config.index] || [];
                    if (Game.flags[thisRoom.name + config.flag] && miners.length < 1) {
                        prioritizedRole = 'farMineralMiner';
                        roomTarget = Game.flags[thisRoom.name + config.flag].pos.roomName;
                        flagName = Game.flags[thisRoom.name + config.flag].name;
                        storageID = thisRoom.terminal.id;
                        farMinerConfig = depositMinerBody(thisRoom.energyCapacityAvailable);
                        break;
                    }
                }
            }

            if (prioritizedRole != '') {
                if (prioritizedRole == 'farClaimer') {
                    var farClaimerConfig = getClaimerBuild(thisRoom.energyCapacityAvailable, controllerWalled(roomTarget));
                    let configCost = calculateConfigCost(farClaimerConfig);
                    if (configCost <= Memory.CurrentRoomEnergy[energyIndex]) {
                        Memory.CurrentRoomEnergy[energyIndex] = Memory.CurrentRoomEnergy[energyIndex] - configCost;
                        spawn.spawnCreep(farClaimerConfig, 'reserver_' + spawn.name + '_' + Game.time, {
                            memory: {
                                priority: prioritizedRole,
                                destination: roomTarget,
                                fromSpawn: spawn.id,
                                homeRoom: thisRoom.name,
                                deathWarn: _.size(farClaimerConfig) * 5,
                                targetFlag: flagName,
                                node: node
                            },
                            directions: buildDirections
                        });
                        global.setSpawnBusy(spawn);
                        Memory.FarClaimerNeeded[roomTarget] = false;
                        Memory.creepInQue.push(thisRoom.name, prioritizedRole, '', spawn.name);
                    }
                } else if (prioritizedRole == 'farMiner') {
                    let configCost = calculateConfigCost(farMinerConfig);
                    if (configCost <= Memory.CurrentRoomEnergy[energyIndex]) {
                        Memory.CurrentRoomEnergy[energyIndex] = Memory.CurrentRoomEnergy[energyIndex] - configCost;
                        spawn.spawnCreep(farMinerConfig, 'farMiner_' + spawn.name + '_' + Game.time, {
                            memory: {
                                priority: prioritizedRole,
                                destination: roomTarget,
                                fromSpawn: spawn.id,
                                homeRoom: thisRoom.name,
                                deathWarn: _.size(farMinerConfig) * 8,
                                targetFlag: flagName,
                                node: node,
                                jobSpecific: jobSpecific
                            },
                            directions: buildDirections
                        });
                        global.setSpawnBusy(spawn);
                        Memory.creepInQue.push(thisRoom.name, prioritizedRole, '', spawn.name);
                    }
                } else if (prioritizedRole == 'farMule') {
                    var farMuleConfig = getMuleBuild(thisRoom.energyCapacityAvailable, thisRoom, node ? node.trip : remoteMining.tripFor(thisRoom.name, Game.flags[flagName]));
                    let configCost = calculateConfigCost(farMuleConfig);
                    if (configCost <= Memory.CurrentRoomEnergy[energyIndex]) {
                        Memory.CurrentRoomEnergy[energyIndex] = Memory.CurrentRoomEnergy[energyIndex] - configCost;
                        spawn.spawnCreep(farMuleConfig, 'farMule_' + spawn.name + '_' + Game.time, {
                            memory: {
                                priority: prioritizedRole,
                                destination: roomTarget,
                                homeRoom: thisRoom.name,
                                storageSource: storageID,
                                fromSpawn: spawn.id,
                                deathWarn: _.size(farMuleConfig) * 6,
                                targetFlag: flagName,
                                node: node
                            },
                            directions: buildDirections
                        });
                        global.setSpawnBusy(spawn);
                        Memory.creepInQue.push(thisRoom.name, prioritizedRole, '', spawn.name);
                    }
                } else if (prioritizedRole == 'farGuard') {
                    if (sizedGuard) {
                        farGuardConfig = sizedGuard;
                    }
                    let configCost = calculateConfigCost(farGuardConfig);
                    if (configCost <= Memory.CurrentRoomEnergy[energyIndex]) {
                        Memory.CurrentRoomEnergy[energyIndex] = Memory.CurrentRoomEnergy[energyIndex] - configCost;
                        var warnMulti = 5;
                        spawn.spawnCreep(farGuardConfig, 'guard_' + spawn.name + '_' + Game.time, {
                            memory: {
                                priority: prioritizedRole,
                                destination: roomTarget,
                                homeRoom: thisRoom.name,
                                fromSpawn: spawn.id,
                                deathWarn: _.size(farGuardConfig) * warnMulti,
                                targetFlag: flagName,
                                node: node
                            },
                            directions: buildDirections
                        });
                        global.setSpawnBusy(spawn);
                        Memory.creepInQue.push(thisRoom.name, prioritizedRole, '', spawn.name);
                    }
                    if (!sizedGuard) {
                        Memory.guardType = !Memory.guardType; // default guards alternate melee/ranged
                    }
                } else if (prioritizedRole == 'farMineralMiner') {
                    let configCost = calculateConfigCost(farMinerConfig);
                    if (configCost <= Memory.CurrentRoomEnergy[energyIndex]) {
                        Memory.CurrentRoomEnergy[energyIndex] = Memory.CurrentRoomEnergy[energyIndex] - configCost;
                        spawn.spawnCreep(farMinerConfig, 'mineralMiner_' + spawn.name + '_' + Game.time, {
                            memory: {
                                priority: prioritizedRole,
                                destination: roomTarget,
                                homeRoom: thisRoom.name,
                                fromSpawn: spawn.id,
                                storageSource: storageID,
                                deathWarn: _.size(farMinerConfig) * 5,
                                targetFlag: flagName,
                                node: node
                            },
                            directions: buildDirections
                        });
                        global.setSpawnBusy(spawn);
                        Memory.creepInQue.push(thisRoom.name, prioritizedRole, '', spawn.name);
                    }
                }
            }

        }
    }
}

// The next creep the home's mining nodes need, or null: { role, room, node, body? }.
//   farGuard    a node room in FarRoomsUnderAttack: guards sized to the recorded threat (as the flag
//               guards); none when no affordable body would win, or the room is backed off
//   farMiner    one per node;  farMule  as many as the node's round trip needs (remoteMining.haul)
//   farClaimer  one per node room while its reservation needs topping up (FarClaimerNeeded)
// Nodes past the 25M/50M rampart caps (third and later with 50mCap, fifth and later with 25mCap)
// are skipped, like the flag slots.
function nodeJob(thisRoom, controlledCreeps, Flag25, Flag50) {
    const all = remoteMining.nodes(thisRoom.name).filter((n, i) => !(Flag50 && i >= 2) && !(Flag25 && i >= 4));
    if (!all.length) return null;
    const mine = Object.values(controlledCreeps).filter(c => c && c.memory && c.memory.homeRoom === thisRoom.name && c.memory.node);
    const of = (role, test) => mine.filter(c => c.memory.priority === role && test(c.memory.node)).length;
    const rooms = Array.from(new Set(all.map(n => n.r)));
    for (const room of rooms) {
        if (Memory.FarRoomsUnderAttack.indexOf(room) === -1) continue;
        const threat = combatIntel.remoteThreat(room);
        const plan = threat ? guardPlanFor(threat, thisRoom.energyCapacityAvailable) : null;
        if (threat && !plan) continue;                                   // nothing affordable wins: don't feed them
        if ((remoteMining.isDisabled(room) && !plan) || !remoteMining.reachable(thisRoom.name, room)) continue;
        const wanted = Math.max(plan ? plan.count : 1, combatIntel.isOutmatched(room) ? 2 : 1);
        if (of('farGuard', n => n.r === room) < wanted) return { role: 'farGuard', room, node: remoteMining.guardRef(room), body: plan ? plan.body : null };
    }
    for (const n of all) {
        if (remoteMining.isDisabled(n.r) || !remoteMining.reachable(thisRoom.name, n.r)) continue;
        if (!of('farMiner', m => m.id === n.id)) return { role: 'farMiner', room: n.r, node: remoteMining.nodeRef(n) };
        if (of('farMule', m => m.id === n.id) < remoteMining.haul(thisRoom.energyCapacityAvailable, n.trip).mules) {
            return { role: 'farMule', room: n.r, node: remoteMining.nodeRef(n) };
        }
        const claimers = Object.values(controlledCreeps).filter(c => c && c.memory && c.memory.priority === 'farClaimer' && c.memory.destination === n.r).length;
        // No reserver for a room of ours (a shardX decoy mined as a remote): it cannot be reserved.
        const ours = Game.rooms[n.r] && Game.rooms[n.r].controller && Game.rooms[n.r].controller.my;
        if (!claimers && !ours && Memory.FarClaimerNeeded[n.r]) return { role: 'farClaimer', room: n.r, node: remoteMining.nodeRef(n) };
    }
    return null;
}

// A remote whose controller a reserver found walled off (creep.farMining notes remoteIntel cw):
// the next reserver comes with an ATTACK part to break through (creep.breach). Kept WALLED_TTL.
const WALLED_TTL = 20000;
// Or seen to be now: walls or someone's ramparts on every open tile round it (shardX decoys we unclaimed keep the walls
// their creeps put up), so the first reserver comes with the ATTACK part already.
function walledNow(roomName) {
    const room = Game.rooms[roomName], c = room && room.controller;
    if (!c || !c.pos || !room.getTerrain) return false;
    const near = runtimeCache.find(room, FIND_STRUCTURES).filter(s => s.pos && Math.abs(s.pos.x - c.pos.x) <= 1 && Math.abs(s.pos.y - c.pos.y) <= 1);
    const barrier = require('creep.breach').barrier;
    if (!near.some(barrier)) return false;
    const terrain = room.getTerrain();
    for (let x = c.pos.x - 1; x <= c.pos.x + 1; x++) for (let y = c.pos.y - 1; y <= c.pos.y + 1; y++) {
        if ((x === c.pos.x && y === c.pos.y) || terrain.get(x, y) & TERRAIN_MASK_WALL) continue;
        if (!near.some(s => s.pos.x === x && s.pos.y === y && (barrier(s) || OBSTACLE_TYPES.includes(s.structureType)))) return false;
    }
    return true;
}
function controllerWalled(roomName) {
    if (walledNow(roomName)) return true;
    const intel = Memory.remoteIntel && Memory.remoteIntel[roomName];
    return !!(intel && intel.cw && Game.time - intel.cw < WALLED_TTL);
}

function getClaimerBuild(energyCap, walled) {
    var thisConfig = [];
    if (walled && energyCap >= BODYPART_COST[ATTACK] + BODYPART_COST[MOVE] + BODYPART_COST[CLAIM] + BODYPART_COST[MOVE]) {
        thisConfig.push(ATTACK, MOVE);
        energyCap -= BODYPART_COST[ATTACK] + BODYPART_COST[MOVE];
    }

    // CLAIM/MOVE pairs only: the old trailing MOVE + ATTACK was never used (claimers avoid fights).
    var ConfigCost = BODYPART_COST[CLAIM] + BODYPART_COST[MOVE]

    while ((energyCap / ConfigCost) >= 1) {
        thisConfig.push(CLAIM);
        thisConfig.push(MOVE);
        energyCap = energyCap - ConfigCost;
        if (thisConfig.length >= (walled ? 18 : 16)) {
            break;
        }
    }
    thisConfig.sort();
    return thisConfig;
}

// Far mule: CARRY/MOVE 1:1 (full speed on unpaved plains even when full; remote rooms have no
// roads). Sized to the source (system.remoteMining.haul): the source's mules together carry one
// round trip of output plus 15%, so close sources don't get (and don't lose) a 2500-energy
// hauler, and far ones get several. Unplanned (manual) flags get the max.
// Highway deposit miner: WORK, CARRY and MOVE 3:2:5 (650 energy a set), up to 5 sets (50 parts, 15
// WORK). It used to be the 50-part body only (3,250 energy: RCL7+); a smaller home sends a smaller
// one (the Seasonal World mines deposits from RCL6, a terminal and 2,300 energy).
function depositMinerBody(energyCap) {
    const sets = Math.max(1, Math.min(5, Math.floor(energyCap / 650)));
    const body = [];
    for (let i = 0; i < sets * 3; i++) body.push(WORK);
    for (let i = 0; i < sets * 2; i++) body.push(CARRY);
    for (let i = 0; i < sets * 5; i++) body.push(MOVE);
    return body;
}

function getMuleBuild(energyCap, thisRoom, trip) {
    const affordable = Math.min(25, Math.floor(energyCap / (BODYPART_COST[CARRY] + BODYPART_COST[MOVE])));
    const pairs = trip ? remoteMining.haul(energyCap, trip).pairs : affordable;
    const body = [];
    for (let i = 0; i < pairs; i++) body.push(CARRY);
    for (let i = 0; i < pairs; i++) body.push(MOVE);
    return body;
}

// Player threat in a remote room: the cheapest full-speed ranged/heal kiter that the shared fight
// estimate (combat.intel.verdictFor) says beats the recorded force, alone or as a pair. Returns
// { body, count } or null when even two max-size guards would lose (send nothing, don't feed).
// Kiters can disengage, which a melee guard against players cannot.
// "Beats" is played out (combat.intel.simulate): the force as one blob that never weakens, our guards losing
// their front RANGED_ATTACK as they are hit and pulling out at GUARD_FLOOR of their hits. The totals alone
// (verdictFor) sent one 22 RANGED_ATTACK guard against two of Kalgen's 5 RANGED_ATTACK + 5 HEAL guardians
// (shardX E18N44): a win on paper, but its damage faded below their healing as its front parts went.
// Plans are kept on the heap by force and energy (the search plays out a few hundred fights).
const GUARD_FLOOR = 0.35;
const plans = new Map();
function guardPlanFor(threat, energyCap) {
    const key = threat.d + '/' + threat.h + '/' + threat.e + '/' + energyCap;
    if (plans.has(key)) return plans.get(key);
    if (plans.size > 100) plans.clear();
    const plan = searchPlan(threat, energyCap);
    plans.set(key, plan);
    return plan;
}
// A fight that drags on lets them walk off and heal, and holds our guard there: the plan must win within
// GUARD_TICKS (cheapest such), else the quickest win there is.
const GUARD_TICKS = 50;
function searchPlan(threat, energyCap) {
    const them = [combatIntel.simFighter({ dps: threat.d, heal: threat.h, ehp: threat.e })];
    let slow = null;
    for (const count of [1, 2]) {
        let best = null;
        for (let ranged = 1; ranged <= 25; ranged++) {
            for (let heal = 0; ranged + heal <= 25; heal++) {
                const cost = ranged * (BODYPART_COST[RANGED_ATTACK] + BODYPART_COST[MOVE]) + heal * (BODYPART_COST[HEAL] + BODYPART_COST[MOVE]);
                if (cost > energyCap || (best && cost >= best.cost)) continue;
                const one = combatIntel.simFighter({ body: kiterBody(ranged, heal) });
                const us = Array.from({ length: count }, () => one);
                const sim = combatIntel.simulate(us, them, { floor: GUARD_FLOOR });
                if (!sim.win) continue;
                if (sim.ticks <= GUARD_TICKS) best = { cost, ranged, heal };
                else if (!slow || sim.ticks < slow.ticks) slow = { ticks: sim.ticks, ranged, heal, count };
            }
        }
        if (best) return { body: kiterBody(best.ranged, best.heal), count };
    }
    return slow ? { body: kiterBody(slow.ranged, slow.heal), count: slow.count } : null;
}

function guardBodyFor(threat, energyCap) {
    const plan = guardPlanFor(threat, energyCap);
    return plan ? plan.body : null;
}

function kiterBody(ranged, heal) {
    // Ranged parts in front, MOVE in the middle, HEAL last (damage hits the front parts first).
    const body = [];
    for (let i = 0; i < ranged; i++) body.push(RANGED_ATTACK);
    for (let i = 0; i < ranged + heal; i++) body.push(MOVE);
    for (let i = 0; i < heal; i++) body.push(HEAL);
    return body;
}

function calculateConfigCost(bodyConfig) {
    var totalCost = 0;
    for (let thisPart of bodyConfig) {
        totalCost = totalCost + BODYPART_COST[thisPart];
    }
    return totalCost;
}

function initializeMiningOperations(thisRoom, controlledCreeps, Flag25, Flag50) {
    const roomName = thisRoom.name;
    const result = {
        farMining: [],
        farGuards: [],
        farMineralMiners: []
    };

    const miningFlagToIndex = {};
    const miningDestinationToIndex = {};
    const guardFlagToIndex = {};
    const mineralFlagToIndex = {};


    // Mining operations configurations
    const miningConfigs = [
        { suffix: "", condition: true },
        { suffix: "2", condition: true },
        { suffix: "3", condition: !Flag50 },
        { suffix: "4", condition: !Flag50 },
        { suffix: "5", condition: !Flag25 },
        { suffix: "6", condition: !Flag25 },
        { suffix: "7", condition: !Flag25 },
        { suffix: "8", condition: !Flag25 },
        { suffix: "9", condition: !Flag25 }
    ];

    // Initialize mining operations
    for (let i = 0; i < miningConfigs.length; i++) {
        const config = miningConfigs[i];
        const miningFlag = roomName + "FarMining" + config.suffix;
        
        result.farMining[i] = { mules: [], claimers: [], miners: [] };
        
        if (config.condition && Game.flags[miningFlag]) {
            miningFlagToIndex[miningFlag] = i;

            const destination = Game.flags[miningFlag].pos.roomName;
            if (!miningDestinationToIndex[destination]) {
                miningDestinationToIndex[destination] = [];
            }
            miningDestinationToIndex[destination].push(i);
        }
    }

    // Guard operations configurations
    const guardConfigs = [
        { suffix: "", condition: true },
        { suffix: "2", condition: true },
        { suffix: "3", condition: !Flag50 },
        { suffix: "4", condition: !Flag50 },
        { suffix: "5", condition: !Flag25 },
        { suffix: "6", condition: !Flag25 },
        { suffix: "7", condition: !Flag25 },
        { suffix: "8", condition: !Flag25 },
        { suffix: "9", condition: !Flag25 }
    ];

    // Initialize guard operations
    for (let i = 0; i < guardConfigs.length; i++) {
        const config = guardConfigs[i];
        const guardFlag = roomName + "FarGuard" + config.suffix;
        const tempFlag = roomName + "FarGuard" + config.suffix + "TEMP";
        
        result.farGuards[i] = [];
        
        if (config.condition && (Game.flags[guardFlag] || Game.flags[tempFlag])) {
            guardFlagToIndex[guardFlag] = i;
        }
    }

    // Mineral mining operations
    const mineralConfigs = ["", "2", "3"];
    for (let i = 0; i < mineralConfigs.length; i++) {
        const mineralFlag = roomName + "FarMineral" + mineralConfigs[i];
        
        result.farMineralMiners[i] = [];
        
        if (Game.flags[mineralFlag]) {
            mineralFlagToIndex[mineralFlag] = i;
        }
    }

    for (const creepName in controlledCreeps) {
        const creep = controlledCreeps[creepName];
        if (!creep || !creep.memory || creep.memory.homeRoom != roomName) {
            continue;
        }

        const priority = creep.memory.priority;

        if (priority == 'farGuard') {
            const guardIndex = guardFlagToIndex[creep.memory.targetFlag];
            if (guardIndex !== undefined) {
                result.farGuards[guardIndex].push(creep);
            }
            continue;
        }

        if (priority == 'farMule') {
            const miningIndex = miningFlagToIndex[creep.memory.targetFlag];
            if (miningIndex !== undefined) {
                result.farMining[miningIndex].mules.push(creep);
            }
            continue;
        }

        if (priority == 'farMiner') {
            const miningIndex = miningFlagToIndex[creep.memory.targetFlag];
            if (miningIndex !== undefined) {
                result.farMining[miningIndex].miners.push(creep);
            }
            continue;
        }

        if (priority == 'farClaimer') {
            const destinationIndexes = miningDestinationToIndex[creep.memory.destination];
            if (destinationIndexes && destinationIndexes.length) {
                for (let d = 0; d < destinationIndexes.length; d++) {
                    result.farMining[destinationIndexes[d]].claimers.push(creep);
                }
            }
            continue;
        }

        if (priority == 'farMineralMiner') {
            const mineralIndex = mineralFlagToIndex[creep.memory.targetFlag];
            if (mineralIndex !== undefined) {
                result.farMineralMiners[mineralIndex].push(creep);
            }
        }
    }

    return result;
}

spawn_BuildFarCreeps.getMuleBuild = getMuleBuild;   // exposed for tests
spawn_BuildFarCreeps.guardBodyFor = guardBodyFor;
spawn_BuildFarCreeps.guardPlanFor = guardPlanFor;
spawn_BuildFarCreeps.getClaimerBuild = getClaimerBuild;
spawn_BuildFarCreeps.controllerWalled = controllerWalled;
spawn_BuildFarCreeps.depositMinerBody = depositMinerBody;
spawn_BuildFarCreeps.nodeJob = nodeJob;
module.exports = spawn_BuildFarCreeps;
