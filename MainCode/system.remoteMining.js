// system.remoteMining — automatic remote mining: scouting, source selection and room safety.
//
// Scout:  from the moment a home has a storage, every room within REMOTE_RANGE (2) is looked at:
//         its observer if it has one, otherwise a 1-MOVE scout (50 energy). Each look is
//         summarised in Memory.remoteIntel (sources, owner, reservation, keeper lairs, hostile
//         towers). Rooms are looked at again when their intel gets old: free rooms after
//         INTEL_STALE, rooms another player reserved after RESCOUT_RESERVED, rooms another player
//         owns after RESCOUT_OWNED (they rarely change hands).
// Plan:   for each source in a free room, the round trip from the home's storage. A source is
//         worth mining when, after paying for the creeps that mine it (the miner, as many mules as
//         its round trip needs, at most MAX_MULES, and its share of the room's reserver), it still
//         returns at least MIN_NET_SHARE of its output. The plan (Memory.remotePlan[home].list,
//         nearest first) is the list of mining nodes: spawn.BuildFarCreeps staffs each node
//         directly and its creeps carry the node in memory (target()). No flags are placed any
//         more; flags this system placed before are removed and their creeps moved to their node.
//         Hand-placed FarMining/FarGuard flags still work as before, and their sources are left
//         to them.
//         A room another player reserves (off the whitelist) whose sources would make the plan is
//         contested instead: system.harass sends the home's harassers and a reserver to take it over.
// Safety: an armed player creep in a remote we can't beat there raises an alert for the room
//         (Memory.remoteStatus). While it lasts the room's workers wait at home (combat.tactics.avoidDanger)
//         and nothing new is spawned for it; a scout (or the home's observer) keeps the room in sight,
//         and the alert ends once the room has been seen clear HOLD ticks after their last sighting.
//         HOLD starts at HOLD_BASE and doubles with each alert within RECENT ticks of the one
//         before, MAX_HOLD at most. The room is never dropped from the plan: the old strikes backed a
//         room off for up to 50,000 ticks and dropped it after 4, so a rival's guard walking through
//         now and then kept it shut (shardSeason: E18S22 and E15S21 lost every remote to Shylo132).
//         A shardX decoy of ours is always in sight, and the cheapest remote there is (no reservation
//         to pay for): DECOY_QUIET ticks with no attack and it is back in the plan, whatever its
//         strikes. A room a whitelisted player owns, reserves or already works is left to them at once
//         (ceded): out of every plan, its creeps recalled. shardX E22N31, reclaimed, had 8,700 ticks of back-off left 39,000 ticks after its
//         last attack, and E23N32's and E24N32's 85 and 141 strikes kept them out as well.
const runtimeCache = require('runtime.cache');
const combatIntel = require('combat.intel');
const { getRoomAtOffset } = require('util.common');
const governor = require('runtime.cpuGovernor');
const maintenance = require('system.maintenance');
const { promised } = require('system.promised');

const ME = 'Montblanc';
const REMOTE_RANGE = 2;            // rooms (linear) from home considered for mining
const SOURCE_RATE = 10;            // 3000 energy / 300 ticks when reserved (claimers keep it so)
const MIN_NET_SHARE = 0.5;         // a source must keep at least this share of its output after creep costs
const MAX_MULES = 3;               // mules per source at most (CPU)
const MINER_COST = 1130;           // the far miner body (spawn.BuildFarCreeps)
const RESERVER_WORK = 450;         // ticks a reserver works at the controller (600 life less the trip)
const RESERVE_REFILL = 4000;       // reservation it can usefully add (a new one is sent below 1000; max 5000)
const COST = { carry: 50, move: 50, claim: 600 };
const cost = part => (typeof BODYPART_COST !== 'undefined' && BODYPART_COST[part]) || COST[part];
const TRIP_OVERHEAD = 6;           // withdraw, transfer and exit-tile ticks per round trip
const INTEL_REFRESH = 1000;        // re-record visible rooms at most this often
const INTEL_STALE = 20000;         // older intel needs a scout
const RESCOUT_RESERVED = 30000;    // a room another player reserved: looked at again this rarely
const RESCOUT_OWNED = 50000;       // a room another player owns: rarer still
const PLAN_INTERVAL = 2000;        // re-plan each home this often
const APPLY_INTERVAL = 50;         // retire old auto flags this often
const TRIP_TTL = 50000;            // cached round trips (terrain paths barely change)
const PATHS_PER_PLAN = 10;         // new path searches per tick; a big first plan spreads out
const SLOTS = ['', '2', '3', '4', '5', '6', '7', '8', '9'];
// Disable system
const INCIDENT_GAP = 100;          // sightings closer than this are one alert
const HOLD_BASE = 50;              // a first alert: clear this long after their last sighting
const MAX_HOLD = 400;
const RECENT = 3000;               // alerts this close together lengthen the hold; quiet this long: forgotten
const DECOY_QUIET = 500;
const DECOY_LOOK = 10;             // ticks between looks at decoys for armed visitors (system.harass)           // a decoy of ours with no attack for this long is mined again

