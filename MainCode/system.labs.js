// system.labs — empire reaction planner.
//
// Replaces the fixed per-room producer flags. Every PLAN_INTERVAL ticks it totals the empire's
// stock, walks the recipe tree down from the most-needed end products and hands each lab room
// (2 reagent labs + output labs) the most useful reaction whose inputs exist right now. Rooms
// keep their reaction while it is still useful, so labs are not flushed every check, and prefer
// reactions whose inputs are already in their own terminal so less has to be shipped around.
//
// Boosts are made in PRIORITY order: ranged, move, heal, tough, dismantle, repair, attack, upgrade, then
// ghodium; the upgrade boost only once every boost ahead of it is stocked. The first four, the quads' boosts,
// go scarcest first among themselves (QUAD: in quads' worth of a running attack order's body), and a room
// on one of them moves to a much scarcer one after MIN_RUN (leaveLine), without flip-flopping on ties.
//
// Every target met (or rooms left over once the shortages are covered): profit mode (profitList). Rooms
// make what pays most per tick on this shard's market: its price less its inputs' (median of the
// market history), over its reaction time, among products whose inputs are on hand. A product is not
// made for sale once the shard holds PROFIT_CAP above its sell line (sellLine: 1.5x target for a boost,
// PROFIT_KEEP for anything else), so with enough of one in stock the rooms move on to the next. No
// market (the Seasonal World): the old way, boosts past target up to SURPLUS_FACTOR.
//
// Inputs count only from storages and terminals (freeStock): what the terminals can ship. Lab contents
// and scraps spread over rooms counted, and shard1's rooms held reactions their inputs never reached
// (LH2O 1,296 in all, GH mostly in another room's lab) for 10,000-34,000 ticks while its labs stood.
// A job whose inputs have not been in its room for DRY_TICKS is dropped, and that product is not given
// to that room again for DRY_COOLDOWN.
//
// Memory.labJobs[room] = { p: product, a: input (lab 4), b: input (lab 5), since: tick, profit?: 1 }
// Memory.labStall[room] = { p, t }: since when the job's inputs have been away; Memory.labDry[room] = { product: until }
// Memory.labForSale[product] = tick: made for sale, so the market sells it
// Memory.labOverride[room] = product  pins a room to one reaction (manual control).

const PLAN_INTERVAL = 100;
const MIN_INPUT = 1000;          // empire stock of each input needed to start a reaction
const ROOM_BATCH = 6000;         // one extra room per this much missing product
const MAX_ROOMS_PER_PRODUCT = 2;        // at least; more with more lab rooms (ROOMS_PER_SLOT)
const ROOMS_PER_SLOT = 4;               // one more room per product allowed for every this many lab rooms
const SURPLUS_FACTOR = 2;        // with every target met, keep making T3 for the market up to this
const SELL_FACTOR = 1.5;         // ...and sell what is above this
const MIN_TERMINAL_FREE = 10000; // too full to take on a new reaction
const DRY_TICKS = 500;           // a job's inputs away from its room this long: dropped
const MIN_RUN = 2000;            // a room keeps a reaction this long at least, whatever the demand does:
                                 // emptying and refilling its labs is time nothing is made (shard2 E22N19
                                 // switched before it had even loaded one). Inputs that never arrive
                                 // still drop it (DRY_TICKS); overrides, retiring and lab-less rooms too.
const DRY_COOLDOWN = 3000;       // ...and that product not given to that room again for this long
const PROFIT_CAP = 50000;        // shard stock above a product's sell line at which it is no longer made for sale
const PROFIT_KEEP = 10000;       // a product with no stock target: kept (inputs for the boosts), the rest sold
const PROFIT_BATCH = 3000;       // of each input set aside per room making a product for sale
const PROFIT_MIN_VOLUME = 10000; // market history volume a product needs to be made for sale

