const runtimeCache = require('runtime.cache');
const defenseWatch = require('defense.watch');
// system.defense — Screeps tick subsystem.
const tower_Operate = require('tower.Operate');
const roomCpu = require('runtime.roomCpu');

// Rooms come off Memory.roomsUnderAttack (and roomsPrepSalvager) only through their own towers
// (handleHostileDetection), so a room lost while listed stayed listed for good: shardX's list held a
// dozen rooms no longer ours, which held back pixels and more. Every tick: ours (visible, controller
// ours) or off the lists.
// A room of ours without a tower is never looked at by handleHostileDetection either (shardX's RCL2
// decoys stayed listed): it stays listed only while an attacker is in it.
function pruneAttackLists() {
    const ours = name => {
        const r = Game.rooms[name];
        if (!r || !r.controller || !r.controller.my) return false;
        if (runtimeCache.find(r, FIND_MY_STRUCTURES, { filter: { structureType: STRUCTURE_TOWER } }).length) return true;
        return runtimeCache.find(r, FIND_HOSTILE_CREEPS).some(c => !(Memory.whiteList || []).includes(c.owner && c.owner.username) && attacker(c));
    };
    if (Memory.roomsUnderAttack && Memory.roomsUnderAttack.some(n => !ours(n))) Memory.roomsUnderAttack = Memory.roomsUnderAttack.filter(ours);
    if (Memory.roomsPrepSalvager && Memory.roomsPrepSalvager.some(n => !ours(n))) Memory.roomsPrepSalvager = Memory.roomsPrepSalvager.filter(ours);
}

// A hostile that can hurt us: live ATTACK, RANGED_ATTACK or WORK parts. A 1-MOVE scout hopping on
// E32N45's border kept the room "under attack" (and its pixels back); scouts, claimers-only and
// healers alone no longer do (towers still shoot them when one volley kills: tower.Operate).
function armedHostile(creep) {
    return (creep.body || []).some(p => p.hits > 0 && (p.type === ATTACK || p.type === RANGED_ATTACK || p.type === WORK));
}

// Who puts a room "under attack": another player's armed creeps. Never NPC invaders: the towers shoot them, always
// (tower.Operate.oneShotTarget), and the room goes on as usual. They used to, with all a siege brings by now: workers kept
// behind the walls, upgraders and remotes stopped, attack orders paused.
const NPC = new Set(['Invader', 'Source Keeper']);
function attacker(creep) {
    return armedHostile(creep) && !NPC.has(creep.owner && creep.owner.username);
}

// Towers by owned room, from the per-tick structure cache. It used to filter every structure of the
// account (Game.structures) every tick to find them.
function ownedTowers() {
    const out = [];
    for (const name in Game.rooms) {
        const room = Game.rooms[name];
        if (!room.controller || !room.controller.my) continue;
        const towers = runtimeCache.find(room, FIND_MY_STRUCTURES, { filter: { structureType: STRUCTURE_TOWER } });
        if (towers.length) out.push({ room, towers });
    }
    return out;
}

// A room with nothing for its towers this tick: no hostile creep or power creep (allies aside), not on
// the attack or salvager lists, nothing of ours hurt, and not the nuke check's tick. Its towers act only
// on their repair ticks (tower.Operate.repairDelay), and its defense pass (processTowerRoom) is skipped
// in between: on shard2 that was ~150 towers and 25 room passes a tick, ~10 CPU, nearly all of it in
// rooms with nothing to do. The energy list suppliers read is still kept up every tick.
function quietRoom(room) {
    if (Game.time % 500 === 0) return false;
    if ((Memory.roomsUnderAttack || []).includes(room.name) || (Memory.roomsPrepSalvager || []).includes(room.name)) return false;
    const white = Memory.whiteList || [];
    const foe = c => !white.includes(c.owner && c.owner.username);
    if (runtimeCache.find(room, FIND_HOSTILE_CREEPS).some(foe) || runtimeCache.find(room, FIND_HOSTILE_POWER_CREEPS).some(foe)) return false;
    if (runtimeCache.find(room, FIND_MY_CREEPS).some(c => c.hits < c.hitsMax)) return false;
    if (typeof FIND_MY_POWER_CREEPS !== 'undefined' && runtimeCache.find(room, FIND_MY_POWER_CREEPS).some(c => c.hits < c.hitsMax)) return false;
    return true;
}