function enabled(homeName) {
    if (Memory.settings && Memory.settings.autoRemote === false) return false;
    if (!require('runtime.config').remoteMiningEnabled()) return false;
    if (require('system.retire').retiring(homeName)) return false;
    return !Game.flags[homeName + 'NoAutoRemote'];
}

function mem(key) {
    return Memory[key] || (Memory[key] = {});
}

// ---------------------------------------------------------------- intel

function recordIntel(room) {
    // Our own rooms are homes, not remotes; except shardX bait rooms (system.bait): ours, so never
    // reserved, and mined like any remote (W1N9 had no remote at all, the rooms round it being its
    // decoys or another player's).
    require('room.status').noteBorderWalls(room);
    const ours = !!(room.controller && room.controller.my);
    if (ours && !require('system.bait').isBait(room.name)) return;
    const controller = room.controller;
    let towers = 0;
    if (controller && controller.owner && !controller.my) {
        towers = runtimeCache.find(room, FIND_HOSTILE_STRUCTURES, { filter: { structureType: STRUCTURE_TOWER } }).length;
    }
    mem('remoteIntel')[room.name] = {
        t: Game.time,
        s: runtimeCache.find(room, FIND_SOURCES).map(s => [s.id, s.pos.x, s.pos.y]),
        c: controller ? 1 : 0,
        o: controller && controller.owner && !ours ? controller.owner.username : undefined,
        b: ours ? 1 : undefined,
        r: controller && controller.reservation ? controller.reservation.username : undefined,
        f: friendAtWork(room) ? 1 : undefined,
        k: runtimeCache.find(room, FIND_STRUCTURES, { filter: { structureType: STRUCTURE_KEEPER_LAIR } }).length ? 1 : 0,
        tw: towers,
    };
}

function refreshVisibleIntel() {
    const intel = mem('remoteIntel');
    for (const name in Game.rooms) {
        const record = intel[name];
        if (!record || Game.time - record.t >= INTEL_REFRESH) recordIntel(Game.rooms[name]);
    }
}

function homeRooms() {
    const homes = [];
    const seen = new Set();
    for (const name in Game.spawns) {
        const room = Game.spawns[name].room;
        if (seen.has(room.name)) continue;
        seen.add(room.name);
        // A decoy's spawns make no creeps (system.bait): no home.
        if (room.controller && room.controller.my && room.storage && !require('system.bait').isBait(room.name)) homes.push(room);
    }
    return homes;
}

function nearbyRooms(homeName) {
    const rooms = [];
    for (let dx = -REMOTE_RANGE; dx <= REMOTE_RANGE; dx++) {
        for (let dy = -REMOTE_RANGE; dy <= REMOTE_RANGE; dy++) {
            if (dx || dy) rooms.push(getRoomAtOffset(dx, dy, homeName));
        }
    }
    return rooms;
}

// ---------------------------------------------------------------- safety / disable

function status(roomName) {
    return mem('remoteStatus')[roomName];
}

// Alerts are forgotten RECENT ticks after their last sighting, seen clear or not, and holds from before
// the switch to alerts (back-offs of up to 50,000 ticks) are cut to MAX_HOLD. Every 100 ticks.
function expireStrikes() {
    const all = mem('remoteStatus');
    for (const name of Object.keys(all)) {
        const st = all[name];
        if (st.until > st.last + MAX_HOLD) st.until = st.last + MAX_HOLD;
        if (Game.time - st.last > RECENT && Game.time >= st.until) delete all[name];
    }
}

// How long after their last sighting the room must be seen clear, for the strikes-th alert in a row.
function hold(strikes) {
    return Math.min(HOLD_BASE * Math.pow(2, Math.max(0, strikes - 1)), MAX_HOLD);
}