// Stock to keep per lab room (scaled by the number of lab rooms).
const TARGET_PER_ROOM = {
    [RESOURCE_CATALYZED_UTRIUM_ACID]: 10000,       // attack
    [RESOURCE_CATALYZED_KEANIUM_ALKALIDE]: 10000,  // ranged
    [RESOURCE_CATALYZED_LEMERGIUM_ALKALIDE]: 10000, // heal
    [RESOURCE_CATALYZED_ZYNTHIUM_ACID]: 10000,     // dismantle
    [RESOURCE_CATALYZED_ZYNTHIUM_ALKALIDE]: 10000, // move
    [RESOURCE_CATALYZED_GHODIUM_ALKALIDE]: 10000,  // tough
    [RESOURCE_CATALYZED_LEMERGIUM_ACID]: 5000,     // repair (after the combat boosts)
    [RESOURCE_CATALYZED_GHODIUM_ACID]: 4000,       // upgrade (after the combat boosts)
    [RESOURCE_GHODIUM]: 3000,                      // nukers
};
// Production order (2026-11-29), most used and needed first: ranged, move, heal, tough, dismantle, repair,
// attack, upgrade. Ghodium (nukers) comes after them all. A squad waiting for a boost still goes first.
const PRIORITY = [
    RESOURCE_CATALYZED_KEANIUM_ALKALIDE,   // ranged attack
    RESOURCE_CATALYZED_ZYNTHIUM_ALKALIDE,  // move
    RESOURCE_CATALYZED_LEMERGIUM_ALKALIDE, // heal
    RESOURCE_CATALYZED_GHODIUM_ALKALIDE,   // tough
    RESOURCE_CATALYZED_ZYNTHIUM_ACID,      // dismantle
    RESOURCE_CATALYZED_LEMERGIUM_ACID,     // repair
    RESOURCE_CATALYZED_UTRIUM_ACID,        // attack
    RESOURCE_CATALYZED_GHODIUM_ACID,       // upgrade
];
// The quads' boosts (attack and guard quads: TOUGH, RANGED_ATTACK, MOVE, HEAL, all T3): made scarcest first
// among themselves, not in PRIORITY order with each made until stocked. An attack drains them unevenly: on
// shardX (2026-12-06) E17N43's quads had taken the tough boost down to 5,300 (under 3 quads' worth) while
// E19N44 made heal (56,000 in stock) for its full run, ranged still ahead of tough in line.
// Supply is counted in units: a quad's worth for the running attack orders' bodies (each part 30 compound,
// 4 members), else a tenth of the target. A line (the boost and every reaction only its recipe tree has)
// in production counts QUAD_STICKY units scarcer, so ties don't flip; a room leaves its line only for one
// QUAD_SWITCH units scarcer, and only after MIN_RUN.
const QUAD = [RESOURCE_CATALYZED_KEANIUM_ALKALIDE, RESOURCE_CATALYZED_ZYNTHIUM_ALKALIDE,
    RESOURCE_CATALYZED_LEMERGIUM_ALKALIDE, RESOURCE_CATALYZED_GHODIUM_ALKALIDE];
