const runtimeCache = require('runtime.cache');
// system.market — Screeps tick subsystem.
//
// - Sell orders (surplus T3 compounds, pixels): one order per resource for the whole empire,
//   priced just under the cheapest listing that is not ours. Price cuts are free and immediate;
//   raises cost MARKET_FEE x increase x remaining amount, so they wait for a gap worth it.
// - CPU unlocks: buy outright from asks when that is no dearer than our bid would be after its
//   5% fee, otherwise keep the top bid. Both are capped against the recent average price so a
//   bidding war or a spoofed listing cannot drag us up.
// - Credits: nothing is bought with the last SPEND_FLOOR (system.mineralBuy, system.defenseBoost and CPU
//   unlocks stop there): listing what we sell costs 5% of its value up front. The defenders' XKHO2 buying
//   took the account from 27M to 5,252 in two deals, too little to list its pixels. Below the
//   floor, pixels are sold straight into bids (recoverCredits): a deal has no fee.
const labPlanner = require('system.labs');

const FEE = 0.05;                 // MARKET_FEE
const TICK = 0.001;               // price step used to undercut / outbid
const RAISE_MIN_FRACTION = 0.01;  // only pay the fee to raise a price by at least 1%
const MIN_COMPETITOR = 100;       // ignore crumbs of compounds when pricing (pixels/unlocks: 1)
const DEPTH_FRACTION = 0.25;      // competing volume that sets our price: 25% of what one of our orders offers
const FLOOR_FRACTION = 0.7;       // never list below 70% of the recent average price
const MIN_SELL_PRICE = 0.5;       // absolute floor for compounds (previous behaviour)
const HISTORY_TTL = 1000;         // ticks between Game.market.getHistory refreshes
const CREDIT_RESERVE = 5000;      // keep for listing fees
const SPEND_FLOOR = 5000000;      // purchases stop here: a 40,000-unit T3 listing at 2,500 costs this much
const RECOVER_DEALS = 5;          // pixel deals per run while under the floor (10/tick game limit)
const RECOVER_MARGIN = 500000;    // sold a little past the floor, so it is not back under at once
const UNLOCK_CEILING = 1.05;      // never bid/buy unlocks above 105% of their recent average
const UNLOCK_LOT = 5;             // unlocks per buy order
const MAX_UNLOCK_DEALS = 3;       // deals per run (10/tick game limit shared with room sales)
const PIXEL_MIN_LOT = 1;           // every pixel is listed (they used to wait for 10: 5 sat unsold)
const PIXEL_TAKE_BID = 0.95;      // a bid this close to our ask is sold into directly

const historyCache = {};          // heap: resource -> { at, price }

// Volume-weighted median of the market history's daily prices (last ~14 days), or undefined. Not the
// average: a few trades at an absurd price put pixels' at 424,000 with real trades near 45,000, so the
// floor under our ask (FLOOR_FRACTION of this) stood far above every buyer and 501 pixels sat unsold.
function referencePrice(resource) {
    const cached = historyCache[resource];
    if (cached && Game.time - cached.at < HISTORY_TTL) return cached.price;
    let price;
    try {
        const history = Game.market.getHistory ? Game.market.getHistory(resource) : [];
        const days = (history || []).filter(day => day.volume > 0).sort((a, b) => a.avgPrice - b.avgPrice);
        const half = days.reduce((n, day) => n + day.volume, 0) / 2;
        let seen = 0;
        for (const day of days) {
            seen += day.volume;
            if (seen >= half) { price = day.avgPrice; break; }
        }
    } catch (e) {
        price = undefined;
    }
    historyCache[resource] = { at: Game.time, price };
    return price;
}

function myOrders(resource, type) {
    const out = [];
    for (const id in Game.market.orders) {
        const order = Game.market.orders[id];
        if (order.resourceType === resource && order.type === type && order.remainingAmount > 0) out.push(order);
    }
    return out;
}

// Other players' orders. Ours are excluded by id, so our own rooms never compete.
function competitors(resource, type, minAmount) {
    return runtimeCache.marketOrders(resource, type, order =>
        !Game.market.orders[order.id] && order.amount >= minAmount && order.price > 0);
}