// Rooms whose towers may have used energy since their list of towers to fill was last kept (heap): in a quiet room they do
// nothing, so with that list empty and nothing done last time there is nothing to note.
const settled = Object.create(null);

function handleTowersAndRooms() {
    require('runtime.profile').measure('def.lists', pruneAttackLists);
    // Tower targeting, healing, repair and room threat handling are charged to the tower's room.
    const cpu = roomCpu.timer(), profile = require('runtime.profile');
    let y = 0;
    for (const { room, towers } of ownedTowers()) {
        const roomName = room.name, first = y;
        y += towers.length;
        if (quietDecoy(room)) continue;
        if (profile.measure('def.quiet', () => quietRoom(room)) && Game.time % tower_Operate.repairDelay(room, null) !== 0) {
            const list = Memory.towerNeedEnergy[roomName];
            if (!settled[roomName] || !list || list.length) {
                for (const tower of towers) tower_Operate.noteEnergy(tower, roomName);
                settled[roomName] = true;
            }
            cpu.lap(roomName);
            continue;
        }
        settled[roomName] = false;
        const intel = profile.measure('room.towerIntel', () => processTowerRoom(towers[0]));
        towers.forEach((tower, i) => profile.measure('room.towers', () => tower_Operate.run(tower, Memory.attackDuration, first + i, intel)));
        cpu.lap(roomName);
    }
}

// A shardX decoy (system.bait) with nothing for its towers: no hostile creep or power creep, not on the attack
// lists, no creep of ours hurt. Its towers do nothing that tick, and no defense pass runs for it. A decoy has no
// roads or ramparts for them to repair, and its creep keeps its controller walls (creep.xBait). About 45 such
// rooms ran the whole defense pass and every tower's logic every tick.
function quietDecoy(room) {
    if (!require('system.bait').isBait(room.name)) return false;
    if ((Memory.roomsUnderAttack || []).includes(room.name) || (Memory.roomsPrepSalvager || []).includes(room.name)) return false;
    const white = Memory.whiteList || [];
    const foe = c => !white.includes(c.owner && c.owner.username);
    if (runtimeCache.find(room, FIND_HOSTILE_CREEPS).some(foe) || runtimeCache.find(room, FIND_HOSTILE_POWER_CREEPS).some(foe)) return false;
    return !runtimeCache.find(room, FIND_MY_CREEPS).some(c => c.hits < c.hitsMax);
}

function processTowerRoom(tower) {
    //Populate the room creeps memory.
    runtimeCache.current().roomCreeps[tower.room.name] = runtimeCache.find(tower.room, FIND_MY_CREEPS);
    const roomCreeps = runtimeCache.current().roomCreeps[tower.room.name];
    let mostInjuredCreep = null;
    let mostMissingHits = 0;
    for (let i = 0; i < roomCreeps.length; i++) {
        const thisCreep = roomCreeps[i];
        const missingHits = thisCreep.hitsMax - thisCreep.hits;
        if (missingHits > mostMissingHits) {
            mostMissingHits = missingHits;
            mostInjuredCreep = thisCreep;
        }
    }
    var RampartDirection = ""
    //Check for hostiles in this room
    let hostiles = runtimeCache.find(tower.room, FIND_HOSTILE_CREEPS, {
        filter: (eCreep) => (!Memory.whiteList.includes(eCreep.owner.username))
    });
    let pHostiles = runtimeCache.find(tower.room, FIND_HOSTILE_POWER_CREEPS, {
        filter: (eCreep) => (!Memory.whiteList.includes(eCreep.owner.username))
    });

    // Under attack (and the drain watch) by players' armed creeps only (attacker); every hostile, NPCs too,
    // still closes the ramparts and is a tower target.
    const armed = hostiles.filter(attacker);
    defenseWatch.update(tower.room, armed.concat(pHostiles));
    // Border hoppers by our ramparts, and what waits to heal them across the border.
    require('defense.hopper').update(tower.room, armed);
    RampartDirection = handleHostileDetection(tower.room, armed, pHostiles);
    handleRampartControl(tower.room, hostiles, pHostiles);
    controlRamparts(RampartDirection, tower);

    const allTowers = runtimeCache.find(tower.room, FIND_STRUCTURES, {
        filter: { structureType: STRUCTURE_TOWER }
    });

    return {
        roomCreeps: roomCreeps,
        mostInjuredCreep: mostInjuredCreep,
        hostiles: hostiles,
        pHostiles: pHostiles,
        allTowers: allTowers
    };
}