const QUAD_STICKY = 1;
const QUAD_SWITCH = 3;
// The dismantle boost (XZH2O) joins them while an attack order's quads are dismantlers (combat.defenseProfile).
const DISMANTLE = () => RESOURCE_CATALYZED_ZYNTHIUM_ACID;
// ...and the attack boost (XUH2O) while they carry ATTACK in place of WORK (combat.siege.arm).
const MELEE = () => RESOURCE_CATALYZED_UTRIUM_ACID;
function quadList() {
    const orders = Object.values((Memory.attackQuads && Memory.attackQuads.orders) || {});
    const has = part => orders.some(o => o.phase === 'assault' && o.body && o.body[part] > 0);
    return QUAD.concat(has('work') ? DISMANTLE() : [], has('attack') ? MELEE() : []);
}
function quadUnits(goal) {
    const per = {};
    const perPart = typeof LAB_BOOST_MINERAL === 'number' ? LAB_BOOST_MINERAL : 30;
    for (const o of Object.values((Memory.attackQuads && Memory.attackQuads.orders) || {})) {
        if (o.phase !== 'assault' || !o.body) continue;
        const sq = require('combat.siege').squadParts(o.body);   // all four members (a dismantler's pairs differ)
        const parts = { [RESOURCE_CATALYZED_GHODIUM_ALKALIDE]: sq.tough, [RESOURCE_CATALYZED_KEANIUM_ALKALIDE]: sq.ranged,
            [RESOURCE_CATALYZED_ZYNTHIUM_ALKALIDE]: sq.move, [RESOURCE_CATALYZED_LEMERGIUM_ALKALIDE]: sq.heal, [DISMANTLE()]: sq.work, [MELEE()]: sq.attack };
        for (const r in parts) per[r] = Math.max(per[r] || 0, (parts[r] || 0) * perPart);
    }
    const out = {};
    for (const r of quadList()) out[r] = per[r] > 0 ? per[r] : Math.max(1, (goal[r] || 0) / 10);
    return out;
}
function quadSupply(stock, goal) {
    const unit = quadUnits(goal), out = {};
    for (const r in unit) out[r] = (stock[r] || 0) / unit[r];
    return out;
}
// The quad boost whose recipe tree alone holds `product` (the boost itself, or e.g. GO for tough); null for
// shared ones (OH, the catalyst) and everything else.
let lines;
function lineOf(product) {
    if (!lines) {
        lines = {};
        const seen = {};
        const walk = (p, line, depth) => {
            if (depth > 6 || (seen[p] && seen[p].has(line))) return;
            (seen[p] || (seen[p] = new Set())).add(line);
            const r = recipeOf(p);
            if (r) { walk(r[0], line, depth + 1); walk(r[1], line, depth + 1); }
        };
        for (const q of QUAD.concat(DISMANTLE(), MELEE())) walk(q, q, 0);
        for (const p in seen) lines[p] = seen[p].size === 1 && recipeOf(p) ? [...seen[p]][0] : null;
    }
    return lines[product] || null;
}
// Lines a lab room is on now.
function producing() {
    const out = new Set();
    for (const name in Memory.labJobs || {}) { const l = lineOf(Memory.labJobs[name].p); if (l) out.add(l); }
    return out;
}
function rank(res) {
    const i = PRIORITY.indexOf(res);
    return i < 0 ? PRIORITY.length : i;
}
// The upgrade boost waits until every boost ahead of it is at its target; COMBAT is those (the name
// predates repair joining them).
const AFTER_COMBAT = new Set([RESOURCE_CATALYZED_GHODIUM_ACID]);
const COMBAT = new Set(PRIORITY.filter(res => !AFTER_COMBAT.has(res)));

let recipes;
// product -> [inputA, inputB], derived from the game's REACTIONS table.
function recipeOf(product) {
    if (!recipes) {
        recipes = {};
        for (const a in REACTIONS) {
            for (const b in REACTIONS[a]) {
                const p = REACTIONS[a][b];
                if (!recipes[p]) recipes[p] = [a, b];
            }
        }
    }
    return recipes[product];
}

