const { leastHits } = require('util.common');
const runtimeCache = require('runtime.cache');
const defenseWatch = require('defense.watch');
const maintenance = require('system.maintenance');
const roads = require('system.roads');
const hopper = require('defense.hopper');
var tower_Operate = {
    run: function(tower, attackDuration, towerNum, roomIntel) {
        //My bit that computes "how much damage could my towers do to creep x?" counted inactive towers
        //Count defender damage from current ones as well
        //Remember to factor in boosted ranged parts
        //Check after picking target, and check with range of 1 for nearby healers, totalling healing parts
        var thisRoom = tower.room;

        if (!Memory.towerNeedEnergy[thisRoom.name]) {
            Memory.towerNeedEnergy[thisRoom.name] = [];
        }
        if (!Memory.towerPickedTarget[thisRoom.name]) {
            Memory.towerPickedTarget[thisRoom.name] = '';
        }
        if (!Memory.towerTargetTick) {
            Memory.towerTargetTick = {};
        }
        // A fresh pick every tick (the first tower of the tick; the others share it): a quad's members
        // trade places and heal each other, and a 5-tick-old pick was often the wrong one.
        if (Memory.towerTargetTick[thisRoom.name] != Game.time) {
            /*if (Memory.towerPickedTarget[thisRoom.name]) {
                let thisHostile = Game.getObjectById(Memory.towerPickedTarget[thisRoom.name]);
                if (thisHostile && thisHostile.hits > (thisHostile.hitsMax - 500)) {
                    Memory.towerPickedTarget[thisRoom.name] = '';
                }
            } else {
                Memory.towerPickedTarget[thisRoom.name] = '';
            }*/

            Memory.towerPickedTarget[thisRoom.name] = '';
            Memory.towerTargetTick[thisRoom.name] = Game.time;
        }

        const showTowerDamageText = !!Game.flags[thisRoom.name + "TowerDebug"];

        const checkDelay = repairDelay(thisRoom, roomIntel);

        let UnderAttackPos = Memory.roomsUnderAttack.indexOf(thisRoom.name);
        if (UnderAttackPos >= 0 && tower.energy > 0) {
            //runtimeCache.current().roomCreeps[thisRoom.name];
            //Only if no salvager flag
            let didHeal = false
            let salvagerPos = Memory.roomsPrepSalvager.indexOf(thisRoom.name);
            let hostileCount = 1;

            let defenders = _.filter(runtimeCache.current().roomCreeps[thisRoom.name], (creep) => creep.memory.priority == 'defender');

            let closestHostile = Game.getObjectById(Memory.towerPickedTarget[thisRoom.name]);
            if (closestHostile && (closestHostile.pos.roomName != thisRoom.name || (isBorderPos(closestHostile.pos) && !killNow(closestHostile, thisRoom) && !hopper.clear(thisRoom, closestHostile)))) {
                closestHostile = null;
                Memory.towerPickedTarget[thisRoom.name] = '';
            }
            // Nothing worth a shot this tick, as the first tower found: the others don't work it out again.
            const held = runtimeCache.current().towersHeld || (runtimeCache.current().towersHeld = Object.create(null));
            if (!closestHostile && !held[thisRoom.name]) {
                //Find new target to shoot at.
                let allHostiles = [];
                let pHostiles = [];
                let allTowers = [];

                if (roomIntel && roomIntel.hostiles && roomIntel.pHostiles && roomIntel.allTowers) {
                    // On the border only when one volley kills it (killNow): it hops out otherwise. Or when
                    // nothing waits across the border to heal it (defense.hopper.clear): it heals only itself there.
                    allHostiles = roomIntel.hostiles.filter((eCreep) => !isBorderPos(eCreep.pos) || killNow(eCreep, thisRoom) || hopper.clear(thisRoom, eCreep));
                    pHostiles = roomIntel.pHostiles.filter((eCreep) => !isBorderPos(eCreep.pos));
                    allTowers = roomIntel.allTowers;
                } else {
                    allHostiles = runtimeCache.find(tower.room, FIND_HOSTILE_CREEPS, {
                        filter: (eCreep) => (!Memory.whiteList.includes(eCreep.owner.username) && (!isBorderPos(eCreep.pos) || killNow(eCreep, thisRoom) || hopper.clear(thisRoom, eCreep)))
                    });
                    pHostiles = runtimeCache.find(tower.room, FIND_HOSTILE_POWER_CREEPS, {
                        filter: (eCreep) => (!Memory.whiteList.includes(eCreep.owner.username) && !isBorderPos(eCreep.pos))
                    });
                    allTowers = runtimeCache.find(tower.room, FIND_STRUCTURES, {
                        filter: { structureType: STRUCTURE_TOWER }
                    });
                }
                hostileCount = 0
                if (allHostiles.length) {
                    hostileCount += allHostiles.length;
                }
                if (pHostiles.length) {
                    hostileCount += pHostiles.length;
                }

                // Fire when the towers and the defenders in range kill the target within KILL_WITHIN ticks,
                // played out against the healing in reach of it (killTicks), the quickest kill first. Joining
                // defenders already shooting one we can't kill is only a test (JOINT_FIRE below), and none at
                // all with the room short of energy. The rest of the time they hold fire: the energy is kept
                // and the burst comes as a surprise.
                let damageRecord = -Infinity;
                let targetToShoot = undefined;
                let targetKill = Infinity;
                let targetRatio = 0;
                const consider = (hostile, net, engaged, raw, heal) => {
                    // In safe mode they cannot heal (no intent but moving works): nothing is drain bait.
                    if (!thisRoom.controller.safeMode && isDrainBait(hostile, net, thisRoom)) return;
                    const kill = net > 0 ? killTicks(hostile, raw, heal) : Infinity;
                    const ratio = raw / Math.max(1, heal);
                    if (kill === Infinity && (!engaged || !jointFireWorth(thisRoom))) return;
                    if (!fireAllowed(thisRoom.name, kill, ratio)) return;
                    // One we kill before any we don't; of those a creep taking our walls down first
                    // (combat.intel.wallThreat), the fastest breaker first; then the quickest kill.
                    const breaking = require('combat.intel').wallThreat(hostile, thisRoom);
                    const score = (kill < Infinity ? 1e9 - kill * 1000 : 0) + (breaking ? 1e7 + breaking * 100 : 0) + (kill < Infinity ? 0 : net);
                    if (score > damageRecord) {
                        damageRecord = score;
                        targetToShoot = hostile;
                        targetKill = kill;
                        targetRatio = ratio;
                    }
                };

                
                //Calculate potential defender damage
                for (let thisHostile in allHostiles) {
                    //Shoot at whatever target you can do the most damage to
                    //Calculate flat tower damage
                    let flatDamage = 0;
                    for (let thisTower in allTowers) {
                        if (!runtimeCache.active(allTowers[thisTower]) || allTowers[thisTower].energy <= 0) {
                            continue;
                        }
                        let thisRange = allTowers[thisTower].pos.getRangeTo(allHostiles[thisHostile]);
                        let thisTowerDamage = TOWER_POWER_ATTACK;
                        if (thisRange > TOWER_OPTIMAL_RANGE) {
                            if (thisRange > TOWER_FALLOFF_RANGE) {
                                thisRange = TOWER_FALLOFF_RANGE;
                            }
                            thisTowerDamage -= thisTowerDamage * TOWER_FALLOFF * (thisRange - TOWER_OPTIMAL_RANGE) / (TOWER_FALLOFF_RANGE - TOWER_OPTIMAL_RANGE);
                        }
                        if (allTowers[thisTower].effects) {
                            for (let thisPower in allTowers[thisTower].effects) {
                                let powerEffect = allTowers[thisTower].effects[thisPower];
                                if (powerEffect.effect == PWR_OPERATE_TOWER || powerEffect.effect == PWR_DISRUPT_TOWER) {
                                    thisTowerDamage *= POWER_INFO[powerEffect.effect].effect[powerEffect.level - 1];
                                }
                            }
                        }
                        flatDamage += Math.floor(thisTowerDamage);
                    }

                    //Add in potential defender damage
                    let defenderDamage = 0;             
                    for (let thisDefender in defenders) {
                        if (defenders[thisDefender].pos.inRangeTo(allHostiles[thisHostile], 3)) {
                            defenders[thisDefender].body.forEach(function(thisPart) {
                                if (thisPart.hits > 0) {
                                    if (thisPart.type == RANGED_ATTACK && thisPart.boost) {
                                        defenderDamage += RANGED_ATTACK_POWER * BOOSTS['ranged_attack'][thisPart.boost]['rangedAttack']
                                    } else if (thisPart.type == RANGED_ATTACK) {
                                        defenderDamage += RANGED_ATTACK_POWER
                                    }
                                }
                            });
                        }                      
                    }
                    flatDamage += defenderDamage;
                    let rawDamage = flatDamage;

                    //Subtract target's TOUGH & HEAL damage soak
                    let damageReduction = 0;

                    if (!thisRoom.controller.safeMode) {
                        allHostiles[thisHostile].body.forEach(function(thisPart) {
                            if (thisPart.hits > 0) {
                                if (thisPart.type == HEAL && thisPart.boost) {
                                    damageReduction += HEAL_POWER * BOOSTS['heal'][thisPart.boost]['heal']
                                } else if (thisPart.type == HEAL) {
                                    damageReduction += HEAL_POWER
                                }
                            }
                        });
                        //Look for healer creeps within 3 spaces of target creep for further subtractions
                        let nearbyFriendos = allHostiles[thisHostile].pos.findInRange(FIND_HOSTILE_CREEPS, 3, {
                            filter: (eCreep) => (!Memory.whiteList.includes(eCreep.owner.username) && eCreep.id != allHostiles[thisHostile].id)
                        });
                        for (let thisFriendo in nearbyFriendos) {
                            let friendRange = allHostiles[thisHostile].pos.getRangeTo(nearbyFriendos[thisFriendo]);
                            nearbyFriendos[thisFriendo].body.forEach(function(thisPart) {
                                if (thisPart.hits > 0) {
                                    if (thisPart.type == HEAL && thisPart.boost) {
                                        if (friendRange == 1) {
                                            damageReduction += HEAL_POWER * BOOSTS['heal'][thisPart.boost]['heal']
                                        } else {
                                            damageReduction += RANGED_HEAL_POWER * BOOSTS['heal'][thisPart.boost]['rangedHeal']
                                        }
                                    } else if (thisPart.type == HEAL) {
                                        if (friendRange == 1) {
                                            damageReduction += HEAL_POWER
                                        } else {
                                            damageReduction += RANGED_HEAL_POWER
                                        }
                                    }
                                }
                            });
                        }

                        // Through its boosted TOUGH, front to back as the engine does (defense.staffing).
                        rawDamage = flatDamage;
                        flatDamage = require('defense.staffing').effectiveDamage(allHostiles[thisHostile], flatDamage);
                    }


                    //Display the calculated damage total under the target
                    let dColor = 'green';
                    if ((flatDamage - damageReduction) <= 0) {
                        dColor = 'red';
                    }
                    if (showTowerDamageText) {
                        new RoomVisual(thisRoom.name).text((flatDamage - damageReduction).toString(), allHostiles[thisHostile].pos.x, allHostiles[thisHostile].pos.y, { color: dColor, font: 0.3 });
                    }

                    //Determine if this beats the best
                    consider(allHostiles[thisHostile], flatDamage - damageReduction, defenderDamage > 0, rawDamage, damageReduction);
                }

                for (let thisHostile in pHostiles) {
                    //Shoot at whatever target you can do the most damage to
                    //Calculate flat tower damage
                    let flatDamage = 0;
                    for (let thisTower in allTowers) {
                        if (!runtimeCache.active(allTowers[thisTower]) || allTowers[thisTower].energy <= 0) {
                            continue;
                        }
                        let thisRange = allTowers[thisTower].pos.getRangeTo(pHostiles[thisHostile]);
                        let thisTowerDamage = TOWER_POWER_ATTACK;
                        if (thisRange > TOWER_OPTIMAL_RANGE) {
                            if (thisRange > TOWER_FALLOFF_RANGE) {
                                thisRange = TOWER_FALLOFF_RANGE;
                            }
                            thisTowerDamage -= thisTowerDamage * TOWER_FALLOFF * (thisRange - TOWER_OPTIMAL_RANGE) / (TOWER_FALLOFF_RANGE - TOWER_OPTIMAL_RANGE);
                        }
                        if (allTowers[thisTower].effects) {
                            for (let thisPower in allTowers[thisTower].effects) {
                                let powerEffect = allTowers[thisTower].effects[thisPower];
                                if (powerEffect.effect == PWR_OPERATE_TOWER || powerEffect.effect == PWR_DISRUPT_TOWER) {
                                    thisTowerDamage *= POWER_INFO[powerEffect.effect].effect[powerEffect.level - 1];
                                }
                            }
                        }
                        flatDamage += Math.floor(thisTowerDamage);
                    }

                    //Add in potential defender damage
                    let defenderDamage = 0;             
                    for (let thisDefender in defenders) {
                        if (defenders[thisDefender].pos.inRangeTo(pHostiles[thisHostile], 3)) {
                            defenders[thisDefender].body.forEach(function(thisPart) {
                                if (thisPart.hits > 0) {
                                    if (thisPart.type == RANGED_ATTACK && thisPart.boost) {
                                        defenderDamage += RANGED_ATTACK_POWER * BOOSTS['ranged_attack'][thisPart.boost]['rangedAttack']
                                    } else if (thisPart.type == RANGED_ATTACK) {
                                        defenderDamage += RANGED_ATTACK_POWER
                                    }
                                }
                            });
                        }                      
                    }
                    flatDamage += defenderDamage;

                    //Subtract target's TOUGH & HEAL damage soak
                    let damageReduction = 0;

                    if (!thisRoom.controller.safeMode && pHostiles[thisHostile] && pHostiles[thisHostile].body) {
                        pHostiles[thisHostile].body.forEach(function(thisPart) {
                            if (thisPart.hits > 0) {
                                if (thisPart.type == HEAL && thisPart.boost) {
                                    damageReduction += HEAL_POWER * BOOSTS['heal'][thisPart.boost]['heal']
                                } else if (thisPart.type == HEAL) {
                                    damageReduction += HEAL_POWER
                                }
                            }
                        });
                    }

                    //Look for healer creeps within 3 spaces of target creep for further subtractions
                    let nearbyFriendos = pHostiles[thisHostile].pos.findInRange(FIND_HOSTILE_CREEPS, 3, {
                        filter: (eCreep) => (!Memory.whiteList.includes(eCreep.owner.username))
                    });
                    for (let thisFriendo in nearbyFriendos) {
                        let friendRange = pHostiles[thisHostile].pos.getRangeTo(nearbyFriendos[thisFriendo]);
                        nearbyFriendos[thisFriendo].body.forEach(function(thisPart) {
                            if (thisPart.hits > 0) {
                                if (thisPart.type == HEAL && thisPart.boost) {
                                    if (friendRange == 1) {
                                        damageReduction += HEAL_POWER * BOOSTS['heal'][thisPart.boost]['heal']
                                    } else {
                                        damageReduction += RANGED_HEAL_POWER * BOOSTS['heal'][thisPart.boost]['rangedHeal']
                                    }
                                } else if (thisPart.type == HEAL) {
                                    if (friendRange == 1) {
                                        damageReduction += HEAL_POWER
                                    } else {
                                        damageReduction += RANGED_HEAL_POWER
                                    }
                                }
                            }
                        });
                    }

                    const rawDamage = flatDamage;
                    flatDamage = require('defense.staffing').effectiveDamage(pHostiles[thisHostile], flatDamage);

                    //Display the calculated damage total under the target
                    let dColor = 'green';
                    if (flatDamage <= 0) {
                        dColor = 'red';
                    }
                    if (pHostiles[thisHostile]) {
                        if (showTowerDamageText) {
                            new RoomVisual(thisRoom.name).text((flatDamage - damageReduction).toString(), pHostiles[thisHostile].pos.x, pHostiles[thisHostile].pos.y, { color: dColor, font: 0.3 });
                        }

                        //Determine if this beats the best
                        consider(pHostiles[thisHostile], flatDamage - damageReduction, defenderDamage > 0, rawDamage, damageReduction);
                    }
                    
                }

                //if targetToShoot is defined, a valid target you can damage was found.
                if (targetToShoot) {
                    closestHostile = targetToShoot;
                }
                noteFire(thisRoom, targetToShoot, targetKill, targetRatio);
                if (!targetToShoot) held[thisRoom.name] = 1;
            }
            // Against Harabi, read by his squads' speech while it keeps matching (combat.harabi): a burst
            // big enough to make his squad retreat, or no shot at all.
            const harabiOrder = require('combat.harabi').towerOrder(thisRoom);
            if (harabiOrder) {
                closestHostile = harabiOrder.target || null;
                if (!closestHostile) Memory.towerPickedTarget[thisRoom.name] = '';
            }

            // Heal with no target to shoot, or for one of ours under HEAL_CRITICAL of its hits. It healed
            // whenever the target was near full hits: a quad tops its members up every tick, so the
            // towers healed a scratched defender in the middle of a joint burst.
            const healCritical = c => !closestHostile || c.hits < c.hitsMax * HEAL_CRITICAL;
            // A defender in reach of the enemy with damage parts shot off is mended before the towers
            // shoot anything they can't kill this volley (mendTarget).
            const mend = mendTarget(thisRoom, defenders, closestHostile, tower);
            if (mend) {
                tower.heal(mend);
                didHeal = true;
            }
            if (runtimeCache.current().roomCreeps[thisRoom.name]) {
                if (Game.flags[thisRoom.name + "RoomOperator"]) {
                    const powerCreep = tower.pos.findClosestByRange(FIND_MY_POWER_CREEPS);
                    if (powerCreep && powerCreep.hits < powerCreep.hitsMax && healCritical(powerCreep)) {
                        tower.heal(powerCreep);
                        didHeal = true;
                    }
                }
                let topInjured = roomIntel && roomIntel.mostInjuredCreep ? roomIntel.mostInjuredCreep : undefined;
                if (!topInjured || (topInjured.hits >= topInjured.hitsMax)) {
                    let allCreeps = runtimeCache.current().roomCreeps[thisRoom.name];
                    if (allCreeps && allCreeps.length) {
                        for (let i = 0; i < allCreeps.length; i++) {
                            if (!topInjured || (allCreeps[i].hitsMax - allCreeps[i].hits) > (topInjured.hitsMax - topInjured.hits)) {
                                topInjured = allCreeps[i];
                            }
                        }
                    }
                }
                if (topInjured && !didHeal) {
                    if (topInjured.hits < topInjured.hitsMax - 199 && healCritical(topInjured)) {
                        tower.heal(topInjured);
                        didHeal = true;
                    }
                }
            }

            if (!didHeal) {
                if (salvagerPos >= 0) {
                    //Verify that it's still not worth the time
                    //RETUNE - this could possibly spawn defenders if a big enough invader wave attacks
                    // No target only escalates when a hostile is inside the room (towers cannot hurt it) or
                    // sieging. Untargetable creeps sitting on the exit are drain bait.
                    if ((!closestHostile && defenseWatch.hasInnerHostile(thisRoom.name)) || (closestHostile && determineCreepThreat(closestHostile, hostileCount))) {
                        //BAD TIMES
                        Memory.roomsPrepSalvager.splice(salvagerPos, 1);
                        salvagerPos = -1;
                    }
                }

                if (closestHostile) {
                    if (closestHostile.owner.username != "Invader" && closestHostile.hitsMax > 200) {
                        Game.notify('ROOM DEFENCE : ' + closestHostile.owner.username + ' is tresspassing in ' + thisRoom.name);
                        Memory.LastNotification = Game.time.toString() + ' : ' + closestHostile.owner.username + ' is tresspassing in ' + thisRoom.name
                    }
                    Memory.towerPickedTarget[thisRoom.name] = closestHostile.id;

                    // Rooms still under construction (no terminal) use system.safeMode instead: safe
                    // mode only once something of ours is actually being damaged.
                    // Not while the shard's safe mode is reserved for another room (system.safeMode.mayActivate).
                    if (tower.room.controller.level < 7 && require('room.stage').established(tower.room) && require('system.safeMode').mayActivate(tower.room)) {
                        if (tower.pos.getRangeTo(closestHostile) <= 5 && closestHostile.owner.username != 'Invader') {
                            //Too close for comfort
                            tower.room.controller.activateSafeMode();
                        }
                    }
                    // Whatever is in reserve: a target is only picked when the shot counts (a kill, or
                    // with the defenders). A 2,000 storage + terminal floor kept W1N9's full towers
                    // silent after its stores ran low.
                    tower.attack(closestHostile);
                } else {
                    // Holding fire: mend the wall the enemy is breaking (fireRepair).
                    const wall = fireRepair(tower, thisRoom);
                    if (wall) tower.repair(wall);
                }
            }
        } else if (tower.energy >= 10 && oneShotTarget(thisRoom, roomIntel)) {
            // Not under attack (scouts, unarmed hoppers): every tower fires on one that a single volley
            // kills, border tiles included. E32N45's 1-MOVE border hopper was never shot.
            tower.attack(oneShotTarget(thisRoom, roomIntel));
        } else if ((tower.energy > (tower.energyCapacity * 0.5)) && (Game.time % checkDelay == 0)) {
            // All towers see the same tick snapshot; choose this target once.
            const intel = roomIntel || {};
            if (!Object.prototype.hasOwnProperty.call(intel, 'criticalRoad')) {
                intel.criticalRoad = leastHits(runtimeCache.find(tower.room, FIND_STRUCTURES, {
                    // Planned roads only: unused roads are left to decay.
                    filter: structure => structure.structureType == STRUCTURE_ROAD && structure.hits < structure.hitsMax / 2 &&
                        roads.isPriority(structure.pos.roomName, structure.pos.x, structure.pos.y) &&
                        // Not the ones out where attackers keep breaking them (system.safeMode.buildHeld).
                        !require('system.safeMode').buildHeld(tower.room, structure.pos, STRUCTURE_ROAD)
                })) || null;
            }
            if (intel.criticalRoad) {
                if (worthRepair(tower, intel.criticalRoad)) tower.repair(intel.criticalRoad);
            } else if (Memory.repairTarget[tower.room.name]) {
                let decayingRampart = Game.getObjectById(Memory.repairTarget[tower.room.name]);
                const guards = require('system.guardSquads');
                // Young rooms keep their rampart shell at its cap (system.guardSquads.rampartCap).
                // (But for one that is to hold a nuke: defense.nukes.)
                const cap = require('defense.nukes').wanted(tower.room, decayingRampart) ? Infinity : guards.rampartCap(tower.room);
                const siegeRampart = cap !== Infinity && decayingRampart && decayingRampart.structureType === STRUCTURE_RAMPART;
                const siegeCap = siegeRampart ? cap : Infinity;
                if (decayingRampart && decayingRampart.hits != decayingRampart.hitsMax && decayingRampart.hits < siegeCap) {
                    if (!siegeRampart || guards.protectedRampart(tower.room, decayingRampart)) {
                        if (worthRepair(tower, decayingRampart)) tower.repair(decayingRampart);
                    }
                    else Memory.repairTarget[tower.room.name] = "";
                } else {
                    //Bad target, let main handle reassignment
                    Memory.repairTarget[tower.room.name] = undefined;
                }
            }
        } else {
            //Check for damaged creeps & repair
            let didHeal = false;
            if (Game.flags[thisRoom.name + "RoomOperator"]) {
                const powerCreep = tower.pos.findClosestByRange(FIND_MY_POWER_CREEPS);
                if (powerCreep && powerCreep.hits < powerCreep.hitsMax) {
                    tower.heal(powerCreep);
                    didHeal = true;
                }
            }
            let topInjured = roomIntel && roomIntel.mostInjuredCreep ? roomIntel.mostInjuredCreep : undefined;
            if (!topInjured || (topInjured.hits >= topInjured.hitsMax)) {
                let allCreeps = runtimeCache.current().roomCreeps[thisRoom.name];
                if (allCreeps && allCreeps.length) {
                    for (let i = 0; i < allCreeps.length; i++) {
                        if (!topInjured || (allCreeps[i].hitsMax - allCreeps[i].hits) > (topInjured.hitsMax - topInjured.hits)) {
                            topInjured = allCreeps[i];
                        }
                    }
                }
            }
            if (topInjured && !didHeal) {
                if (topInjured.hits < topInjured.hitsMax) {
                    tower.heal(topInjured);
                    didHeal = true;
                }
            }
        }

        noteEnergy(tower);
        //Enable to see tower coverage
        //thisRoom.visual.rect(thisTower.pos.x - 15, thisTower.pos.y - 15, 30, 30, {fill: '#ff0019', opacity: 0.2});
        //wew
    }
};

