const speech = require('creep.speech');
const { operatorPresent } = require('creep.baseOp');
const { placeRoadOnPath, clearTravelMemory } = require('creep.movement');
const labPlanner = require('system.labs');
const baseMigrate = require('base.migrate');
const mineralBudget = require('system.mineralBudget');
/*
LabWorker breakpoint reference (overflow + notable thresholds)

Overflow breakpoints
- Terminal overflow cleanup: trigger when terminal free < 10,000 OR factory free < 1,000.
- Terminal overflow mineral pick: basic minerals prioritized when amount > 5,000.
- Terminal overflow reroute window: terminalOverflowUntil = Game.time + 100.
- Terminal stock refill from storage (inside handleTerminalOverflow): run when terminal free > 15,000.
- Pre-lab storage -> terminal transfer (run order step): run when terminal free >= 20,000.
- General storage -> terminal transfer helper default: min terminal free = 25,000.
- Factory overflow handling: trigger when factory free < 2,000 OR factory energy > 15,000 (taken down
  to 10,000). Filling the factory stops 2,000 short of the free-space line, and mules and the operator
  fill energy to 10,000: the two used to share one line and moved the same load in and out for good.
- Factory overflow destination: send to terminal first if terminal free > 20,000, else storage.

Carry rules (no flip-flops)
- Tasks that withdraw (storage->terminal, mineral container) only start empty-handed and then set a
  plain Transfer target, so nothing re-issues a withdraw while the creep is loaded.
- A refused transfer (target full) hands the load to deliverLeftovers (terminal or storage).
- Watchdog: a load held over 100 ticks, or one no task wants, is put away (deliverLeftovers).

Notable non-overflow breakpoints
- Reaction (mineral4/5/6..10) re-synced every tick from the empire planner (system.labs);
  labs holding the previous reaction's minerals are emptied by withdrawWrongMineral.
- Production stop gate: reagents are not fed while terminal[mineral6] >= 40,000.
- Selling surplus compounds is handled by system.market.
- Boost/reagent lab refill threshold: refill when lab mineralAmount <= 2,500.
- Reagent feed allowed while terminal[mineral6] < 40,000.
- Result lab withdraw threshold: withdraw when lab mineralAmount >= carryCapacity.
- Store-produced guard: avoid terminal drop if source lab amount <= 2,500.
- ManageFactory room-mineral target limits by terminal free:
    - free > 50,000 => limit 40,000
    - 5,001..50,000 => limit 20,000
    - <= 5,000 => limit 3,000
- ManageFactory room-mineral move blocked when factory free < 1,500.
- NotOverLimit bar/reactant cap: 10,000 for each tracked commodity.
*/

var creep_labWorker = {
    /** @param {Creep} creep **/
    run: function(creep) {
        if (!creep.room.terminal) {
            debugSay(creep, "noTerm");
            return;
        }

        const terminal = creep.room.terminal;
        const storage = creep.room.storage;
        const roomName = creep.room.name;

        if (creep.ticksToLive <= creep.memory.deathWarn && creep.memory.priority != 'labWorkerNearDeath') {
            creep.memory.priority = 'labWorkerNearDeath';
        }

        // Base migration: empty the terminal/factory/lab about to be moved into the storage first.
        const evacuateId = baseMigrate.evacuationTarget(roomName);
        if (evacuateId && evacuate(creep, Game.getObjectById(evacuateId), storage)) {
            debugSay(creep, "evac");
            handleMovementCoordination(creep);
            return;
        }

        if (require('system.guardBoosts').workLabs(creep)) return;

        // Watchdog: a load held this long means some branch keeps claiming the tick without
        // delivering it (flip-flop). Put it away so the creep gets back to real work.
        if (_.sum(creep.carry) > 0) {
            if (!creep.memory.carrySince) creep.memory.carrySince = Game.time;
        } else {
            creep.memory.carrySince = undefined;
        }
        if (creep.memory.carrySince && Game.time - creep.memory.carrySince > STUCK_CARRY_TICKS &&
            deliverLeftovers(creep, terminal, storage)) {
            debugSay(creep, "unstick");
            handleMovementCoordination(creep);
            return;
        }

        // Storage/terminal/factory over their mineral budget: dump the excess (system.mineralBudget).
        // Not in the middle of a collection round (sweep).
        if (!creep.memory.sweep && trimExcess(creep)) {
            debugSay(creep, "dump");
            handleMovementCoordination(creep);
            return;
        }

        // A full scan just found nothing to do: stay out of the way and rescan later.
        if (creep.memory.idleUntil) {
            if (Game.time < creep.memory.idleUntil && _.sum(creep.carry) == 0) {
                handleMovementCoordination(creep);
                return;
            }
            delete creep.memory.idleUntil;
        }

        syncReaction(creep);

        creep.memory.storeProduced = [1, 2, 3].some(i => !labView(creep).react.has(labView(creep)['lab' + i]) &&
            labView(creep)['mineral' + i] == labView(creep).mineral6);

        const ctx = buildLabContext(creep);
        let foundWork = false;

        const currentTarget = creep.memory.structureTarget ? Game.getObjectById(creep.memory.structureTarget) : undefined;

        if (creep.memory.sweep) {
            // A collection round in progress: nothing else until it is delivered.
        } else if (creep.memory.cleaningOverflow) {
            foundWork = dropCarried(creep);
            if (foundWork) {
                debugSay(creep, "ovfDrop");
                creep.memory.cleaningOverflow = false;
            }
        } else {
            // Terminal keeps a working stock, the storage the rest (system.mineralBudget.terminalBalance).
            foundWork = balanceTerminal(creep);
            if (foundWork) {
                debugSay(creep, "balance");
            }
        }

        if (!foundWork && !creep.memory.sweep) {
            foundWork = handleFactoryOverflow(creep, terminal, storage);
            if (foundWork) {
                debugSay(creep, "fOvf");
            }
        }

        // Batteries in and out of the factory (system.batteries.haulTask): started empty-handed only.
        if (!foundWork && !creep.memory.sweep && (creep.memory.batteryTo || (!currentTarget && _.sum(creep.carry) == 0))) {
            foundWork = batteryWork(creep);
            if (foundWork) {
                debugSay(creep, "battery");
            }
        }

        // Clearing labs: one round collecting every wrong mineral and the products, fullest first.
        if (!foundWork && (creep.memory.sweep || (!currentTarget && _.sum(creep.carry) == 0))) {
            foundWork = sweep(creep, ctx, terminal);
            if (foundWork) {
                debugSay(creep, "sweep");
            }
        }


        if (!foundWork && currentTarget) {
            debugSay(creep, creep.memory.direction == 'Withdraw' ? "actW" : "actT");
            foundWork = actOnTarget(creep, currentTarget);
        } else if (!foundWork && _.sum(creep.carry) == 0) {
            foundWork = withdrawWrongMineral(creep, ctx);
            if (foundWork) {
                debugSay(creep, "labWrong");
            }
        } else if (!foundWork && creep.memory.movingOtherMineral) {
            foundWork = deliverOtherMineral(creep, terminal);
            if (foundWork) {
                debugSay(creep, "otherDel");
            }
        } else if (!foundWork) {
            clearInstructions(creep);
            debugSay(creep, "clrInst");
        }

        if (!foundWork) {
            foundWork = findLabWork(creep, ctx, terminal);
            if (foundWork) {
                debugSay(creep, "labFlow");
            }
        }


        if (!foundWork && Memory.mineralList[roomName] && Memory.mineralList[roomName].length) {
            foundWork = haulMineralContainer(creep, terminal);
            if (foundWork) {
                debugSay(creep, "haulMin");
            }
        }

        if (!foundWork && creep.room.controller.level == 8 && Memory.nukerList[roomName].length) {
            foundWork = fillNuker(creep, terminal);
            if (foundWork) {
                debugSay(creep, "nuker");
            }
        }

        if (!foundWork && creep.memory.factory) {
            foundWork = manageFactory(creep, terminal);
            if (foundWork) {
                debugSay(creep, "factory");
            }
        }

        // Carrying something no task wanted: put it away rather than idling (or turning
        // distributor) with a mineral load.
        if (!foundWork && _.sum(creep.carry) > 0) {
            foundWork = deliverLeftovers(creep, terminal, storage);
            if (foundWork) {
                debugSay(creep, "leftover");
            }
        }

        // Not while boosting needs it on the minerals (system.guardBoosts.mineralsUrgent).
        if (!foundWork && !operatorPresent(roomName) && !require('system.guardBoosts').mineralsUrgent(creep.room)) {
            creep.memory.previousPriority = 'labWorker';
            creep.memory.priority = 'distributor';
            creep.memory.hasDistributed = false;
            debugSay(creep, "toDist");
        }

        if (!foundWork) {
            debugSay(creep, "idle");
            if (creep.memory.priority == 'labWorker' || creep.memory.priority == 'labWorkerNearDeath') {
                creep.memory.idleUntil = Game.time + 10;
            }
        }

        handleMovementCoordination(creep);

        if (creep.memory._trav && creep.memory._trav.path && creep.memory._trav.path.length) {
            placeRoadOnPath(creep);
        }
    }
};

