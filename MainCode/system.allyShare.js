// system.allyShare — the requests we publish to allies through system.simpleAllies: resource and
// funnel only. Worked out every REFRESH ticks (heap, per shard) and re-added every tick, as
// simpleAllies clears our requests at the start of each tick. We only ask; nothing here answers
// their requests.
//
// Segment 90 is public: anyone can read it, attackers too. So nothing about the account goes out
// (no econ: credits, stored energy, income, mineral nodes), and nothing that marks a room as weak:
// a room under attack or in a siege makes no requests at all, guard-boost needs (only a siege has
// them) are left out, and every request carries the same priority, so none reads as urgent.
//
// resource: energy for rooms in the energy queue (Memory.energyNeedRooms) when this shard's own spare
//   energy (storage + terminal above each room's reserve, system.energyFlow.RESERVE; worked out here,
//   never published) can't cover the queue; minerals for rooms in Memory.mineralNeed when the
//   shard's other rooms don't hold enough beyond their own 5,000 to cover them.
// funnel: the one room on the shard at RCL6 or 7, with a terminal, nearest its next level, and the
//   energy that level still needs. The room does not funnel anything itself yet: what arrives goes
//   to the terminal and is used as usual.
const REFRESH = 100;
const PRIORITY = 0.5;
const MINERAL_KEEP = 5000;      // a lab job's reagent stock (market.FindBuyers)
const MIN_REQUEST = 1000;
const ENERGY_TARGET = 250000;   // storage the energy queue fills a room to (system.rooms)

let cache = { t: -Infinity, resource: [], funnel: [] };

function owned() {
    const bait = require('system.bait');
    return Object.values(Game.rooms).filter(r => r.controller && r.controller.my && !bait.isBait(r.name));
}

function held(room, res) {
    let n = 0;
    for (const s of [room.storage, room.terminal]) if (s && s.store) n += s.store[res] || 0;
    return n;
}

// Under attack or in a siege: it asks for nothing, so its need doesn't show.
function attacked(room) {
    return (Memory.roomsUnderAttack || []).includes(room.name) || !!require('system.guardBoosts').roomState(room.name);
}

// Energy the shard's rooms could pass to each other: storage + terminal above their reserve.
function spareEnergy(rooms) {
    const flow = require('system.energyFlow');
    let n = 0;
    for (const room of rooms) if (room.storage && !attacked(room)) n += Math.max(0, held(room, RESOURCE_ENERGY) - flow.RESERVE(room.controller.level));
    return n;
}

function energyRequests(rooms, spare) {
    const out = [];
    let total = 0;
    const byName = new Map(rooms.map(r => [r.name, r]));
    for (const name of Memory.energyNeedRooms || []) {
        const room = byName.get(name);
        if (!room || !room.terminal || !room.storage || attacked(room)) continue;
        const amount = ENERGY_TARGET - (room.storage.store[RESOURCE_ENERGY] || 0);
        if (amount < MIN_REQUEST) continue;
        total += amount;
        out.push({ priority: PRIORITY, roomName: name, resourceType: RESOURCE_ENERGY, amount, terminal: true });
    }
    // Our own rooms serve the queue when they can.
    return total <= spare ? [] : out;
}

function mineralRequests(rooms) {
    const guard = require('system.guardBoosts');
    const out = [];
    const byName = new Map(rooms.map(r => [r.name, r]));
    for (const mineral in Memory.mineralNeed || {}) {
        const want = (Memory.mineralNeed[mineral] || []).map(n => byName.get(n))
            .filter(r => r && r.terminal && !attacked(r) && !guard.reserved(r.name, mineral))
            .map(room => ({ room, amount: MINERAL_KEEP - held(room, mineral) }))
            .filter(w => w.amount >= MIN_REQUEST);
        if (!want.length) continue;
        // What the shard's other rooms hold beyond their own lab stock could cover it.
        const wantSet = new Set(want.map(w => w.room.name));
        let covered = rooms.filter(r => !wantSet.has(r.name)).reduce((n, r) => n + Math.max(0, held(r, mineral) - MINERAL_KEEP), 0);
        for (const w of want) {
            if (covered >= w.amount) { covered -= w.amount; continue; }
            out.push({ priority: PRIORITY, roomName: w.room.name, resourceType: mineral, amount: Math.floor(w.amount - covered), terminal: true });
            covered = 0;
        }
    }
    return out;
}

function funnelRequests(rooms) {
    let best = null;
    for (const room of rooms) {
        const c = room.controller;
        if (!room.terminal || (c.level !== 6 && c.level !== 7) || !c.progressTotal || attacked(room)) continue;
        const left = c.progressTotal - c.progress;
        if (left > 0 && (!best || left < best.maxAmount)) {
            best = { maxAmount: left, goalType: c.level === 6 ? 1 : 2, roomName: room.name };   // EFunnelGoalType RCL7 / RCL8
        }
    }
    return best ? [best] : [];
}

function refresh() {
    const rooms = owned();
    cache = {
        t: Game.time,
        resource: energyRequests(rooms, spareEnergy(rooms)).concat(mineralRequests(rooms)),
        funnel: funnelRequests(rooms),
    };
}

// Adds our requests to simpleAllies for this tick (after its initRun).
function publish(allies) {
    if (Game.time - cache.t >= REFRESH) refresh();
    for (const r of cache.resource) allies.requestResource(r);
    for (const f of cache.funnel) allies.requestFunnel(f);
}

function reset() { cache = { t: -Infinity, resource: [], funnel: [] }; }

module.exports = { publish, refresh, reset, spareEnergy, energyRequests, mineralRequests, funnelRequests, REFRESH, PRIORITY };
