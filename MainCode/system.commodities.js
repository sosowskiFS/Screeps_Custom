// system.commodities — Seasonal World only: score from commodities sold to NPC traders.
//
// The season (from 2026-12-01): every unit of a commodity sold to an NPC trader's buy order scores,
// higher-level commodities more. A trader buys only from terminals connected to its room (a chain
// of active terminal nodes: Game.market.getAllOrders(filter, roomName) lists only those orders).
// No power banks this season (system.observers skips them): the highway rooms are for deposits.
//
//   intel     every visible highway room (scouts, observers, miners passing) has its deposits
//             recorded: Memory.deposits[room] = { t, nest, list: [{ id, x, y, type, cd, decay }] }
//   scouting  a home with a terminal and no observer sends a 1-MOVE scout round the highway rooms
//             within SCOUT_RANGE whose intel is older than STALE (creep.farScout), every SCOUT_EVERY
//   mining    a deposit still quick to harvest (lastCooldown under MAX_COOLDOWN), in a room without a
//             nest, gets a FarMineral flag of the nearest home within MAX_ROUTE that has a terminal
//             and a free flag slot; that home spawns one deposit miner per flag (creep.farMining
//             'farMineralMiner', unloading into the terminal; it removes the flag when the deposit
//             slows down or is gone)
//   factory   each room makes the best product it holds every input for (plan(): highest level the
//             factory can make, deposit goods before bars, bars only from minerals above
//             MINERAL_KEEP); the lab worker hauls inputs in and products out (haulTask)
//   selling   every SELL_EVERY ticks each terminal sells one product into the best connected NPC
//             buy order. Products are what plan() makes (not raw deposits or minerals), held back
//             while this room's factory can still use them for something it has the rest of.
// Memory.settings.commodities = false switches all of it off.
const MAX_COOLDOWN = 28;        // creep.farMining gives a deposit up at this lastCooldown
const MAX_ROUTE = 5;            // rooms from home to a deposit (a loaded miner: ~50 ticks a room)
const MIN_CAPACITY = 1300;      // energy capacity for a 2-set deposit miner (spawn.BuildFarCreeps)
const MINER_FLAGS = ['FarMineral', 'FarMineral2', 'FarMineral3'];
const ROLE = 'farMineralMiner';
const RECORD_EVERY = 20;        // re-record a visible highway room at most this often
const INTEL_TTL = 30000;        // forget a room's deposits after this long unseen
const SCOUT_RANGE = 5;          // highway rooms this far (linear) from home are scouted
const SCOUT_EVERY = 3000;       // ticks between deposit scouts per home
const STALE = 3000;             // intel older than this is worth a look
const MAX_SCOUT_TARGETS = 20;
const PLAN_EVERY = 50;          // ticks between product choices per room
const RUNS_STOCKED = 10;        // factory inputs hauled in: enough for this many runs...
const STOCK_CAP = 5000;         // ...but at most this much of one input
const OUT_MIN = 200;            // products taken out of the factory once this many (or a full load)
const FACTORY_ENERGY_MIN = 2000;  // storage + terminal energy a room keeps when feeding its factory
const MINERAL_KEEP = 5000;      // base minerals kept back from bars (labs, the nuker)
const SELL_EVERY = 20;
const SELL_MIN = 20;            // the smallest lot worth a deal (a level-1+ product: any)
const SELL_ENERGY_RESERVE = 2000;   // terminal energy kept back from transaction costs
const MAX_DEALS = 8;            // per run (the game allows 10 a tick)

function world() {
    return require('runtime.world');
}

function enabled() {
    return world().isSeason() && !(Memory.settings && Memory.settings.commodities === false);
}

function intel() {
    return Memory.deposits || (Memory.deposits = {});
}

function coords(name) {
    const m = /^([WE])(\d+)([NS])(\d+)$/.exec(name || '');
    return m ? [+m[2], +m[4]] : null;
}

function isHighway(name) {
    const c = coords(name);
    return !!c && (c[0] % 10 === 0 || c[1] % 10 === 0);
}

function amount(s, res) {
    return (s && s.store && s.store[res]) || 0;
}