function NotOverLimit(thisTerminal) {
    //Determines if there's too many unsold bars in the terminal
    if (thisTerminal.store[RESOURCE_UTRIUM_BAR] && thisTerminal.store[RESOURCE_UTRIUM_BAR] >= 10000) {
        return false;
    } else if (thisTerminal.store[RESOURCE_LEMERGIUM_BAR] && thisTerminal.store[RESOURCE_LEMERGIUM_BAR] >= 10000) {
        return false;
    } else if (thisTerminal.store[RESOURCE_ZYNTHIUM_BAR] && thisTerminal.store[RESOURCE_ZYNTHIUM_BAR] >= 10000) {
        return false;
    } else if (thisTerminal.store[RESOURCE_KEANIUM_BAR] && thisTerminal.store[RESOURCE_KEANIUM_BAR] >= 10000) {
        return false;
    } else if (thisTerminal.store[RESOURCE_OXIDANT] && thisTerminal.store[RESOURCE_OXIDANT] >= 10000) {
        return false;
    } else if (thisTerminal.store[RESOURCE_REDUCTANT] && thisTerminal.store[RESOURCE_REDUCTANT] >= 10000) {
        return false;
    } else if (thisTerminal.store[RESOURCE_PURIFIER] && thisTerminal.store[RESOURCE_PURIFIER] >= 10000) {
        return false;
    } else {
        return true;
    }
}

// One move between terminal and storage (system.mineralBudget.terminalBalance): withdraw, then
// deliver to where it belongs. Replaces the overflow/fill pair that kept terminals full.
function balanceTerminal(creep) {
    const m = creep.memory;
    const carried = _.findKey(creep.carry);
    if (m.balanceTo) {
        const to = Game.getObjectById(m.balanceTo);
        if (!carried || !to || to.store.getFreeCapacity(carried) <= 0) {
            delete m.balanceTo;
            return false;   // anything still carried: deliverLeftovers puts it away
        }
        const result = creep.transfer(to, carried);
        if (result === ERR_NOT_IN_RANGE) creep.travelTo(to, { maxRooms: 1, ignoreRoads: true });
        else {
            delete m.balanceTo;
            if (result === OK && emptiedInto(creep, to, carried)) {
                // Emptied: this tick, toward the next balancing move's source, else the next job.
                const next = mineralBudget.terminalBalance(creep.room);
                if (next) goTo(creep, next.from);
                else headNext(creep, creep.room.terminal);
            }
        }
        return true;
    }
    if (carried) {
        // A load for a terminal that cannot take it: into the storage (not retried forever).
        const t = creep.room.terminal, s = creep.room.storage, held = creep.carry[carried];
        if (carried !== RESOURCE_ENERGY && t && s && t.store.getFreeCapacity(carried) < held && s.store.getFreeCapacity(carried) >= held) {
            clearInstructions(creep);
            if (creep.transfer(s, carried) === ERR_NOT_IN_RANGE) creep.travelTo(s, { maxRooms: 1, ignoreRoads: true });
            return true;
        }
        return false;
    }
    const move = mineralBudget.terminalBalance(creep.room);
    if (!move) return false;
    const room = creep.store && creep.store.getFreeCapacity ? creep.store.getFreeCapacity() : creep.carryCapacity - _.sum(creep.carry);
    const amount = Math.min(move.amount, room);
    const result = creep.withdraw(move.from, move.resource, amount);
    if (result === ERR_NOT_IN_RANGE) {
        creep.travelTo(move.from, { maxRooms: 1, ignoreRoads: true });
        return true;
    }
    if (result === OK) {
        clearInstructions(creep);
        m.balanceTo = move.to.id;
        goTo(creep, move.to);   // on its way this tick
        if (move.resource === RESOURCE_ENERGY) require('creep.logistics').noteEnergyMove(creep.room, move.from, move.to);
        return true;
    }
    return false;
}

function handleTerminalOverflow(creep) {
    const terminal = creep.room.terminal;
    if (!terminal) return false;

    if (creep.memory.fillingTerminalFromStorage && _.sum(creep.carry) == 0) {
        creep.memory.fillingTerminalFromStorage = false;
    }

    const storage = creep.room.storage;
    const factory = creep.memory.factory ? Game.getObjectById(creep.memory.factory) : undefined;

    const terminalFree = terminal.store.getFreeCapacity();
    const factoryFree = factory ? factory.store.getFreeCapacity() : 999999;

    const basicMinerals = [
        RESOURCE_HYDROGEN,
        RESOURCE_OXYGEN,
        RESOURCE_UTRIUM,
        RESOURCE_LEMERGIUM,
        RESOURCE_KEANIUM,
        RESOURCE_ZYNTHIUM,
        RESOURCE_CATALYST
    ];

    // If terminal or factory is too full, move basic minerals to storage.
    if (storage && (terminalFree < 10000 || factoryFree < 1000)) {
        if (_.sum(creep.carry) > 0) {
            creep.memory.terminalOverflowUntil = Game.time + 100;
            return dropCarried(creep);
        }

        let targetMineral = null;
        let maxAmount = 0;

        for (let mineral of basicMinerals) {
            const amount = terminal.store[mineral] || 0;
            if (amount > maxAmount && amount > 5000) {
                maxAmount = amount;
                targetMineral = mineral;
            }
        }

        if (!targetMineral) {
            let fallbackMineral = null;
            let fallbackAmount = 0;
            for (const resourceType in terminal.store) {
                if (resourceType == RESOURCE_ENERGY) {
                    continue;
                }
                const amount = terminal.store[resourceType] || 0;
                if (amount > fallbackAmount) {
                    fallbackAmount = amount;
                    fallbackMineral = resourceType;
                }
            }
            if (!fallbackMineral && (terminal.store[RESOURCE_ENERGY] || 0) > 0) {
                fallbackMineral = RESOURCE_ENERGY;
            }
            targetMineral = fallbackMineral;
        }

        if (targetMineral) {
            const withdrawResult = creep.withdraw(terminal, targetMineral);
            if (withdrawResult == ERR_NOT_IN_RANGE) {
                creep.travelTo(terminal, {
                    maxRooms: 1,
                    ignoreRoads: true
                });
            } else if (withdrawResult == OK) {
                creep.memory.cleaningOverflow = true;
                clearTravelMemory(creep);
            }
            creep.memory.terminalOverflowUntil = Game.time + 100;
            return true;
        }

        return false;
    }

    // If terminal has room, move non-energy/power from storage to terminal.
    if (storage && terminalFree > 15000) {
        if (creep.memory.fillingTerminalFromStorage && _.sum(creep.carry) > 0) {
            const currentlyCarrying = _.findKey(creep.carry);
            if (currentlyCarrying && currentlyCarrying != RESOURCE_ENERGY && currentlyCarrying != RESOURCE_POWER) {
                const transferResult = creep.transfer(terminal, currentlyCarrying);
                if (transferResult == ERR_NOT_IN_RANGE) {
                    creep.travelTo(terminal, { maxRooms: 1, ignoreRoads: true });
                } else if (transferResult == OK) {
                    clearTravelMemory(creep);
                    if (_.sum(creep.carry) == 0) {
                        creep.memory.fillingTerminalFromStorage = false;
                    }
                }
                return true;
            }
            creep.memory.fillingTerminalFromStorage = false;
            return false;
        }

        if (_.sum(creep.carry) > 0) {
            return false;
        }

        for (const resourceType in storage.store) {
            if (resourceType == RESOURCE_ENERGY || resourceType == RESOURCE_POWER) {
                continue;
            }
            const withdrawResult = creep.withdraw(storage, resourceType);
            if (withdrawResult == ERR_NOT_IN_RANGE) {
                creep.memory.fillingTerminalFromStorage = true;
                creep.travelTo(storage, { maxRooms: 1, ignoreRoads: true });
            } else if (withdrawResult == OK) {
                creep.memory.fillingTerminalFromStorage = true;
                clearTravelMemory(creep);
            }
            return true;
        }
    }

    return false;
}

