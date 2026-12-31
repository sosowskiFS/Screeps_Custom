// combat.tactics — shared fight/flee behavior built on combat.intel.
//
// Fighters call fight(creep). Each tick it picks one mode from the room verdict and
// the creep's own state:
//   engage  - we clearly win: close on the room's shared focus target
//   hold    - even fight: keep position, kite melee, trade only what is in range
//   retreat - we lose, or this creep is about to die: break contact and regroup
// Civilians call avoidDanger(creep, workRoom) to stay out of fights they cannot win.
const intel = require('combat.intel');
const { Traveler } = require('traveler');
const remoteMining = require('system.remoteMining');
const runtimeCache = require('runtime.cache');
const kite = require('combat.kite');

const REGROUP_TICKS = 50;  // how long a retreating fighter stays back before returning
const LOW_HEALTH = 0.35;   // retreat below this fraction of max hits

// Damage this creep can take this tick from start-of-tick positions (attacks need range at
// the start of the tick, so pre-healing now cancels it).
function incomingDamage(creep, threats) {
    let damage = 0;
    for (const threat of threats) {
        const range = creep.pos.getRangeTo(threat);
        const stats = intel.assess(threat);
        if (range <= 1) damage += stats.melee;
        if (range <= 3) damage += stats.ranged;
    }
    return damage;
}

// Tiles to keep from each threat: melee needs adjacency, ranged reaches 3, both can step first.
function fleeRange(stats) {
    return stats.ranged > 0 ? 5 : 3;
}

// Terrain costs for this creep's own body: ticks a step takes on plain and swamp ground. A fixed 2/10
// sent creeps with few MOVE parts, or loaded haulers, fleeing into swamp, where each step took several
// ticks and they were caught there. Fatigue a step: 2 (plain) or 10 (swamp) per part that weighs (not
// MOVE, not an empty CARRY); each MOVE part takes off 2 a tick (x its boost).
const MAX_COST = 250;
function terrainCosts(creep) {
    const { weight, move } = moveStats(creep);
    const ticks = factor => (move > 0 ? Math.max(1, Math.ceil(weight * factor / (move * 2))) : MAX_COST);
    return { plainCost: Math.min(MAX_COST, ticks(2) * 2), swampCost: Math.min(MAX_COST, ticks(10) * 2) };
}
// Fatigue weight (parts that weigh: not MOVE, not an empty CARRY) and MOVE count (working ones, times
// their boost) of a creep.
function moveStats(creep) {
    let weight = 0, move = 0;
    let carrying = creep.store && typeof creep.store.getUsedCapacity === 'function' ? creep.store.getUsedCapacity() : 0;
    for (const part of creep.body || []) {
        if (part.type === MOVE) {
            if (part.hits > 0) {
                const b = part.boost && typeof BOOSTS !== 'undefined' && BOOSTS[MOVE] && BOOSTS[MOVE][part.boost];
                move += (b && b.fatigue) || 1;
            }
            continue;
        }
        if (part.type === CARRY) {
            if (carrying <= 0) continue;
            carrying -= (typeof CARRY_CAPACITY === 'number' ? CARRY_CAPACITY : 50);
        }
        weight++;
    }
    return { weight, move };
}

// Flee from every given threat at once (not just the nearest), staying inside the room.
function flee(creep, threats) {
    const goals = threats.map(threat => ({ pos: threat.pos, range: fleeRange(intel.assess(threat)) }));
    const result = PathFinder.search(creep.pos, goals, Object.assign({
        flee: true,
        maxRooms: 1,
        roomCallback: roomName => {
            const room = Game.rooms[roomName];
            // Read-only use of Traveler's per-tick matrix (structures + creeps).
            return room ? Traveler.getCreepMatrix(room) : undefined;
        },
    }, terrainCosts(creep)));
    if (result.path.length) {
        creep.move(creep.pos.getDirectionTo(result.path[0]));
        return true;
    }
    return false;
}

// ---------------------------------------------------------------- civilian escape
// Armed hostiles in a room (they can damage a non-combat creep).
// (Once per room per tick, asked for every room on every remote creep's way: read only.)
function armedThreats(room) {
    if (!room) return NO_THREATS;
    const tick = runtimeCache.current(), cache = tick.armedThreats || (tick.armedThreats = new Map());
    let list = cache.get(room);
    if (!list) cache.set(room, list = intel.roomIntel(room).threats.filter(t => intel.assess(t).dps > 0));
    return list;
}
const NO_THREATS = Object.freeze([]);

// Armed hostiles that matter to a creep in `roomName`: those in it, and those in the visible rooms
// across its borders, placed in this room's coordinates as if the border were not there (a hostile
// on the next room's edge tile counts as on ours: one step brings it in). A worker that fled over a
// border used to stop right behind it, and was shot again as soon as its attacker followed.
// Returns { t, x, y } (x, y may lie outside 0..49).
const ACROSS = { 1: [0, -49], 3: [49, 0], 5: [0, 49], 7: [-49, 0] };
// Once per room per tick (read-only for callers): every path search through a room with hostiles
// asks again for each room it opens (markDanger), as do escape() and the governor's danger check.
function threatsAround(roomName) {
    const tick = runtimeCache.current();
    const cache = tick.threatsAround || (tick.threatsAround = Object.create(null));
    return cache[roomName] || (cache[roomName] = threatsAroundNow(roomName));
}
function threatsAroundNow(roomName) {
    const list = armedThreats(Game.rooms[roomName]).map(t => ({ t, x: t.pos.x, y: t.pos.y }));
    const exits = runtimeCache.exitsOf(roomName);
    for (const dir in exits) {
        const next = Game.rooms[exits[dir]], shift = ACROSS[dir];
        if (!next || !shift) continue;
        for (const t of armedThreats(next)) list.push({ t, x: t.pos.x + shift[0], y: t.pos.y + shift[1] });
    }
    return list;
}

// Mark every tile an armed hostile (in this room or seen just across its borders) could hit next
// tick (its reach plus the step it can take) on `matrix`, with `cost`; at least its flee range
// (fleeRange), so a path around it never comes close enough to set off escape(). It was one short
// for rangers (4 against 5): shardX W1N9's far miner and hauler, routed along the edge, fled every
// other tick and went back and forth for good. Rooms out of sight are left as they are.
function markDanger(roomName, matrix, cost = 255) {
    if (!Game.rooms[roomName] || !matrix) return matrix;
    for (const { t, x: tx, y: ty } of threatsAround(roomName)) {
        const stats = intel.assess(t);
        // Out to where escape() sets off a kite for a full-speed creep: its reach, plus its step, plus
        // KITE_TRIGGER ticks to spare (ranged 6, melee 4). One less (the flee range, 5 for a ranger), and a
        // path along the edge of the zone set off a kite every tick: a step away, a step back onto the route,
        // standing still in effect while the chaser walked up.
        const reach = Math.max((stats.ranged > 0 ? 3 : 1) + 1 + KITE_TRIGGER, fleeRange(stats));
        for (let dx = -reach; dx <= reach; dx++) {
            for (let dy = -reach; dy <= reach; dy++) {
                const x = tx + dx, y = ty + dy;
                if (x >= 0 && y >= 0 && x <= 49 && y <= 49 && matrix.get(x, y) < cost) matrix.set(x, y, cost);
            }
        }
    }
    return matrix;
}

// Traveler roomCallback: route around the reach of armed hostiles in every visible room.
function avoidReach(roomName, matrix) {
    return markDanger(roomName, matrix, 255);
}

// Is it safe to (re-)enter `roomName`? Visible: no armed hostiles in it. Out of sight: not marked
// dangerous recently (combat.intel). A creep that fled a room keeps out while its attackers are
// still seen there.
function unsafeToEnter(roomName) {
    const room = Game.rooms[roomName];
    if (room) return armedThreats(room).length > 0;
    return intel.isDangerous(roomName);
}

// Another player's room with towers (by the remote intel), or one we are attacking: never a way out.
function towerRoom(roomName) {
    if (Memory.attackQuads && Memory.attackQuads.orders && Memory.attackQuads.orders[roomName]) return true;
    const intel = Memory.remoteIntel && Memory.remoteIntel[roomName];
    if (!intel || !intel.o || !intel.tw || intel.o === 'Montblanc') return false;
    return !(Memory.whiteList || []).includes(intel.o);
}