function handleHostileDetection(room, hostiles, pHostiles) {
    const roomName = room.name;
    let RampartDirection = "";

    const present = hostiles.length > 0 || pHostiles.length > 0;
    const draining = defenseWatch.isDraining(roomName);
    if (present && Memory.roomsUnderAttack.indexOf(roomName) === -1) {
        Memory.roomsUnderAttack.push(roomName);
        if (hostiles.length && !determineCreepThreat(hostiles[0], hostiles.length) && Memory.roomsPrepSalvager.indexOf(roomName) === -1) {
            Memory.roomsPrepSalvager.push(roomName);
        }
    } else if (!present && Memory.roomsUnderAttack.indexOf(roomName) != -1 && defenseWatch.isQuiet(roomName)) {
        // Only stand down after a quiet period. A creep bouncing on the border used to flip the
        // room in and out of "under attack" (and open/close every rampart) on each bounce.
        var UnderAttackPos = Memory.roomsUnderAttack.indexOf(roomName);
        var salvagerPos = Memory.roomsPrepSalvager.indexOf(roomName);
        var nukes = runtimeCache.find(room, FIND_NUKES);
        if (UnderAttackPos >= 0) {
            Memory.roomsUnderAttack.splice(UnderAttackPos, 1);
            if (!nukes.length) {
                RampartDirection = "Open"
            }
        }
        if (salvagerPos >= 0) {
            Memory.roomsPrepSalvager.splice(salvagerPos, 1);
        }
    }

    if (Memory.roomsUnderAttack.indexOf(roomName) > -1 && !room.controller.safeMode) {
        // A border drainer is not a siege: don't let it push the whole empire into war mode.
        if (hostiles.length && (hostiles[0].owner.username != 'Invader') && !draining) {
            Memory.attackDuration = Memory.attackDuration + 1;
        }
    } else if (Memory.roomsUnderAttack.indexOf(roomName) == -1 && Memory.attackDuration >= 250 && Memory.roomsUnderAttack.length > 0) {
        const eFarGuardFlag = Game.flags[roomName + "eFarGuard"];
        if (!eFarGuardFlag) {
            //if (Game.map.getRoomLinearDistance(roomName, Game.rooms(Memory.roomsUnderAttack[0].name)) <= 5) {
            //Game.rooms[Memory.roomsUnderAttack[0]].createFlag(25, 25, roomName + "eFarGuard");
            //}
        }
    } else if (Memory.roomsUnderAttack.length == 0) {
        Memory.attackDuration = 0;
        const eFarGuardFlag = Game.flags[roomName + "eFarGuard"];
        if (eFarGuardFlag) {
            eFarGuardFlag.remove();
        }
    }

    if (Game.time % 500 == 0) {
        var nukes = runtimeCache.find(room, FIND_NUKES);
        if (nukes.length) {
            RampartDirection = "Closed";
        }
    }

    return RampartDirection;
}

