const labPlanner = require('system.labs');
const runtimeCache = require('runtime.cache');
const baseBuilder = require('base.builder');
// system.industry — Screeps tick subsystem.


function updateRoomStructureLists(thisRoom) {
    if (!Memory.structureScanTick) Memory.structureScanTick = {};
    Memory.structureScanTick[thisRoom.name] = Game.time;
    const roomName = thisRoom.name;

    // Find and store all structure IDs
    const links = runtimeCache.find(thisRoom, FIND_MY_STRUCTURES, {
        filter: { structureType: STRUCTURE_LINK }
    });

    const sortedLinks = [];
    const controllerLinks = [];
    const storageLinks = [];
    const sourceLinks = [];
    const otherLinks = [];

    Memory.linkList[roomName] = [];
    // The link right beside the storage is the storage link, even when the controller is close too
    // (E29N43, shard3: storage and controller 3 apart; the storage's own link was filed as the
    // controller link, a link 3 away became the "storage link", and the source links never sent).
    const storage = thisRoom.storage;
    const besideStorage = storage ? links.filter(l => l.pos.getRangeTo(storage) <= 1)
        .sort((a, b) => a.pos.getRangeTo(storage) - b.pos.getRangeTo(storage))[0] : null;
    if (besideStorage) storageLinks.push(besideStorage);
    // The controller link: the nearest other link within 4 of the controller.
    const nearController = links.filter(l => l !== besideStorage && l.pos.getRangeTo(thisRoom.controller) <= 4)
        .sort((a, b) => a.pos.getRangeTo(thisRoom.controller) - b.pos.getRangeTo(thisRoom.controller));
    for (let link of links) {
        if (link === besideStorage) continue;
        if (nearController.length && link === nearController[0]) {
            controllerLinks.push(link);
        }
        // No link beside the storage: one within 3 of it (not the controller's)
        else if (!besideStorage && storage && !storageLinks.length && link.pos.getRangeTo(storage) <= 3) {
            storageLinks.push(link);
        }
        // Check if near sources (within 3 range - increased from 2)
        else {
            const nearSources = link.pos.findInRange(FIND_SOURCES, 3);
            if (nearSources.length > 0) {
                sourceLinks.push(link);
            } else {
                // This link doesn't fit standard categories, but include it anyway
                otherLinks.push(link);
            }
        }
    }
    // Links beyond the first two at the sources: kept as other links instead of dropped.
    for (const extra of sourceLinks.slice(2)) otherLinks.push(extra);

     // Add first source link
    if (sourceLinks.length > 0) {
        Memory.linkList[roomName].push(sourceLinks[0].id);
    }

    //Add the controller link
    if (controllerLinks.length > 0) {
        Memory.linkList[roomName].push(controllerLinks[0].id);
    }

    //Add the second source link
    if (sourceLinks.length > 1) {
        Memory.linkList[roomName].push(sourceLinks[1].id);
    }

    //Add the storage link
    if (storageLinks.length > 0) {
        Memory.linkList[roomName].push(storageLinks[0].id);
    }

    //If there's 'other' links, just add em
    for (let link of otherLinks) {
        Memory.linkList[roomName].push(link.id);
    }
    // Link roles (system.links): the two receivers by purpose, every other link a sender.
    if (!Memory.linkRoles) Memory.linkRoles = {};
    Memory.linkRoles[roomName] = require('system.links').classify(links,
        storageLinks.length ? storageLinks[0].id : null, controllerLinks.length ? controllerLinks[0].id : null);

    const labs = runtimeCache.find(thisRoom, FIND_MY_STRUCTURES, {
        filter: { structureType: STRUCTURE_LAB }
    });
    // Planned rooms: 3 that load boosts on demand, then the two reagent labs, then outputs (labWorker
    // and manageLabOperations read roles by index). In plan order only when every lab is a planned
    // one and all 10 stand.
    const labOrder = baseBuilder.labOrder(roomName);
    let planned = false, pair;
    if (labOrder) {
        const rank = new Map(labOrder.map((tile, n) => [tile, n]));
        const key = lab => lab.pos.x * 50 + lab.pos.y;
        if (labs.length === labOrder.length && labs.every(lab => rank.has(key(lab)))) {
            labs.sort((a, b) => rank.get(key(a)) - rank.get(key(b)));
            planned = true;
        }
        const reagents = [labOrder[3], labOrder[4]].map(tile => labs.find(lab => key(lab) === tile));
        if (reagents[0] && reagents[1]) pair = reagents;
    }
    // The reagent pair that reaches the most outputs (system.labLayout.arrange): unplanned rooms'
    // find order had pairs no output could react from.
    Memory.labList[roomName] = require('system.labLayout').arrange(labs, planned, pair).map(lab => lab.id);

    const powerSpawns = runtimeCache.find(thisRoom, FIND_MY_STRUCTURES, {
        filter: { structureType: STRUCTURE_POWER_SPAWN }
    });
    Memory.powerSpawnList[roomName] = powerSpawns.map(ps => ps.id);

    const factories = runtimeCache.find(thisRoom, FIND_MY_STRUCTURES, {
        filter: { structureType: STRUCTURE_FACTORY }
    });
    Memory.factoryList[roomName] = factories.map(factory => factory.id);

    const nukers = runtimeCache.find(thisRoom, FIND_MY_STRUCTURES, {
        filter: { structureType: STRUCTURE_NUKER }
    });
    Memory.nukerList[roomName] = nukers.map(nuker => nuker.id);

    // Update sources and mineral lists
    const sources = runtimeCache.find(thisRoom, FIND_SOURCES);
    if (sources.length > 0) {
        // Sort sources by distance to storage (closest first)
        if (thisRoom.storage) {
            sources.sort((a, b) => {
                const distA = a.pos.getRangeTo(thisRoom.storage);
                const distB = b.pos.getRangeTo(thisRoom.storage);
                return distA - distB;
            });
        }
        Memory.sourceList[roomName] = sources.map(source => source.id);
    }

    const minerals = runtimeCache.find(thisRoom, FIND_MINERALS);
    if (minerals.length > 0) {
        Memory.mineralList[roomName] = [minerals[0].id]; // Store as array for consistency
    }

    const extractors = runtimeCache.find(thisRoom, FIND_MY_STRUCTURES, {
        filter: { structureType: STRUCTURE_EXTRACTOR }
    });
    if (extractors.length > 0) {
        Memory.extractorList[roomName] = extractors[0].id;
    }
}