// ---------------------------------------------------------------- kiting (combat.kite)
// The room as the kite planner sees it, per tick: terrain costs (a road 1, plain 2, swamp 10, a wall 0),
// where our creeps and hostiles can stand (our ramparts stop hostiles, theirs us), the tiles creeps
// stand on now, havens (beside our towers with energy, and our guards) and the edge tiles into rooms
// that are not dangerous.
const kiteCache = Object.create(null);
const EXIT_DIR = (x, y) => (y === 0 ? 1 : x === 49 ? 3 : y === 49 ? 5 : x === 0 ? 7 : 0);
function kiteRoom(room) {
    const c = kiteCache[room.name];
    if (c && c.t === Game.time) return c;
    const terrain = room.getTerrain ? room.getTerrain() : Game.map.getRoomTerrain ? Game.map.getRoomTerrain(room.name) : { get: () => 0 };
    const cost = new Int8Array(2500), walk = new Uint8Array(2500), threatWalk = new Uint8Array(2500);
    for (let x = 0; x < 50; x++) for (let y = 0; y < 50; y++) {
        const v = terrain.get(x, y), k = x * 50 + y;
        if (v & TERRAIN_MASK_WALL) continue;
        cost[k] = v & TERRAIN_MASK_SWAMP ? kite.TERRAIN.swamp : kite.TERRAIN.plain;
        walk[k] = threatWalk[k] = 1;
    }
    const obstacles = OBSTACLES();
    const havens = new Set();
    const haven = (p, r) => {
        for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) {
            const x = p.x + dx, y = p.y + dy;
            if (x >= 0 && y >= 0 && x <= 49 && y <= 49) havens.add(x * 50 + y);
        }
    };
    for (const s of runtimeCache.findShared(room, FIND_STRUCTURES)) {
        const k = s.pos.x * 50 + s.pos.y;
        if (s.structureType === STRUCTURE_ROAD) { if (cost[k]) cost[k] = kite.TERRAIN.road; continue; }
        if (obstacles.has(s.structureType)) { walk[k] = threatWalk[k] = 0; continue; }
        if (s.structureType === STRUCTURE_RAMPART) {
            if (s.my) threatWalk[k] = 0;
            else if (!s.isPublic) walk[k] = 0;
        }
        if (s.structureType === STRUCTURE_TOWER && s.my && (!s.store || (s.store[RESOURCE_ENERGY] || 0) >= 10)) haven(s.pos, 2);
    }
    for (const g of runtimeCache.find(room, FIND_MY_CREEPS)) {
        if (g.memory && (g.memory.guardSquad || g.memory.priority === 'roomGuard' || g.memory.priority === 'defender' || g.memory.priority === 'attackNodeGuard' || g.memory.priority === 'nodeDefender')) haven(g.pos, 1);
    }
    const firstBlocked = new Set(runtimeCache.find(room, FIND_CREEPS).map(o => o.pos.x * 50 + o.pos.y));
    // Exits into rooms with nothing dangerous: no armed hostile seen there, and not another player's room with
    // towers (unsafeToEnter does not see towers in a room out of sight). A border tile into any other room is
    // no tile to stand on: left on it, a creep is carried over the border at the end of the tick. A raider
    // kiting a guard in E18N43 could have fled into Kalgen's six towers in E17N43 that way.
    const exits = new Set();
    const describe = runtimeCache.exitsOf(room.name);
    for (let i = 0; i < 50; i++) for (const [x, y] of [[i, 0], [i, 49], [0, i], [49, i]]) {
        const k = x * 50 + y, next = describe[EXIT_DIR(x, y)];
        if (!walk[k] || !next) continue;
        if (!unsafeToEnter(next) && !towerRoom(next)) exits.add(k);
        else walk[k] = 0;
    }
    const threats = threatsAround(room.name).map(({ t, x, y }) => {
        const { weight, move } = moveStats(t);
        return { x, y, reach: intel.assess(t).ranged > 0 ? 3 : 1, weight, power: move * 2 };
    });
    const grid = { cost, walk, threatWalk, havens, firstBlocked, exits };
    const out = { t: Game.time, grid, threats, hitAt: threats.length ? kite.threatField(grid, threats) : null };
    kiteCache[room.name] = out;
    return out;
}
const KITE_TRIGGER = 2;          // ticks to spare (past its own step) before a hostile could hit it
const DIRECTION = { '0,-1': 1, '1,-1': 2, '1,0': 3, '1,1': 4, '0,1': 5, '-1,1': 6, '-1,0': 7, '-1,-1': 8 };
// The kite planner's step for this creep: true when it moved. A loaded creep backed into a corner by
// swamp (lighten) drops just enough energy to cross swamp without fatigue, and takes the step that
// opens up.
function kiteStep(creep, k) {
    const { weight, move } = moveStats(creep);
    const me = { x: creep.pos.x, y: creep.pos.y, weight, power: move * 2, fatigue: creep.fatigue || 0 };
    const step = kite.plan(k.grid, me, k.hitAt);
    const light = lighten(creep, k, me, step);
    const take = light ? light.step : step;
    if (!take) return false;
    if (light) creep.drop(RESOURCE_ENERGY, light.drop);
    creep.move(DIRECTION[take.dx + ',' + take.dy]);
    return true;
}

// Loaded, a CARRY/MOVE hauler pays swamp fatigue (10 per full CARRY part a step, 2 a tick off per MOVE):
// held 5 ticks a swamp step, it would not step into swamp and went back and forth on firm ground while
// its chaser closed in (shardX E22N31, 19,6 and 20,5). At most power / 10 parts that weigh, a swamp step
// costs no more fatigue than it sheds in the tick: it crosses swamp every tick, and its chaser, who
// pays for the swamp, falls behind. So when its own step is not safe, or keeps under CORNERED tiles of
// room to run, it plans again as that light creep. If that gives a safe step keeping at least twice the
// room, it drops the energy above what the light load holds (the first CARRY parts, filled in body
// order) and takes it: { step, drop }, else null. Parts that weigh besides CARRY count against the load;
// with too many of them no load is light enough, and it keeps what it carries.
const CORNERED = 40;
function lighten(creep, k, me, step) {
    const energy = (creep.store && creep.store[RESOURCE_ENERGY]) || 0;
    if (energy <= 0 || me.power <= 0 || typeof creep.drop !== 'function') return null;
    if (step && step.safe && step.score >= CORNERED) return null;
    let other = 0, carry = 0;
    for (const part of creep.body || []) {
        if (part.type === CARRY) carry++;
        else if (part.type !== MOVE) other++;
    }
    const parts = Math.min(carry, Math.floor(me.power / kite.TERRAIN.swamp) - other);
    if (parts < 0 || me.weight <= other + parts) return null;       // never light enough, or light already
    const per = typeof CARRY_CAPACITY === 'number' ? CARRY_CAPACITY : 50;
    const used = typeof creep.store.getUsedCapacity === 'function' ? creep.store.getUsedCapacity() : energy;
    const keep = Math.max(0, parts * per - (used - energy));          // other resources fill parts first
    if (keep >= energy) return null;
    const lighter = kite.plan(k.grid, Object.assign({}, me, { weight: other + Math.ceil((used - energy + keep) / per) }), k.hitAt);
    if (!lighter || !lighter.safe || (step && step.safe && lighter.score < step.score * 2)) return null;
    return { step: lighter, drop: energy - keep };
}

// Close in on a target (to range) without stepping back into danger: with armed hostiles about, one step
// a tick, onto the neighbouring tile nearest the target that it can leave before any of them could hit
// it there (its fatigue on that tile counted: a swamp step holds it) and that will not set off escape()
// next tick. None: it holds where it is. A harasser used to kite a step away, find itself clear, step
// straight back, and so on, back and forth on two tiles while two melee creeps walked up to it; the step
// back put it on a swamp, and it died stuck there (shard2 E38N35). Far from any hostile it travels as
// usual (round their reach). True when it moved or holds on purpose; false when already in range.
const APPROACH_FAR = 15;         // hostiles this many ticks off: travel normally
function safeApproach(creep, target, range) {
    const p = target.pos || target;
    if (creep.pos.getRangeTo(p) <= range) return false;
    const k = kiteRoom(creep.room);
    const here = creep.pos.x * 50 + creep.pos.y;
    if (!k.hitAt || k.hitAt[here] > APPROACH_FAR) {
        routeAround(creep);
        creep.travelTo(target, { maxRooms: 1, range, movingTarget: true });
        return true;
    }
    const { weight, move } = moveStats(creep);
    const power = move * 2;
    if (power <= 0) return true;
    const arrive = 1 + Math.ceil((creep.fatigue || 0) / power);
    const keepOff = kite.waitOn(kite.TERRAIN.plain, weight, power) + KITE_TRIGGER + 1;   // escape()'s line, a tick on
    let best = null, bestRange = creep.pos.getRangeTo(p), bestCost = Infinity;
    for (const [dx, dy] of [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]]) {
        const x = creep.pos.x + dx, y = creep.pos.y + dy;
        if (x < 1 || y < 1 || x > 48 || y > 48) continue;
        const n = x * 50 + y;
        if (!k.grid.walk[n] || k.grid.firstBlocked.has(n)) continue;
        const stay = kite.waitOn(k.grid.cost[n], weight, power);
        if (arrive + stay - 1 >= k.hitAt[n] || k.hitAt[n] <= keepOff) continue;
        const r = Math.max(Math.abs(x - p.x), Math.abs(y - p.y));
        if (r < bestRange || (r === bestRange && best && k.grid.cost[n] < bestCost)) {
            best = [dx, dy]; bestRange = r; bestCost = k.grid.cost[n];
        }
    }
    if (best) creep.move(DIRECTION[best[0] + ',' + best[1]]);
    return true;
}

// A non-combat creep that an armed hostile could hit within a step or two (combat.kite.threatField:
// its walking speed, our ramparts and its reach counted): get away, and keep its chasers chasing. The
// kite planner picks the step to the safest open ground it reaches first, havens (our towers, guards)
// and safe exits counted. Hostiles seen in the neighbouring rooms count too, so it never flees into
// them. The old way (a safe path to a haven, else away from them all) only when the planner has no step.
// Returns true when it moved.
// spare: ticks in hand it moves at (KITE_TRIGGER; CLOSE_KITE: melee stay at range 3).
const CLOSE_KITE = 1;
function escape(creep, spare = KITE_TRIGGER) {
    const room = creep.room;
    const around = threatsAround(room.name);
    if (!around.length) return false;
    const k = kiteRoom(room);
    const here = creep.pos.x * 50 + creep.pos.y;
    if (k.hitAt) {
        const { weight, move } = moveStats(creep);
        if (k.hitAt[here] > kite.waitOn(kite.TERRAIN.plain, weight, move * 2) + spare) return false;
        if (kiteStep(creep, k)) return true;
    }
    const near = around.filter(v => Math.max(Math.abs(v.x - creep.pos.x), Math.abs(v.y - creep.pos.y)) <= fleeRange(intel.assess(v.t)));
    if (!near.length) return false;
    const matrixFor = cost => name => {
        const r = Game.rooms[name];
        if (!r) return undefined;
        return markDanger(name, Traveler.getCreepMatrix(r).clone(), cost);
    };
    const havens = runtimeCache.find(room, FIND_MY_STRUCTURES, { filter: { structureType: STRUCTURE_TOWER } })
        .concat(runtimeCache.find(room, FIND_MY_CREEPS).filter(c => c.memory && (c.memory.guardSquad || c.memory.priority === 'roomGuard')))
        .map(h => ({ pos: h.pos, range: 2 }));
    if (havens.length) {
        const safe = PathFinder.search(creep.pos, havens, Object.assign({ maxRooms: 1, maxOps: 2000, roomCallback: matrixFor(255) }, terrainCosts(creep)));
        if (!safe.incomplete && safe.path.length) {
            creep.move(creep.pos.getDirectionTo(safe.path[0]));
            return true;
        }
    }
    // PathFinder measures goals in other rooms across the border itself.
    const goals = around.map(v => ({ pos: v.t.pos, range: fleeRange(intel.assess(v.t)) + 1 }));
    const away = PathFinder.search(creep.pos, goals, Object.assign({ flee: true, maxRooms: 2, roomCallback: matrixFor(50) }, terrainCosts(creep)));
    if (away.path.length) {
        creep.move(creep.pos.getDirectionTo(away.path[0]));
        return true;
    }
    return false;
}