function repairCompare(a, b) {
    if (a.hits < b.hits)
        return -1;
    if (a.hits > b.hits)
        return 1;
    return 0;
}

function healCompare(a, b) {
    let aDiff = a.hitsMax - a.hits;
    let bDiff = b.hitsMax - b.hits;
    if (aDiff < bDiff)
        return 1;
    if (aDiff > bDiff)
        return -1;
    return 0;
}

// True for boosted player creeps. (The old version returned from inside forEach: always false.)
const HEAL_CRITICAL = 0.4;

// Towers fire beside the defenders when together they out-damage the enemy's healing, but that sum
// counts only the defenders' working parts. A defender with RANGED_ATTACK or ATTACK parts shot off
// adds nothing for them, and the towers healed it only below HEAL_CRITICAL while they had a target:
// it stood there crippled while the towers fired short of the heal. Now, in a fight (a defender
// within 3 of a hostile, in position) where the towers' target isn't a kill this volley (killNow),
// they heal such a defender first: each heal brings parts back that add their damage every tick
// after. The one with the most damage parts down first, then the most hits missing. Heals already
// given this tick are counted, so the towers spread over defenders rather than overheal one.
// Returns the defender to heal, or null.
let mendPlan = { t: -1, given: Object.create(null) };
function towerHeal(range) {
    const r = Math.min(Math.max(range, TOWER_OPTIMAL_RANGE), TOWER_FALLOFF_RANGE);
    return TOWER_POWER_HEAL * (1 - TOWER_FALLOFF * (r - TOWER_OPTIMAL_RANGE) / (TOWER_FALLOFF_RANGE - TOWER_OPTIMAL_RANGE));
}
function deadDamageParts(creep) {
    return (creep.body || []).filter(p => p.hits <= 0 && (p.type === RANGED_ATTACK || p.type === ATTACK)).length;
}
function mendTarget(room, defenders, target, tower) {
    if (!defenders || !defenders.length) return null;
    if (target && killNow(target, room)) return null;
    if (mendPlan.t !== Game.time) mendPlan = { t: Game.time, given: Object.create(null) };
    const white = Memory.whiteList || [];
    const hostiles = runtimeCache.find(room, FIND_HOSTILE_CREEPS).filter(h => !(h.owner && white.includes(h.owner.username)));
    if (!hostiles.length) return null;
    let best = null, bestDead = 0, bestMissing = 0;
    for (const d of defenders) {
        const missing = d.hitsMax - d.hits - (mendPlan.given[d.id] || 0);
        if (missing <= 0) continue;
        const dead = deadDamageParts(d);
        if (!dead || !hostiles.some(h => d.pos.inRangeTo(h, 3))) continue;
        if (dead > bestDead || (dead === bestDead && missing > bestMissing)) {
            best = d; bestDead = dead; bestMissing = missing;
        }
    }
    if (best) mendPlan.given[best.id] = (mendPlan.given[best.id] || 0) + towerHeal(tower.pos.getRangeTo(best));
    return best;
}

