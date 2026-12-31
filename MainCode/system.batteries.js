// system.batteries — RCL8 rooms bank surplus energy as batteries in their factory, crack them back
// when energy runs low, and ship batteries instead of energy to rooms that can crack them.
//
// A battery holds 10 energy in one unit of space: 600 energy make 50 (COMMODITIES[RESOURCE_BATTERY]),
// 50 crack back into 500 (COMMODITIES[RESOURCE_ENERGY]), one produce() every 10 ticks either way, so
// a factory makes at most 60 energy a tick into batteries and cracks at most 50 a tick back. Making
// them loses a sixth; the space they save is 10x, and a terminal send costs the same per unit, so a
// battery travels for a tenth of what its energy would.
//
// "Liquid" is what a room spends from: storage + terminal energy (the energyFlow bank). The reserve is
// system.energyFlow.RESERVE (250k at RCL8) plus any watch stockpile (system.siegeWatch.extraReserve).
// Per room (Memory.batteries[room]: 'make' | 'crack' | absent), with hysteresis:
//   make   RCL8 with a factory, not defending: liquid above reserve + MAKE_ABOVE (350k), until it
//          falls to reserve + MAKE_STOP (300k) or the stockpile reaches BATTERY_TARGET (50k
//          batteries, 500k energy). A tight storage (under STORAGE_TIGHT free) keeps making up to
//          BATTERY_CAP: batteries take a tenth of the room. A profitable room (income beats spending
//          by PROFIT_MIN a tick, energyFlow) with an outlet makes SELL_STOCK more, for sale: forSale
//          (above BATTERY_TARGET) is sold on the market (system.market.sellBatteries) or, where
//          minerals are kept (shardX), given to the allies when they ask (system.allies).
//   crack  any room with a factory and batteries: liquid under the reserve (where energyFlow starts
//          cutting spending and lean spawning sets in), until it is back at reserve + CRACK_STOP
//          (275k). Defending (guard boosts staged, or under attack): under reserve + DEFEND_BELOW
//          (300k), back to reserve + DEFEND_STOP, since towers burn energy faster than 50 a tick
//          can return it. Cracking stops short of the make band, so the two never alternate.
// The factory runs from manageFactoryOperations (system.industry); the lab worker hauls (haulTask):
// batteries out of the factory while not cracking, batteries in and energy out while cracking, and
// energy in while making when the mules have not kept it fed. While cracking nothing fills the
// factory with energy (factoryEnergyCap 0: mules, operators).
//
// Moving energy between rooms (the energy queue, Memory.energyNeedRooms, market.FindBuyers):
//   - A room's batteries count toward its storage target there (stockCredit, 10 energy each), so a
//     room holding batteries cracks its own before it asks; not while defending, or once its liquid
//     is under RECEIVE_MIN_LIQUID (it needs energy faster than it can crack).
//   - The head of the queue gets batteries instead of energy when it can crack them (receives: RCL8,
//     a factory, under RECEIVE_CAP batteries, not defending, liquid at RECEIVE_MIN_LIQUID or more)
//     and some room has batteries to spare (spare: above DONOR_KEEP, in its terminal, terminal off
//     cooldown, not cracking or asking itself). Energy donors leave such a room to the battery donors
//     (awaitsBatteries). A send is up to BATCH batteries (50k energy's worth).

const BATTERY_ENERGY = 10;          // energy one battery cracks into
const MAKE_ENERGY = 600;            // energy per produce(RESOURCE_BATTERY)
const MAKE_YIELD = 50;              // batteries per produce
const CRACK_BATTERIES = 50;         // batteries per produce(RESOURCE_ENERGY)
const CRACK_YIELD = 500;            // energy per crack
const MAKE_ABOVE = 100000;          // liquid above reserve + this: start making
const MAKE_STOP = 50000;            // liquid under reserve + this: stop
const BATTERY_TARGET = 50000;       // stockpile goal (500k energy's worth)
const BATTERY_CAP = 100000;         // with the storage tight; also the keep floor (system.mineralBudget)
const STORAGE_TIGHT = 200000;       // storage free under this: keep making past the target
const SELL_STOCK = 25000;           // a profitable room makes this many more, to sell (forSale)
const KEEP_MAX = BATTERY_CAP + SELL_STOCK;   // the mineral budget's keep floor
const PROFIT_MIN = 5;               // income above spending (energy a tick) that makes a room profitable
const CRACK_STOP = 25000;           // cracking: back at reserve + this, stop
const DEFEND_BELOW = 50000;         // defending: crack under reserve + this...
const DEFEND_STOP = 100000;         // ...back to reserve + this
const FEED_BELOW = 2000;            // making: factory energy under this is topped up by the lab worker
const LOAD_BELOW = 1000;            // cracking: factory batteries under this are topped up
const RECEIVE_CAP = 20000;          // batteries a requesting room may hold and still be sent more
const RECEIVE_MIN_LIQUID = 50000;   // under this a room needs energy, not batteries
const DONOR_KEEP = 10000;           // batteries a donor keeps
const BATCH = 5000;                 // batteries per send
const MIN_BATCH = 1000;
const TERMINAL_FLOOR = 5000;        // terminal energy a donor keeps after paying for the send

