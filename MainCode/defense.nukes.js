// defense.nukes — nukes on their way to one of our rooms: ramparts over everything in the blast, strong enough to hold.
// Not for decoys (system.bait) nor rooms being retired.
//
// The game (engine, nukes/tick): a nuke does 10M on the tile it lands on and 5M on each tile within 2. A rampart takes its
// tile's damage first; only what is left over reaches what stands under it. Nukes add up on a tile, whether they land
// together or days apart, unless the rampart is repaired in between. It lands 50,000 ticks after its launch.
//
// So each tile needs (plan): the damage of every nuke that reaches it, the decay till they land and MARGIN on top.
//   - Every structure of ours in a blast gets a rampart; those standing alone in one (the ring) are raised too, and
//     so are walls. Roads and containers aren't: a rampart that holds costs 50,000 energy a tile, a road 300.
//   - Nukes landing within WAVE ticks of each other are one wave. A tile is raised for the first wave it doesn't
//     survive yet, earliest wave first; within a wave what costs us most first (WORTH), one after another: half
//     a rampart saves nothing, so with too little energy or time the spawns, storage and terminal are what is saved.
//   - More than the ramparts of this controller level can have (5M is out of reach before RCL5, 10M before RCL6):
//     for as many waves as they can take, else not at all.
//
// Who does it, before any other repair or building:
//   - run() (every CHECK_EVERY ticks) places the sites. base.builder leaves them alone (tiles).
//   - Repairers, and builders and repairers before links (work; creep.repair, creep.workV2): new ramparts out of danger of
//     decaying first (FRESH), then the sites, then the raising. Only a barrier about to fall to attackers comes first.
//   - Towers, by the room's repair target (repairTarget, system.rooms); every other tick when the repairers can't do it in
//     time (behind), which also gets the repairers their boost (creep.repair).
//   - Spawning (staffing, spawn.BuildCreeps5): as many of the largest repairers as it takes to be done half the
//     flight before landing, right after the room's essentials; no upgraders while short of energy.
//   - Energy: the room asks the others for it while what it needs is more than it has (energyShort, system.rooms).
//
// Memory.nukeDefense[room] = { nuke id: tick it lands }: what we have been told about. Console: nukeDefense().
const runtimeCache = require('runtime.cache');

const CHECK_EVERY = 10;
const MARGIN = 100000;
const DECAY = 3;                  // hits a rampart loses a tick (300 every 100)
const WAVE = 1000;
const FRESH = 10000;              // under this a rampart is about to decay away...
const FRESH_FULL = 50000;         // ...and is brought up to this before anything else
const HITS_MAX = { 2: 300000, 3: 1000000, 4: 3000000, 5: 10000000, 6: 30000000, 7: 100000000, 8: 300000000 };
const FLIGHT = 50000;
const DUTY = 0.6;                 // of its life a repairer spends repairing (fetching energy, walking)
const REPAIR = 100;               // hits a WORK part a tick, for one energy
const REPAIRERS_MAX = 6;
const KEEP_ENERGY = 20000;
const WORTH = { spawn: 10, storage: 10, terminal: 9, tower: 8, nuker: 6, factory: 5, lab: 5, powerSpawn: 5, link: 3, observer: 3, extension: 2, extractor: 2 };
const BARRIER = 1;
const NOT_COVERED = () => new Set([STRUCTURE_ROAD, STRUCTURE_CONTAINER, STRUCTURE_RAMPART, STRUCTURE_WALL, STRUCTURE_CONTROLLER]);

const key = (x, y) => x * 50 + y;

function incoming(room) {
    if (!room || !room.controller || !room.controller.my) return [];
    const nukes = runtimeCache.find(room, FIND_NUKES);
    if (!nukes || !nukes.length) return [];
    if (require('system.bait').isBait(room.name) || require('system.retire').retiring(room.name)) return [];
    return nukes;
}
function hitsMax(room) {
    const table = typeof RAMPART_HITS_MAX === 'object' ? RAMPART_HITS_MAX : HITS_MAX;
    return table[room.controller.level] || 0;
}