function lowestPrice(orders) {
    let low = Infinity;
    for (const o of orders) if (o.price < low) low = o.price;
    return low;
}

function highestPrice(orders) {
    let high = 0;
    for (const o of orders) if (o.price > high) high = o.price;
    return high;
}

function round(price) {
    return Math.round(price * 1000) / 1000;
}

// Price level of the competition that matters for an order of `volume`. Other sellers' orders
// are walked cheapest first and the level is where their combined amount reaches
// DEPTH_FRACTION of our volume. A token order (500 units against our 40,000) placed a tick
// under us to drag our price down is skipped: buyers clear it in one deal and then still
// pay our price. Infinity when nobody offers meaningful volume.
function competitiveLevel(resource, minAmount, volume) {
    const orders = competitors(resource, ORDER_SELL, minAmount).sort((a, b) => a.price - b.price);
    const needed = Math.max(minAmount, (volume || 0) * DEPTH_FRACTION);
    let depth = 0;
    for (const order of orders) {
        depth += order.amount;
        if (depth >= needed) return order.price;
    }
    return Infinity;
}

// Ask price for an order of `volume`: just under the competition that matters, never under the
// floor. Without meaningful competition: the current price, or the recent average if that is
// higher (recovers from a price dragged down by bait orders).
function sellPrice(resource, minAmount, absoluteFloor, current, volume) {
    const ref = referencePrice(resource);
    const floor = Math.max(absoluteFloor, ref ? ref * FLOOR_FRACTION : 0);
    const level = competitiveLevel(resource, minAmount, volume);
    if (level === Infinity) return round(Math.max(floor, current || 0, ref || 0));
    return round(Math.max(floor, level - TICK));
}

// Credits that raises may spend this run; shared so several orders cannot each pass the check
// against the same balance. Keeps CREDIT_RESERVE for unlocks and listing fees.
function raiseBudget() {
    return { credits: Game.market.credits - CREDIT_RESERVE };
}

// Move an order to `target`. Cuts are free; raises cost FEE x increase x remaining (on a 40,000
// order a +400 raise is 800,000 credits), so only when the gain is worth an intent and the
// budget covers it.
function reprice(order, target, budget) {
    const diff = round(target - order.price);
    if (diff === 0) return false;
    if (diff > 0) {
        if (diff < order.price * RAISE_MIN_FRACTION) return false;
        const fee = diff * order.remainingAmount * FEE;
        const available = budget ? budget.credits : Game.market.credits - CREDIT_RESERVE;
        if (available < fee) return false;
        if (Game.market.changeOrderPrice(order.id, target) !== OK) return false;
        if (budget) budget.credits -= fee;
        return true;
    }
    return Game.market.changeOrderPrice(order.id, target) === OK;
}

// Intershard resources (CPU unlocks, pixels, access keys) belong to the account, not a shard:
// every shard running this code would act on the same orders in the same tick (overlapping
// price changes, duplicate fees). Only MARKET_SHARD manages them.
const MARKET_SHARD = 'shard2';
const INTERSHARD = typeof INTERSHARD_RESOURCES !== 'undefined' ? INTERSHARD_RESOURCES : [PIXEL, CPU_UNLOCK, 'accessKey'];

function managesIntershard() {
    return Game.shard.name === MARKET_SHARD;
}

function isIntershard(resourceType) {
    return INTERSHARD.includes(resourceType);
}

// Finished orders still occupy order slots and make every scan longer. Intershard orders are
// left to the managing shard.
function cleanupOrders() {
    const intershard = managesIntershard();
    for (const id in Game.market.orders) {
        const order = Game.market.orders[id];
        if (order.remainingAmount > 0) continue;
        if (isIntershard(order.resourceType) && !intershard) continue;
        Game.market.cancelOrder(id);
    }
}

// ---------------------------------------------------------------- CPU unlocks