function amount(s, res) {
    return (s && s.store && s.store[res]) || 0;
}
function factoryOf(room) {
    const ids = Memory.factoryList && Memory.factoryList[room.name];
    const f = ids && ids.length ? Game.getObjectById(ids[0]) : null;
    return f && f.store ? f : null;
}
function liquid(room) {
    return amount(room.storage, RESOURCE_ENERGY) + amount(room.terminal, RESOURCE_ENERGY);
}
// Batteries the room holds (storage, terminal, factory).
function stock(room) {
    return amount(room.storage, RESOURCE_BATTERY) + amount(room.terminal, RESOURCE_BATTERY) + amount(factoryOf(room), RESOURCE_BATTERY);
}
function reserve(room) {
    const level = (room.controller && room.controller.level) || 0;
    return require('system.energyFlow').RESERVE(level) + require('system.siegeWatch').extraReserve(room);
}
function defending(room) {
    return !!require('system.guardBoosts').roomState(room.name) || (Memory.roomsUnderAttack || []).includes(room.name);
}
function mine(room) {
    return !!(room && room.controller && room.controller.my);
}
// A factory this room may use: its own, standing, not being emptied to move, the room not retiring.
function usable(room) {
    if (!mine(room) || !room.storage) return null;
    const f = factoryOf(room);
    if (!f || require('base.migrate').evacuating(f) || require('system.retire').retiring(room.name)) return null;
    return f;
}

let pruned = -1;
function state() {
    const s = Memory.batteries || (Memory.batteries = {});
    // Rooms lost: their modes go.
    if (Game.time % 1000 === 0 && pruned !== Game.time) {
        pruned = Game.time;
        for (const name of Object.keys(s)) if (!mine(Game.rooms[name])) delete s[name];
    }
    return s;
}

// Somewhere for spare batteries to go: the allies (shardX), else the market.
function outlet() {
    return require('system.allies').trading() || require('runtime.world').maySell(RESOURCE_BATTERY);
}
// Income beats spending: harvested less spawning, upgrading, building and repairing (energyFlow's
// averages), by PROFIT_MIN a tick or more. Battery making is not counted as spending there.
function profitable(room) {
    const flow = require('system.energyFlow');
    const e = Memory.energyFlow && Memory.energyFlow[room.name];
    if (!e || !(e.n >= flow.MIN_SAMPLES)) return false;
    return e.in - e.sp - e.up - e.bu - e.re >= PROFIT_MIN;
}
// Batteries the room makes up to: the stockpile (more with a tight storage), and SELL_STOCK more in a
// profitable room with somewhere to sell them.
function goalOf(room) {
    const base = room.storage.store.getFreeCapacity() < STORAGE_TIGHT ? BATTERY_CAP : BATTERY_TARGET;
    return base + (profitable(room) && outlet() ? SELL_STOCK : 0);
}
// Batteries the room may sell or trade away: above BATTERY_TARGET, not while it cracks them, defends,
// or asks for energy.
function forSale(room) {
    if (!mine(room) || defending(room) || modeOf(room.name) === 'crack' ||
        (Memory.energyNeedRooms || []).includes(room.name)) return 0;
    return Math.max(0, stock(room) - BATTERY_TARGET);
}

// 'make', 'crack' or null; updates the room's mode (hysteresis).
function mode(room) {
    const s = state();
    const f = usable(room);
    if (!f) {
        delete s[room.name];
        return null;
    }
    const now = liquid(room), have = stock(room), base = reserve(room);
    const defend = defending(room);
    const crackBelow = defend ? base + DEFEND_BELOW : base, crackStop = base + (defend ? DEFEND_STOP : CRACK_STOP);
    const goal = goalOf(room);
    let m = s[room.name] || null;
    if (m === 'crack' && (now >= crackStop || have <= 0)) m = null;
    if (m === 'make' && (defend || now < base + MAKE_STOP || have >= goal || room.controller.level < 8)) m = null;
    if (!m && have > 0 && now < crackBelow) m = 'crack';
    if (!m && !defend && room.controller.level >= 8 && now > base + MAKE_ABOVE && have < goal) m = 'make';
    if (m) s[room.name] = m;
    else delete s[room.name];
    return m;
}
function modeOf(roomName) {
    return state()[roomName] || null;
}