// Factory lines (no flip-flops): the overflow cleanup and the fillers keep apart. Mules and the operator
// fill energy while under FACTORY_ENERGY_CAP; the cleanup only starts above FACTORY_ENERGY_OVERFLOW and
// takes it back to the cap. manageFactory loads the room mineral only when the factory keeps
// FACTORY_OVERFLOW_FREE after the load.
const FACTORY_OVERFLOW_FREE = 2000;
const FACTORY_ENERGY_CAP = 10000;
const FACTORY_ENERGY_OVERFLOW = 15000;
function handleFactoryOverflow(creep, terminal, storage) {
    const thisFactory = creep.memory.factory ? Game.getObjectById(creep.memory.factory) : undefined;
    if (!thisFactory) {
        return false;
    }

    const factoryFree = thisFactory.store.getFreeCapacity();
    const energyInFactory = thisFactory.store[RESOURCE_ENERGY] || 0;
    if (factoryFree >= FACTORY_OVERFLOW_FREE && energyInFactory <= FACTORY_ENERGY_OVERFLOW) {
        return false;
    }

    let transferTarget = undefined;
    if (terminal && terminal.store.getFreeCapacity() > 20000) {
        transferTarget = terminal;
    } else if (storage) {
        transferTarget = storage;
    }

    if (!transferTarget) {
        return false;
    }

    if (_.sum(creep.carry) > 0) {
        const currentlyCarrying = _.findKey(creep.carry);
        if (!currentlyCarrying) {
            return false;
        }

        const transferResult = creep.transfer(transferTarget, currentlyCarrying);
        if (transferResult == ERR_NOT_IN_RANGE) {
            creep.travelTo(transferTarget, { maxRooms: 1, ignoreRoads: true });
        } else if (transferResult == OK) {
            clearTravelMemory(creep);
        }
        return true;
    }

    const withdrawCandidates = [
        RESOURCE_UTRIUM_BAR,
        RESOURCE_LEMERGIUM_BAR,
        RESOURCE_ZYNTHIUM_BAR,
        RESOURCE_KEANIUM_BAR,
        RESOURCE_OXIDANT,
        RESOURCE_REDUCTANT,
        RESOURCE_PURIFIER
    ];

    let targetResource = undefined;
    for (let i = 0; i < withdrawCandidates.length; i++) {
        const resourceType = withdrawCandidates[i];
        if ((thisFactory.store[resourceType] || 0) > 0) {
            targetResource = resourceType;
            break;
        }
    }

    if (!targetResource) {
        let roomMineral = '';
        if (Memory.mineralList[creep.room.name] && Memory.mineralList[creep.room.name].length > 0) {
            const mineralObj = Game.getObjectById(Memory.mineralList[creep.room.name][0]);
            if (mineralObj) {
                roomMineral = mineralObj.mineralType;
            }
        }
        if (roomMineral && (thisFactory.store[roomMineral] || 0) > 0) {
            targetResource = roomMineral;
        }
    }

    if (!targetResource && energyInFactory > FACTORY_ENERGY_CAP) {
        targetResource = RESOURCE_ENERGY;
    }

    if (!targetResource) {
        return false;
    }

    // Energy only down to the cap the fillers stop at.
    const withdrawResult = targetResource === RESOURCE_ENERGY
        ? creep.withdraw(thisFactory, RESOURCE_ENERGY, Math.min(creep.carryCapacity, energyInFactory - FACTORY_ENERGY_CAP))
        : creep.withdraw(thisFactory, targetResource);
    if (withdrawResult == ERR_NOT_IN_RANGE) {
        creep.travelTo(thisFactory, { maxRooms: 1, ignoreRoads: true });
    } else if (withdrawResult == OK) {
        clearTravelMemory(creep);
    }

    return true;
}

// One battery move (system.batteries.haulTask): withdraw, then deliver to memory.batteryTo. A refused
// delivery is left to deliverLeftovers.
function batteryWork(creep) {
    const m = creep.memory;
    const carried = _.findKey(creep.carry);
    if (m.batteryTo) {
        const to = Game.getObjectById(m.batteryTo);
        if (!carried || !to || to.store.getFreeCapacity(carried) <= 0) {
            delete m.batteryTo;
            return false;
        }
        const result = creep.transfer(to, carried);
        if (result === ERR_NOT_IN_RANGE) creep.travelTo(to, { maxRooms: 1, ignoreRoads: true });
        else {
            delete m.batteryTo;
            clearTravelMemory(creep);
        }
        return true;
    }
    if (carried) return false;
    // Seasonal World: commodity inputs in and products out (system.commodities) when batteries need nothing.
    const task = require('system.batteries').haulTask(creep.room, creep.carryCapacity) ||
        require('system.commodities').haulTask(creep.room, creep.carryCapacity);
    if (!task) return false;
    const result = creep.withdraw(task.from, task.resource, Math.min(task.amount, creep.carryCapacity));
    if (result === ERR_NOT_IN_RANGE) {
        creep.travelTo(task.from, { maxRooms: 1, ignoreRoads: true });
        return true;
    }
    if (result === OK) {
        clearInstructions(creep);
        m.batteryTo = task.to.id;
        goTo(creep, task.to);
        return true;
    }
    return false;
}

const STUCK_CARRY_TICKS = 100;
const TRIM_RECHECK = 10;

// Where to take a lab mineral from: the terminal, else the storage (reaction inputs and boosts
// often sit in the storage; they used to be ignored there).
function mineralSource(creep, terminal, mineral) {
    if (!mineral) return null;
    if ((terminal.store[mineral] || 0) > 0) return terminal;
    const storage = creep.room.storage;
    return storage && (storage.store[mineral] || 0) > 0 ? storage : null;
}

// Dump excess goods while the room is over its mineral budget (system.mineralBudget): withdraw a
// load of the cheapest excess, drop it on the next tick. A load it is carrying that fits nowhere
// is dropped too. Returns true while it is busy doing this.
function trimExcess(creep) {
    const carried = _.findKey(creep.carry);
    if (creep.memory.dumping) {
        creep.memory.dumping = false;
        if (carried) {
            creep.drop(carried);
            mineralBudget.markDumped(creep.room.name, carried);
            return true;
        }
        return false;
    }
    if (Game.time < (creep.memory.trimCheck || 0)) return false;
    const excess = mineralBudget.pick(creep.room);
    if (!excess) {
        creep.memory.trimCheck = Game.time + TRIM_RECHECK;
        return false;
    }
    if (carried) {
        // Finish the current delivery, unless nothing can take it any more.
        const amount = creep.carry[carried];
        const fits = s => s && s.store.getFreeCapacity(carried) >= amount;
        if (carried === RESOURCE_ENERGY || fits(creep.room.storage) || fits(creep.room.terminal)) return false;
        clearInstructions(creep);
        creep.drop(carried);
        mineralBudget.markDumped(creep.room.name, carried);
        return true;
    }
    clearInstructions(creep);
    creep.memory.idleUntil = undefined;
    const amount = Math.min(excess.amount, creep.store.getFreeCapacity());
    const result = creep.withdraw(excess.from, excess.resource, amount);
    if (result == ERR_NOT_IN_RANGE) {
        creep.travelTo(excess.from, { maxRooms: 1, ignoreRoads: true });
    } else if (result == OK) {
        creep.memory.dumping = true;
        clearTravelMemory(creep);
    }
    return true;
}