// How much of each product the stock could become: what is held plus what its inputs could still make,
// down the recipe tree (memoised per stock). An upper bound: a reagent shared by several reactions is
// counted for each. Demand for one input of a reaction is capped at what the other input can supply
// (partnerCap): the whole-tree count asked for ~248k OH on shardX (2026-12-09) with 222k in stock, for
// acids and alkalides whose other inputs (the oxides and hydrides of Z 4.6k, G 5.7k, L 15.5k) were far
// short. Its labs made OH for days and the buyer kept buying H and O for it, while those other inputs waited.
function makeable(stock) {
    const memo = Object.create(null);
    const can = (product, depth = 0) => {
        if (memo[product] !== undefined) return memo[product];
        const recipe = recipeOf(product);
        let amount = stock[product] || 0;
        if (recipe && depth < 7) amount += Math.min(can(recipe[0], depth + 1), can(recipe[1], depth + 1));
        return (memo[product] = amount);
    };
    return can;
}
// The demand for each input of `product` when `amount` of it is missing: no more of one than the other
// can be matched with, when that other is a compound. A base mineral partner can be bought
// (system.mineralBuy), so it caps nothing: with both inputs base minerals (H + O, Z + K, U + L) a cap
// would leave the buyer buying neither once both ran out. [amount for recipe[0], amount for recipe[1]].
function partnerCap(product, amount, can) {
    const [a, b] = recipeOf(product);
    return [recipeOf(b) ? Math.min(amount, can(b)) : amount, recipeOf(a) ? Math.min(amount, can(a)) : amount];
}

function labRooms() {
    const rooms = [];
    for (const name in Game.rooms) {
        const room = Game.rooms[name];
        // Retiring rooms (system.retire) are emptying their terminal: no reactions there.
        if (room.controller && room.controller.my && room.terminal && !require('system.retire').retiring(name) &&
            Memory.labList && Memory.labList[name] && Memory.labList[name].length >= 6) {
            rooms.push(room);
        }
    }
    return rooms;
}

function addStore(stock, store) {
    if (!store) return;
    for (const res in store) {
        if (res !== RESOURCE_ENERGY && store[res] > 0) stock[res] = (stock[res] || 0) + store[res];
    }
}

// Terminal + storage + lab contents of every owned room with a terminal.
function empireStock() {
    const stock = {};
    for (const name in Game.rooms) {
        const room = Game.rooms[name];
        if (!room.controller || !room.controller.my || !room.terminal) continue;
        addStore(stock, room.terminal.store);
        if (room.storage) addStore(stock, room.storage.store);
        for (const id of (Memory.labList && Memory.labList[name]) || []) {
            const lab = Game.getObjectById(id);
            if (lab && lab.mineralType) stock[lab.mineralType] = (stock[lab.mineralType] || 0) + lab.mineralAmount;
        }
    }
    return stock;
}

// Storages and terminals only: what can be shipped to a lab room (labs hold their own reaction's inputs).
function freeStock() {
    const stock = {};
    for (const name in Game.rooms) {
        const room = Game.rooms[name];
        if (!room.controller || !room.controller.my || !room.terminal) continue;
        addStore(stock, room.terminal.store);
        if (room.storage) addStore(stock, room.storage.store);
    }
    return stock;
}

// empireStock(), at most STOCK_TTL ticks old, kept in heap. Each global instance builds its own
// on first use, so a tick on a fresh instance (after a global reset, or one of several running)
// never sees empty totals: Memory.mineralTotals used to read 0 everywhere until the next 50-tick
// recount, and counted terminals only.
const STOCK_TTL = 50;
let stockCache = null;
function stockCached() {
    if (!stockCache || Game.time - stockCache.t >= STOCK_TTL || Game.time < stockCache.t) stockCache = { t: Game.time, stock: empireStock() };
    return stockCache.stock;
}

// Stock to keep per lab room for one resource: TARGET_PER_ROOM, the T3 boosts times the shard's
// stockpile factor (runtime.world.t3StockFactor: double on shardX for the war there). Ghodium unchanged.
function targetPerRoom(res) {
    const base = TARGET_PER_ROOM[res] || 0;
    return res === RESOURCE_GHODIUM ? base : base * require('runtime.world').t3StockFactor();
}

function targets(roomCount) {
    const out = {};
    const n = Math.max(1, roomCount);
    for (const res in TARGET_PER_ROOM) out[res] = targetPerRoom(res) * n;
    const reserved = require('system.guardBoosts').empireNeed();
    for (const res in reserved) out[res] = (out[res] || 0) + reserved[res];
    return out;
}