function factoryOf(room) {
    const ids = Memory.factoryList && Memory.factoryList[room.name];
    const f = ids && ids.length ? Game.getObjectById(ids[0]) : null;
    return f && f.store ? f : null;
}

function mine(room) {
    return !!(room && room.controller && room.controller.my);
}

// ---------------------------------------------------------------- intel and deposit flags

// Rooms of ours that can mine deposits: a terminal to unload into and energy for a miner.
function homes() {
    const out = [];
    for (const name in Game.rooms) {
        const room = Game.rooms[name];
        if (mine(room) && room.terminal && room.terminal.my !== false && room.energyCapacityAvailable >= MIN_CAPACITY) out.push(room);
    }
    return out;
}

function routeLength(from, to) {
    if (from === to) return 0;
    const route = Game.map.findRoute(from, to);
    return route === ERR_NO_PATH || !Array.isArray(route) ? Infinity : route.length;
}

// A deposit miner flag of any home in this room?
function flagged(roomName) {
    for (const name in Game.flags) {
        const flag = Game.flags[name];
        if (flag.pos.roomName === roomName && /FarMineral\d?$/.test(name)) return true;
    }
    return false;
}

function freeSlot(homeName) {
    return MINER_FLAGS.map(f => homeName + f).find(name => !Game.flags[name]);
}

// The home a deposit room is mined from: the nearest by route within MAX_ROUTE with a free slot.
function homeFor(roomName, candidates = homes()) {
    let best, bestLength = Infinity;
    for (const room of candidates) {
        if (!freeSlot(room.name) || Game.map.getRoomLinearDistance(room.name, roomName) > MAX_ROUTE) continue;
        if (require('system.badRooms').isBad(roomName)) continue;
        const length = routeLength(room.name, roomName);
        if (length <= MAX_ROUTE && length < bestLength) { best = room; bestLength = length; }
    }
    return best;
}

// Record a visible highway room's deposits, and flag one for mining when it is worth it.
function record(room) {
    const deposits = typeof FIND_DEPOSITS === 'undefined' ? [] : room.find(FIND_DEPOSITS);
    // A raider nest (or anything else hostile and built) makes the room no place for a miner.
    const nest = room.find(FIND_HOSTILE_STRUCTURES).length > 0;
    const entry = {
        t: Game.time,
        nest: nest || undefined,
        list: deposits.map(d => ({ id: d.id, x: d.pos.x, y: d.pos.y, type: d.depositType, cd: d.lastCooldown || 0, decay: d.ticksToDecay })),
    };
    intel()[room.name] = entry;
    if (nest || flagged(room.name)) return entry;
    const best = deposits.filter(d => (d.lastCooldown || 0) < MAX_COOLDOWN).sort((a, b) => (a.lastCooldown || 0) - (b.lastCooldown || 0))[0];
    if (!best) return entry;
    const home = homeFor(room.name);
    if (!home) return entry;
    const flagName = freeSlot(home.name);
    if (room.createFlag(best.pos.x, best.pos.y, flagName) === flagName) {
        console.log('[commodities] ' + home.name + ' mines the ' + best.depositType + ' deposit in ' + room.name + ' (' + flagName + ')');
    }
    return entry;
}

function observe() {
    const known = intel();
    for (const name in Game.rooms) {
        if (!isHighway(name)) continue;
        const entry = known[name];
        if (entry && Game.time - entry.t < RECORD_EVERY) continue;
        record(Game.rooms[name]);
    }
    if (Game.time % 1000 === 0) {
        for (const name in known) if (Game.time - known[name].t > INTEL_TTL) delete known[name];
    }
}

// ---------------------------------------------------------------- spawning

