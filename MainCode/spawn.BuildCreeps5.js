const runtimeCache = require('runtime.cache');
const { operatorPresent } = require('creep.baseOp');
const defenseWatch = require('defense.watch');
const maintenance = require('system.maintenance');
const labPlanner = require('system.labs');
const essentials = require('spawn.essentials');
const mineralBudget = require('system.mineralBudget');
const MINERAL_ROOM = 1000;            // free room in the mineral container below which no mineral miner is spawned (mineralContainerFull)
const UP_SUPPLIER_CARRY = 8;           // 400 carried: half an upgrade link
const ATTACK_REPAIRERS = 3;            // repairers at least, under attack by a player (wallRepairDue)
const ATTACK_REPAIR_ENERGY = 20000;     // ...with this much in storage: below it the towers get the energy
const UP_SUPPLIER_WORK_MAX = 10;
const UP_SUPPLIER_WORK_DEFAULT = 2;     // until the room's energy budget is trusted
const RING_ROADS_SHARE = 0.9;        // of the ring's plain tiles with a road before defenders are built for roads
var spawn_BuildCreeps5 = {
    run: function (spawn, thisRoom, RoomCreeps, energyIndex) {
        // Cache frequently used values
        const roomName = thisRoom.name;
        const controller = thisRoom.controller;
        const storage = thisRoom.storage;
        const terminal = thisRoom.terminal;
        const energyCapacity = thisRoom.energyCapacityAvailable;
        
        // Categorize creeps efficiently in a single pass
        const creepCounts = this.categorizeCreeps(RoomCreeps);
        // Dedicated builders while the room has sites to finish (builderMax).
        const builders = (RoomCreeps || []).filter(c => c && c.memory && c.memory.homeRoom === thisRoom.name &&
            (c.memory.priority === 'builder' || c.memory.priority === 'builderNearDeath'));
        const builderMax = this.builderMax(thisRoom);
        
        // Extract individual counts for readability
        const {
            miners, upgradeMiners, storageMiners, mules, upgraders, mineralMiners,
            repairers, suppliers, distributors, upSuppliers, scrapers, labWorkers,
            salvagers, defenders
        } = creepCounts;

        // Get cached room data and configuration
        const roomConfig = this.getRoomConfiguration(roomName, storage, terminal, controller, energyCapacity);
        let { 
            minerMax, muleMax, upgraderMax, repairMax, upSupplierMax, supplierMax,
            distributorMax, labWorkerMax, salvagerMax, scraperMax,
            mineralConfig, regenPower, pNeedDist
        } = roomConfig;

        // Get cached structure references
        const structures = this.getCachedStructures(roomName);
        const { strSources, strLinks, strMineral, strTerminal, strExtractor } = structures;
        this.rebalanceMiners(creepCounts, strSources, strLinks, roomName);
        // Links by purpose (system.links): the storage (hub) receiver for haulers, the upgrade
        // receiver for upgraders, and the sender by the upgrade miner's source.
        const hubLinkId = this.linkId(thisRoom, 'store');
        const upLinkId = this.linkId(thisRoom, 'up');
        const minerLinkId = this.minerLinkFor(thisRoom, strSources[1]);
        let readyForMineral = false;
        let mineralType = '';
        
        // Safely get mineral type with null checks
        if (strMineral && strMineral.length > 0) {
            let mineralObj = Game.getObjectById(strMineral[0]);
            if (mineralObj) {
                mineralType = mineralObj.mineralType;
            }
        }

        if (strExtractor && strExtractor.length > 0 && thisRoom.terminal && strMineral && strMineral.length > 0 && mineralType && (!thisRoom.terminal.store[mineralType] || thisRoom.terminal.store[mineralType] <= 10000) &&
            !this.mineralContainerFull(Game.getObjectById(strMineral[0]))) {
            readyForMineral = true;
        }

        if (thisRoom.energyCapacityAvailable >= 1550) {
            upgraderMax--;
        }

        // Salvager on demand: tombstones or dropped resources worth collecting, or a weak
        // attack being prepared for (roomsPrepSalvager).
        if (salvagerMax > 0 && !this.hasSalvage(thisRoom)) {
            salvagerMax = 0;
        }
        
        // Apply room-specific configurations
        this.applyRoomConfigurations(roomConfig, thisRoom, creepCounts);

        let roomMineral = null;
        if (strMineral && strMineral.length > 0) {
            roomMineral = Game.getObjectById(strMineral[0]);
        }

        if (Memory.roomsUnderAttack.indexOf(thisRoom.name) != -1 && !thisRoom.controller.safeMode) {
            //Custom limits for beseiged rooms
            minerMax = 1;
            muleMax = 1;
            upgraderMax = thisRoom.controller.level < 8 ? 1 : 0;   // below RCL8 one upgrader always
            repairMax = 3;
            upSupplierMax = 0;
            supplierMax = 1;
            if (operatorPresent(thisRoom.name)) {
                //The RoomOperator is robust enough to make up for multiple roles
                if (pNeedDist) {
                    distributorMax = 1;
                } else {
                    distributorMax = 0;
                }
                muleMax = 0;
            }
        }

        if (Game.flags[thisRoom.name + "upFocus"]) {
            //Laser focus on upgrading
            muleMax = muleMax + repairMax;
            upgraderMax = upgraderMax + repairMax;
            repairMax = 0;
        }

        // Check if room's lowest health rampart exceeds 290 million hitpoints
        // If so, block production of repair creeps to minimize CPU impact
        if (Memory.repairTarget[thisRoom.name]) {
            let repairTarget = Game.getObjectById(Memory.repairTarget[thisRoom.name]);
            if (repairTarget && repairTarget.structureType === STRUCTURE_RAMPART && repairTarget.hits > 290000000) {
                repairMax = 0;
            }
        }

        // Upgraders and repairers from what the room earns (system.energyFlow), once it has the data;
        // the storage breakpoints above until then.
        // Hard rampart caps (25M/50M flags, the 290M check above) stay; storage breakpoints don't.
        const repairTargetObj = Memory.repairTarget[thisRoom.name] && Game.getObjectById(Memory.repairTarget[thisRoom.name]);
        // Walls held (system.rooms.wallsHeld: pre-RCL8, weakest at 10M, not under attack): no repairers.
        const wallsHeld = require('system.rooms').wallsHeld(thisRoom);
        if (wallsHeld) repairMax = 0;
        const repairCapped = wallsHeld || !!(Game.flags[thisRoom.name + "25mCap"] || Game.flags[thisRoom.name + "50mCap"] ||
            (repairTargetObj && repairTargetObj.structureType === STRUCTURE_RAMPART && repairTargetObj.hits > 290000000));
        // Stores falling under the reserve: spenders spawn small (system.energyFlow.lean).
        const lean = require('system.energyFlow').lean(thisRoom);
        const flow = require('system.energyFlow').staffing(thisRoom,
            { upgrade: 12, repair: this.repairWork(thisRoom), repairSizes: this.repairSizes(thisRoom), repairCapped },
            { upgraderMax, repairMax });
        // The repairer body the budget picked (fewer, bigger), else the storage tiers (repairWork).
        let repairWork = null;
        if (flow) {
            if (flow.upgraderModules !== undefined) upgraderMax = flow.upgraderModules;
            repairMax = flow.repairMax;
            if (flow.repairWork) repairWork = flow.repairWork;
        }

        //Returns [upgraderMax, upgraderConfig]
        let upgraderResults = GetUpgraderConfig(upgraderMax, thisRoom.energyCapacityAvailable, thisRoom.controller.level)
            upgraderMax = upgraderResults[0]
            let upgraderConfig = upgraderResults[1]

        // RCL8 controller upkeep and maintenance-mode staffing (see lowCpuStaffing).
        const lowCpu = this.lowCpuStaffing(thisRoom, { upgraderMax, upgraderConfig, upSupplierMax, minerMax, repairMax, salvagerMax, muleMax, distributorMax, pNeedDist });
        ({ upgraderMax, upgraderConfig, upSupplierMax, minerMax, repairMax, salvagerMax, muleMax, distributorMax } = lowCpu);
        // Under attack at RCL8: no upgrader (upkeep included) unless the controller's timer is critical.
        if (maintenance.attackHold(thisRoom)) upgraderMax = 0;
        // No more upgrader WORK than the links can keep fed (capUpgraders).
        ({ upgraderMax, upgraderConfig } = this.capUpgraders(thisRoom, upgraderMax, upgraderConfig));
        // Under attack by a player, the walls are what the fight is about: at least ATTACK_REPAIRERS
        // repairers whatever the energy flow says (it cut them to fit the economy), and they spawn right
        // after the defenders and the room's essentials (the order below).
        const wallRepair = this.wallRepairDue(thisRoom, repairCapped);
        if (wallRepair) repairMax = Math.max(repairMax, ATTACK_REPAIRERS);
        // Short of energy with no wall under fire or low (creep.repair.saving): one stays for when there is.
        if (!require('creep.repair').anyDue(thisRoom)) repairMax = Math.min(repairMax, 1);
        // Their size counts the energy the shard's other rooms could send it (system.energyAid.donorSpare): the
        // aid comes once its stores run low, so it is sized for the fight, not for what it holds alone.
        // Bigger than the room's own tiers: not halved as lean either (lean is its stores falling, which
        // the aid answers).
        let aidedRepair = false;
        if (wallRepair) {
            const own = repairWork || this.repairWork(thisRoom);
            const aided = this.repairWork(thisRoom, require('system.energyAid').donorSpare(thisRoom));
            if (aided > own) {
                repairWork = aided;
                aidedRepair = true;
            }
        }
        // Nukes on their way: repairers enough to have the ramparts against them ready in time (defense.nukes), of
        // the largest body, spawned as under attack. Upgraders wait while the energy for it is short.
        const nukeStaff = require('defense.nukes').staffing(thisRoom, this.repairSizes(thisRoom)[0] || 4);
        if (nukeStaff) {
            repairMax = Math.max(repairMax, nukeStaff.repairers);
            repairWork = this.repairSizes(thisRoom)[0] || 4;
            aidedRepair = true;
            if (nukeStaff.short && !maintenance.controllerCritical(controller)) upgraderMax = 0;
        }
        // Attackers on the way to a job outside the walls (or in another walled pocket): nobody is spawned for it (defense.shelter).
        const shelter = require('defense.shelter');
        const farSourceAt = strSources.length > 1 && Game.getObjectById(strSources[1]);
        const upgradeSourceCut = !!farSourceAt && shelter.cutOff(thisRoom, farSourceAt.pos, 1);
        if (upgradeSourceCut) minerMax = Math.min(minerMax, storageMiners.length ? 0 : 1);
        if (!maintenance.controllerCritical(thisRoom.controller) && shelter.cutOff(thisRoom, thisRoom.controller.pos, 3)) { upgraderMax = 0; upSupplierMax = 0; }
        if (readyForMineral && roomMineral && shelter.cutOff(thisRoom, roomMineral.pos, 1)) readyForMineral = false;
        const controllerUpkeep = lowCpu.controllerUpkeep;
            let bareMinConfig = [MOVE, WORK, WORK, CARRY];
        // Supplier spawn directions (see supplierDirections).
        let { buildDirections, supplierDirection } = this.supplierDirections(thisRoom, spawn);

        if (!RoomCreeps || RoomCreeps.length <= 1) {
            if (thisRoom.storage && thisRoom.storage.store[RESOURCE_ENERGY] >= 500 || thisRoom.terminal && thisRoom.terminal.store[RESOURCE_ENERGY] >= 500) {
                let configCost = calculateConfigCost([MOVE, MOVE, CARRY, CARRY, CARRY, CARRY]);
                if (configCost <= Memory.CurrentRoomEnergy[energyIndex]) {
                    Memory.CurrentRoomEnergy[energyIndex] = Memory.CurrentRoomEnergy[energyIndex] - configCost;
                    //In case of complete destruction, make a minimum viable worker
                    //Make sure 5+ work code has harvester backup path
                    let connectedLink = hubLinkId;
                    spawn.spawnCreep([MOVE, MOVE, CARRY, CARRY, CARRY, CARRY], 'dist_' + spawn.name + '_' + Game.time, {
                        memory: {
                            priority: 'distributor',
                            deathWarn: _.size([MOVE, MOVE, CARRY, CARRY, CARRY, CARRY]) * 4,
                            fromSpawn: spawn.id,
                            homeRoom: thisRoom.name,
                            linkSource: connectedLink
                        },
                        directions: buildDirections
                    });
                    global.setSpawnBusy(spawn);
                }
            } else if (thisRoom.storage) {
                let configCost = calculateConfigCost([MOVE, WORK, WORK, CARRY]);
                if (configCost <= Memory.CurrentRoomEnergy[energyIndex]) {
                    Memory.CurrentRoomEnergy[energyIndex] = Memory.CurrentRoomEnergy[energyIndex] - configCost;
                    //In case of complete destruction, make a minimum viable worker
                    //Make sure 5+ work code has harvester backup path
                    spawn.spawnCreep([MOVE, WORK, WORK, CARRY], 'miner_' + spawn.name + '_' + Game.time, {
                        memory: {
                            priority: 'miner',
                            mineSource: strSources[0],
                            linkSource: thisRoom.storage.id,
                            jobSpecific: 'storageMiner',
                            ignoreTravel: false,
                            atSpot: false,
                            minePower: 2 * HARVEST_POWER,
                            deathWarn: _.size([MOVE, WORK, WORK, CARRY]) * 4,
                            fromSpawn: spawn.id,
                            homeRoom: thisRoom.name
                        },
                        directions: buildDirections
                    });
                    global.setSpawnBusy(spawn);
                }
            }
        } else if (this.siegeSalvagerDue(thisRoom, creepCounts)) {
            // One salvager through an attack, before the next defender: what the dead leave pays for more of them.
            const body = this.salvagerBody(thisRoom);
            const cost = calculateConfigCost(body);
            global.setSpawnBusy(spawn);
            if (cost <= Memory.CurrentRoomEnergy[energyIndex]) {
                Memory.CurrentRoomEnergy[energyIndex] -= cost;
                spawn.spawnCreep(body, 'salvager_' + spawn.name + '_' + Game.time, {
                    memory: { priority: 'salvager', deathWarn: _.size(body) * 6, storageTarget: thisRoom.storage.id, homeRoom: thisRoom.name },
                    directions: buildDirections
                });
                Memory.creepInQue.push(thisRoom.name, 'salvager', '', spawn.name);
            }
        } else if (Memory.roomsUnderAttack.indexOf(thisRoom.name) != -1 && !thisRoom.controller.safeMode &&
            ((Memory.roomsPrepSalvager.indexOf(thisRoom.name) == -1 && defenders.length < this.defendersWanted(thisRoom) && !defenseWatch.isDraining(thisRoom.name)) ||
                defenders.length < this.hopDefendersWanted(thisRoom))) {
            // Skipped while a border drainer is bouncing: no defenders for it and no economy lockout.
            // Except a hopper by our ramparts with nothing to heal it across the border (defense.hopper):
            // unboosted defenders for the ramparts in range of it, even when the towers alone could
            // take it (an unboosted attacker puts the room in roomsPrepSalvager).
            const hopGuard = defenders.length < this.hopDefendersWanted(thisRoom);
            let Foe = runtimeCache.find(thisRoom, FIND_HOSTILE_CREEPS, {
                filter: (eCreep) => ((eCreep.getActiveBodyparts(ATTACK) > 0 || eCreep.getActiveBodyparts(RANGED_ATTACK) > 0 || eCreep.getActiveBodyparts(WORK) > 0) && !Memory.whiteList.includes(eCreep.owner.username))
            });

            let blockedRole = '';
            // Check what roles are blocked by looking through the queue for this room
            for (let i = 0; i < Memory.creepInQue.length; i += 4) {
                if (Memory.creepInQue[i] === thisRoom.name) {
                    blockedRole += ' ' + Memory.creepInQue[i + 1];
                }
            }

            if (suppliers.length < supplierMax && !blockedRole.includes('supplier') && supplierDirection.length > 0) {
                global.setSpawnBusy(spawn);
                let supplierConfig = [MOVE, CARRY, CARRY, CARRY];
                let configCost = calculateConfigCost(supplierConfig);
                if (configCost <= Memory.CurrentRoomEnergy[energyIndex]) {
                    Memory.CurrentRoomEnergy[energyIndex] = Memory.CurrentRoomEnergy[energyIndex] - configCost;
                    spawn.spawnCreep(supplierConfig, 'supplier_' + spawn.name + '_' + Game.time, {
                        memory: {
                            priority: 'supplier',
                            deathWarn: _.size(supplierConfig) * 4,
                            fromSpawn: spawn.id,
                            homeRoom: thisRoom.name,
                            atSpot: false
                        },
                        directions: supplierDirection
                    });
                    Memory.creepInQue.push(thisRoom.name, 'supplier', '', spawn.name);
                }
            } else if (Memory.CurrentRoomEnergy[energyIndex] >= 650 && (Foe.length || defenders.length < 1 || hopGuard)) {
                // Optimized defender creation
                const defenderConfig = this.buildOptimalDefender(thisRoom.energyCapacityAvailable, thisRoom, { unboosted: hopGuard });
                const configCost = calculateConfigCost(defenderConfig);
                // The MOVE-light body (XZHO2 ready in a lab, 1 MOVE per 4): it boosts its MOVE first (creep.combat).
                // Under 1 MOVE per 3 other parts: the road-built body (1 per 2) was flagged too and boosted its MOVE.
                const moveBoost = !hopGuard && defenderConfig.filter(p => p === MOVE).length * 4 < defenderConfig.length;
                
                if (configCost <= Memory.CurrentRoomEnergy[energyIndex]) {
                    Memory.CurrentRoomEnergy[energyIndex] -= configCost;
                    spawn.spawnCreep(defenderConfig, 'defender_' + spawn.name + '_' + Game.time, {
                        memory: {
                            priority: 'defender',
                            fromSpawn: spawn.id,
                            homeRoom: thisRoom.name,
                            moveBoost: moveBoost || undefined
                        },
                        directions: buildDirections
                    });
                    global.setSpawnBusy(spawn);
                }
            } else {
                //Lock out spawning other units until max defenders
                global.setSpawnBusy(spawn);
            }
        }
        if (!global.isSpawnBusy || !global.isSpawnBusy(spawn)) {
            // (An essential creep missing too, whatever the maxima: an operator room's distributorMax and muleMax are 0,
            // yet spawn.essentials holds every other spawn back until it has one of them.)
            if (essentials.missing(thisRoom).length || (builders.length < builderMax || miners.length < minerMax || mules.length < muleMax || upgraders.length < upgraderMax || repairers.length < repairMax || suppliers.length < supplierMax || distributors.length < distributorMax || labWorkers.length < labWorkerMax || upSuppliers.length < upSupplierMax || scrapers.length < scraperMax || salvagers.length < salvagerMax) || (roomMineral && roomMineral.mineralAmount > 0 && mineralMiners.length == 0 && readyForMineral)) {
                let prioritizedRole = '';
                let creepSource = '';
                let connectedLink = '';
                let backupLink = '';
            let storageID = '';
            let jobSpecificPri = '';
            let blockedRole = '';
            let blockedSubRole = '';
            let roomTarget = '';
            let farSource = '';

            let purgeIDs = [];
            var queLength = Memory.creepInQue.length;
            for (var i = 0; i < queLength; i += 4) {
                if (Memory.creepInQue[i] == thisRoom.name) {
                    //Check if spawn still exists/is active. If not, mark for removal
                    if (!Game.spawns[Memory.creepInQue[i + 3]] || !Game.spawns[Memory.creepInQue[i + 3]].isActive()) {
                        purgeIDs.push(i);
                    } else {
                        blockedRole = blockedRole + ' ' + Memory.creepInQue[i + 1];
                        blockedSubRole = blockedSubRole + ' ' + Memory.creepInQue[i + 2];
                    }
                }
            }

            // Remove all invalid entries (iterate backwards to avoid index shifting issues)
            for (let j = purgeIDs.length - 1; j >= 0; j--) {
                Memory.creepInQue.splice(purgeIDs[j], 4);
            }

            // Recovery: a room missing its refill (distributor/mule), tower supplier or storage miner
            // spawns those before anything else, sized to the energy on hand (spawn.essentials).
            const missingEssentials = essentials.missing(thisRoom);
            const recovering = missingEssentials.length > 0;
            const recoveryBudget = Math.min(thisRoom.energyCapacityAvailable, Math.max(300, Memory.CurrentRoomEnergy[energyIndex] || 0));

            if (missingEssentials.includes('refill') && !blockedRole.includes('distributor')) {
                prioritizedRole = 'distributor';
                connectedLink = hubLinkId;
            } else if (missingEssentials.includes('supplier') && !blockedRole.includes('supplier') && supplierDirection.length > 0) {
                prioritizedRole = 'supplier';
            } else if (missingEssentials.includes('miner') && !blockedSubRole.includes('storageMiner')) {
                prioritizedRole = 'miner';
                creepSource = strSources[0];
                connectedLink = thisRoom.storage.id;
                jobSpecificPri = 'storageMiner';
            } else if (miners.length >= 1 && mules.length == 0 && !blockedRole.includes('mule') && !operatorPresent(thisRoom.name)) {
                prioritizedRole = 'mule';
                storageID = thisRoom.storage.id;
                connectedLink = hubLinkId;
                creepSource = strTerminal;
            } else if ((wallRepair || nukeStaff) && repairers.length < repairMax && !blockedRole.includes('repair')) {
                // The defenders are all out (their block above holds the spawn until then): repairers next.
                prioritizedRole = 'repair';
                storageID = thisRoom.storage.id;
            } else if (miners.length < minerMax) {
                // The miner a source lacks: the storage one first, then the upgrade one. Chosen by
                // count it never got past two storage miners (E29N43, shard3: two storage miners
                // queued for one tile, no upgrade miner, its second source full for thousands of ticks).
                if (!storageMiners.length && !blockedSubRole.includes('storageMiner')) {
                    prioritizedRole = 'miner';
                    creepSource = strSources[0];
                    connectedLink = thisRoom.storage.id;
                    jobSpecificPri = 'storageMiner';
                } else if (!upgradeMiners.length && strSources.length > 1 && !upgradeSourceCut && !blockedSubRole.includes('upgradeMiner')) {
                    prioritizedRole = 'miner';
                    creepSource = strSources[1];
                    connectedLink = minerLinkId;   // it stores in any link beside it (creep.miner)
                    jobSpecificPri = 'upgradeMiner';
                }
            } else if (distributors.length < distributorMax && !blockedRole.includes('distributor')) {
                prioritizedRole = 'distributor';
                connectedLink = hubLinkId;
            } else if (suppliers.length < supplierMax && !blockedRole.includes('supplier') && supplierDirection.length > 0) {
                prioritizedRole = 'supplier';
                if (Game.time % 50 === 0) {
                    console.log(`${thisRoom.name} - ${spawn.name}: Prioritizing supplier - Current: ${suppliers.length}/${supplierMax}, Not blocked: ${!blockedRole.includes('supplier')}, Has direction: ${supplierDirection.length > 0}`);
                }
            } else if (mules.length < muleMax && !blockedRole.includes('mule')) {
                prioritizedRole = 'mule';
                storageID = thisRoom.storage.id;
                connectedLink = hubLinkId;
                creepSource = strTerminal;
            } else if (builders.length < builderMax && !blockedRole.includes('builder')) {
                prioritizedRole = 'builder';
            } else if (upgraders.length < upgraderMax && !blockedRole.includes('upgrader')) {
                prioritizedRole = 'upgrader';
                storageID = thisRoom.storage.id;
                // Upkeep upgraders draw from storage; the controller link is no longer topped up.
                connectedLink = controllerUpkeep ? thisRoom.storage.id : upLinkId;
            } else if (upSuppliers.length < upSupplierMax && !blockedRole.includes('upSupplier')) {
                prioritizedRole = 'upSupplier';
                storageID = thisRoom.storage.id;
                connectedLink = upLinkId;
            } else if (repairers.length < repairMax && !blockedRole.includes('repair')) {
                prioritizedRole = 'repair';
                storageID = thisRoom.storage.id;
            } else if (roomMineral && roomMineral.mineralAmount > 0 && mineralMiners.length == 0 && readyForMineral && !blockedRole.includes('mineralMiner') && thisRoom.storage && thisRoom.storage.store[RESOURCE_ENERGY] >= 50000) {
                prioritizedRole = 'mineralMiner';
                storageID = strTerminal;
                creepSource = strMineral[0];
                connectedLink = strExtractor[0];
            } else if (labWorkers.length < labWorkerMax && !blockedRole.includes('labWorker')) {
                prioritizedRole = 'labWorker';
                storageID = strTerminal;
            } else if (scrapers.length < scraperMax && !blockedRole.includes('scraper')) {
                prioritizedRole = 'scraper';
                connectedLink = minerLinkId;
            } else if (salvagers.length < salvagerMax && !blockedRole.includes('salvager')) {
                prioritizedRole = 'salvager';
            }

            if (prioritizedRole != '') {
                if (prioritizedRole == 'miner') {
                    global.setSpawnBusy(spawn);
                    let minePower = 5 * HARVEST_POWER;
                    let minerConfig = [MOVE, MOVE, MOVE, WORK, WORK, WORK, WORK, WORK, CARRY];
                    if (operatorPresent(thisRoom.name) && regenPower > 0) {
                        //source totals per level (300ticks) - 4000, 5000, 6000, 7000, 8000
                        switch (regenPower) {
                        case 1:
                            minerConfig = [MOVE, MOVE, MOVE, MOVE, WORK, WORK, WORK, WORK, WORK, WORK, WORK, CARRY];
                            minePower = 7 * HARVEST_POWER;
                            break;
                        case 2:
                            minerConfig = [MOVE, MOVE, MOVE, MOVE, MOVE, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, CARRY, CARRY];
                            minePower = 9 * HARVEST_POWER;
                            break;
                        case 3:
                            minerConfig = [MOVE, MOVE, MOVE, MOVE, MOVE, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, CARRY, CARRY];
                            minePower = 10 * HARVEST_POWER;
                            break;
                        case 4:
                            minerConfig = [MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, CARRY, CARRY];
                            minePower = 12 * HARVEST_POWER;
                            break;
                        case 5:
                            minePower = 14 * HARVEST_POWER;
                            minerConfig = [MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, CARRY, CARRY];
                            break;
                        }
                    }
                    let configCost = calculateConfigCost(minerConfig);
                    if (configCost > thisRoom.energyCapacityAvailable) {
                        //Took severe damage, assume cap of 300
                        minePower = 2 * HARVEST_POWER;
                        minerConfig = [CARRY, WORK, WORK, MOVE];
                        configCost = 300
                    } else if (recovering && configCost > recoveryBudget) {
                        // Recovery: as many WORK as the energy on hand pays for (2..5).
                        const works = Math.max(2, Math.min(5, Math.floor((recoveryBudget - 100) / 100)));
                        minerConfig = [MOVE, CARRY];
                        for (let i = 0; i < works; i++) minerConfig.push(WORK);
                        minePower = works * HARVEST_POWER;
                        configCost = calculateConfigCost(minerConfig);
                    }
                    if (configCost <= Memory.CurrentRoomEnergy[energyIndex]) {
                        Memory.CurrentRoomEnergy[energyIndex] = Memory.CurrentRoomEnergy[energyIndex] - configCost;
                        if (jobSpecificPri == 'upgradeMiner' && backupLink) {
                            spawn.spawnCreep(minerConfig, 'miner_' + spawn.name + '_' + Game.time, {
                                memory: {
                                    priority: prioritizedRole,
                                    mineSource: creepSource,
                                    linkSource: connectedLink,
                                    linkSource2: backupLink,
                                    jobSpecific: jobSpecificPri,
                                    deathWarn: _.size(minerConfig) * 6,
                                    fromSpawn: spawn.id,
                                    homeRoom: thisRoom.name,
                                    minePower: minePower,
                                    ignoreTravel: false,
                                    atSpot: false
                                },
                                directions: buildDirections
                            });
                        } else {
                            spawn.spawnCreep(minerConfig, 'miner_' + spawn.name + '_' + Game.time, {
                                memory: {
                                    priority: prioritizedRole,
                                    mineSource: creepSource,
                                    linkSource: connectedLink,
                                    jobSpecific: jobSpecificPri,
                                    deathWarn: _.size(minerConfig) * 5,
                                    fromSpawn: spawn.id,
                                    homeRoom: thisRoom.name,
                                    minePower: minePower,
                                    ignoreTravel: false,
                                    atSpot: false
                                },
                                directions: buildDirections
                            });
                        }
                        Memory.creepInQue.push(thisRoom.name, prioritizedRole, jobSpecificPri, spawn.name);
                    }
                } else if (prioritizedRole == 'mule') {
                    global.setSpawnBusy(spawn);
                    let muleConfig = [WORK, WORK, WORK, WORK, CARRY, CARRY, CARRY, CARRY, MOVE, MOVE, MOVE, MOVE];
                    if (thisRoom.storage && thisRoom.storage.store[RESOURCE_ENERGY] >= 450000 && thisRoom.energyCapacityAvailable >= 3000) {
                        muleConfig = [WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE];
                    } else if (thisRoom.storage && thisRoom.storage.store[RESOURCE_ENERGY] >= 150000 && thisRoom.energyCapacityAvailable >= 1600) {
                        muleConfig = [WORK, WORK, WORK, WORK, WORK, WORK, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE];
                    }

                    let configCost = calculateConfigCost(muleConfig);
                    if (configCost > thisRoom.energyCapacityAvailable || (recovering && configCost > recoveryBudget)) {
                        //Took severe damage (or recovering on little energy): 300
                        muleConfig = [MOVE, WORK, CARRY, CARRY, CARRY];
                        configCost = 300
                    }
                    if (configCost <= Memory.CurrentRoomEnergy[energyIndex]) {
                        Memory.CurrentRoomEnergy[energyIndex] = Memory.CurrentRoomEnergy[energyIndex] - configCost;
                        spawn.spawnCreep(muleConfig, 'mule_' + spawn.name + '_' + Game.time, {
                            memory: {
                                priority: prioritizedRole,
                                linkSource: connectedLink,
                                storageSource: storageID,
                                terminalID: creepSource,
                                deathWarn: _.size(muleConfig) * 4,
                                fromSpawn: spawn.id,
                                homeRoom: thisRoom.name
                            },
                            directions: buildDirections
                        });
                        Memory.creepInQue.push(thisRoom.name, prioritizedRole, jobSpecificPri, spawn.name);
                    }
                } else if (prioritizedRole == 'upgrader') {
                    global.setSpawnBusy(spawn);
                    // Lean (system.energyFlow.lean): a 4-WORK upgrader while the stores recover.
                    if (lean && thisRoom.controller.level < 8 && !controllerUpkeep) upgraderConfig = [MOVE, MOVE, WORK, WORK, WORK, WORK, CARRY];
                    let configCost = calculateConfigCost(upgraderConfig);
                    if (configCost > thisRoom.energyCapacityAvailable) {
                        //Took severe damage, assume cap of 300
                        upgraderConfig = [MOVE, WORK, WORK, CARRY];
                        configCost = 300
                    }
                    if (configCost <= Memory.CurrentRoomEnergy[energyIndex]) {
                        Memory.CurrentRoomEnergy[energyIndex] = Memory.CurrentRoomEnergy[energyIndex] - configCost;
                        spawn.spawnCreep(upgraderConfig, 'upgrader_' + spawn.name + '_' + Game.time, {
                            memory: {
                                priority: prioritizedRole,
                                linkSource: connectedLink,
                                storageSource: storageID,
                                upkeep: controllerUpkeep || undefined,
                                hasBoosted: controllerUpkeep || undefined, // no lab boost for upkeep
                                deathWarn: _.size(upgraderConfig) * 6,
                                fromSpawn: spawn.id,
                                homeRoom: thisRoom.name
                            },
                            directions: buildDirections
                        });
                        Memory.creepInQue.push(thisRoom.name, prioritizedRole, jobSpecificPri, spawn.name);
                    }
                } else if (prioritizedRole == 'upSupplier') {
                    global.setSpawnBusy(spawn);
                    // Hauls and upgrades below RCL8 (upSupplierBody); at RCL8 it only runs power.
                    let upSupplierConfig = thisRoom.controller.level >= 8
                        ? [CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE]
                        : this.upSupplierBody(thisRoom.energyCapacityAvailable, this.upSupplierWork(flow));
                    let configCost = calculateConfigCost(upSupplierConfig);
                    if (configCost <= Memory.CurrentRoomEnergy[energyIndex]) {
                        Memory.CurrentRoomEnergy[energyIndex] = Memory.CurrentRoomEnergy[energyIndex] - configCost;
                        spawn.spawnCreep(upSupplierConfig, 'upSupplier_' + spawn.name + '_' + Game.time, {
                            memory: {
                                priority: prioritizedRole,
                                linkTarget: connectedLink,
                                storageSource: storageID,
                                deathWarn: _.size(upSupplierConfig) * 5,
                                fromSpawn: spawn.id,
                                homeRoom: thisRoom.name
                            },
                            directions: buildDirections
                        });
                        Memory.creepInQue.push(thisRoom.name, prioritizedRole, jobSpecificPri, spawn.name);

                    }
                } else if (prioritizedRole == 'builder') {
                    // A worker (creep.workV2 'builder'): builds the sites, upgrades when none are left.
                    global.setSpawnBusy(spawn);
                    const builderConfig = require('spawn.BuildCreeps').getWorkerConfig(
                        lean ? Math.max(300, thisRoom.energyCapacityAvailable * require('system.energyFlow').LEAN_SHARE) : thisRoom.energyCapacityAvailable, 'worker');
                    const configCost = calculateConfigCost(builderConfig);
                    if (configCost <= Memory.CurrentRoomEnergy[energyIndex]) {
                        Memory.CurrentRoomEnergy[energyIndex] = Memory.CurrentRoomEnergy[energyIndex] - configCost;
                        spawn.spawnCreep(builderConfig, 'builder_' + spawn.name + '_' + Game.time, {
                            memory: { priority: 'builder', fromSpawn: spawn.id, homeRoom: thisRoom.name, deathWarn: _.size(builderConfig) * 4 },
                            directions: buildDirections
                        });
                        Memory.creepInQue.push(thisRoom.name, prioritizedRole, jobSpecificPri, spawn.name);
                    }
                } else if (prioritizedRole == 'repair') {
                    global.setSpawnBusy(spawn);
                    let repairConfig = [WORK, WORK, WORK, WORK, CARRY, CARRY, CARRY, CARRY, MOVE, MOVE, MOVE, MOVE];
                    if (repairWork) {
                        repairConfig = this.repairBody(repairWork);
                    } else if (thisRoom.storage && thisRoom.storage.store[RESOURCE_ENERGY] >= 450000 && thisRoom.energyCapacityAvailable >= 3300) {
                        // Full 50 parts: 16 WORK / 17 CARRY / 17 MOVE. Three of these match four of the
                        // old 42-part (12 WORK) body, so the top tier needs one creep fewer.
                        repairConfig = [];
                        for (let i = 0; i < 16; i++) repairConfig.push(WORK);
                        for (let i = 0; i < 17; i++) repairConfig.push(CARRY);
                        for (let i = 0; i < 17; i++) repairConfig.push(MOVE);
                    } else if (thisRoom.storage && thisRoom.storage.store[RESOURCE_ENERGY] >= 450000 && thisRoom.energyCapacityAvailable >= 3000) {
                        repairConfig = [WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE];
                    } else if (thisRoom.storage && thisRoom.storage.store[RESOURCE_ENERGY] >= 300000 && thisRoom.energyCapacityAvailable >= 1800) {
                        repairConfig = [WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE];
                    }
                    // Lean (system.energyFlow.lean): half the usual repairer while the stores recover.
                    if (lean && !aidedRepair) repairConfig = [WORK, WORK, CARRY, CARRY, MOVE, MOVE];
                    let configCost = calculateConfigCost(repairConfig);
                    if (configCost <= Memory.CurrentRoomEnergy[energyIndex]) {
                        Memory.CurrentRoomEnergy[energyIndex] = Memory.CurrentRoomEnergy[energyIndex] - configCost;
                        spawn.spawnCreep(repairConfig, 'repair_' + spawn.name + '_' + Game.time, {
                            memory: {
                                priority: prioritizedRole,
                                storageSource: storageID,
                                deathWarn: _.size(repairConfig) * 4,
                                fromSpawn: spawn.id,
                                homeRoom: thisRoom.name
                            },
                            directions: buildDirections
                        });
                        Memory.creepInQue.push(thisRoom.name, prioritizedRole, jobSpecificPri, spawn.name);
                    }
                } else if (prioritizedRole == 'supplier') {
                    global.setSpawnBusy(spawn);
                    let supplierConfig = this.supplierBody(recovering ? recoveryBudget : thisRoom.energyCapacityAvailable);
                    let configCost = calculateConfigCost(supplierConfig);
                    if (configCost <= Memory.CurrentRoomEnergy[energyIndex]) {
                        Memory.CurrentRoomEnergy[energyIndex] = Memory.CurrentRoomEnergy[energyIndex] - configCost;
                        spawn.spawnCreep(supplierConfig, 'supplier_' + spawn.name + '_' + Game.time, {
                            memory: {
                                priority: prioritizedRole,
                                deathWarn: _.size(supplierConfig) * 4,
                                fromSpawn: spawn.id,
                                homeRoom: thisRoom.name,
                                atSpot: false
                            },
                            directions: supplierDirection
                        });
                        Memory.creepInQue.push(thisRoom.name, prioritizedRole, jobSpecificPri, spawn.name);
                    }
                } else if (prioritizedRole == 'distributor') {
                    global.setSpawnBusy(spawn);
                    let distributorConfig = [CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, MOVE, MOVE, MOVE];
                    if (thisRoom.storage && thisRoom.energyCapacityAvailable >= 2400) {
                        // 32 CARRY / 16 MOVE (1600 capacity): a full RCL8 refill in ~8 trips instead of ~13.
                        distributorConfig = this.distributorBody(thisRoom.energyCapacityAvailable);
                    } else if (thisRoom.storage && thisRoom.energyCapacityAvailable >= 1200) {
                        distributorConfig = [CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE];
                    } else if (thisRoom.controller.level > 7) {
                        distributorConfig = [CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE];
                    }
                    let configCost = calculateConfigCost(distributorConfig);
                    if (configCost > thisRoom.energyCapacityAvailable) {
                        //Took severe damage, assume cap of 300
                        distributorConfig = [MOVE, MOVE, CARRY, CARRY, CARRY, CARRY];
                        configCost = 300
                    } else if (recovering && configCost > recoveryBudget) {
                        // Recovery: the biggest distributor the energy on hand pays for.
                        distributorConfig = this.distributorBody(recoveryBudget);
                        configCost = calculateConfigCost(distributorConfig);
                    }
                    if (configCost <= Memory.CurrentRoomEnergy[energyIndex]) {
                        Memory.CurrentRoomEnergy[energyIndex] = Memory.CurrentRoomEnergy[energyIndex] - configCost;
                        if (connectedLink != '') {
                            spawn.spawnCreep(distributorConfig, 'distribute_' + spawn.name + '_' + Game.time, {
                                memory: {
                                    priority: prioritizedRole,
                                    linkSource: connectedLink,
                                    deathWarn: _.size(distributorConfig) * 4,
                                    fromSpawn: spawn.id,
                                    homeRoom: thisRoom.name
                                },
                                directions: buildDirections
                            });
                        } else {
                            spawn.spawnCreep(distributorConfig, 'distribute_' + spawn.name + '_' + Game.time, {
                                memory: {
                                    priority: prioritizedRole,
                                    deathWarn: _.size(distributorConfig) * 4,
                                    fromSpawn: spawn.id,
                                    homeRoom: thisRoom.name
                                },
                                directions: buildDirections
                            });
                        }
                        Memory.creepInQue.push(thisRoom.name, prioritizedRole, jobSpecificPri, spawn.name);

                    }
                } else if (prioritizedRole == 'mineralMiner') {
                    global.setSpawnBusy(spawn);
                    let mineralMinerConfig = [MOVE, MOVE, MOVE, MOVE, MOVE, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK];
                    if (thisRoom.energyCapacityAvailable >= 4500) {
                        mineralMinerConfig = [MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK];
                    }
                    let configCost = calculateConfigCost(mineralMinerConfig);
                    if (configCost <= Memory.CurrentRoomEnergy[energyIndex]) {
                        Memory.CurrentRoomEnergy[energyIndex] = Memory.CurrentRoomEnergy[energyIndex] - configCost;
                        spawn.spawnCreep(mineralMinerConfig, 'mineralMiner_' + spawn.name + '_' + Game.time, {
                            memory: {
                                priority: prioritizedRole,
                                mineralID: creepSource,
                                fromSpawn: spawn.id,
                                homeRoom: thisRoom.name,
                                nextMine: 0,
                                deathWarn: _.size(mineralMinerConfig) * 4,
                                onPoint: false
                            },
                            directions: buildDirections
                        });
                        Memory.creepInQue.push(thisRoom.name, prioritizedRole, jobSpecificPri, spawn.name);

                    }
                } else if (prioritizedRole == 'labWorker') {
                    global.setSpawnBusy(spawn);
                    let labWorkerConfig = [CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE];
                    let configCost = calculateConfigCost(labWorkerConfig);
                    let factoryID = undefined;
                    if (Memory.factoryList[thisRoom.name] && Memory.factoryList[thisRoom.name].length) {
                        factoryID = Memory.factoryList[thisRoom.name][0];
                    }
                    const { min1, min2, min3, min4, min5, min6 } = mineralConfig;
                    if (configCost <= Memory.CurrentRoomEnergy[energyIndex]) {
                        Memory.CurrentRoomEnergy[energyIndex] = Memory.CurrentRoomEnergy[energyIndex] - configCost;
                        if (Memory.labList[thisRoom.name].length >= 10) {
                            spawn.spawnCreep(labWorkerConfig, 'labWorker_' + spawn.name + '_' + Game.time, {
                                memory: {
                                    priority: prioritizedRole,
                                    terminalID: storageID,
                                    mineral1: min1,
                                    lab1: Memory.labList[thisRoom.name][0],
                                    mineral2: min2,
                                    lab2: Memory.labList[thisRoom.name][1],
                                    mineral3: min3,
                                    lab3: Memory.labList[thisRoom.name][2],
                                    mineral4: min4,
                                    lab4: Memory.labList[thisRoom.name][3],
                                    mineral5: min5,
                                    lab5: Memory.labList[thisRoom.name][4],
                                    mineral6: min6,
                                    lab6: Memory.labList[thisRoom.name][5],
                                    mineral7: min6,
                                    lab7: Memory.labList[thisRoom.name][6],
                                    mineral8: min6,
                                    lab8: Memory.labList[thisRoom.name][7],
                                    mineral9: min6,
                                    lab9: Memory.labList[thisRoom.name][8],
                                    mineral10: min6,
                                    lab10: Memory.labList[thisRoom.name][9],
                                    factory: factoryID,
                                    movingOtherMineral: false,
                                    deathWarn: _.size(labWorkerConfig) * 4,
                                    fromSpawn: spawn.id,
                                    homeRoom: thisRoom.name
                                },
                                directions: buildDirections
                            });
                        } else if (Memory.labList[thisRoom.name].length >= 9) {
                            spawn.spawnCreep(labWorkerConfig, 'labWorker_' + spawn.name + '_' + Game.time, {
                                memory: {
                                    priority: prioritizedRole,
                                    terminalID: storageID,
                                    mineral1: min1,
                                    lab1: Memory.labList[thisRoom.name][0],
                                    mineral2: min2,
                                    lab2: Memory.labList[thisRoom.name][1],
                                    mineral3: min3,
                                    lab3: Memory.labList[thisRoom.name][2],
                                    mineral4: min4,
                                    lab4: Memory.labList[thisRoom.name][3],
                                    mineral5: min5,
                                    lab5: Memory.labList[thisRoom.name][4],
                                    mineral6: min6,
                                    lab6: Memory.labList[thisRoom.name][5],
                                    mineral7: min6,
                                    lab7: Memory.labList[thisRoom.name][6],
                                    mineral8: min6,
                                    lab8: Memory.labList[thisRoom.name][7],
                                    mineral9: min6,
                                    lab9: Memory.labList[thisRoom.name][8],
                                    factory: factoryID,
                                    movingOtherMineral: false,
                                    deathWarn: _.size(labWorkerConfig) * 4,
                                    fromSpawn: spawn.id,
                                    homeRoom: thisRoom.name
                                },
                                directions: buildDirections
                            });
                        } else if (Memory.labList[thisRoom.name].length >= 6) {
                            spawn.spawnCreep(labWorkerConfig, 'labWorker_' + spawn.name + '_' + Game.time, {
                                memory: {
                                    priority: prioritizedRole,
                                    terminalID: storageID,
                                    mineral1: min1,
                                    lab1: Memory.labList[thisRoom.name][0],
                                    mineral2: min2,
                                    lab2: Memory.labList[thisRoom.name][1],
                                    mineral3: min3,
                                    lab3: Memory.labList[thisRoom.name][2],
                                    mineral4: min4,
                                    lab4: Memory.labList[thisRoom.name][3],
                                    mineral5: min5,
                                    lab5: Memory.labList[thisRoom.name][4],
                                    mineral6: min6,
                                    lab6: Memory.labList[thisRoom.name][5],
                                    factory: factoryID,
                                    movingOtherMineral: false,
                                    deathWarn: _.size(labWorkerConfig) * 4,
                                    fromSpawn: spawn.id,
                                    homeRoom: thisRoom.name
                                },
                                directions: buildDirections
                            });
                        } else {
                            spawn.spawnCreep(labWorkerConfig, 'labWorker_' + spawn.name + '_' + Game.time, {
                                memory: {
                                    priority: prioritizedRole,
                                    terminalID: storageID,
                                    mineral1: min1,
                                    lab1: Memory.labList[thisRoom.name][0],
                                    mineral2: min2,
                                    lab2: Memory.labList[thisRoom.name][1],
                                    mineral3: min3,
                                    lab3: Memory.labList[thisRoom.name][2],
                                    factory: factoryID,
                                    movingOtherMineral: false,
                                    deathWarn: _.size(labWorkerConfig) * 4,
                                    fromSpawn: spawn.id,
                                    homeRoom: thisRoom.name
                                },
                                directions: buildDirections
                            });
                        }
                        Memory.creepInQue.push(thisRoom.name, prioritizedRole, jobSpecificPri, spawn.name);
                    }
                } else if (prioritizedRole == 'scraper') {
                    global.setSpawnBusy(spawn);
                    let scraperConfig = [CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE];
                    let configCost = calculateConfigCost(scraperConfig);
                    if (configCost <= Memory.CurrentRoomEnergy[energyIndex]) {
                        Memory.CurrentRoomEnergy[energyIndex] = Memory.CurrentRoomEnergy[energyIndex] - configCost;
                        spawn.spawnCreep(scraperConfig, 'scraper_' + spawn.name + '_' + Game.time, {
                            memory: {
                                priority: prioritizedRole,
                                linkID: connectedLink,
                                targetResource: undefined,
                                fromSpawn: spawn.id,
                                homeRoom: thisRoom.name
                            },
                            directions: buildDirections
                        });
                        Memory.creepInQue.push(thisRoom.name, prioritizedRole, jobSpecificPri, spawn.name);
                    }
                } else if (prioritizedRole == 'salvager') {
                    global.setSpawnBusy(spawn);
                    let configCost = calculateConfigCost([CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE]);
                    if (configCost <= Memory.CurrentRoomEnergy[energyIndex]) {
                        Memory.CurrentRoomEnergy[energyIndex] = Memory.CurrentRoomEnergy[energyIndex] - configCost;
                        spawn.spawnCreep([CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE], 'salvager_' + spawn.name + '_' + Game.time, {
                            memory: {
                                priority: prioritizedRole,
                                deathWarn: _.size([CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE]) * 6,
                                storageTarget: thisRoom.storage.id,
                                homeRoom: thisRoom.name
                            },
                            directions: buildDirections
                        });
                        Memory.creepInQue.push(thisRoom.name, prioritizedRole, jobSpecificPri, spawn.name);
                    }
                }
            }
        } else if (mules.length == 0 && !operatorPresent(thisRoom.name)) {
            var blockedRole = '';
            var blockedSubRole = '';

            // Check what roles are blocked by looking through the queue for this room
            for (let i = 0; i < Memory.creepInQue.length; i += 4) {
                if (Memory.creepInQue[i] === thisRoom.name) {
                    blockedRole += ' ' + Memory.creepInQue[i + 1];
                    blockedSubRole += ' ' + Memory.creepInQue[i + 2];
                }
            }
            if (!blockedRole.includes('mule')) {
                //Spawn a crappy mule
                global.setSpawnBusy(spawn);
                let configCost = calculateConfigCost([MOVE, MOVE, CARRY, CARRY, CARRY, CARRY]);
                if (configCost <= Memory.CurrentRoomEnergy[energyIndex]) {
                    Memory.CurrentRoomEnergy[energyIndex] = Memory.CurrentRoomEnergy[energyIndex] - configCost;
                    spawn.spawnCreep([MOVE, MOVE, CARRY, CARRY, CARRY, CARRY], 'mule_' + spawn.name + '_' + Game.time, {
                        memory: {
                            priority: 'mule',
                            linkSource: this.linkId(thisRoom, 'store'),
                            storageSource: thisRoom.storage.id,
                            terminalID: strTerminal,
                            deathWarn: _.size([MOVE, MOVE, CARRY, CARRY, CARRY, CARRY]) * 4,
                            fromSpawn: spawn.id,
                            homeRoom: thisRoom.name
                        },
                        directions: buildDirections
                    });
                    Memory.creepInQue.push(thisRoom.name, 'mule', '', spawn.name);
                }
            }
        }
        }
    }
};