// Put the current load somewhere it fits: terminal for minerals (storage while the terminal
// overflow window is open), storage for energy, whichever has room otherwise. Clears any
// half-finished instructions. False when nothing is carried or nothing has room.
function deliverLeftovers(creep, terminal, storage, refused) {
    const resource = _.findKey(creep.carry);
    if (!resource) return false;
    const amount = creep.carry[resource];
    const fits = target => target && target !== refused && target.store.getFreeCapacity(resource) >= amount;
    let target;
    if (resource != RESOURCE_ENERGY && !shouldStoreOverflowInStorage(creep, resource) && fits(terminal)) {
        target = terminal;
    } else if (fits(storage)) {
        target = storage;
    } else if (fits(terminal)) {
        target = terminal;
    }
    if (!target) return false;
    clearInstructions(creep);
    creep.memory.movingOtherMineral = false;
    creep.memory.fillingTerminalFromStorage = false;
    creep.memory.cleaningOverflow = false;
    const result = creep.transfer(target, resource);
    if (result == ERR_NOT_IN_RANGE) {
        creep.travelTo(target, { maxRooms: 1, ignoreRoads: true });
    } else {
        clearTravelMemory(creep);
        if (result == OK) {
            creep.memory.carrySince = undefined;
            if (emptiedInto(creep, target, resource)) headNext(creep, terminal);
        }
    }
    return true;
}

// Carry everything out of `target` into the storage, one load at a time. False when there is
// nothing left to move (or nowhere to put it).
function evacuate(creep, target, storage) {
    if (!target || !storage || storage.store.getFreeCapacity() <= 0) return false;
    clearInstructions(creep);
    creep.memory.idleUntil = undefined;
    const carried = Object.keys(creep.store).find(res => creep.store[res] > 0);
    if (carried) {
        const result = creep.transfer(storage, carried);
        if (result == ERR_NOT_IN_RANGE) {
            creep.travelTo(storage, { maxRooms: 1, ignoreRoads: true });
        } else if (result == OK && emptiedInto(creep, storage, carried)) {
            goTo(creep, target);   // back for the next load this tick
        }
        return true;
    }
    // Goods only: the energy is the distributors' (creep.distributor, base.migrate.evacuationEnergy),
    // unless the room has none to do it. Hauling a terminal's 60k energy 500 at a time kept lab workers
    // off their labs for thousands of ticks.
    const held = Object.keys(target.store).filter(res => target.store[res] > 0);
    const others = () => require('runtime.cache').find(creep.room, FIND_MY_CREEPS).some(c => c.memory && (c.memory.priority === 'distributor' || c.memory.priority === 'mule'));
    const resource = held.find(res => res !== RESOURCE_ENERGY) ||
        (target.structureType === STRUCTURE_LAB || others() ? undefined : held[0]);
    if (!resource) return false;
    const taken = creep.withdraw(target, resource);
    if (taken == ERR_NOT_IN_RANGE) {
        creep.travelTo(target, { maxRooms: 1, ignoreRoads: true });
    } else if (taken == OK) {
        goTo(creep, storage);   // to the storage this tick
    }
    return true;
}

// Lab ids and minerals are not stored in creep memory (they were ~20 fields per lab worker, and
// went stale when base migration rebuilt labs). Each tick they come from the room:
//   lab1..lab10       Memory.labList[room] (0-2 load a boost on demand, reagents 3-4, outputs 5+)
//   mineral1..3       the room's boost minerals (Memory.roomConfigs[room].mineralConfig), or the
//                     reaction's product for a flex boost lab reacting now (system.labLayout)
//   react / flex      ids of boost labs reacting now / of every flex boost lab
//   mineral4/5, 6..10 the planner's reaction for the room: inputs, product (system.labs)
// Labs that do not exist read as 'XXX' (the old placeholder), so the checks below are unchanged.
const labViews = Object.create(null);
function labView(creep) {
    let view = labViews[creep.name];
    if (view && view.t === Game.time) return view;
    const roomName = creep.room.name;
    const ids = (Memory.labList && Memory.labList[roomName]) || [];
    const config = (Memory.roomConfigs && Memory.roomConfigs[roomName] && Memory.roomConfigs[roomName].mineralConfig) || {};
    const job = ids.length >= 6 ? labPlanner.jobFor(roomName) : null;
    view = { t: Game.time };
    for (let i = 1; i <= 10; i++) view['lab' + i] = ids[i - 1] || 'XXX';
    view.mineral1 = require('system.labLayout').boostMineral(roomName, 0);   // the best ranged boost on hand (defense.rangedBoost)
    view.mineral2 = config.min2 || RESOURCE_CATALYZED_GHODIUM_ACID;
    view.mineral3 = config.min3 || RESOURCE_CATALYZED_LEMERGIUM_ACID;
    view.react = new Set();
    view.flex = new Set();
    if (job) {
        const layout = require('system.labLayout');
        const reacting = layout.reacting(roomName);
        for (const i of layout.flexIndices(roomName)) {
            view.flex.add(ids[i]);
            if (reacting.has(i)) { view.react.add(ids[i]); view['mineral' + (i + 1)] = job.p; }
        }
    }
    // A boost lab not reacting holds its boost only while something wants it (system.labLayout.boostWanted:
    // a defender short of damage, an unboosted upgrader, a repairer in a player attack, war staging, a
    // boost with no rule). Otherwise it is emptied and left empty: shard2 E22N19's lab worker, waiting
    // for X to start a reaction, loaded XKHO2 into labs nobody was going to boost from, and the next
    // reaction had to wait for them to be cleared.
    if (!Game.flags[roomName + 'WarBoosts'] && Game.rooms[roomName] && typeof Game.rooms[roomName].find === 'function') {
        const layout = require('system.labLayout');
        for (let i = 0; i < 3; i++) {
            const m = view['mineral' + (i + 1)];
            if (view.react.has(ids[i]) || !m) continue;
            if (!layout.boostWanted(Game.rooms[roomName], m)) view['mineral' + (i + 1)] = '';
        }
    }
    view.mineral4 = job ? job.a : '';
    view.mineral5 = job ? job.b : '';
    for (let i = 6; i <= 10; i++) view['mineral' + i] = job ? job.p : '';
    for (let i = 1; i <= 10; i++) {
        if (require('system.guardBoosts').assignment(roomName, view['lab' + i])) view['lab' + i] = 'XXX';
    }
    labViews[creep.name] = view;
    return view;
}

// A new reaction: rescan now rather than after an idle wait. Labs still holding the old
// minerals count as "wrong" and get emptied.
function syncReaction(creep) {
    const view = labView(creep);
    const key = view.mineral4 + '|' + view.mineral5 + '|' + view.mineral6;
    if (creep.memory.rx === key) {
        return;
    }
    creep.memory.rx = key;
    creep.memory.idleUntil = undefined;
}

function buildLabContext(creep) {
    const labs = [];
    const minerals = [];
    const lab1 = Game.getObjectById(labView(creep).lab1);
    const lab2 = Game.getObjectById(labView(creep).lab2);
    const lab3 = Game.getObjectById(labView(creep).lab3);

    labs.push(lab1, lab2, lab3);
    minerals.push(labView(creep).mineral1, labView(creep).mineral2, labView(creep).mineral3);

    let lab4, lab5, lab6, lab7, lab8, lab9, lab10;

    if (labView(creep).lab4) {
        lab4 = Game.getObjectById(labView(creep).lab4);
        lab5 = Game.getObjectById(labView(creep).lab5);
        lab6 = Game.getObjectById(labView(creep).lab6);
        labs.push(lab4, lab5, lab6);
        minerals.push(labView(creep).mineral4, labView(creep).mineral5, labView(creep).mineral6);
    } else {
        labView(creep).lab4 = 'XXX';
        labView(creep).lab5 = 'XXX';
        labView(creep).lab6 = 'XXX';
    }

    if (labView(creep).lab7) {
        lab7 = Game.getObjectById(labView(creep).lab7);
        lab8 = Game.getObjectById(labView(creep).lab8);
        lab9 = Game.getObjectById(labView(creep).lab9);
        labs.push(lab7, lab8, lab9);
        minerals.push(labView(creep).mineral7, labView(creep).mineral8, labView(creep).mineral9);
    } else {
        labView(creep).lab7 = 'XXX';
        labView(creep).lab8 = 'XXX';
        labView(creep).lab9 = 'XXX';
    }

    if (labView(creep).lab10) {
        lab10 = Game.getObjectById(labView(creep).lab10);
        labs.push(lab10);
        minerals.push(labView(creep).mineral10);
    } else {
        labView(creep).lab10 = 'XXX';
    }

    return {
        labs,
        minerals,
        lab1,
        lab2,
        lab3,
        lab4,
        lab5,
        lab6,
        lab7,
        lab8,
        lab9,
        lab10
    };
}