// An armed player creep seen in the remote (or a miner attacked, or the room taken). Sightings within
// INCIDENT_GAP of the last are the same alert and keep the hold running from now; a new alert within
// RECENT of the last doubles it (strikes: alerts in a row), a later one starts again at HOLD_BASE.
function noteIncident(roomName, reason) {
    const all = mem('remoteStatus');
    let st = all[roomName];
    if (!st) st = all[roomName] = { strikes: 0, last: -Infinity, until: 0 };
    const continuing = Game.time - st.last < INCIDENT_GAP;
    if (!continuing) {
        if (Game.time - st.last > RECENT) st.strikes = 0;
        st.strikes++;
        const message = Game.time + ' : remote ' + roomName + ' alert (' + reason + '), ' + st.strikes +
            ' in a row, clear ' + hold(st.strikes) + ' ticks after their last sighting';
        Memory.LastNotification = message;
        console.log(message);
    }
    st.last = Game.time;
    st.reason = reason;
    st.until = Math.min(Math.max(st.until, Game.time + hold(st.strikes)), Game.time + MAX_HOLD);
    delete st.clear;
}

// On alert: from the first sighting until the room is seen clear once its hold has run. Its workers wait
// at home meanwhile (combat.tactics.avoidDanger) and nothing new is spawned for it.
function isDisabled(roomName) {
    const st = status(roomName);
    if (!st) return false;
    return Game.time < st.until || !(st.clear >= st.until);
}

// On alert and out of sight: a scout goes to watch it (creep.farScout stays there until the all-clear),
// or the home's observer looks.
function needsProbe(roomName) {
    return isDisabled(roomName) && !Game.rooms[roomName];
}

// Can our creeps work this room at all? Not while another player owns or reserves its controller:
// harvest and reserveController fail there. Seen now, else the last intel (Memory.remoteIntel). An
// Invader reservation counts as workable (our reservers attack it off), as does a room with no
// controller. A struck room that is still workable is worked by the creeps already out
// (combat.tactics.avoidDanger); only spawning waits for its back-off (isDisabled).
function workable(roomName) {
    const room = Game.rooms[roomName];
    const theirs = name => !!name && name !== ME && name !== 'Invader';
    if (room) {
        const c = room.controller;
        return !c || !(theirs(c.owner && c.owner.username) || theirs(c.reservation && c.reservation.username));
    }
    const intel = Memory.remoteIntel && Memory.remoteIntel[roomName];
    return !(intel && (theirs(intel.o) || theirs(intel.r)));
}

// A whitelisted player (never us, though we may be on our own list).
function friend(name) {
    return !!name && name !== ME && (Memory.whiteList || []).includes(name);
}
// Whitelisted miners at a source or a claimer at the controller of a room neither owned nor reserved by us:
// they were there first. Creeps only passing through don't count.
function friendAtWork(room) {
    const c = room.controller;
    if (!c || c.my || (c.reservation && c.reservation.username === ME)) return false;
    const friends = runtimeCache.find(room, FIND_HOSTILE_CREEPS).filter(h => h.owner && friend(h.owner.username) && h.body);
    if (!friends.length) return false;
    const near = (a, b) => !!a && !!b && Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) <= 1;
    const has = (h, type) => h.body.some(p => p.type === type);
    const sources = runtimeCache.find(room, FIND_SOURCES);
    return friends.some(h => (has(h, CLAIM) && near(h.pos, c.pos)) || (has(h, WORK) && sources.some(s => near(h.pos, s.pos))));
}
// A room left to a whitelisted player: promised to them (system.promised), theirs, reserved by them, or worked by them
// already. Seen now, else the last intel.
function ceded(roomName) {
    const room = Game.rooms[roomName];
    if (promised(roomName)) return !(room && room.controller && room.controller.my);
    if (room) {
        const c = room.controller;
        return !!c && !c.my && (friend(c.owner && c.owner.username) || friend(c.reservation && c.reservation.username) || friendAtWork(room));
    }
    const intel = Memory.remoteIntel && Memory.remoteIntel[roomName];
    return !!intel && (friend(intel.o) || friend(intel.r) || !!intel.f);
}
// Out of every home's plan now, not at its next one; its creeps go home (cutOff), and no guard, reserver or
// harasser is wanted there.
function cede(room) {
    const plans = mem('remotePlan'), name = room.name;
    const planned = Object.values(plans).some(p => p.list.some(e => e.r === name));
    const intel = mem('remoteIntel')[name];
    if (planned || !intel || Game.time - intel.t >= INTEL_REFRESH) recordIntel(room);
    for (const plan of Object.values(plans)) plan.list = plan.list.filter(e => e.r !== name);
    delete mem('remoteStatus')[name];
    if (Memory.remoteLost) delete Memory.remoteLost[name];
    if (Memory.FarClaimerNeeded) delete Memory.FarClaimerNeeded[name];
    const list = Memory.FarRoomsUnderAttack, at = list ? list.indexOf(name) : -1;
    if (at !== -1) list.splice(at, 1);
    if (planned) console.log(Game.time + ' : remote ' + name + ' left to a whitelisted player');
}