// ---------------------------------------------------------------- border hops (the multi-room flee)
// Fleeing over a room's edge (escape: a safe exit counts for as much as open ground) loses most chasers,
// whose logic often stalls once their target leaves their sight, and a short wait can see them give up
// and leave. Walking straight back in put them in reach again at once (and a creep left on an exit tile
// is put back over the border by the game itself). So in the room it hopped to: off the edge on the
// first tick, then it waits HOP_WAIT ticks, and with sight of the room it left (our other creeps, an
// observer) until no armed creep stands within REENTRY_SAFE of where it crossed, HOP_MAX at most. Without
// sight of it, HOP_BLIND ticks. A creep that heals itself also waits until it is above HOP_HEALED.
// Kiting still comes first meanwhile (escape counts hostiles in sight across the border). Harassers and
// civilians (avoidDanger) both: remote haulers fled over a border and walked straight back into the
// campers they had just got away from.
const HOP_FLED = 3;          // ticks between fleeing and the room change for it to count as a hop
const HOP_WAIT = 4;
const HOP_BLIND = 20;        // no sight of the room it left: wait this long before going back in
const HOP_HEALED = 0.9;      // a creep that heals itself goes back in only above this share of its hits
const HOP_MAX = 60;
const REENTRY_SAFE = 6;

// Once a tick, after escape (fled: it kited this tick). A room change within HOP_FLED ticks of fleeing is
// a hop out of the room it was in: memory.hop = { r: that room, x, y: where it crossed, t }. Its last
// position (memory.lp) is kept only while a hop can still follow.
function noteHop(creep, fled) {
    const m = creep.memory, prev = m.lp, here = creep.room.name;
    if (fled) m.fled = Game.time;
    else if (prev && prev[2] !== here && Game.time - m.fled <= HOP_FLED) m.hop = { r: prev[2], x: prev[0], y: prev[1], t: Game.time };
    if (m.fled !== undefined && Game.time - m.fled < HOP_FLED) m.lp = [creep.pos.x, creep.pos.y, here];
    else {
        delete m.lp;
        delete m.fled;
    }
}

// The rooms its trip from here to `target` goes through, the target included and this room not:
// Traveler's room route (the one its travel takes; cached). Without one, the target alone; a failed
// route is not asked for again for NO_ROUTE_RETRY ticks (Traveler logs every failure).
const NO_ROUTE_RETRY = 100;
const noRoute = Object.create(null);
function roomsAhead(creep, target) {
    const here = creep.room.name;
    if (!target || target === here) return [];
    const key = here + '>' + target;
    if (typeof Game.map.findRoute !== 'function' || noRoute[key] > Game.time) return [target];
    const route = Traveler.findRoute(here, target);
    if (!route) {
        noRoute[key] = Game.time + NO_ROUTE_RETRY;
        return [target];
    }
    delete noRoute[key];
    return Object.keys(route).filter(r => r !== here);
}

// The rooms of roomsAhead with armed hostiles in sight: once a tick for every creep going the same way. Read only.
function heldAhead(creep, target) {
    const here = creep.room.name;
    if (!target || target === here) return NO_THREATS;
    const tick = runtimeCache.current(), cache = tick.heldAhead || (tick.heldAhead = Object.create(null)), key = here + '>' + target;
    return cache[key] || (cache[key] = roomsAhead(creep, target).filter(r => armedThreats(Game.rooms[r]).length > 0));
}

// True while it waits after a hop (noteHop): off the edge, then out of the room it left, as above.
// target: where it is going. It waits only while its way there leads back into that room: a hauler
// that fled out toward home carries on. Back in that room, or HOP_MAX ticks on, the hop is over.
function hopWait(creep, target) {
    const m = creep.memory, hop = m.hop;
    if (!hop) return false;
    if (creep.room.name === hop.r || Game.time - hop.t > HOP_MAX) {
        delete m.hop;
        return false;
    }
    if (target && !roomsAhead(creep, target).includes(hop.r)) return false;
    const { x, y } = creep.pos;
    if (x === 0 || y === 0 || x === 49 || y === 49) {
        stepInward(creep);
        return true;
    }
    const left = Game.rooms[hop.r];
    // Blind: it cannot see a chaser coming after it, so it waits BLIND_GAP from where it came in rather than
    // beside the border. Parked a step inside, a guard that followed it over had it in reach as it arrived
    // (shardSeason, Shylo132's guards on E18S22's harassers).
    if (!left && backOff(creep, hop)) return true;
    if (Game.time - hop.t < HOP_WAIT) return true;
    // Blind (nothing of ours sees it): its chasers may well still be at the crossing. ShardX E18N44's harasser
    // walked back in after 5 ticks, a 5 RANGED_ATTACK guardian 4 tiles from where it had crossed.
    if (!left && Game.time - hop.t < HOP_BLIND) return true;
    // Hurt and able to heal itself (a harasser): mended first, out here.
    if (creep.hits < creep.hitsMax * HOP_HEALED && intel.assess(creep).heal > 0) return true;
    if (left && armedThreats(left).some(t => Math.max(Math.abs(t.pos.x - hop.x), Math.abs(t.pos.y - hop.y)) <= REENTRY_SAFE)) return true;
    delete m.hop;
    return false;
}

// Where it came into this room on a hop: the tile across the border from where it crossed (hop.x, hop.y).
function hopArrival(hop) {
    const across = v => (v === 0 ? 49 : v === 49 ? 0 : v);
    return { x: across(hop.x), y: across(hop.y) };
}

// Blind after a hop: one step further from where it came in, until BLIND_GAP away (in this room, off its
// exits). True while it moves.
const BLIND_GAP = 8;
function backOff(creep, hop) {
    const at = hopArrival(hop);
    if (Math.max(Math.abs(creep.pos.x - at.x), Math.abs(creep.pos.y - at.y)) >= BLIND_GAP) return false;
    const here = creep.room.name;
    const away = PathFinder.search(creep.pos, [{ pos: new RoomPosition(at.x, at.y, here), range: BLIND_GAP }],
        Object.assign({ flee: true, maxRooms: 1, maxOps: 1000, roomCallback: name => {
            if (name !== here) return false;
            const m = new PathFinder.CostMatrix();
            for (let i = 0; i < 50; i++) {
                m.set(i, 0, 255); m.set(i, 49, 255); m.set(0, i, 255); m.set(49, i, 255);
            }
            return m;
        } }, terrainCosts(creep)));
    if (!away.path.length) return false;
    creep.move(creep.pos.getDirectionTo(away.path[0]));
    return true;
}

// Off the exit tile, into the room: straight in, else a diagonal in.
function stepInward(creep) {
    const { x, y } = creep.pos;
    const dx = x === 0 ? 1 : x === 49 ? -1 : 0, dy = y === 0 ? 1 : y === 49 ? -1 : 0;
    const terrain = Game.map.getRoomTerrain(creep.room.name);
    const tries = dx && dy ? [[dx, dy], [dx, 0], [0, dy]] : dx ? [[dx, 0], [dx, -1], [dx, 1]] : [[0, dy], [-1, dy], [1, dy]];
    for (const [ox, oy] of tries) {
        const nx = x + ox, ny = y + oy;
        if (nx < 0 || ny < 0 || nx > 49 || ny > 49 || terrain.get(nx, ny) & TERRAIN_MASK_WALL) continue;
        creep.move(creep.pos.getDirectionTo(nx, ny));
        return;
    }
}

// Step toward a target that is a few tiles away without a full pathfinding search.
function closeIn(creep, target, range) {
    const distance = creep.pos.getRangeTo(target);
    if (distance <= range) return;
    if (distance <= 3) {
        creep.move(creep.pos.getDirectionTo(target));
    } else {
        creep.travelTo(target, { maxRooms: 1, range: range, movingTarget: true, ignoreCreeps: false });
    }
}

function homeRoomOf(creep) {
    return creep.memory.homeRoom || creep.room.name;
}

function goHome(creep) {
    const home = Game.rooms[homeRoomOf(creep)];
    if (creep.room.name === homeRoomOf(creep)) return false;
    creep.travelTo(home && home.storage ? home.storage : new RoomPosition(25, 25, homeRoomOf(creep)), { range: 3 });
    return true;
}