// A tower's repair at a range against its best (800 at TOWER_OPTIMAL_RANGE or less, a quarter from
// TOWER_FALLOFF_RANGE): the same 10 energy buys a quarter of the hits from far off.
function repairEfficiency(tower, target) {
    const range = tower.pos.getRangeTo(target);
    const near = typeof TOWER_OPTIMAL_RANGE !== 'undefined' ? TOWER_OPTIMAL_RANGE : 5;
    const far = typeof TOWER_FALLOFF_RANGE !== 'undefined' ? TOWER_FALLOFF_RANGE : 20;
    const falloff = typeof TOWER_FALLOFF !== 'undefined' ? TOWER_FALLOFF : 0.75;
    if (range <= near) return 1;
    if (range >= far) return 1 - falloff;
    return 1 - falloff * (range - near) / (far - near);
}
// Worth this tower's 10 energy. Roads always: towers are the only ones that repair them (the
// weakest planned road first, criticalRoad), so a far road skipped would decay, and hold every road
// behind it back. Ramparts and walls, which repairers also keep (100 hits an energy, a far tower
// 20): at REPAIR_MIN_EFFICIENCY or better, or under CRITICAL_BARRIER hits.
const REPAIR_MIN_EFFICIENCY = 0.5;
const CRITICAL_BARRIER = 10000;
function worthRepair(tower, target) {
    if (target.structureType === STRUCTURE_ROAD) return true;
    if (repairEfficiency(tower, target) >= REPAIR_MIN_EFFICIENCY) return true;
    return target.hits < CRITICAL_BARRIER;
}

