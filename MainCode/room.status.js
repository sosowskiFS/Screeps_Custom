// room.status — can our creeps enter a room at all?
//
// Some rooms exist on the map but cannot be entered: closed, "out of borders" (shardX is a
// checkerboard of open and closed 10x10 sectors), or novice/respawn zones we are not part of.
// Game.map.getRoomStatus is cached in heap for STATUS_TTL ticks per room. Without the API
// (private servers, tests) every room counts as open.
//
// Border walls: a wall on an exit tile can only be the game's (players cannot build there), and marks
// the edge of a novice or respawn zone. Which side matters: shard2 E49N34 has them on its north only and
// is mined from E49N33, and E49N33 itself on its west. They also tell before the status cache does that
// a zone has appeared. Memory.borderWalls[room] = { s: sides ('NESW'), t: tick last seen }, walled rooms only.
// getRoomStatus remains the main test: E48N34, in the same zone, has none of its own.
const STATUS_TTL = 10000;
const WALL_TTL = 30000;          // not seen this long: the zone may have ended
const ZONE_TTL = 10000;          // zone walls not seen this long are forgotten
const ZONE_CHECK = 200;          // a room's zone walls are read at most this often
const REACH_TTL = 1000;
const REACH_RANGE = 4;           // rooms from home searched; further: the status alone decides
const EXIT_SIDE = { 1: 'N', 3: 'E', 5: 'S', 7: 'W' };
const OPPOSITE = { N: 'S', E: 'W', S: 'N', W: 'E' };
const cache = Object.create(null);   // room -> { s: status, t: tick }

function status(roomName) {
    if (!Game.map || typeof Game.map.getRoomStatus !== 'function') return 'normal';
    const hit = cache[roomName];
    if (hit && Game.time - hit.t < STATUS_TTL) return hit.s;
    let s = 'normal';
    try {
        const result = Game.map.getRoomStatus(roomName);
        s = result && result.status ? result.status : 'closed';
    } catch (e) {
        s = 'closed';
    }
    cache[roomName] = { s, t: Game.time };
    return s;
}

// Statuses our own rooms have (a novice/respawn zone we are in is open to us), per tick.
let ownTick = -1;
let own = new Set(['normal']);
function ownStatuses() {
    if (ownTick !== Game.time) {
        ownTick = Game.time;
        own = new Set(['normal']);
        for (const name in Game.rooms) {
            const c = Game.rooms[name].controller;
            if (c && c.my) own.add(status(name));
        }
    }
    return own;
}

function open(roomName) {
    const s = status(roomName);
    return s === 'normal' || ownStatuses().has(s);
}

function walledSides(roomName) {
    const table = Memory.borderWalls;
    const entry = table && table[roomName];
    if (!entry) return '';
    if (Game.time - entry.t > WALL_TTL) {
        delete table[roomName];
        reachVersion++;
        return '';
    }
    return entry.s;
}

// Note a visible room's border walls. A side new to us drops the cached status of the rooms it touches.
let reachVersion = 0;
function noteBorderWalls(room) {
    const sides = new Set();
    for (const s of room.find(FIND_STRUCTURES, { filter: { structureType: STRUCTURE_WALL } })) {
        if (s.pos.x === 0) sides.add('W');
        else if (s.pos.x === 49) sides.add('E');
        else if (s.pos.y === 0) sides.add('N');
        else if (s.pos.y === 49) sides.add('S');
    }
    const text = ['N', 'E', 'S', 'W'].filter(side => sides.has(side)).join('');
    const known = Memory.borderWalls && Memory.borderWalls[room.name];
    if (!text) {
        if (known) {
            delete Memory.borderWalls[room.name];
            reachVersion++;
        }
        return;
    }
    if (!Memory.borderWalls) Memory.borderWalls = {};
    Memory.borderWalls[room.name] = { s: text, t: Game.time };
    if (known && known.s === text) return;
    reachVersion++;
    delete cache[room.name];
    const exits = (Game.map.describeExits && Game.map.describeExits(room.name)) || {};
    for (const dir in exits) if (text.includes(EXIT_SIDE[dir])) delete cache[exits[dir]];
}