// Hostile signals in a visible room we mine (or plan to).
function inspectRoom(room) {
    if (ceded(room.name)) return cede(room);
    const controller = room.controller;
    if (controller && controller.owner && controller.owner.username !== ME) {
        noteIncident(room.name, 'claimed by ' + controller.owner.username);
        return;
    }
    // Armed player creeps (not healers alone, not Invaders: the guards handle those) our side there doesn't beat.
    const intel = combatIntel.roomIntel(room);
    const armed = intel.players && intel.verdict !== 'win' &&
        intel.threats.find(c => c.owner.username !== 'Invader' && combatIntel.assess(c).dps > 0);
    if (armed) {
        noteIncident(room.name, 'attacked by ' + armed.owner.username);
        return;
    }
    const st = status(room.name);
    if (st && controller && controller.my && Game.time - st.last >= DECOY_QUIET && require('system.bait').isBait(room.name)) {
        delete mem('remoteStatus')[room.name];
        replanNear(room.name);
        const message = Game.time + ' : decoy ' + room.name + ' mined again (' + st.strikes + ' strikes cleared)';
        Memory.LastNotification = message;
        console.log(message);
        return;
    }
    if (st && Game.time >= st.until && !(st.clear >= st.until)) {
        st.clear = Game.time; // hold over and seen clear: back to work
        const message = Game.time + ' : remote ' + room.name + ' clear (' + (Game.time - st.last) + ' ticks after their last sighting)';
        Memory.LastNotification = message;
        console.log(message);
    }
    if (st && st.clear >= st.until && Game.time - st.last > RECENT) {
        delete mem('remoteStatus')[room.name];
    }
}

// Homes in range look at their plan again on their next turn, not at the end of PLAN_INTERVAL.
function replanNear(roomName) {
    const plans = mem('remotePlan');
    for (const home of Object.keys(plans)) {
        if (Game.map.getRoomLinearDistance(home, roomName) <= REMOTE_RANGE) plans[home].t = Game.time - PLAN_INTERVAL;
    }
}

// Memory.FarRoomsUnderAttack is otherwise cleared only by a guard walking in. A room in sight with no hostile
// in it needs none: shardX's list held 160 rooms, among them decoys long quiet, and E23N31 spent
// energy on a far guard for each decoy as soon as it could mine it again.
function clearQuietAttacks() {
    const list = Memory.FarRoomsUnderAttack;
    if (!list) return 0;
    let cleared = 0;
    for (let i = list.length - 1; i >= 0; i--) {
        const room = Game.rooms[list[i]];
        if (!room || runtimeCache.find(room, FIND_HOSTILE_CREEPS).length) continue;
        list.splice(i, 1);
        cleared++;
    }
    return cleared;
}

// Rooms we mine or plan to mine (any home), refreshed every APPLY_INTERVAL ticks.
let interest = { tick: -Infinity, rooms: new Set() };
function interestRooms() {
    if (Game.time - interest.tick < APPLY_INTERVAL) return interest.rooms;
    const rooms = new Set();
    for (const name in Game.flags) {
        if (name.includes('FarMining') || name.includes('FarGuard')) rooms.add(Game.flags[name].pos.roomName);
    }
    for (const home in Memory.remotePlan || {}) {
        for (const entry of Memory.remotePlan[home].list) rooms.add(entry.r);
    }
    for (const roomName in Memory.remoteStatus || {}) rooms.add(roomName);
    for (const roomName in Memory.remoteLost || {}) rooms.add(roomName);   // remotes taken from us (system.harass)
    interest = { tick: Game.time, rooms };
    return rooms;
}

// ---------------------------------------------------------------- nodes

// A plan entry is a node: { r: room, id: source id, x, y, trip }. Slot order (nearest first) is
// what the 25M/50M rampart caps cut: from the third node with a 50mCap flag, from the fifth with
// a 25mCap flag (spawn.BuildFarCreeps).
function nodes(homeName) {
    const plan = Memory.remotePlan && Memory.remotePlan[homeName];
    return plan ? plan.list : [];
}