// Link transfers by role (system.links.runLinks): any sender to whichever receiver has room.
function manageLinkOperations(thisRoom) {
    return require('system.links').runLinks(thisRoom);
}

// Until when every lab that reacts is on cooldown (heap, room -> { until, p: the product }): a T3 reaction leaves 60 ticks and
// more, and the whole check ran every tick (shard2: 7.6 CPU). LAB_LOOK ticks at most, so a lab joining them waits no longer.
const LAB_LOOK = 10;
const cooling = Object.create(null);
function manageLabOperations(thisRoom) {
    const roomName = thisRoom.name;
    const wait = cooling[roomName];
    if (wait && Game.time < wait.until && Game.time > wait.at) {
        const now = labPlanner.jobFor(roomName);
        if (now && now.p === wait.p) return;
    }
    delete cooling[roomName];
    const labIds = Memory.labList[roomName];

    if (!labIds || labIds.length < 6) return;

    // The empire planner (system.labs) decides what this room reacts.
    const job = labPlanner.jobFor(roomName);
    if (!job) return;

    const labs = labIds.map(id => Game.getObjectById(id)).filter(lab => lab);

    // Skip first 3 labs, use labs 4 and 5 as input labs (indices 3 and 4), rest as output labs
    if (labs.length < 6) return; // Need at least 6 labs (skip 3, use 2 for input, 1+ for output)

    const inputLabs = labs.slice(3, 5); // Labs 4 and 5 (indices 3 and 4)
    const boostLease = id => require('system.guardBoosts').assignment(roomName, id);
    if (inputLabs.some(lab => boostLease(lab.id))) return;
    // Outputs in reach of both reagent labs, and boost labs reacting while their boost is not wanted
    // (system.labLayout); none leased for guard boosts.
    const outputLabs = require('system.labLayout').reactionLabs(roomName);

    // Check if input labs have correct resources
    const input1 = job.a;
    const input2 = job.b;

    if (inputLabs[0].mineralType != input1 || inputLabs[1].mineralType != input2) {
        // Need to load correct inputs - this would be handled by lab worker creeps
        return;
    }

    // Run reactions in output labs
    let next = Infinity;
    for (let outputLab of outputLabs) {
        next = Math.min(next, outputLab.cooldown || 0);
        if (outputLab.cooldown == 0 &&
            inputLabs[0].mineralAmount >= LAB_REACTION_AMOUNT &&
            inputLabs[1].mineralAmount >= LAB_REACTION_AMOUNT &&
            outputLab.mineralAmount < outputLab.mineralCapacity - LAB_REACTION_AMOUNT) {

            outputLab.runReaction(inputLabs[0], inputLabs[1]);
        }
    }
    if (outputLabs.length && next > 1) cooling[roomName] = { at: Game.time, until: Game.time + Math.min(next, LAB_LOOK), p: job.p };
}