// A creep waiting in its home room (its remote disabled or not safe to enter, or waiting for the towers
// to heal it) stands PARK_MIN-PARK_MAX tiles from the storage, off roads, structures and the work tiles
// of parked creeps (the plan's Supply, storageMiner and upgradeMiner flags). It used to stop within 3
// of the storage, wherever that was: shard2 E32N39's far miner stood on the Supply tile, and its
// supplier could not get to it. True when it is parked or on its way.
const PARK_MIN = 4, PARK_MAX = 8;
function workTiles(room) {
    const tiles = new Set();
    const plan = require('base.builder').planOf(room.name);
    for (const t of Object.values((plan && plan.flags) || {})) tiles.add(t);
    for (const name of ['Supply', 'storageMiner', 'upgradeMiner']) {
        const flag = Game.flags[room.name + name];
        if (flag && flag.pos.roomName === room.name) tiles.add(flag.pos.x * 50 + flag.pos.y);
    }
    return tiles;
}
function parkAtHome(creep) {
    const room = creep.room;
    const anchor = room.storage || runtimeCache.find(room, FIND_MY_STRUCTURES, { filter: { structureType: STRUCTURE_SPAWN } })[0];
    if (!anchor) return false;
    const reserved = workTiles(room);
    const dist = (x, y) => Math.max(Math.abs(x - anchor.pos.x), Math.abs(y - anchor.pos.y));
    const here = creep.pos.x * 50 + creep.pos.y;
    const roads = roadSet(room);
    const d = dist(creep.pos.x, creep.pos.y);
    if (!reserved.has(here) && !roads.has(here) && d >= PARK_MIN && d <= PARK_MAX) return true;
    const terrain = room.getTerrain ? room.getTerrain() : Game.map.getRoomTerrain ? Game.map.getRoomTerrain(room.name) : { get: () => 0 };
    const blocked = unstandable(room);
    let best = null, bestRange = Infinity;
    for (let x = Math.max(2, anchor.pos.x - PARK_MAX); x <= Math.min(47, anchor.pos.x + PARK_MAX); x++) {
        for (let y = Math.max(2, anchor.pos.y - PARK_MAX); y <= Math.min(47, anchor.pos.y + PARK_MAX); y++) {
            const k = x * 50 + y;
            if (dist(x, y) < PARK_MIN || reserved.has(k) || roads.has(k) || blocked.has(k) || terrain.get(x, y) & TERRAIN_MASK_WALL) continue;
            const r = Math.max(Math.abs(x - creep.pos.x), Math.abs(y - creep.pos.y));
            if (r < bestRange) { best = { x, y }; bestRange = r; }
        }
    }
    if (!best) return false;
    creep.travelTo(new RoomPosition(best.x, best.y, room.name), { range: 0, maxRooms: 1 });
    return true;
}

function stepOffBorder(creep) {
    const { x, y } = creep.pos;
    if (x === 0) creep.move(RIGHT);
    else if (x === 49) creep.move(LEFT);
    else if (y === 0) creep.move(BOTTOM);
    else if (y === 49) creep.move(TOP);
    else return false;
    return true;
}

// Combat actions for this tick. Intents are chosen so they never cancel each other:
// attack and heal share a pipeline (choose one), rangedAttack/rangedMassAttack and
// rangedHeal share another (choose one), and the two pipelines run together.
function act(creep, room, focus) {
    const me = intel.assess(creep);
    const roomIntel = intel.roomIntel(room);
    const inRange = roomIntel.hostiles.filter(h => creep.pos.inRangeTo(h, 3));
    const incoming = incomingDamage(creep, roomIntel.threats);

    // Heal choice: the biggest deficit (counting damage about to land on us) among us and adjacent friends.
    let healTarget = null, healNeed = 0, rangedHealTarget = null;
    if (me.heal > 0) {
        healNeed = creep.hitsMax - creep.hits + incoming;
        if (healNeed > 0) healTarget = creep;
        for (const friend of creep.pos.findInRange(FIND_MY_CREEPS, 3)) {
            if (friend.id === creep.id || friend.hits >= friend.hitsMax) continue;
            const deficit = friend.hitsMax - friend.hits;
            if (creep.pos.isNearTo(friend)) {
                if (deficit > healNeed) {
                    healTarget = friend;
                    healNeed = deficit;
                }
            } else if (!rangedHealTarget || friend.hits < rangedHealTarget.hits) {
                rangedHealTarget = friend;
            }
        }
    }
    // Attacking usually beats healing; give it up only when the heal target is in real trouble.
    const healUrgent = healTarget && (healTarget === creep
        ? creep.hits - incoming < creep.hitsMax * 0.5
        : healTarget.hits < healTarget.hitsMax * 0.5);

    // Melee: prefer the focus target, else the best adjacent one.
    let meleeTarget = null;
    if (me.melee > 0) {
        const adjacent = inRange.filter(h => creep.pos.isNearTo(h));
        meleeTarget = focus && adjacent.includes(focus) ? focus : intel.bestOf(adjacent, roomIntel);
    }
    if (meleeTarget && healTarget) {
        if (healUrgent) meleeTarget = null;
        else healTarget = null;
    }
    if (meleeTarget) creep.attack(meleeTarget);
    if (healTarget) creep.heal(healTarget);

    // Ranged: mass attack when it out-damages a single shot (several targets close by).
    let usedRanged = false;
    if (me.ranged > 0 && inRange.length) {
        const single = focus && inRange.includes(focus) && !intel.onRampart(focus) ? focus : intel.bestOf(inRange, roomIntel);
        let mass = 0;
        for (const hostile of inRange) mass += me.ranged * intel.MASS_FACTOR[creep.pos.getRangeTo(hostile)];
        const allyCritical = rangedHealTarget && !healTarget && rangedHealTarget.hits < rangedHealTarget.hitsMax * 0.4;
        // The shared focus in reach and healed by its side: a single shot on it. Mass attack spreads
        // the damage over a quad whose healers cover all four; breaking one takes every hit landing on
        // the same member. Except beside it: mass attack does the focus full damage at range 1, and
        // the rest of the quad takes some on top. Unhealed groups still take mass attack.
        const focusShot = single && single === focus && intel.supportHealing(focus, roomIntel) > 0 && creep.pos.getRangeTo(focus) > 1;
        if (!allyCritical) {
            if (!focusShot && mass > (single ? me.ranged : 0) && !allyNear(creep)) {
                creep.rangedMassAttack();
                usedRanged = true;
            } else if (single) {
                creep.rangedAttack(single);
                usedRanged = true;
            }
        }
    }
    if (!usedRanged && !healTarget && rangedHealTarget) {
        creep.rangedHeal(rangedHealTarget);
    }
}

// ---------------------------------------------------------------- mass attack beside the target
// rangedMassAttack does a single shot's full damage at range 1, and hits everything else within 3 on top
// (4 at range 2, 1 at range 3). So every rangedAttack on an adjacent target, from any role, is turned into one
// (Creep.prototype.rangedAttack, wrapped once), when mass attack would hit the target at all (a creep, or a
// structure someone else owns; never an unowned wall or road) and nobody we are friends with is within 3: mass
// attack hits everything not ours, whitelisted players' creeps and structures included.
function allyNear(creep) {
    const white = Memory.whiteList || [];
    if (!white.length || !creep.pos || typeof creep.pos.findInRange !== 'function') return false;
    const ally = o => !!(o.owner && white.includes(o.owner.username));
    return creep.pos.findInRange(FIND_HOSTILE_CREEPS, 3).some(ally) ||
        (typeof FIND_HOSTILE_POWER_CREEPS !== 'undefined' && creep.pos.findInRange(FIND_HOSTILE_POWER_CREEPS, 3).some(ally)) ||
        creep.pos.findInRange(FIND_HOSTILE_STRUCTURES, 3).some(ally);
}
function massHits(target) {
    if (!target || target.my) return false;
    if (target.structureType) return !!target.owner;
    return !!target.body || !!target.owner;
}
function massBeside(creep, target) {
    return !!(target && target.pos && creep.pos && typeof creep.pos.isNearTo === 'function' && creep.pos.isNearTo(target) &&
        massHits(target) && !allyNear(creep));
}
function installMassBeside(proto) {
    if (!proto || typeof proto.rangedAttack !== 'function' || proto.rangedAttack.massBeside) return;
    const single = proto.rangedAttack;
    const wrapped = function (target) {
        return massBeside(this, target) && typeof this.rangedMassAttack === 'function' ? this.rangedMassAttack() : single.call(this, target);
    };
    wrapped.massBeside = true;
    proto.rangedAttack = wrapped;
}
if (typeof Creep !== 'undefined') installMassBeside(Creep.prototype);
// Every rangedMassAttack, from any role: none with a whitelisted player's creep or structure within 3 (it would hit
// them: the game has no allies). ERR_INVALID_TARGET then, and nothing done; the caller's shot is lost for the tick.
function installMassGuard(proto) {
    if (!proto || typeof proto.rangedMassAttack !== 'function' || proto.rangedMassAttack.allyGuard) return;
    const mass = proto.rangedMassAttack;
    const guarded = function () { return allyNear(this) ? ERR_INVALID_TARGET : mass.call(this); };
    guarded.allyGuard = true;
    proto.rangedMassAttack = guarded;
}
if (typeof Creep !== 'undefined') installMassGuard(Creep.prototype);

function startRegroup(creep) {
    creep.memory.regroupUntil = Game.time + REGROUP_TICKS;
}