const MODE_LOOK = 5;
// The factory's turn (system.industry.manageFactoryOperations). Returns the produce() result or null.
function runFactory(room) {
    // While it cools down it can do nothing about its mode: looked at every MODE_LOOK ticks then (haulers follow it).
    const f = factoryOf(room);
    if (f && f.cooldown && Game.time % MODE_LOOK) return null;
    const m = mode(room);
    if (!m || !f || f.cooldown) return null;
    if (m === 'make' && amount(f, RESOURCE_ENERGY) >= MAKE_ENERGY && f.store.getFreeCapacity() >= MAKE_YIELD) {
        return f.produce(RESOURCE_BATTERY);
    }
    if (m === 'crack' && amount(f, RESOURCE_BATTERY) >= CRACK_BATTERIES && f.store.getFreeCapacity() >= CRACK_YIELD) {
        return f.produce(RESOURCE_ENERGY);
    }
    return null;
}

// Energy the mules and operators fill the factory to: none while cracking (it is being emptied of
// energy) or under attack (the storage's is the towers'), else the usual 10k.
const FACTORY_ENERGY = 10000;
function factoryEnergyCap(room) {
    return room && (modeOf(room.name) === 'crack' || (Memory.roomsUnderAttack || []).includes(room.name)) ? 0 : FACTORY_ENERGY;
}

// Where batteries or energy taken out of the factory go: the storage, else the terminal.
function putAway(room, res, n) {
    for (const s of [room.storage, room.terminal]) {
        if (s && s.store.getFreeCapacity(res) >= n && !require('base.migrate').evacuating(s)) return s;
    }
    return null;
}

// The lab worker's next battery move: { from, to, resource, amount } or null. carry: its capacity.
function haulTask(room, carry) {
    const f = usable(room);
    if (!f) return null;
    const m = modeOf(room.name);
    const load = Math.max(1, Math.min(carry, 1000));
    if (m === 'crack') {
        // The cracked energy out first: it is what the room is short of.
        const energy = amount(f, RESOURCE_ENERGY);
        if (energy >= load) {
            const to = putAway(room, RESOURCE_ENERGY, Math.min(carry, energy));
            if (to) return { from: f, to, resource: RESOURCE_ENERGY, amount: Math.min(carry, energy) };
        }
        if (amount(f, RESOURCE_BATTERY) < LOAD_BELOW && f.store.getFreeCapacity() >= carry) {
            // The storage's first: the terminal keeps its batteries for sends.
            const from = [room.storage, room.terminal].find(s => amount(s, RESOURCE_BATTERY) > 0);
            if (from) return { from, to: f, resource: RESOURCE_BATTERY, amount: Math.min(carry, amount(from, RESOURCE_BATTERY)) };
        }
        return null;
    }
    const made = amount(f, RESOURCE_BATTERY);
    if (made >= load) {
        const to = putAway(room, RESOURCE_BATTERY, Math.min(carry, made));
        if (to) return { from: f, to, resource: RESOURCE_BATTERY, amount: Math.min(carry, made) };
    }
    if (m === 'make' && amount(f, RESOURCE_ENERGY) < FEED_BELOW && amount(room.storage, RESOURCE_ENERGY) >= carry &&
        f.store.getFreeCapacity() >= carry + FACTORY_FREE) {
        return { from: room.storage, to: f, resource: RESOURCE_ENERGY, amount: carry };
    }
    return null;
}
// A room under attack, cracking and with under DRY liquid: one repairer with empty hands hauls for the factory too (creep.repair).
// The lab worker, alone at it, has the boost labs first. shardX W1N9 (9838612, 2026-12-30): 80 energy in the storage, 5,478 cracked
// in the factory, no batteries loaded, 32,000 in the storage, and two repairers standing by with nothing to repair with.
// memory.haul = { to, res } while it carries something. True when it handled the creep.
const DRY = 20000;
function helpHaul(creep) {
    if (!creep.store) return false;
    const m = creep.memory, room = creep.room, carried = res => creep.store[res] || 0;
    if (!m.haul && carried(RESOURCE_BATTERY) > 0 && room.storage) m.haul = { to: room.storage.id, res: RESOURCE_BATTERY };
    if (m.haul) {
        const to = Game.getObjectById(m.haul.to), res = m.haul.res;
        if (carried(res) > 0 && to) {
            const result = creep.transfer(to, res);
            if (result === ERR_NOT_IN_RANGE) { creep.travelTo(to, { range: 1, maxRooms: 1 }); return true; }
            delete m.haul;
            return result === OK;
        }
        delete m.haul;
    }
    if (creep.store.getUsedCapacity() > 0 || !(Memory.roomsUnderAttack || []).includes(room.name) || modeOf(room.name) !== 'crack' || liquid(room) >= DRY) return false;
    const idle = room.find(FIND_MY_CREEPS).filter(c => c.memory && c.memory.priority === 'repair' && !c.spawning && (c.memory.haul || !c.store.getUsedCapacity()));
    if (idle.some(c => c.name < creep.name)) return false;
    const task = haulTask(room, creep.store.getCapacity());
    if (!task) return false;
    const result = creep.withdraw(task.from, task.resource, task.amount);
    if (result === ERR_NOT_IN_RANGE) { creep.travelTo(task.from, { range: 1, maxRooms: 1 }); return true; }
    if (result !== OK) return false;
    m.haul = { to: task.to.id, res: task.resource };
    creep.travelTo(task.to, { range: 1, maxRooms: 1 });
    return true;
}
const FACTORY_FREE = 2000;   // creep.labWorker's FACTORY_OVERFLOW_FREE: a fill never trips its cleanup