// Under attack the towers never repaired: holding fire (no target worth a shot, the Harabi hold, joint fire
// suspended) they stood idle at full energy while a quad wore a rampart down. Now a tower holding fire mends
// the barrier under fire that falls soonest (combat.intel.barriersUnderFire), when it is within FIRE_URGENT
// ticks of breaking, or FIRE_ALONE with no repairer in the room. Only at REPAIR_MIN_EFFICIENCY or better
// (a repairer does 100 hits an energy, a tower 80 within 5 tiles), and never below FIRE_RESERVE energy:
// the burst comes first. Returns the structure to repair, or null.
const FIRE_RESERVE = 500;
const FIRE_URGENT = 300;
const FIRE_ALONE = 1500;
function fireRepair(tower, room) {
    if ((tower.store ? tower.store[RESOURCE_ENERGY] || 0 : tower.energy || 0) < FIRE_RESERVE) return null;
    const list = require('combat.intel').barriersUnderFire(room);
    if (!list.length) return null;
    const creeps = (runtimeCache.current().roomCreeps || {})[room.name] || [];
    const alone = !creeps.some(c => c.memory && typeof c.memory.priority === 'string' && c.memory.priority.indexOf('repair') === 0);
    for (const b of list) {
        if (repairEfficiency(tower, b.structure) < REPAIR_MIN_EFFICIENCY) continue;
        return b.ttb < FIRE_URGENT || (alone && b.ttb < FIRE_ALONE) ? b.structure : null;
    }
    return null;
}