function buyCpuUnlocks() {
    const spendable = Game.market.credits - SPEND_FLOOR;
    if (spendable <= 0) return;
    const ref = referencePrice(CPU_UNLOCK);
    const ceiling = ref ? ref * UNLOCK_CEILING : Infinity;
    const bid = myOrders(CPU_UNLOCK, ORDER_BUY)[0];

    // 1. Asks. A filled bid costs bid x (1 + FEE), so an ask at or under that is no worse, and
    //    an ask under the recent average is a bargain either way.
    const asks = competitors(CPU_UNLOCK, ORDER_SELL, 1).sort((a, b) => a.price - b.price);
    const takeBelow = Math.min(ceiling, Math.max(bid ? bid.price * (1 + FEE) : 0, ref || 0));
    let credits = spendable;
    let deals = 0;
    for (const ask of asks) {
        if (ask.price > takeBelow || deals >= MAX_UNLOCK_DEALS) break;
        const amount = Math.min(ask.amount, Math.floor(credits / ask.price));
        if (amount < 1) break;
        if (Game.market.deal(ask.id, amount) === OK) {
            credits -= amount * ask.price;
            deals++;
        }
    }
    if (deals) return;

    // 2. Bid: one tick over the best other bid, but under the cheapest ask (we would deal that
    //    instead) and under the ceiling.
    const topBid = highestPrice(competitors(CPU_UNLOCK, ORDER_BUY, 1));
    const lowAsk = lowestPrice(asks);
    let target = topBid > 0 ? topBid + TICK : (ref || 0);
    target = round(Math.min(target, lowAsk - TICK, ceiling));
    if (!(target > 0)) return;

    if (bid) {
        if (bid.price < target) {
            // Outbid: the raise fee is FEE x increase x remaining.
            if (credits >= (target - bid.price) * bid.remainingAmount * FEE + target) {
                Game.market.changeOrderPrice(bid.id, target);
            }
        } else if (bid.price > target + TICK) {
            // Paying more than needed (the bid above us went away): cutting is free.
            Game.market.changeOrderPrice(bid.id, target);
        }
        return;
    }
    const amount = Math.min(UNLOCK_LOT, Math.floor(credits / (target * (1 + FEE))));
    if (amount >= 1) {
        Game.market.createOrder({ type: ORDER_BUY, resourceType: CPU_UNLOCK, price: target, totalAmount: amount });
    }
}

// ---------------------------------------------------------------- selling

// Under SPEND_FLOOR: pixels straight into the best bids, enough to get back over it. A deal costs nothing
// to make. Bids under the floor price we would list at are left: a sell order does better once one can
// be paid for. Returns the pixels sold.
function recoverCredits() {
    if (Game.market.credits >= SPEND_FLOOR) return 0;
    let owned = Game.resources[PIXEL] || 0;
    if (owned < 1) return 0;
    const ref = referencePrice(PIXEL);
    const floor = ref ? ref * FLOOR_FRACTION : 0;
    const bids = competitors(PIXEL, ORDER_BUY, 1).filter(o => o.price >= floor).sort((a, b) => b.price - a.price);
    let short = SPEND_FLOOR + RECOVER_MARGIN - Game.market.credits, sold = 0, deals = 0;
    for (const bid of bids) {
        if (short <= 0 || owned < 1 || deals >= RECOVER_DEALS) break;
        const qty = Math.min(owned, bid.amount, Math.ceil(short / bid.price));
        if (Game.market.deal(bid.id, qty) !== OK) continue;
        deals++;
        owned -= qty;
        sold += qty;
        short -= qty * bid.price;
    }
    if (sold) console.log('[market] credits low (' + Math.floor(Game.market.credits) + '): sold ' + sold + ' pixels into bids');
    return sold;
}

// As many as the fee can be paid for: the whole stock's fee, all or nothing, listed none at all.
function listable(ask, wanted) {
    return Math.min(wanted, Math.floor(Math.max(0, Game.market.credits) / (ask * FEE)));
}

