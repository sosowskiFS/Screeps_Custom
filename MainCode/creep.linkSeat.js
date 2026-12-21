// creep.linkSeat — a way in to the upgrade link for a creep bringing it energy.
//
// Upgraders by the link are parked (onPoint): nobody swaps them aside or paths through them
// (Traveler.pushBlocker, parkedCreeps). A link in a pocket has few tiles beside it, and once upgraders
// held them all nothing could reach it: shardSeason E21S28's link (22,33) has four, four upgraders stood
// on them with no energy, and the upgrade supplier and a loaded distributor waited outside for good.
//
// toLink walks a loaded creep to the link. With a tile beside it open and in reach: plain travel, nobody
// is moved. With none, it goes up to a held tile and trades places with the worker on it, unloads, and
// leaves; the worker then walks back to the link by itself (creep.upgrader). The worker gives way only
// for that: not for other traffic, not with the link full, not to an empty creep.
const WINDOW = 5;   // tiles round the link searched for a way to an open tile
const OFFSETS = [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]];
const apart = (ax, ay, b) => Math.max(Math.abs(ax - b.x), Math.abs(ay - b.y));

// Moves the creep when the tiles beside the upgrade link are held; false: travel as usual.
function approach(creep, link) {
    const room = creep.room;
    if (!room || !link || !link.pos || !creep.pos || creep.fatigue > 0 || creep.spawning) return false;
    if (!creep.store || !(creep.store[RESOURCE_ENERGY] > 0) || link.store.getFreeCapacity(RESOURCE_ENERGY) <= 0) return false;
    const up = require('system.links').upgradeLink(room);
    if (!up || up.id !== link.id) return false;
    const walkable = require('room.chokepoints').walkable(room);
    if (!walkable) return false;
    const { Traveler } = require('traveler');

    const held = new Map();   // tile -> the parked creep on it
    for (const c of Traveler.parkedCreeps(room)) if (c.name !== creep.name) held.set(c.pos.x * 50 + c.pos.y, c);
    const seats = OFFSETS.map(([dx, dy]) => ({ x: link.pos.x + dx, y: link.pos.y + dy }))
        .filter(s => s.x > 0 && s.y > 0 && s.x < 49 && s.y < 49 && walkable[s.x * 50 + s.y]);
    // Workers that chose their tile (upgraders, helpers) give way; fixed ones (miners, fighters) never.
    const taken = seats.filter(s => held.has(s.x * 50 + s.y) && !Traveler.fixedTile(held.get(s.x * 50 + s.y)));
    const open = seats.filter(s => !held.has(s.x * 50 + s.y));
    if (!taken.length) return false;

    const workerOn = s => held.get(s.x * 50 + s.y);
    const go = s => {
        creep.travelTo(workerOn(s).pos, { range: 1, maxRooms: 1 });
        return true;
    };
    const nearest = (list, p) => list.reduce((a, b) => (apart(b.x, b.y, p) < apart(a.x, a.y, p) ? b : a));
    if (apart(creep.pos.x, creep.pos.y, link.pos) > WINDOW) {
        if (open.length) return false;
        // All held: up to the one on the storage's side (fixed, so the path is kept on the way).
        return go(nearest(taken, (room.storage && room.storage.pos) || creep.pos));
    }

    // What it can walk to round the link without anybody moving. An open tile can still be out of reach
    // behind the held ones.
    const reach = new Set([creep.pos.x * 50 + creep.pos.y]);
    for (const t of reach) {
        for (const [dx, dy] of OFFSETS) {
            const x = ((t / 50) | 0) + dx, y = t % 50 + dy, n = x * 50 + y;
            if (x < 1 || y < 1 || x > 48 || y > 48 || apart(x, y, link.pos) > WINDOW) continue;
            if (walkable[n] && !held.has(n)) reach.add(n);
        }
    }
    if (open.some(s => reach.has(s.x * 50 + s.y))) return false;

    const beside = taken.filter(s => apart(creep.pos.x, creep.pos.y, s) === 1);
    for (const s of beside) {
        const worker = workerOn(s);
        if (worker.fatigue > 0 || Traveler.movedThisTick(worker)) continue;
        if (require('combat.tactics').unsafeFor(worker, creep.pos.x, creep.pos.y)) continue;
        if (worker.move(worker.pos.getDirectionTo(creep.pos)) !== OK) continue;
        Traveler.markMoved(worker);
        Traveler.markMoved(creep);
        creep.move(creep.pos.getDirectionTo(worker.pos));
        return true;
    }
    if (beside.length) return true;   // the worker can't move yet: wait beside it
    const near = taken.filter(s => OFFSETS.some(([dx, dy]) => reach.has((s.x + dx) * 50 + s.y + dy)));
    return near.length ? go(nearest(near, creep.pos)) : false;
}

// travelTo for a creep carrying energy to a link.
function toLink(creep, link, opts) {
    if (approach(creep, link)) return OK;
    return creep.travelTo(link, opts);
}

module.exports = { approach, toLink };