// Ticks between tower repairs from the room's spare energy (system.energyFlow.budget): the towers
// that repair the room's target well (worthRepair's efficiency) spend REPAIR_BUDGET_SHARE of the
// budget (REPAIR_BUDGET_SHARE_YOUNG without a storage) scaled by how well they do it, each repair
// TOWER_ENERGY_COST: close towers repair often, far ones seldom. 250 (the old no-storage pace)
// with no budget to spare or no tower near enough.
const REPAIR_BUDGET_SHARE = 0.5;
const REPAIR_BUDGET_SHARE_YOUNG = 0.25;
const REPAIR_DELAY_MAX = 250;
// Ticks between tower repairs in a room (towers repair when Game.time % delay is 0). Computed once
// per room per tick: every tower used to work it out again, budget and all.
const delayCache = { t: -1, rooms: Object.create(null) };
function repairDelay(thisRoom, roomIntel) {
    if (delayCache.t !== Game.time) { delayCache.t = Game.time; delayCache.rooms = Object.create(null); }
    if (delayCache.rooms[thisRoom.name] !== undefined) return delayCache.rooms[thisRoom.name];
    var checkDelay;
    if (thisRoom.storage) {
        if (thisRoom.storage.store[RESOURCE_ENERGY] >= 425000) {
            checkDelay = 10;
        } else if (thisRoom.storage.store[RESOURCE_ENERGY] >= 225000) {
            checkDelay = 20;
        } else if (thisRoom.storage.store[RESOURCE_ENERGY] < 100000) {
            checkDelay = 50;
        } else if (thisRoom.storage.store[RESOURCE_ENERGY] < 225000) {
            checkDelay = 35;
        }
    } else {
        checkDelay = 250;
    }
    // A room still developing (below RCL8) repairs more often when its economy has room for it:
    // towers may spend REPAIR_BUDGET_SHARE of its spare energy a tick (system.energyFlow.budget;
    // a quarter without a storage, where building needs it), each repair 10 energy. Never slower
    // than the storage tiers above, never more than once a tick.
    if (thisRoom.controller && thisRoom.controller.level < 8) {
        checkDelay = Math.min(checkDelay, budgetRepairDelay(thisRoom, roomIntel));
    }
    if (maintenance.inMaintenance(thisRoom.name)) {
        checkDelay = 100; // ramparts are already above the nuke threshold; roads decay slowly
    }
    if (require('defense.nukes').behind(thisRoom)) checkDelay = Math.min(checkDelay, 2);   // repairers alone won't be ready in time
    return (delayCache.rooms[thisRoom.name] = checkDelay);
}

