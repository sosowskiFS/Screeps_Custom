// combat.scavenge — does he live off what our dismantlers drop?
//
// Dismantling pays the dismantler 0.005 energy a hit (one a tick for each T3 WORK part); ours carry nothing, so it falls
// on the tile they stand on, beside his wall. shardX E27N36 (2026-12-21, 9529028-9530125): Harabi's room had no energy
// and two creeps left. One raid squad dropped about 36,000 by his rampart at 3,18; 39 of his creeps queued on it and took
// 28,200 in (100 a load), and the room was back to 48 creeps, extensions filled, defenders spawned.
// ATTACK takes nothing off a wall but its hits. Against a player seen to do this the dismantler squads carry ATTACK
// where they carried WORK (combat.siege.arm, system.attackQuads.armSquads): 120 a part a tick, not 200.
//
// Only our dismantlers' energy counts: the piles on tiles where one of ours dismantled (dropped, creep.attackQuad.fire),
// up to what it dropped there; and only what the room's owner's creeps beside such a pile gained as it shrank. Energy
// lying anywhere else (tombstones, his own piles, ours from a looter) never does.
//
//   dropped(room, creep)   a member of ours dismantled this tick
//   watch(room, owner)     once a tick, before the creeps act: the energy of ours his creeps took last tick
// Kept in the heap: after a global reset the count goes on from the next tick.
const DISMANTLE_ENERGY = 50 * 0.005;     // a WORK part's energy a tick, unboosted (DISMANTLE_POWER x DISMANTLE_COST)
const SCAVENGED_MIN = 500;               // taken by his creeps in one order: no accident (five of his haulers' loads)

const rooms = {};                        // room name -> { at, tiles: { 'x,y': { left, drop, had } }, his: { id: [x, y, energy] } }

function energyOf(c) { return (c.store && c.store[RESOURCE_ENERGY]) || 0; }
function dropped(roomName, creep, target) {
    const boost = (creep.body || []).reduce((n, p) => n + (p.type === WORK && p.hits > 0 ? (typeof BOOSTS === 'object' && BOOSTS[WORK] && BOOSTS[WORK][p.boost] && BOOSTS[WORK][p.boost].dismantle) || 1 : 0), 0);
    const amount = Math.floor(Math.min(boost * DISMANTLE_ENERGY, (target && target.hits || Infinity) * 0.005));
    const r = rooms[roomName] || (rooms[roomName] = { at: Game.time, tiles: {}, his: {} });
    const key = creep.pos.x + ',' + creep.pos.y;
    const t = r.tiles[key] || (r.tiles[key] = { left: 0, drop: 0, had: undefined });
    t.drop += amount;
}
function watch(room, owner) {
    const r = rooms[room.name];
    if (!r || !owner) return 0;
    const fresh = r.at === Game.time - 1;
    const piles = {};
    for (const p of room.find(FIND_DROPPED_RESOURCES)) if (p.resourceType === RESOURCE_ENERGY) piles[p.pos.x + ',' + p.pos.y] = (piles[p.pos.x + ',' + p.pos.y] || 0) + p.amount;
    const his = {}, gained = [];
    for (const h of room.find(FIND_HOSTILE_CREEPS)) {
        if (!h.owner || h.owner.username !== owner) continue;
        const e = energyOf(h), was = r.his[h.id];
        his[h.id] = [h.pos.x, h.pos.y, e];
        if (fresh && was && e > was[2]) gained.push({ x: was[0], y: was[1], n: e - was[2] });
    }
    let taken = 0;
    for (const key in r.tiles) {
        const t = r.tiles[key], now = piles[key] || 0;
        const ours = t.left + t.drop;
        if (fresh && t.had !== undefined) {
            // What is missing beyond the decay (a thousandth a tick), at most what ours dropped there.
            let loss = Math.min(ours, t.had + t.drop - Math.ceil(t.had / 1000) - now);
            const [x, y] = key.split(',').map(Number);
            for (const g of gained) {
                if (loss <= 0) break;
                if (g.n <= 0 || Math.max(Math.abs(g.x - x), Math.abs(g.y - y)) > 1) continue;
                const n = Math.min(loss, g.n);
                loss -= n; g.n -= n; taken += n;
            }
        }
        t.left = Math.min(now, ours);
        t.had = now; t.drop = 0;
        if (!now) delete r.tiles[key];
    }
    r.at = Game.time;
    r.his = his;
    // Nothing of ours lying there: nothing to watch until the next one dismantles.
    if (!Object.keys(r.tiles).length) delete rooms[room.name];
    return taken;
}

// The players known to do it: Memory.scavengers { player: { at, room, taken } }. Kept until taken back from the console
// (scavenger('Harabi', false)): with ATTACK nothing is dropped, so nothing could ever show that he stopped.
function known(player) { return !!(player && Memory.scavengers && Memory.scavengers[player]); }
function mark(player, room, taken) {
    (Memory.scavengers || (Memory.scavengers = {}))[player] = { at: Game.time, room, taken: Math.round(taken) };
}
function command(player, on = true) {
    if (!player) return 'scavengers: ' + (Object.keys(Memory.scavengers || {}).join(', ') || 'none') + "  (scavenger('Name') adds one, scavenger('Name', false) takes one off)";
    if (on) { if (!known(player)) mark(player, null, 0); return player + ': breach squads with ATTACK from now on'; }
    if (Memory.scavengers) delete Memory.scavengers[player];
    return player + ': breach squads with WORK again (until his creeps are seen taking what it drops)';
}

module.exports = { dropped, watch, known, mark, command, SCAVENGED_MIN };