// The walls of a novice or respawn zone inside a room (on the highways: whole rows and columns of them),
// remembered for paths planned while the room is out of sight (traveler). They are the only walls without hits.
// Memory.zoneWalls[room] = { w: [x1, y1, x2, y2, ...] straight runs, t: tick last seen }, walled rooms only.
const zoneChecked = Object.create(null);    // room -> tick its walls were last read
const zoneMatrices = Object.create(null);   // room -> { key, matrix }
function runsOf(walls) {
    const left = new Set(walls.map(s => s.pos.x * 50 + s.pos.y));
    const runs = [];
    const take = (dx, dy, min) => {
        for (const tile of Array.from(left).sort((a, b) => a - b)) {
            if (!left.has(tile)) continue;
            const x = Math.floor(tile / 50), y = tile % 50;
            let n = 1;
            while (x + dx * n < 50 && y + dy * n < 50 && left.has((x + dx * n) * 50 + y + dy * n)) n++;
            if (n < min) continue;
            for (let i = 0; i < n; i++) left.delete((x + dx * i) * 50 + y + dy * i);
            runs.push(x, y, x + dx * (n - 1), y + dy * (n - 1));
        }
    };
    take(1, 0, 3);
    take(0, 1, 1);
    return runs;
}
function noteZoneWalls(room) {
    if (!room || typeof room.find !== 'function') return;
    const at = zoneChecked[room.name];
    if (at !== undefined && Game.time - at < ZONE_CHECK) return;
    zoneChecked[room.name] = Game.time;
    const walls = (room.find(FIND_STRUCTURES) || []).filter(s => s.structureType === STRUCTURE_WALL && !s.hits);
    if (walls.length) {
        if (!Memory.zoneWalls) Memory.zoneWalls = {};
        Memory.zoneWalls[room.name] = { w: runsOf(walls), t: Game.time };
    } else if (Memory.zoneWalls) delete Memory.zoneWalls[room.name];
    for (const name in Memory.zoneWalls) if (Game.time - Memory.zoneWalls[name].t > ZONE_TTL) delete Memory.zoneWalls[name];
}
// Cost matrix of a room's remembered zone walls; undefined without any. Shared: clone it before writing to it.
function zoneMatrix(roomName) {
    const entry = Memory.zoneWalls && Memory.zoneWalls[roomName];
    if (!entry || Game.time - entry.t > ZONE_TTL) return undefined;
    const key = entry.w.join();
    const hit = zoneMatrices[roomName];
    if (hit && hit.key === key) return hit.matrix;
    const matrix = new PathFinder.CostMatrix();
    for (let i = 0; i < entry.w.length; i += 4) {
        for (let x = entry.w[i]; x <= entry.w[i + 2]; x++) for (let y = entry.w[i + 1]; y <= entry.w[i + 3]; y++) matrix.set(x, y, 0xff);
    }
    zoneMatrices[roomName] = { key, matrix };
    return matrix;
}

// Rooms a creep from home can walk to within REACH_RANGE, around closed rooms and border walls.
const reachCache = Object.create(null);
function reachableRooms(home) {
    const hit = reachCache[home];
    if (hit && hit.v === reachVersion && Game.time - hit.t < REACH_TTL) return hit.rooms;
    const own = status(home);
    const rooms = new Set([home]), queue = [home];
    for (let head = 0; head < queue.length; head++) {
        const here = queue[head];
        const exits = Game.map.describeExits(here) || {};
        const walled = walledSides(here);
        for (const dir in exits) {
            const next = exits[dir], side = EXIT_SIDE[dir];
            if (rooms.has(next) || walled.includes(side) || walledSides(next).includes(OPPOSITE[side])) continue;
            if (Game.map.getRoomLinearDistance(home, next) > REACH_RANGE || status(next) !== own) continue;
            rooms.add(next);
            queue.push(next);
        }
    }
    reachCache[home] = { v: reachVersion, t: Game.time, rooms };
    return rooms;
}

// Can a creep from this home get to this room? (Its own status, then the way there.)
function accessible(home, roomName) {
    if (home === roomName) return true;
    if (status(roomName) !== status(home)) return false;
    if (!Memory.borderWalls || !Game.map.describeExits || !Object.keys(Memory.borderWalls).length) return true;
    if (Game.map.getRoomLinearDistance(home, roomName) > REACH_RANGE) return true;
    return reachableRooms(home).has(roomName);
}

module.exports = { status, open, accessible, noteBorderWalls, walledSides, noteZoneWalls, zoneMatrix };
