// special.linkRaid — a one-off job: E19N44 keeps breaking the links at the edges of Kalgen's E17N43 that take
// in his remote energy (47,11 from E18N43, 38,2 from E17N44, 2,8 from E16N43, 10,47 from E17N42).
//
// Off switch: ENABLED below, or Memory.settings.linkRaid = false (no deploy). Off, every hook returns at once:
// no observer looks, no spawns, and a raider still out just harasses E18N44 (creep.harasser) until it dies.
// State: Memory.linkRaid (delete it to forget everything).
//
// Watching: the E19N44 observer looks at E17N43 every LOOK_EVERY ticks (system.observers asks here first),
// and the raider sees it itself on its ticks there. Each look records which of the two links stand (by
// position, so a rebuilt one counts), and the towers.
// Spawning (system.spawning): one raider at a time, whenever a link was seen standing. A raider killed (gone
// with life left) delays the next KILLED_DELAY, doubling for each one killed in a row (cap MAX_DELAY), so it
// never drains the home; one that breaks a link resets that. Natural deaths delay nothing.
// The raider (role linkRaider): 15 RANGED_ATTACK, 10 HEAL, 25 MOVE (6,000 energy, 5,000 hits, 150 damage and 120
// healing a tick, full speed), unboosted. It beats two of his 5 RANGED_ATTACK + 5 HEAL guards (100 damage,
// 120 healing): their damage never gets through its healing. Parts are lost front to back, so the HEAL parts
// go last and it can always heal itself. A full north volley (about 1,800) takes the RANGED_ATTACK and 3 MOVE:
// it then gathers a little fatigue a step (22 MOVE for 25 parts that weigh), still able to step back.
//  * Border hop: a creep left on an exit tile is moved over the border at the end of the tick. So standing on
//    the border tile beside the link it is in E17N43 one tick (shooting the link from range 2-3, healing) and
//    back on our side the next (healing), out of his towers' reach. It steps onto the border only with the
//    hits to take two ticks of his towers' fire there (computed from the towers last seen, with a margin), and
//    at least 95% of its hits (its front RANGED_ATTACK parts working); otherwise it waits a step back and heals.
//  * East, north, west, south (ORDER), round the rooms about E17N43, never through it (his towers), going
//    back to E18N44 the same way.
//  * While a link stands it never chases: it fires on what is in reach as it goes (guards it beats included)
//    and kites only a fight it would lose (engage).
//  * No link standing: it holds E18N44 and E18N43 as a normal harasser, going to whichever has his creeps in it
//    (the observer looks at the other). A link seen standing again (rebuilt) sends it back.
const ENABLED = true;
const HOME = 'E19N44';
const TARGET = 'E17N43';
const PARK = 'E18N44';
// With no link to break it holds these remotes of his (contested by E19N44): whichever has his creeps in it,
// else where it is (PARK at first). The observer looks at the one it is not in.
const PARKS = ['E18N44', 'E18N43'];
const OWNER = 'Kalgen';
// Each link, the edge of E17N43 it is shot from, and the room on the other side of that edge.
const SIDES = {
    east: { link: [47, 11], out: 'E18N43', edge: 'x', at: 49 },    // E17N43 x 49 = E18N43 x 0
    north: { link: [38, 2], out: 'E17N44', edge: 'y', at: 0 },     // E17N43 y 0 = E17N44 y 49
    west: { link: [2, 8], out: 'E16N43', edge: 'x', at: 0 },       // E17N43 x 0 = E16N43 x 49
    south: { link: [10, 47], out: 'E17N42', edge: 'y', at: 49 },   // E17N43 y 49 = E17N42 y 0
};
// Round the room in this order: E18N43, then by E18N44 to E17N44, by E16N44 (keepers) to E16N43, by E16N42 to
// E17N42, and back to E18N44 by E18N42 and E18N43. Never through E17N43.
const ORDER = ['east', 'north', 'west', 'south'];
const ROLE = 'linkRaider';
const LOOK_EVERY = 100;          // observer look at E17N43 (a multiple of the observer's 20-tick turn)
const SEEN_TTL = 1500;           // a sighting this old no longer orders a raider
const KILLED_DELAY = 3000;
const MAX_DELAY = 24000;
const KILLED_TTL = 30;           // gone with more life than this: killed, not expired
const REACH = 3;                 // rangedAttack range
const ENTER_MIN = 0.95;          // of its hits, at least, to step onto the border
const FIRE_MARGIN = 1.2;         // on the towers' damage
const FIRE_EXTRA = 300;