function sellPixels() {
    const owned = Game.resources[PIXEL] || 0;
    const order = myOrders(PIXEL, ORDER_SELL)[0];
    const ask = sellPrice(PIXEL, 1, 0, order && order.price, order ? order.remainingAmount : owned);
    if (!(ask > 0)) return;

    // A bid close to our ask: sell into it now instead of waiting.
    if (owned >= PIXEL_MIN_LOT) {
        const bids = competitors(PIXEL, ORDER_BUY, 1).sort((a, b) => b.price - a.price);
        if (bids.length && bids[0].price >= ask * PIXEL_TAKE_BID) {
            Game.market.deal(bids[0].id, Math.min(owned, bids[0].amount));
            return;
        }
    }

    if (order) {
        reprice(order, ask, raiseBudget());
        const more = listable(order.price, owned - order.remainingAmount);
        if (more >= PIXEL_MIN_LOT) Game.market.extendOrder(order.id, more);
    } else {
        const amount = listable(ask, owned);
        if (amount >= PIXEL_MIN_LOT) Game.market.createOrder({ type: ORDER_SELL, resourceType: PIXEL, price: ask, totalAmount: amount });
    }
}

// Surplus T3 compounds above the planner's keep level, listed from the room holding the most. A shard
// holding its minerals (runtime.world.holdMinerals: shardX) lists none, and takes down what it had listed.
function sellCompounds() {
    if (require('runtime.world').holdMinerals()) {
        withdrawMineralOrders();
        return;
    }
    const stock = labPlanner.empireStock();
    const budget = raiseBudget();
    for (const resource of labPlanner.sellable()) {
        const guards = require('system.guardBoosts');
        const surplus = labPlanner.surplus(resource, stock);
        let sellable = surplus;
        const guarded = guards.empireNeed()[resource] > 0;
        const orders = myOrders(resource, ORDER_SELL).filter(order => {
            const room = Game.rooms[order.roomName];
            const reserved = guards.reserved(order.roomName, resource);
            if (guarded && (order.remainingAmount > sellable || (reserved && room &&
                order.remainingAmount > Math.max(0, guards.stock(room, resource) - reserved)))) {
                Game.market.cancelOrder(order.id);
                return false;
            }
            sellable -= order.remainingAmount;
            return true;
        });
        if (orders.length) {
            // Volume of our biggest order: our orders sell one at a time, cheapest first.
            let volume = 0;
            let current = 0;
            for (const order of orders) {
                volume = Math.max(volume, order.remainingAmount);
                current = Math.max(current, order.price);
            }
            const ask = sellPrice(resource, MIN_COMPETITOR, MIN_SELL_PRICE, current, volume);
            // Smallest first: cheapest raises, so a short budget still moves the most orders.
            orders.sort((a, b) => a.remainingAmount - b.remainingAmount);
            for (const order of orders) reprice(order, ask, budget);
            continue;
        }
        if (surplus < 2000) continue;
        let room;
        for (const name in Game.rooms) {
            const r = Game.rooms[name];
            if (r.controller && r.controller.my && r.terminal &&
                (!room || (r.terminal.store[resource] || 0) > (room.terminal.store[resource] || 0))) room = r;
        }
        const amount = room ? Math.max(0, Math.min(surplus, room.terminal.store[resource] || 0,
            guards.stock(room, resource) - guards.reserved(room.name, resource))) : 0;
        if (amount < 1000) continue;
        const ask = sellPrice(resource, MIN_COMPETITOR, MIN_SELL_PRICE, 0, amount);
        if (budget.credits >= ask * amount * FEE) {
            budget.credits -= ask * amount * FEE;
            Game.market.createOrder({ type: ORDER_SELL, resourceType: resource, price: ask, totalAmount: amount, roomName: room.name });
        }
    }
}

// Our sell orders for minerals on this shard (runtime.world.mineralMaterial), cancelled: what is left
// in them stays in the terminal.
function withdrawMineralOrders() {
    const world = require('runtime.world');
    let cancelled = 0;
    for (const id in Game.market.orders) {
        const order = Game.market.orders[id];
        if (order.type !== ORDER_SELL || !world.mineralMaterial(order.resourceType)) continue;
        if (order.roomName && !Game.rooms[order.roomName]) continue;   // another shard's room
        if (Game.market.cancelOrder(id) === OK) cancelled++;
    }
    return cancelled;
}

