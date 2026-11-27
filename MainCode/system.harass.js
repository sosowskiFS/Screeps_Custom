// system.harass — raise what another player pays to keep a remote they took from us.
//
// A remote one of our homes was mining (in its plan, or under one of its hand-placed FarMining flags)
// that another player reserves, or mines under armed cover, is recorded as lost: Memory.remoteLost[room]
// = { h: home, by: player, res: 1 while they reserve it, t: last seen so, n: next harasser not before }.
// It is forgotten once the room is seen free of them, or claimed outright (a harasser would only feed
// towers there), or after LOST_TTL unseen.
//
// That home, and only for its lost rooms, sends one cheap harasser (creep.harasser) at a time, and the
// next one only HARASS_GAP after that one was ordered: a few hundred energy every few thousand ticks
// against their reserver, miners, haulers and the guards they need to keep it. No CLAIM part (it would
// cut its life to 600 ticks). On every shard, shardX included; never while the CPU governor sheds harassers
// (runtime.cpuGovernor 'harasser'), the home is missing an essential creep, or is under attack.
// Observers no longer send harassers at any room they see reserved.
const LOST_TTL = 100000;
const HARASS_GAP = 1500;
const WHITE = () => new Set(['Montblanc', 'Invader', 'Source Keeper'].concat(Memory.whiteList || []));

function lost() {
    return Memory.remoteLost || (Memory.remoteLost = {});
}

// The home mining this room: a plan node, a hand-placed FarMining flag named after the home, or the
// home it was already recorded for.
function minerHome(roomName) {
    for (const home in Memory.remotePlan || {}) {
        if ((Memory.remotePlan[home].list || []).some(e => e.r === roomName)) return home;
    }
    for (const name in Game.flags) {
        const flag = Game.flags[name];
        if (!name.includes('FarMining') || flag.pos.roomName !== roomName) continue;
        const home = name.split('FarMining')[0];
        if (Game.rooms[home] && Game.rooms[home].controller && Game.rooms[home].controller.my) return home;
    }
    const known = lost()[roomName];
    return known ? known.h : undefined;
}

// A visible room we mine (or lost): record it lost, or forget it. Called with the remote-mining checks.
function observe(room) {
    const all = lost();
    const c = room.controller;
    const white = WHITE();
    if (c && c.owner && !c.my) {
        delete all[room.name];   // claimed: their towers, not a remote any more
        return;
    }
    const reservedBy = c && c.reservation && !white.has(c.reservation.username) ? c.reservation.username : undefined;
    const players = room.find(FIND_HOSTILE_CREEPS).filter(h => h.owner && !white.has(h.owner.username));
    const working = players.find(h => h.body.some(p => p.type === WORK || p.type === CLAIM || p.type === CARRY));
    const by = reservedBy || (working && working.owner.username);
    if (!by) {
        delete all[room.name];
        return;
    }
    const home = minerHome(room.name);
    if (!home) return;
    const entry = all[room.name] || (all[room.name] = { h: home, n: 0 });
    entry.by = by;
    entry.t = Game.time;
    if (reservedBy) entry.res = 1; else delete entry.res;
}

function expire() {
    const all = lost();
    for (const room in all) if (Game.time - all[room].t > LOST_TTL) delete all[room];
}

// The harasser's body: 3 RANGED_ATTACK and a HEAL, a MOVE each (900): full speed off road, shooting from
// range 3 while it kites. Without the energy for that, 2 RANGED_ATTACK and their MOVE (400). Null below.
// Parts are lost front to back: the HEAL goes last, behind the MOVEs, so it is the last part to go and
// the harasser can still mend itself while it delays them (one was left kiting with its HEAL shot off).
function body(energyCapacity) {
    for (const [shoot, heal] of [[3, 1], [2, 0]]) {
        const out = [];
        for (let i = 0; i < shoot; i++) out.push(RANGED_ATTACK);
        for (let i = 0; i < shoot + heal; i++) out.push(MOVE);
        for (let i = 0; i < heal; i++) out.push(HEAL);
        if (out.reduce((n, p) => n + BODYPART_COST[p], 0) <= energyCapacity) return out;
    }
    return null;
}

// Spawning hook (system.spawning): { body, name, memory } for this home, or null.
function spawnOrder(homeName) {
    if (Game.time % 100 === 0) expire();
    const governor = require('runtime.cpuGovernor');
    if (!governor.allows('harasser')) return null;
    const home = Game.rooms[homeName];
    if (!home || !require('spawn.essentials').ok(home)) return null;
    if ((Memory.roomsUnderAttack || []).includes(homeName)) return null;
    const all = lost();
    for (const room of Object.keys(all)) {
        const entry = all[room];
        if (entry.h !== homeName || Game.time < (entry.n || 0)) continue;
        if (Object.values(Game.creeps).some(c => /^harasser/.test(c.memory.priority || '') && c.memory.destination === room)) continue;
        if (!require('system.reachability').reachable(homeName, room)) continue;
        const parts = body(home.energyCapacityAvailable);
        if (!parts) continue;
        return { body: parts, room, name: 'harasser', memory: { priority: 'harasser', destination: room, homeRoom: homeName, deathWarn: parts.length * 3 } };
    }
    return null;
}

// The order went through: the next harasser for that room not before HARASS_GAP.
function spawned(room) {
    const entry = lost()[room];
    if (entry) entry.n = Game.time + HARASS_GAP;
}

module.exports = { spawned, observe, spawnOrder, body, minerHome, expire, LOST_TTL, HARASS_GAP };