function enabled() {
    return ENABLED && !(Memory.settings && Memory.settings.linkRaid === false);
}
function state() {
    return Memory.linkRaid || (Memory.linkRaid = { links: {}, deaths: 0, next: 0 });
}

// ---------------------------------------------------------------- watching

// A visible E17N43: which links stand (id or null), and the towers with energy.
function noteLinks(room) {
    const st = state();
    if (st.seen === Game.time) return;
    st.seen = Game.time;
    st.links = st.links || {};
    for (const side of ORDER) {
        const [x, y] = SIDES[side].link;
        const link = room.lookForAt(LOOK_STRUCTURES, x, y).find(s => s.structureType === STRUCTURE_LINK && s.owner && !s.my);
        const was = st.links[side];
        st.links[side] = link ? link.id : null;
        if (was && !link) {
            st.deaths = 0;   // broken: whatever killed the raiders before, it works
            console.log('[linkRaid] ' + TARGET + ' ' + side + ' link down');
        }
    }
    st.towers = room.find(FIND_HOSTILE_STRUCTURES, { filter: s => s.structureType === STRUCTURE_TOWER })
        .filter(t => !t.store || (t.store[RESOURCE_ENERGY] || 0) >= 10).map(t => [t.pos.x, t.pos.y, require('combat.intel').towerPower(t)]);
}

// The observer's turn (system.observers): E17N43 every LOOK_EVERY ticks.
function observeRequest(roomName) {
    if (roomName !== HOME || !enabled()) return undefined;
    if (Game.time % LOOK_EVERY === 0) return TARGET;
    const st = state();
    const raider = st.name && Game.creeps[st.name];
    if (!raider || ORDER.some(sd => st.links && st.links[sd])) return undefined;
    return PARKS.find(r => r !== raider.room.name && !Game.rooms[r]);
}

// His creeps (not whitelisted, not keepers) in a park room in sight.
function enemiesIn(roomName) {
    const room = Game.rooms[roomName];
    if (!room) return false;
    const white = Memory.whiteList || [];
    return room.find(FIND_HOSTILE_CREEPS).some(h => h.owner && h.owner.username !== 'Source Keeper' && !white.includes(h.owner.username));
}
// Where it holds: its room while his creeps are in it, else the other park room with his creeps, else where
// it was holding.
function parkRoom(creep) {
    const here = creep.room.name;
    let park = creep.memory.park || PARK;
    if (PARKS.includes(here) && enemiesIn(here)) park = here;
    else {
        const busy = PARKS.find(r => r !== here && enemiesIn(r));
        if (busy) park = busy;
    }
    creep.memory.park = park;
    return park;
}
// Every tick for an observer room (system.observers): E17N43 in sight, recorded.
function look(roomName) {
    if (roomName !== HOME || !enabled()) return;
    const room = Game.rooms[TARGET];
    if (room) noteLinks(room);
}

// ---------------------------------------------------------------- spawning

function body() {
    const out = [];
    for (let i = 0; i < 15; i++) out.push(RANGED_ATTACK);
    for (let i = 0; i < 25; i++) out.push(MOVE);
    for (let i = 0; i < 10; i++) out.push(HEAL);   // last: lost last, so it can always heal itself
    return out;
}
const cost = parts => parts.reduce((n, p) => n + BODYPART_COST[p], 0);

// The raider last seen alive gone: killed (with life left) delays the next one.
function checkLost(st) {
    if (!st.name || Game.creeps[st.name]) return;
    if ((st.ttl || 0) > KILLED_TTL) {
        st.deaths = (st.deaths || 0) + 1;
        const delay = Math.min(MAX_DELAY, KILLED_DELAY * Math.pow(2, st.deaths - 1));
        st.next = Game.time + delay;
        console.log('[linkRaid] raider killed (' + st.deaths + ' in a row): next not before ' + st.next);
    }
    delete st.name;
    delete st.ttl;
}

function wanted(st) {
    return !!(st.links && ORDER.some(side => st.links[side])) && Game.time - (st.seen || -Infinity) <= SEEN_TTL;
}

// Spawning hook (system.spawning): { body, name, memory } for HOME, or null.
function spawnOrder(homeName) {
    if (homeName !== HOME || !enabled()) return null;
    const st = state();
    checkLost(st);
    if (Game.time < (st.next || 0) || !wanted(st)) return null;
    if ((Memory.whiteList || []).includes(OWNER)) return null;
    const home = Game.rooms[homeName];
    if (!home || !require('spawn.essentials').ok(home) || (Memory.roomsUnderAttack || []).includes(homeName)) return null;
    if (Object.values(Game.creeps).some(c => c.memory.priority === ROLE)) return null;
    const parts = body();
    if (cost(parts) > home.energyCapacityAvailable) return null;
    // deathWarn 0 and travelDistance set: creep.harasser (park mode) never turns it into a harasserNearDeath.
    return { body: parts, name: ROLE, memory: { priority: ROLE, homeRoom: homeName, destination: PARK, deathWarn: 0, travelDistance: 1 } };
}

