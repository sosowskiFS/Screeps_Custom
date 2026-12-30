// creep.breach — break a way through to a target closed off by walls or someone else's ramparts.
//
// The decoy claimers (creep.xBait) and the remote reservers (creep.farMining) found controllers
// walled in: our own old walls left round a lost decoy's controller (the attacker leaves them up
// so the room cannot be retaken), or barriers round a remote's controller. They walked at it for
// good. breach() plans a path to the target in which walls and other players' ramparts can be
// crossed at a cost (the weakest cheapest) and every other obstacle cannot; the first barrier on
// that path is broken: dismantled with WORK, else attacked with ATTACK.
// Checked at most every CHECK_EVERY ticks per creep (one in-room path search); the barrier found is
// kept until it is gone. The search also adds up the hits of every barrier on that path: left()
// is what still stands between the creep and the target (shardX E26N31: ~80M of someone's old
// ramparts round the controller, more than a decoy claimer's one WORK part breaks in a life, so
// the decoys send a deconstructor first, creep.xBait).
const runtimeCache = require('runtime.cache');

const CHECK_EVERY = 10;
const PASSABLE = () => new Set([STRUCTURE_ROAD, STRUCTURE_CONTAINER]);

function barrier(s) {
    return s.structureType === STRUCTURE_WALL || (s.structureType === STRUCTURE_RAMPART && !s.my && !s.isPublic);
}

// The way to target (range): { wall: the first barrier on it, rest: the hits of the barriers after
// it, open: true when the way was found and nothing is in it }. An incomplete search is neither.
function plan(creep, target, range) {
    const room = creep.room;
    const pos = target.pos || target;
    const barriers = {};
    const res = PathFinder.search(creep.pos, { pos, range }, {
        maxRooms: 1, plainCost: 2, swampCost: 10, maxOps: 4000,
        roomCallback: name => {
            if (name !== room.name) return false;
            const m = new PathFinder.CostMatrix();
            const passable = PASSABLE();
            for (const s of runtimeCache.find(room, FIND_STRUCTURES)) {
                const t = s.pos.x * 50 + s.pos.y;
                if (barrier(s) && !s.hits) {
                    m.set(s.pos.x, s.pos.y, 255);   // a zone's border walls: nothing breaks them
                } else if (barrier(s)) {
                    // Weaker barriers cheaper, on a log scale: 300 hits ~50, 2k ~66, 1M ~150, 300M ~199.
                    const cost = Math.min(250, 30 + Math.round(Math.log10((s.hits || 0) + 1) * 20));
                    if (m.get(s.pos.x, s.pos.y) < 255) m.set(s.pos.x, s.pos.y, Math.max(m.get(s.pos.x, s.pos.y), cost));
                    barriers[t] = s;
                } else if (!passable.has(s.structureType) && !(s.structureType === STRUCTURE_RAMPART && (s.my || s.isPublic))) {
                    m.set(s.pos.x, s.pos.y, 255);
                }
            }
            return m;
        },
    });
    if (res.incomplete) return { wall: null, rest: 0, open: false };
    let wall = null, rest = 0;
    for (const step of res.path) {
        const b = barriers[step.x * 50 + step.y];
        if (!b) continue;
        if (!wall) wall = b;
        else rest += b.hits || 0;
    }
    return { wall, rest, open: !wall };
}

// The first barrier on the way to target (range), or null when the way is open.
function findBarrier(creep, target, range) {
    return plan(creep, target, range).wall;
}

// True while the creep is busy breaching (walking to or breaking a barrier); false when the way
// to target is open and the caller should carry on.
function breach(creep, target, range = 1) {
    if (!target) return false;
    const m = creep.memory;
    let wall = m.breachId && Game.getObjectById(m.breachId);
    if (!wall) {
        delete m.breachId;
        if (creep.pos.inRangeTo(target.pos || target, range)) return false;
        if (Game.time - (m.breachAt || 0) < CHECK_EVERY) return false;
        m.breachAt = Game.time;
        const way = plan(creep, target, range);
        if (way.open) m.breachOpen = 1;
        else delete m.breachOpen;
        wall = way.wall;
        if (!wall) {
            delete m.breachRest;
            return false;
        }
        m.breachId = wall.id;
        m.breachRest = way.rest;
    }
    if (!creep.pos.isNearTo(wall)) {
        creep.travelTo(wall, { range: 1, maxRooms: 1 });
        return true;
    }
    if (creep.getActiveBodyparts(WORK)) creep.dismantle(wall);
    else if (creep.getActiveBodyparts(ATTACK)) creep.attack(wall);
    else return false;   // nothing to break it with
    return true;
}

// Hits still in the way to the target, from the creep's last search: the barrier it is on plus
// those after it; 0 once a search found the way open; undefined when it doesn't know (no search
// yet, or the last one found no way at all).
function left(creep) {
    const m = creep.memory;
    const wall = m.breachId && Game.getObjectById(m.breachId);
    if (wall) return (wall.hits || 0) + (m.breachRest || 0);
    return m.breachOpen ? 0 : undefined;
}

// Hits the creep breaks a tick (breach: dismantle with WORK, else attack with ATTACK).
function power(creep) {
    const work = creep.getActiveBodyparts(WORK);
    if (work) return work * (typeof DISMANTLE_POWER === 'number' ? DISMANTLE_POWER : 50);
    return creep.getActiveBodyparts(ATTACK) * (typeof ATTACK_POWER === 'number' ? ATTACK_POWER : 30);
}

module.exports = { breach, findBarrier, plan, left, power, barrier, CHECK_EVERY };