function dropCarried(creep) {
    const currentlyCarrying = _.findKey(creep.carry);
    if (!currentlyCarrying) {
        return false;
    }
    const storage = creep.room.storage;
    if (storage && storage.store.getFreeCapacity() >= 100000) {
        const transferResult = creep.transfer(storage, currentlyCarrying);
        if (transferResult == ERR_NOT_IN_RANGE) {
            creep.travelTo(storage, { maxRooms: 1, ignoreRoads: true });
        } else {
            clearTravelMemory(creep);
            if (transferResult == OK && emptiedInto(creep, storage, currentlyCarrying)) headNext(creep, creep.room.terminal);
        }
        return true;
    }

    // Storage nearly full. This load came out of the overflowing terminal: putting it back there
    // is exactly the shuffle that kept a lab worker busy forever. It is excess: dump it.
    if (deliverLeftovers(creep, creep.room.terminal, storage, creep.room.terminal)) {
        return true;
    }
    creep.drop(currentlyCarrying);
    mineralBudget.markDumped(creep.room.name, currentlyCarrying);
    clearTravelMemory(creep);
    return true;
}

function actOnTarget(creep, target) {
    if (creep.memory.direction == 'Withdraw' && creep.memory.priority != 'labWorkerNearDeath') {
        const withdrawResult = creep.withdraw(target, creep.memory.mineralToMove);
        if (withdrawResult == ERR_NOT_IN_RANGE) {
            debugSay(creep, "mv->W");
            creep.travelTo(target, { maxRooms: 1, ignoreRoads: true });
        } else {
            debugSay(creep, withdrawResult == OK ? "W:OK" : "W:ERR");
            const carriedResource = _.findKey(creep.carry);
            if (creep.memory.movingOtherMineral && creep.memory.otherMineralTarget && (carriedResource || withdrawResult == OK)) {
                creep.memory.structureTarget = creep.memory.otherMineralTarget;
                creep.memory.direction = 'Transfer';
                creep.memory.mineralToMove = carriedResource || creep.memory.mineralToMove;
                if (withdrawResult == OK) goTo(creep, Game.getObjectById(creep.memory.otherMineralTarget));
            } else {
                clearInstructions(creep);
            }
            clearTravelMemory(creep);
        }
        return true;
    }

    const storage = creep.room.storage;
    if (shouldStoreOverflowInStorage(creep, creep.memory.mineralToMove) && target == creep.room.terminal && storage) {
        target = storage;
    }

    const moved = creep.memory.mineralToMove;
    const transferResult = creep.transfer(target, moved);
    if (transferResult == ERR_NOT_IN_RANGE) {
        debugSay(creep, "mv->T");
        creep.travelTo(target, { maxRooms: 1, ignoreRoads: true });
    } else {
        debugSay(creep, transferResult == OK ? "T:OK" : "T:ERR");
        clearInstructions(creep);
        clearTravelMemory(creep);
        if (transferResult == OK && emptiedInto(creep, target, moved)) headNext(creep, creep.room.terminal);
    }
    return true;
}

function withdrawWrongMineral(creep, ctx) {
    for (let i = 0; i < ctx.labs.length; i++) {
        const lab = ctx.labs[i];
        const expected = ctx.minerals[i];
        if (lab && lab.mineralAmount > 0 && lab.mineralType != expected) {
            creep.memory.movingOtherMineral = true;
            const withdrawResult = creep.withdraw(lab, lab.mineralType);
            if (withdrawResult == ERR_NOT_IN_RANGE) {
                creep.travelTo(lab, { maxRooms: 1, ignoreRoads: true });
                creep.memory.structureTarget = lab.id;
                creep.memory.direction = 'Withdraw';
                creep.memory.mineralToMove = lab.mineralType;
            } else if (withdrawResult == OK) {
                clearTravelMemory(creep);
            }
            return true;
        }
    }
    return false;
}

function deliverOtherMineral(creep, terminal) {
    const currentlyCarrying = _.findKey(creep.carry);
    if (!currentlyCarrying) {
        creep.memory.movingOtherMineral = false;
        clearInstructions(creep);
        return false;
    }

    let transferTarget = terminal;
    if (creep.memory.otherMineralTarget) {
        transferTarget = Game.getObjectById(creep.memory.otherMineralTarget) || terminal;
    }

    const storage = creep.room.storage;
    if (shouldStoreOverflowInStorage(creep, currentlyCarrying) && transferTarget == terminal && storage) {
        transferTarget = storage;
    }

    const transferResult = creep.transfer(transferTarget, currentlyCarrying);
    if (transferResult == ERR_NOT_IN_RANGE) {
        creep.travelTo(transferTarget, { maxRooms: 1, ignoreRoads: true });
        creep.memory.structureTarget = transferTarget.id;
        creep.memory.direction = 'Transfer';
        creep.memory.mineralToMove = currentlyCarrying;
    } else if (transferResult == OK) {
        creep.memory.movingOtherMineral = false;
        clearInstructions(creep);
        clearTravelMemory(creep);
        if (emptiedInto(creep, transferTarget, currentlyCarrying)) headNext(creep, terminal);
    } else {
        // Refused (target full...): hand the load to deliverLeftovers instead of retrying forever.
        creep.memory.movingOtherMineral = false;
        clearInstructions(creep);
        return deliverLeftovers(creep, terminal, creep.room.storage, transferTarget);
    }
    return true;
}

function clearInstructions(creep) {
    creep.memory.structureTarget = undefined;
    creep.memory.direction = undefined;
    creep.memory.mineralToMove = undefined;
    creep.memory.otherMineralTarget = undefined;
}

function findLabWork(creep, ctx, terminal) {
    const warBoosts = Game.flags[creep.room.name + "WarBoosts"];

    for (let i = 0; i < ctx.labs.length; i++) {
        const lab = ctx.labs[i];
        const mineral = ctx.minerals[i];
        if (!lab) {
            continue;
        }

        if (warBoosts) {
            if (lab.id == labView(creep).lab4 || lab.id == labView(creep).lab5 || lab.id == labView(creep).lab6 ||
                lab.id == labView(creep).lab1 || lab.id == labView(creep).lab2 || lab.id == labView(creep).lab3) {
                return handleBoostLab(creep, lab, mineral, terminal);
            }
            continue;
        }

        if (lab.id == labView(creep).lab4 || lab.id == labView(creep).lab5) {
            if (handleReagentLab(creep, lab, mineral, terminal)) {
                return true;
            }
            continue;
        }

        if (lab.id == labView(creep).lab6 || lab.id == labView(creep).lab7 || lab.id == labView(creep).lab8 || lab.id == labView(creep).lab9 || lab.id == labView(creep).lab10 ||
            labView(creep).react.has(lab.id)) {
            if (handleResultLab(creep, ctx, lab, mineral, terminal)) {
                return true;
            }
            continue;
        }

        if (lab.id == labView(creep).lab1 || lab.id == labView(creep).lab2 || lab.id == labView(creep).lab3) {
            if (handleBoostLab(creep, lab, mineral, terminal)) {
                return true;
            }
        }
    }

    return false;
}