// ---------------------------------------------------------------- the border

// Tile pairs for a side: { in: E17N43 border tile, out: the same tile seen from the other room, wait: a step
// back from it there }.
function tilesOf(side, i) {
    const s = SIDES[side];
    if (s.edge === 'x') {
        const back = s.at === 49 ? 0 : 49, step = s.at === 49 ? 1 : 48;
        return { in: [s.at, i], out: [back, i], wait: [step, i] };
    }
    const back = s.at === 0 ? 49 : 0, step = s.at === 0 ? 48 : 1;
    return { in: [i, s.at], out: [i, back], wait: [i, step] };
}

function towerDamage(range) {
    const near = typeof TOWER_OPTIMAL_RANGE === 'number' ? TOWER_OPTIMAL_RANGE : 5;
    const far = typeof TOWER_FALLOFF_RANGE === 'number' ? TOWER_FALLOFF_RANGE : 20;
    const power = typeof TOWER_POWER_ATTACK === 'number' ? TOWER_POWER_ATTACK : 600;
    const falloff = typeof TOWER_FALLOFF === 'number' ? TOWER_FALLOFF : 0.75;
    const r = Math.max(near, Math.min(far, range));
    return power * (1 - falloff * (r - near) / (far - near));
}

// His towers' damage on an E17N43 tile a tick: the towers last seen, else every tower in the intel at full power.
function fireAt(x, y) {
    const towers = state().towers;
    if (!towers || !towers.length) {
        const intel = Memory.remoteIntel && Memory.remoteIntel[TARGET];
        return ((intel && intel.tw) || 6) * towerDamage(0);
    }
    let dmg = 0;
    for (const [tx, ty, power] of towers) dmg += towerDamage(Math.max(Math.abs(tx - x), Math.abs(ty - y))) * (power || 1);
    return dmg;
}

// The border tile for a side: in reach of the link, open on both sides with a tile to wait on behind it, the
// least tower fire. Cached per tower set.
const spotCache = Object.create(null);
function spot(side) {
    const key = side + '|' + JSON.stringify(state().towers || []);
    if (spotCache[side] && spotCache[side].key === key) return spotCache[side].spot;
    const s = SIDES[side];
    const [lx, ly] = s.link;
    const there = Game.map.getRoomTerrain(TARGET), here = Game.map.getRoomTerrain(s.out);
    const wall = (t, [x, y]) => (t.get(x, y) & TERRAIN_MASK_WALL) !== 0;
    let best = null;
    const from = (s.edge === 'x' ? ly : lx) - REACH, to = (s.edge === 'x' ? ly : lx) + REACH;
    for (let i = Math.max(1, from); i <= Math.min(48, to); i++) {
        const t = tilesOf(side, i);
        if (Math.max(Math.abs(t.in[0] - lx), Math.abs(t.in[1] - ly)) > REACH) continue;
        if (wall(there, t.in) || wall(here, t.out) || wall(here, t.wait)) continue;
        const fire = fireAt(t.in[0], t.in[1]);
        const range = Math.max(Math.abs(t.in[0] - lx), Math.abs(t.in[1] - ly));
        if (!best || fire < best.fire || (fire === best.fire && range < best.range)) best = Object.assign({ fire, range }, t);
    }
    spotCache[side] = { key, spot: best };
    return best;
}

// Hits it needs to step onto the border: two ticks of their fire with a margin, and ENTER_MIN of its hits.
function enterAt(creep, sp) {
    return Math.min(creep.hitsMax, Math.max(creep.hitsMax * ENTER_MIN, 2 * sp.fire * FIRE_MARGIN + FIRE_EXTRA));
}

// ---------------------------------------------------------------- the raider

// Never through E17N43 (his towers); keeper rooms allowed (E16N44 is the way from the north side to the west).
const avoidTarget = { routeCallback: r => (r === TARGET ? Infinity : undefined), allowSK: true };
function travel(creep, roomName, [x, y], range) {
    const opts = Object.assign({ range, ignoreRoads: true }, creep.room.name === roomName ? { maxRooms: 1 } : avoidTarget);
    creep.travelTo(new RoomPosition(x, y, roomName), opts);
}
function heal(creep) {
    if (creep.hits < creep.hitsMax) creep.heal(creep);
}
const at = (creep, [x, y]) => creep.pos.x === x && creep.pos.y === y;
function onEdge(pos) {
    return pos.x === 0 || pos.y === 0 || pos.x === 49 || pos.y === 49;
}