function calculateConfigCost(bodyConfig) {
    var totalCost = 0;
    for (let thisPart of bodyConfig) {
        totalCost = totalCost + BODYPART_COST[thisPart];
    }
    return totalCost;
}

function GetUpgraderConfig(upgraderMax, energyCap, cLevel) {
	if (energyCap >= 1550 && cLevel >= 8) {
		return [1, [MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, CARRY]]
	}

	if (energyCap < (BODYPART_COST[MOVE] *3) + BODYPART_COST[CARRY] + (BODYPART_COST[WORK] * 12)) {
		return [1, [MOVE,MOVE,WORK,WORK,WORK,WORK,WORK,WORK,WORK,WORK,WORK,WORK,CARRY]]
	}

	//1 Standard upgrader - 12 WORK
	let thisConfig = [MOVE,MOVE,MOVE,WORK,WORK,WORK,WORK,WORK,WORK,WORK,WORK,WORK,WORK,WORK,WORK,CARRY];
    let configCost = (BODYPART_COST[WORK] * 12) + (BODYPART_COST[MOVE] * 3);
    energyCap = energyCap - ((BODYPART_COST[MOVE] *3) + BODYPART_COST[CARRY] + (BODYPART_COST[WORK] * 12));

    let configLength = 16;
    while ((energyCap / configCost) >= 1 && configLength < 46 && upgraderMax > 0) {
        thisConfig.push(WORK,WORK,WORK,WORK,WORK,WORK,WORK,WORK,WORK,WORK,WORK,WORK);
        thisConfig.push(MOVE,MOVE,MOVE);
        energyCap = energyCap - configCost
        configLength += 15
        upgraderMax -= 1;
    }

    thisConfig.sort();

    if (upgraderMax == 0) {
    	upgraderMax = 1;
    }

    return [upgraderMax, thisConfig];
}