// Keeps Memory.towerNeedEnergy (what suppliers fill) in step with the tower's energy.
function noteEnergy(tower, name = tower.room.name) {
    if (!Memory.towerNeedEnergy[name]) Memory.towerNeedEnergy[name] = [];
    const list = Memory.towerNeedEnergy[name];
    const at = list.indexOf(tower.id);
    if (tower.energy <= tower.energyCapacity - 150) {
        if (at === -1) list.push(tower.id);
    } else if (at > -1) {
        list.splice(at, 1);
    }
}

function budgetRepairDelay(room, roomIntel) {
    const budget = require('system.energyFlow').budget(room);
    if (budget === null || !(budget > 0)) return REPAIR_DELAY_MAX;
    const towers = (roomIntel && roomIntel.allTowers && roomIntel.allTowers.length ? roomIntel.allTowers :
        runtimeCache.find(room, FIND_MY_STRUCTURES, { filter: { structureType: STRUCTURE_TOWER } })).filter(t => t.my !== false);
    const target = Memory.repairTarget && Memory.repairTarget[room.name] && Game.getObjectById(Memory.repairTarget[room.name]);
    const effs = target ? towers.map(t => repairEfficiency(t, target)).filter(e => e >= REPAIR_MIN_EFFICIENCY) : towers.map(() => 1);
    if (!effs.length) return REPAIR_DELAY_MAX;
    const efficiency = effs.reduce((a, b) => a + b, 0) / effs.length;
    const cost = typeof TOWER_ENERGY_COST !== 'undefined' ? TOWER_ENERGY_COST : 10;
    const share = room.storage ? REPAIR_BUDGET_SHARE : REPAIR_BUDGET_SHARE_YOUNG;
    return Math.max(1, Math.min(REPAIR_DELAY_MAX, Math.ceil(effs.length * cost / (budget * share * efficiency))));
}