// A flex boost lab (system.labLayout) switched to its boost loads FLEX_FILL, one trip: it goes back
// to reacting once the creep that wanted it is boosted.
function handleBoostLab(creep, lab, mineral, terminal) {
    if (!mineral) return false;   // nothing wants a boost here: the lab stays empty (labView)
    const flex = labView(creep).flex.has(lab.id) && !Game.flags[creep.room.name + "WarBoosts"];
    const fill = flex ? require('system.labLayout').FLEX_FILL : 2500;
    const low = flex ? lab.mineralAmount < fill : lab.mineralAmount <= fill;
    if (_.sum(creep.carry) == 0 && creep.memory.priority != 'labWorkerNearDeath') {
        const source = mineralSource(creep, terminal, mineral);
        if (low && source) {
            creep.memory.structureTarget = source.id;
            creep.memory.direction = 'Withdraw';
            creep.memory.mineralToMove = mineral;
            const amount = flex ? Math.min(creep.carryCapacity, fill - lab.mineralAmount, source.store[mineral] || 0) : undefined;
            const withdrawResult = amount ? creep.withdraw(source, mineral, amount) : creep.withdraw(source, mineral);
            if (withdrawResult == ERR_NOT_IN_RANGE) {
                creep.travelTo(source, { maxRooms: 1, ignoreRoads: true });
            } else if (withdrawResult == OK) {
                clearInstructions(creep);
                clearTravelMemory(creep);
                goTo(creep, lab);   // on to the lab this tick
            }
            return true;
        }
        return false;
    }

    const carryAmount = creep.carry[mineral] || 0;
    if (carryAmount > 0 && low) {
        creep.memory.structureTarget = lab.id;
        creep.memory.direction = 'Transfer';
        creep.memory.mineralToMove = mineral;
        const transferResult = creep.transfer(lab, mineral);
        if (transferResult == ERR_NOT_IN_RANGE) {
            creep.travelTo(lab, { maxRooms: 1, ignoreRoads: true });
        } else if (transferResult == OK) {
            clearInstructions(creep);
            clearTravelMemory(creep);
            if (emptiedInto(creep, lab, mineral)) headNext(creep, creep.room.terminal);
        }
        return true;
    }

    return false;
}

function handleReagentLab(creep, lab, mineral, terminal) {
    if (_.sum(creep.carry) == 0 && creep.memory.priority != 'labWorkerNearDeath') {
        if (terminal.store[labView(creep).mineral6] < 40000 || !terminal.store[labView(creep).mineral6]) {
            const source = mineralSource(creep, terminal, mineral);
            if (source && lab.mineralAmount < lab.mineralCapacity - creep.carryCapacity) {
                creep.memory.structureTarget = source.id;
                creep.memory.direction = 'Withdraw';
                creep.memory.mineralToMove = mineral;
                const withdrawResult = creep.withdraw(source, mineral);
                if (withdrawResult == ERR_NOT_IN_RANGE) {
                    creep.travelTo(source, { maxRooms: 1, ignoreRoads: true });
                } else if (withdrawResult == OK) {
                    clearInstructions(creep);
                    clearTravelMemory(creep);
                    goTo(creep, lab);   // on to the lab this tick
                }
                return true;
            }
        }
        return false;
    }

    if (creep.carry[mineral] && lab.mineralAmount < lab.mineralCapacity - creep.carryCapacity) {
        creep.memory.structureTarget = lab.id;
        creep.memory.direction = 'Transfer';
        creep.memory.mineralToMove = mineral;
        const transferResult = creep.transfer(lab, mineral);
        if (transferResult == ERR_NOT_IN_RANGE) {
            creep.travelTo(lab, { maxRooms: 1, ignoreRoads: true });
        } else if (transferResult == OK) {
            clearInstructions(creep);
            clearTravelMemory(creep);
            if (emptiedInto(creep, lab, mineral)) headNext(creep, creep.room.terminal);
        }
        return true;
    }

    return false;
}

function handleResultLab(creep, ctx, lab, mineral, terminal) {
    if (_.sum(creep.carry) == 0 && creep.memory.priority != 'labWorkerNearDeath') {
        if (lab.mineralAmount >= creep.carryCapacity) {
            creep.memory.structureTarget = lab.id;
            creep.memory.direction = 'Withdraw';
            creep.memory.mineralToMove = mineral;
            const withdrawResult = creep.withdraw(lab, lab.mineralType);
            if (withdrawResult == ERR_NOT_IN_RANGE) {
                creep.travelTo(lab, { maxRooms: 1, ignoreRoads: true });
            } else if (withdrawResult == OK) {
                clearInstructions(creep);
                clearTravelMemory(creep);
            }
            return true;
        }
        return false;
    }

    if (!creep.carry[mineral]) {
        return false;
    }

    // Room left after this pickup: take the same product from the other outputs before the
    // terminal trip (one trip for several labs: the outputs stand together).
    const free = creep.carryCapacity - _.sum(creep.carry);
    if (free >= TOP_UP_MIN) {
        const more = resultLabs(creep, ctx).find(l => l.mineralType === mineral && l.mineralAmount >= TOP_UP_MIN);
        if (more) {
            creep.memory.structureTarget = more.id;
            creep.memory.direction = 'Withdraw';
            creep.memory.mineralToMove = mineral;
            const withdrawResult = creep.withdraw(more, mineral);
            if (withdrawResult == ERR_NOT_IN_RANGE) {
                creep.travelTo(more, { maxRooms: 1, ignoreRoads: true });
            } else {
                clearInstructions(creep);
                clearTravelMemory(creep);
            }
            return true;
        }
    }

    if (creep.memory.storeProduced) {
        let labAmount = 9999;
        const boosting = n => !labView(creep).react.has(labView(creep)['lab' + n]);
        if (mineral == labView(creep).mineral1 && ctx.lab1 && boosting(1)) {
            labAmount = ctx.lab1.mineralAmount;
        } else if (mineral == labView(creep).mineral2 && ctx.lab2 && boosting(2)) {
            labAmount = ctx.lab2.mineralAmount;
        } else if (mineral == labView(creep).mineral3 && ctx.lab3 && boosting(3)) {
            labAmount = ctx.lab3.mineralAmount;
        }
        if (labAmount <= 2500) {
            return false;
        }
    }

    if (mineral == RESOURCE_GHODIUM && creep.room.controller.level == 8 && Memory.nukerList[creep.room.name].length) {
        const thisNuker = Game.getObjectById(Memory.nukerList[creep.room.name][0]);
        if (thisNuker && thisNuker.ghodiumCapacity > thisNuker.ghodium) {
            creep.memory.structureTarget = thisNuker.id;
            creep.memory.direction = 'Transfer';
            creep.memory.mineralToMove = RESOURCE_GHODIUM;
            if (creep.transfer(thisNuker, mineral) == ERR_NOT_IN_RANGE) {
                creep.travelTo(thisNuker, { maxRooms: 1, ignoreRoads: true });
            } else {
                clearInstructions(creep);
                clearTravelMemory(creep);
            }
            return true;
        }
    }

    const storage = creep.room.storage;
    const transferTarget = (shouldStoreOverflowInStorage(creep, mineral) && storage) ? storage : terminal;

    creep.memory.structureTarget = transferTarget.id;
    creep.memory.direction = 'Transfer';
    creep.memory.mineralToMove = mineral;
    if (creep.transfer(transferTarget, mineral) == ERR_NOT_IN_RANGE) {
        creep.travelTo(transferTarget, { maxRooms: 1, ignoreRoads: true });
    } else {
        clearInstructions(creep);
        clearTravelMemory(creep);
    }
    return true;
}

const TOP_UP_MIN = 100;