// What a remote creep works for: its hand-placed flag, or its node. Either way an object with
// name, pos, room and remove(), as the roles used to get from Game.flags. Removing a node (the
// room was taken, or the miner was attacked) registers an incident: the room is backed off.
function target(creep) {
    const m = creep.memory;
    const flag = m.targetFlag && Game.flags[m.targetFlag];
    if (flag) return flag;
    const n = m.node;
    if (!n) return undefined;
    return {
        name: 'node:' + n.id, pos: new RoomPosition(n.x, n.y, n.r),
        get room() { return Game.rooms[n.r]; },
        remove() { noteIncident(n.r, 'mining stopped (' + creep.name + ')'); },
    };
}

// A node as a creep carries it.
function nodeRef(entry) {
    return { id: entry.id, r: entry.r, x: entry.x, y: entry.y, trip: entry.trip };
}
// A room's guard post (centre), for farGuard creeps sent to a node's room.
function guardRef(roomName) {
    return { id: 'room:' + roomName, r: roomName, x: 25, y: 25, guard: 1 };
}

// ---------------------------------------------------------------- planning

// Hauling for one source: mules of up to 25 CARRY/MOVE pairs (as many as the home affords),
// together carrying one round trip of output plus 15%.
function haul(energyCapacity, trip) {
    const affordable = Math.max(1, Math.min(25, Math.floor(energyCapacity / (cost(CARRY) + cost(MOVE)))));
    const total = Math.ceil(SOURCE_RATE * trip * 1.15 / CARRY_CAPACITY);
    const mules = Math.max(1, Math.ceil(total / affordable));
    return { mules, pairs: Math.max(4, Math.min(affordable, Math.ceil(total / mules))) };
}

// Energy per tick a source returns after its creeps: the miner, its mules and its share of the
// room's reserver. A reserver (CLAIM/MOVE pairs as spawn.BuildFarCreeps builds them) adds a tick
// of reservation per CLAIM per working tick, so one covers CLAIM x RESERVER_WORK ticks (up to the
// refill window) before the next is due: about 1.4 energy/tick per room at any size. A room of ours
// (a shardX decoy, noReserver) needs none.
function netGain(energyCapacity, trip, sourcesInRoom, noReserver) {
    const h = haul(energyCapacity, trip);
    const pair = cost(CLAIM) + cost(MOVE);
    const claims = Math.max(1, Math.min(8, Math.floor(energyCapacity / pair)));
    const reserverPerTick = claims * pair / Math.min(RESERVE_REFILL + RESERVER_WORK, claims * RESERVER_WORK);
    const life = typeof CREEP_LIFE_TIME === 'number' ? CREEP_LIFE_TIME : 1500;
    const spend = MINER_COST / life + h.mules * h.pairs * (cost(CARRY) + cost(MOVE)) / life +
        (noReserver ? 0 : reserverPerTick / Math.max(1, sourcesInRoom));
    return SOURCE_RATE - spend;
}

function worthMining(energyCapacity, trip, sourcesInRoom, noReserver) {
    return haul(energyCapacity, trip).mules <= MAX_MULES && netGain(energyCapacity, trip, sourcesInRoom, noReserver) >= SOURCE_RATE * MIN_NET_SHARE;
}

function muleCapacity(energyCapacity) {
    // Mirrors getMuleBuild in spawn.BuildFarCreeps: CARRY/MOVE pairs only (max 25).
    const pairs = Math.max(0, Math.min(25, Math.floor(energyCapacity / 100)));
    return pairs * CARRY_CAPACITY;
}

// Reserved by another player (not us, not the Invaders), from the room's intel.
function playerReserved(intel) {
    return !!(intel && intel.r && intel.r !== ME && intel.r !== 'Invader');
}

// A room another player reserves that we would push them out of (system.harass): anyone off the
// whitelist. Whitelisted players' remotes are left to them.
function contestable(intel) {
    return playerReserved(intel) && !require('system.harass').white(intel.r);
}

// Rooms left to a neighbour by agreement, per shard: never planned as remotes (so never contested or
// harassed either). Creeps may still path through them. Rooms not to be claimed either: system.promised. shardSeason E14S21 and E13S21: QzarSTB's.
const HANDS_OFF = { shardSeason: ['E14S21', 'E13S21'] };
function handsOff(roomName) {
    if (promised(roomName)) return true;
    const list = HANDS_OFF[Game.shard && Game.shard.name];
    return !!list && list.includes(roomName);
}

