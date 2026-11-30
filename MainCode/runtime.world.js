// runtime.world — which world the code runs in, and what that world offers.
//
// The Seasonal World (screeps.com/season, shard "shardSeason") is a separate, temporary server:
//   - one shard only: no other shards to share InterShardMemory with, no intershard portals,
//     no shard CPU limits to manage (CPU is a fixed amount there)
//   - no market of other players' orders (market() is false): the market holds NPC orders only
//     (npcMarket(): the current season's NPC traders buy commodities for score, system.commodities),
//     and terminals send only to our own terminals
//   - no pixels (Game.cpu.generatePixel is not a function) and no account resources to trade or
//     use (CPU unlocks)
//   - each season may change constants and add mechanics (handled per season, not here)
// Systems ask here instead of assuming the persistent MMO. Memory.settings.world = 'season'
// forces season behaviour (a private server running a season mod); = 'mmo' forces the reverse.
function isSeason() {
    const forced = Memory.settings && Memory.settings.world;
    if (forced === 'season') return true;
    if (forced === 'mmo') return false;
    return !!(Game.shard && /season/i.test(Game.shard.name || ''));
}

// Trading with other players: orders, deals, prices.
function market() {
    return !isSeason() && typeof Game.market === 'object' && !!Game.market && typeof Game.market.deal === 'function';
}

// Seasonal World: a market of NPC buy orders to sell commodities into (system.commodities).
function npcMarket() {
    return isSeason() && typeof Game.market === 'object' && !!Game.market && typeof Game.market.deal === 'function';
}

// Somewhere to sell deposit goods (system.mineralBudget keeps them instead of dumping them).
function sellsTradeGoods() {
    return market() || npcMarket();
}

// Shards whose rooms keep every mineral they hold: no base minerals, compounds or factory goods made
// straight from them (bars, oxidant, reductant, purifier, ghodium melt) are sold there, by order or by
// deal. shardX (2026-11-29): our allies there are going to war and the rooms stockpile.
// Memory.settings.holdMinerals = true / false forces it on or off for the shard it is set on.
const HOLD_MINERAL_SHARDS = new Set(['shardX']);
function holdMinerals() {
    const forced = Memory.settings && Memory.settings.holdMinerals;
    if (forced === true || forced === false) return forced;
    return !!(Game.shard && HOLD_MINERAL_SHARDS.has(Game.shard.name));
}

let mineralSet;
// Base minerals and every compound (anything in the REACTIONS table), and the commodities made
// directly from one of them.
function mineralMaterial(resource) {
    if (!mineralSet) {
        mineralSet = new Set();
        const reactions = typeof REACTIONS !== 'undefined' ? REACTIONS : {};
        for (const a in reactions) {
            mineralSet.add(a);
            for (const b in reactions[a]) { mineralSet.add(b); mineralSet.add(reactions[a][b]); }
        }
        const commodities = typeof COMMODITIES !== 'undefined' ? COMMODITIES : {};
        for (const res in commodities) {
            if (Object.keys(commodities[res].components || {}).some(c => c !== res && reactions[c])) mineralSet.add(res);
        }
    }
    return mineralSet.has(resource);
}

// Selling this resource to other players here: a market, and not a mineral held on this shard.
function maySell(resource) {
    return market() && !(holdMinerals() && mineralMaterial(resource));
}

// How many times its normal stock target each T3 boost is kept at (system.labs). shardX: double
// (2026-11-29), for the war there. Memory.settings.t3StockFactor (a number) overrides it.
const T3_STOCK_FACTOR = { shardX: 2 };
function t3StockFactor() {
    const forced = Memory.settings && Memory.settings.t3StockFactor;
    if (typeof forced === 'number' && forced > 0) return forced;
    return (Game.shard && T3_STOCK_FACTOR[Game.shard.name]) || 1;
}

// Generating pixels from the CPU bucket.
function pixels() {
    return !isSeason() && !!Game.cpu && typeof Game.cpu.generatePixel === 'function';
}

// Account resources (pixels, CPU unlocks) and Game.cpu.unlock().
function accountResources() {
    return !isSeason() && !!Game.resources && !!Game.cpu && typeof Game.cpu.unlock === 'function';
}

// Other shards to coordinate with through InterShardMemory and portals.
function multiShard() {
    return !isSeason() && typeof InterShardMemory !== 'undefined';
}

// Energy a terminal pays to send `amount` between two rooms: the game's formula when the market
// API offers it, else the same formula computed here.
function transactionCost(amount, fromRoom, toRoom) {
    if (Game.market && typeof Game.market.calcTransactionCost === 'function') return Game.market.calcTransactionCost(amount, fromRoom, toRoom);
    const distance = Game.map.getRoomLinearDistance(fromRoom, toRoom, true);
    return Math.ceil(amount * (1 - Math.exp(-distance / 30)));
}

module.exports = { isSeason, market, npcMarket, sellsTradeGoods, pixels, accountResources, multiShard, transactionCost, holdMinerals, mineralMaterial, maySell, t3StockFactor };
