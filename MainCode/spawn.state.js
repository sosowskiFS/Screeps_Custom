const runtimeCache = require('runtime.cache');
const { slimCreep } = require('runtime.memoryCleanup');
// spawn.state — Screeps tick subsystem.

// Creep names are public. The spawn modules name creeps '<role>_<spawn>_<tick>', which tells an
// opponent what every creep is for and where it came from. Every real spawn order gets an opaque
// random name instead (the role lives in creep memory, which only we can read). Unique against
// living creeps, leftover creep memory and names already ordered this tick.
const NAME_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789';
const NAME_LENGTH = 8;

function opaqueName() {
    const ordered = new Set(runtimeCache.pendingCreeps().map(c => c.name));
    for (;;) {
        let name = '';
        for (let i = 0; i < NAME_LENGTH; i++) name += NAME_CHARS[Math.floor(Math.random() * NAME_CHARS.length)];
        if (!Game.creeps[name] && !(Memory.creeps && Memory.creeps[name]) && !ordered.has(name)) return name;
    }
}

// The way from a spawn onto the room's Supply tile is the tower supplier's alone
// (spawn.BuildCreeps5.supplierDirections). Every spawn order and every later change of a spawning
// creep's directions goes through here, whichever module issued it, so nothing else is ever let out
// onto that tile: once the core is closed a creep there can never leave (shard2 E32N39's far miners,
// shardX E19N44's whole economy at RCL8). The supplier itself, at the spawn beside the tile, goes
// straight onto it while the tile is usable. requested: the directions asked for (undefined = the
// game's choice of all 8). Returns the directions to use (undefined = leave it to the game).
const SUPPLIER_ROLE = /^supplier/;
function directionsFor(spawn, memory, requested) {
    if (!spawn || !spawn.room || !spawn.pos || typeof spawn.pos.isNearTo !== 'function') return requested;
    const flag = Game.flags && Game.flags[spawn.room.name + 'Supply'];
    if (!flag || !flag.pos.isNearTo(spawn)) return requested;   // nothing of the core to keep clear here
    const { buildDirections, supplierDirection } = require('spawn.BuildCreeps5').supplierDirections(spawn.room, spawn);
    const onto = spawn.pos.getDirectionTo(flag);
    if (SUPPLIER_ROLE.test((memory && memory.priority) || '')) {
        if (supplierDirection.length === 1 && supplierDirection[0] === onto) return [onto];
        return requested;
    }
    const kept = (requested && requested.length ? requested : buildDirections).filter(d => d !== onto);
    return kept.length ? kept : buildDirections;
}

// A spawn's own default (no creep memory): every way but onto the Supply tile, or undefined.
function defaultDirections(spawn) {
    return directionsFor(spawn, undefined, undefined);
}

// Record every successful spawn order in this tick's census (runtime.cache notePending), whichever
// module issued it, so a second spawn in the same room cannot order a duplicate, and give the
// creep an opaque name (opaqueName). Installed once per global. Dry runs keep the given name.
// Directions: directionsFor, for spawnCreep and for Spawning.setDirections.
function trackSpawnOrders() {
    if (typeof StructureSpawn === 'undefined' || !StructureSpawn.prototype.spawnCreep) return;
    const proto = StructureSpawn.prototype;
    if (proto.spawnCreep.tracksPending) return;
    const original = proto.spawnCreep;
    const tracked = function (body, name, opts) {
        if (!(opts && opts.dryRun)) {
            // Only the tower supplier onto the Supply tile (directionsFor), with directions given or not.
            const asked = opts && opts.directions;
            const dirs = directionsFor(this, opts && opts.memory, asked);
            if (dirs !== asked) opts = Object.assign({}, opts, { directions: dirs });
            name = opaqueName();
            // Only what the role reads goes into memory (runtime.memoryCleanup.slimCreep).
            if (opts && opts.memory) {
                if (opts.memory.guardSquad) opts.memory.guardSpawnName = name;
                slimCreep(opts.memory);
            }
        }
        const result = original.call(this, body, name, opts);
        if (result === OK && !(opts && opts.dryRun)) {
            runtimeCache.notePending(this, name, (opts && opts.memory) || {});
        }
        return result;
    };
    tracked.tracksPending = true;
    proto.spawnCreep = tracked;

    // A spawning creep's directions changed later (base.builder.unstickSpawns frees one it cannot let out).
    const Spawning = StructureSpawn.Spawning || (typeof global !== 'undefined' && global.Spawning);
    if (Spawning && Spawning.prototype && typeof Spawning.prototype.setDirections === 'function' && !Spawning.prototype.setDirections.keepsSupply) {
        const setDirections = Spawning.prototype.setDirections;
        const keeping = function (directions) {
            const creep = Game.creeps && Game.creeps[this.name];
            const dirs = directionsFor(this.spawn, creep && creep.memory, directions);
            return setDirections.call(this, dirs || directions);
        };
        keeping.keepsSupply = true;
        Spawning.prototype.setDirections = keeping;
    }
}
trackSpawnOrders();