// contesting: a player reservation we would contest doesn't rule the room out (planHome sorts it out).
function eligibleRoom(roomName, intel, homeName, contesting) {
    if (!intel || !intel.c || !intel.s.length) return false;
    if (handsOff(roomName)) return false;
    if (intel.f && !intel.b) return false;                       // a whitelisted player mines it
    if (intel.o) return false;                                   // owned by anyone (us included: that's a home)
    if (playerReserved(intel) && !(contesting && contestable(intel))) return false; // reserved by a player
    if (intel.k || intel.tw) return false;                       // keeper rooms and towers need other roles
    if (Memory.blockedRooms && Memory.blockedRooms.indexOf(roomName) !== -1) return false;
    // Alerts never take a room out of the plan: only spawning for it waits (isDisabled).
    return require('room.status').accessible(homeName, roomName);
}

// Can creeps from this home get there? No: a novice or respawn zone (room.status). Hand-placed
// FarMining flags came with no such check: shard2 E49N33 kept building miners and mules for E48N33 and
// E48N34, a respawn zone, and they stood at its border wall.
function reachable(homeName, roomName) {
    return require('room.status').accessible(homeName, roomName);
}

// A remote creep whose work is out of reach, or left to a whitelisted player, goes home and is recycled. True when
// it was handled.
function cutOff(creep) {
    const work = target(creep);
    const home = creep.memory.homeRoom;
    if (work && home && ceded(work.pos.roomName)) {
        require('creep.recall').recall(creep);
        return true;
    }
    if (!work || !home || creep.room.name === work.pos.roomName || reachable(home, work.pos.roomName)) return false;
    require('creep.recall').recall(creep);
    return true;
}

// Round trip for a far mule: loaded leg pays swamp fatigue (1 MOVE per CARRY), empty leg doesn't.
function roundTrip(origin, target) {
    const result = PathFinder.search(origin, { pos: target, range: 1 }, {
        plainCost: 1,
        swampCost: 5,
        maxRooms: 2 * REMOTE_RANGE + 1,
        maxOps: 8000,
        roomCallback: roomName => {
            const intel = Memory.remoteIntel && Memory.remoteIntel[roomName];
            if (intel && intel.o && intel.o !== ME) return false;
            if (Memory.blockedRooms && Memory.blockedRooms.indexOf(roomName) !== -1) return false;
            return undefined;
        },
    });
    if (result.incomplete) return undefined;
    return result.cost + result.path.length + TRIP_OVERHEAD;
}

function flagKey(roomName, x, y) {
    return roomName + ':' + x + ':' + y;
}

function planHome(home) {
    const plans = mem('remotePlan');
    const intel = mem('remoteIntel');

    // Sources another home already mines, and any source under a hand-placed FarMining flag (this
    // home's too: the flag's creeps mine it), stay theirs. Old auto flags being retired don't count.
    const taken = new Set();
    for (const other in plans) {
        if (other === home.name) continue;
        for (const entry of plans[other].list) taken.add(entry.id);
    }
    const auto = Memory.remoteAuto || {};
    for (const name in Game.flags) {
        if (!name.includes('FarMining') || Object.values(auto).some(a => a[name] !== undefined)) continue;
        const pos = Game.flags[name].pos;
        taken.add(flagKey(pos.roomName, pos.x, pos.y));
    }

    const trips = mem('remoteTrips')[home.name] || (Memory.remoteTrips[home.name] = {});
    let searches = 0;
    let complete = true;
    const list = [];
    for (const roomName of nearbyRooms(home.name)) {
        if (!eligibleRoom(roomName, intel[roomName], home.name, true)) continue;
        const contested = playerReserved(intel[roomName]);
        for (const [id, x, y] of intel[roomName].s) {
            if (taken.has(id) || taken.has(flagKey(roomName, x, y))) continue;
            let cached = trips[id];
            if (!cached || Game.time - cached.t > TRIP_TTL) {
                if (searches >= PATHS_PER_PLAN) {
                    complete = false;
                    continue;
                }
                searches++;
                // null = unreachable; cached too so it is not searched again every plan.
                cached = trips[id] = { t: Game.time, trip: roundTrip(home.storage.pos, new RoomPosition(x, y, roomName)) || null };
            }
            const trip = cached.trip === null ? undefined : cached.trip;
            if (trip === undefined || !worthMining(home.energyCapacityAvailable, trip, intel[roomName].s.length, !!intel[roomName].b)) continue;
            list.push(contested ? { r: roomName, id, x, y, trip, contested: 1 } : { r: roomName, id, x, y, trip });
        }
    }
    // Nearest first; ties broken by room then id so plans (and flag slots) stay stable.
    list.sort((a, b) => a.trip - b.trip || (a.r < b.r ? -1 : a.r > b.r ? 1 : 0) || (a.id < b.id ? -1 : 1));
    // Rooms another player (off the whitelist) reserves whose sources would make the plan's slots, had
    // they been free: contested. They are no nodes (their reservation stops harvesting and reserving);
    // the home harasses them and wears the reservation off (system.harass), and once free they plan as
    // any other room. They never take a slot from a source we can mine now.
    const harass = require('system.harass');
    for (const entry of list.slice(0, SLOTS.length)) {
        if (entry.contested) harass.contest(entry.r, home.name, intel[entry.r].r, intel[entry.r].t);
    }
    const free = list.filter(e => !e.contested);
    // Unfinished (search cap hit): keep what we have and continue on a later tick.
    plans[home.name] = { t: complete ? Game.time : Game.time - PLAN_INTERVAL + 5, list: free.slice(0, SLOTS.length) };
}