// ---------------------------------------------------------------- guard teams
// Far guards sent to the same room (memory.destination) are a team. The fight verdict counts the teammates
// within TEAM_RANGE of a guard, across a border too, not only the fighters already in its room (teamVerdict),
// and on the way in the team gathers first while the room holds a threat (rally): the one nearest the room
// waits, the others come up to it, RALLY_MAX ticks at most. Two 4 RANGED_ATTACK + 3 HEAL guards sent
// against a 6 RANGED_ATTACK + 2 HEAL harasser beat it together (their healing outheals its damage) and
// lose one at a time: each walked in alone, judged the room lost, retreated and regrouped at home for
// REGROUP_TICKS, and the pair never went in together.
const TEAM_RANGE = 6;
// Once gathering, they set off again only this close together. Setting off at TEAM_RANGE, they were apart again
// at the first bend of the way and turned back: shard2 E57N39's pair walked from its park spot to the exit and
// back (40 ticks) for good, and never reached its room.
const GATHER_RANGE = 3;
const RALLY_MAX = 300;
const TEAM_ROLE = /^farGuard/;
function worldXY(pos) {
    const m = /^([WE])(\d+)([NS])(\d+)$/.exec(pos.roomName);
    if (!m) return { x: pos.x, y: pos.y };
    const rx = m[1] === 'W' ? -1 - Number(m[2]) : Number(m[2]), ry = m[3] === 'N' ? -1 - Number(m[4]) : Number(m[4]);
    return { x: rx * 50 + pos.x, y: ry * 50 + pos.y };
}
function worldRange(a, b) {
    const p = worldXY(a), q = worldXY(b);
    return Math.max(Math.abs(p.x - q.x), Math.abs(p.y - q.y));
}
// The other guards sent to its room (spawning ones included).
function teammates(creep) {
    const dest = creep.memory && creep.memory.destination;
    if (!dest || !TEAM_ROLE.test(creep.memory.priority || '')) return [];
    return Object.values(Game.creeps).filter(c => c !== creep && c.memory && TEAM_ROLE.test(c.memory.priority || '') && c.memory.destination === dest);
}
function teamNear(creep) {
    return teammates(creep).filter(c => !c.spawning && c.pos && worldRange(c.pos, creep.pos) <= TEAM_RANGE);
}
// The room's verdict with its teammates close by but not in the room yet counted on our side.
function teamVerdict(creep, roomIntel) {
    if (roomIntel.verdict === 'win') return 'win';
    const outside = teamNear(creep).filter(c => c.room && c.room.name !== creep.room.name);
    if (!outside.length) return roomIntel.verdict;
    const us = { dps: roomIntel.us.dps, heal: roomIntel.us.heal, ehp: roomIntel.us.ehp };
    for (const c of outside) {
        const s = intel.assess(c);
        us.dps += s.dps; us.heal += s.heal; us.ehp += s.ehp;
    }
    return intel.verdictFor(us, roomIntel.them);
}
// Armed hostiles in that room: seen there now, or out of sight, a threat recorded there lately.
function roomThreatened(roomName) {
    const room = Game.rooms[roomName];
    if (room) return armedThreats(room).length > 0;
    const t = intel.remoteThreat(roomName);
    return !!(t && t.d > 0);
}
// On its way to a room with a threat in it, gather with its teammates first. True while it waits or closes up.
function rally(creep) {
    const m = creep.memory, dest = m.destination;
    const team = dest && creep.room.name !== dest ? teammates(creep) : [];
    const reach = m.rallyFrom === undefined ? TEAM_RANGE : GATHER_RANGE;
    const apart = team.filter(c => c.spawning || !c.pos || worldRange(c.pos, creep.pos) > reach);
    // Together, nothing to wait for, a teammate already in there (it goes to help), or waited long enough.
    if (!apart.length || !roomThreatened(dest) || apart.some(c => !c.spawning && c.room && c.room.name === dest)) {
        delete m.rallyFrom;
        return false;
    }
    if (m.rallyFrom === undefined) m.rallyFrom = Game.time;
    if (Game.time - m.rallyFrom > RALLY_MAX) return false;
    if (creep.hits < creep.hitsMax && intel.assess(creep).heal > 0) creep.heal(creep);
    const centre = { x: 25, y: 25, roomName: dest };
    const lead = [creep].concat(team.filter(c => !c.spawning && c.pos))
        .sort((a, b) => worldRange(a.pos, centre) - worldRange(b.pos, centre) || (a.name < b.name ? -1 : 1))[0];
    if (lead !== creep) {
        creep.travelTo(lead, { range: 2 });
        return true;
    }
    // The one ahead waits: off the edge, out of the way at home.
    if (!stepOffBorder(creep) && creep.room.name === homeRoomOf(creep)) parkAtHome(creep);
    return true;
}

// True while a fighter is staying back after a retreat. Moves it home and heals it.
function regroup(creep) {
    if (!creep.memory.regroupUntil) return false;
    if (Game.time >= creep.memory.regroupUntil) {
        delete creep.memory.regroupUntil;
        return false;
    }
    if (!goHome(creep)) stepOffBorder(creep);
    if (creep.hits < creep.hitsMax && intel.assess(creep).heal > 0) creep.heal(creep);
    return true;
}

// Run one tick of combat. Returns false when the room holds no hostiles (caller continues
// its normal routine). opts.transit: the creep is passing through; only fight what is near.
// opts.focus: the target to run down instead of the room's shared focus (a harasser finishing a fighter off).
// opts.commit: the caller has played the fight out (combat.intel.simulate) and wins it: the room's totals
// don't call a retreat or a hold, only its own retreat line (LOW_HEALTH, or about to die) does.
function fight(creep, opts = {}) {
    const room = creep.room;
    const roomIntel = intel.roomIntel(room);
    if (!roomIntel.hostiles.length) return false;
    const me = intel.assess(creep);
    const threats = roomIntel.threats;
    const near = threats.filter(t => creep.pos.inRangeTo(t, fleeRange(intel.assess(t)) + 1));
    if (opts.transit && !near.length) return false;

    const incoming = incomingDamage(creep, threats);
    const dying = creep.hits < creep.hitsMax * LOW_HEALTH || incoming >= creep.hits;
    // Its teammates close by (guard teams) fight alongside it, in the room yet or not.
    const verdict = threats.length ? teamVerdict(creep, roomIntel) : roomIntel.verdict;
    let mode = 'engage';
    if (dying) mode = 'retreat';
    else if (threats.length && !opts.commit) {
        if (verdict === 'lose') mode = 'retreat';
        else if (verdict === 'even') mode = 'hold';
    }
    if (verdict === 'lose') intel.markOutmatched(room.name);
    if (mode === 'engage' && threats.length) delete creep.memory.regroupUntil; // reinforcements arrived

    const focus = opts.focus || intel.focusTarget(room);
    const kiter = me.ranged >= me.melee;
    const meleeNear = near.filter(t => intel.assess(t).melee > 0 && creep.pos.inRangeTo(t, 2));

    if (mode === 'retreat') {
        if (verdict === 'lose') startRegroup(creep);
        if (!(near.length && flee(creep, near))) goHome(creep);
    } else if (kiter && meleeNear.length) {
        // Ranged fighters never let melee get adjacent; they shoot while backing off.
        flee(creep, meleeNear);
    } else if (focus && mode === 'engage') {
        const focusStats = intel.assess(focus);
        // Close all the way on harmless targets, and on any target while no hostile here has melee
        // parts (nothing punishes being close; holding at 3 let a retreating target step out of
        // reach every tick). Otherwise stay at the edge of our reach.
        const meleeHere = threats.some(t => intel.assess(t).melee > 0);
        const range = kiter && focusStats.dps > 0 && meleeHere ? 3 : 1;
        closeIn(creep, focus, range);
    } else if (focus && mode === 'hold' && kiter && creep.pos.getRangeTo(focus) > 3) {
        // Even fight: keep pressure at max range but never commit to melee range.
        closeIn(creep, focus, 3);
    }

    act(creep, room, focus);
    return true;
}

// Civilians (miners, haulers, claimers, collectors). Returns true when it has taken over
// movement for this tick. workRoom: where the creep is headed to work (null when going home).
// The multi-room flee harassers use, every tick: kite anything armed that could hit it soon, in this room
// or seen across its borders (escape), and after a kite over a border keep out of the room it left while
// its way leads back in and its chasers are at the crossing (noteHop, hopWait). Otherwise it carries on
// with its work, rooms held by armed hostiles included: through a room it only passes, round their reach
// (routeAround in it, routeAhead before it); in its work room it works, and when they close on it the kite
// planner runs it off and keeps them chasing, as the shardX decoys do. Remote haulers used to kite only
// with hostiles in their own room and walk straight back over the border into the campers they had just
// got away from. And creeps waited at home while their work room or a room on their way was held, idle
// for as long as the campers stayed (shardX E23N31's remotes behind E22N31 and E24N31).
// A remote on alert (remoteMining.isDisabled: an armed player creep there that our side doesn't beat, until
// it is seen clear again) sends its workers home to wait, out of the way, and gets no new creeps
// (spawn.BuildFarCreeps). Workers that stayed to kite round a rival's guard were run down one by one, and
// the room was then shut for thousands of ticks (shardSeason, Shylo132); now a passing guard costs a short
// wait. A reserver sent to take a contested room (system.harass, memory.contest) goes whatever the alert.
// spare: how near it lets them come first (escape).
function avoidDanger(creep, workRoom, spare) {
    const profile = require('runtime.profile');
    return profile.on() ? profile.measure('creep.avoidDanger', () => avoidDangerNow(creep, workRoom, spare)) : avoidDangerNow(creep, workRoom, spare);
}
function avoidDangerNow(creep, workRoom, spare) {
    // Always step out of reach of armed hostiles, even if our guards are winning. escape(): the kite
    // planner, else toward a tower or our guards if that path stays out of every hostile's reach,
    // otherwise away from all of them (neighbouring rooms' hostiles counted too).
    const fled = escape(creep, spare);
    noteHop(creep, fled);
    if (fled) return true;
    const target = workRoom || homeRoomOf(creep);
    if (hopWait(creep, target)) return true;
    if (armedThreats(creep.room).length) {
        // Out of reach: carry on, around them (routeAround).
        routeAround(creep);
    } else {
        const held = heldAhead(creep, target);
        if (held.length) routeAhead(creep, held);
        else delete creep.memory.ahead;
    }
    if (workRoom && !creep.memory.contest && remoteMining.isDisabled(workRoom)) {
        // Wait at home (alive) for the all-clear, clear of the core.
        if (!goHome(creep) && !stepOffBorder(creep)) parkAtHome(creep);
        return true;
    }
    return false;
}

