// runtime.profile — opt-in CPU profile of unit (creep role) and room functions.
//
// Active only while Memory.settings.profile is true, the same switch as the phase profiler
// (runtime.metrics.runPhases). Off, every hook is one settings check and nothing is stored.
// On, it keeps bounded sums in Memory.profile so the result can be read from outside the game:
//   ticks, since            ticks sampled, first tick sampled
//   roles[role] = [cpu, runs, max]   one run = one creep's turn (cpu summed over all creeps)
//   fns[name]   = [cpu, calls, max]  room functions, summed over every room (some nest: see
//                                    the names below)
//   rooms[room] = cpu                per-room CPU with runtime.roomCpu's attribution
// Read: JSON.stringify(Memory.profile). Reset: delete Memory.profile.
//
// fns names: room.maintenance, room.visuals, room.structures (contains room.links, room.labs,
// room.powerSpawn, room.factory, room.nuker, room.terminalMarket, room.structureScan),
// room.observers, room.spawnLogic, room.towerIntel (once per tower room), room.towers (one call
// per tower), travel.pathfind
// (one call per new Traveler path, counted inside the creep roles too), path:<role> (the same
// path searches split by the role of the creep that asked). guard.*, def.*, creep.*, lab.*, op.*: parts of the phases
// and roles of those names. paths['<role> <from>><to>'] = [cpu, searches, max]: the trips path searches were made for.
const config = require('runtime.config');

function on() {
    return config.profilingEnabled();
}

function store() {
    let p = Memory.profile;
    if (!p || !p.roles) p = Memory.profile = { since: Game.time, ticks: 0, roles: {}, fns: {}, rooms: {} };
    return p;
}

function add(map, key, used) {
    if (!(used >= 0)) return;
    const e = map[key] || (map[key] = [0, 0, 0]);
    e[0] += used;
    e[1]++;
    if (used > e[2]) e[2] = used;
}

// Record one creep's turn.
function role(name, used) {
    add(store().roles, name || 'unknown', used);
}

// Record a measured function call (when the caller already has the reading).
function record(name, used) {
    if (on()) add(store().fns, name, used);
}

// Run fn and record its CPU under name; just runs it while profiling is off.
function measure(name, fn) {
    if (!on()) return fn();
    const start = Game.cpu.getUsed();
    try {
        return fn();
    } finally {
        add(store().fns, name, Game.cpu.getUsed() - start);
    }
}

// A path search: which trips cost most (role, from room > to room). At most PATHS_MAX trips are kept.
const PATHS_MAX = 300;
function path(role, from, to, used) {
    if (!on()) return;
    const p = store(), paths = p.paths || (p.paths = {}), key = role + ' ' + from + '>' + to;
    if (paths[key] || Object.keys(paths).length < PATHS_MAX) add(paths, key, used);
}

// End of tick: count the tick and fold this tick's per-room usage into the sums.
const WINDOW_KEEP = 5000;
function endTick(roomUsage) {
    if (!on()) {
        // A window's results (runtime.config PROFILE_WINDOW), read by now.
        if (Memory.profile && config.profileWindowOver() > WINDOW_KEEP) { delete Memory.profile; delete Memory.phaseCPU; }
        return;
    }
    const p = store();
    // What the game loads for us each tick, once: rooms in sight and ours, structures of ours, and those in rooms not ours.
    if (!p.world) {
        const all = Object.values(Game.structures || {}), away = all.filter(s => !(s.room && s.room.controller && s.room.controller.my));
        p.world = { rooms: Object.keys(Game.rooms).length, ours: Object.values(Game.rooms).filter(r => r.controller && r.controller.my).length,
            creeps: Object.keys(Game.creeps).length, structures: all.length, away: away.length, awayRooms: new Set(away.map(s => s.room && s.room.name)).size };
    }
    p.ticks++;
    for (const room in roomUsage || {}) p.rooms[room] = (p.rooms[room] || 0) + roomUsage[room];
    // Keep the stored floats short.
    if (Game.time % 10 === 0) {
        for (const map of [p.roles, p.fns, p.paths || {}]) {
            for (const k in map) { map[k][0] = Math.round(map[k][0] * 1000) / 1000; map[k][2] = Math.round(map[k][2] * 1000) / 1000; }
        }
        for (const k in p.rooms) p.rooms[k] = Math.round(p.rooms[k] * 1000) / 1000;
    }
}

module.exports = { on, role, record, measure, path, endTick };