// Reactions worth running, most important first. Each end product short of its target is
// expanded down its recipe tree; a "virtual" stock that higher-priority demands have already
// drawn from decides how much of each intermediate is still missing. Every node whose inputs
// are on hand (real stock: shared reagents like H/O/X must not be locked up by the first
// demand while other labs idle) becomes a candidate.
// Returns { list: [{ p, a, b, missing }], wanted: Set(product) }.
function candidates(stock, goal, surplus, avail = stock) {
    const virtual = Object.assign({}, stock);
    const byProduct = {};
    const list = [];
    const wanted = new Set();
    const can = makeable(stock);

    function want(product, amount, depth) {
        const have = virtual[product] || 0;
        const take = Math.min(have, amount);
        virtual[product] = have - take;
        const missing = amount - take;
        const recipe = recipeOf(product);
        if (missing <= 0 || !recipe || depth > 6) return;
        wanted.add(product);
        const [a, b] = recipe;
        const need = Math.min(MIN_INPUT, missing);
        if ((avail[a] || 0) >= need && (avail[b] || 0) >= need) {
            if (byProduct[product]) {
                byProduct[product].missing += missing;
            } else {
                byProduct[product] = { p: product, a, b, missing };
                list.push(byProduct[product]);
            }
        }
        // Each input only as far as the other one can be matched (partnerCap).
        const [needA, needB] = partnerCap(product, missing, can);
        want(a, needA, depth + 1);
        want(b, needB, depth + 1);
    }

    const guardNeed = require('system.guardBoosts').empireNeed();
    // Boosts a squad is waiting for, then PRIORITY order; lowest stock (relative to its target) first
    // only among products outside it.
    // The quads' boosts among themselves: scarcest first (QUAD), the line in production a little ahead.
    const supply = quadSupply(stock, goal), live = producing();
    const quadKey = res => supply[res] - (live.has(res) ? QUAD_STICKY : 0);
    const demands = Object.keys(goal)
        .map(res => ({ res, ratio: (stock[res] || 0) / goal[res], urgent: (guardNeed[res] || 0) > (stock[res] || 0), combat: COMBAT.has(res) }))
        .sort((x, y) => Number(y.urgent) - Number(x.urgent) ||
            (supply[x.res] !== undefined && supply[y.res] !== undefined ? quadKey(x.res) - quadKey(y.res) : 0) ||
            rank(x.res) - rank(y.res) || x.ratio - y.ratio);
    const combatShort = demands.some(d => d.combat && d.ratio < 1);
    for (const { res, ratio } of demands) {
        if (ratio < 1 && !(combatShort && AFTER_COMBAT.has(res))) want(res, goal[res], 0);
    }
    // Labs would otherwise idle: make sellable T3 up to SURPLUS_FACTOR x target ('extra': on top of
    // the real shortages, for lab rooms left over once those are covered).
    if (surplus && (!list.length || surplus === 'extra')) {
        for (const { res } of demands) {
            if (res === RESOURCE_GHODIUM || (combatShort && AFTER_COMBAT.has(res))) continue;
            want(res, goal[res] * SURPLUS_FACTOR, 0);
        }
    }
    return { list, wanted };
}

// The stock line above which a product is sold (system.market.sellCompounds): 1.5x target for a boost,
// PROFIT_KEEP for anything else.
function sellLine(resource, goal) {
    return goal[resource] ? goal[resource] * SELL_FACTOR : PROFIT_KEEP;
}