// Highway rooms around a home worth a scout's look, in a walking order (nearest next).
function scoutTargets(homeName) {
    const c = coords(homeName);
    if (!c) return [];
    const m = /^([WE])\d+([NS])\d+$/.exec(homeName);
    const stale = [];
    for (let dx = -SCOUT_RANGE; dx <= SCOUT_RANGE; dx++) {
        for (let dy = -SCOUT_RANGE; dy <= SCOUT_RANGE; dy++) {
            const x = c[0] + dx, y = c[1] + dy;
            if (x < 0 || y < 0 || (x % 10 !== 0 && y % 10 !== 0)) continue;
            const name = m[1] + x + m[2] + y;
            const entry = intel()[name];
            if (!entry || Game.time - entry.t > STALE) stale.push(name);
        }
    }
    const tour = [];
    let at = homeName;
    while (stale.length && tour.length < MAX_SCOUT_TARGETS) {
        let bestIndex = 0, bestDistance = Infinity;
        stale.forEach((name, i) => {
            const d = Game.map.getRoomLinearDistance(at, name);
            if (d < bestDistance) { bestDistance = d; bestIndex = i; }
        });
        at = stale.splice(bestIndex, 1)[0];
        tour.push(at);
    }
    return tour;
}

function scoutState() {
    return Memory.depositScouts || (Memory.depositScouts = {});
}

// Spawning hook (system.spawning): a deposit miner for each of this home's flags without one, else
// now and then a scout for the highway rooms around it. True when this spawn was used.
function spawn(spawnObj, room, energyIndex) {
    if (!enabled() || !mine(room)) return false;
    if (spawnMiner(spawnObj, room, energyIndex)) return true;
    if (!room.terminal) return false;   // nothing to mine into yet
    if (Memory.observerList && Memory.observerList[room.name] && Memory.observerList[room.name].length) return false;
    if (Game.time - (scoutState()[room.name] || -Infinity) < SCOUT_EVERY) return false;
    if (!require('runtime.cpuGovernor').allows('scouting')) return false;
    const targets = scoutTargets(room.name);
    if (!targets.length) {
        scoutState()[room.name] = Game.time;
        return false;
    }
    require('spawn.BuildInstruction').run(spawnObj, 'farScout', targets, energyIndex, room.name);
    if (!global.isSpawnBusy(spawnObj)) return false;
    scoutState()[room.name] = Game.time;
    return true;
}

function minersFor(flagName) {
    const live = Object.values(Game.creeps).filter(c => c.memory && c.memory.priority === ROLE && c.memory.targetFlag === flagName).length;
    const pending = require('runtime.cache').pendingCreeps().filter(c => c.memory && c.memory.priority === ROLE && c.memory.targetFlag === flagName).length;
    return live + pending;
}

function spawnMiner(spawnObj, room, energyIndex) {
    if (!room.terminal || room.energyCapacityAvailable < MIN_CAPACITY) return false;
    if ((Memory.roomsUnderAttack || []).indexOf(room.name) !== -1) return false;
    if (!require('spawn.essentials').ok(room)) return false;
    for (const suffix of MINER_FLAGS) {
        const flag = Game.flags[room.name + suffix];
        if (!flag || minersFor(flag.name) > 0) continue;
        const body = require('spawn.BuildFarCreeps').depositMinerBody(room.energyCapacityAvailable);
        const cost = body.reduce((n, p) => n + BODYPART_COST[p], 0);
        if (cost > (Memory.CurrentRoomEnergy[energyIndex] || 0)) return false;
        const result = spawnObj.spawnCreep(body, 'depositMiner_' + spawnObj.name + '_' + Game.time, {
            memory: {
                priority: ROLE, destination: flag.pos.roomName, homeRoom: room.name, fromSpawn: spawnObj.id,
                storageSource: room.terminal.id, deathWarn: body.length * 5, targetFlag: flag.name,
            },
        });
        if (result !== OK) return false;
        Memory.CurrentRoomEnergy[energyIndex] -= cost;
        global.setSpawnBusy(spawnObj);
        return true;
    }
    return false;
}

// ---------------------------------------------------------------- factory

const BASE = () => new Set([RESOURCE_HYDROGEN, RESOURCE_OXYGEN, RESOURCE_UTRIUM, RESOURCE_LEMERGIUM,
    RESOURCE_KEANIUM, RESOURCE_ZYNTHIUM, RESOURCE_CATALYST, RESOURCE_GHODIUM]);
const RAW = () => new Set([RESOURCE_SILICON, RESOURCE_METAL, RESOURCE_BIOMASS, RESOURCE_MIST]);

function recipes() {
    return typeof COMMODITIES !== 'undefined' ? COMMODITIES : {};
}