// avoidDanger for a fighter that would not win: it shoots what is in reach all the while, and heals. With melee alone near it
// lets them come to range 3: the civilians' distance is out of its own reach. shardX W1N10, 2026-12-30: three guards at full
// hits led three creeps about the room four and five tiles behind them.
const RANGED_NEAR = 7;
function fallBack(creep, workRoom, focus = null) {
    act(creep, creep.room, focus);
    const far = v => Math.max(Math.abs(v.x - creep.pos.x), Math.abs(v.y - creep.pos.y)) > RANGED_NEAR;
    const close = intel.assess(creep).ranged > 0 && threatsAround(creep.room.name).every(v => !(intel.assess(v.t).ranged > 0) || far(v));
    return avoidDanger(creep, workRoom, close ? CLOSE_KITE : undefined);
}

// Armed hostiles seen in a room further on its way (roomsAhead; visible: our creeps or an observer there).
// Its travel this tick keeps out of their reach in every room it can see (avoidReach), planned afresh
// once each time the set of such rooms changes (memory.ahead) rather than every tick. It goes through
// their room as through any other while a way round their reach is left. With none there, Traveler
// widens the route to the rooms beside it, and with no way at all it goes as near as it safely can and
// waits for one to open. In their room routeAround takes over, planned afresh every tick as they move.
function routeAhead(creep, held) {
    const key = held.join(',');
    if (creep.memory.ahead !== key) {
        creep.memory.ahead = key;
        if (creep.memory._trav) delete creep.memory._trav.path;
    }
    if (creep._routeAhead || creep._routeAround) return;
    const travelTo = creep.travelTo;
    if (typeof travelTo !== 'function') return;
    creep._routeAhead = true;
    creep.travelTo = (target, options = {}) => travelTo.call(creep, target, Object.assign({}, options, {
        roomCallback: (name, matrix) => avoidReach(name, options.roomCallback ? options.roomCallback(name, matrix) || matrix : matrix),
    }));
}

// ---------------------------------------------------------------- repairing under fire
// While armed hostiles are in the room, a creep repairs only from a tile none of them can hit (ranged
// 3, melee 1, from where they stand): repair() elsewhere is refused (ERR_NOT_IN_RANGE), and the
// travelTo that follows goes to the nearest such tile within REPAIR_RANGE of the structure, around
// their reach. With no such tile it steps out of reach and leaves the structure for later. A W1N9
// builder repaired the ring from 2 tiles inside it, with a ranged quad just outside.
const REPAIR_RANGE = 3;
const WORKING_COST = 40;        // a path's cost over a creep of ours at its work: any way round it of twenty tiles or less
const OBSTACLES = () => new Set([STRUCTURE_WALL, STRUCTURE_SPAWN, STRUCTURE_EXTENSION, STRUCTURE_LINK, STRUCTURE_STORAGE, STRUCTURE_TOWER,
    STRUCTURE_OBSERVER, STRUCTURE_POWER_SPAWN, STRUCTURE_LAB, STRUCTURE_TERMINAL, STRUCTURE_NUKER, STRUCTURE_FACTORY, STRUCTURE_CONTROLLER, STRUCTURE_EXTRACTOR]);

// When the armed hostiles in the room could first hit each tile: hitTimes(room).time[x * 50 + y] is the
// steps they need to get within reach of it (0: in reach where they stand now, NEVER: they can't get there).
// Steps are walked over the ground they can stand on: not walls, not our structures, and not our
// ramparts, which stay shut to them. Our sturdy ramparts are shelter (hitTimes(room).shelter): a creep on
// one can't be hit (an attack hits the rampart), while one SHELTER_TICKS of all their damage can't break.
// The old reach was a square round the hostile whatever stood between: a border hopper on shard2 E12N15's
// north exit, boxed in a 5-tile pocket outside the ring, made the three rampart layers by it danger, and
// the core's only way out ran over them. The repairers inside had no path and jammed the core.
// Every place an armed hostile stood in the last SEEN_TICKS ticks counts: border hoppers are in the
// room one tick and out the next, and a danger zone that came and went with them sent W1N9's
// repairers back and forth. Heap: room -> { t, at: { id: [x, y, reach, tick, damage] } }.
const SEEN_TICKS = 10;
const SHELTER_TICKS = 50;
const NEVER = 255;
const seen = Object.create(null);
function hitTimes(room) {
    const s = seen[room.name] || (seen[room.name] = { t: -1, at: Object.create(null), times: null });
    if (s.t === Game.time) return s.times;
    for (const t of armedThreats(room)) {
        const stats = intel.assess(t);
        s.at[t.id] = [t.pos.x, t.pos.y, stats.ranged > 0 ? 3 : 1, Game.time, stats.dps + (stats.dismantle || 0)];
    }
    for (const id in s.at) if (Game.time - s.at[id][3] > SEEN_TICKS) delete s.at[id];
    s.t = Game.time;
    const threats = Object.values(s.at);
    if (!threats.length) return (s.times = null);
    const terrain = room.getTerrain();
    const closed = new Uint8Array(2500);
    const shelter = new Set();
    const damage = threats.reduce((n, t) => n + (t[4] || 0), 0);
    const obstacles = OBSTACLES();
    for (const st of runtimeCache.find(room, FIND_STRUCTURES)) {
        const k = st.pos.x * 50 + st.pos.y;
        if (obstacles.has(st.structureType)) closed[k] = 1;
        else if (st.structureType === STRUCTURE_RAMPART && st.my) {
            if (!st.isPublic) closed[k] = 1;
            if (st.hits >= damage * SHELTER_TICKS) shelter.add(k);
        }
    }
    const time = new Uint8Array(2500).fill(NEVER);
    for (const reach of [1, 3]) {
        // Steps from the nearest hostile of this reach, over the ground they can walk (several at once).
        const steps = new Uint8Array(2500).fill(NEVER);
        const queue = [];
        for (const [hx, hy, r] of threats) {
            if (r !== reach || hx < 0 || hy < 0 || hx > 49 || hy > 49) continue;
            const k = hx * 50 + hy;
            if (steps[k]) { steps[k] = 0; queue.push(k); }
        }
        if (!queue.length) continue;
        for (let h = 0; h < queue.length; h++) {
            const k = queue[h], x = Math.floor(k / 50), y = k % 50, d = steps[k] + 1;
            if (d >= NEVER) continue;
            for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
                const nx = x + dx, ny = y + dy, n = nx * 50 + ny;
                if (nx < 0 || ny < 0 || nx > 49 || ny > 49 || steps[n] <= d || closed[n] || terrain.get(nx, ny) & TERRAIN_MASK_WALL) continue;
                steps[n] = d;
                queue.push(n);
            }
        }
        // Then reach: a tile is hit after the fewest steps that bring it within `reach` (a min over the
        // square round it, along x then along y).
        const across = new Uint8Array(2500);
        for (let x = 0; x < 50; x++) for (let y = 0; y < 50; y++) {
            let m = NEVER;
            for (let ax = Math.max(0, x - reach); ax <= Math.min(49, x + reach); ax++) m = Math.min(m, steps[ax * 50 + y]);
            across[x * 50 + y] = m;
        }
        for (let x = 0; x < 50; x++) for (let y = 0; y < 50; y++) {
            let m = time[x * 50 + y];
            for (let ay = Math.max(0, y - reach); ay <= Math.min(49, y + reach); ay++) m = Math.min(m, across[x * 50 + ay]);
            time[x * 50 + y] = m;
        }
    }
    return (s.times = { time, shelter });
}


// Tiles (x * 50 + y) this creep must keep clear of: those the armed hostiles can hit (hitTimes) within
// the ticks the creep would be stuck on the tile before it could step away again. Attacks land where
// creeps stood at the start of a tick, and a hostile closes a tile a tick, so a creep at the very edge of
// a ranger's reach (4 tiles off) is shot the tick after it steps in, and one still fatigued from its last
// step is caught before it can go: a loaded repairer (a MOVE per two parts) is stuck 2 ticks on plain
// and 10 on swamp. Its own tile counts its fatigue now. Repairers and workers stood or were pushed at
// the edge of a quad's reach and were shot before they could react. Our sturdy ramparts are never
// danger. Per creep per tick.
const dangerCache = Object.create(null);
function workerDanger(creep) {
    const room = creep.room;
    const c = dangerCache[creep.name];
    if (c && c.t === Game.time && c.room === room.name) return c.tiles;
    const hit = hitTimes(room);
    const tiles = new Set();
    if (hit) {
        const { weight, move } = moveStats(creep);
        const power = move * 2;
        const terrain = room.getTerrain();
        const roads = roadSet(room);
        const own = creep.pos.x * 50 + creep.pos.y;
        const stuck = (k, x, y) => {
            if (power <= 0) return 1;   // cannot move (or no body known): the reach and the step a hostile takes
            if (k === own) return 1 + Math.ceil((creep.fatigue || 0) / power);
            const cost = roads.has(k) ? 1 : terrain.get(x, y) & TERRAIN_MASK_SWAMP ? 10 : 2;
            return Math.max(1, Math.ceil(cost * weight / power));
        };
        for (let x = 0; x < 50; x++) for (let y = 0; y < 50; y++) {
            const k = x * 50 + y;
            if (hit.time[k] === NEVER || hit.shelter.has(k) || terrain.get(x, y) & TERRAIN_MASK_WALL) continue;
            if (hit.time[k] <= stuck(k, x, y)) tiles.add(k);
        }
    }
    dangerCache[creep.name] = { t: Game.time, room: room.name, tiles };
    return tiles;
}
// Would this creep be in danger on (x, y)? False with no armed hostile about.
function unsafeFor(creep, x, y) {
    return !!(creep && creep.room) && workerDanger(creep).has(x * 50 + y);
}
const roadCache = Object.create(null);
function roadSet(room) {
    const c = roadCache[room.name];
    if (c && c.t === Game.time) return c.tiles;
    const tiles = new Set(runtimeCache.find(room, FIND_STRUCTURES, { filter: { structureType: STRUCTURE_ROAD } }).map(s => s.pos.x * 50 + s.pos.y));
    roadCache[room.name] = { t: Game.time, tiles };
    return tiles;
}