Object.assign(spawn_BuildCreeps5, {
    // Builders for a room on links with sites to finish: mules only built once every spawn,
    // extension and tower was full, which with busy spawns was never (shard3 E29N43: a power spawn
    // and an extension site untouched for days mid migration, 100k stored). One while sites need
    // work and 20k is stored; two with over 20k of progress left and 50k stored.
    builderMax: function(room) {
        const sites = runtimeCache.find(room, FIND_MY_CONSTRUCTION_SITES);
        const left = sites.reduce((n, s) => n + Math.max(0, (s.progressTotal || 0) - (s.progress || 0)), 0);
        const stored = room.storage ? room.storage.store[RESOURCE_ENERGY] || 0 : 0;
        if (!left || stored < 20000) return 0;
        return left > 20000 && stored >= 50000 ? 2 : 1;
    },

    // The upgrade supplier below RCL8: UP_SUPPLIER_CARRY CARRY to fill the upgrade link's gaps, the
    // WORK the room can afford (upSupplierWork), MOVE for full speed on roads loaded. It was 10
    // blocks of WORK/CARRY/CARRY/MOVE/MOVE at RCL7 (50 parts, up to 10 a tick upgrading): shardX
    // W1N9, earning 20 a tick, could not pay for that on top of its upgrader and repairer.
    upSupplierBody: function(energyCap, work = UP_SUPPLIER_WORK_DEFAULT) {
        let w = Math.max(0, Math.min(UP_SUPPLIER_WORK_MAX, work)), c = UP_SUPPLIER_CARRY;
        const moves = () => Math.ceil((w + c) / 2);
        const cost = () => w * BODYPART_COST[WORK] + c * BODYPART_COST[CARRY] + moves() * BODYPART_COST[MOVE];
        while (cost() > energyCap && w > 0) w--;
        while (cost() > energyCap && c > 1) c--;
        const body = [];
        for (const [type, n] of [[WORK, w], [CARRY, c], [MOVE, moves()]]) for (let i = 0; i < n; i++) body.push(type);
        return body;
    },

    // WORK for the upgrade supplier from the room's energy budget (system.energyFlow staffing): what
    // is left once its upgraders and repairers are paid for, at DUTY. Without a trusted budget,
    // UP_SUPPLIER_WORK_DEFAULT.
    upSupplierWork: function(flow) {
        if (!flow || flow.spare === undefined) return UP_SUPPLIER_WORK_DEFAULT;
        return Math.max(0, Math.min(UP_SUPPLIER_WORK_MAX, Math.floor(flow.spare / require('system.energyFlow').DUTY)));
    },

    // A link's id by purpose (system.links roles: 'up' or 'store'), or undefined.
    linkId: function(room, purpose) {
        const links = require('system.links');
        const link = purpose === 'up' ? links.upgradeLink(room) : links.storageLink(room);
        return link ? link.id : undefined;
    },

    // The sender link by the upgrade miner's source (else the upgrade receiver): its default store.
    minerLinkFor: function(room, sourceId) {
        const links = require('system.links');
        const source = sourceId && Game.getObjectById(sourceId);
        const near = source ? links.sendersNear(room, source.pos, 2) : [];
        if (near.length) return near[0].id;
        const up = links.upgradeLink(room);
        return up ? up.id : undefined;
    },

    // Dropped energy worth a scraper: 500 or more within 3 of the sender links.
    scraperWanted: function(room) {
        const links = require('system.links');
        const near = links.senders(room);
        if (!near.length) return false;
        let dropped = 0;
        for (const r of runtimeCache.find(room, FIND_DROPPED_RESOURCES)) {
            if (r.resourceType === RESOURCE_ENERGY && near.some(l => l.pos.inRangeTo(r.pos, 3))) dropped += r.amount;
        }
        return dropped >= 500;
    },

    // Repairer bodies by WORK count (the storage tiers below use the same four).
    repairBody: function(work) {
        const body = [];
        const add = (part, n) => { for (let i = 0; i < n; i++) body.push(part); };
        if (work >= 16) { add(WORK, 16); add(CARRY, 17); add(MOVE, 17); }
        else if (work >= 12) { add(WORK, 12); add(CARRY, 15); add(MOVE, 15); }
        else if (work >= 9) { add(WORK, 9); add(CARRY, 9); add(MOVE, 9); }
        else { add(WORK, 4); add(CARRY, 4); add(MOVE, 4); }
        return body;
    },

    // WORK counts of the repairer bodies this room's energy capacity can build, largest first: the
    // energy budget picks one (system.energyFlow.staffing, fewer and bigger).
    repairSizes: function(room) {
        const cap = room.energyCapacityAvailable || 0;
        return [[16, 3300], [12, 2700], [9, 1800], [4, 800]].filter(([, cost]) => cap >= cost).map(([work]) => work);
    },

    // WORK parts of the repairer this room would spawn now (the repair body below). extra: energy counted
    // on top of its storage (other rooms' aid, under attack).
    repairWork: function(room, extra = 0) {
        const energy = (room.storage ? room.storage.store[RESOURCE_ENERGY] || 0 : 0) + extra;
        if (energy >= 450000 && room.energyCapacityAvailable >= 3300) return 16;
        if (energy >= 450000 && room.energyCapacityAvailable >= 3000) return 12;
        if (energy >= 300000 && room.energyCapacityAvailable >= 1800) return 9;
        return 4;
    },

    // A second storage miner and no upgrade miner: the extra one (the youngest) becomes the upgrade
    // miner on the second source; two storage miners only queue for one tile (E29N43, shard3).
    rebalanceMiners: function(counts, strSources, strLinks, roomName) {
        if (counts.storageMiners.length < 2 || counts.upgradeMiners.length || !strSources || strSources.length < 2 || !strLinks || !strLinks.length) return null;
        const extra = counts.storageMiners.slice().sort((a, b) => (b.ticksToLive || 0) - (a.ticksToLive || 0))[0];
        const room = Game.rooms[roomName];
        Object.assign(extra.memory, { jobSpecific: 'upgradeMiner', mineSource: strSources[1], linkSource: room ? this.minerLinkFor(room, strSources[1]) : strLinks[0], atSpot: false });
        delete extra.memory.linkSource2;   // any link beside it is used (creep.miner)
        delete extra.memory._trav;
        counts.storageMiners.splice(counts.storageMiners.indexOf(extra), 1);
        counts.upgradeMiners.push(extra);
        console.log('[spawn] ' + roomName + ': surplus storage miner ' + extra.name + ' made the upgrade miner');
        return extra;
    },

    // Efficiently categorize all creeps in a single pass
    categorizeCreeps: function(RoomCreeps) {
        const counts = {
            miners: [], upgradeMiners: [], storageMiners: [], mules: [], upgraders: [],
            mineralMiners: [], repairers: [], suppliers: [], distributors: [], upSuppliers: [],
            scrapers: [], labWorkers: [], salvagers: [], defenders: []
        };

        if (!RoomCreeps) return counts;

        for (const creep of RoomCreeps) {
            const priority = creep.memory.priority;
            const previousPriority = creep.memory.previousPriority;
            const jobSpecific = creep.memory.jobSpecific;

            switch (priority) {
                case 'miner':
                    counts.miners.push(creep);
                    if (jobSpecific === 'upgradeMiner') counts.upgradeMiners.push(creep);
                    else if (jobSpecific === 'storageMiner') counts.storageMiners.push(creep);
                    break;
                case 'mule':
                    counts.mules.push(creep);
                    break;
                case 'upgrader':
                    counts.upgraders.push(creep);
                    break;
                case 'mineralMiner':
                    counts.mineralMiners.push(creep);
                    break;
                case 'repair':
                    if (!previousPriority) counts.repairers.push(creep);
                    break;
                case 'supplier':
                    counts.suppliers.push(creep);
                    break;
                case 'distributor':
                    counts.distributors.push(creep);
                    break;
                case 'upSupplier':
                    counts.upSuppliers.push(creep);
                    break;
                case 'scraper':
                    counts.scrapers.push(creep);
                    break;
                case 'labWorker':
                    counts.labWorkers.push(creep);
                    break;
                case 'salvager':
                    counts.salvagers.push(creep);
                    break;
                case 'defender':
                    counts.defenders.push(creep);
                    break;
            }

            // Handle previousPriority cases
            if (previousPriority === 'mule' && priority !== 'mule') {
                counts.mules.push(creep);
            } else if (previousPriority === 'labWorker' && priority !== 'labWorker') {
                counts.labWorkers.push(creep);
            }
        }

        return counts;
    },

    // Get room configuration with caching
    getRoomConfiguration: function(roomName, storage, terminal, controller, energyCapacity) {
        // Cache configuration per room to avoid recalculation
        if (!Memory.roomConfigs) Memory.roomConfigs = {};
        if (!Memory.roomConfigs[roomName] || Game.time % 100 === 0) {
            Memory.roomConfigs[roomName] = this.calculateRoomConfiguration(roomName, storage, terminal, controller, energyCapacity);
        }
        return Memory.roomConfigs[roomName];
    },

    // The container beside the mineral with under MINERAL_ROOM free: a mineral miner would only stand on it
    // waiting (creep.mineralMiner), its energy spent for nothing, until a labWorker hauls it out. Rooms kept
    // spawning them onto a full container (shardX E19N44, 2,000 O in it).
    mineralContainerFull: function(mineral) {
        if (!mineral || !mineral.pos) return false;
        const container = require('runtime.cache').find(mineral.room, FIND_STRUCTURES, { filter: { structureType: STRUCTURE_CONTAINER } })
            .find(c => c.pos.inRangeTo(mineral.pos, 1));
        return !!container && container.store.getFreeCapacity() < MINERAL_ROOM;
    },

    // Calculate room configuration based on room state
    calculateRoomConfiguration: function(roomName, storage, terminal, controller, energyCapacity) {
        let config = {
            minerMax: 2, muleMax: 1, upgraderMax: 2, repairMax: 1,
            upSupplierMax: 1, supplierMax: 1, distributorMax: 1,
            labWorkerMax: 0, salvagerMax: 1, scraperMax: 0,
            mineralConfig: {}, regenPower: 0, pNeedDist: false
        };

        // A scraper only while energy lies dropped by the upgrade miner's links (scraperWanted). It
        // was kept in every room with under 4 links: the upgrade miner dropped what its one link
        // could not send on (system.links now sends to either receiver with room).
        const scraperRoom = Game.rooms[roomName];
        if (scraperRoom && this.scraperWanted(scraperRoom)) config.scraperMax = 1;

        // Configure lab worker and mineral config if terminal exists
        if (terminal && Memory.labList[roomName] && Memory.labList[roomName].length >= 3) {
            config.labWorkerMax = 1;
            config.mineralConfig = this.getMineralConfiguration(roomName);
        }

        // Adjust based on storage energy levels
        if (storage && storage.store[RESOURCE_ENERGY] < 50000) {
            config.upSupplierMax = 0;
            config.repairMax = 0;
        }

        // Room level specific configurations
        if (controller.level === 8) {
            this.configureLevel8Room(config, roomName, storage);
        } else if (storage) {
            this.configureStorageRoom(config, storage);
        }

        return config;
    },

    // Configure level 8 room settings
    configureLevel8Room: function(config, roomName, storage) {
        // Minimize staffing for level 8 rooms
        config.muleMax = 1;
        config.upgraderMax = 1;
        config.repairMax = 1;
        config.upSupplierMax = 1;
        config.supplierMax = 1;
        config.distributorMax = 1;
        config.salvagerMax = 1; // only spawned when hasSalvage() finds tombstones/drops worth it

        // Adjust based on repair caps
        if (Game.flags[roomName + "25mCap"] || Game.flags[roomName + "50mCap"]) {
            config.repairMax = 0;
        }

        // Energy-based adjustments
        if (storage) {
            if (storage.store[RESOURCE_ENERGY] <= 50000) {
                config.upgraderMax = 0;
                config.upSupplierMax = 0;
                config.repairMax = 0;
            } else if (storage.store[RESOURCE_ENERGY] <= 100000) {
                config.repairMax = 0;
            } else if (storage.store[RESOURCE_ENERGY] >= 700000) {
                config.repairMax = 2;
            }
        }

        // Power creep adjustments
        if (operatorPresent(roomName)) {
            this.configurePowerCreepRoom(config, roomName, storage);
        }
    },

    // Configure power creep room settings
    configurePowerCreepRoom: function(config, roomName, storage) {
        config.upSupplierMax = 0;
        config.distributorMax = 0;
        config.muleMax = 0;
        config.repairMax = 2;

        // Abilities of the operator actually in the room (only called when one is present).
        const pCreep = operatorPresent(roomName);
        if (pCreep) {
            // Below level 5, OPERATE_EXTENSION fills only part of the extensions: keep a distributor.
            if (!pCreep.powers[PWR_OPERATE_EXTENSION] || pCreep.powers[PWR_OPERATE_EXTENSION].level < 5) {
                config.pNeedDist = true;
                config.distributorMax = 1;
            }
            // Regen source strength sizes the miners.
            if (pCreep.powers[PWR_REGEN_SOURCE]) {
                config.regenPower = pCreep.powers[PWR_REGEN_SOURCE].level;
            }
        }

        // Special case adjustments
        if (Game.flags[roomName + "RunningAssault"]) {
            config.distributorMax = 1; // Aid with lab refilling
        }

        if (storage) {
            if (storage.store[RESOURCE_ENERGY] <= 50000) {
                config.repairMax = 0;
                config.upgraderMax = 0;
            } else if (storage.store[RESOURCE_ENERGY] >= 700000) {
                // 3 x 16 WORK (50-part repairers) = the old 4 x 12 WORK.
                config.repairMax = 3;
            }
        }

        // Check for construction sites
        const room = Game.rooms[roomName];
        if (room) {
            const constructionSites = runtimeCache.find(room, FIND_CONSTRUCTION_SITES);
            if (constructionSites.length) {
                config.muleMax = 2; // Need builders
            }
        }
    },

    // Configure rooms with storage (non-level 8)
    configureStorageRoom: function(config, storage) {
        const energy = storage.store[RESOURCE_ENERGY];
        
        if (energy >= 115000) {
            config.upgraderMax++;
        }
        if (energy >= 225000) {
            config.upgraderMax++;
            // A second mule is only useful for building; otherwise it mostly upgraded as an
            // energy sink. Skip it and let storage grow into the 525k upgrader tier instead.
            if (storage.room && runtimeCache.find(storage.room, FIND_CONSTRUCTION_SITES).length) {
                config.muleMax++;
            }
        }
        if (energy >= 375000) {
            config.repairMax++;
        }
        if (energy >= 525000) {
            config.upgraderMax += 2;
        }
    },

    // Get mineral configuration for lab operations
    getMineralConfiguration: function(roomName) {
        // Default configuration (idle / storage usage)
        // Labs 1-3 (min1..min3) are for high tier stockpiles / war boosts
        let config = {
            min1: RESOURCE_CATALYZED_KEANIUM_ALKALIDE,   // SHOOT
            min2: RESOURCE_CATALYZED_GHODIUM_ACID,       // UPGRADE
            min3: RESOURCE_CATALYZED_LEMERGIUM_ACID,     // REPAIR
            min4: '',                                    // Input A (reaction)
            min5: '',                                    // Input B (reaction)
            min6: ''                                     // Product (all output labs)
        };

        // War boost staging overrides min1..min3 (does not select reaction)
        if (Game.flags[roomName + 'WarBoosts']) {
            config.min1 = RESOURCE_CATALYZED_GHODIUM_ALKALIDE;   // TOUGH
            config.min2 = RESOURCE_CATALYZED_ZYNTHIUM_ALKALIDE;  // MOVE
            config.min3 = RESOURCE_CATALYZED_LEMERGIUM_ALKALIDE; // HEAL
            // Keep any reaction selection logic below (allows producing while staged for war)
        }

        // Reaction chosen by the empire planner (system.labs); labWorkers re-sync every tick.
        const job = labPlanner.jobFor(roomName);
        if (job) {
            config.min4 = job.a;      // Input A lab4
            config.min5 = job.b;      // Input B lab5
            config.min6 = job.p;      // Product labs 6+
        }

        return config;
    },

    // Get cached structure references
    getCachedStructures: function(roomName) {
        // Use Memory lists that are already maintained
        return {
            strSources: Memory.sourceList[roomName] || [],
            strLinks: Memory.linkList[roomName] || [],
            strMineral: Memory.mineralList[roomName] || [],
            strTerminal: Memory.terminalList ? Memory.terminalList[roomName] : 
                        (Game.rooms[roomName] && Game.rooms[roomName].terminal ? 
                         Game.rooms[roomName].terminal.id : ""),
            strExtractor: Memory.extractorList[roomName] || ""
        };
    },

    // Apply room-specific configurations that modify the base config
    applyRoomConfigurations: function(roomConfig, thisRoom, creepCounts) {
        const roomName = thisRoom.name;
        const { upgradeMiners, storageMiners } = creepCounts;
        const strSources = Memory.sourceList[roomName] || [];

        // Handle miner reassignment if needed
        if (thisRoom.storage && storageMiners.length === 0 && upgradeMiners.length > 0 && 
            thisRoom.storage.store[RESOURCE_ENERGY] <= 3000) {
            
            const miner = upgradeMiners[0];
            miner.drop(RESOURCE_ENERGY);
            miner.memory.jobSpecific = 'storageMiner';
            miner.memory.linkSource = thisRoom.storage.id;
            miner.memory.mineSource = strSources[0];
            miner.memory.ignoreTravel = false;
            miner.memory.atSpot = false;
        }
    },

    // RCL8 without GCL focus: no permanent upgrader, only a small one while the downgrade timer
    // needs topping up; the upSupplier is then only kept for power processing.
    // Maintenance mode (finished RCL8 room, healthy stockpile, no threats): bare essentials.
    // Storage pays for spawning until it drops to the exit level, then miners return.
    lowCpuStaffing: function(room, limits) {
        const result = Object.assign({}, limits, { controllerUpkeep: false });
        if (room.controller.level == 8 && !maintenance.gclFocus()) {
            result.controllerUpkeep = true;
            result.upgraderMax = maintenance.upkeepDue(room.controller) ? 1 : 0;
            result.upgraderConfig = maintenance.upkeepBody();
            // Energy to spare buys repairers (system.energyFlow.staffing), not a full upgrader: GCL
            // isn't a goal, walls are.
            const powerSpawnIds = Memory.powerSpawnList[room.name] || [];
            const powerStock = (room.storage ? room.storage.store[RESOURCE_POWER] || 0 : 0) + (room.terminal ? room.terminal.store[RESOURCE_POWER] || 0 : 0);
            const powerToProcess = powerSpawnIds.length > 0 && powerStock >= 100;
            if (!powerToProcess) result.upSupplierMax = 0;
        }
        if (maintenance.inMaintenance(room.name)) {
            const operator = operatorPresent(room.name);
            result.minerMax = 0;
            result.repairMax = 0;
            result.muleMax = operator ? 0 : 1;                       // one hauler fills extensions too
            result.distributorMax = operator && limits.pNeedDist ? 1 : 0;
        }
        return result;
    },

    // A salvager is kept while a player attacks (creep.salvager takes only what it gets at safely: defense.loot), from the
    // first defender and the room's essentials on.
    siegeSalvagerDue: function(room, counts) {
        if (!room.storage || !(Memory.roomsUnderAttack || []).includes(room.name) || room.controller.safeMode) return false;
        if (counts.salvagers.length || !counts.defenders.length || !counts.suppliers.length) return false;
        for (let i = 0; i < Memory.creepInQue.length; i += 4) if (Memory.creepInQue[i] === room.name && Memory.creepInQue[i + 1] === 'salvager') return false;
        return require('creep.repair').playerAttack(room) && !essentials.missing(room).length;
    },
    // 300 carried, 500 where the room can pay for it easily and is attacked (hundreds a tombstone, thousands by a miner).
    salvagerBody: function(room) {
        const n = room.energyCapacityAvailable >= 5600 && (Memory.roomsUnderAttack || []).includes(room.name) ? 10 : 6;
        return Array(n).fill(CARRY).concat(Array(n).fill(MOVE));
    },

    // Tombstones/drops worth a salvager trip, or a weak attack whose drops will need collecting.
    hasSalvage: function(room) {
        if (Memory.roomsPrepSalvager.indexOf(room.name) !== -1) return true;
        for (const tombstone of runtimeCache.find(room, FIND_TOMBSTONES)) {
            if (tombstone.store.getUsedCapacity() >= 200) return true;
        }
        let dropped = 0;
        for (const resource of runtimeCache.find(room, FIND_DROPPED_RESOURCES)) {
            if (!mineralBudget.isDumped(room.name, resource.resourceType)) dropped += resource.amount;
        }
        return dropped >= 1000;
    },

    // Which directions this spawn may use for the tower supplier and for everything else.
    // The way from a spawn onto the room's Supply tile is the tower supplier's alone, in every room and
    // at every spawn count: buildDirections never holds it. Once the core is closed (RCL8: 6 towers,
    // storage and spawn round the tile) a creep spawned there can never leave. shardX E19N44 reached
    // RCL8 with 2 spawns; the old rule kept the tile clear only in auto-build rooms with 3+ spawns,
    // so its spawn put any creep on the tile, each was recycled there, its energy left on a tile nobody
    // could reach, and the room starved.
    // The supplier: from the spawn beside the tile, straight onto it, while such a spawn is active
    // and the tile is clear of structures; other spawns then make none ([]). Otherwise (no flag, base
    // migration has the spawn gone or not built, a structure on the tile) any spawn, any direction:
    // the room must still get its tower supplier. Enforced for every spawn order (spawn.state).
    // Returns { buildDirections, supplierDirection } (empty = not here).
    supplierDirections: function(thisRoom, spawn) {
        const all = () => [TOP, TOP_RIGHT, RIGHT, BOTTOM_RIGHT, BOTTOM, BOTTOM_LEFT, LEFT, TOP_LEFT];
        const supplyFlag = Game.flags[thisRoom.name + "Supply"];
        if (!supplyFlag || (supplyFlag.pos.roomName && supplyFlag.pos.roomName !== thisRoom.name)) {
            return { buildDirections: all(), supplierDirection: all() };
        }
        const beside = !!(spawn && spawn.pos && supplyFlag.pos.isNearTo(spawn));
        const onto = beside ? spawn.pos.getDirectionTo(supplyFlag) : 0;
        const buildDirections = all().filter(d => d !== onto);
        const roomSpawns = runtimeCache.find(thisRoom, FIND_MY_STRUCTURES, { filter: { structureType: STRUCTURE_SPAWN } });
        const supplySpawnExists = roomSpawns.some(s => s.pos.isNearTo(supplyFlag) && s.isActive());
        const tileBlocked = () => supplyFlag.pos.lookFor(LOOK_STRUCTURES).some(s => s.structureType !== STRUCTURE_ROAD &&
            s.structureType !== STRUCTURE_CONTAINER && !(s.structureType === STRUCTURE_RAMPART && s.my));
        if (!supplySpawnExists || tileBlocked()) {
            return { buildDirections, supplierDirection: all() };
        }
        if (!beside) {
            return { buildDirections, supplierDirection: [] };   // the Supply spawn makes it
        }
        return { buildDirections, supplierDirection: [onto] };
    },

    // Supplier: 2 CARRY per MOVE (full speed on roads), up to 400 capacity. The old fixed
    // 150-capacity body needed ~7 withdraw/transfer round trips per tower refill.
    supplierBody: function(energyCapacity) {
        const units = Math.max(1, Math.min(4, Math.floor(energyCapacity / 150)));
        const body = [];
        for (let i = 0; i < units; i++) body.push(CARRY, CARRY);
        for (let i = 0; i < units; i++) body.push(MOVE);
        return body;
    },

    // Distributor: 2 CARRY per MOVE up to 32/16 (48 parts, 1600 capacity).
    distributorBody: function(energyCapacity) {
        const units = Math.max(1, Math.min(16, Math.floor(energyCapacity / 150)));
        const body = [];
        for (let i = 0; i < units; i++) body.push(CARRY, CARRY);
        for (let i = 0; i < units; i++) body.push(MOVE);
        return body;
    },

    // Upgraders sized to what can reach them (system.links.upgradeThroughput: the storage link's feed and
    // the upgrade miner's output). Each WORK burns an energy a tick: more WORK than arrives stands idle
    // half the time, energy the budget could spend elsewhere (shardX E27N39: 72 WORK fed some 48 a tick).
    // Fewer upgraders first; the WORK left shared evenly between those kept (a MOVE per 4 WORK and a
    // CARRY each). Not at RCL8 (the game caps upgrading at 15 a tick) nor without the two links.
    capUpgraders: function(room, count, config) {
        if (!count || !config || !room.controller || room.controller.level >= 8) return { upgraderMax: count, upgraderConfig: config };
        const max = Math.floor(require('system.links').upgradeThroughput(room));
        const work = config.filter(p => p === WORK).length;
        if (!isFinite(max) || !work || count * work <= max) return { upgraderMax: count, upgraderConfig: config };
        const n = Math.max(1, Math.min(count, Math.ceil(max / work)));
        const per = Math.max(1, Math.floor(max / n));
        if (per >= work) return { upgraderMax: n, upgraderConfig: config };
        const body = [];
        for (let i = 0; i < per; i++) body.push(WORK);
        for (let i = 0; i < Math.ceil(per / 4); i++) body.push(MOVE);
        body.push(CARRY);
        return { upgraderMax: n, upgraderConfig: body.sort() };
    },

    // Repairers first after the defenders: a player attacking (not in safe mode), walls not at their
    // hard cap, and the storage able to pay for them without starving the towers.
    wallRepairDue: function(room, repairCapped) {
        if (repairCapped || !room.storage || (room.storage.store[RESOURCE_ENERGY] || 0) < ATTACK_REPAIR_ENERGY) return false;
        if (!(Memory.roomsUnderAttack || []).includes(room.name) || (room.controller && room.controller.safeMode)) return false;
        return !!require('combat.intel').roomIntel(room).players;
    },

    // Defenders wanted (defense.staffing): enough of this room's full-size defender, with the towers,
    // to beat the healing of the easiest armed hostile; not a fixed 6 for anything hostile.
    defendersWanted: function(room) {
        const staffing = require('defense.staffing');
        return staffing.needed(room, staffing.rangedDamage(this.buildOptimalDefender(room.energyCapacityAvailable, room)));
    },

    // Unboosted defenders for a border hopper by our ramparts that nothing heals across the border
    // (defense.hopper.defendersWanted), sized from the unboosted body. 0 otherwise.
    hopDefendersWanted: function(room) {
        const hopper = require('defense.hopper');
        if (!hopper.hops(room.name).length) return 0;
        const tick = runtimeCache.current();
        const cache = tick.hopDefenders || (tick.hopDefenders = Object.create(null));
        if (cache[room.name] !== undefined) return cache[room.name];
        const body = this.buildOptimalDefender(room.energyCapacityAvailable, room, { unboosted: true });
        return (cache[room.name] = hopper.defendersWanted(room, require('defense.staffing').rangedDamage(body)));
    },

    // Build optimal defender configuration
    // 1 MOVE per 4 RANGED_ATTACK (650 energy a block) only when a lab holds the XZHO2 to boost every
    // MOVE part (moveBoostReady): boosted, one MOVE carries four parts at full speed. Otherwise
    // RANGED_ATTACK/MOVE pairs (200 each, up to 25), full speed on any ground unboosted. The MOVE-light
    // body used to be built whatever the labs held: shardX W1N9's 20-ranged, 5-move defenders had
    // only ranged boosts, crawled at a quarter speed off-road and never reached their ramparts.
    // opts.unboosted: never the MOVE-light body (a border hopper's guards fight unboosted). Nor before the
    // attack proves serious (defense.boostGate): it crawls without its MOVE boost.
    buildOptimalDefender: function(energyCapacity, room, opts = {}) {
        const heavy = [];
        for (let n = 0; n < Math.min(10, Math.floor(energyCapacity / 650)); n++) {
            heavy.push(MOVE, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK);
        }
        if (room && heavy.length && !opts.unboosted && require('defense.boostGate').open(room) && this.moveBoostReady(room, heavy.filter(p => p === MOVE).length)) {
            return require('combat.bodies').order(heavy);
        }
        // The ring standing with roads under its swamp tiles: defenders move along it on roads, where one
        // MOVE carries two parts at full speed. Out on plain they go at half speed, which creep.combat
        // weighs when it sends them into the open (exposedTicks). 33 ranged parts instead of 25.
        if (room && this.ringRoadsReady(room)) {
            let ranged = 1;
            const fits = n => n + Math.ceil(n / 2) <= 50 && n * 150 + Math.ceil(n / 2) * 50 <= energyCapacity;
            while (fits(ranged + 1)) ranged++;
            const config = [];
            for (let i = 0; i < ranged; i++) config.push(RANGED_ATTACK);
            for (let i = 0; i < Math.ceil(ranged / 2); i++) config.push(MOVE);
            return require('combat.bodies').order(config);
        }
        const pairs = Math.max(1, Math.min(25, Math.floor(energyCapacity / 200)));
        const config = [];
        for (let i = 0; i < pairs; i++) config.push(RANGED_ATTACK, MOVE);
        // Ranged parts in front of the MOVE parts (combat.bodies.order).
        return require('combat.bodies').order(config);
    },

    // The rampart ring holds (base.builder.ringHolds), every swamp tile on it has its road, and
    // RING_ROADS_SHARE of its plain ones (base.builder.ringRoads): the road-built defender is at half
    // speed on bare plain, and most posts were bare plain (only the swamp tiles got roads). Tiles a
    // building stands on (no road can go there) are left out.
    ringRoadsReady: function(room) {
        const builder = require('base.builder');
        const plan = builder.planOf(room.name);
        if (!plan || !room.controller || !builder.ringHolds(room, plan)) return false;
        const roads = new Set(), solid = new Set();
        for (const s of runtimeCache.find(room, FIND_STRUCTURES)) {
            const k = s.pos.x * 50 + s.pos.y;
            if (s.structureType === STRUCTURE_ROAD) roads.add(k);
            else if (s.structureType !== STRUCTURE_RAMPART && s.structureType !== STRUCTURE_CONTAINER) solid.add(k);
        }
        const swamp = new Set(builder.ringSwampRoads(room, plan));
        let plain = 0, paved = 0;
        for (const t of builder.ringRoads(room, plan)) {
            if (solid.has(t)) continue;
            if (swamp.has(t)) { if (!roads.has(t)) return false; continue; }
            plain++;
            if (roads.has(t)) paved++;
        }
        return paved >= plain * RING_ROADS_SHARE;
    },

    // A lab with the XZHO2 and energy to boost this many MOVE parts, not leased for guard squads; or null.
    moveBoostReady: function(room, moveParts) {
        const guardBoosts = require('system.guardBoosts');
        const mineral = moveParts * (typeof LAB_BOOST_MINERAL !== 'undefined' ? LAB_BOOST_MINERAL : 30);
        const energy = moveParts * (typeof LAB_BOOST_ENERGY !== 'undefined' ? LAB_BOOST_ENERGY : 20);
        return runtimeCache.find(room, FIND_MY_STRUCTURES, { filter: { structureType: STRUCTURE_LAB } })
            .find(lab => lab.mineralType === RESOURCE_CATALYZED_ZYNTHIUM_ALKALIDE && (lab.mineralAmount || 0) >= mineral &&
                (lab.store ? lab.store[RESOURCE_ENERGY] || 0 : lab.energy || 0) >= energy && !guardBoosts.assignment(room.name, lab.id)) || null;
    }
});

module.exports = spawn_BuildCreeps5;