// A product worth making and selling: not energy, batteries (system.batteries), or a base mineral
// back out of its bar.
function isProduct(res) {
    if (!recipes()[res] || res === RESOURCE_ENERGY || res === RESOURCE_BATTERY) return false;
    return !BASE().has(res) && !RAW().has(res);
}

function levelOf(res) {
    const r = recipes()[res];
    return (r && r.level) || 0;
}

// Made from a raw deposit (wire, cell, alloy, condensate and up)?
function depositChain(res) {
    const r = recipes()[res];
    return !!r && (r.level !== undefined || Object.keys(r.components || {}).some(c => RAW().has(c)));
}

// What this factory can make: products without a level, and those of its own level.
function canMake(factory, res) {
    const r = recipes()[res];
    return !!r && (r.level === undefined || r.level === (factory.level || 0));
}

function roomStock(room, res) {
    return amount(room.storage, res) + amount(room.terminal, res) + amount(factoryOf(room), res);
}

// Enough of everything for one run (minerals only above MINERAL_KEEP; energy only with
// FACTORY_ENERGY_MIN left in the room besides)?
function hasInputs(room, res) {
    const components = recipes()[res].components || {};
    for (const c in components) {
        const need = components[c];
        if (c === RESOURCE_ENERGY) {
            if (amount(factoryOf(room), c) < need && amount(room.storage, c) + amount(room.terminal, c) < need + FACTORY_ENERGY_MIN) return false;
        } else if (BASE().has(c)) {
            if (roomStock(room, c) - MINERAL_KEEP < need && amount(factoryOf(room), c) < need) return false;
        } else if (roomStock(room, c) < need) {
            return false;
        }
    }
    return true;
}

function rank(res) {
    return levelOf(res) * 10 + (depositChain(res) ? 2 : 0);
}

function planState() {
    return Memory.commodityPlans || (Memory.commodityPlans = {});
}

// The product this room's factory works on, or null. Re-chosen every PLAN_EVERY ticks, and as soon as
// the inputs for the current one run out.
function plan(room) {
    const f = factoryOf(room);
    if (!f) return null;
    const s = planState();
    const cur = s[room.name];
    if (cur && Game.time - cur.t < PLAN_EVERY && (cur.p === null || hasInputs(room, cur.p))) return cur.p;
    let best = null;
    for (const res in recipes()) {
        if (!isProduct(res) || !canMake(f, res) || !hasInputs(room, res)) continue;
        if (!best || rank(res) > rank(best)) best = res;
    }
    s[room.name] = { p: best, t: Game.time };
    return best;
}

// The factory's turn (system.industry): the produce() result, or null when it did nothing.
function runFactory(room) {
    if (!enabled() || !mine(room)) return null;
    const f = factoryOf(room);
    if (!f || f.cooldown) return null;
    const product = plan(room);
    if (!product) return null;
    const components = recipes()[product].components || {};
    for (const c in components) if (amount(f, c) < components[c]) return null;
    return f.produce(product);
}

function putAway(room, res, n) {
    for (const s of [room.terminal, room.storage]) {
        if (s && s.store.getFreeCapacity(res) >= n && !require('base.migrate').evacuating(s)) return s;
    }
    return null;
}

// The lab worker's next commodity move: { from, to, resource, amount } or null. carry: its capacity.
function haulTask(room, carry) {
    if (!enabled() || !mine(room) || !carry) return null;
    const f = factoryOf(room);
    if (!f || require('base.migrate').evacuating(f)) return null;
    const product = plan(room);
    const components = product ? recipes()[product].components || {} : {};
    // Out first: products made, and leftovers of an earlier plan.
    for (const res in f.store) {
        if (res === RESOURCE_ENERGY || res === RESOURCE_BATTERY || components[res]) continue;
        const have = amount(f, res);
        if (have <= 0 || (res === product && have < Math.min(carry, OUT_MIN))) continue;
        const n = Math.min(carry, have);
        const to = putAway(room, res, n);
        if (to) return { from: f, to, resource: res, amount: n };
    }
    // In: each input up to RUNS_STOCKED runs' worth (STOCK_CAP at most).
    for (const c in components) {
        const goal = Math.min(STOCK_CAP, components[c] * RUNS_STOCKED);
        const have = amount(f, c);
        if (have >= Math.max(components[c], goal / 2)) continue;
        const keep = c === RESOURCE_ENERGY ? FACTORY_ENERGY_MIN : BASE().has(c) ? MINERAL_KEEP : 0;
        const from = [room.terminal, room.storage].filter(s => s && amount(s, c) > 0).sort((a, b) => amount(b, c) - amount(a, c))[0];
        if (!from) continue;
        const spare = roomStock(room, c) - amount(f, c) - keep;
        const n = Math.min(carry, goal - have, amount(from, c), spare, f.store.getFreeCapacity());
        if (n > 0 && n >= Math.min(carry, components[c])) return { from, to: f, resource: c, amount: n };
    }
    return null;
}