// Trade goods (system.mineralBudget.tradeGood: silicon, metal, biomass, mist and their commodity
// chain) and ops are used by nothing here: sold first chance, every market run. Each room sells
// what its terminal holds into the best buy order still paying at least TRADE_FLOOR of the recent
// average; with no such bid it lists its stock once (one order per resource per room), priced to
// move. They used to be sold only every 1000 ticks, only into bids at or above the last price
// paid, which barely ever fell: 223k silicon and 18k biomass sat in the terminals.
const TRADE_FLOOR = 0.5;
const TRADE_MIN = 100;
const TRADE_ENERGY_RESERVE = 5000;   // terminal energy kept back from transaction costs
const MAX_TRADE_DEALS = 6;           // deals per run (10/tick game limit shared with others)
function sellTradeGoods() {
    const budget = require('system.mineralBudget');
    const world = require('runtime.world');
    let deals = 0;
    for (const name in Game.rooms) {
        const room = Game.rooms[name];
        const t = room.controller && room.controller.my && room.terminal;
        if (!t || t.cooldown) continue;
        for (const resource in t.store) {
            // Ops only above the operator's bank (system.mineralBudget.spareOps).
            const amount = resource === RESOURCE_OPS ? Math.min(t.store[resource] || 0, budget.spareOps(room)) : t.store[resource] || 0;
            if (amount < TRADE_MIN || !(budget.tradeGood(resource) || resource === RESOURCE_OPS)) continue;
            if (!world.maySell(resource)) continue;   // a mineral held on this shard
            const ref = referencePrice(resource);
            const floor = ref ? ref * TRADE_FLOOR : 0;
            const bids = competitors(resource, ORDER_BUY, 1).filter(o => o.price >= floor && o.price > 0)
                .sort((a, b) => b.price - a.price);
            if (bids.length && deals < MAX_TRADE_DEALS) {
                const bid = bids[0];
                let qty = Math.min(amount, bid.amount);
                const energy = (t.store[RESOURCE_ENERGY] || 0) - TRADE_ENERGY_RESERVE;
                const cost = world.transactionCost(qty, name, bid.roomName);
                if (cost > energy) qty = Math.floor(qty * Math.max(0, energy) / cost);
                if (qty >= TRADE_MIN && Game.market.deal(bid.id, qty, name) === OK) {
                    deals++;
                    break;   // one deal per terminal per run (cooldown)
                }
                continue;
            }
            if (myOrders(resource, ORDER_SELL).some(o => o.roomName === name)) continue;
            const ask = sellPrice(resource, 1, 0.001, 0, amount);
            if (Game.market.credits - CREDIT_RESERVE >= ask * amount * FEE) {
                Game.market.createOrder({ type: ORDER_SELL, resourceType: resource, price: ask, totalAmount: amount, roomName: name });
            }
        }
    }
    return deals;
}