// In danger (workerDanger) with no hostile near enough for escape(): to the nearest tile clear of it,
// by the path its own body walks fastest (terrainCosts), danger tiles costing extra but passable (it is
// in among them already). True when it moved.
const STEP_OUT_RANGE = 20;
function stepOut(creep, danger) {
    const room = creep.room;
    const terrain = room.getTerrain();
    const blocked = unstandable(room);
    const start = creep.pos.x * 50 + creep.pos.y;
    const dist = new Map([[start, 0]]), queue = [start];
    let goal = null;
    for (let h = 0; h < queue.length && goal === null; h++) {
        const k = queue[h], x = Math.floor(k / 50), y = k % 50;
        if (dist.get(k) >= STEP_OUT_RANGE) continue;
        for (let dx = -1; dx <= 1 && goal === null; dx++) for (let dy = -1; dy <= 1 && goal === null; dy++) {
            const nx = x + dx, ny = y + dy, n = nx * 50 + ny;
            if ((!dx && !dy) || nx < 1 || ny < 1 || nx > 48 || ny > 48 || dist.has(n)) continue;
            if (terrain.get(nx, ny) & TERRAIN_MASK_WALL || blocked.has(n)) continue;
            dist.set(n, dist.get(k) + 1);
            if (!danger.has(n)) goal = n;
            else queue.push(n);
        }
    }
    if (goal === null) return false;
    const path = PathFinder.search(creep.pos, { pos: new RoomPosition(Math.floor(goal / 50), goal % 50, room.name), range: 0 },
        Object.assign({ maxRooms: 1, maxOps: 2000, roomCallback: name => {
            if (name !== room.name) return false;
            const m = Traveler.getCreepMatrix(room).clone();
            for (const k of danger) if (m.get(Math.floor(k / 50), k % 50) < 0xff) m.set(Math.floor(k / 50), k % 50, Math.max(m.get(Math.floor(k / 50), k % 50), 20));
            return m;
        } }, terrainCosts(creep)));
    if (!path.path.length) return false;
    creep.move(creep.pos.getDirectionTo(path.path[0]));
    return true;
}

// Tiles a creep cannot stand on (x * 50 + y): obstacle structures, others' ramparts, creeps. Per
// room per tick.
const standCache = Object.create(null);
function unstandable(room) {
    const c = standCache[room.name];
    if (c && c.t === Game.time) return c.tiles;
    const tiles = new Set();
    const obstacles = OBSTACLES();
    for (const s of runtimeCache.find(room, FIND_STRUCTURES)) {
        if (obstacles.has(s.structureType) || (s.structureType === STRUCTURE_RAMPART && !s.my && !s.isPublic)) tiles.add(s.pos.x * 50 + s.pos.y);
    }
    for (const c2 of runtimeCache.find(room, FIND_CREEPS)) tiles.add(c2.pos.x * 50 + c2.pos.y);
    standCache[room.name] = { t: Game.time, tiles };
    return tiles;
}

// Tiles (x * 50 + y) the creep can walk to, with the steps there (and one), from where it stands without crossing danger, or the open ground near the
// attackers (defense.shelter.barred). Creeps on the move are no walls; those at their work or on their posts are (held). A safe tile next to the wall is no use behind rock or
// beyond the attackers: W1N6's repairer paced by the base's south wall for 300 ticks with a full load, bound for a tile in the
// controller's walled pocket. Per creep per tick.
//
// shardX W1N9 (9846500-9847800, 2026-12-30): a wall had two or three safe tiles in range and four repairers for it. The
// ones left out took the free tile behind a working one, by way of its tile: it was swapped out, did the same back, and
// each repaired every other tick, in the only way to the defenders' posts. 47 of its 71 steps in 100 ticks took one
// straight back to where it had been.
const walkCache = Object.create(null);
// Tiles (x * 50 + y) of creeps of ours not to be walked through to a work tile: parked ones and those repairing now.
function held(creep) {
    const out = new Set();
    for (const c of runtimeCache.find(creep.room, FIND_MY_CREEPS)) if (c.name !== creep.name && Traveler.atWork(c)) out.add(c.pos.x * 50 + c.pos.y);
    for (const c of Traveler.parkedCreeps(creep.room)) if (c.name !== creep.name && !Traveler.mayDisplace(creep, c)) out.add(c.pos.x * 50 + c.pos.y);
    return out;
}
// The work tiles creeps are on their way to or on: one creep each. Heap: room -> { tile: { name, id: what for, t } }.
const claims = Object.create(null);
function claimed(creep, key) {
    const c = (claims[creep.room.name] || {})[key];
    return !!c && c.name !== creep.name && Game.time - c.t <= 1 && !!Game.creeps[c.name];
}
function claim(creep, structure, tile) {
    const all = claims[creep.room.name] || (claims[creep.room.name] = Object.create(null));
    for (const k in all) if (all[k].name === creep.name || Game.time - all[k].t > 1) delete all[k];
    if (tile) all[tile.x * 50 + tile.y] = { name: creep.name, id: structure.id, t: Game.time };
}
function claimOf(creep, structure) {
    const all = claims[creep.room.name] || {};
    const k = Object.keys(all).find(key => all[key].name === creep.name && all[key].id === structure.id && Game.time - all[key].t <= 1);
    return k === undefined ? -1 : +k;
}
function walkable(creep, danger) {
    const room = creep.room, c = walkCache[creep.name];
    if (c && c.t === Game.time && c.room === room.name) return c.tiles;
    const terrain = room.getTerrain(), obstacles = OBSTACLES(), closed = new Uint8Array(2500), tiles = new Uint16Array(2500);
    for (const k of held(creep)) closed[k] = 1;
    for (const s of runtimeCache.find(room, FIND_STRUCTURES)) {
        if (obstacles.has(s.structureType) || (s.structureType === STRUCTURE_RAMPART && !s.my && !s.isPublic)) closed[s.pos.x * 50 + s.pos.y] = 1;
    }
    const barred = require('defense.shelter').barred(room);
    const start = creep.pos.x * 50 + creep.pos.y, queue = [start];
    tiles[start] = 1;
    for (let h = 0; h < queue.length; h++) {
        const x = Math.floor(queue[h] / 50), y = queue[h] % 50;
        for (let nx = Math.max(1, x - 1); nx <= Math.min(48, x + 1); nx++) for (let ny = Math.max(1, y - 1); ny <= Math.min(48, y + 1); ny++) {
            const n = nx * 50 + ny;
            if (tiles[n] || closed[n] || danger.has(n) || terrain.get(nx, ny) & TERRAIN_MASK_WALL || barred(nx, ny)) continue;
            tiles[n] = tiles[queue[h]] + 1;
            queue.push(n);
        }
    }
    walkCache[creep.name] = { t: Game.time, room: room.name, tiles };
    return tiles;
}

// Nearest tile to the creep within range of target that no hostile can hit, a creep can stand on (its
// own tile included), nobody else is on the way to (claims), no defender is to have (creep.combat.postTiles) and it can walk
// to (walkable), or null. The one it is on its way to for the same target stays the one while it can.
function safeWorkTile(creep, target, range, danger) {
    const room = creep.room;
    const terrain = room.getTerrain();
    const blocked = unstandable(room);
    const walk = walkable(creep, danger);
    const own = creep.pos.x * 50 + creep.pos.y;
    const p = target.pos || target;
    const posts = require('creep.combat').postTiles(room), mine = claimOf(creep, target);
    let best = null, bestRange = Infinity;
    for (let x = Math.max(1, p.x - range); x <= Math.min(48, p.x + range); x++) {
        for (let y = Math.max(1, p.y - range); y <= Math.min(48, p.y + range); y++) {
            const k = x * 50 + y;
            if (danger.has(k) || !walk[k] || (blocked.has(k) && k !== own) || (terrain.get(x, y) & TERRAIN_MASK_WALL)) continue;
            if (posts.has(k) || claimed(creep, k)) continue;
            const r = k === own ? 0 : k === mine ? 0.5 : walk[k];
            if (r < bestRange) { best = { x, y }; bestRange = r; }
        }
    }
    return best;
}

