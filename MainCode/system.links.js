// system.links — link roles and transfers.
//
// Roles (Memory.linkRoles[room], set with the structure lists, system.industry):
//   up      the upgrade receiver: the link the upgraders draw from (nearest within 4 of the controller)
//   store   the storage receiver: the hub link beside the storage, where every home energy collector
//           takes first (creep.logistics.overflowSource)
//   senders every other link (by the sources, the upgrade miner's spot, anywhere else)
// Creeps ask by purpose (upgradeLink, storageLink) instead of by position in Memory.linkList.
//
// Transfers (every tick, runLinks): each sender off cooldown sends to a receiver with room enough to
// be worth a transfer (MIN_SEND: a link loses 3% and cools down a tick per tile): the upgrade link
// first, then the storage link. A full sender also sends a smaller load (MIN_FULL_SEND) so the
// miner beside it never has to drop its energy. Receivers are filled once per tick (what is already
// on its way counts). This replaced fixed pairs (first source link -> controller or storage link
// under 400): with three links (RCL6) the storage link took the second source link's place and
// received nothing, the upgrade miner dropped its energy whenever the controller link was full, and
// every such room kept a scraper.
// Feeding the upgrade link (feedUpgrade): while it runs low (under FEED_BELOW) with an upgrader in place
// beside it (within UPGRADER_NEAR), the storage link sends it what it holds, and the upgrade supplier
// fills the storage link from the storage beside it (creep.upsupplier) instead of walking each load
// to the controller. A link cools down a tick per tile it sends across: some 800 every 20 ticks from a
// storage 20 tiles off, four times what a supplier carries over that walk. Meanwhile nobody else takes
// from the storage link (creep.logistics.overflowSource). shardX's big upgraders stood idle by a dry
// upgrade link with the storage full. Not while the room is under attack (upgraders hold then:
// system.maintenance.attackHold), nor with the storage under FEED_STORAGE_MIN.
const FEED_BELOW = 200;
const FEED_STORAGE_MIN = 20000;
const UPGRADER_NEAR = 4;
const MIN_FEED = 50;
const FEED_SLACK = 100;
const UPGRADERS = new Set(['upgrader', 'upgraderNearDeath']);
// What the upgraders in place by the upgrade link burn a tick: a WORK part, an energy (boosts raise what
// it does, not what it costs).
function upgradersBy(room, up) {
    if (!up || typeof room.find !== 'function') return [];
    return require('runtime.cache').find(room, FIND_MY_CREEPS).filter(c => c.memory && UPGRADERS.has(c.memory.priority) &&
        !c.spawning && c.pos.inRangeTo(up, UPGRADER_NEAR));
}
function upgradeDraw(room, up) {
    let work = 0;
    for (const c of upgradersBy(room, up)) for (const p of c.body || []) if (p.type === WORK && p.hits > 0) work++;
    return work;
}
function feedReady(room, up, st) {
    return !!(up && st && room.storage && (room.storage.store[RESOURCE_ENERGY] || 0) >= FEED_STORAGE_MIN &&
        !require('system.maintenance').attackHold(room));
}
// Hub mode: the upgraders by the upgrade link burn more during one walk there from the storage link
// (their WORK times the distance, a tile a tick) than a supplier carries (HUB_MODE_LOAD). A load walked
// over is gone before the supplier gets there, and while it walks the storage link stands empty when it
// could send the next 800: shardX E27N39, 72 WORK 20 tiles off. The supplier stays by the storage link,
// keeping it full (creep.upsupplier), and the link feeds the upgrade link whenever it can. Per tick.
const HUB_MODE_LOAD = 400;
let hubCache = { t: -1, rooms: Object.create(null) };
function hubMode(room) {
    if (hubCache.t !== Game.time) hubCache = { t: Game.time, rooms: Object.create(null) };
    if (hubCache.rooms[room.name] !== undefined) return hubCache.rooms[room.name];
    const up = upgradeLink(room), st = storageLink(room);
    const apart = up && st && up.pos && st.pos ? Math.max(Math.abs(up.pos.x - st.pos.x), Math.abs(up.pos.y - st.pos.y)) : 0;
    const on = feedReady(room, up, st) && apart > 0 && upgradeDraw(room, up) * apart >= HUB_MODE_LOAD;
    return (hubCache.rooms[room.name] = on);
}
let feedCache = { t: -1, rooms: Object.create(null) };
function feedUpgrade(room) {
    if (feedCache.t !== Game.time) feedCache = { t: Game.time, rooms: Object.create(null) };
    if (feedCache.rooms[room.name] !== undefined) return feedCache.rooms[room.name];
    const up = upgradeLink(room), st = storageLink(room);
    // Low with an upgrader in place, or upgraders burning faster than anyone can walk it over (hubMode).
    const on = feedReady(room, up, st) && ((energy(up) < FEED_BELOW && upgradersBy(room, up).length > 0) || hubMode(room));
    return (feedCache.rooms[room.name] = on);
}

const MIN_SEND = 400;
const MIN_FULL_SEND = 100;
const FULL = 700;

function roles(roomName) {
    return (Memory.linkRoles && Memory.linkRoles[roomName]) || { senders: [] };
}