// Reactions worth running for sale, best profit per tick first: { p, a, b, rate, missing }. Empty with
// no market.
function profitList(stock, free, goal) {
    // No market, or a shard holding its minerals (runtime.world.holdMinerals): nothing made for sale. Its
    // spare labs make boosts past target instead (candidates' surplus mode), which it keeps.
    const world = require('runtime.world');
    if (!world.market() || world.holdMinerals()) return [];
    const history = require('system.mineralBuy').history;
    const price = res => history(res).avg || 0;
    const out = [];
    const seen = new Set();
    for (const a in REACTIONS) for (const b in REACTIONS[a]) {
        const p = REACTIONS[a][b];
        if (seen.has(p)) continue;
        seen.add(p);
        if ((stock[p] || 0) >= sellLine(p, goal) + PROFIT_CAP) continue;
        const h = history(p);
        if (!h.avg || h.volume < PROFIT_MIN_VOLUME) continue;
        const [ra, rb] = recipeOf(p);
        if ((free[ra] || 0) < PROFIT_BATCH || (free[rb] || 0) < PROFIT_BATCH) continue;
        const margin = h.avg - price(ra) - price(rb);
        if (margin <= 0) continue;
        const time = (typeof REACTION_TIME !== 'undefined' && REACTION_TIME[p]) || 10;
        out.push({ p, a: ra, b: rb, rate: margin / time, missing: PROFIT_BATCH, profit: true });
    }
    return out.sort((x, y) => y.rate - x.rate);
}

// The job's inputs are in its room (storage, terminal or its labs).
function inputsHere(room, job) {
    const have = res => ((room.terminal && room.terminal.store[res]) || 0) + ((room.storage && room.storage.store[res]) || 0) +
        ((Memory.labList && Memory.labList[room.name]) || []).reduce((n, id) => {
            const lab = Game.getObjectById(id);
            return n + (lab && lab.mineralType === res ? lab.mineralAmount : 0);
        }, 0);
    const batch = typeof LAB_REACTION_AMOUNT === 'number' ? LAB_REACTION_AMOUNT : 5;
    return have(job.a) >= batch && have(job.b) >= batch;
}
function dryUntil(name, product) {
    const d = Memory.labDry && Memory.labDry[name];
    return (d && d[product]) || 0;
}

function labsLoaded(roomName, job) {
    const ids = Memory.labList[roomName] || [];
    const la = Game.getObjectById(ids[3]);
    const lb = Game.getObjectById(ids[4]);
    return !!(la && lb && la.mineralType === job.a && lb.mineralType === job.b &&
        la.mineralAmount >= LAB_REACTION_AMOUNT && lb.mineralAmount >= LAB_REACTION_AMOUNT);
}

// Inputs already in this room (terminal or storage) save shipping.
function localScore(room, c) {
    const have = res => ((room.terminal.store[res] || 0) + ((room.storage && room.storage.store[res]) || 0));
    const need = Math.min(MIN_INPUT, c.missing);
    return (have(c.a) >= need ? 1 : 0) + (have(c.b) >= need ? 1 : 0);
}