// Flags this system used to place are retired: their creeps carry the node instead (so none is
// orphaned), then the flag goes. Hand-placed flags are never touched.
function applyPlan(home) {
    const auto = Memory.remoteAuto && Memory.remoteAuto[home.name];
    if (!auto) return;
    const byId = {};
    for (const entry of nodes(home.name)) byId[entry.id] = entry;
    for (const flagName of Object.keys(auto)) {
        const flag = Game.flags[flagName], key = auto[flagName];
        let ref = null;
        if (key.startsWith('room:')) ref = guardRef(key.slice(5));
        else if (byId[key]) ref = nodeRef(byId[key]);
        else if (flag) ref = { id: key, r: flag.pos.roomName, x: flag.pos.x, y: flag.pos.y };
        for (const name in Game.creeps) {
            const m = Game.creeps[name].memory;
            if (m.targetFlag !== flagName) continue;
            delete m.targetFlag;
            if (ref) m.node = ref;
        }
        if (flag) flag.remove();
        delete auto[flagName];
    }
    if (!Object.keys(auto).length) delete Memory.remoteAuto[home.name];
}

// Round trip (ticks) the planner computed for the source under this flag, if it planned it.
function tripFor(homeName, flag) {
    if (!flag) return undefined;
    const entry = nodes(homeName).find(e => e.r === flag.pos.roomName && e.x === flag.pos.x && e.y === flag.pos.y);
    return entry ? entry.trip : undefined;
}

// Mules for the source under this flag: { mules, pairs } from its planned round trip; a manual
// (unplanned) flag gets one max-size mule.
function haulFor(home, flag) {
    const trip = tripFor(home.name, flag);
    if (!trip) return { mules: 1, pairs: Math.max(1, Math.min(25, Math.floor(home.energyCapacityAvailable / (cost(CARRY) + cost(MOVE))))) };
    return haul(home.energyCapacityAvailable, trip);
}

// ---------------------------------------------------------------- scouting

// Rooms a home should look at, nearest first: never seen, intel gone stale (rarer for rooms other
// players reserve or own), or disabled and due a safety check.
function rescoutAge(record) {
    if (record.o && record.o !== ME) return RESCOUT_OWNED;
    if (record.r && record.r !== ME && record.r !== 'Invader') return RESCOUT_RESERVED;
    return INTEL_STALE;
}
// Rooms on the way from one room to another (Game.map.findRoute, through open rooms), or Infinity with
// none. Cached in heap. A nearby room can be far round: shardX E32N46 is one room north of E32N45 and
// 7 rooms away by road (the two share no open edge); a scout sent there ran into E32N45's north wall
// on a partial path and re-planned it every tick.
const SCOUT_ROUTE_MAX = REMOTE_RANGE + 2;   // a remote further round than this is never worth mining
const ROUTE_TTL = 20000;
const routeLengths = Object.create(null);
function routeLength(from, to) {
    if (from === to) return 0;
    const key = from + '|' + to;
    const hit = routeLengths[key];
    if (hit && Game.time - hit.t < ROUTE_TTL) return hit.n;
    let n = Infinity;
    if (Game.map && typeof Game.map.findRoute === 'function') {
        const status = require('room.status');
        const route = Game.map.findRoute(from, to, { routeCallback: room => (status.open(room) ? 1 : Infinity) });
        if (Array.isArray(route)) n = route.length;
    } else n = Game.map.getRoomLinearDistance(from, to);
    routeLengths[key] = { t: Game.time, n };
    return n;
}