// { tiles: Map key -> { x, y, hits, id (its rampart or wall), what, worth, need, wave, lands }, beyond: [tiles nothing can
// save], nukes, waves } or null with no nuke coming. need: the hits to have now, 0 once it survives all it can.
let cacheTick = -1, cache = {};
function plan(room) {
    if (cacheTick !== Game.time) { cacheTick = Game.time; cache = {}; }
    if (cache[room.name] === undefined) cache[room.name] = makePlan(room);
    return cache[room.name];
}
function makePlan(room) {
    const nukes = incoming(room).slice().sort((a, b) => a.timeToLand - b.timeToLand);
    if (!nukes.length) return null;
    const table = typeof NUKE_DAMAGE === 'object' ? NUKE_DAMAGE : { 0: 10000000, 2: 5000000 };
    // Damage a tile takes in each wave.
    const waves = [], damage = new Map();
    for (const n of nukes) {
        if (!waves.length || n.timeToLand - waves[waves.length - 1].first > WAVE) waves.push({ first: n.timeToLand, last: n.timeToLand });
        const w = waves.length - 1;
        waves[w].last = n.timeToLand;
        for (let x = Math.max(0, n.pos.x - 2); x <= Math.min(49, n.pos.x + 2); x++) for (let y = Math.max(0, n.pos.y - 2); y <= Math.min(49, n.pos.y + 2); y++) {
            const k = key(x, y), list = damage.get(k) || damage.set(k, []).get(k);
            list[w] = (list[w] || 0) + (x === n.pos.x && y === n.pos.y ? table[0] : table[2]);
        }
    }
    const tiles = new Map(), skip = NOT_COVERED(), barriers = new Map();
    for (const s of runtimeCache.find(room, FIND_STRUCTURES)) {
        const k = key(s.pos.x, s.pos.y);
        if (!damage.has(k)) continue;
        const wall = s.structureType === STRUCTURE_WALL;
        if ((s.structureType === STRUCTURE_RAMPART && s.my) || (wall && s.hitsMax > 1)) barriers.set(k, s);
        if (!wall && (!s.my || (skip.has(s.structureType) && s.structureType !== STRUCTURE_RAMPART))) continue;
        if (wall && !(s.hitsMax > 1)) continue;   // a novice zone's border
        const worth = WORTH[s.structureType] || BARRIER, at = tiles.get(k);
        if (!at || worth > at.worth) tiles.set(k, { k, x: s.pos.x, y: s.pos.y, what: s.structureType, worth });
    }
    const max = hitsMax(room), beyond = [];
    for (const [k, t] of tiles) {
        const b = barriers.get(k);
        t.id = b && b.id; t.hits = b ? b.hits : 0; t.need = 0;
        let sum = 0, holds = 0;
        for (let w = 0; w < waves.length; w++) {
            const d = (damage.get(k) || [])[w];
            if (!d) continue;
            sum += d;
            const need = sum + MARGIN + DECAY * waves[w].last;
            if (need > max) { t.beyond = true; break; }
            holds = need;
            if (t.hits < need && !t.need) { t.need = need; t.wave = w; t.lands = waves[w].first; }
        }
        if (t.beyond) beyond.push(t);
        if (!holds) tiles.delete(k);   // not even the first one: nothing to gain
    }
    return { nukes, waves, tiles, beyond };
}

// What is left to do, in order: { t, kind: 'fresh' | 'site' | 'raise', site? }.
function jobs(room) {
    const p = plan(room);
    if (!p) return [];
    if (p.jobs) return p.jobs;
    const sites = new Map();
    for (const s of runtimeCache.find(room, FIND_MY_CONSTRUCTION_SITES)) if (s.structureType === STRUCTURE_RAMPART) sites.set(key(s.pos.x, s.pos.y), s);
    const rank = { fresh: 0, site: 1, raise: 2 }, out = [];
    for (const [k, t] of p.tiles) {
        if (!t.need) continue;
        if (!t.id) { if (sites.has(k)) out.push({ t, kind: 'site', site: sites.get(k) }); }
        else out.push({ t, kind: t.hits < FRESH ? 'fresh' : 'raise' });
    }
    out.sort((a, b) => rank[a.kind] - rank[b.kind] || a.t.wave - b.t.wave || b.t.worth - a.t.worth || (a.t.need - a.t.hits) - (b.t.need - b.t.hits) || a.t.k - b.t.k);
    return (p.jobs = out);
}