function plan() {
    if (!Memory.labJobs) Memory.labJobs = {};
    const jobs = Memory.labJobs;
    const overrides = Memory.labOverride || {};
    const rooms = labRooms();
    const roomNames = new Set(rooms.map(r => r.name));
    for (const name in jobs) {
        if (!roomNames.has(name)) delete jobs[name];
    }

    const stock = empireStock();
    const free = freeStock();
    const goal = targets(rooms.length);
    let { list, wanted } = candidates(stock, goal, false, free);
    // Nothing short: what pays most for sale (profitList); with no market, boosts past target.
    const profit = profitList(stock, free, goal);
    if (!list.length && !profit.length) ({ list, wanted } = candidates(stock, goal, true, free));

    // Jobs whose inputs have not reached their room for DRY_TICKS go, and the room is not given that
    // product again for DRY_COOLDOWN.
    const dry = Memory.labDry || (Memory.labDry = {});
    for (const name in dry) {
        for (const p in dry[name]) if (dry[name][p] <= Game.time) delete dry[name][p];
        if (!Object.keys(dry[name]).length) delete dry[name];
    }
    const stall = Memory.labStall || (Memory.labStall = {});
    for (const name in stall) if (!jobs[name] || jobs[name].p !== stall[name].p) delete stall[name];
    for (const room of rooms) {
        const job = jobs[room.name];
        if (!job || (overrides[room.name] && recipeOf(overrides[room.name]))) continue;
        if (inputsHere(room, job)) { delete stall[room.name]; continue; }
        if (!stall[room.name]) stall[room.name] = { p: job.p, t: Game.time };
        else if (Game.time - stall[room.name].t >= DRY_TICKS) {
            (dry[room.name] || (dry[room.name] = {}))[job.p] = Game.time + DRY_COOLDOWN;
            delete jobs[room.name];
            delete stall[room.name];
        }
    }

    const perProduct = Math.max(MAX_ROOMS_PER_PRODUCT, Math.ceil(rooms.length / ROOMS_PER_SLOT));
    const slotsFor = l => {
        const out = {};
        for (const c of l) out[c.p] = Math.max(1, Math.min(perProduct, Math.ceil(c.missing / ROOM_BATCH)));
        return out;
    };
    const slots = slotsFor(list);
    // Lab rooms left over once the shortages are covered make what pays most for sale (profitList; with
    // no market, boosts beyond target, lowest stock first) instead of standing idle.
    const spare = profit.length ? { list: profit } : candidates(stock, goal, 'extra', free);
    const spareSlots = {};
    for (const c of spare.list) spareSlots[c.p] = c.profit ? perProduct : slotsFor([c])[c.p];
    // Inputs set aside for each room making a product for sale: no more rooms on one than it has inputs for.
    const virtual = Object.assign({}, free);
    const affords = c => !c.profit || ((virtual[c.a] || 0) >= PROFIT_BATCH && (virtual[c.b] || 0) >= PROFIT_BATCH);
    const setAside = c => { if (c.profit) { virtual[c.a] -= PROFIT_BATCH; virtual[c.b] -= PROFIT_BATCH; } };

    // A room on a quad boost's line, its MIN_RUN done, while another quad boost is QUAD_SWITCH units scarcer
    // and has a reaction open for this room: it moves over.
    const supply = quadSupply(stock, goal);
    const lineIn = product => { const l = lineOf(product); return l && supply[l] !== undefined ? l : null; };
    const scarcest = room => {
        let best = null;
        for (const c of list) {
            const l = lineIn(c.p);
            if (!l || !(slots[c.p] > 0) || dryUntil(room.name, c.p) > Game.time) continue;
            if (best === null || supply[l] < supply[best]) best = l;
        }
        return best;
    };
    const leaveLine = (room, job) => {
        const line = lineIn(job.p);
        if (!line || Game.time - (job.since || 0) < MIN_RUN) return false;
        const to = scarcest(room);
        return !!to && to !== line && supply[line] - supply[to] > QUAD_SWITCH;
    };
    const idle = [];
    for (const room of rooms) {
        const name = room.name;
        const pinned = overrides[name] && recipeOf(overrides[name]);
        if (pinned) {
            const [a, b] = pinned;
            if (!jobs[name] || jobs[name].p !== overrides[name]) jobs[name] = { p: overrides[name], a, b, since: Game.time };
            continue;
        }
        const job = jobs[name];
        if (job && slots[job.p] > 0 && leaveLine(room, job)) {
            delete jobs[name];
            idle.push(room);
        } else if (job && slots[job.p] > 0) {
            slots[job.p]--;
            if (spareSlots[job.p] > 0) spareSlots[job.p]--;
        } else if (job && !list.some(c => slots[c.p] > 0) && spareSlots[job.p] > 0) {
            spareSlots[job.p]--;      // a spare-capacity job, kept while no shortage needs the room
            const c = spare.list.find(x => x.p === job.p);
            if (c) setAside(c);
        } else if (job && wanted.has(job.p) && labsLoaded(name, job)) {
            // Inputs ran dry elsewhere but the labs still hold a batch: finish it.
        } else if (job && Game.time - (job.since || 0) < MIN_RUN && recipeOf(job.p)) {
            // Young: it runs MIN_RUN before the room is given anything else.
            if (slots[job.p] > 0) slots[job.p]--;
            if (spareSlots[job.p] > 0) spareSlots[job.p]--;
            const c = spare.list.find(x => x.p === job.p);
            if (c) setAside(c);
        } else {
            delete jobs[name];
            idle.push(room);
        }
    }

    function choose(room, l, open) {
        let best;
        let bestScore = Infinity;
        // Not onto a quad boost's line while another is QUAD_SWITCH units scarcer and open here (local
        // reagents could otherwise outrank it, and the room would be back where leaveLine took it from).
        const low = scarcest(room);
        l.forEach((c, rank) => {
            if (!(open[c.p] > 0) || dryUntil(room.name, c.p) > Game.time || !affords(c)) return;
            const line = lineIn(c.p);
            if (line && low && line !== low && supply[line] - supply[low] > QUAD_SWITCH) return;
            // Two inputs already in this terminal are worth skipping a few priority places.
            const score = rank - 2 * localScore(room, c);
            if (score < bestScore) {
                bestScore = score;
                best = c;
            }
        });
        return best;
    }
    const open = [];
    for (const room of idle) {
        // Too full to take on a reaction only if neither the terminal nor the storage has room
        // (a nearly full terminal used to idle the labs of a room whose storage held the inputs).
        if (room.terminal.store.getFreeCapacity() < MIN_TERMINAL_FREE &&
            !(room.storage && room.storage.store.getFreeCapacity() >= MIN_TERMINAL_FREE)) continue;
        const best = choose(room, list, slots);
        if (best) {
            slots[best.p]--;
            if (spareSlots[best.p] > 0) spareSlots[best.p]--;
            jobs[room.name] = { p: best.p, a: best.a, b: best.b, since: Game.time };
        } else open.push(room);
    }
    for (const room of open) {
        const best = choose(room, spare.list, spareSlots);
        if (best) {
            spareSlots[best.p]--;
            setAside(best);
            jobs[room.name] = { p: best.p, a: best.a, b: best.b, since: Game.time };
            if (best.profit) {
                jobs[room.name].profit = 1;
                (Memory.labForSale || (Memory.labForSale = {}))[best.p] = Game.time;
            }
        }
    }
    return jobs;
}