// ---------------------------------------------------------------- collection rounds
// Clearing labs used to be a trip a lab: a wrong mineral (10 of it, say) withdrawn from one lab and
// carried straight to the terminal, with 990 of room left and the next lab holding something else
// too; products only once one output reached a full load, from the first such lab in list order.
// A round now starts empty-handed when a lab holds the wrong mineral, or an output holds SWEEP_START
// of the product. It collects, while it has room: every wrong mineral, then the products, fullest
// first, and anything in a lab right beside it (TOP_UP_MIN+), several resources at once. Then it
// delivers each: a boost lab that wants the product (not reacting, short of its fill), the nuker for
// ghodium, else the terminal (the storage when the terminal is in overflow cleanup or cannot take it).
// Nothing else runs while a round is on (balancing, trimming, factory overflow). memory.sweep.
const SWEEP_START = 1000;
function sweepPickups(creep, ctx) {
    const results = new Set(resultLabs(creep, ctx).map(l => l.id));
    const out = [];
    for (let i = 0; i < ctx.labs.length; i++) {
        const lab = ctx.labs[i];
        if (!lab || !(lab.mineralAmount > 0) || !lab.mineralType) continue;
        if (lab.mineralType !== ctx.minerals[i]) out.push({ lab, res: lab.mineralType, amount: lab.mineralAmount, wrong: true });
        else if (results.has(lab.id)) out.push({ lab, res: lab.mineralType, amount: lab.mineralAmount, wrong: false });
    }
    return out;
}
function sweepTarget(creep, ctx, terminal, res, amount) {
    const view = labView(creep);
    // The product into a boost lab that holds it as its boost and is short (storeProduced).
    for (let i = 0; i < 3; i++) {
        const lab = ctx.labs[i];
        if (!lab || view.react.has(lab.id) || ctx.minerals[i] !== res) continue;
        if ((!lab.mineralType || lab.mineralType === res) && (lab.mineralAmount || 0) < 2500 && lab.store.getFreeCapacity(res) > 0) return lab;
    }
    if (res === RESOURCE_GHODIUM && creep.room.controller.level == 8 && Memory.nukerList && (Memory.nukerList[creep.room.name] || []).length) {
        const nuker = Game.getObjectById(Memory.nukerList[creep.room.name][0]);
        if (nuker && nuker.ghodiumCapacity > nuker.ghodium) return nuker;
    }
    const storage = creep.room.storage;
    const held = amount !== undefined ? amount : creep.store[res] || 0;
    if (terminal && !shouldStoreOverflowInStorage(creep, res) && terminal.store.getFreeCapacity(res) >= held) return terminal;
    if (storage && storage.store.getFreeCapacity(res) >= held) return storage;
    return terminal && terminal.store.getFreeCapacity(res) > 0 ? terminal : null;
}
function sweep(creep, ctx, terminal) {
    const m = creep.memory;
    const carried = Object.keys(creep.store).filter(r => creep.store[r] > 0);
    const picks = sweepPickups(creep, ctx);
    if (!m.sweep) {
        if (carried.length || m.priority === 'labWorkerNearDeath' || !sweepStart(picks)) return false;
        m.sweep = 1;
        clearInstructions(creep);
        m.movingOtherMineral = false;
    }
    const free = creep.store.getFreeCapacity ? creep.store.getFreeCapacity() : creep.carryCapacity - _.sum(creep.carry);
    // Collecting (1) until full or nothing is left to take, then delivering (2) until empty: it used to
    // go back for more with the second kind still in hand once the first was delivered.
    if (m.sweep === 1 && free > 0 && m.priority !== 'labWorkerNearDeath') {
        const next = nextPickup(creep, picks, carried.length > 0);
        if (next) {
            if (!creep.pos.isNearTo(next.lab)) {
                creep.travelTo(next.lab, { maxRooms: 1, ignoreRoads: true, range: 1 });
                return true;
            }
            if (creep.withdraw(next.lab, next.res) !== OK) return true;
            clearTravelMemory(creep);
            // This tick's move: on to the next lab, or (full, or nothing left) to the first drop-off.
            const got = Math.min(free, next.amount);
            const left = picks.filter(p => p !== next).concat(next.amount > got ? [Object.assign({}, next, { amount: next.amount - got })] : []);
            const after = free - got > 0 ? nextPickup(creep, left, true) : null;
            if (after) goTo(creep, after.lab);
            else {
                m.sweep = 2;
                const first = carried[0] || next.res;
                goTo(creep, sweepTarget(creep, ctx, terminal, first, first === next.res ? (creep.store[first] || 0) + got : undefined));
            }
            return true;
        }
    }
    if (!carried.length) {
        delete m.sweep;
        return false;
    }
    m.sweep = 2;
    const res = carried[0];
    const target = sweepTarget(creep, ctx, terminal, res);
    if (!target) {
        delete m.sweep;   // nowhere for it: deliverLeftovers / the watchdog see to it
        return false;
    }
    const result = creep.transfer(target, res);
    if (result === ERR_NOT_IN_RANGE) {
        creep.travelTo(target, { maxRooms: 1, ignoreRoads: true });
        return true;
    }
    if (result !== OK) {
        delete m.sweep;
        return false;
    }
    clearTravelMemory(creep);
    if (carried.length > 1) {
        // The next kind's drop-off, this tick, when it is somewhere else.
        goTo(creep, sweepTarget(creep, ctx, terminal, carried[1]));
    } else {
        // Empty: the round is over. Straight on to the next lab to clear, if any.
        delete m.sweep;
        const start = sweepStart(picks);
        if (start) {
            m.sweep = 1;
            goTo(creep, start.lab);
        }
    }
    return true;
}

// The pickup a round starts at: the biggest wrong mineral, else the fullest output with SWEEP_START.
function sweepStart(picks) {
    const wrong = picks.filter(p => p.wrong).sort((a, b) => b.amount - a.amount)[0];
    if (wrong) return wrong;
    const fullest = picks.filter(p => !p.wrong).sort((a, b) => b.amount - a.amount)[0];
    return fullest && fullest.amount >= SWEEP_START ? fullest : null;
}
// Next pickup while collecting: anything worth taking right beside it, else the biggest wrong mineral,
// else the fullest output (TOP_UP_MIN+ once it holds something).
function nextPickup(creep, picks, holding) {
    const worth = p => p.wrong || p.amount >= TOP_UP_MIN;
    const beside = picks.filter(p => worth(p) && creep.pos.isNearTo(p.lab)).sort((a, b) => b.wrong - a.wrong || b.amount - a.amount)[0];
    return beside || picks.filter(p => p.wrong).sort((a, b) => b.amount - a.amount)[0] ||
        picks.filter(p => !p.wrong && (p.amount >= TOP_UP_MIN || !holding)).sort((a, b) => b.amount - a.amount)[0] || null;
}
// Start walking to it this tick (after a withdraw or transfer: one move a tick besides the action).
function goTo(creep, target) {
    if (!target || !creep.pos) return;
    const near = typeof creep.pos.isNearTo === 'function' ? creep.pos.isNearTo(target)
        : typeof creep.pos.getRangeTo === 'function' ? creep.pos.getRangeTo(target) <= 1 : true;
    if (!near) creep.travelTo(target, { maxRooms: 1, ignoreRoads: true, range: 1 });
}
// This transfer leaves the creep empty: it held only this, and the target takes it all.
function emptiedInto(creep, target, res) {
    const held = Object.keys(creep.store).filter(r => creep.store[r] > 0);
    if (held.length !== 1 || held[0] !== res) return false;
    return !target.store || typeof target.store.getFreeCapacity !== 'function' || target.store.getFreeCapacity(res) >= creep.store[res];
}
// Emptied: on to the next job this tick. A lab to clear (sweepStart), else back to the terminal,
// where the next load comes from.
function headNext(creep, terminal) {
    const ctx = buildLabContext(creep);
    const start = sweepStart(sweepPickups(creep, ctx));
    if (start) {
        creep.memory.sweep = 1;
        goTo(creep, start.lab);
    } else goTo(creep, terminal);
}
// Output labs this tick: 6-10 and the reacting boost labs.
function resultLabs(creep, ctx) {
    const view = labView(creep);
    return [ctx.lab1, ctx.lab2, ctx.lab3].filter(l => l && view.react.has(l.id))
        .concat([ctx.lab6, ctx.lab7, ctx.lab8, ctx.lab9, ctx.lab10].filter(Boolean));
}

function shouldStoreOverflowInStorage(creep, resourceType) {
    if (!creep.memory.terminalOverflowUntil || Game.time > creep.memory.terminalOverflowUntil) {
        return false;
    }
    if (!resourceType || resourceType == RESOURCE_ENERGY) {
        return false;
    }
    return true;
}

