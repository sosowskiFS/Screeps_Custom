const runtimeCache = require('runtime.cache');
const reachability = require('system.reachability');

// Instructions without a single target room (params): no route to check.
const UNROUTED = new Set(['vandalize', 'farScout', 'highwayPatrol']);
// Paused on every shard (2026-11-03): their CPU goes to pixel generation instead. Ones already out
// finish their lives. Take a role out of the set to resume it.
// The 'harasser' instruction (any reserved room an observer saw) stays off: harassers are now ordered by
// system.harass, only for remotes taken from the room that mined them.
const PAUSED = new Set(['harasser', 'highwayPatrol']);
const ROOM_NAME = /^[WE]\d+[NS]\d+$/;

const HELPER_LEAD = 400;   // a helper's spawn time and trip, about
var spawn_BuildInstruction = {
    run: function(spawn, instruction, params, energyIndex, thisRoom = '', params2 = '') {
        if (PAUSED.has(instruction)) return;
        // Cache frequently used values
        const roomName = spawn.room.name;
        // Never spawn for a room it cannot reach without crossing a claimed room.
        if (!UNROUTED.has(instruction) && typeof params === 'string' && ROOM_NAME.test(params) &&
            !reachability.reachable(roomName, params)) {
            return;
        }
        const currentRoomEnergy = Memory.CurrentRoomEnergy[energyIndex];
        
        switch (instruction) {
            case 'claim':
                const claimers = _.filter(runtimeCache.homeCreeps(roomName), (creep) =>
                    creep.memory.priority == 'claimer' && creep.memory.homeRoom == roomName
                );
                if (claimers.length < 1) {
                    this.spawnClaimer(spawn, params, energyIndex, params2, roomName);
                }
                break;
                
            case 'vandalize':
                const vandals = _.filter(Game.creeps, (creep) => creep.memory.priority == 'vandal')
                    .concat(runtimeCache.pendingCreeps().filter(creep => creep.memory.priority == 'vandal'));
                if (vandals.length < 1) {
                    this.spawnVandal(spawn, energyIndex, roomName);
                }
                break;
                
            case 'helper':
                // One in its last HELPER_LEAD ticks does not count: its replacement goes out before it dies
                // (system.expansion.helpersOnStation decides when).
                const helpers = _.filter(runtimeCache.homeCreeps(roomName), (creep) =>
                    creep.memory.priority == 'helper' && creep.memory.homeRoom == roomName &&
                    (creep.spawning || !(creep.ticksToLive <= HELPER_LEAD))
                );
                if (helpers.length < 6) {
                    this.spawnHelper(spawn, params, energyIndex, params2, roomName);
                }
                break;
                
            case 'loot':
                const looters = _.filter(runtimeCache.homeCreeps(roomName), (creep) =>
                    creep.memory.priority == 'looter' && creep.memory.homeRoom == roomName
                );
                if (looters.length < 3) {
                    this.spawnLooter(spawn, params, energyIndex, roomName);
                }
                break;
                
            case 'assault':
                this.handleAssaultSpawn(spawn, params, energyIndex, params2, roomName);
                break;
                
            case 'ranger':
            case 'ranger2':
            case 'PowerGuard':
                this.spawnRanger(spawn, instruction, params, energyIndex, params2, roomName);
                break;
                
            case 'powerAttack':
                this.handlePowerAttackSpawn(spawn, params, energyIndex, roomName);
                break;
                
            case 'powerPickup':
                this.spawnPowerCollector(spawn, params, energyIndex, params2, roomName);
                break;
                
            case 'supplyEnergy':
                this.spawnEnergySupplier(spawn, params, energyIndex, params2, roomName);
                break;
                
            case 'farScout':
                // params: preset target rooms (bad-room re-check), else remote-mining targets
                // params2 'burst': one of several expansion scouts out at once (system.expansion.burstScoutTargets).
                this.spawnFarScout(spawn, energyIndex, roomName, Array.isArray(params) ? params : undefined, params2 === 'burst');
                break;
                
            case 'harasser':
                this.spawnHarasser(spawn, params, energyIndex, roomName);
                break;

            case 'supportHauler':
                this.spawnSupportHauler(spawn, params, energyIndex, roomName);
                break;

            case 'roomGuard':
                this.spawnRoomGuard(spawn, params, energyIndex, roomName);
                break;
                
            case 'highwayPatrol':
                this.spawnHighwayPatrol(spawn, energyIndex, roomName);
                break;
        }
    },
    
    // Guard for a room being built (system.expansion decides when, creep.roomGuard the body).
    spawnRoomGuard: function(spawn, target, energyIndex, roomName) {
        const body = require('creep.roomGuard').body(spawn.room.energyCapacityAvailable);
        const configCost = calculateConfigCost(body);
        if (configCost > Memory.CurrentRoomEnergy[energyIndex]) return;
        Memory.CurrentRoomEnergy[energyIndex] -= configCost;
        spawn.spawnCreep(body, 'roomGuard', { memory: { priority: 'roomGuard', homeRoom: roomName, destination: target } });
        global.setSpawnBusy(spawn);
    },

    // Energy truck for a new room (system.expansion): CARRY/MOVE pairs, up to 25 of each.
    spawnSupportHauler: function(spawn, target, energyIndex, roomName) {
        const pairs = Math.max(1, Math.min(25, Math.floor(spawn.room.energyCapacityAvailable / 100)));
        const body = [];
        for (let i = 0; i < pairs; i++) body.push(CARRY);
        for (let i = 0; i < pairs; i++) body.push(MOVE);
        const configCost = calculateConfigCost(body);
        if (configCost > Memory.CurrentRoomEnergy[energyIndex]) return;
        Memory.CurrentRoomEnergy[energyIndex] -= configCost;
        spawn.spawnCreep(body, 'supportHauler', { memory: { priority: 'supportHauler', homeRoom: roomName, destination: target } });
        global.setSpawnBusy(spawn);
    },

    // Optimized method to spawn claimers
    spawnClaimer: function(spawn, params, energyIndex, params2, roomName) {
        let tConfig = [MOVE, MOVE, MOVE, MOVE, MOVE, CLAIM];
        
        const configCost = calculateConfigCost(tConfig);
        if (configCost <= Memory.CurrentRoomEnergy[energyIndex]) {
            Memory.CurrentRoomEnergy[energyIndex] -= configCost;
            
            const creepMemory = {
                priority: 'claimer',
                destination: params,
                homeRoom: roomName
            };
            
            if (params2 !== '') {
                const creepPath = params2.split(";");
                if (creepPath.length) {
                    creepMemory.path = creepPath;
                }
            }
            
            spawn.spawnCreep(tConfig, 'claimer_' + spawn.name + '_' + Game.time, {
                memory: creepMemory
            });
            global.setSpawnBusy(spawn);
            console.log('Claim executed from ' + roomName);
        }
    },
    
    // Optimized method to spawn vandals
    spawnVandal: function(spawn, energyIndex, roomName) {
        const configCost = calculateConfigCost([TOUGH, MOVE]);
        if (configCost <= Memory.CurrentRoomEnergy[energyIndex]) {
            Memory.CurrentRoomEnergy[energyIndex] -= configCost;
            spawn.spawnCreep([TOUGH, MOVE], 'vandal_' + spawn.name + '_' + Game.time, {
                memory: {
                    priority: 'vandal',
                    message: "Wew Lad"
                }
            });
            global.setSpawnBusy(spawn);
            console.log('Vandalize executed from ' + roomName);
        }
    },
    
    // Optimized method to spawn helpers
    spawnHelper: function(spawn, params, energyIndex, params2, roomName) {
        let helperConfig = [MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, WORK, WORK, WORK, WORK, CARRY, CARRY, CARRY, CARRY];
        if (spawn.room.energyCapacityAvailable >= 2000) {
            helperConfig = [MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY];
        }
        
        const configCost = calculateConfigCost(helperConfig);
        if (configCost <= Memory.CurrentRoomEnergy[energyIndex]) {
            Memory.CurrentRoomEnergy[energyIndex] -= configCost;
            
            const creepMemory = {
                priority: 'helper',
                destination: params,
                homeRoom: roomName,
                previousPriority: 'helper'
            };
            
            if (params2 !== '') {
                const creepPath = params2.split(";");
                if (creepPath.length) {
                    creepMemory.path = creepPath;
                }
            }
            
            spawn.spawnCreep(helperConfig, 'helper_' + spawn.name + '_' + Game.time, {
                memory: creepMemory
            });
            global.setSpawnBusy(spawn);
            console.log('Helper executed from ' + roomName);
        }
    },
    
    // Optimized method to spawn looters
    spawnLooter: function(spawn, params, energyIndex, roomName) {
        const looterConfig = getLooterBuild(spawn.room.energyCapacityAvailable);
        const configCost = calculateConfigCost(looterConfig);
        if (configCost <= Memory.CurrentRoomEnergy[energyIndex]) {
            Memory.CurrentRoomEnergy[energyIndex] -= configCost;
            spawn.spawnCreep(looterConfig, 'looter_' + spawn.name + '_' + Game.time, {
                memory: {
                    priority: 'looter',
                    destination: params,
                    homeRoom: roomName
                }
            });
            global.setSpawnBusy(spawn);
            console.log('Looter executed from ' + roomName);
        }
    },
    
    // Optimized method to handle assault spawning
    handleAssaultSpawn: function(spawn, params, energyIndex, params2, roomName) {
        const attackers = _.filter(runtimeCache.homeCreeps(roomName), (creep) =>
            (creep.memory.priority == 'assattacker' || creep.memory.priority == 'assranger') && 
            creep.memory.homeRoom == roomName
        );
        const healerlessAttackers = _.filter(runtimeCache.homeCreeps(roomName), (creep) =>
            (creep.memory.priority == 'assattacker' || creep.memory.priority == 'assranger') && 
            !creep.memory.healerID && 
            creep.memory.homeRoom == roomName && 
            !creep.memory.isReserved &&
            !creep.pending  // ordered this tick: no id to pair a healer with yet
        );
        const healers = _.filter(runtimeCache.homeCreeps(roomName), (creep) =>
            creep.memory.priority == 'asshealer' && creep.memory.homeRoom == roomName
        );
        
        if (attackers.length < 2 && (attackers.length < healers.length || attackers.length == healers.length)) {
            this.spawnAssaultAttacker(spawn, params, energyIndex, params2, roomName);
        } else if (healers.length < 2 && healers.length < attackers.length && healerlessAttackers.length) {
            this.spawnAssaultHealer(spawn, params, energyIndex, roomName, healerlessAttackers[0]);
        }
    },
    
    // Optimized method to spawn assault attackers
    spawnAssaultAttacker: function(spawn, params, energyIndex, params2, roomName) {
        let priorityName = 'assattacker';
        let attackerConfig = [MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK];
        
        const doBoostFlag = Game.flags[roomName + "DoBoost"];
        const rangedStyleFlag = Game.flags[roomName + "RangedStyle"];
        const disassembleStyleFlag = Game.flags[roomName + "DisassembleStyle"];
        const meleeStyleFlag = Game.flags[roomName + "MeleeStyle"];
        
        if (doBoostFlag) {
            if (rangedStyleFlag) {
                priorityName = 'assranger';
                attackerConfig = [TOUGH, TOUGH, TOUGH, TOUGH, TOUGH, TOUGH, TOUGH, TOUGH, TOUGH, TOUGH, TOUGH, TOUGH, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK];
            } else if (disassembleStyleFlag) {
                attackerConfig = [TOUGH, TOUGH, TOUGH, TOUGH, TOUGH, TOUGH, TOUGH, TOUGH, TOUGH, TOUGH, TOUGH, TOUGH, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, HEAL, HEAL, HEAL, HEAL, HEAL];
            } else {
                // Melee Style
                attackerConfig = [TOUGH, TOUGH, TOUGH, TOUGH, TOUGH, TOUGH, TOUGH, TOUGH, TOUGH, TOUGH, TOUGH, TOUGH, ATTACK, ATTACK, ATTACK, ATTACK, ATTACK, ATTACK, ATTACK, ATTACK, ATTACK, ATTACK, ATTACK, ATTACK, ATTACK, ATTACK, ATTACK, ATTACK, ATTACK, ATTACK, ATTACK, ATTACK, ATTACK, ATTACK, ATTACK, ATTACK, ATTACK, ATTACK, ATTACK, ATTACK, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE];
            }
        }
        
        const configCost = calculateConfigCost(attackerConfig);
        if (configCost <= Memory.CurrentRoomEnergy[energyIndex]) {
            Memory.CurrentRoomEnergy[energyIndex] -= configCost;
            
            const creepMemory = {
                priority: priorityName,
                destination: params,
                homeRoom: roomName,
                isReserved: false,
                deathWarn: attackerConfig.length * 6,
                isGrouped: false
            };
            
            if (params2 !== '') {
                const creepPath = params2.split(";");
                if (creepPath.length) {
                    creepMemory.path = creepPath;
                }
            }
            
            spawn.spawnCreep(attackerConfig, 'attacker_' + spawn.name + '_' + Game.time, {
                memory: creepMemory
            });
            global.setSpawnBusy(spawn);
            console.log('FUCK. SHIT. UP. ' + roomName);
            
            // Cycle through combat styles
            this.cycleCombatStyle(roomName, rangedStyleFlag, disassembleStyleFlag, meleeStyleFlag);
        }
    },
    
    // Optimized method to spawn assault healers
    spawnAssaultHealer: function(spawn, params, energyIndex, roomName, healerlessAttacker) {
        let healerConfig = [MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL];
        
        const doBoostFlag = Game.flags[roomName + "DoBoost"];
        if (doBoostFlag && spawn.room.energyCapacityAvailable >= 7860) {
            healerConfig = [TOUGH, TOUGH, TOUGH, TOUGH, TOUGH, TOUGH, TOUGH, TOUGH, TOUGH, TOUGH, TOUGH, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL];
        } else if (doBoostFlag) {
            healerConfig = [TOUGH, TOUGH, TOUGH, TOUGH, TOUGH, TOUGH, TOUGH, TOUGH, TOUGH, TOUGH, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL];
        }
        
        const configCost = calculateConfigCost(healerConfig);
        const attackerID = healerlessAttacker.id;
        
        if (configCost <= Memory.CurrentRoomEnergy[energyIndex] && attackerID !== '') {
            Memory.CurrentRoomEnergy[energyIndex] -= configCost;
            spawn.spawnCreep(healerConfig, 'healer_' + spawn.name + '_' + Game.time, {
                memory: {
                    priority: 'asshealer',
                    destination: params,
                    homeRoom: roomName,
                    deathWarn: healerConfig.length * 6,
                    attackerID: attackerID
                }
            });
            global.setSpawnBusy(spawn);
            healerlessAttacker.memory.isReserved = true;
            console.log('HEAL. SHIT. UP. ' + roomName);
        }
    },
    
    // Helper method to cycle combat styles
    cycleCombatStyle: function(roomName, rangedStyleFlag, disassembleStyleFlag, meleeStyleFlag) {
        if (rangedStyleFlag) {
            Game.rooms[roomName].createFlag(2, 20, roomName + "MeleeStyle");
            rangedStyleFlag.remove();
        } else if (disassembleStyleFlag) {
            Game.rooms[roomName].createFlag(2, 20, roomName + "MeleeStyle");
            disassembleStyleFlag.remove();
        } else if (meleeStyleFlag) {
            Game.rooms[roomName].createFlag(2, 20, roomName + "RangedStyle");
            meleeStyleFlag.remove();
        }
    },
    
    // Optimized method to spawn rangers
    spawnRanger: function(spawn, instruction, params, energyIndex, params2, roomName) {
        const rangers = _.filter(runtimeCache.homeCreeps(roomName), (creep) =>
            creep.memory.priority == instruction && creep.memory.homeRoom == roomName
        );
        
        if (rangers.length < 1) {
            let rangerConfig = [TOUGH, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, HEAL];
            
            if (spawn.room.energyCapacityAvailable >= 2300) {
                rangerConfig = [RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, HEAL];
            }
            if (spawn.room.energyCapacityAvailable >= 4450) {
                rangerConfig = [MOVE,MOVE,MOVE,MOVE,MOVE,MOVE,MOVE,MOVE,MOVE,MOVE,MOVE,MOVE,MOVE,MOVE,MOVE,MOVE,MOVE,MOVE,MOVE,MOVE,MOVE,MOVE,MOVE,MOVE,MOVE,RANGED_ATTACK,RANGED_ATTACK,RANGED_ATTACK,RANGED_ATTACK,RANGED_ATTACK,RANGED_ATTACK,RANGED_ATTACK,RANGED_ATTACK,RANGED_ATTACK,RANGED_ATTACK,RANGED_ATTACK,RANGED_ATTACK,RANGED_ATTACK,RANGED_ATTACK,RANGED_ATTACK,ATTACK,ATTACK,HEAL,HEAL,HEAL,HEAL,HEAL,HEAL,HEAL,HEAL];
            }
            
            const configCost = calculateConfigCost(rangerConfig);
            if (configCost <= Memory.CurrentRoomEnergy[energyIndex]) {
                Memory.CurrentRoomEnergy[energyIndex] -= configCost;
                
                const creepMemory = {
                    priority: instruction,
                    destination: params,
                    deathWarn: rangerConfig.length * 6,
                    flagName: instruction,
                    homeRoom: roomName
                };
                
                if (params2 !== '') {
                    const creepPath = params2.split(";");
                    if (creepPath.length) {
                        creepMemory.path = creepPath;
                    }
                }
                
                spawn.spawnCreep(rangerConfig, 'ranger_' + spawn.name + '_' + Game.time, {
                    memory: creepMemory
                });
                global.setSpawnBusy(spawn);
                console.log('Ranger ' + roomName);
            }
        }
    },
    
    // Optimized method to handle power attack spawn
    handlePowerAttackSpawn: function(spawn, params, energyIndex, roomName) {
        const powerAttackers = _.filter(runtimeCache.homeCreeps(roomName), (creep) =>
            creep.memory.priority == 'powerAttack' && creep.memory.homeRoom == roomName
        );
        const powerHealers = _.filter(runtimeCache.homeCreeps(roomName), (creep) =>
            creep.memory.priority == 'powerHeal' && creep.memory.homeRoom == roomName
        );
        
        if (powerAttackers.length < 1) {
            this.spawnPowerAttacker(spawn, params, energyIndex, roomName);
        } else if (powerHealers.length < 2) {
            this.spawnPowerHealer(spawn, params, energyIndex, roomName, powerAttackers[0]);
        }
    },
    
    // Method to spawn power attackers
    spawnPowerAttacker: function(spawn, params, energyIndex, roomName) {
        const powerAttackConfig = [MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, ATTACK, ATTACK, ATTACK, ATTACK, ATTACK, ATTACK, ATTACK, ATTACK, ATTACK, ATTACK, ATTACK, ATTACK, ATTACK, ATTACK, ATTACK, ATTACK, ATTACK, ATTACK, ATTACK, ATTACK, ATTACK, ATTACK, ATTACK, ATTACK, ATTACK];
        const configCost = calculateConfigCost(powerAttackConfig);
        
        if (configCost <= Memory.CurrentRoomEnergy[energyIndex]) {
            Memory.CurrentRoomEnergy[energyIndex] -= configCost;
            spawn.spawnCreep(powerAttackConfig, 'powerA_' + spawn.name + '_' + Game.time, {
                memory: {
                    priority: 'powerAttack',
                    destination: params,
                    homeRoom: roomName,
                    deathWarn: powerAttackConfig.length * 4
                }
            });
            global.setSpawnBusy(spawn);
            console.log('Power Mining - Attacker, ' + roomName);
        }
    },
    
    // Method to spawn power healers
    spawnPowerHealer: function(spawn, params, energyIndex, roomName, powerAttacker) {
        const healerConfig = [MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL, HEAL];
        const configCost = calculateConfigCost(healerConfig);
        const attackerID = powerAttacker ? powerAttacker.id : '';
        
        if (configCost <= Memory.CurrentRoomEnergy[energyIndex] && attackerID !== '') {
            Memory.CurrentRoomEnergy[energyIndex] -= configCost;
            spawn.spawnCreep(healerConfig, 'powerH_' + spawn.name + '_' + Game.time, {
                memory: {
                    priority: 'powerHeal',
                    destination: params,
                    homeRoom: roomName,
                    attackerID: attackerID,
                    deathWarn: healerConfig.length * 4
                }
            });
            global.setSpawnBusy(spawn);
            console.log('Power Mining - Healer, ' + roomName);
        }
    },
    
    // Optimized method to spawn power collectors with high priority
    spawnPowerCollector: function(spawn, params, energyIndex, params2, roomName) {
        const powerCollectors = _.filter(runtimeCache.homeCreeps(roomName), (creep) =>
            creep.memory.priority == 'powerCollector' && creep.memory.homeRoom == roomName
        );
        
        // Ensure we spawn the required number of collectors with high priority
        const requiredCollectors = params2 || 3; // Default to 3 if not specified
        if (powerCollectors.length < requiredCollectors) {
            const powerCollectConfig = [CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE];
            const configCost = calculateConfigCost(powerCollectConfig);
            
            if (configCost <= Memory.CurrentRoomEnergy[energyIndex]) {
                Memory.CurrentRoomEnergy[energyIndex] -= configCost;
                spawn.spawnCreep(powerCollectConfig, 'powerC_' + spawn.name + '_' + Game.time, {
                    memory: {
                        priority: 'powerCollector',
                        destination: params,
                        homeRoom: roomName,
                        deathWarn: powerCollectConfig.length * 4
                    }
                });
                global.setSpawnBusy(spawn);
                console.log('Power Mining - Collector spawned, ' + roomName + ' (' + powerCollectors.length + '/' + requiredCollectors + ')');
            }
        }
    },
    
    // Optimized method to spawn energy suppliers
    spawnEnergySupplier: function(spawn, params, energyIndex, params2, roomName) {
        const energySuppliers = _.filter(runtimeCache.homeCreeps(roomName), (creep) =>
            creep.memory.priority == 'distantSupplier' && creep.memory.homeRoom == roomName
        );
        
        if (energySuppliers.length < params2) {
            const energySupplierConfig = [CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE];
            const configCost = calculateConfigCost(energySupplierConfig);
            
            if (configCost <= Memory.CurrentRoomEnergy[energyIndex]) {
                Memory.CurrentRoomEnergy[energyIndex] -= configCost;
                spawn.spawnCreep(energySupplierConfig, 'distSup_' + spawn.name + '_' + Game.time, {
                    memory: {
                        priority: 'distantSupplier',
                        destination: params,
                        homeRoom: roomName,
                        deathWarn: energySupplierConfig.length * 4
                    }
                });
                global.setSpawnBusy(spawn);
                console.log('Distant Supplier, ' + roomName);
            }
        }
    },
    
    // Optimized method to spawn far scouts
    spawnFarScout: function(spawn, energyIndex, roomName, targets, burst) {
        // Burst scouts (expansion intel while a GCL slot waits) have their own cap; the usual one is alone.
        const mScouts = _.filter(runtimeCache.homeCreeps(roomName), (creep) =>
            creep.memory.priority == 'farScout' && creep.memory.homeRoom == roomName && !!creep.memory.expandScout === !!burst
        );
        
        if (mScouts.length < (burst ? require('system.expansion').BURST_SCOUTS : 1)) {
            // MOVE parts never generate fatigue, so one is as fast as six (50 energy).
            const mConfig = [MOVE];
            const configCost = calculateConfigCost(mConfig);
            
            if (configCost <= Memory.CurrentRoomEnergy[energyIndex]) {
                Memory.CurrentRoomEnergy[energyIndex] -= configCost;
                spawn.spawnCreep(mConfig, 'farScout_' + spawn.name + '_' + Game.time, {
                    memory: {
                        priority: 'farScout',
                        homeRoom: roomName,
                        deathWarn: mConfig.length * 4,
                        targets: targets,
                        badRoomCheck: targets ? true : undefined,
                        expandScout: burst ? 1 : undefined
                    }
                });
                global.setSpawnBusy(spawn);
                
                const mineScoutFlag = Game.flags[roomName + "MineScout"];
                if (mineScoutFlag) {
                    mineScoutFlag.remove();
                }
                console.log('Far Scout, ' + roomName);
            }
        }
    },
    
    // Method to spawn harassers
    spawnHarasser: function(spawn, params, energyIndex, roomName) {
        const harassers = _.filter(runtimeCache.homeCreeps(roomName), (creep) =>
            creep.memory.priority == 'harasser' && 
            creep.memory.homeRoom == roomName &&
            creep.memory.destination == params
        );
        
        if (harassers.length < 1) {
            // Raider: 2-8 ATTACK/MOVE pairs by room energy plus HEAL/MOVE to recover between kills.
            // Full speed off-road; 60-240 melee damage per tick against unarmed remote creeps.
            const harasserPairs = Math.max(2, Math.min(8, Math.floor((spawn.room.energyCapacityAvailable - 300) / 130)));
            const harasserConfig = [];
            for (let i = 0; i < harasserPairs; i++) harasserConfig.push(ATTACK);
            for (let i = 0; i <= harasserPairs; i++) harasserConfig.push(MOVE);
            harasserConfig.push(HEAL);
            const configCost = calculateConfigCost(harasserConfig);
            
            if (configCost <= Memory.CurrentRoomEnergy[energyIndex]) {
                Memory.CurrentRoomEnergy[energyIndex] -= configCost;
                spawn.spawnCreep(harasserConfig, 'harasser_' + spawn.name + '_' + Game.time, {
                    memory: {
                        priority: 'harasser',
                        destination: params,
                        homeRoom: roomName,
                        deathWarn: harasserConfig.length * 3
                    }
                });
                global.setSpawnBusy(spawn);
                console.log('Harasser executed from ' + roomName + ' targeting ' + params);
            }
        }
    },
    
    // Method to spawn highway patrol units
    spawnHighwayPatrol: function(spawn, energyIndex, roomName) {
        const patrollers = _.filter(runtimeCache.homeCreeps(roomName), (creep) =>
            creep.memory.priority == 'highwayPatrol' && 
            creep.memory.homeRoom == roomName
        );
        
        if (patrollers.length < 1) {
            const highwayPatrolConfig = getHighwayPatrolBuild(spawn.room.energyCapacityAvailable);
            const configCost = calculateConfigCost(highwayPatrolConfig);
            if (configCost <= Memory.CurrentRoomEnergy[energyIndex]) {
                Memory.CurrentRoomEnergy[energyIndex] -= configCost;
                
                // Every way out but onto the Supply tile, the tower supplier's alone (spawn.BuildCreeps5.supplierDirections).
                let buildDirections = require('spawn.BuildCreeps5').supplierDirections(spawn.room, spawn).buildDirections;
                
                spawn.spawnCreep(highwayPatrolConfig, 'hwPatrol_' + spawn.name + '_' + Game.time, {
                    memory: {
                        priority: 'highwayPatrol',
                        homeRoom: roomName,
                        fromSpawn: spawn.id,
                        deathWarn: _.size(highwayPatrolConfig) * 8,
                        patrolDirection: 0 // Start with first highway direction
                    },
                    directions: buildDirections
                });
                Memory.creepInQue.push(roomName, 'highwayPatrol', '', spawn.name);
                global.setSpawnBusy(spawn);
                console.log('Highway patrol executed from ' + roomName);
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

function getLooterBuild(energyCap) {
    var thisConfig = [];

    var ConfigCost = BODYPART_COST[CARRY] + BODYPART_COST[MOVE]

    while ((energyCap / ConfigCost) >= 1) {
        thisConfig.push(CARRY);
        thisConfig.push(MOVE);
        energyCap = energyCap - ConfigCost;
        if (thisConfig.length >= 50) {
            break;
        }
    }
    //thisConfig.sort();
    return thisConfig;
}

function getHighwayPatrolBuild(energyCap) {
    // Build for maximum combat effectiveness with optimal part ordering
    let rangedAttackParts = [];
    let moveParts = [MOVE, MOVE, MOVE, MOVE]; // 4 fixed move parts
    let attackParts = [ATTACK, ATTACK]; // 2 attack parts
    let healParts = [HEAL, HEAL]; // 2 heal parts
    
    // Calculate remaining energy after fixed parts
    let remainingEnergy = energyCap - (BODYPART_COST[ATTACK] * 2 + BODYPART_COST[HEAL] * 2 + BODYPART_COST[MOVE] * 4);
    let costPerUnit = BODYPART_COST[RANGED_ATTACK] + BODYPART_COST[MOVE];
    
    while (moveParts.length + rangedAttackParts.length + attackParts.length + healParts.length < 50 && remainingEnergy >= costPerUnit) {
        rangedAttackParts.push(RANGED_ATTACK);
        moveParts.push(MOVE);
        remainingEnergy -= costPerUnit;
    }
    
    // Build final configuration with optimal ordering:
    // 1. MOVE parts first (for maximum mobility and positioning uptime)
    // 2. RANGED_ATTACK parts (for maximum DPS)
    // 3. ATTACK parts (melee combat, second to last)
    // 4. HEAL parts last (for healing priority and protection)
    let finalConfig = [
        ...moveParts,
        ...rangedAttackParts,
        ...attackParts,
        ...healParts
    ];
    
    return finalConfig;
}

module.exports = spawn_BuildInstruction;
