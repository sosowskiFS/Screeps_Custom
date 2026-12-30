// system.promised — rooms left to a neighbour by agreement, per shard: never claimed (expansion, shardX targets,
// decoys, claimers with a flag) and never reserved or mined as remotes (remoteMining.ceded, handsOff), whoever holds
// them just now. Creeps may still path through them.
//
// One we own is given back (run, every tick): its walls and ramparts would shut the neighbour out of the controller and
// can only be destroyed while the room is ours, so it is torn down first (containers and roads stay: system.bait strip),
// then unclaimed and forgotten (system.retire release). system.expansion drops it and takes its helpers home
// (unsupported); its guards are recalled here.
//
// Bezoka (whitelisted) asked for these on shardX, 2026-12-30. The same names on other shards are other rooms: our E26N32
// on shard2 is not meant.
const ROOMS = {
    shardX: { Bezoka: ['E25N33', 'E26N33', 'E26N32', 'E21N34', 'E21N36', 'E22N38', 'E23N37', 'E27N36'] },
};

// Whom this room is promised to on this shard, or null.
function promised(roomName) {
    const list = ROOMS[Game.shard && Game.shard.name];
    for (const player in list) if (list[player].includes(roomName)) return player;
    return null;
}

const since = Object.create(null);   // heap: room -> tick its teardown began
function run() {
    const list = ROOMS[Game.shard && Game.shard.name];
    for (const player in list) {
        for (const name of list[player]) {
            const room = Game.rooms[name];
            if (room && room.controller && room.controller.my) giveBack(room, player);
        }
    }
}

function giveBack(room, player) {
    const bait = require('system.bait'), name = room.name;
    if (since[name] === undefined) since[name] = Game.time;
    for (const site of room.find(FIND_MY_CONSTRUCTION_SITES)) site.remove();
    for (const id in Game.creeps) {
        const m = Game.creeps[id].memory;
        if (m.priority === 'roomGuard' && m.destination === name) m.guardRecall = 1;
    }
    // Nothing can be destroyed while others' creeps are there: unclaimed as it is in the end.
    if (bait.strip(room).standing && Game.time - since[name] < bait.LEAVE_MAX) return;
    if (!require('system.retire').release(room)) return;
    delete since[name];
    const text = '[promised] ' + name + ' unclaimed: left to ' + player;
    console.log(text);
    if (Game.notify) Game.notify(text);
}

module.exports = { ROOMS, promised, run };