// Starts only with empty hands: it used to run before the creep's own delivery and re-issue a
// storage withdraw every tick while loaded (ERR_FULL beside the storage -> step to the terminal,
// ERR_NOT_IN_RANGE one tile later -> step back), so a loaded lab worker paced between two tiles.
function moveStorageMineralsToTerminal(creep, storage, terminal, minTerminalFree) {
    const requiredFree = minTerminalFree || 25000;
    if (_.sum(creep.carry) > 0 || terminal.store.getFreeCapacity() < requiredFree) {
        return false;
    }
    // Overflow just pushed minerals into the storage: do not pull them straight back.
    if (shouldStoreOverflowInStorage(creep, RESOURCE_HYDROGEN)) {
        return false;
    }

    let hasNonEnergyResource = false;
    for (const resourceType in storage.store) {
        if (resourceType != RESOURCE_POWER && resourceType != RESOURCE_ENERGY && storage.store[resourceType] > 0) {
            hasNonEnergyResource = true;
            break;
        }
    }

    if (!hasNonEnergyResource) {
        return false;
    }

    let withdrawResult = "N/A";
    let moved;
    for (const resourceType in storage.store) {
        if (resourceType == RESOURCE_POWER || resourceType == RESOURCE_ENERGY || !storage.store[resourceType]) {
            continue;
        }
        moved = resourceType;
        withdrawResult = creep.withdraw(storage, resourceType);
        break;
    }

    if (withdrawResult == ERR_NOT_IN_RANGE) {
        creep.travelTo(storage, { maxRooms: 1, ignoreRoads: true });
        return true;
    }

    if (withdrawResult == OK) {
        // Loaded: the delivery is a plain transfer target from here on.
        creep.memory.structureTarget = terminal.id;
        creep.memory.direction = 'Transfer';
        creep.memory.mineralToMove = moved;
        creep.travelTo(terminal, { maxRooms: 1, ignoreRoads: true });
        return true;
    }

    return false;
}

function haulMineralContainer(creep, terminal) {
    const thisMineral = Game.getObjectById(Memory.mineralList[creep.room.name][0]);
    if (!thisMineral) {
        return false;
    }

    const nearbyContainer = thisMineral.pos.findInRange(FIND_STRUCTURES, 1, {
        filter: { structureType: STRUCTURE_CONTAINER }
    });

    // Same rule as moveStorageMineralsToTerminal: only with empty hands (a loaded creep used to
    // pace between the container and the terminal).
    if (_.sum(creep.carry) > 0 || !nearbyContainer.length || _.sum(nearbyContainer[0].store) < creep.carryCapacity) {
        return false;
    }

    let withdrawResult = "N/A";
    let moved;
    for (const resourceType in nearbyContainer[0].store) {
        if (!nearbyContainer[0].store[resourceType]) {
            continue;
        }
        if (resourceType == RESOURCE_ENERGY) {
            if (nearbyContainer[0].store[RESOURCE_ENERGY] < creep.carryCapacity) {
                continue;
            }
        }
        moved = resourceType;
        withdrawResult = creep.withdraw(nearbyContainer[0], resourceType);
        break;
    }

    if (withdrawResult == ERR_NOT_IN_RANGE) {
        creep.travelTo(nearbyContainer[0], { maxRooms: 1, ignoreRoads: true });
        return true;
    }

    if (withdrawResult == OK) {
        creep.memory.structureTarget = terminal.id;
        creep.memory.direction = 'Transfer';
        creep.memory.mineralToMove = moved;
        creep.travelTo(terminal, { maxRooms: 1, ignoreRoads: true });
        return true;
    }

    return false;
}

function fillNuker(creep, terminal) {
    const thisNuker = Game.getObjectById(Memory.nukerList[creep.room.name][0]);
    if (!thisNuker) {
        return false;
    }

    if (thisNuker.ghodiumCapacity > thisNuker.ghodium && !creep.carry[RESOURCE_GHODIUM] && terminal.store[RESOURCE_GHODIUM]) {
        creep.memory.structureTarget = terminal.id;
        creep.memory.direction = 'Withdraw';
        creep.memory.mineralToMove = RESOURCE_GHODIUM;
        return actOnTarget(creep, terminal);
    }

    if (thisNuker.ghodiumCapacity > thisNuker.ghodium && creep.carry[RESOURCE_GHODIUM]) {
        creep.memory.structureTarget = thisNuker.id;
        creep.memory.direction = 'Transfer';
        creep.memory.mineralToMove = RESOURCE_GHODIUM;
        return actOnTarget(creep, thisNuker);
    }

    if (thisNuker.ghodiumCapacity == thisNuker.ghodium && creep.carry[RESOURCE_GHODIUM]) {
        creep.memory.structureTarget = terminal.id;
        creep.memory.direction = 'Transfer';
        creep.memory.mineralToMove = RESOURCE_GHODIUM;
        return actOnTarget(creep, terminal);
    }

    return false;
}

function manageFactory(creep, terminal) {
    const thisFactory = Game.getObjectById(creep.memory.factory);
    if (!thisFactory) {
        return false;
    }
    // Being emptied to move (base.migrate): nothing goes in.
    if (baseMigrate.evacuating(thisFactory)) return false;

    const withdrawCandidates = [
        RESOURCE_UTRIUM_BAR,
        RESOURCE_LEMERGIUM_BAR,
        RESOURCE_ZYNTHIUM_BAR,
        RESOURCE_KEANIUM_BAR,
        RESOURCE_OXIDANT,
        RESOURCE_REDUCTANT,
        RESOURCE_PURIFIER
    ];

    for (let i = 0; i < withdrawCandidates.length; i++) {
        const res = withdrawCandidates[i];
        if (thisFactory.store[res] && thisFactory.store[res] >= creep.carryCapacity) {
            creep.memory.structureTarget = thisFactory.id;
            creep.memory.direction = 'Withdraw';
            creep.memory.mineralToMove = res;
            creep.memory.movingOtherMineral = true;
            return actOnTarget(creep, thisFactory);
        }
    }

    let roomMineral = '';
    if (Memory.mineralList[creep.room.name] && Memory.mineralList[creep.room.name].length > 0) {
        const mineralObj = Game.getObjectById(Memory.mineralList[creep.room.name][0]);
        if (mineralObj) {
            roomMineral = mineralObj.mineralType;
        }
    }

    if (!roomMineral) {
        return false;
    }

    let terminalLimit = 40000;
    const freeRoom = terminal.store.getFreeCapacity();
    if (freeRoom <= 5000) {
        terminalLimit = 3000;
    } else if (freeRoom <= 50000) {
        terminalLimit = 20000;
    }

    const factoryFree = thisFactory.store.getFreeCapacity();
    if (terminal.store[roomMineral] && terminal.store[roomMineral] > terminalLimit && NotOverLimit(terminal) && thisFactory.store[RESOURCE_ENERGY] >= 200) {
        // Room for the load with FACTORY_OVERFLOW_FREE left: the overflow cleanup would take it out.
        if (factoryFree - creep.carryCapacity < FACTORY_OVERFLOW_FREE) {
            return false;
        }
        creep.memory.structureTarget = terminal.id;
        creep.memory.direction = 'Withdraw';
        creep.memory.mineralToMove = roomMineral;
        creep.memory.movingOtherMineral = true;
        creep.memory.otherMineralTarget = thisFactory.id;
        return actOnTarget(creep, terminal);
    }

    return false;
}

function handleMovementCoordination(creep) {
    let talkingCreeps = creep.pos.findInRange(FIND_MY_CREEPS, 1, {
        filter: (thisCreep) => (creep.id != thisCreep.id && thisCreep.saying)
    });

    if (talkingCreeps.length) {
        const coords = talkingCreeps[0].saying.split(";");
        if (coords.length == 2 && creep.pos.x == parseInt(coords[0]) && creep.pos.y == parseInt(coords[1])) {
            const thisDirection = creep.pos.getDirectionTo(talkingCreeps[0].pos);
            creep.move(thisDirection);
            creep.say("\uD83D\uDCA6", true);
        }
    }

    if (Game.flags[creep.room.name + "RoomOperator"]) {
        talkingCreeps = creep.pos.findInRange(FIND_MY_POWER_CREEPS, 1, {
            filter: (thisCreep) => (creep.id != thisCreep.id && thisCreep.saying)
        });

        if (talkingCreeps.length) {
            const coords = talkingCreeps[0].saying.split(";");
            if (coords.length == 2 && creep.pos.x == parseInt(coords[0]) && creep.pos.y == parseInt(coords[1])) {
                const thisDirection = creep.pos.getDirectionTo(talkingCreeps[0].pos);
                creep.move(thisDirection);
                creep.say("\uD83D\uDCA6", true);
            }
        }
    }
}







function debugSay(creep, message) {
    if (!creep || !message) {
        return;
    }
    speech.say(creep, message, false);
}

creep_labWorker.balanceTerminal = balanceTerminal;
module.exports = creep_labWorker;
module.exports.sweep = sweep;
module.exports.SWEEP_START = SWEEP_START;