// Barriers worth repairing that can be worked from a safe tile it can walk to, those under fire first
// (soonest to fall), then the weakest: what a repairer turns
// to when its target cannot be (W1N9: repairers kept heading for a ring rampart inside a quad's
// reach, fled, and came back, never picking another). Unworkable ones are skipped BLOCKED_TICKS, by that
// creep: one shut in elsewhere may well reach them.
const ALT_SCAN = 20;
const BLOCKED_TICKS = 25;
const FIRE_HORIZON = 25000;     // as creep.repair
const blockedRepairs = Object.create(null);
function reachableRepair(creep, danger, exclude) {
    const room = creep.room;
    if (Object.keys(blockedRepairs).length > 200) for (const name in blockedRepairs) if (!Game.creeps[name]) delete blockedRepairs[name];
    const b = blockedRepairs[creep.name] || (blockedRepairs[creep.name] = Object.create(null));
    if (exclude) b[exclude] = Game.time + BLOCKED_TICKS;
    for (const id in b) if (b[id] <= Game.time) delete b[id];
    const fire = intel.barriersUnderFire(room).filter(f => f.ttb <= FIRE_HORIZON && !b[f.id]).map(f => f.structure);
    const barriers = runtimeCache.find(room, FIND_STRUCTURES)
        .filter(s => ((s.structureType === STRUCTURE_RAMPART && s.my) || s.structureType === STRUCTURE_WALL) && s.hits < s.hitsMax && !b[s.id])
        .sort((x, y) => x.hits - y.hits)
        .slice(0, ALT_SCAN);
    for (const s of fire.concat(barriers)) {
        const tile = safeWorkTile(creep, s, REPAIR_RANGE, danger);
        if (tile) return { structure: s, tile };
        b[s.id] = Game.time + BLOCKED_TICKS;
    }
    return null;
}

// Returns true when the creep stood in danger and has stepped out this tick: the caller does nothing
// else (W1N9: a builder stood beside a site 2 tiles from the quad, shot to its last WORK part).
// Danger is its own (workerDanger): the hostiles' reach plus the ticks it would be stuck on a tile, so
// it keeps clear whether working, standing or walking. Its repairs: the structure asked for when a safe
// tile is in range of it, else the weakest barrier that has one (reachableRepair), worked from that
// tile. Every walk this tick keeps out of danger: to its work tile, and to the storage or a lab too.
function guardRepairs(creep) {
    if (creep._guardRepairs || !creep.room || typeof creep.repair !== 'function') return false;
    // Hostiles in the room now or in the last SEEN_TICKS (border hoppers out for a tick count).
    const danger = workerDanger(creep);
    if (!danger.size) return false;
    creep._guardRepairs = true;
    const repair = creep.repair, travelTo = creep.travelTo;
    const here = () => danger.has(creep.pos.x * 50 + creep.pos.y);
    if (here() && (escape(creep) || stepOut(creep, danger))) return true;
    let barred = null;
    // Walls on the danger tiles, but for the one it is going to (it may stand there only when safe).
    const avoid = (options, goal) => Object.assign({}, options, {
        repath: 1,
        roomCallback: (name, matrix) => {
            const m = options.roomCallback ? options.roomCallback(name, matrix) || matrix : matrix;
            if (name !== creep.room.name || !m) return m;
            for (const k of danger) if (k !== goal) m.set(Math.floor(k / 50), k % 50, 0xff);
            // Round those at work rather than through them (a swap puts one out of its place).
            for (const c of runtimeCache.find(creep.room, FIND_MY_CREEPS)) {
                if (c.name !== creep.name && Traveler.atWork(c) && m.get(c.pos.x, c.pos.y) < WORKING_COST) m.set(c.pos.x, c.pos.y, WORKING_COST);
            }
            // And never round by the ground outside the walls near them.
            if (!barred) barred = require('defense.shelter').barred(creep.room);
            if (!barred(creep.pos.x, creep.pos.y)) for (let x = 0; x < 50; x++) for (let y = 0; y < 50; y++) if (barred(x, y)) m.set(x, y, 0xff);
            return m;
        },
    });
    let plan = null;     // { for: asked id, structure, tile }
    const planFor = structure => {
        if (plan && plan.for === structure.id) return plan;
        const tile = safeWorkTile(creep, structure, REPAIR_RANGE, danger);
        const alt = tile ? { structure, tile } : reachableRepair(creep, danger, structure.id);
        plan = Object.assign({ for: structure.id }, alt || {});
        claim(creep, plan.structure, plan.tile);
        return plan;
    };
    creep.repair = (structure, ...rest) => {
        if (!structure || structure.structureType === STRUCTURE_ROAD || structure.progressTotal !== undefined) return repair.call(creep, structure, ...rest);
        const p = planFor(structure);
        if (!p.structure || here()) return ERR_NOT_IN_RANGE;
        const result = repair.call(creep, p.structure, ...rest);
        if (result === OK) Traveler.noteWork(creep);
        return result;
    };
    creep.travelTo = (dest, options = {}) => {
        if (!plan || !dest || dest.id !== plan.for) {
            const p = dest && (dest.pos || dest);
            return travelTo.call(creep, dest, avoid(options, p && p.x !== undefined ? p.x * 50 + p.y : -1));
        }
        if (!plan.tile) {
            // Nothing it can repair out of reach: leave it for now, out of reach.
            if (creep.memory) delete creep.memory.structureTarget;
            // (Not in the lane to the walls: the defenders need it.)
            if (here()) escape(creep);
            else if (!Traveler.giveWay(creep)) parkAtHome(creep);
            return ERR_NO_PATH;
        }
        if (creep.pos.x === plan.tile.x && creep.pos.y === plan.tile.y) return OK;
        return travelTo.call(creep, new RoomPosition(plan.tile.x, plan.tile.y, creep.room.name), avoid(Object.assign({}, options, { range: 0 }), plan.tile.x * 50 + plan.tile.y));
    };
    return false;
}

// While armed hostiles are in the creep's room, every travelTo this tick keeps out of their reach
// (markDanger) and is planned afresh, as they move: a cached path planned before they came led back
// into them. Workers then go around attackers instead of only running from them.
//
// Planned afresh only when the hostiles moved (or came, or went): the room's threats and where they
// stand (threatSignature) differ from the creep's last tick, or it wasn't routing round them last
// tick. Campers standing still keep the path planned round them. Every tick used to be a new search
// for every creep in a held room: shardX's remote haulers and decoys, 1.6 CPU a search, 15 CPU a tick
// (2026-12-01 profile). Heap: creep name -> { sig, t }.
const routeSigs = Object.create(null);
function threatSignature(roomName) {
    const tick = runtimeCache.current();
    const cache = tick.threatSig || (tick.threatSig = Object.create(null));
    if (cache[roomName] === undefined) {
        cache[roomName] = roomName + ';' + threatsAround(roomName).map(v => v.t.id + ':' + v.x + ',' + v.y).join('|');
    }
    return cache[roomName];
}
function replanNeeded(creep) {
    const sig = threatSignature(creep.room.name);
    const last = routeSigs[creep.name];
    routeSigs[creep.name] = { sig, t: Game.time };
    if (Game.time % 100 === 0) {
        for (const name in routeSigs) if (Game.time - routeSigs[name].t > 100) delete routeSigs[name];
    }
    return !last || last.sig !== sig || Game.time - last.t > 1;
}
function routeAround(creep) {
    if (creep._routeAround) return;
    const travelTo = creep.travelTo;
    if (typeof travelTo !== 'function') return;
    creep._routeAround = true;
    const replan = replanNeeded(creep);
    creep.travelTo = (target, options = {}) => travelTo.call(creep, target, Object.assign({}, options, {
        repath: replan ? 1 : options.repath,
        roomCallback: (name, matrix) => avoidReach(name, options.roomCallback ? options.roomCallback(name, matrix) || matrix : matrix),
    }));
}

// ---------------------------------------------------------------- damaged creeps
// Damage disables body parts front to back and creeps never regenerate, so a creep whose
// working parts are all disabled stays useless (and keeps blocking its replacement) until
// something heals it.

// Has parts of this type, all disabled.
function crippled(creep, type) {
    if (creep.hits >= creep.hitsMax) return false;
    let has = false;
    for (const part of creep.body) {
        if (part.type !== type) continue;
        if (part.hits > 0) return false;
        has = true;
    }
    return has;
}

function healerNear(creep, range) {
    return creep.pos.findInRange(FIND_MY_CREEPS, range, {
        filter: c => c.id !== creep.id && c.getActiveBodyparts(HEAL) > 0
    }).length > 0;
}

// Cannot move: only a healer beside it can save it. Wait for one, else suicide so the spawn
// logic sends a replacement (anything carried stays in the tombstone for collectors).
// True when it has handled the tick.
function stranded(creep) {
    if (!crippled(creep, MOVE)) return false;
    if (!healerNear(creep, 3)) creep.suicide();
    return true;
}

// Towers stop healing at hitsMax - 199: close enough to go back to work.
function repaired(creep) {
    return creep.hits > creep.hitsMax - 200;
}

// Go home and wait by storage for the towers to heal us. A home without towers, or too little
// life left to make another trip worthwhile, ends in suicide instead of loitering.
function seekRepair(creep) {
    if (stranded(creep)) return true;
    if (goHome(creep)) return true;
    const towers = runtimeCache.find(creep.room, FIND_MY_STRUCTURES, { filter: { structureType: STRUCTURE_TOWER } });
    if (!towers.length || creep.ticksToLive < 200) {
        creep.suicide();
        return true;
    }
    // Towers heal at any range: it waits clear of the core.
    if (!parkAtHome(creep)) {
        const anchor = creep.room.storage || towers[0];
        if (!creep.pos.inRangeTo(anchor, 3)) creep.travelTo(anchor, { range: 3 });
    }
    return true;
}

module.exports = { installMassGuard, installMassBeside, massBeside, allyNear, safeApproach, parkAtHome, workTiles, kiteRoom, workerDanger, unsafeFor, stepOut, moveStats, terrainCosts, threatsAround, escape,
    noteHop, hopWait, hopArrival, teammates, teamNear, teamVerdict, rally, worldRange, TEAM_RANGE, RALLY_MAX, BLIND_GAP, stepInward, roomsAhead, routeAhead, HOP_WAIT, HOP_BLIND, HOP_MAX, avoidReach, routeAround, guardRepairs, safeWorkTile, unsafeToEnter, armedThreats, markDanger, fight, act, flee, avoidDanger, fallBack, regroup, startRegroup, incomingDamage, crippled, healerNear, stranded, repaired, seekRepair };