// Energy's worth of the room's batteries counted toward its storage target in the energy queue
// (system.rooms): only where it can crack them, not while defending, and not once it is nearly dry.
function stockCredit(room) {
    if (!usable(room) || defending(room) || liquid(room) < RECEIVE_MIN_LIQUID) return 0;
    return stock(room) * BATTERY_ENERGY;
}

// Can this room be sent batteries instead of energy?
function receives(room) {
    if (!room || !mine(room) || room.controller.level < 8 || !room.terminal || !usable(room)) return false;
    if (require('base.migrate').evacuating(room.terminal) || defending(room)) return false;
    return liquid(room) >= RECEIVE_MIN_LIQUID && stock(room) < RECEIVE_CAP;
}

// Batteries this room can send now (its terminal's, above DONOR_KEEP overall), or 0.
function spare(room) {
    if (!mine(room) || !room.terminal || room.terminal.cooldown || require('system.retire').retiring(room.name)) return 0;
    if (modeOf(room.name) === 'crack' || (Memory.energyNeedRooms || []).includes(room.name)) return 0;
    if (amount(room.terminal, RESOURCE_ENERGY) < TERMINAL_FLOOR) return 0;
    const n = Math.min(amount(room.terminal, RESOURCE_BATTERY), stock(room) - DONOR_KEEP);
    return n >= MIN_BATCH ? n : 0;
}

let donorCache = { t: -1, rooms: [] };
function donors() {
    if (donorCache.t === Game.time) return donorCache.rooms;
    const out = [];
    for (const name in Game.rooms) if (spare(Game.rooms[name]) > 0) out.push(Game.rooms[name]);
    donorCache = { t: Game.time, rooms: out };
    return out;
}

// Will the queue head be served batteries by some other room this tick? Energy donors skip it then.
function awaitsBatteries(targetName) {
    const target = Game.rooms[targetName];
    return receives(target) && donors().some(r => r.name !== targetName && spare(r) > 0);
}

// Send batteries from this room to the queue head if both qualify. True when sent.
function serve(room, targetName) {
    if (!targetName || targetName === room.name) return false;
    const target = Game.rooms[targetName];
    if (!receives(target)) return false;
    const have = spare(room);
    const n = Math.min(BATCH, have, RECEIVE_CAP - stock(target),
        target.terminal.store.getFreeCapacity() - 10000);
    if (n < MIN_BATCH) return false;
    const cost = Game.market.calcTransactionCost(n, room.name, targetName);
    if (amount(room.terminal, RESOURCE_ENERGY) - cost < TERMINAL_FLOOR) return false;
    if (room.terminal.send(RESOURCE_BATTERY, n, targetName, room.name + ' batteries') !== OK) return false;
    donorCache.t = -1;   // its terminal is on cooldown now
    return true;
}

// Console: batteries() — each room's mode, liquid energy and battery stock.
function report() {
    const lines = ['Batteries (liquid = storage + terminal energy):'];
    for (const name of Object.keys(Game.rooms).sort()) {
        const room = Game.rooms[name];
        if (!usable(room)) continue;
        lines.push('  ' + name + ': ' + (modeOf(name) || 'idle') + ', liquid ' + liquid(room) + ', batteries ' + stock(room) +
            ' (' + stock(room) * BATTERY_ENERGY + ' energy), reserve ' + reserve(room));
    }
    console.log(lines.join('\n'));
    return lines.length - 1 + ' rooms';
}

module.exports = { profitable, goalOf, forSale, outlet, SELL_STOCK, KEEP_MAX, usable, mode, modeOf, runFactory, factoryEnergyCap, haulTask, helpHaul, DRY, stockCredit, receives, spare, awaitsBatteries, serve, report,
    stock, liquid, BATTERY_ENERGY, BATTERY_TARGET, BATTERY_CAP, MAKE_ABOVE, MAKE_STOP, CRACK_STOP, RECEIVE_CAP,
    RECEIVE_MIN_LIQUID, DONOR_KEEP, BATCH, FACTORY_ENERGY };