// ---------------------------------------------------------------- selling

// Kept for this room's factory: an input of something it can make and holds the other inputs for.
function heldBack(room, res) {
    const f = factoryOf(room);
    if (!f) return false;
    for (const p in recipes()) {
        if (p === res || !isProduct(p) || !canMake(f, p)) continue;
        const components = recipes()[p].components || {};
        if (!components[res]) continue;
        if (Object.keys(components).every(c => c === res || c === RESOURCE_ENERGY || roomStock(room, c) >= components[c])) return true;
    }
    return false;
}

function sellable(room, res) {
    return isProduct(res) && !heldBack(room, res);
}

// The best connected buy order for a resource from this room: highest price, then nearest.
function bestBid(roomName, res) {
    const orders = Game.market.getAllOrders({ type: ORDER_BUY, resourceType: res }, roomName) || [];
    const connected = typeof Game.map.hasTerminalConnection === 'function'
        ? o => !o.roomName || Game.map.hasTerminalConnection(roomName, o.roomName) : () => true;
    let best = null, bestDistance = Infinity;
    for (const o of orders) {
        if (o.type !== ORDER_BUY || o.resourceType !== res || !(o.amount > 0) || !connected(o)) continue;
        const distance = o.roomName ? Game.map.getRoomLinearDistance(roomName, o.roomName) : 0;
        if (!best || o.price > best.price || (o.price === best.price && distance < bestDistance)) {
            best = o;
            bestDistance = distance;
        }
    }
    return best;
}

function sell() {
    if (!world().npcMarket()) return 0;
    const log = Memory.commoditySales || (Memory.commoditySales = []);
    let deals = 0;
    for (const name in Game.rooms) {
        if (deals >= MAX_DEALS) break;
        const room = Game.rooms[name];
        const t = mine(room) && room.terminal;
        if (!t || t.cooldown || t.my === false) continue;
        const goods = Object.keys(t.store).filter(res => sellable(room, res) && amount(t, res) >= (levelOf(res) > 0 ? 1 : SELL_MIN))
            .sort((a, b) => rank(b) - rank(a));
        for (const res of goods) {
            const bid = bestBid(name, res);
            if (!bid) continue;
            let qty = Math.min(amount(t, res), bid.amount);
            const energy = amount(t, RESOURCE_ENERGY) - SELL_ENERGY_RESERVE;
            const cost = bid.roomName ? world().transactionCost(qty, name, bid.roomName) : 0;
            if (cost > energy) qty = Math.floor(qty * Math.max(0, energy) / cost);
            if (qty < 1) continue;
            const result = Game.market.deal(bid.id, qty, name);
            if (result === OK) {
                deals++;
                log.push({ t: Game.time, r: name, res, n: qty, p: bid.price, to: bid.roomName });
                if (log.length > 30) log.splice(0, log.length - 30);
                break;   // one deal per terminal (cooldown)
            }
        }
    }
    return deals;
}

function run() {
    if (!enabled()) return;
    observe();
    if (Game.time % SELL_EVERY === 0) sell();
}

module.exports = {
    enabled, run, observe, record, isHighway, homeFor, scoutTargets, spawn, spawnMiner, plan, runFactory, haulTask,
    sellable, heldBack, bestBid, sell, isProduct, MAX_COOLDOWN, MAX_ROUTE, MINER_FLAGS,
};