// While a link stands, the links come first: it shoots (and heals) at whatever is in reach as it goes, but
// never chases. Against guards it clearly beats it holds its course and fires on them; only a fight it would
// lose makes it kite. True when kiting took the tick. It used to run down every guard it could beat, and
// his E18N44 guards, fleeing, kept it chasing round the room instead of breaking links.
function engage(creep) {
    const combat = require('combat.tactics');
    const intel = require('combat.intel').roomIntel(creep.room);
    if (!intel.hostiles.length) return false;
    const target = require('creep.harasser').overpowers(creep, intel);
    combat.act(creep, creep.room, target);
    return target ? false : combat.escape(creep);
}

function raid(creep, side) {
    const sp = spot(side);
    if (!sp) return park(creep);
    const s = SIDES[side];
    if (creep.room.name === TARGET) {
        // Its tick over the border: shoot the link, heal, and stay on the edge (the game takes it back).
        creep.heal(creep);
        const link = Game.getObjectById(state().links[side]);
        if (link && creep.pos.inRangeTo(link, REACH)) creep.rangedAttack(link);
        if (!onEdge(creep.pos)) travel(creep, s.out, sp.wait, 0);   // inside somehow: out the quickest way
        return;
    }
    if (creep.room.name !== s.out) {
        if (engage(creep)) return;
        heal(creep);
        travel(creep, s.out, sp.wait, 0);
        return;
    }
    if (engage(creep)) return;
    heal(creep);
    const ready = creep.hits >= enterAt(creep, sp);
    if (at(creep, sp.out)) {
        if (!ready) creep.move(creep.pos.getDirectionTo(sp.wait[0], sp.wait[1]));   // stay out: heal first
        return;   // ready: left on the border, it is over it at the end of the tick
    }
    if (onEdge(creep.pos) && !at(creep, sp.out)) {
        travel(creep, s.out, sp.wait, 0);   // a border tile into E17N43 but not its own: off it
        return;
    }
    if (at(creep, sp.wait)) {
        if (ready) creep.move(creep.pos.getDirectionTo(sp.out[0], sp.out[1]));   // healing otherwise: stays
        return;
    }
    travel(creep, s.out, sp.wait, 0);
}

// No link to break: a harasser in PARK. Never from E17N43 or its border (it would be carried back in).
function park(creep) {
    if (creep.room.name === TARGET) {
        creep.heal(creep);
        return;
    }
    if (onEdge(creep.pos) && Game.map.describeExits(creep.room.name) && Object.values(Game.map.describeExits(creep.room.name)).includes(TARGET)) {
        const exits = Game.map.describeExits(creep.room.name);
        const dir = Object.keys(exits).find(d => exits[d] === TARGET);
        const intoTarget = (dir === '1' && creep.pos.y === 0) || (dir === '3' && creep.pos.x === 49) ||
            (dir === '5' && creep.pos.y === 49) || (dir === '7' && creep.pos.x === 0);
        if (intoTarget) {
            require('combat.tactics').stepInward(creep);
            heal(creep);
            return;
        }
    }
    const park = parkRoom(creep);
    creep.memory.destination = park;
    if (creep.room.name !== park) {
        // To its park room round E17N43, as on its raid (the harasser's own travel would cut through it).
        if (engage(creep)) return;
        heal(creep);
        travel(creep, park, [25, 25], 20);
        return;
    }
    require('creep.harasser').run(creep);
    if (creep.memory.priority !== ROLE) creep.memory.priority = ROLE;
}

function run(creep) {
    const st = state();
    st.name = creep.name;
    st.ttl = creep.ticksToLive;
    if (creep.spawning) return;
    if (creep.room.name === TARGET) noteLinks(creep.room);
    const side = enabled() ? ORDER.find(sd => st.links && st.links[sd] && spot(sd)) : undefined;
    if (side) raid(creep, side);
    else park(creep);
}

module.exports = { PARKS, parkRoom, ENABLED, HOME, TARGET, PARK, SIDES, ROLE, KILLED_DELAY, MAX_DELAY, LOOK_EVERY,
    enabled, observeRequest, look, spawnOrder, run, body, spot, fireAt, towerDamage, enterAt, noteLinks, checkLost };