function handleRampartControl(room, hostiles, pHostiles) {
    if (hostiles.length > 0 || pHostiles.length > 0) {
        if (!Memory.ClosedRampartList[room.name]) {
            Memory.ClosedRampartList[room.name] = [];
        }

        let LockedThisTick = [];
        //Assemble list of ramparts that need to be locked
        for (let q = 0; q < hostiles.length; q++) {
            let nearbyRamparts = hostiles[q].pos.findInRange(FIND_MY_STRUCTURES, 4, {
                filter: {
                    structureType: STRUCTURE_RAMPART
                }
            })
            for (let p = 0; p < nearbyRamparts.length; p++) {
                if (nearbyRamparts[p].isPublic) {
                    nearbyRamparts[p].setPublic(false);
                }
                if (Memory.ClosedRampartList[room.name].indexOf(nearbyRamparts[p].id) == -1) {
                    Memory.ClosedRampartList[room.name].push(nearbyRamparts[p].id);
                }
                LockedThisTick.push(nearbyRamparts[p].id);
            }
        }
        for (let t = 0; t < pHostiles.length; t++) {
            let nearbyRamparts = pHostiles[t].pos.findInRange(FIND_MY_STRUCTURES, 4, {
                filter: {
                    structureType: STRUCTURE_RAMPART
                }
            })
            for (let g = 0; g < nearbyRamparts.length; g++) {
                if (nearbyRamparts[g].isPublic) {
                    nearbyRamparts[g].setPublic(false);
                }
                if (Memory.ClosedRampartList[room.name].indexOf(nearbyRamparts[g].id) == -1) {
                    Memory.ClosedRampartList[room.name].push(nearbyRamparts[g].id);
                }
                LockedThisTick.push(nearbyRamparts[g].id);
            }
        }
        //Compare ramparts locked this tick with previously locked ramparts
        for (let z = 0; z < Memory.ClosedRampartList[room.name].length; z++) {
            if (LockedThisTick.indexOf(Memory.ClosedRampartList[room.name][z]) == -1) {
                let thisRampart = Game.getObjectById(Memory.ClosedRampartList[room.name][z]);
                if (thisRampart) {
                    thisRampart.setPublic(true);
                    let tempIndex = Memory.ClosedRampartList[room.name].indexOf(thisRampart.id);
                    Memory.ClosedRampartList[room.name].splice(tempIndex, 1);
                }
            }
        }
    } else if ((Memory.ClosedRampartList[room.name] || []).length && !Memory.roomsUnderAttack.includes(room.name) &&
        !runtimeCache.find(room, FIND_NUKES).length) {
        // Closed for one that never put the room under attack (an invader, a scout), now gone: no stand-down opens them.
        for (const id of Memory.ClosedRampartList[room.name]) {
            const rampart = Game.getObjectById(id);
            if (rampart) rampart.setPublic(true);
        }
        Memory.ClosedRampartList[room.name] = [];
    }
}

function controlRamparts(RampartDirection, thisTower) {
    if (RampartDirection == "Closed") {
        var roomRamparts = runtimeCache.find(thisTower.room, FIND_MY_STRUCTURES, {
            filter: {
                structureType: STRUCTURE_RAMPART
            }
        });
        for (var n = 0; n < roomRamparts.length; n++) {
            if (roomRamparts[n].isPublic) {
                roomRamparts[n].setPublic(false);
            }
        }
        Memory.ClosedRampartList[thisTower.room.name] = [];
    } else if (RampartDirection == "Open") {
        var nukes = runtimeCache.find(thisTower.room, FIND_NUKES);
        if (!nukes.length) {
            var roomRamparts = runtimeCache.find(thisTower.room, FIND_MY_STRUCTURES, {
                filter: {
                    structureType: STRUCTURE_RAMPART
                }
            });
            for (var n = 0; n < roomRamparts.length; n++) {
                if (!roomRamparts[n].isPublic) {
                    roomRamparts[n].setPublic(true);
                }
            }
        }
        Memory.ClosedRampartList[thisTower.room.name] = [];
    }
}

// True for boosted player creeps (towers alone may not hold). The old version returned from
// inside forEach, so it always answered false and boosted attackers were never recognised.
function determineCreepThreat(eCreep, totalHostiles) {
    if ((eCreep.owner.username == 'Invader' || eCreep.name.indexOf('Drainer') >= 0) || (eCreep.hitsMax <= 1000 && totalHostiles <= 1)) {
        return false;
    }
    return eCreep.body.some(thisPart => thisPart.boost);
}

module.exports = { quietDecoy, pruneAttackLists, armedHostile, attacker, handleTowersAndRooms, processTowerRoom, handleHostileDetection, handleRampartControl, controlRamparts, determineCreepThreat };