function run() {
    // First run after a deploy plans at once so labWorkers never see an empty plan and flush labs.
    if (!Memory.labJobs || Game.time % PLAN_INTERVAL === 0) plan();
}

function jobFor(roomName) {
    if (require('system.retire').retiring(roomName)) return null;
    return (Memory.labJobs && Memory.labJobs[roomName]) || null;
}

// Empire stock above what the labs keep (sellLine); what the market may sell. Products with no target
// only once made for sale here (Memory.labForSale), so reagents bought or mined are never sold off.
function surplus(resource, stock) {
    const goal = targets(labRooms().length);
    if (!goal[resource] && !(Memory.labForSale && Memory.labForSale[resource])) return 0;
    const have = (stock || empireStock())[resource] || 0;
    return Math.max(0, Math.floor(have - sellLine(resource, goal)));
}

const SELLABLE = Object.keys(TARGET_PER_ROOM).filter(res => res !== RESOURCE_GHODIUM);
// What the market sells: the boosts, and every product made for sale.
function sellable() {
    return SELLABLE.concat(Object.keys(Memory.labForSale || {}).filter(res => !SELLABLE.includes(res)));
}

module.exports = { PRIORITY, QUAD, QUAD_SWITCH, quadSupply, lineOf, makeable, partnerCap, targetPerRoom, MIN_RUN, sellable, profitList, freeStock, sellLine, PROFIT_CAP, PROFIT_KEEP, DRY_TICKS, DRY_COOLDOWN, run, plan, jobFor, surplus, recipeOf, candidates, targets, empireStock, stockCached, labRooms, SELLABLE, TARGET_PER_ROOM, COMBAT, AFTER_COMBAT };