function get(id) {
    return id ? Game.getObjectById(id) : null;
}

function upgradeLink(room) {
    return get(roles(room.name || room).up);
}

function storageLink(room) {
    return get(roles(room.name || room).store);
}

function senders(room) {
    return (roles(room.name || room).senders || []).map(get).filter(Boolean);
}

// Sender links within range of a position (the upgrade miner's spot, a source).
function sendersNear(room, pos, range = 2) {
    return senders(room).filter(l => l.pos.inRangeTo(pos, range));
}

// Classify a room's links: { up, store, senders } (ids). storageLinkId / controllerLinkId: as chosen
// by the structure lists (system.industry).
function classify(links, storageLinkId, controllerLinkId) {
    return {
        up: controllerLinkId || null,
        store: storageLinkId || null,
        senders: links.filter(l => l.id !== storageLinkId && l.id !== controllerLinkId).map(l => l.id),
    };
}

function free(link) {
    return link.store ? link.store.getFreeCapacity(RESOURCE_ENERGY) : 800 - (link.energy || 0);
}
function energy(link) {
    return link.store ? link.store[RESOURCE_ENERGY] || 0 : link.energy || 0;
}

// One tick of transfers for a room; returns the transfers made ([senderId, receiverId, amount]).
function runLinks(room) {
    const r = roles(room.name);
    const receivers = [get(r.up), get(r.store)].filter(Boolean);
    if (!receivers.length) return [];
    const room8 = room.controller && room.controller.level >= 8;
    const incoming = new Map();
    const space = link => free(link) - (incoming.get(link.id) || 0);
    const made = [];
    const list = senders(room).filter(l => !l.cooldown && energy(l) > 0).sort((a, b) => energy(b) - energy(a));
    for (const sender of list) {
        const have = energy(sender);
        const full = have >= FULL;
        if (have < MIN_SEND && !full) continue;
        let target = null;
        for (const rec of receivers) {
            // At RCL8 the upgrade link only takes what an upgrader there draws: none full is fine.
            const room8Up = room8 && rec.id === r.up;
            const amount = Math.min(have, space(rec));
            if (amount >= MIN_SEND && !room8Up) { target = rec; break; }
            if (amount >= MIN_SEND && room8Up && !target) target = rec;
        }
        if (!target && full) target = receivers.find(rec => Math.min(have, space(rec)) >= MIN_FULL_SEND) || null;
        if (!target) continue;
        const amount = Math.min(have, space(target));
        if (sender.transferEnergy(target, amount) === OK) {
            incoming.set(target.id, (incoming.get(target.id) || 0) + amount);
            made.push([sender.id, target.id, amount]);
        }
    }
    // The storage link feeds the upgrade link (feedUpgrade).
    // A full load at a time: the link cools down a tick per tile whatever it sends, so 400 now and 400 a
    // cooldown later moved half what it can (seen on shardX E27N39, 20 tiles: 20 a tick instead of 40). It
    // sends once it holds what fills the upgrade link (all 800 when that is empty), FEED_SLACK short at most.
    const st = get(r.store), up = get(r.up);
    if (st && up && !st.cooldown && feedUpgrade(room)) {
        const amount = Math.min(energy(st), space(up));
        const full = Math.min(space(up), 800) - FEED_SLACK;
        if (amount >= MIN_FEED && amount >= full && st.transferEnergy(up, amount) === OK) {
            incoming.set(up.id, (incoming.get(up.id) || 0) + amount);
            made.push([st.id, up.id, amount]);
        }
    }
    return made;
}

// The most energy a tick that can reach the upgraders by the upgrade link: the storage link feeding it
// (800 a send, less LINK_LOSS_RATIO, a send every tile-distance ticks: hubMode) and the upgrade miner's
// source (its capacity over ENERGY_REGEN_TIME, less the loss) through its links. Infinity without the
// two links (the upgraders draw some other way: nothing to cap by). The spawner sizes upgrader WORK to
// it (spawn.BuildCreeps5.capUpgraders): a WORK part burns one energy a tick.
function upgradeThroughput(room) {
    const up = upgradeLink(room), st = storageLink(room);
    if (!up || !st || !up.pos || !st.pos) return Infinity;
    const loss = 1 - (typeof LINK_LOSS_RATIO === 'number' ? LINK_LOSS_RATIO : 0.03);
    const apart = Math.max(1, Math.max(Math.abs(up.pos.x - st.pos.x), Math.abs(up.pos.y - st.pos.y)));
    let rate = 800 * loss / apart;
    const sources = Memory.sourceList && Memory.sourceList[room.name];
    const source = sources && sources[1] && Game.getObjectById(sources[1]);
    if (source && sendersNear(room, source.pos, 2).length) {
        const regen = typeof ENERGY_REGEN_TIME === 'number' ? ENERGY_REGEN_TIME : 300;
        rate += (source.energyCapacity || 3000) / regen * loss;
    }
    return rate;
}

module.exports = { upgradeThroughput, hubMode, upgradeDraw, HUB_MODE_LOAD, feedUpgrade, FEED_BELOW, roles, upgradeLink, storageLink, senders, sendersNear, classify, runLinks, MIN_SEND, MIN_FULL_SEND };