// Batteries above each room's stockpile (system.batteries.forSale: what profitable rooms make for sale).
// Not where we trade with the allies (shardX): they get them there. Per room: into the best buy order paying
// at least what the energy in them is worth (BATTERY_ENERGY_COST x the energy reference price) and
// BATTERY_FLOOR of the battery's recent price, else one sell order from its terminal, repriced each run.
// A room's order is cancelled once it has nothing for sale (cracking, defending, back at its stockpile).
const BATTERY_ENERGY_COST = 12;   // energy one battery takes to make
const BATTERY_FLOOR = 0.7;
const BATTERY_MIN = 1000;
const MAX_BATTERY_DEALS = 3;
function sellBatteries() {
    if (require('system.allies').trading()) return 0;
    const world = require('runtime.world');
    if (!world.maySell(RESOURCE_BATTERY)) return 0;
    const b = require('system.batteries');
    const energyRef = referencePrice(RESOURCE_ENERGY) || 0;
    const ref = referencePrice(RESOURCE_BATTERY) || 0;
    const floor = Math.max(0.001, energyRef * BATTERY_ENERGY_COST, ref * BATTERY_FLOOR);
    const budget = raiseBudget();
    let deals = 0;
    for (const name in Game.rooms) {
        const room = Game.rooms[name];
        const t = room.controller && room.controller.my && room.terminal;
        if (!t) continue;
        const orders = myOrders(RESOURCE_BATTERY, ORDER_SELL).filter(o => o.roomName === name);
        const surplus = Math.min(b.forSale(room), t.store[RESOURCE_BATTERY] || 0);
        if (surplus < BATTERY_MIN) {
            if (!b.forSale(room)) for (const o of orders) Game.market.cancelOrder(o.id);
            continue;
        }
        const bids = competitors(RESOURCE_BATTERY, ORDER_BUY, 100).filter(o => o.price >= floor).sort((x, y) => y.price - x.price);
        if (bids.length && !t.cooldown && deals < MAX_BATTERY_DEALS) {
            let qty = Math.min(surplus, bids[0].amount);
            const energy = (t.store[RESOURCE_ENERGY] || 0) - TRADE_ENERGY_RESERVE;
            const cost = world.transactionCost(qty, name, bids[0].roomName);
            if (cost > energy) qty = Math.floor(qty * Math.max(0, energy) / cost);
            if (qty >= BATTERY_MIN && Game.market.deal(bids[0].id, qty, name) === OK) deals++;
            continue;
        }
        if (orders.length) {
            for (const o of orders) reprice(o, sellPrice(RESOURCE_BATTERY, 100, floor, o.price, o.remainingAmount), budget);
            continue;
        }
        const ask = sellPrice(RESOURCE_BATTERY, 100, floor, 0, surplus);
        if (budget.credits >= ask * surplus * FEE) {
            budget.credits -= ask * surplus * FEE;
            Game.market.createOrder({ type: ORDER_SELL, resourceType: RESOURCE_BATTERY, price: ask, totalAmount: surplus, roomName: name });
        }
    }
    return deals;
}

function handleMarketOperations() {
    if (Game.time % 50 !== 0) return;
    if (!require('runtime.world').market()) return;   // Seasonal World: no trading with other players
    sellTradeGoods();   // first chance, every run
    sellBatteries();
    cleanupOrders();
    const intershard = managesIntershard();
    if (intershard) {
        recoverCredits();
        buyCpuUnlocks();
    }
    if (Game.time % 100 === 0) {
        if (intershard) sellPixels();
        sellCompounds();   // room resources: every shard sells its own
        require('system.mineralBuy').run();   // base minerals for the boost labs, when critically low
        require('system.defenseBoost').supply();   // XKHO2 for rooms short of a full lab set
    }
}

function handleCPUUnlocking() {
    if (!require('runtime.world').accountResources()) return;   // Seasonal World: fixed CPU, no unlocks
    if (Game.shard.name == MARKET_SHARD) {
        let today = new Date();
        // Without a token unlock() just fails; checking first also stops a notify every tick.
        if ((Game.resources[CPU_UNLOCK] || 0) < 1) return;
        if (!Game.cpu.unlockedTime || (Game.cpu.unlockedTime - 600000) <= today.valueOf()) {
            if (Game.cpu.unlock() !== OK) return;

            let date = today.getFullYear()+'-'+(today.getMonth()+1)+'-'+today.getDate() + ' | ' + today.getHours() + ":" + today.getMinutes() + ":" + today.getSeconds();
            Game.notify('CPU Token Used. ' + date);
        }
    }
}

module.exports = { sellBatteries, withdrawMineralOrders, SPEND_FLOOR, recoverCredits, referencePrice, sellTradeGoods, MARKET_SHARD,managesIntershard, isIntershard, cleanupOrders, handleMarketOperations, handleCPUUnlocking, sellPrice, competitiveLevel, reprice, buyCpuUnlocks, sellPixels, sellCompounds, referencePrice, competitors };