// How many ticks of `raw` damage a tick kill it, healed by `heal` a tick (HEAL_SLACK over: more healers step up to one
// under fire); Infinity past KILL_WITHIN. Played out tick by tick: with its TOUGH gone it falls faster than it does at first.
const KILL_WITHIN = 10;
const KILL_SURE = 3;
const HEAL_SLACK = 1.1;
function killTicks(hostile, raw, heal) {
    const staffing = require('defense.staffing'), max = hostile.hitsMax || hostile.hits;
    const body = (hostile.body || []).map(p => ({ type: p.type, boost: p.boost, hits: p.hits }));
    let hits = hostile.hits;
    for (let t = 1; t <= KILL_WITHIN; t++) {
        const lost = staffing.effectiveDamage({ body }, raw) - heal * HEAL_SLACK;
        if (lost <= 0) return Infinity;
        hits = Math.min(max, hits - lost);
        if (hits <= 0) return t;
        for (let i = body.length - 1, left = hits; i >= 0; i--) { body[i].hits = Math.max(0, Math.min(100, left)); left -= 100; }
    }
    return Infinity;
}

// JOINT_FIRE: towers joining defenders on a creep they don't kill together, and any fire that was to kill but doesn't, is a
// test. It goes on only while it shows: a creep shot at dies, falls to a new low (PROBE_WEAR of its hits under its last) or backs
// off from the towers. PROBE_TICKS of shots without any of that, whichever creeps they went to, and the towers hold fire for
// SUSPEND_TICKS, twice as long each time in a row (to SUSPEND_MAX), but for a kill within KILL_SURE ticks or REENGAGE more damage
// against the healing than then. It used to count any hostile in the room moving as an effect: with twenty of Atanner's about
// there always was one, and shardX W1N9's towers spent 90,000 energy (9,042 of 11,061 shots, 9833000-9837500, 2026-12-30) on
// creeps healed back to full every tick. All but a few of the 49 they killed died within 6 ticks of the first shot that hurt.
// Heap: room -> { last: { id, hits, d }, low: { id: hits }, vain: ticks, n: times held, until, ratio, t }.
const PROBE_TICKS = 3;
const SUSPEND_TICKS = 50;
const SUSPEND_MAX = 400;
const PROBE_WEAR = 0.05;
const REENGAGE = 1.25;
const FIRE_FORGET = 500;
const JOINT_ENERGY = 50000;       // stored under this, only kills are fired for
const fires = Object.create(null);
function jointFireWorth(room) {
    const stored = s => (s && s.store && s.store[RESOURCE_ENERGY]) || 0;
    return !(room.controller && room.controller.level >= 8 && room.storage) || stored(room.storage) + stored(room.terminal) >= JOINT_ENERGY;
}
function fireAllowed(roomName, kill, ratio) {
    const f = fires[roomName];
    return !f || !f.until || Game.time >= f.until || kill <= KILL_SURE || ratio >= f.ratio * REENGAGE;
}
// Once a tick, with what the towers fire on now (or nothing).
function noteFire(room, target, kill, ratio) {
    let f = fires[room.name];
    if (f && Game.time - f.t > FIRE_FORGET) f = fires[room.name] = undefined;
    const away = c => {
        const towers = runtimeCache.find(room, FIND_MY_STRUCTURES, { filter: { structureType: STRUCTURE_TOWER } });
        return towers.length ? Math.min(...towers.map(t => t.pos.getRangeTo(c))) : 0;
    };
    if (f && f.last) {
        const was = f.last, now = Game.getObjectById(was.id);
        const gone = !now || !now.pos || now.pos.roomName !== room.name;
        if (gone ? was.hits < was.max / 2 : now.hits <= f.low[was.id] - was.max * PROBE_WEAR || away(now) > was.d) {
            f.vain = 0;
            if (gone) f.n = 0;
        }
        if (!gone) f.low[was.id] = Math.min(f.low[was.id], now.hits);
        f.last = null;
    }
    if (!target) return;
    if (!f) f = fires[room.name] = { low: {}, vain: 0, n: 0 };
    if (f.until && Game.time >= f.until) { f.until = 0; f.vain = 0; f.low = {}; }
    if (!(target.id in f.low)) f.low[target.id] = target.hits;
    f.last = { id: target.id, hits: target.hits, max: target.hitsMax || target.hits, d: away(target) };
    f.t = Game.time;
    if (++f.vain > PROBE_TICKS) {
        f.until = Game.time + Math.min(SUSPEND_MAX, SUSPEND_TICKS * Math.pow(2, f.n++));
        f.ratio = ratio;
        f.vain = 0;
        f.low = {};
    }
}