function scoutTargets(homeName) {
    const intel = Memory.remoteIntel || {};
    const targets = [];
    for (const roomName of nearbyRooms(homeName)) {
        if (!require('room.status').open(roomName)) continue;   // closed rooms cannot be entered
        if (routeLength(homeName, roomName) > SCOUT_ROUTE_MAX) continue;   // too far round to mine (or no way at all)
        const record = intel[roomName];
        if (!record || Game.time - record.t >= rescoutAge(record) || needsProbe(roomName)) targets.push(roomName);
    }
    targets.sort((a, b) => Game.map.getRoomLinearDistance(homeName, a) - Game.map.getRoomLinearDistance(homeName, b));
    return targets;
}

function hasObserver(homeName) {
    return !!(Memory.observerList && Memory.observerList[homeName] && Memory.observerList[homeName].length);
}

// Called from spawning. Homes with an observer never need scouts.
function needsScout(home) {
    if (!home.storage || hasObserver(home.name) || !enabled(home.name) || !governor.allows('scouting') || !maintenance.remoteMiningWanted(home)) return false;
    return scoutTargets(home.name).length > 0;
}

// Observer homes: a room due a safety check first, then the nearest room due a look (the scout's
// list); otherwise the observer's normal sweep.
function observeRequest(homeName) {
    if (!enabled(homeName)) return undefined;
    // A room on alert every other tick (the other ticks keep the normal sweep going while one is camped).
    if (Game.time % 2 === 0) {
        for (const roomName of nearbyRooms(homeName)) {
            if (isDisabled(roomName)) return roomName;
        }
    }
    return scoutTargets(homeName)[0];
}

// ---------------------------------------------------------------- tick

function run() {
    if (Game.time % 100 === 0) refreshVisibleIntel();
    if (Game.time % 100 === 0) expireStrikes();
    if (Game.time % APPLY_INTERVAL === 0) clearQuietAttacks();

    const seen = new Set();
    for (const roomName of interestRooms()) {
        const room = Game.rooms[roomName];
        if (!room) continue;
        seen.add(roomName);
        inspectRoom(room);
        require('system.harass').observe(room);   // taken by another player: harassed (system.harass)
    }
    // shardX decoys of ours not mined as remotes (struck out, or too far): their armed visitors are guarded
    // against too (system.harass.observeDecoy). Every DECOY_LOOK ticks.
    if (Game.time % DECOY_LOOK === 0 && Memory.bait && Memory.bait.rooms) {
        const harass = require('system.harass');
        for (const roomName in Memory.bait.rooms) {
            const room = Game.rooms[roomName];
            if (room && !seen.has(roomName)) harass.observeDecoy(room);
        }
    }

    // Retire the flags this system used to place, for every home (also homes not mining now, so
    // no old flag outlives the switch to nodes); a home that is gone just loses its flags.
    if (Memory.remoteAuto && Game.time % APPLY_INTERVAL === 0) {
        for (const homeName of Object.keys(Memory.remoteAuto)) {
            const home = Game.rooms[homeName];
            if (home && home.controller && home.controller.my) {
                applyPlan(home);
                continue;
            }
            for (const flagName in Memory.remoteAuto[homeName]) if (Game.flags[flagName]) Game.flags[flagName].remove();
            delete Memory.remoteAuto[homeName];
        }
        if (!Object.keys(Memory.remoteAuto).length) delete Memory.remoteAuto;
    }

    if (!governor.allows('planning')) return;
    const homes = homeRooms();
    const plans = mem('remotePlan');
    let planned = false;
    for (let i = 0; i < homes.length; i++) {
        const home = homes[i];
        // Established rooms that don't need remote income skip the (path-finding) planning.
        if (!enabled(home.name) || !maintenance.remoteMiningWanted(home)) continue;
        // One (path-finding) plan per tick at most; plans are staggered across homes.
        if (!planned && (!plans[home.name] || Game.time - plans[home.name].t >= PLAN_INTERVAL)) {
            planHome(home);
            planned = true;
            applyPlan(home);
        } else if ((Game.time + i) % APPLY_INTERVAL === 0) {
            applyPlan(home);
        }
    }
}

module.exports = { routeLength, SCOUT_ROUTE_MAX, expireStrikes, clearQuietAttacks, enabled,
    run, recordIntel, noteIncident, isDisabled, hold, HOLD_BASE, MAX_HOLD, RECENT, workable, reachable, cutOff, needsProbe, needsScout, scoutTargets, observeRequest,
    planHome, applyPlan, roundTrip, muleCapacity, inspectRoom, tripFor, SOURCE_RATE, nodes, target, nodeRef, guardRef, rescoutAge,
    haul, haulFor, netGain, worthMining, replanNear, contestable, ceded, friendAtWork,
};