function initializeSpawnTracking() {
    if (!Memory.isSpawning || typeof Memory.isSpawning !== 'object' || Array.isArray(Memory.isSpawning)) {
        Memory.isSpawning = {};
    }
}

function setSpawnStatus(spawn, isSpawning) {
    initializeSpawnTracking();
    const roomName = spawn.room.name;
    if (!Memory.isSpawning[roomName]) {
        Memory.isSpawning[roomName] = {};
    }
    Memory.isSpawning[roomName][spawn.id] = isSpawning;
}

function isSpawnBusy(spawn) {
    // Check if spawn is actually spawning or marked as busy in memory
    if (spawn.spawning) return true;

    initializeSpawnTracking();
    const roomName = spawn.room.name;
    return Memory.isSpawning[roomName] && Memory.isSpawning[roomName][spawn.id];
}

function isAnySpawnBusyInRoom(roomName) {
    initializeSpawnTracking();
    if (!Memory.isSpawning[roomName]) return false;
    return Object.values(Memory.isSpawning[roomName]).some(busy => busy);
}

function getAvailableSpawnsInRoom(roomName) {
    const room = Game.rooms[roomName];
    if (!room) return [];

    const spawns = runtimeCache.find(room, FIND_MY_SPAWNS);
    return spawns.filter(spawn => spawn.isActive() && !spawn.spawning && !isSpawnBusy(spawn));
}

function cleanupSpawnTracking() {
    // Initialize spawn tracking if needed
    initializeSpawnTracking();

    // Clean up spawn tracking for dead spawns and rooms we no longer control
    for (const roomName in Memory.isSpawning) {
        const room = Game.rooms[roomName];
        if (!room || !room.controller || !room.controller.my) {
            delete Memory.isSpawning[roomName];
            continue;
        }

        for (const spawnId in Memory.isSpawning[roomName]) {
            const spawn = Game.getObjectById(spawnId);
            if (!spawn) {
                // Spawn no longer exists
                delete Memory.isSpawning[roomName][spawnId];
            } else if (!spawn.spawning && Memory.isSpawning[roomName][spawnId]) {
                // Spawn is no longer actually spawning, clear the memory flag
                delete Memory.isSpawning[roomName][spawnId];
            }
        }

        // Remove empty room entries
        if (Object.keys(Memory.isSpawning[roomName]).length === 0) {
            delete Memory.isSpawning[roomName];
        }
    }
}

function handleSpawnEnergyTracking(thisRoom) {
    //build routines that perform on the same tick assume the same energy level even after the first spawn used the energy
    //Set energy level into memory per room, wipe memory when done with tick.
    //Have build rountines check memory to get the current room energy level after builds
    var energyIndex = Memory.CurrentRoomEnergy.indexOf(thisRoom.name);
    if (energyIndex < 0) {
        Memory.CurrentRoomEnergy.push(thisRoom.name);
        Memory.CurrentRoomEnergy.push(thisRoom.energyAvailable);
    }
}

function getEnergyIndex(thisRoom) {
    var energyIndex = Memory.CurrentRoomEnergy.indexOf(thisRoom.name);
    if (energyIndex < 0) {
        Memory.CurrentRoomEnergy.push(thisRoom.name);
        Memory.CurrentRoomEnergy.push(thisRoom.energyAvailable);
        energyIndex = Memory.CurrentRoomEnergy.indexOf(thisRoom.name) + 1;
    } else {
        energyIndex++;
    }
    return energyIndex;
}

global.setSpawnBusy = spawn => setSpawnStatus(spawn, true);
global.isSpawnBusy = isSpawnBusy;

module.exports = { directionsFor, defaultDirections, opaqueName, initializeSpawnTracking, setSpawnStatus, isSpawnBusy, isAnySpawnBusyInRoom, getAvailableSpawnsInRoom, cleanupSpawnTracking, handleSpawnEnergyTracking, getEnergyIndex };