function determineCreepThreat(eCreep, totalHostiles) {
    if (!eCreep.body) return false; // power creeps
    if ((eCreep.owner.username == 'Invader' || eCreep.name.indexOf('Drainer') >= 0) || (eCreep.hitsMax <= 1000 && totalHostiles <= 1)) {
        return false;
    }
    return eCreep.body.some(thisPart => thisPart.boost);
}

// Tower-drain bait: within 2 tiles of an exit (it steps out to heal before dying) and not
// killable within 2 ticks. Shooting it only spends energy. Creeps damaging structures are
// always worth shooting. Nor is it bait with nothing to heal it across the border (defense.hopper:
// our vision or the observer there) while a visit costs it more than a tick out heals back: shard2
// E12N15's 21-HEAL hopper (252 a tick) lost ~2,100 a visit and was never shot.
function isDrainBait(hostile, netDamage, room) {
    if (defenseWatch.edgeDistance(hostile.pos) > 2) return false;
    if (netDamage * 2 >= hostile.hits) return false;
    if (room && hopper.fireAt(room, hostile, netDamage)) return false;
    return !defenseWatch.isSieging(hostile);
}

// Our towers' damage this tick against a hostile, net of the healing it can get (its own HEAL, its
// neighbours' within 3) and through boosted TOUGH: at least its hits, and one volley of every tower
// kills it. Cached per creep per tick.
let killCache = { t: -1, ids: Object.create(null) };
function killNow(hostile, room) {
    if (killCache.t !== Game.time) killCache = { t: Game.time, ids: Object.create(null) };
    if (killCache.ids[hostile.id] !== undefined) return killCache.ids[hostile.id];
    const staffing = require('defense.staffing');
    let damage = 0;
    for (const t of runtimeCache.find(room, FIND_MY_STRUCTURES, { filter: { structureType: STRUCTURE_TOWER } })) {
        if ((t.store ? t.store[RESOURCE_ENERGY] || 0 : t.energy || 0) < 10 || !runtimeCache.active(t)) continue;
        damage += staffing.towerDamage(t.pos.getRangeTo(hostile));
    }
    damage = staffing.effectiveDamage(hostile, damage);
    const healOf = (creep, adjacent) => (creep.body || []).reduce((n, p) => {
        if (p.type !== HEAL || p.hits <= 0) return n;
        const table = typeof BOOSTS !== 'undefined' && BOOSTS.heal;
        const boost = p.boost && table && table[p.boost] ? table[p.boost][adjacent ? 'heal' : 'rangedHeal'] : 1;
        return n + (adjacent ? HEAL_POWER : RANGED_HEAL_POWER) * boost;
    }, 0);
    // In safe mode hostiles can only move: no healing counts against the volley.
    const safe = !!(room.controller && room.controller.safeMode);
    let heal = safe ? 0 : healOf(hostile, true);
    for (const other of safe ? [] : runtimeCache.find(room, FIND_HOSTILE_CREEPS)) {
        if (other.id === hostile.id) continue;
        const r = other.pos.getRangeTo(hostile);
        if (r <= 3) heal += healOf(other, r <= 1);
    }
    return (killCache.ids[hostile.id] = damage - heal >= hostile.hits);
}

// A hostile one volley kills, not whitelisted, in a room not under attack; or null. Per room per tick.
let oneShotCache = { t: -1, rooms: Object.create(null) };
function oneShotTarget(room, roomIntel) {
    if (oneShotCache.t !== Game.time) oneShotCache = { t: Game.time, rooms: Object.create(null) };
    if (oneShotCache.rooms[room.name] !== undefined) return oneShotCache.rooms[room.name];
    const hostiles = (roomIntel && roomIntel.hostiles) || runtimeCache.find(room, FIND_HOSTILE_CREEPS, {
        filter: c => !Memory.whiteList.includes(c.owner.username)
    });
    const target = hostiles.find(c => killNow(c, room)) || null;
    return (oneShotCache.rooms[room.name] = target);
}

function isBorderPos(pos) {
    return pos && (pos.x === 0 || pos.x === 49 || pos.y === 0 || pos.y === 49);
}

tower_Operate.isDrainBait = isDrainBait; // exposed for tests
tower_Operate.killNow = killNow;
tower_Operate.mendTarget = mendTarget;
tower_Operate.budgetRepairDelay = budgetRepairDelay;
tower_Operate.repairDelay = repairDelay;
tower_Operate.noteEnergy = noteEnergy;
tower_Operate.worthRepair = worthRepair;
tower_Operate.repairEfficiency = repairEfficiency;
tower_Operate.oneShotTarget = oneShotTarget;
tower_Operate.fireRepair = fireRepair;
tower_Operate.PROBE_TICKS = PROBE_TICKS;
tower_Operate.killTicks = killTicks;
module.exports = tower_Operate;