// ---------------------------------------------------------------- who does it
// A creep with WORK and energy: true when this tick was for the nukes.
function work(creep) {
    const room = creep.room;
    if (!room || !incoming(room).length || !creep.store || !(creep.store[RESOURCE_ENERGY] > 0) || !creep.getActiveBodyparts(WORK)) return false;
    const list = jobs(room);
    if (!list.length) { delete creep.memory.nukeTile; return false; }
    // The one it brings out of danger, up to FRESH_FULL; a site: the nearest; else the first.
    let job = list.find(j => j.t.k === creep.memory.nukeTile && j.t.id && j.t.hits < FRESH_FULL);
    if (!job) {
        job = list[0];
        if (job.kind === 'site') {
            const far = j => Math.max(Math.abs(j.t.x - creep.pos.x), Math.abs(j.t.y - creep.pos.y));
            job = list.filter(j => j.kind === 'site').reduce((a, b) => (far(b) < far(a) ? b : a));
        }
    }
    creep.memory.nukeTile = job.t.k;
    const target = job.kind === 'site' ? job.site : Game.getObjectById(job.t.id);
    if (!target) return false;
    const result = job.kind === 'site' ? creep.build(target) : creep.repair(target);
    if (result === ERR_NOT_IN_RANGE) creep.travelTo(target, { maxRooms: 1, range: 3 });
    else if (result === OK) {
        // Off tiles others need, still in reach of it (as creep.repair).
        const inReach = (x, y) => Math.max(Math.abs(x - job.t.x), Math.abs(y - job.t.y)) <= 3;
        if (!require('room.chokepoints').clearTile(creep, inReach)) require('traveler').Traveler.giveWay(creep, inReach);
    }
    return true;
}
// The room's repair target meanwhile (towers): the first rampart to raise, or undefined.
function repairTarget(room) {
    if (!incoming(room).length) return undefined;
    const job = jobs(room).find(j => j.t.id);
    return job && job.t.id;
}
// Is this rampart one to raise now, whatever its usual cap (tower.Operate, young rooms)?
function wanted(room, structure) {
    if (!structure || !structure.pos || !incoming(room).length) return false;
    const t = plan(room).tiles.get(key(structure.pos.x, structure.pos.y));
    return !!(t && t.need);
}
// Tiles a rampart (or its site) stays on, for base.builder: a Set of x * 50 + y.
const NONE = new Set();
function tiles(room) {
    return incoming(room).length ? new Set(plan(room).tiles.keys()) : NONE;
}

// ---------------------------------------------------------------- how much it takes
function hitsLeft(room) {
    let n = 0;
    const p = plan(room);
    if (p) for (const t of p.tiles.values()) if (t.need) n += t.need - t.hits;
    return n;
}
// Hits a tick to have every wave's tiles done `spare` ticks before it lands.
function rate(room, spare) {
    const p = plan(room);
    if (!p) return 0;
    const byWave = p.waves.map(() => 0);
    for (const t of p.tiles.values()) if (t.need) byWave[t.wave] += t.need - t.hits;
    let sum = 0, most = 0;
    byWave.forEach((n, w) => { sum += n; if (n) most = Math.max(most, sum / Math.max(500, p.waves[w].first - spare)); });
    return most;
}
function banked(room) {
    return [room.storage, room.terminal].reduce((n, s) => n + ((s && s.my !== false && s.store[RESOURCE_ENERGY]) || 0), 0);
}
function energyShort(room) {
    return incoming(room).length > 0 && hitsLeft(room) / REPAIR > banked(room) - KEEP_ENERGY;
}
// Repairers to have, each with `parts` WORK: done half the flight before landing, or as soon as it can. null: none needed.
function staffing(room, parts) {
    if (!incoming(room).length || !hitsLeft(room)) return null;
    const each = Math.max(1, parts) * REPAIR * DUTY;
    const first = Math.min(...plan(room).waves.map(w => w.first));
    const n = Math.ceil(rate(room, first > FLIGHT / 2 + 1000 ? FLIGHT / 2 : 0) / each);
    // Nothing to repair with: one, for when the energy asked for comes.
    return { repairers: banked(room) < KEEP_ENERGY / 2 ? 1 : Math.max(2, Math.min(REPAIRERS_MAX, n)), short: energyShort(room) };
}
// More than REPAIRERS_MAX of the largest repairers can do before it lands: towers and boosts help.
function behind(room) {
    return incoming(room).length > 0 && rate(room, 0) > REPAIRERS_MAX * 16 * REPAIR * DUTY;
}