function managePowerSpawnOperations(thisRoom) {
    const roomName = thisRoom.name;
    const powerSpawnIds = Memory.powerSpawnList[roomName];

    if (!powerSpawnIds || powerSpawnIds.length == 0) return;

    const powerSpawn = Game.getObjectById(powerSpawnIds[0]);
    if (!powerSpawn) return;

    // Process power if we have both power and energy (need 50 energy per 1 power)
    // Power spawns don't have cooldown - processPower() can be called every tick
    if (powerSpawn.power > 0 && powerSpawn.energy >= POWER_SPAWN_ENERGY_RATIO) {
        const result = powerSpawn.processPower();
    }
}

// Batteries (system.batteries): RCL8 rooms bank surplus energy as batteries, and crack them back into
// energy when running low. Seasonal World: commodities first (system.commodities), unless the room
// is cracking batteries for energy it is short of; batteries only when there is no commodity to make.
function manageFactoryOperations(thisRoom) {
    const factoryIds = Memory.factoryList[thisRoom.name];
    if (!factoryIds || factoryIds.length == 0) return;
    const batteries = require('system.batteries');
    const commodities = require('system.commodities');
    if (commodities.enabled() && batteries.mode(thisRoom) !== 'crack') {
        const made = commodities.runFactory(thisRoom);
        if (made !== null) return made;
    }
    return batteries.runFactory(thisRoom);
}

function manageNukerOperations(thisRoom) {
    const roomName = thisRoom.name;
    const nukerIds = Memory.nukerList[roomName];

    if (!nukerIds || nukerIds.length == 0) return;

    const nuker = Game.getObjectById(nukerIds[0]);
    if (!nuker) return;

    // Nuker operations would be handled here
    // This is typically manual/flag-based operation for targeting
    const nukeFlag = Game.flags[roomName + "NukeTarget"];
    if (nukeFlag && nuker.energy >= NUKER_ENERGY_CAPACITY && nuker.ghodium >= NUKER_GHODIUM_CAPACITY && nuker.cooldown == 0) {
        const result = nuker.launchNuke(nukeFlag.pos);
        if (result == OK) {
            nukeFlag.remove();
            Game.notify('Nuke launched from ' + roomName + ' to ' + nukeFlag.pos.roomName + '!');
        }
    }
}

module.exports = { updateRoomStructureLists, manageLinkOperations, manageLabOperations, managePowerSpawnOperations, manageFactoryOperations, manageNukerOperations };