// ---------------------------------------------------------------- every CHECK_EVERY ticks
// An error here must not stop the tick: kept in Memory.nukeDefenseError.
function run() {
    if (Game.time % CHECK_EVERY) return;
    for (const name in Game.rooms) {
        try { check(Game.rooms[name]); } catch (e) {
            Memory.nukeDefenseError = { t: Game.time, room: name, stack: String((e && e.stack) || e).slice(0, 600) };
        }
    }
    const told = Memory.nukeDefense;
    if (!told) return;
    for (const name in told) {
        for (const id in told[name]) if (told[name][id] <= Game.time) delete told[name][id];
        if (!Object.keys(told[name]).length) delete told[name];
    }
    if (!Object.keys(told).length) delete Memory.nukeDefense;
}
function check(room) {
    const nukes = incoming(room);
    if (!nukes.length) return;
    const p = plan(room);
    const all = Memory.nukeDefense || (Memory.nukeDefense = {}), told = all[room.name] || (all[room.name] = {});
    const news = nukes.filter(n => told[n.id] === undefined);
    for (const n of news) told[n.id] = Game.time + n.timeToLand;
    if (news.length) {
        const text = room.name + ': ' + news.length + ' nuke' + (news.length > 1 ? 's' : '') + ' incoming (' + news.map(n => n.pos.x + ',' + n.pos.y + ' from ' + n.launchRoomName + ' in ' + n.timeToLand).join('; ') +
            '), ' + nukes.length + ' in all. ' + p.tiles.size + ' tiles to cover, ' + Math.round(hitsLeft(room) / REPAIR) + ' energy' +
            (p.beyond.length ? '; ' + p.beyond.length + ' tiles take more than an RCL' + room.controller.level + ' rampart can hold' : '');
        console.log('[nukes] ' + text);
        Game.notify(text);
    }
    const sites = new Set(runtimeCache.find(room, FIND_MY_CONSTRUCTION_SITES).map(s => key(s.pos.x, s.pos.y)));
    const bare = [...p.tiles.values()].filter(t => t.need && !t.id && !sites.has(t.k)).sort((a, b) => a.wave - b.wave || b.worth - a.worth);
    for (const t of bare) if (room.createConstructionSite(t.x, t.y, STRUCTURE_RAMPART) === ERR_FULL) break;   // the rest next time
}

// ---------------------------------------------------------------- console
function report() {
    const lines = [];
    for (const name in Game.rooms) {
        const room = Game.rooms[name], nukes = incoming(room);
        if (!nukes.length) continue;
        const p = plan(room), list = [...p.tiles.values()], left = list.filter(t => t.need);
        lines.push(name + ': ' + nukes.map(n => n.pos.x + ',' + n.pos.y + ' in ' + n.timeToLand).join('; '));
        lines.push('  ' + (list.length - left.length) + ' of ' + list.length + ' tiles hold, ' + Math.round(hitsLeft(room) / REPAIR) + ' energy to go (' + banked(room) + ' stored)' + (behind(room) ? ', behind' : ''));
        for (const t of left.sort((a, b) => a.wave - b.wave || b.worth - a.worth).slice(0, 10)) lines.push('    ' + t.what + ' ' + t.x + ',' + t.y + ': ' + (t.hits / 1e6).toFixed(1) + ' of ' + (t.need / 1e6).toFixed(1) + 'M');
        if (p.beyond.length) lines.push('  not all of it can be held at RCL' + room.controller.level + ': ' + p.beyond.map(t => t.what + ' ' + t.x + ',' + t.y).join(', '));
    }
    return lines.length ? lines.join('\n') : 'No nukes on our rooms.';
}

module.exports = { incoming, plan, jobs, work, repairTarget, wanted, tiles, hitsLeft, rate, energyShort, staffing, behind, run, check, report, MARGIN, DECAY, FRESH, FRESH_FULL, REPAIRERS_MAX, WAVE };
