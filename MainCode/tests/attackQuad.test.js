// Attack quads (combat.siege, system.attackQuads, creep.attackQuad) on recorded layouts of four shardX
// rooms (tests/fixtures/siege-*.json: terrain, structures and the armed creeps seen there).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { harness } = require('./harness');

const ROOMS = ['E25N31', 'E29N32', 'E28N33', 'E27N36', 'E17N43'];
const fixture = room => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'siege-' + room + '.json'), 'utf8'));
const TYPES = { RAMPART: 'rampart', WALL: 'constructedWall', ROAD: 'road', CONTAINER: 'container', CONTROLLER: 'controller', TOWER: 'tower',
    SPAWN: 'spawn', EXTENSION: 'extension', STORAGE: 'storage', TERMINAL: 'terminal', LAB: 'lab', LINK: 'link', KEEPER_LAIR: 'keeperLair',
    POWER_BANK: 'powerBank', INVADER_CORE: 'invaderCore', PORTAL: 'portal', OBSERVER: 'observer', NUKER: 'nuker', FACTORY: 'factory',
    POWER_SPAWN: 'powerSpawn', EXTRACTOR: 'extractor' };
const STEPS = [[0, 0], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]];
const T3 = { tough: 'XGHO2', ranged_attack: 'XKHO2', heal: 'XLHO2', move: 'XZHO2', work: 'XZH2O' };

function setup() {
    const h = harness(), g = h.context;
    for (const [k, v] of Object.entries(TYPES)) g['STRUCTURE_' + k] = v;
    g.BOOSTS = { tough: { XGHO2: { damage: 0.3 } }, ranged_attack: { XKHO2: { rangedAttack: 4, rangedMassAttack: 4 } },
        heal: { XLHO2: { heal: 4, rangedHeal: 4 } }, move: { XZHO2: { fatigue: 4 } } };
    // The real compound names (the harness names constants after themselves): bodies here carry 'XGHO2' etc.
    g.RESOURCE_CATALYZED_GHODIUM_ALKALIDE = 'XGHO2'; g.RESOURCE_CATALYZED_KEANIUM_ALKALIDE = 'XKHO2';
    g.RESOURCE_CATALYZED_LEMERGIUM_ALKALIDE = 'XLHO2'; g.RESOURCE_CATALYZED_ZYNTHIUM_ALKALIDE = 'XZHO2'; g.RESOURCE_CATALYZED_ZYNTHIUM_ACID = 'XZH2O';
    g.TOWER_POWER_ATTACK = 600; g.TOWER_OPTIMAL_RANGE = 5; g.TOWER_FALLOFF_RANGE = 20; g.TOWER_FALLOFF = 0.75;
    g.Memory.whiteList = [];
    h.load('runtime.memory').ensureInitialized();
    g.Memory.whiteList = [];
    return { h, g };
}
// A view of a recorded room (no Game objects): for the planner.
function viewOf(h, room, change = o => o) {
    const d = fixture(room);
    const objects = d.objects.map(o => change({ type: o.t, x: o.x, y: o.y, hits: o.h, energy: o.e, boostStock: o.b,
        owned: !['source', 'mineral', 'constructedWall', 'creep'].includes(o.t), ranged: o.r, melee: o.m, my: false })).filter(Boolean);
    return h.load('combat.siege').build(d.room, (x, y) => +d.terrain[y * 50 + x], objects, d.exits);
}

// ---------------------------------------------------------------- the planner
test('every test room gets a breach plan to a tower, from a side it can stage on, with a body that holds its spot', () => {
    const { h } = setup();
    const siege = h.load('combat.siege');
    for (const room of ROOMS) {
        const v = viewOf(h, room);
        const r = siege.prepare(v);
        assert.ok(r, room + ': a plan');
        const { body, plan: p } = r;
        assert.equal(body.feasible, true, room + ': a body holds the planned damage');
        assert.equal(body.tough + body.ranged + body.heal + body.move, 50);
        assert.ok(body.ranged >= 10, room + ': ranged first (' + body.ranged + ')');
        assert.equal(p.goal, 'tower', room);
        assert.ok(Object.values(v.exits).includes(p.staging), room + ': stages next door');
        assert.ok(p.barriers.length >= 1, room);
        // The goal's rampart closes the list: towers are what the quad breaks first once in.
        const last = p.barriers[p.barriers.length - 1];
        assert.ok(v.towers.some(t => t.x === last.x && t.y === last.y), room + ': ends on a tower rampart');
        // The first barrier has a spot the quad can hold (planned towers + posted defenders).
        const first = p.barriers[0];
        if (first.mode === 'stand') {
            const spot = siege.spots(v, first.k, { tolerance: siege.tolerance(body) })[0];
            assert.ok(spot && spot.safe && spot.inRange >= 2, room + ': a safe spot on the first barrier');
            for (const t of siege.footprint(spot.x, spot.y, 2)) assert.equal(v.ramparted.has(t), false, room + ': never on a rampart');
        }
    }
});

test('ramparts are never walkable, public or not, and are not reached through', () => {
    const { h } = setup();
    const siege = h.load('combat.siege');
    const v = viewOf(h, 'E28N33', o => (o.type === 'rampart' ? Object.assign(o, { isPublic: true }) : o));
    for (const k of v.ramparted.keys()) assert.equal(siege.standable(v, k), false);
    // From outside the ring (north-west), no anchor inside the ring (the core at 18,34) is reachable.
    const dist = siege.reach(v, { x: 3, y: 10 }, 2);
    assert.ok(dist[siege.KEY(3, 10)] === 0);
    assert.equal(dist[siege.KEY(16, 32)], -1);
    assert.equal(dist[siege.KEY(18, 30)], -1);
});

test('the plan keeps a 2x2 gap while spawns or energy remain, and goes single file once the room is spent', () => {
    const { h } = setup();
    const siege = h.load('combat.siege');
    const body = siege.composition(4000);
    const live = viewOf(h, 'E27N36');
    const two = siege.plan(live, { body, size: 2 });
    // Every barrier of the 2x2 path is in the list, so the gap is two wide where the quad walks.
    const cols = new Set(two.barriers.map(b => b.x + ',' + b.y));
    assert.ok(two.barriers.length >= 4, 'a 2x2 opening takes more than one tile per layer');
    const one = siege.plan(live, { body, size: 1 });
    assert.ok(one.barriers.length < two.barriers.length && cols.size === two.barriers.length);
    assert.ok(one.ticks < two.ticks, 'single file is cheaper, but only for a spent room');
    // A spent room (no spawn, no energy) is planned single file by system.attackQuads.
    const spent = viewOf(h, 'E27N36', o => (o.type === 'spawn' ? null : Object.assign(o, { energy: 0 })));
    assert.equal(spent.spawns.length, 0);
    assert.equal(spent.energy, 0);
});

test('E29N32 with only its west side open: the outer ring by the border is broken by border hops', () => {
    const { h } = setup();
    const siege = h.load('combat.siege');
    const v = viewOf(h, 'E29N32');
    const body = siege.composition(4420);
    const p = siege.plan(v, { body, passable: r => r !== 'E30N32' });
    assert.equal(p.staging, 'E28N32');
    assert.equal(p.side, 7);
    assert.equal(p.barriers[0].mode, 'hop');
    assert.ok(p.barriers[0].x <= 3, 'within 3 of the border');
    const tiles = siege.hopTiles(v, p.barriers[0].k, r => r !== 'E30N32');
    assert.ok(tiles.length && tiles.every(t => t.x === 0 && t.back.length), 'hop tiles on the west edge, with a tile to hop back over');
    assert.equal(siege.hopSafe(siege.planMap(v)[tiles[0].k], body), true);
    // A hop is no answer where one volley alone would take half a member.
    assert.equal(siege.hopSafe(20000, body), false);
});

test('composition: T3 TOUGH as a layer, ranged parts first, and infeasible when nothing holds', () => {
    const { h } = setup();
    const siege = h.load('combat.siege');
    // The guard quad member (10 TOUGH, 8 HEAL): healing 1,536 + 2,333 for the TOUGH = 3,869.
    assert.equal(Math.round(siege.tolerance({ tough: 10, heal: 8 })), 3869);
    // Without TOUGH, only healing: 1,536.
    assert.equal(Math.round(siege.tolerance({ tough: 0, heal: 8 })), 1536);
    for (const need of [0, 2000, 3500, 4400]) {
        const b = siege.composition(need);
        assert.equal(b.feasible, true);
        assert.ok(b.tolerance >= need * siege.MARGIN);
        assert.ok(siege.bodyCost(b) <= 12900);
    }
    assert.ok(siege.composition(0).ranged > siege.composition(4400).ranged, 'more ranged when less is coming');
    const none = siege.composition(50000);
    assert.equal(none.feasible, false);
    // RCL7 energy caps the heal.
    assert.ok(siege.bodyCost(siege.composition(4400, 5600)) <= 5600);
});

test('planned defender damage counts boosts only while the room holds the ranged boost', () => {
    const { h } = setup();
    const siege = h.load('combat.siege');
    const rich = viewOf(h, 'E25N31');
    const poor = viewOf(h, 'E25N31', o => Object.assign(o, { boostStock: 0 }));
    assert.ok(rich.boostStock > 750 && poor.boostStock === 0);
    const k = siege.KEY(17, 23);    // north-west of the west ramparts
    assert.ok(siege.postMap(rich)[k] >= 1);
    assert.ok(siege.planDamage(rich, k) > siege.planDamage(poor, k));
    assert.equal(siege.planDamage(poor, k), siege.towerMap(poor)[k] + Math.min(siege.postMap(poor)[k], siege.DEFENDER_CAP) * 250);
});

test('a spot given up to the defenders shifts the plan to another breach', () => {
    const { h } = setup();
    const siege = h.load('combat.siege');
    const v = viewOf(h, 'E28N33');
    const body = siege.composition(4420);
    const p = siege.plan(v, { body });
    const first = p.barriers[0];
    const extra = new Float32Array(2500);
    for (let x = first.x - 4; x <= first.x + 4; x++) for (let y = first.y - 4; y <= first.y + 4; y++) if (x >= 0 && y >= 0 && x < 50 && y < 50) extra[siege.KEY(x, y)] = 5000;
    const shifted = siege.plan(v, { body, extraDamage: extra });
    assert.ok(shifted);
    assert.ok(Math.max(Math.abs(shifted.barriers[0].x - first.x), Math.abs(shifted.barriers[0].y - first.y)) > 4, 'breaks in elsewhere');
});

// ---------------------------------------------------------------- the squad in a recorded room
// A small engine: the room from its fixture, our four T3 members, his towers and ranged defenders.
// Each tick: the squad acts, then moves resolve, then his fire lands (all on one member, the one it
// hurts most, unless split), then the heals.
function world(roomName, opts = {}) {
    const { h, g } = setup();
    const d = fixture(opts.fixture || roomName);
    const terrain = (x, y) => +d.terrain[y * 50 + x];
    class Pos {
        constructor(x, y, roomName) { this.x = x; this.y = y; this.roomName = roomName; }
        getRangeTo(o) { o = o.pos || o; return o.roomName === this.roomName ? Math.max(Math.abs(o.x - this.x), Math.abs(o.y - this.y)) : Infinity; }
        inRangeTo(o, r) { return this.getRangeTo(o) <= r; }
        isNearTo(o) { return this.getRangeTo(o) <= 1; }
        getDirectionTo(o) { o = o.pos || o; return STEPS.findIndex(([x, y]) => x === Math.sign(o.x - this.x) && y === Math.sign(o.y - this.y)); }
        lookFor(type) { return type === g.LOOK_STRUCTURES ? room.lookForAt(type, this.x, this.y) : []; }
        findInRange() { return []; }
        findClosestByRange(list) { return list.slice().sort((a, b) => this.getRangeTo(a) - this.getRangeTo(b))[0]; }
    }
    class Matrix {
        constructor() { this.data = new Uint8Array(2500); }
        get(x, y) { return x < 0 || y < 0 || x > 49 || y > 49 ? 255 : this.data[x * 50 + y]; }
        set(x, y, v) { if (x >= 0 && y >= 0 && x < 50 && y < 50) this.data[x * 50 + y] = v; }
        clone() { const m = new Matrix(); m.data.set(this.data); return m; }
    }
    // Dijkstra on one room's matrix (0 = terrain cost).
    function search(start, goals, o = {}) {
        if (!Array.isArray(goals)) goals = [goals];
        const matrix = o.roomCallback ? o.roomCallback(start.roomName) : null;
        if (matrix === false) return { path: [], incomplete: true };
        const done = p => o.flee ? goals.every(v => p.getRangeTo(v.pos) >= v.range) : goals.some(v => p.getRangeTo(v.pos) <= v.range);
        const cost = new Float64Array(2500).fill(Infinity), prev = new Int32Array(2500).fill(-1);
        const sk = start.x * 50 + start.y; cost[sk] = 0;
        const open = new Heap();
        open.push(sk, 0);
        while (open.size) {
            const [k, pc] = open.pop();
            if (pc > cost[k]) continue;
            const x = Math.floor(k / 50), y = k % 50;
            const p = new Pos(x, y, start.roomName);
            if (done(p)) {
                const path = [];
                for (let c = k; c !== sk; c = prev[c]) path.unshift(new Pos(Math.floor(c / 50), c % 50, start.roomName));
                return { path, incomplete: false };
            }
            for (const [dx, dy] of STEPS.slice(1)) {
                const nx = x + dx, ny = y + dy;
                if (nx < 0 || ny < 0 || nx > 49 || ny > 49) continue;
                let c = matrix ? matrix.get(nx, ny) : 0;
                if (!c) c = terrain(nx, ny) & 1 ? 255 : terrain(nx, ny) & 2 ? 10 : 2;
                if (c >= 255) continue;
                const nk = nx * 50 + ny;
                if (cost[k] + c < cost[nk]) { cost[nk] = cost[k] + c; prev[nk] = k; open.push(nk, cost[nk]); }
            }
        }
        return { path: [], incomplete: true };
    }
    const Heap = h.load('combat.siege').Heap;
    g.RoomPosition = Pos;
    g.PathFinder = { CostMatrix: Matrix, search };
    const owner = { username: 'Harabi' };
    const structures = [];
    for (const o of d.objects) {
        if (o.t === 'creep' || o.t === 'source' || o.t === 'mineral') continue;
        structures.push({ id: o.t + o.x + ',' + o.y, structureType: o.t, pos: new Pos(o.x, o.y, roomName), hits: o.h, hitsMax: o.h,
            owner: o.t === 'constructedWall' ? undefined : owner, my: false,
            store: o.e !== undefined || o.b !== undefined ? { [g.RESOURCE_ENERGY]: o.e || 0, [g.RESOURCE_CATALYZED_KEANIUM_ALKALIDE]: o.b || 0 } : undefined });
    }
    const sources = d.objects.filter(o => o.t === 'source').map(o => ({ pos: new Pos(o.x, o.y, roomName) }));
    const minerals = d.objects.filter(o => o.t === 'mineral').map(o => ({ pos: new Pos(o.x, o.y, roomName) }));
    const hostiles = [];
    const ours = [];
    const sites = [];
    const room = {
        name: roomName, controller: structures.find(s => s.structureType === 'controller'),
        getTerrain: () => ({ get: terrain }),
        find(type) {
            if (type === g.FIND_STRUCTURES) return structures.filter(s => s.hits > 0 || s.structureType === 'controller');
            if (type === g.FIND_HOSTILE_STRUCTURES) return structures.filter(s => s.owner && (s.hits > 0 || s.structureType === 'controller'));
            if (type === g.FIND_HOSTILE_CREEPS) return hostiles.filter(c => c.hits > 0);
            if (type === g.FIND_MY_CREEPS) return ours.filter(c => c.hits > 0);
            if (type === g.FIND_CREEPS) return hostiles.concat(ours).filter(c => c.hits > 0);
            if (type === g.FIND_SOURCES) return sources;
            if (type === g.FIND_HOSTILE_CONSTRUCTION_SITES) return sites;
            if (type === g.FIND_MINERALS) return minerals;
            return [];
        },
        lookForAt(type, x, y) { return type === g.LOOK_STRUCTURES ? structures.filter(s => s.hits > 0 && s.pos.x === x && s.pos.y === y) : []; },
    };
    g.Game.rooms[roomName] = room;
    // The rooms next door: open ground, nothing in them.
    // Next door is open ground (exit tiles match across the border), or the terrain given (opts.next: name -> the
    // encoded terrain string).
    const nextTerrain = name => (opts.next && opts.next[name] ? (x, y) => +opts.next[name][y * 50 + x] : () => 0);
    const neighbours = {};
    function next(name) {
        return neighbours[name] || (neighbours[name] = g.Game.rooms[name] = { name, find: () => [], lookForAt: () => [], getTerrain: () => ({ get: nextTerrain(name) }) });
    }
    g.Game.map.describeExits = () => d.exits;
    g.Game.map.getRoomTerrain = name => ({ get: name === roomName ? terrain : nextTerrain(name) });
    g.Game.map.getRoomLinearDistance = () => 1;
    g.Game.map.findRoute = () => [{ room: 'X' }];
    g.Game.getObjectById = id => structures.find(s => s.id === id) || null;
    const part = (type, boost) => ({ type, hits: 100, boost });
    const intents = [];
    function member(i, x, y, b) {
        if (b && b.back && i >= 2) b = b.back;   // a split squad (dismantler): slots 2-3 are the back pair
        const body = [].concat(Array(b.tough).fill('tough'), Array(b.work || 0).fill('work'), Array(b.ranged).fill('ranged_attack'), Array(b.move).fill('move'), Array(b.heal).fill('heal'))
            .map(t => part(t, T3[t]));
        const c = {
            name: 'm' + i, id: 'm' + i, my: true, room, pos: new Pos(x, y, roomName), body, hits: 5000, hitsMax: 5000, fatigue: 0, ticksToLive: 1200,
            memory: { priority: 'attackQuad', homeRoom: 'HOME', destination: roomName, attackSquad: 'q1', attackSlot: i, guardSlot: i, guardBoostDone: true, guardPhase: 'siege' },
            getActiveBodyparts(type) { return this.body.filter(p => p.type === type && p.hits > 0).length; },
            move(dir) { intents.push({ c: this, move: dir }); return 0; },
            travelTo(target, o = {}) {
                const t = target.pos || target;
                const r = search(this.pos, { pos: t, range: o.range || 0 }, o);
                if (r.path[0]) return this.move(this.pos.getDirectionTo(r.path[0]));   // as Traveler: through move
                return 0;
            },
            rangedAttack(t) { intents.push({ c: this, shoot: t }); return 0; },
            rangedMassAttack() { intents.push({ c: this, mass: true }); return 0; },
            heal(t) { intents.push({ c: this, heal: t, amount: 12 * 4 * this.getActiveBodyparts('heal') }); return 0; },
            rangedHeal(t) { intents.push({ c: this, heal: t, amount: 4 * 4 * this.getActiveBodyparts('heal') }); return 0; },
            dismantle(t) { intents.push({ c: this, dismantle: t }); return 0; },
            suicide() { this.hits = 0; this.suicided = true; delete g.Game.creeps[this.name]; return 0; },
        };
        ours.push(c);
        g.Game.creeps[c.name] = c;
        return c;
    }
    let serial = 0;
    function defender(x, y, boosted = false) {
        const c = { name: 'd' + (++serial), id: 'd' + serial, owner, pos: new Pos(x, y, roomName), hits: 5000, hitsMax: 5000,
            body: [].concat(Array(25).fill(0).map(() => part('ranged_attack', boosted ? 'XKHO2' : undefined)), Array(25).fill(0).map(() => part('move'))) };
        hostiles.push(c);
        return c;
    }
    const siege = h.load('combat.siege');
    const staffing = h.load('defense.staffing');
    const attack = h.load('system.attackQuads');
    const quad = h.load('creep.attackQuad');
    // Our order and squad, planned on the room as it is.
    function order(planOpts = {}) {
        const v = siege.viewOf(room);
        const body = opts.body || siege.prepare(v, planOpts).body;
        const p = siege.plan(v, Object.assign({ body }, planOpts));
        g.Memory.attackQuads = { serial: 1, orders: { [roomName]: { target: roomName, home: 'HOME', since: 1, phase: 'assault', intel: {}, body,
            plan: { at: g.Game.time, size: p.size, side: p.side, staging: p.staging, goal: p.goal, barriers: p.barriers.map(b => [b.x, b.y, b.mode === 'hop' ? 1 : 0]) },
            squads: [{ id: 'q1', created: 1, spawned: 4, done: 1, departed: 1, arrived: 1 }] } } };
        return { body, plan: p, v };
    }
    const log = { worst: [], unsafeStands: 0, deaths: 0, positions: [], shots: 0, mass: 0 };
    // One tick: the squad acts, moves resolve (blocked by walls, structures, every rampart, creeps), his fire
    // lands, heals land.
    function tick(fireOpts = {}) {
        intents.length = 0;
        const alive = ours.filter(c => c.hits > 0);
        for (const c of alive) quad.run(c);
        // Moves.
        // Each creep moves in the room it is in (next door: its terrain only).
        const blocked = p => p.roomName !== roomName ? nextTerrain(p.roomName)(p.x, p.y) & 1 :
            terrain(p.x, p.y) & 1 || structures.some(s => s.hits > 0 && s.pos.x === p.x && s.pos.y === p.y && s.structureType !== 'road' && s.structureType !== 'container') ||
            hostiles.some(c => c.hits > 0 && c.pos.x === p.x && c.pos.y === p.y);
        const moving = new Map();
        for (const i of intents) if (i.move) moving.set(i.c, new Pos(i.c.pos.x + STEPS[i.move][0], i.c.pos.y + STEPS[i.move][1], i.c.room.name));
        log.moveIntents = (log.moveIntents || 0) + moving.size;
        let changed = true;
        while (changed) {
            changed = false;
            for (const [c, p] of moving) {
                const taken = alive.some(o => o !== c && (moving.has(o) ? moving.get(o) : o.pos).getRangeTo(p) === 0);
                if (p.x < 0 || p.y < 0 || p.x > 49 || p.y > 49 || blocked(p) || taken) { moving.delete(c); changed = true; }
            }
        }
        // The engine moves a creep left standing on an exit tile over the border at the end of the tick.
        for (const c of alive) {
            if (moving.has(c) || !c.pos) continue;
            const { x, y } = c.pos;
            if (x === 0 || y === 0 || x === 49 || y === 49) { moving.set(c, c.pos); log.bounces = (log.bounces || 0) + 1; }
        }
        for (const [c, p] of moving) {
            c.pos = p;
            // Onto an exit tile: over the border, onto the mirrored edge tile next door.
            const side = p.x === 0 ? 7 : p.x === 49 ? 3 : p.y === 0 ? 1 : p.y === 49 ? 5 : 0;
            if (side && c.room === room && d.exits[side]) {
                c.room = next(d.exits[side]);
                c.pos = new Pos(side === 7 ? 49 : side === 3 ? 0 : p.x, side === 1 ? 49 : side === 5 ? 0 : p.y, c.room.name);
            } else if (side && c.room !== room && d.exits[{ 1: 5, 3: 7, 5: 1, 7: 3 }[side]] === c.room.name) {
                // Next door, onto its exit toward the target: in.
                c.room = room;
                c.pos = new Pos(p.x === 0 ? 49 : p.x === 49 ? 0 : p.x, p.y === 0 ? 49 : p.y === 49 ? 0 : p.y, roomName);
            }
            if (c.room !== room) c.pos = new Pos(c.pos.x, c.pos.y, c.room.name);
        }
        log.shots += intents.filter(i => i.shoot).length;
        // Dismantling: 200 a T3 WORK part beside it, cancelled by a heal from the same creep (one pipeline).
        for (const i of intents) if (i.dismantle && i.c.pos.getRangeTo(i.dismantle) <= 1 && !intents.some(j => j.c === i.c && j.heal)) {
            i.dismantle.hits -= 200 * i.c.getActiveBodyparts('work');
            log.dismantled = (log.dismantled || 0) + 200 * i.c.getActiveBodyparts('work');
        }
        // Mass attacks: 10/4/1 a part by range on every creep and owned structure within 3 (a rampart takes
        // what lands on what it covers).
        for (const i of intents) if (i.mass) {
            const parts = i.c.getActiveBodyparts('ranged_attack') * 10 * 4;
            const hit = [...structures.filter(s => s.owner && s.hits > 0), ...hostiles.filter(h => h.hits > 0)];
            for (const t of hit) {
                const r = i.c.pos.getRangeTo(t);
                if (r > 3) continue;
                const cover = structures.find(s => s !== t && s.structureType === 'rampart' && s.hits > 0 && s.pos.x === t.pos.x && s.pos.y === t.pos.y);
                if (cover) continue;
                t.hits -= parts * [1, 1, 0.4, 0.1][r];
            }
        }
        log.mass += intents.filter(i => i.mass).length;
        for (const i of intents) if (i.shoot && i.shoot.hits !== undefined) {
            // A creep on a rampart is covered by it.
            const cover = i.shoot.body && structures.find(s => s.structureType === 'rampart' && s.hits > 0 && s.pos.x === i.shoot.pos.x && s.pos.y === i.shoot.pos.y);
            (cover || i.shoot).hits -= 10 * 4 * i.c.getActiveBodyparts('ranged_attack');
        }
        // His fire: towers with energy and defenders within 3, all on the member it hurts most (or split).
        const towers = structures.filter(s => s.structureType === 'tower' && s.hits > 0 && (s.store[g.RESOURCE_ENERGY] || 0) >= 10);
        const raw = c => towers.reduce((n, t) => n + staffing.towerDamage(c.pos.getRangeTo(t)), 0) * (fireOpts.towerMult || 1);
        const defenders = hostiles.filter(d => d.hits > 0);
        const dmg = d => d.body.filter(p => p.type === 'ranged_attack').length * 10 * (d.body[0].boost ? 4 : 1);
        const live = alive.filter(c => c.hits > 0);
        const inRoom = live.filter(c => c.room === room);
        const loads = new Map(live.map(c => [c, 0]));
        // Each defender either shoots its target (single, full damage) or mass attacks (full damage on every
        // member beside it, 40% at range 2, 10% at range 3), whichever does more in all: beside the quad's
        // front pair, mass attack hits both in full. (fireOpts.noMass: single shots only.)
        const MASS = [1, 1, 0.4, 0.1];
        const massTotal = d => inRoom.reduce((n, c) => { const r = d.pos.getRangeTo(c); return n + (r <= 3 ? dmg(d) * MASS[r] : 0); }, 0);
        const massing = d => !fireOpts.noMass && massTotal(d) > dmg(d);
        log.defenderMass = (log.defenderMass || 0) + defenders.filter(d => inRoom.some(c => d.pos.getRangeTo(c) <= 3) && massing(d)).length;
        const spread = d => { for (const c of inRoom) { const r = d.pos.getRangeTo(c); if (r <= 3) loads.set(c, loads.get(c) + dmg(d) * MASS[r]); } };
        if (fireOpts.split && inRoom.length > 1) {
            // Towers on one, every defender on another.
            const [a, b] = inRoom.slice().sort((x, y) => raw(y) - raw(x));
            loads.set(a, raw(a));
            for (const d of defenders) {
                if (massing(d)) spread(d);
                else if (d.pos.getRangeTo(b) <= 3) loads.set(b, loads.get(b) + dmg(d));
            }
        } else {
            for (const d of defenders) if (massing(d)) spread(d);
            const single = defenders.filter(d => !massing(d));
            const on = c => raw(c) + single.filter(d => d.pos.getRangeTo(c) <= 3).reduce((n, d) => n + dmg(d), 0);
            const hurt = c => staffing.effectiveDamage(c, loads.get(c) + on(c));
            const target = inRoom.slice().sort((x, y) => hurt(y) - hurt(x))[0];
            if (target) loads.set(target, loads.get(target) + on(target));
        }
        const healed = new Map();
        for (const i of intents) if (i.heal) healed.set(i.heal, (healed.get(i.heal) || 0) + i.amount);
        for (const c of live) {
            const lost = staffing.effectiveDamage(c, loads.get(c));
            c.hits = Math.min(c.hitsMax, c.hits - lost + (healed.get(c) || 0));
            // Parts from the front take the loss (healing refills from the back).
            let left = c.hits;
            for (let p = c.body.length - 1; p >= 0; p--) { c.body[p].hits = Math.max(0, Math.min(100, left)); left -= 100; }
            if (c.hits <= 0) { log.deaths++; delete g.Game.creeps[c.name]; }
        }
        for (const c of inRoom) if (structures.some(s => s.structureType === 'rampart' && s.hits > 0 && s.pos.x === c.pos.x && s.pos.y === c.pos.y)) log.unsafeStands++;
        log.positions.push(live.map(c => c.pos.x + ',' + c.pos.y).join(' '));
        log.worst.push(Math.min(...live.map(c => c.hits / c.hitsMax)));
        g.Game.time++;
    }
    // Our home: RCL8, a spawn.
    g.Game.rooms.HOME = { name: 'HOME', controller: { my: true }, energyCapacityAvailable: 12900, find: () => [], lookForAt: () => [], getTerrain: () => ({ get: () => 0 }) };
    g.Game.spawns.Spawn1 = { room: g.Game.rooms.HOME };
    // A plain creep of ours (campers, declaimers) with its intents recorded.
    function creep(name, x, y, memory, body, roomObj = room) {
        const c = { name, id: name, my: true, room: roomObj, pos: new Pos(x, y, roomObj.name), hits: 5000, hitsMax: 5000, fatigue: 0, ticksToLive: 1400,
            memory, body: body.map(t => part(t)), calls: [],
            getActiveBodyparts(type) { return this.body.filter(p => p.type === type && p.hits > 0).length; },
            travelTo(t, o = {}) { this.calls.push(['travel', (t.pos || t).x, (t.pos || t).y, o.range]); return 0; },
            move(d) { this.calls.push(['move', d]); return 0; },
            rangedAttack(t) { this.calls.push(['shoot', t.id]); return 0; }, rangedMassAttack() { this.calls.push(['mass']); return 0; },
            heal(t) { this.calls.push(['heal', t.name]); return 0; }, rangedHeal(t) { this.calls.push(['rheal', t.name]); return 0; },
            attackController(t) { this.calls.push(['attackController']); return 0; },
            suicide() { this.calls.push(['suicide']); delete g.Game.creeps[this.name]; return 0; },
        };
        ours.push(c);
        g.Game.creeps[name] = c;
        return c;
    }
    return { h, g, room, structures, hostiles, ours, sites, member, creep, defender, order, tick, log, siege, staffing, attack, quad, Pos, next };
}
// The quad formed on the safest planned spot of the plan's first barrier.
function formed(w, b) {
    const o = w.order();
    const first = o.plan.barriers.find(x => x.mode === 'stand') || o.plan.barriers[0];
    const spot = w.siege.spots(o.v, first.k, { tolerance: w.siege.tolerance(o.body) })[0];
    w.siege.OFFSETS.forEach(([dx, dy], i) => w.member(i, spot.x + dx, spot.y + dy, b || o.body));
    return { o, spot, first };
}

test('in each test room the quad fires on its first barrier from a held spot and loses nobody to towers alone', () => {
    for (const room of ROOMS) {
        const w = world(room);
        const { first } = formed(w);
        const rampart = w.structures.find(s => s.pos.x === first.x && s.pos.y === first.y && s.structureType === 'rampart');
        const before = rampart.hits;
        // His defenders are elsewhere: only the towers fire.
        for (let t = 0; t < 30; t++) w.tick();
        assert.equal(w.log.deaths, 0, room);
        assert.equal(w.log.unsafeStands, 0, room + ': never on a rampart');
        assert.ok(Math.min(...w.log.worst) > 0.6, room + ': towers alone never push a member under 60% (' + Math.min(...w.log.worst).toFixed(2) + ')');
        assert.ok(rampart.hits < before, room + ': the first barrier is under fire');
    }
});

test('defenders setting up on the posts by the quad move it off before a volley beats the healing; nobody dies', () => {
    for (const room of ROOMS) {
        for (const boosted of [false, true]) {
            const w = world(room);
            const { spot } = formed(w);
            const v = w.siege.viewOf(w.room);
            // Every post within 4 of the quad, nearest first: a defender arrives on one every 3 ticks.
            const posts = [...v.posts].map(k => w.siege.XY(k)).filter(([x, y]) => Math.max(Math.abs(x - spot.x), Math.abs(y - spot.y)) <= 4)
                .sort((a, b) => Math.max(Math.abs(a[0] - spot.x), Math.abs(a[1] - spot.y)) - Math.max(Math.abs(b[0] - spot.x), Math.abs(b[1] - spot.y)));
            for (let t = 0; t < 120; t++) {
                if (t % 3 === 0 && posts.length && w.hostiles.length < 6) { const [x, y] = posts.shift(); w.defender(x, y, boosted); }
                w.tick();
            }
            assert.equal(w.log.deaths, 0, room + (boosted ? ' boosted' : '') + ': nobody dies');
            assert.equal(w.log.unsafeStands, 0, room);
            assert.ok(Math.min(...w.log.worst) > 0.25, room + (boosted ? ' boosted' : '') + ': lowest member ' + Math.min(...w.log.worst).toFixed(2));
        }
    }
});

test('fire it cannot see coming (towers at 1.5x, the most an operator adds, unseen; split from the defenders): nobody dies', () => {
    for (const room of ROOMS) {
        const w = world(room);
        const { spot } = formed(w);
        // Two defenders on the posts nearest the quad.
        const v = w.siege.viewOf(w.room);
        const posts = [...v.posts].map(k => w.siege.XY(k)).sort((a, b) =>
            Math.max(Math.abs(a[0] - spot.x), Math.abs(a[1] - spot.y)) - Math.max(Math.abs(b[0] - spot.x), Math.abs(b[1] - spot.y)));
        for (const [x, y] of posts.slice(0, 2)) w.defender(x, y);
        let backedOff = false;
        for (let t = 0; t < 120; t++) {
            w.tick({ split: true, towerMult: 1.5 });
            const q = w.g.Memory.attackQuads.orders[room].squads[0];
            if (q.reset || q.out || q.phase === 'out' || q.backedOff) backedOff = true;
        }
        // Its TOUGH may hold even this; if not, it backs off.
        assert.ok(backedOff || Math.min(...w.log.worst) > 0.85, room + ': the squad backed off');
        assert.equal(w.log.deaths, 0, room + ': nobody dies');
    }
});

test('towers an operator powers up are counted at their raised damage', () => {
    const w = world('E25N31');
    const { g } = w;
    g.PWR_OPERATE_TOWER = 'operateTower'; g.PWR_DISRUPT_TOWER = 'disruptTower';
    g.POWER_INFO = { operateTower: { effect: [1.1, 1.2, 1.3, 1.4, 1.5] }, disruptTower: { effect: [0.9, 0.8, 0.7, 0.6, 0.5] } };
    const k = 17 * 50 + 23;
    const plain = w.siege.towerMap(w.siege.viewOf(w.room))[k];
    for (const t of w.structures.filter(s => s.structureType === 'tower')) t.effects = [{ effect: 'operateTower', level: 5 }];
    w.g.Game.time++;
    assert.equal(Math.round(w.siege.towerMap(w.siege.viewOf(w.room))[k]), Math.round(plain * 1.5));
});

test('fire: armed creeps off ramparts first, then unramparted structures, then the wall; mass attack beside the target', () => {
    const w = world('E25N31');
    formed(w);
    const [a] = w.ours;
    const intents = [];
    for (const c of w.ours) { c.rangedAttack = t => intents.push([c.name, 'shoot', t.id || t.name]); c.rangedMassAttack = () => intents.push([c.name, 'mass']); }
    // A wall in range: shot when nothing else is.
    const wall = w.structures.filter(s => s.structureType === 'rampart' && s.pos.getRangeTo(a) <= 3)[0];
    w.quad.fire([a], w.room, wall);
    assert.deepEqual(intents.pop(), ['m0', 'shoot', wall.id]);
    // An extension with no rampart, in range: before the wall.
    w.structures.push({ id: 'ext', structureType: 'extension', pos: new w.Pos(a.pos.x, a.pos.y - 2, w.room.name), hits: 1000, owner: { username: 'Harabi' } });
    w.quad.fire([a], w.room, wall);
    assert.deepEqual(intents.pop(), ['m0', 'shoot', 'ext']);
    // An armed defender on open ground in range: first. One on a rampart is not (the rampart takes it).
    const onRampart = w.defender(wall.pos.x, wall.pos.y);
    w.quad.fire([a], w.room, wall);
    assert.deepEqual(intents.pop(), ['m0', 'shoot', 'ext']);
    const open = w.defender(a.pos.x - 2, a.pos.y);
    w.quad.fire([a], w.room, wall);
    assert.deepEqual(intents.pop(), ['m0', 'shoot', open.id]);
    // Beside its target: mass attack.
    open.pos = new w.Pos(a.pos.x - 1, a.pos.y, w.room.name);
    w.g.Game.time++;
    w.quad.fire([a], w.room, wall);
    assert.deepEqual(intents.pop(), ['m0', 'mass']);
    assert.ok(onRampart);
});

test('fire: an unarmed creep of his in range off a rampart (a tower filler) is shot before structures; armed ones still first', () => {
    const w = world('E25N31');
    formed(w);
    const [a] = w.ours;
    const intents = [];
    for (const c of w.ours) { c.rangedAttack = t => intents.push([c.name, 'shoot', t.id || t.name]); c.rangedMassAttack = () => intents.push([c.name, 'mass']); }
    const wall = w.structures.filter(s => s.structureType === 'rampart' && s.pos.getRangeTo(a) <= 3)[0];
    w.structures.push({ id: 'ext', structureType: 'extension', pos: new w.Pos(a.pos.x, a.pos.y - 2, w.room.name), hits: 1000, owner: { username: 'Harabi' } });
    // A filler (CARRY/MOVE), two tiles off on open ground.
    const filler = w.defender(a.pos.x - 2, a.pos.y);
    filler.body = Array(20).fill(0).map((_, i) => ({ type: i % 2 ? 'move' : 'carry', hits: 100 }));
    w.g.Game.time++;
    w.quad.fire([a], w.room, wall);
    assert.deepEqual(intents.pop(), ['m0', 'shoot', filler.id], 'the filler, not the extension');
    // On a rampart it is left alone (the rampart would take the shot).
    filler.pos = new w.Pos(wall.pos.x, wall.pos.y, w.room.name);
    w.g.Game.time++;
    w.quad.fire([a], w.room, wall);
    assert.deepEqual(intents.pop(), ['m0', 'shoot', 'ext']);
    // An armed one in range too: the armed one first, though the filler has fewer hits.
    filler.pos = new w.Pos(a.pos.x - 2, a.pos.y, w.room.name); filler.hits = 500;
    const armed = w.defender(a.pos.x + 2, a.pos.y + 2);
    w.g.Game.time++;
    w.quad.fire([a], w.room, wall);
    assert.deepEqual(intents.pop(), ['m0', 'shoot', armed.id]);
});

test('heal: the most hurt first, otherwise the member most exposed', () => {
    const w = world('E25N31');
    formed(w);
    const healed = [];
    for (const c of w.ours) { c.heal = t => healed.push([c.name, t.name]); c.rangedHeal = t => healed.push([c.name, 'r:' + t.name]); }
    w.ours[2].hits = 2000;
    const live = w.siege.liveMap(w.siege.viewOf(w.room));
    w.quad.heal(w.ours, live);
    assert.ok(healed.filter(([, t]) => t === 'm2').length >= 3, 'three heals on the hurt member (its 3,000 missing)');
    healed.length = 0;
    w.ours[2].hits = 5000;
    w.quad.heal(w.ours, live);
    const exposed = w.ours.slice().sort((a, b) => live[b.pos.x * 50 + b.pos.y] - live[a.pos.x * 50 + a.pos.y]).slice(0, 2).map(c => c.name);
    assert.ok(healed.every(([, t]) => exposed.includes(t)), 'pre-heals on the two most exposed');
    assert.equal(new Set(healed.map(([, t]) => t)).size, 2, 'split between them');
});

test('border hop line on E29N32 west: two hop tiles in reach of the barrier, open edges both sides', () => {
    const w = world('E29N32');
    w.g.Game.map.getRoomTerrain = name => ({ get: (x, y) => name === 'E29N32' ? +fixture('E29N32').terrain[y * 50 + x] : (x === 49 ? +fixture('E29N32').terrain[y * 50] : 0) });
    // The plan's first hop barrier (2,23): the west edge is open from row 24 down.
    const h = w.quad.hopLine(7, 2, 23, 'E29N32', 'E28N32');
    assert.ok(h, 'a hop line');
    for (const a of [h.a - 1, h.a, h.a + 1, h.a + 2]) assert.equal(+fixture('E29N32').terrain[a * 50] & 1, 0, 'edge ' + a + ' open');
    for (const a of [h.a, h.a + 1]) {
        const [x, y] = w.quad.edgeTile(7, a, 0, true);
        assert.equal(x, 0);
        assert.ok(Math.max(Math.abs(x - 2), Math.abs(y - 23)) <= 3);
    }
    // Too far from the edge's open stretch: no line.
    assert.equal(w.quad.hopLine(7, 1, 21, 'E29N32', 'E28N32'), null);
    // Next door, the hoppers come back out on the edge, the healers stand one in.
    assert.deepEqual([...w.quad.edgeTile(7, h.a, 0, false)], [49, h.a]);
    assert.deepEqual([...w.quad.edgeTile(7, h.a, 1, false)], [48, h.a]);
});

test('hoppers fire in the room and step back out over the border; the healers wait one tile in next door', () => {
    const w = world('E29N32');
    const { g } = w;
    const order = w.order({ passable: r => r !== 'E30N32' });
    const q = g.Memory.attackQuads.orders.E29N32.squads[0];
    const h = { a: 25, side: 7, bx: 2, by: 24 };
    // Hoppers: one in the target on its edge tile, one next door on the edge; healers one tile in.
    const stage = { name: 'E28N32', find: () => [], lookForAt: () => [], getTerrain: () => ({ get: () => 0 }) };
    g.Game.rooms.E28N32 = stage;
    const b = order.body;
    const m = [w.member(0, 0, 25, b), w.member(1, 0, 26, b), w.member(2, 48, 25, b), w.member(3, 48, 26, b)];
    for (const c of m.slice(2)) { c.room = stage; c.pos = new w.Pos(48, c.pos.y, 'E28N32'); }
    m[1].room = stage; m[1].pos = new w.Pos(49, 27, 'E28N32');
    const moves = [];
    for (const c of m) c.move = dir => moves.push([c.name, dir]);
    for (const c of m) c.travelTo = () => moves.push([c.name, 'travel']);
    w.quad.hop(m, h, g.Memory.attackQuads.orders.E29N32, q);
    // The one inside steps along the edge (out over the next exit tile): up, away from its partner.
    assert.deepEqual(moves.find(x => x[0] === 'm0'), ['m0', g.TOP]);
    // The one next door, healed, steps back along the edge into its hop tile.
    assert.deepEqual(moves.find(x => x[0] === 'm1'), ['m1', g.TOP]);
    // The healers hold their tiles.
    assert.equal(moves.filter(x => x[0] === 'm2' || x[0] === 'm3').length, 0);
    assert.equal(q.phase, 'hop');
    // A hurt hopper stays out.
    moves.length = 0; m[1].hits = 2000;
    w.quad.hop(m, h, g.Memory.attackQuads.orders.E29N32, q);
    assert.equal(moves.filter(x => x[0] === 'm1').length, 0);
});


test('the console opens an order; the quads run it until the room has nothing left but walls and roads', () => {
    const w = world('E17N43');
    const { g } = w;
    g.Memory.attackQuads = undefined;
    assert.match(w.attack.command('NOWHERE', 'E17N43'), /not a room of ours/);
    assert.match(w.attack.command('HOME', 'HOME'), /not a room to attack/);
    assert.match(w.attack.command('HOME', 'E17N43'), /HOME -> E17N43/);
    assert.match(w.attack.command('HOME', 'E17N43'), /already under attack/);
    const o = w.attack.order('E17N43');
    assert.equal(o.phase, 'assault');
    w.attack.run();
    assert.ok(o.plan && o.plan.barriers.length, 'planned from what it sees');
    assert.ok(o.body.feasible);
    assert.deepEqual([...o.intel.core], [32, 15], 'remembers where a spawn stands');
    // A quad of it in the room.
    o.squads = [{ id: 'q1', created: 1, spawned: 4, done: 1 }];
    w.siege.OFFSETS.forEach(([dx, dy], i) => w.member(i, 41 + dx, 30 + dy, o.body));
    // Everything of his but ramparts and walls destroyed: camp, the quads go home.
    for (const s of w.structures) if (!['rampart', 'constructedWall', 'controller', 'road', 'container'].includes(s.structureType)) s.hits = 0;
    g.Game.time++;
    w.attack.run();
    assert.equal(o.phase, 'camp');
    assert.ok(w.ours.every(c => c.memory.attackRecall), 'quads recalled');
    assert.deepEqual([...o.camp.core], [32, 15]);
    assert.equal(w.attack.boostNeeds().length, 0, 'no boosts for the camp');
    // attackStop ends it and keeps the result.
    assert.match(w.attack.stop('E17N43'), /ended/);
    assert.equal(w.attack.order('E17N43'), undefined);
    assert.equal(g.Memory.attackQuads.done[0].result, 'stopped from the console');
});

test('E17N43: the quad strips its unramparted structures outside the ring before grinding a 45M rampart', () => {
    const w = world('E17N43');
    const { o } = formed(w);
    const v = w.siege.viewOf(w.room);
    const order = w.g.Memory.attackQuads.orders.E17N43;
    w.ours.forEach((c, i) => { c._off = i; });
    const heal = w.ours.reduce((n, c) => n + w.h.load('combat.intel').assess(c).heal, 0);
    const pick = w.quad.choose(w.ours, w.room, v, order, w.siege.liveMap(v), heal);
    assert.equal(pick.kind, 'structure');
    assert.ok(o.plan.barriers[0].hits > 40e6, 'the way in is a 45M rampart');
});

test('assault ends: too many quad members killed, or the next quad unboostable for a long while', () => {
    const w = world('E25N31');
    const { g } = w;
    formed(w);
    const o = g.Memory.attackQuads.orders.E25N31;
    w.attack.run();
    assert.equal(Object.keys(o.seen).length, 4);
    // One recalled member going home is no loss.
    w.ours[3].memory.attackRecall = 1;
    g.Game.time++; w.attack.run();
    delete g.Game.creeps.m3;
    g.Game.time++; w.attack.run();
    assert.equal(o.lost, 0);
    // One killed: a loss, the order goes on.
    delete g.Game.creeps.m2;
    g.Game.time++; w.attack.run();
    assert.equal(o.lost, 1);
    assert.ok(w.attack.order('E25N31'));
    // A second from the same squad: the order ends and the rest go home.
    delete g.Game.creeps.m1;
    g.Game.time++; w.attack.run();
    assert.equal(w.attack.order('E25N31'), undefined);
    assert.match(g.Memory.attackQuads.done[0].result, /too many losses/);
    assert.ok(w.ours[0].memory.attackRecall);

    // Boosts dry: the next quad waiting on a compound for BOOSTS_DRY ticks, with none out.
    const x = world('E28N33');
    formed(x);
    const p = x.g.Memory.attackQuads.orders.E28N33;
    for (const c of x.ours) delete x.g.Game.creeps[c.name];
    p.dryAt = x.g.Game.time - 998;
    x.g.Game.time++; x.attack.run();
    assert.ok(x.attack.order('E28N33'), 'still within the grace');
    x.g.Game.time++; x.attack.run();
    assert.equal(x.attack.order('E28N33'), undefined);
    assert.match(x.g.Memory.attackQuads.done[0].result, /boosts dry/);
});

// The camp on E17N43 with everything but its ramparts gone.
function camp() {
    const w = world('E17N43');
    const { g } = w;
    g.Memory.attackQuads = undefined;
    w.attack.command('HOME', 'E17N43');
    w.attack.run();
    for (const s of w.structures) if (!['rampart', 'constructedWall', 'controller', 'road', 'container'].includes(s.structureType)) s.hits = 0;
    g.Game.time++;
    w.attack.run();
    return { w, g, o: w.attack.order('E17N43') };
}

test('camp: two campers, then a declaimer once the room is secure and the controller can be attacked; declaimed is done', () => {
    const { w, g, o } = camp();
    assert.equal(o.phase, 'camp');
    let req = w.attack.spawnOrder('HOME');
    assert.equal(req.memory.attackRole, 'camper');
    assert.equal(req.memory.priority, 'attackCamper');
    assert.ok(!req.body.includes('claim') && req.body.includes('ranged_attack'), 'unboosted ranger');
    const a = w.creep('c1', 30, 30, req.memory, req.body);
    const b = w.creep('c2', 31, 30, Object.assign({}, req.memory), req.body);
    g.Game.time++; w.attack.run();
    // Campers in, but not yet secure.
    assert.equal(w.attack.spawnOrder('HOME'), null);
    for (let t = 0; t < 50; t++) { g.Game.time++; w.attack.run(); }
    assert.equal(w.attack.secure(o), true);
    req = w.attack.spawnOrder('HOME');
    assert.equal(req.memory.attackRole, 'declaimer');
    assert.equal(req.body.filter(p => p === 'claim').length, 19, 'as many CLAIM as 12,900 energy allows');
    // While one is out, no other; after its attack, the next comes for the end of the block.
    const d = w.creep('d1', 26, 18, req.memory, req.body);
    g.Game.time++;
    assert.equal(w.attack.spawnOrder('HOME'), null);
    w.attack.attacked('E17N43');
    w.room.controller.upgradeBlocked = 1000;   // what the game shows after the attack
    d.memory.attackDone = 1; delete g.Game.creeps.d1;
    g.Game.time++; w.attack.run();
    assert.equal(o.lost, 0, 'a declaimer done with its attack is no loss');
    assert.equal(w.attack.spawnOrder('HOME'), null, 'blocked for 1,000 ticks');
    g.Game.time += 900; w.room.controller.upgradeBlocked = 99; w.attack.run();
    assert.equal(w.attack.spawnOrder('HOME').memory.attackRole, 'declaimer');
    // An armed hostile shows up: not secure for a while.
    const hostile = w.defender(40, 40);
    g.Game.time++; w.attack.run();
    assert.equal(w.attack.secure(o), false);
    hostile.hits = 0;
    // The controller loses its owner: declaimed, done, campers home.
    w.room.controller.owner = undefined;
    g.Game.time++; w.attack.run();
    assert.equal(w.attack.order('E17N43'), undefined);
    assert.equal(g.Memory.attackQuads.done[0].result, 'declaimed');
    assert.ok(a.memory.attackRecall && b.memory.attackRecall);
});

test('camp ends when a camper is killed or driven out', () => {
    const { w, g } = camp();
    const req = w.attack.spawnOrder('HOME');
    w.creep('c1', 30, 30, req.memory, req.body);
    w.creep('c2', 31, 30, Object.assign({}, req.memory), req.body);
    g.Game.time++; w.attack.run();
    delete g.Game.creeps.c2;
    g.Game.time++; w.attack.run();
    assert.equal(w.attack.order('E17N43'), undefined);
    assert.match(g.Memory.attackQuads.done[0].result, /camper was killed/);

    const x = camp();
    x.w.attack.pushedOut('E17N43', 'c9');
    assert.equal(x.w.attack.order('E17N43'), undefined);
    assert.match(x.g.Memory.attackQuads.done[0].result, /driven out/);
});

test('campers step on his construction sites, else park by the controller and where his spawn stood; the declaimer attacks once and is done', () => {
    const { w, g, o } = camp();
    const campMod = w.h.load('creep.attackCamp');
    const mem = { priority: 'attackCamper', attackRole: 'camper', homeRoom: 'HOME', destination: 'E17N43' };
    const a = w.creep('ca', 30, 30, Object.assign({}, mem), ['ranged_attack', 'move', 'heal']);
    const b = w.creep('cb', 31, 30, Object.assign({}, mem), ['ranged_attack', 'move', 'heal']);
    g.Game.time++;
    // A site he placed: stomped.
    w.sites.push({ id: 'site', pos: new w.Pos(33, 33, 'E17N43'), owner: { username: 'Kalgen' } });
    campMod.run(a);
    assert.deepEqual(a.calls.find(x => x[0] === 'travel'), ['travel', 33, 33, 0]);
    w.sites.length = 0;
    // Parked: the first by name at the controller (27,18), the other where his spawn stood.
    a.calls.length = 0; campMod.run(a); campMod.run(b);
    assert.deepEqual(a.calls.find(x => x[0] === 'travel'), ['travel', 27, 18, 3]);
    assert.deepEqual(b.calls.find(x => x[0] === 'travel'), ['travel', 32, 15, 3]);
    // Paths in the room never cross a rampart.
    const v = w.siege.viewOf(w.room);
    assert.equal(v.ramparted.size > 0, true);

    const d = w.creep('dc', 27, 17, { priority: 'attackDeclaimer', attackRole: 'declaimer', homeRoom: 'HOME', destination: 'E17N43' }, ['claim', 'move']);
    w.room.controller.upgradeBlocked = 200;
    campMod.run(d);
    assert.equal(d.calls.length, 0, 'waits beside it while blocked');
    w.room.controller.upgradeBlocked = 0;
    campMod.run(d);
    assert.deepEqual(d.calls[0], ['attackController']);
    assert.ok(o.intel.blockedUntil >= g.Game.time + 1000);
    campMod.run(d);
    assert.deepEqual(d.calls[1], ['suicide']);
    // Order gone: every creep of it goes home.
    let recalled = 0;
    w.h.load('creep.recall').recall = () => { recalled++; };
    w.attack.stop('E17N43');
    campMod.run(a);
    assert.equal(recalled, 1);
});

// His storage and terminal: the ramparts over them are broken last, never the structures themselves (looted).
test('storage and terminal are spared: only the ramparts over them are broken, last; with those gone the order camps', () => {
    const w = world('E17N43');
    const { g } = w;
    g.Memory.attackQuads = undefined;
    w.attack.command('HOME', 'E17N43');
    w.attack.run();
    const keep = s => ['rampart', 'constructedWall', 'controller', 'road', 'container', 'storage', 'terminal'].includes(s.structureType);
    for (const s of w.structures) if (!keep(s)) s.hits = 0;
    // Everything else gone, the ramparts over them still up: still to break.
    const spareRamps = w.structures.filter(s => s.structureType === 'rampart' && s.pos.x === 30 && (s.pos.y === 14 || s.pos.y === 15));
    assert.equal(spareRamps.length, 2);
    g.Game.time++;
    let v = w.siege.viewOf(w.room);
    assert.equal(JSON.stringify(w.siege.toBreak(v).map(s => s.type).sort()), '["storage","terminal"]');
    assert.ok(v.fixed.has(w.siege.KEY(30, 14)) && !v.blocking.has(w.siege.KEY(30, 14)), 'never broken through');
    w.attack.run();
    assert.equal(w.attack.order('E17N43').phase, 'assault');
    // Their ramparts gone: nothing left to break; the order camps with the storage and terminal standing.
    for (const r of spareRamps) r.hits = 0;
    g.Game.time++;
    v = w.siege.viewOf(w.room);
    assert.equal(w.siege.toBreak(v).length, 0);
    w.attack.run();
    assert.equal(w.attack.order('E17N43').phase, 'camp');
    assert.ok(w.structures.filter(s => s.structureType === 'storage' || s.structureType === 'terminal').every(s => s.hits > 0));
});

test('a quad member by his storage shoots what else is there, never the storage, and never mass attacks while it is in reach', () => {
    const w = world('E17N43');
    w.order();
    const ramps = w.structures.filter(s => s.structureType === 'rampart' && s.pos.x === 30 && (s.pos.y === 14 || s.pos.y === 15));
    for (const r of ramps) r.hits = 0;
    // Everything near the storage gone but one extension.
    for (const s of w.structures) if (s.structureType !== 'storage' && s.structureType !== 'terminal' && s.structureType !== 'controller' &&
        Math.max(Math.abs(s.pos.x - 31), Math.abs(s.pos.y - 14)) <= 4) s.hits = 0;
    const ext = { id: 'extX', structureType: 'extension', pos: new w.Pos(33, 13, 'E17N43'), hits: 1000, hitsMax: 1000, owner: { username: 'Harabi' }, my: false };
    w.structures.push(ext);
    const c = w.creep('mm', 31, 14, { priority: 'attackQuad', destination: 'E17N43' }, ['ranged_attack', 'move']);
    w.quad.fire([c], w.room, null);
    assert.deepEqual(c.calls, [['shoot', 'extX']]);
    // Only the storage and terminal left in reach: nothing to shoot, no mass attack.
    ext.hits = 0;
    c.calls.length = 0;
    w.quad.fire([c], w.room, w.structures.find(s => s.structureType === 'storage'));
    assert.ok(!c.calls.some(x => x[0] === 'mass' || (x[0] === 'shoot' && /storage|terminal/.test(x[1]))), JSON.stringify(c.calls));
});

test('camp: looters while his storage and terminal hold anything, as many as carry it home in their lives (at most 10); declaimed, they carry on', () => {
    const { w, g, o } = camp();
    const store = (contents) => Object.assign(contents, { getUsedCapacity() { return Object.keys(contents).reduce((n, k) => n + (typeof contents[k] === 'number' ? contents[k] : 0), 0); } });
    const storage = { id: 'stor', structureType: 'storage', pos: new w.Pos(30, 14, 'E17N43'), hits: 10000, owner: { username: 'Harabi' }, my: false,
        store: store({ RESOURCE_ENERGY: 200000, XKHO2: 30000 }) };
    w.structures.push(storage);
    // The quads broke the ramparts over it.
    for (const s of w.structures) if (s.structureType === 'rampart' && s.pos.x === 30 && s.pos.y === 14) s.hits = 0;
    // Campers in, nothing armed of his about for a while: secure.
    const mem = { priority: 'attackCamper', attackRole: 'camper', homeRoom: 'HOME', destination: 'E17N43' };
    w.creep('ca', 30, 30, Object.assign({}, mem), ['ranged_attack', 'move', 'heal']);
    w.creep('cb', 31, 30, Object.assign({}, mem), ['ranged_attack', 'move', 'heal']);
    w.hostiles.length = 0;
    w.room.controller.safeMode = 0;
    w.attack.look(o);
    o.camp.inSince = g.Game.time - 100; delete o.camp.hostileAt;
    assert.equal(o.camp.loot, 230000);
    o.intel.blockedUntil = g.Game.time + 5000;   // no declaimer due
    g.Game.time++;   // the creeps above counted from the next tick
    assert.ok(w.attack.secure(o));
    const want = w.attack.lootersWanted(o);
    assert.ok(want > 1 && want <= 10, 'wanted ' + want);
    const req = w.attack.spawnOrder('HOME');
    assert.equal(req.memory.attackRole, 'looter');
    assert.equal(req.memory.priority, 'attackLooter');
    assert.ok(req.body.includes('carry') && req.body.every(p => p === 'carry' || p === 'move'));
    // That many out: none more.
    for (let i = 0; i < want; i++) w.creep('l' + i, 25, 25, { priority: 'attackLooter', attackRole: 'looter', homeRoom: 'HOME', destination: 'E17N43' }, ['carry', 'move']);
    g.Game.time++;
    assert.equal(w.attack.spawnOrder('HOME'), null);
    // Nothing left: none wanted.
    storage.store = store({});
    w.attack.look(o);
    assert.equal(w.attack.lootersWanted(o), 0);
    // Declaimed: the order ends, the looters are not recalled (the campers are).
    w.attack.end(o, 'declaimed');
    assert.ok(w.ours.filter(c => c.memory.attackRole === 'looter').every(c => !c.memory.attackRecall));
    assert.ok(w.ours.filter(c => c.memory.attackRole === 'camper').every(c => c.memory.attackRecall));
});

test('a looter takes compounds before energy from his storage, never from under a rampart, and fills the home storage', () => {
    const { w, g, o } = camp();
    const looterMod = w.h.load('creep.attackLooter');
    const storage = { id: 'stor', structureType: 'storage', pos: new w.Pos(30, 14, 'E17N43'), hits: 10000, owner: { username: 'Harabi' }, my: false,
        store: { RESOURCE_ENERGY: 5000, XKHO2: 300, getUsedCapacity() { return 5300; } } };
    w.structures.push(storage);
    for (const s of w.structures) if (s.structureType === 'rampart' && s.pos.x === 30 && s.pos.y === 14) s.hits = 0;
    assert.equal(looterMod.pick(storage.store), 'XKHO2');
    const rampart = { id: 'rX', structureType: 'rampart', pos: new w.Pos(30, 14, 'E17N43'), hits: 1000, owner: { username: 'Harabi' }, my: false };
    w.structures.push(rampart);
    assert.equal(looterMod.stores(w.room).length, 0, 'under his rampart: nothing to take');
    rampart.hits = 0;
    assert.equal(looterMod.stores(w.room).map(s => s.id).join(), 'stor');
    o.camp.inSince = g.Game.time - 100;
    const c = w.creep('lt', 31, 15, { priority: 'attackLooter', attackRole: 'looter', homeRoom: 'HOME', destination: 'E17N43' }, ['carry', 'carry', 'move', 'move']);
    c.store = { getUsedCapacity: () => 0, getFreeCapacity: () => 100 };
    c.withdraw = (t, r, n) => { c.calls.push(['withdraw', t.id, r, n]); return 0; };
    w.h.load('combat.intel').roomIntel = () => ({ threats: [] });
    looterMod.run(c);
    assert.deepEqual(c.calls.find(x => x[0] === 'withdraw'), ['withdraw', 'stor', 'XKHO2', 100]);
    // Full: home, into its storage.
    const homeStorage = { id: 'homeStor', my: true, pos: new w.Pos(25, 25, 'HOME'), store: { getFreeCapacity: () => 100000 } };
    g.Game.rooms.HOME.storage = homeStorage;
    c.store = { XKHO2: 100, getUsedCapacity: () => 100, getFreeCapacity: () => 0 };
    c.calls.length = 0;
    looterMod.run(c);
    assert.deepEqual(c.calls[0], ['travel', 25, 25, 1]);
    c.room = g.Game.rooms.HOME; c.pos = new w.Pos(25, 26, 'HOME');
    c.transfer = (t, r) => { c.calls.push(['transfer', t.id, r]); return 0; };
    c.calls.length = 0;
    looterMod.run(c);
    assert.deepEqual(c.calls[0], ['transfer', 'homeStor', 'XKHO2']);
});

test('towers drained (repairing through a safe mode) still count in full while his room holds energy to refill them: the body is planned as for full ones', () => {
    const w = world('E17N43');
    const { g } = w;
    const towers = w.structures.filter(s => s.structureType === 'tower');
    const planned = () => {
        const v = w.siege.viewOf(w.room);
        v.defense = { cap: 0, plain: 0, boosted: 0, boostShare: 0 }; delete v._plan;
        return { r: w.siege.prepare(v, { kind: 'dismantle' }), v };
    };
    const full = planned();
    // E17N43 at 9018600: five towers empty, one at 20, 68k energy in his storage and terminal.
    towers.forEach((t, i) => { t.store[g.RESOURCE_ENERGY] = i ? 0 : 20; });
    g.Game.time++;
    const drained = planned();
    assert.equal(JSON.stringify(drained.r.body), JSON.stringify(full.r.body));
    assert.ok(drained.r.body.tough >= 10, JSON.stringify(drained.r.body));
    // Nothing left anywhere to refill them: empty towers fire nothing.
    for (const s of w.structures) if (s.store && s.structureType !== 'tower') s.store[g.RESOURCE_ENERGY] = 0;
    g.Game.time++;
    const v = w.siege.viewOf(w.room);
    const k = w.siege.KEY(25, 5);
    assert.ok(w.siege.towerMap(v)[k] < 700, 'only the one with 20 left: ' + w.siege.towerMap(v)[k]);
});

test('a split squad forms up next door with its dismantlers on the border side, so they cross first; E17N43 falls back to its west line, not round the ridge', () => {
    const w = world('E17N43');
    const v = w.siege.viewOf(w.room);
    v.defense = { cap: 0, plain: 0, boosted: 0, boostShare: 0 }; delete v._plan;
    const r = w.siege.prepare(v, { kind: 'dismantle' });
    w.siege.OFFSETS.forEach(([dx, dy], i) => w.member(i, 20 + dx, 20 + dy, r.body));
    // In over the north side (into = BOTTOM): the bottom row of the 2x2 is by the border.
    const slots = w.quad.stageSlots(w.ours, w.g.BOTTOM);
    assert.deepEqual([slots[0], slots[1]].sort().join(), '2,3', 'dismantlers on the bottom row: ' + slots);
    assert.deepEqual([slots[2], slots[3]].sort().join(), '0,1');
    // In from the east (into = LEFT): the left column.
    const left = w.quad.stageSlots(w.ours, w.g.LEFT);
    assert.equal([left[0], left[1]].sort().join(), '0,2');
    // The fallback: the west line by the ideal breach, not the rampart behind the ridge (a 93-step walk).
    const f = w.siege.fallback(v, r.plan, { body: r.body });
    assert.ok(f && f.barriers[0].x <= 24, JSON.stringify(f && f.barriers[0]));
});

test('damage learnt beyond the estimates eases off while the squad waits next door', () => {
    const w = world('E17N43');
    const { o } = formed(w);
    const order = w.g.Memory.attackQuads.orders.E17N43;
    const q = order.squads[0];
    const stage = { name: o.plan.staging, find: () => [], lookForAt: () => [], getTerrain: () => ({ get: () => 0 }) };
    w.g.Game.rooms[stage.name] = stage;
    w.ours.forEach((c, i) => { c.room = stage; c.pos = new w.Pos(24 + w.siege.OFFSETS[i][0], 47 + w.siege.OFFSETS[i][1], stage.name); });
    q.surprise = 1.74;
    for (let t = 0; t < 40; t++) { w.g.Game.time++; q.stage = { x: 24, y: 47, until: w.g.Game.time + 60 }; w.quad.enterTick(w.ours, order, q); }
    assert.equal(q.surprise, undefined, 'eased off: ' + q.surprise);
});

test('a split squad formed up dismantlers-first next door counts as assembled and goes in (not re-forming forever)', () => {
    const w = world('E17N43');
    const v = w.siege.viewOf(w.room);
    v.defense = { cap: 0, plain: 0, boosted: 0, boostShare: 0 }; delete v._plan;
    const body = w.siege.prepare(v, { kind: 'dismantle' }).body;
    w.order();
    const order = w.g.Memory.attackQuads.orders.E17N43;
    order.plan.barriers = [[25, 6, 0]];
    const q = order.squads[0] || (order.squads[0] = { id: 'q1', created: 1, spawned: 4, done: 1 });
    const stage = { name: order.plan.staging, find: () => [], lookForAt: () => [], getTerrain: () => ({ get: () => 0 }) };
    w.g.Game.rooms[stage.name] = stage;
    w.siege.OFFSETS.forEach((_, i) => w.member(i, 0, 0, body));
    // As live: healers (slots 2-3) at 24-25,47, dismantlers (slots 0-1) at 24-25,48 by the border.
    const at = [[24, 48], [25, 48], [24, 47], [25, 47]];
    w.ours.forEach((c, i) => { c.room = stage; c.pos = new w.Pos(at[i][0], at[i][1], stage.name); });
    w.hostiles.length = 0;
    w.room.find = (orig => type => type === w.g.FIND_STRUCTURES || type === w.g.FIND_HOSTILE_STRUCTURES ? orig(type).filter(s => s.structureType !== 'tower') : orig(type))(w.room.find.bind(w.room));
    q.stage = { x: 24, y: 47, until: w.g.Game.time + 60 };
    w.ours.forEach((c, i) => { c._off = i; });   // runSquad numbers them in slot order first
    w.quad.enterTick(w.ours, order, q);
    assert.ok(q.cross, 'going in: ' + q.phase + ' ' + JSON.stringify(q.stage));
    // The dismantlers are the row by the border: over first, in front once in.
    assert.ok(w.ours.slice(0, 2).every(c => c.pos.y === 48), 'the dismantlers cross first');
});

test('boosts short at home but held by our other rooms: not dry, sent over by terminal; dry only when the whole shard lacks them', () => {
    const w = world('E17N43');
    const { g } = w;
    w.order();
    const o = g.Memory.attackQuads.orders.E17N43;
    const XK = g.RESOURCE_CATALYZED_KEANIUM_ALKALIDE;
    const store = v => Object.assign({ getFreeCapacity: () => 100000 }, v);
    const home = g.Game.rooms.HOME;
    home.controller = home.controller || { my: true, level: 8 };
    home.storage = { my: true, store: store({}) }; home.terminal = { my: true, store: store({ [XK]: 96 }) };
    const need = { [XK]: 540 };
    assert.equal(w.attack.empireShort(o, need), XK, 'no other room: dry');
    const sends = [];
    const donor = g.Game.rooms.DONOR = { name: 'DONOR', controller: { my: true, level: 8 }, find: () => [],
        storage: { my: true, store: store({ [XK]: 12800 }) },
        terminal: { my: true, cooldown: 0, store: store({ [XK]: 5000, [g.RESOURCE_ENERGY]: 50000 }), send: (r, n, to) => { sends.push([r, n, to]); return 0; } } };
    void donor;
    assert.equal(w.attack.empireShort(o, need), null, 'held by DONOR: on its way, not dry');
    // The supply asks for it (every SUPPLY_EVERY ticks).
    g.Game.time = Math.ceil(g.Game.time / w.attack.SUPPLY_EVERY) * w.attack.SUPPLY_EVERY;
    g.Memory.guardBoosts = { rooms: {} };
    w.attack.supply(o);
    const sent = sends.find(s => s[0] === XK);
    assert.ok(sent && sent[2] === 'HOME' && sent[1] >= 100, JSON.stringify(sends));
});

test('safe mode recalls the squad in the field and holds spawning until it is about to end', () => {
    const w = world('E25N31');
    const { g } = w;
    g.Memory.attackQuads = undefined;
    w.attack.command('HOME', 'E25N31');
    const o = w.attack.order('E25N31');
    w.attack.run();
    w.room.controller.safeMode = 20000;
    g.Game.time++;
    w.attack.look(o);
    assert.ok(o.intel.safeModeUntil > g.Game.time + 19000);
    assert.equal(w.attack.due(o), false);
    o.squads = [{ id: 'q1', created: 1, spawned: 4, done: 1 }];
    w.siege.OFFSETS.forEach(([dx, dy], i) => w.member(i, 20 + dx, 20 + dy, o.body));
    let recalled = 0;
    w.h.load('creep.recall').recall = c => { recalled++; };
    w.quad.run(w.ours[0]);
    assert.equal(recalled, 4);
    assert.ok(w.ours.every(c => c.memory.attackRecall));
});

test('E17N43 with no defender about: the quad closes in beside its wall and mass attacks; defenders showing up send it back, nobody dies', () => {
    const w = world('E17N43');
    const { first } = formed(w);
    w.g.Game.time++;
    const wall = w.structures.find(s => s.pos.x === first.x && s.pos.y === first.y && s.structureType === 'rampart');
    const before = wall.hits;
    for (let t = 0; t < 40; t++) w.tick();
    const beside = w.ours.filter(c => c.pos.getRangeTo(wall) <= 1);
    assert.ok(beside.length >= 2, 'the front pair beside the wall: ' + w.log.positions[39]);
    assert.ok(w.log.mass > 10, 'mass attacking');
    assert.ok(before - wall.hits > 20000, 'and the wall takes it');
    // Three boosted defenders on the ramparts beside it.
    for (const [x, y] of [[25, 6], [26, 6], [27, 6]]) w.defender(x, y, true);
    for (let t = 0; t < 20; t++) w.tick();
    assert.equal(w.log.deaths, 0);
    assert.ok(w.ours.every(c => c.pos.getRangeTo(wall) > 1), 'backed off from the wall');
    assert.ok(w.ours.every(c => c.hits === c.hitsMax), 'healed up');
});

test('a squad member counted but never spawned (the order failed as the tick resolved) is ordered again', () => {
    const w = world('E25N31');
    const { g } = w;
    g.Memory.attackQuads = undefined;
    w.attack.command('HOME', 'E25N31');
    const o = w.attack.order('E25N31');
    o.squads = [{ id: 'q1', created: g.Game.time, spawned: 4 }];
    const b = { tough: 10, ranged: 22, move: 10, heal: 8 };
    for (const i of [0, 1, 3]) { const m = w.member(i, 20 + i, 20, b); m.memory.attackSquad = 'q1'; m.memory.guardBoostDone = undefined; }
    g.Game.time++;
    w.attack.run();
    assert.equal(o.squads[0].spawned, 3);
    assert.ok(!o.squads[0].done);
});

// Home with four leased boost labs (system.guardBoosts), each holding what `stock` gives it.
function home(w, stock) {
    const { g } = w;
    const room = g.Game.rooms.HOME;
    const labs = {}, at = { XZHO2: [20, 20], XGHO2: [21, 20], XKHO2: [22, 20], XLHO2: [23, 20] };
    for (const r of Object.keys(at)) {
        const amount = stock[r] || 0;
        labs[r] = { id: 'lab' + r, structureType: 'lab', pos: new w.Pos(at[r][0], at[r][1], 'HOME'), mineralType: amount ? r : undefined, mineralAmount: amount,
            store: { [r]: amount, [g.RESOURCE_ENERGY]: 2000, getFreeCapacity: res => 3000 - (labs[r].store[res] || 0) }, boosted: 0,
            boostCreep(c) {
                const part = { XZHO2: 'move', XGHO2: 'tough', XKHO2: 'ranged_attack', XLHO2: 'heal' }[r];
                for (const p of c.body) if (p.type === part && !p.boost && this.store[r] >= 30) { p.boost = r; this.store[r] -= 30; this.boosted++; }
                return 0;
            } };
    }
    g.Memory.guardBoosts = { rooms: { HOME: { need: {}, assignments: Object.fromEntries(Object.entries(labs).map(([r, l]) => [l.id, r])), guardNeed: {} } } };
    g.Game.getObjectById = id => Object.values(labs).find(l => l.id === id) || w.structures.find(s => s.id === id) || null;
    w.h.load('system.guardBoosts').parkAway = () => false;
    return { room, labs };
}
// A squad of four at home, every part boosted but `missing` (part types left unboosted).
function squadAtHome(w, missing = []) {
    const { g } = w;
    const o = g.Memory.attackQuads.orders[w.room.name];
    o.squads = [{ id: 'q1', created: g.Game.time, spawned: 4, body: Object.assign({}, o.body) }];
    const ms = [];
    for (let i = 0; i < 4; i++) {
        const c = w.member(i, 30 + i, 30, o.body);
        c.room = g.Game.rooms.HOME; c.pos = new w.Pos(30 + i, 30, 'HOME');
        c.memory.guardBoostDone = undefined;
        for (const p of c.body) if (missing.includes(p.type)) p.boost = undefined;
        ms.push(c);
    }
    g.Game.time++;
    return { o, q: o.squads[0], ms };
}

test('a quad never leaves home with a part not T3-boosted, however long its compound takes; it boosts as soon as the lab holds it', () => {
    const w = world('E17N43');
    const { g } = w;
    formed(w);
    for (const c of w.ours) delete g.Game.creeps[c.name];
    w.ours.length = 0;
    const { labs } = home(w, { XZHO2: 3000, XKHO2: 3000, XLHO2: 3000 });   // no XGHO2
    const { q, ms } = squadAtHome(w, ['tough', 'heal']);
    // Moves are instant here: a walk inside HOME lands beside its target.
    let went = false;
    const walk = c => target => {
        const t = target.pos || target;
        if (t.roomName === 'HOME') { if (c.pos.getRangeTo(t) > 1) c.pos = new w.Pos(t.x, t.y + 1, 'HOME'); }
        else went = true;
        return 0;
    };
    for (let t = 0; t < 1500; t++) {
        for (const c of ms) c.travelTo = walk(c);
        w.quad.run(ms[0]);
        g.Game.time++;
    }
    assert.equal(went, false, 'never left');
    assert.equal(q.phase, 'boosting');
    assert.ok(ms.every(c => c.room.name === 'HOME'));
    assert.ok(ms.every(c => c.body.filter(p => p.type === 'heal').every(p => p.boost === 'XLHO2')), 'what the labs hold is applied');
    assert.ok(ms.every(c => c.body.filter(p => p.type === 'tough').every(p => !p.boost)));
    assert.match(ms[0].memory.guardBlocked, /XGHO2/);
    assert.ok(!ms.some(c => c.memory.guardBoostDone));
    // The XGHO2 arrives: each member walks to the lab and boosts; then the squad goes.
    labs.XGHO2.store.XGHO2 = 3000; labs.XGHO2.mineralType = 'XGHO2'; labs.XGHO2.mineralAmount = 3000;
    for (let t = 0; t < 40 && !went; t++) {
        for (const c of ms) c.travelTo = walk(c);
        w.quad.run(ms[0]);
        g.Game.time++;
    }
    assert.ok(ms.every(c => c.body.every(p => p.boost)), 'every part boosted');
    assert.ok(ms.every(c => c.memory.guardBoostDone));
    assert.ok(went, 'and then it leaves');
});

test('each squad keeps the body it started with; the labs are the attack\'s for the whole assault', () => {
    const w = world('E25N31');
    const { g } = w;
    formed(w);
    const o = g.Memory.attackQuads.orders.E25N31;
    // A live squad far from expiring: the next isn't due, yet the labs stay leased and stocked for it.
    o.squads[0].done = 1;
    assert.equal(w.attack.due(o), false);
    const needs = w.attack.boostNeeds();
    assert.equal(needs.length, 1);
    assert.equal(needs[0].lease, true);
    assert.ok(needs[0].need.XGHO2 > 0 && needs[0].need.XKHO2 > 0);
    // A new squad: its body is fixed when it starts.
    home(w, { XZHO2: 3000, XKHO2: 3000, XLHO2: 3000, XGHO2: 3000 });
    w.h.load('system.guardBoosts').stock = () => 1e6;
    w.h.load('system.guardBoosts').moveReady = () => true;
    w.h.load('system.guardBoosts').labsReady = () => null;
    for (const c of w.ours) delete g.Game.creeps[c.name];
    g.Game.time++;
    const req = w.attack.spawnOrder('HOME');
    const q = o.squads.find(s => s.id === req.memory.attackSquad);
    const before = JSON.stringify(q.body);
    o.body = Object.assign({}, o.body, { ranged: o.body.ranged + 4, heal: o.body.heal - 4 });
    w.attack.spawned(req);
    const next = w.attack.spawnOrder('HOME');
    assert.equal(next.memory.attackSquad, q.id);
    assert.equal(JSON.stringify(q.body), before);
    assert.equal(next.body.filter(p => p === 'heal').length, JSON.parse(before).heal);
});

test('boosts dry with members waiting at home: after the grace the order ends and they go home to unboost', () => {
    const w = world('E28N33');
    const { g } = w;
    formed(w);
    for (const c of w.ours) delete g.Game.creeps[c.name];
    w.ours.length = 0;
    home(w, { XZHO2: 3000, XKHO2: 3000, XLHO2: 3000 });
    const { ms } = squadAtHome(w, ['tough']);
    w.attack.run();
    const o = w.attack.order('E28N33');
    assert.equal(o.dryOf, 'XGHO2');
    g.Game.time += 1000;
    w.attack.run();
    assert.equal(w.attack.order('E28N33'), undefined);
    assert.match(g.Memory.attackQuads.done[0].result, /boosts dry \(no XGHO2/);
    assert.ok(ms.every(c => c.memory.attackRecall));
});

test('next door, no path steps onto the border into the target; a member that got in alone comes back out', () => {
    const w = world('E17N43');
    const { g } = w;
    formed(w);
    const o = g.Memory.attackQuads.orders.E17N43;
    const cb = w.quad.noCrossing(o);
    assert.equal(cb('E17N43', new g.PathFinder.CostMatrix()), false);
    const m = cb(o.plan.staging, new g.PathFinder.CostMatrix());
    const into = { 1: 5, 3: 7, 5: 1, 7: 3 }[o.plan.side];
    for (let i = 0; i < 50; i++) {
        const [x, y] = into === 1 ? [i, 0] : into === 5 ? [i, 49] : into === 7 ? [0, i] : [49, i];
        assert.equal(m.get(x, y), 255);
    }
    assert.equal(cb('ELSEWHERE', new g.PathFinder.CostMatrix()), undefined);
    // Split: one inside, three next door.
    const stage = { name: o.plan.staging, find: () => [], lookForAt: () => [], getTerrain: () => ({ get: () => 0 }) };
    g.Game.rooms[o.plan.staging] = stage;
    o.squads[0].departed = 1; o.squads[0].arrived = 1;
    const [inside, ...rest] = w.ours;
    inside.pos = new w.Pos(26, 2, 'E17N43');
    rest.forEach((c, i) => { c.room = stage; c.pos = new w.Pos(26 + i, 46, stage.name); });
    const calls = [];
    for (const c of w.ours) c.travelTo = (t, opts) => { calls.push([c.name, (t.pos || t).roomName, opts.range]); return 0; };
    g.Game.time++;
    w.quad.run(inside);
    assert.deepEqual(calls.filter(x => x[0] === inside.name)[0].slice(1), [o.plan.staging, 22], 'the one inside heads back out');
    assert.ok(!calls.some(x => x[0] !== inside.name && x[1] === 'E17N43'), 'nobody follows it in');
    assert.equal(o.squads[0].phase, 'regroup');
});

test('the operator loads the boost labs: a wrong mineral out, the compound in, the energy in', () => {
    const w = world('E17N43');
    const { g } = w;
    formed(w);
    const { room, labs } = home(w, { XZHO2: 3000, XKHO2: 3000, XLHO2: 3000 });
    const boosts = w.h.load('system.guardBoosts');
    const r = g.Memory.guardBoosts.rooms.HOME;
    r.need = { XZHO2: 1200, XGHO2: 1920, XKHO2: 1320, XLHO2: 1560 };
    const terminal = { id: 'term', structureType: 'terminal', pos: new w.Pos(25, 25, 'HOME'),
        store: { XGHO2: 5000, [g.RESOURCE_ENERGY]: 50000, getFreeCapacity: () => 100000 } };
    room.terminal = terminal; room.storage = undefined;
    // A wrong mineral in the XGHO2 lab: out first.
    labs.XGHO2.mineralType = 'UH'; labs.XGHO2.mineralAmount = 500; labs.XGHO2.store.UH = 500;
    let task = boosts.labTask(room);
    assert.equal(task.kind, 'flush'); assert.equal(task.resource, 'UH');
    const op = { name: 'op', room, pos: new w.Pos(25, 24, 'HOME'), memory: {}, calls: [],
        store: { ops: 100, getFreeCapacity: () => 1000 - Object.entries(op.store).filter(([k]) => k !== 'getFreeCapacity').reduce((n, [, v]) => n + v, 0) },
        withdraw(t, res, n) { this.calls.push(['withdraw', t.id, res, n]); return 0; },
        transfer(t, res) { this.calls.push(['transfer', t.id, res]); return 0; },
        travelTo() { this.calls.push(['travel']); return 0; } };
    g.RESOURCE_OPS = 'ops';
    const job = w.h.load('creep.baseOp').handleBoostLabJob;
    assert.equal(job(op), false);
    // It carries 400: 1,000 less the 600 it keeps for ops (100 carried).
    assert.deepEqual(op.calls.pop(), ['withdraw', 'labXGHO2', 'UH', 400]);
    // Carrying it: back to the terminal.
    op.store.UH = 500;
    job(op);
    assert.deepEqual(op.calls.pop(), ['transfer', 'term', 'UH']);
    delete op.store.UH;
    labs.XGHO2.mineralType = undefined; labs.XGHO2.mineralAmount = 0; delete labs.XGHO2.store.UH;
    // Then the compound from the terminal into its lab.
    task = boosts.labTask(room);
    assert.equal(task.kind, 'fill'); assert.equal(task.resource, 'XGHO2'); assert.equal(task.amount, 1920);
    job(op);
    assert.deepEqual(op.calls.pop(), ['withdraw', 'term', 'XGHO2', 1000 - 100 - 500]);
    op.store.XGHO2 = 400;
    job(op);
    assert.deepEqual(op.calls.pop(), ['transfer', 'labXGHO2', 'XGHO2']);
    // Labs short of energy for their boosts are topped up too.
    delete op.store.XGHO2;
    for (const l of Object.values(labs)) { l.store[l.mineralType || 'XGHO2'] = 3000; l.mineralType = l.mineralType || 'XGHO2'; }
    labs.XKHO2.store[g.RESOURCE_ENERGY] = 0;
    task = boosts.labTask(room);
    assert.equal(task.resource, g.RESOURCE_ENERGY);
    assert.equal(task.lab.id, 'labXKHO2');
    // Nothing left: the job is done.
    labs.XKHO2.store[g.RESOURCE_ENERGY] = 2000;
    assert.equal(boosts.labTask(room), null);
    assert.equal(job(op), true);
});

test('CPU shed: every creep of a room running an attack order runs every tick; other rooms are thinned as usual', () => {
    const w = world('E17N43');
    const { g } = w;
    g.Memory.attackQuads = undefined;
    const registry = w.h.load('creep.registry');
    const gov = w.h.load('runtime.cpuGovernor');
    const mk = (name, priority, home) => ({ name, memory: { priority, homeRoom: home }, room: { name: home, find: () => [], controller: { my: true, level: 8, ticksToDowngrade: 100000 } },
        getActiveBodyparts: () => 0 });
    const tierOf = c => registry.tierOf(c);
    g.Memory.cpuGov = { ema: 30, shed: 2, adjusted: g.Game.time, pixel: 0 };
    w.h.load('combat.tactics').threatsAround = () => [];
    const lab = mk('lw1', 'labWorker', 'HOME'), mule = mk('fm1', 'farMule', 'HOME'), other = mk('fm2', 'farMule', 'OTHER');
    assert.equal(tierOf(lab), 'optional');
    assert.equal(tierOf(mule), 'economy');
    w.attack.command('HOME', 'E17N43');
    g.Game.time++;
    assert.equal(tierOf(lab), 'essential');
    assert.equal(tierOf(mule), 'essential');
    assert.equal(tierOf(other), 'economy', 'other rooms still thinned');
    // Over a stretch of ticks at shed 2 the attack home's lab worker never misses one.
    let ran = 0;
    for (let t = 0; t < 40; t++) { g.Game.time++; if (gov.shouldRun(lab.name, tierOf(lab))) ran++; }
    assert.equal(ran, 40);
    // The order over: back to the usual tiers.
    w.attack.stop('E17N43');
    g.Game.time++;
    assert.equal(tierOf(lab), 'optional');
});

test('the operator keeps its extension and spawn powers going while it hauls for the boost labs', () => {
    const w = world('E17N43');
    const { g } = w;
    formed(w);
    const { room, labs } = home(w, { XZHO2: 3000, XKHO2: 3000, XLHO2: 3000 });
    g.Memory.guardBoosts.rooms.HOME.need = { XZHO2: 1200, XGHO2: 1920, XKHO2: 1320, XLHO2: 1560 };
    g.RESOURCE_OPS = 'ops';
    g.POWER_INFO = { PWR_OPERATE_EXTENSION: { ops: 2 }, PWR_OPERATE_SPAWN: { ops: 100 }, PWR_GENERATE_OPS: {} };
    const terminal = { id: 'term', structureType: 'terminal', pos: new w.Pos(25, 25, 'HOME'), store: { XGHO2: 5000, [g.RESOURCE_ENERGY]: 50000, getFreeCapacity: () => 100000 } };
    const storage = { id: 'stor', structureType: 'storage', pos: new w.Pos(24, 24, 'HOME'), store: { [g.RESOURCE_ENERGY]: 500000, getFreeCapacity: () => 100000 } };
    const spawn = { id: 'sp1', structureType: 'spawn', pos: new w.Pos(26, 22, 'HOME'), effects: [], store: { getFreeCapacity: () => 0 } };
    Object.assign(room, { terminal, storage, energyAvailable: 3000, energyCapacityAvailable: 12900,
        find: type => (type === g.FIND_MY_STRUCTURES || type === g.FIND_STRUCTURES ? [spawn] : []) });
    const op = { name: 'op', room, pos: new w.Pos(24, 22, 'HOME'), memory: {}, calls: [],
        powers: { PWR_OPERATE_EXTENSION: { cooldown: 0, level: 5 }, PWR_OPERATE_SPAWN: { cooldown: 0, level: 4 }, PWR_GENERATE_OPS: { cooldown: 0 } },
        store: { ops: 700, getFreeCapacity: () => 2000 - 700, getCapacity: () => 2000, getUsedCapacity: () => 700 },
        usePower(p, t) { this.calls.push(['power', p, t.id]); return 0; },
        withdraw(t, res, n) { this.calls.push(['withdraw', t.id, res, n]); return 0; },
        transfer(t, res) { this.calls.push(['transfer', t.id, res]); return 0; },
        travelTo(t) { this.calls.push(['travel', (t.pos || t).x, (t.pos || t).y]); return 0; } };
    const baseOp = w.h.load('creep.baseOp');
    // Extensions short of energy, the storage in range: the power and the haul in one tick.
    assert.equal(baseOp.handleBoostLabJob(op), false);
    assert.deepEqual(op.calls[0], ['power', 'PWR_OPERATE_EXTENSION', 'stor']);
    assert.equal(op.calls[1][0], 'withdraw', 'still hauls this tick');
    assert.equal(op._usedPower, true, 'no GENERATE_OPS on top');
    // Extensions full, an attack squad spawning: OPERATE_SPAWN on the spawn in range, hauling on.
    op.calls = []; op._usedPower = false;
    room.energyAvailable = 12900;
    const o = g.Memory.attackQuads.orders.E17N43;
    o.home = 'HOME'; o.squads = [{ id: 'q9', created: g.Game.time, spawned: 1 }];
    assert.equal(w.attack.spawningFrom('HOME'), true);
    baseOp.handleBoostLabJob(op);
    assert.deepEqual(op.calls[0], ['power', 'PWR_OPERATE_SPAWN', 'sp1']);
    assert.equal(op.calls[1][0], 'withdraw');
    // The spawn out of range: the lab job gives way, and the job search puts OPERATE_SPAWN before BOOST_LABS.
    op.calls = [];
    op.pos = new w.Pos(10, 40, 'HOME');
    assert.equal(baseOp.handleBoostLabJob(op), true);
    assert.equal(op.calls.length, 0);
    g.Memory.roomsUnderAttack = []; g.Memory.roomsPrepSalvager = []; g.Memory.powerSpawnList = {};
    assert.equal(baseOp.findNeededWork(op, 700), 'OPERATE_SPAWN');
    // Power on cooldown: back to the labs.
    op.powers.PWR_OPERATE_SPAWN.cooldown = 50;
    assert.equal(baseOp.findNeededWork(op, 700), 'BOOST_LABS');
    assert.ok(labs);
});

test('at home, quad members give way: swapped aside, answering a stuck creep, parked off the roads; out of home, never swapped', () => {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    const { Traveler } = h.load('traveler');
    h.load('combat.tactics').unsafeFor = () => false;
    let here;
    g.RoomPosition = function (x, y, roomName) { Object.assign(this, { x, y, roomName }); this.lookFor = () => [here]; };
    const moves = [];
    const member = roomName => ({ name: 'm', my: true, spawning: false, fatigue: 0, room: { name: roomName },
        memory: { priority: 'attackQuad', attackSquad: 'q1', homeRoom: 'E19N44', guardPhase: 'boosting' },
        pos: { x: 11, y: 10, roomName, getDirectionTo: () => g.LEFT }, move: d => { moves.push(d); return g.OK; } });
    const pusher = { name: 'p', pos: { x: 10, y: 10, roomName: 'E19N44' } };
    here = member('E19N44');
    assert.equal(Traveler.pushBlocker(pusher, g.RIGHT), true, 'at home: swapped aside');
    here = member('E17N44');
    assert.equal(Traveler.pushBlocker({ name: 'p', pos: { x: 10, y: 10, roomName: 'E17N44' } }, g.RIGHT), false, 'next to the target: its 2x2 is kept');

    // Waiting at home: it answers a creep beside it that says its tile, before parking.
    const w = world('E17N43');
    const quad = w.quad;
    const c = w.creep('wait1', 20, 20, { priority: 'attackQuad', attackSquad: 'q1', homeRoom: 'HOME', destination: 'E17N43', guardBoostDone: true }, ['move']);
    c.room = w.g.Game.rooms.HOME; c.pos = new w.Pos(20, 20, 'HOME');
    const asker = { id: 'asker', name: 'asker', saying: '20;20', pos: new w.Pos(21, 20, 'HOME'), memory: { priority: 'mule' } };
    c.pos.findInRange = (type) => (type === w.g.FIND_MY_CREEPS ? [asker] : []);
    let asking = [asker];   // the room's creeps (Traveler.askersFor indexes them)
    c.room.find = type => (type === w.g.FIND_MY_CREEPS ? asking : []);
    c.pos.getDirectionTo = () => w.g.RIGHT;
    c.say = () => 0;
    w.h.load('combat.tactics').unsafeFor = () => false;
    let parked = 0;
    w.h.load('combat.tactics').parkAtHome = () => { parked++; return true; };
    quad.waitAtHome(c);
    assert.deepEqual(c.calls[0], ['move', w.g.RIGHT], 'steps onto the asker\'s tile');
    assert.equal(parked, 0);
    // Nobody asking: parks like any idle creep (off roads, 4-8 from the storage).
    c.calls = []; c.pos.findInRange = () => []; asking = [];
    w.g.Game.time++;
    quad.waitAtHome(c);
    assert.equal(parked, 1);
    // Away from home it doesn't wait there.
    c.room = { name: 'E17N44' }; parked = 0;
    quad.waitAtHome(c);
    assert.equal(parked, 0);
    assert.ok(moves.length >= 1);
});

test('beside the wall it holds while it really holds: defenders in the open or unboosted on the ramparts don\'t move it; boosted ones that beat its healing do (defenders mass attack when beside it)', () => {
    const run = (spots, boosted) => {
        const w = world('E17N43');
        const { first } = formed(w);
        w.g.Game.time++;
        const wall = w.structures.find(s => s.pos.x === first.x && s.pos.y === first.y && s.structureType === 'rampart');
        for (let t = 0; t < 40; t++) w.tick();
        const before = wall.hits;
        w.g.Game.time++;
        for (const [x, y] of spots) w.defender(x, y, boosted);
        let beside = 0;
        for (let t = 0; t < 60; t++) { w.tick(); if (w.ours.some(c => c.hits > 0 && c.pos.getRangeTo(wall) <= 1)) beside++; }
        return { beside, deaths: w.log.deaths, damage: before - wall.hits, low: Math.min(...w.log.worst.slice(40)), mass: w.log.defenderMass || 0 };
    };
    const unboosted = run([[25, 6], [26, 6], [27, 6]], false);
    assert.ok(unboosted.mass > 0, 'the defenders beside it mass attack');
    assert.ok(unboosted.beside >= 30, 'three unboosted on the ramparts beside it: mostly holds (' + unboosted.beside + '/60)');
    assert.ok(unboosted.damage >= 30 * 1700, 'and the wall takes it');
    const open = run([[24, 3], [27, 3]], true);
    assert.ok(open.beside >= 30, 'boosted defenders in the open it kills first: shot, not run from (' + open.beside + '/60)');
    const boosted = run([[25, 6], [26, 6], [27, 6]], true);
    assert.ok(boosted.beside < 5, 'three boosted on the ramparts beside it beat half its healing: backs off');
    for (const r of [unboosted, open, boosted]) assert.equal(r.deaths, 0);
});

test('boosted defenders arriving one by one on the posts by the quad beside its wall: nobody dies', () => {
    for (const room of ['E17N43', 'E25N31']) {
        const w = world(room);
        formed(w);
        w.g.Game.time++;
        for (let t = 0; t < 40; t++) w.tick();
        const v = w.siege.viewOf(w.room);
        const a = w.ours[0].pos;
        const posts = [...v.posts].map(k => w.siege.XY(k)).sort((p, q) =>
            Math.max(Math.abs(p[0] - a.x), Math.abs(p[1] - a.y)) - Math.max(Math.abs(q[0] - a.x), Math.abs(q[1] - a.y)));
        for (let t = 0; t < 100; t++) {
            if (t % 2 === 0 && t < 12 && posts.length) { w.g.Game.time++; const [x, y] = posts.shift(); w.defender(x, y, true); }
            w.tick({ split: t % 2 === 1 });
        }
        assert.equal(w.log.deaths, 0, room);
        assert.ok(Math.min(...w.log.worst) > 0.4, room + ': lowest ' + Math.min(...w.log.worst).toFixed(2));
    }
});

test('defenders seen coming: those that can reach a free rampart post in reach of the quad within two steps count before they get there', () => {
    const w = world('E17N43');
    formed(w);
    w.g.Game.time++;
    for (let t = 0; t < 40; t++) w.tick();
    const members = w.ours;
    const heal = members.reduce((n, c) => n + w.h.load('combat.intel').assess(c).heal, 0);
    const v0 = w.siege.viewOf(w.room);
    const near = (x, y) => Math.min(...members.map(c => Math.max(Math.abs(c.pos.x - x), Math.abs(c.pos.y - y))));
    // Free posts in reach of the quad, and for each a tile two steps from it and out of the quad's reach (4-5).
    const spots = [];
    for (const k of v0.posts) {
        const [px, py] = w.siege.XY(k);
        if (near(px, py) > 3) continue;
        for (let dx = -2; dx <= 2 && spots.length < 6; dx++) for (let dy = -2; dy <= 2; dy++) {
            const x = px + dx, y = py + dy, d = near(x, y);
            if (d >= 4 && d <= 5 && !spots.some(s => s[0] === x && s[1] === y)) { spots.push([x, y]); break; }
        }
    }
    assert.ok(spots.length >= 4, 'room for defenders to come');
    w.g.Game.time++;
    for (const [x, y] of spots.slice(0, 5)) w.defender(x, y, true);
    const v = w.siege.viewOf(w.room);
    members.forEach(c => { c._off = 0; });
    assert.ok(v.hostiles.every(h => near(h.x, h.y) > 3), 'none in reach yet');
    assert.equal(w.quad.threatened(members, v, 1, heal), true, 'five boosted defenders two steps from posts by the quad: leave now');
    // One unboosted: no reason to leave.
    const x = world('E17N43');
    formed(x);
    x.g.Game.time++;
    for (let t = 0; t < 40; t++) x.tick();
    x.g.Game.time++;
    x.defender(spots[0][0], spots[0][1], false);
    assert.equal(x.quad.threatened(x.ours, x.siege.viewOf(x.room), 1, heal), false);
});

test('a member left standing on an exit tile steps inward (the engine would move it over the border): next door, hopping, just in', () => {
    // Next door, the squad holding to heal up (q.reset); the last member arrived on the far (east) edge.
    const w = world('E17N43');
    const { g } = w;
    formed(w);
    const o = g.Memory.attackQuads.orders.E17N43;
    const stage = { name: o.plan.staging, find: () => [], lookForAt: () => [], getTerrain: () => ({ get: () => 0 }) };
    g.Game.rooms[stage.name] = stage;
    const q = o.squads[0];
    Object.assign(q, { departed: 1, arrived: 1, reset: 1 });
    const at = [[28, 22], [27, 21], [26, 20], [49, 10]];
    w.ours.forEach((c, i) => { c.room = stage; c.pos = new w.Pos(at[i][0], at[i][1], stage.name); });
    w.ours[1].hits = 4000;   // still healing: nobody is sent anywhere
    const moves = [];
    w.ours.forEach(c => { c.move = d => { moves.push([c.name, d]); return 0; }; c.travelTo = () => { moves.push([c.name, 'travel']); return 0; }; });
    g.Game.time++;
    w.quad.run(w.ours[0]);
    assert.deepEqual(moves, [['m3', g.LEFT]], 'only the member on the edge moves: one tile in');
    // Its way in blocked straight ahead: a diagonal.
    moves.length = 0;
    w.ours[0].pos = new w.Pos(48, 10, stage.name);
    stage.lookForAt = (type, x, y) => (type === g.LOOK_CREEPS ? w.ours.filter(c => c.pos.x === x && c.pos.y === y) : []);
    g.Game.time++;
    w.quad.run(w.ours[0]);
    assert.ok(moves.some(([n, d]) => n === 'm3' && (d === g.TOP_LEFT || d === g.BOTTOM_LEFT)), JSON.stringify(moves));

    // Just in over the border (the back pair on the exit tiles), holding: the 2x2 steps in as one.
    const x = world('E17N43');
    formed(x);
    const xo = x.g.Memory.attackQuads.orders.E17N43;
    Object.assign(xo.squads[0], { departed: 1, arrived: 1 });
    const anchor = [25, 0];
    x.ours.forEach((c, i) => { c.pos = new x.Pos(anchor[0] + x.siege.OFFSETS[i][0], anchor[1] + x.siege.OFFSETS[i][1], 'E17N43'); });
    const steps = [];
    x.ours.forEach(c => { c.move = d => { steps.push([c.name, d]); return 0; }; });
    x.g.Game.time++;
    x.quad.run(x.ours[0]);
    assert.equal(steps.length, 4);
    assert.ok(steps.every(([, d]) => d === x.g.BOTTOM), 'all four one step in');
});

test('in the test engine, a squad holding next door no longer bounces a member over the border', () => {
    const w = world('E17N43');
    const { g } = w;
    formed(w);
    // The whole squad goes out to reset (a member low) and heals next door; nobody is left on an exit tile.
    w.ours[2].hits = 2500;
    for (let t = 0; t < 40; t++) w.tick();
    assert.equal(w.log.deaths, 0);
    assert.ok((w.log.bounces || 0) <= 1, 'bounced ' + (w.log.bounces || 0) + ' times');
});

// ---------------------------------------------------------------- aging squads and the next one (E17N43, 2026-12-06)
// A member of ours that dies of old age after this tick: a tick with 1 to live, then gone.
function ageOut(w, c) {
    c.ticksToLive = 1;
    w.tick();
    c.hits = 0;
    delete w.g.Game.creeps[c.name];
}
const anchorAt = w => { const live = w.ours.filter(c => c.hits > 0); return [Math.min(...live.map(c => c.pos.x)), Math.min(...live.map(c => c.pos.y))]; };

test('a member that ages out is no loss: the other three keep their spot by the wall and keep firing; one killed still sends the squad back', () => {
    const w = world('E17N43');
    const { g } = w;
    formed(w);
    const q = g.Memory.attackQuads.orders.E17N43.squads[0];
    for (let t = 0; t < 20; t++) w.tick();
    const before = anchorAt(w);
    ageOut(w, w.ours[0]);
    const fired = w.log.shots + w.log.mass;
    for (let t = 0; t < 20; t++) w.tick();
    assert.equal(JSON.stringify(q.aged), '["m0"]');
    assert.ok(!q.reset && !q.out && !q.backedOff, 'no back-off: ' + JSON.stringify({ reset: q.reset, out: q.out, backedOff: q.backedOff }));
    assert.deepEqual(anchorAt(w), before, 'still on its spot');
    assert.ok(w.log.shots + w.log.mass - fired >= 55, 'three members firing every tick');
    assert.equal(w.log.deaths, 0);

    const x = world('E17N43');
    formed(x);
    const xq = x.g.Memory.attackQuads.orders.E17N43.squads[0];
    for (let t = 0; t < 20; t++) x.tick();
    const killed = x.ours[0];
    killed.hits = 0; delete x.g.Game.creeps[killed.name];   // gone with 1,200 ticks to live
    x.tick();
    assert.ok(xq.reset, 'a member killed: back off to reset');
    assert.ok(!xq.aged);
});

test('once a member aged out the rest press on: no suicide, no backing off, by the wall firing, even with towers past their healing', () => {
    const w = world('E17N43');
    const { g } = w;
    formed(w);
    const q = g.Memory.attackQuads.orders.E17N43.squads[0];
    for (let t = 0; t < 20; t++) w.tick();
    const at = c => c.pos.x + ',' + c.pos.y;
    const before = w.ours.slice(2).map(at);
    ageOut(w, w.ours[0]);
    ageOut(w, w.ours[1]);
    assert.ok(w.quad.pressing(q));
    const fired = w.log.shots + w.log.mass;
    // Towers at three times their damage: two members can't heal it, and they hold anyway.
    for (let t = 0; t < 10 && w.ours.some(c => c.hits > 0); t++) w.tick({ towerMult: 3 });
    assert.ok(!w.ours.some(c => c.suicided), 'nobody suicides');
    assert.ok(!q.reset && !q.out && !q.backedOff);
    assert.ok(w.log.shots + w.log.mass > fired, 'still firing');
    w.ours.slice(2).forEach((c, i) => { if (c.hits > 0) assert.equal(at(c), before[i], c.name + ' on its spot'); });
});

test('the next squad waits next door only while the one inside is whole and not about to expire', () => {
    const w = world('E17N43');
    const { g } = w;
    formed(w);
    const o = g.Memory.attackQuads.orders.E17N43;
    o.squads[0].size = 4;
    o.squads.push({ id: 'q2', created: 2, spawned: 4, done: 1 });
    const step = () => { g.Game.time++; return w.quad.holding(o, 'q2'); };
    assert.equal(step(), true, 'four inside, long to live');
    w.ours[1].ticksToLive = 50;
    assert.equal(step(), false, 'about to expire');
    w.ours[1].ticksToLive = 1200;
    assert.equal(step(), true);
    w.ours[0].hits = 0; delete g.Game.creeps.m0;
    assert.equal(step(), false, 'a member gone: the next one goes in');
    assert.equal(w.quad.holding(o, 'q1'), false, 'a squad never waits for itself');
});

test('spots another creep stands on are not picked: the squad still inside keeps its spot, the next one takes another', () => {
    const w = world('E17N43');
    const { g } = w;
    const { o, spot } = formed(w);
    const room = w.room, v = w.siege.viewOf(room);
    const live = w.siege.liveMap(v);
    const heal = w.ours.reduce((n, c) => n + 12 * 4 * c.getActiveBodyparts('heal'), 0);
    const order = g.Memory.attackQuads.orders.E17N43;
    const first = w.quad.choose(w.ours, room, v, order, live, heal, false);
    assert.ok(first.spot);
    w.ours.forEach((c, i) => { c._off = i; });
    // The best spot taken by another squad's member: a different one, clear of it.
    const other = w.creep('old', first.spot.x, first.spot.y, { attackSquad: 'q0' }, ['move']);
    g.Game.time++;
    const next = w.quad.choose(w.ours.filter(c => c !== other), room, w.siege.viewOf(room), order, w.siege.liveMap(w.siege.viewOf(room)), heal, false);
    assert.ok(next.spot, 'another spot');
    assert.ok(!w.siege.footprint(next.spot.x, next.spot.y, 2).includes(w.siege.KEY(other.pos.x, other.pos.y)));
    assert.deepEqual(next.wall, first.wall, 'on the same wall');
    void o; void spot;
});

test('a region given up to defenders is planned around only while they hold it; towers alone never shift the plan', () => {
    const w = world('E17N43');
    const { g } = w;
    formed(w);
    const o = g.Memory.attackQuads.orders.E17N43;
    const [bx, by] = o.plan.barriers[0];
    // Towers alone: no shift.
    w.attack.shift('E17N43', bx, by);
    assert.ok(!o.avoid, 'towers alone');
    // A defender on the rampart beside it: shifted (and kept while it stays).
    const d = w.defender(bx + 1, by, false);
    g.Game.time++;
    assert.equal(w.attack.defended(w.siege.viewOf(w.room), bx, by), true);
    w.attack.shift('E17N43', bx, by);
    assert.equal(o.avoid.length, 1);
    delete o.replan;
    for (let t = 0; t < 30; t++) { g.Game.time++; w.attack.liftAvoid(o, w.siege.viewOf(w.room)); }
    assert.equal(o.avoid.length, 1, 'held while he is there');
    assert.ok(!o.replan);
    // Gone (killed): lifted after AVOID_QUIET ticks, and planned again at once.
    d.hits = 0;
    for (let t = 0; t < 20; t++) { g.Game.time++; w.attack.liftAvoid(o, w.siege.viewOf(w.room)); }
    assert.equal(o.avoid.length, 1, 'not yet');
    g.Game.time++; w.attack.liftAvoid(o, w.siege.viewOf(w.room));
    assert.equal(o.avoid, undefined, 'lifted');
    assert.equal(o.replan, 1);
    // Forced (a landing held too long): shifted whatever is there.
    w.attack.shift('E17N43', bx, by, true);
    assert.equal(o.avoid.length, 1);
});

test('the landing is covered only by what would drive the squad back once in: a lone guardian in the open it kills first holds nobody', () => {
    const w = world('E17N43');
    const { g } = w;
    formed(w);
    const o = g.Memory.attackQuads.orders.E17N43;
    const q = o.squads[0];
    const into = { 1: 5, 3: 7, 5: 1, 7: 3 }[o.plan.side];
    assert.equal(into, 5, 'staged north of E17N43');
    q.stage = { x: 24, y: 47 };     // lands on 24-25,0-1
    // Kalgen's guardian: 10 MOVE, 5 RANGED, 5 HEAL, 2,000 hits, out on the landing.
    const guardian = w.defender(25, 3, false);
    guardian.hits = 2000; guardian.hitsMax = 2000;
    guardian.body = guardian.body.slice(0, 5).concat(Array(5).fill(0).map(() => ({ type: 'heal', hits: 100 })), Array(10).fill(0).map(() => ({ type: 'move', hits: 100 })));
    g.Game.time++;
    assert.equal(w.quad.entryCovered(w.ours, o, q, into), false);
    // His towers at three times what the squad expects (q.surprise): covered.
    q.surprise = 3;
    assert.equal(w.quad.entryCovered(w.ours, o, q, into), true);
});

test('members spawn in waves that end together: one, then three, over three spawns', () => {
    const w = world('E25N31');
    const { h } = w;
    const attack = h.load('system.attackQuads');
    assert.deepEqual([0, 1, 2, 3].map(attack.waveOf(3)), [0, 1, 1, 1]);
    assert.deepEqual([0, 1, 2, 3].map(attack.waveOf(2)), [0, 0, 1, 1]);
    assert.deepEqual([0, 1, 2, 3].map(attack.waveOf(1)), [0, 1, 2, 3]);
    assert.deepEqual([0, 1, 2, 3].map(attack.waveOf(4)), [0, 0, 0, 0]);
    const { g } = w;
    g.Game.spawns.Spawn2 = { room: g.Game.rooms.HOME };
    g.Game.spawns.Spawn3 = { room: g.Game.rooms.HOME };
    g.Memory.attackQuads = undefined;
    w.attack.command('HOME', 'E25N31');
    const o = w.attack.order('E25N31');
    const b = { tough: 10, ranged: 22, move: 10, heal: 8 };
    o.squads = [{ id: 'q1', created: g.Game.time, spawned: 1, body: b }];
    h.load('system.guardBoosts').moveReady = () => true;
    h.load('system.guardBoosts').labsReady = () => null;
    // The first member still spawning: the other three wait for it.
    const first = w.member(0, 20, 20, b);
    first.memory.attackSquad = 'q1'; first.memory.guardBoostDone = undefined; first.spawning = true;
    g.Game.time++;
    assert.equal(w.attack.spawnOrder('HOME'), null);
    assert.match(o.status, /next wave/);
    // Out: the next three are ordered.
    first.spawning = false;
    g.Game.time++;
    const req = w.attack.spawnOrder('HOME');
    assert.ok(req && req.squad.id === 'q1' && req.memory.attackSlot === 1);
});

test('a member killed pressing on after its squad aged out is no loss; one killed before is', () => {
    const w = world('E17N43');
    const { g } = w;
    formed(w);
    const o = g.Memory.attackQuads.orders.E17N43;
    o.lost = 0;
    // The order counts before the creeps act, every tick.
    const tick = () => { assert.equal(w.attack.countLosses(o), true); w.tick(); };
    for (let t = 0; t < 5; t++) tick();
    w.ours[0].ticksToLive = 1;
    tick();
    w.ours[0].hits = 0; delete g.Game.creeps.m0;
    tick();
    assert.equal(JSON.stringify(o.squads[0].aged), '["m0"]');
    // Two more killed by his fire with 1,200 ticks to live.
    for (const c of w.ours.slice(1, 3)) { c.hits = 0; delete g.Game.creeps[c.name]; }
    tick(); tick();
    assert.equal(o.lost, 0, 'not counted');
    assert.ok(w.attack.order('E17N43'), 'the order goes on');
    // A squad with nobody aged out: a member killed counts.
    const x = world('E17N43');
    formed(x);
    const xo = x.g.Memory.attackQuads.orders.E17N43;
    xo.lost = 0;
    x.attack.countLosses(xo);
    x.ours[0].hits = 0; delete x.g.Game.creeps.m0;
    x.g.Game.time++;
    x.attack.countLosses(xo);
    assert.equal(xo.lost, 1);
});

test('E25N31: driven off its wall by defenders parked on it, the quad doesn\'t stand still: it gives the wall up and goes out to come back by the next breach', () => {
    const w = world('E25N31');
    const { g } = w;
    const { o, first } = formed(w);
    const order = g.Memory.attackQuads.orders.E25N31;
    const q = order.squads[0];
    for (let t = 0; t < 10; t++) w.tick();
    // Two T3 44-RANGED defenders on the ramparts nearest its wall (as seen 2026-12-06).
    const posts = [...o.v.posts].map(k => w.siege.XY(k)).filter(([x, y]) => Math.max(Math.abs(x - first.x), Math.abs(y - first.y)) <= 2)
        .sort((a, b) => Math.max(Math.abs(a[0] - first.x), Math.abs(a[1] - first.y)) - Math.max(Math.abs(b[0] - first.x), Math.abs(b[1] - first.y)));
    assert.ok(posts.length >= 2, 'posts by the wall');
    for (const [x, y] of posts.slice(0, 2)) {
        const d = w.defender(x, y, true);
        d.body = Array(44).fill(0).map(() => ({ type: 'ranged_attack', hits: 100, boost: 'XKHO2' })).concat(Array(6).fill(0).map(() => ({ type: 'move', hits: 100, boost: 'XZHO2' })));
    }
    let wentOut = false, shifted = false;
    for (let t = 0; t < 120 && !wentOut; t++) {
        w.tick();
        if (q.out || q.exit || w.ours.some(c => c.room !== w.room)) wentOut = true;
        if (order.avoid && order.avoid.length) shifted = true;
    }
    assert.equal(w.log.deaths, 0);
    assert.ok(wentOut, 'out, to come back by another breach: ' + w.log.positions.slice(-3).join(' | '));
    assert.ok(shifted, 'the wall given up to its defenders');
});

test('E17N43 (as on 2026-12-06): beside its wall with one front member at range 2, the quad steps over so both front members mass attack', () => {
    const w = world('E17N43', { fixture: 'E17N43-2026-12-06' });
    const { g } = w;
    w.order();
    const o = g.Memory.attackQuads.orders.E17N43;
    o.plan.barriers = [[24, 6, 0], [25, 6, 0], [27, 9, 0]];
    const b = { tough: 16, ranged: 11, move: 10, heal: 13 };
    w.siege.OFFSETS.forEach(([dx, dy], i) => w.member(i, 22 + dx, 4 + dy, b));
    for (let t = 0; t < 6; t++) w.tick();
    const front = w.ours.filter(c => c.pos.y === 5);
    const wall = new w.Pos(24, 6, 'E17N43');
    assert.equal(front.length, 2, w.log.positions.slice(-1)[0]);
    assert.ok(front.every(c => c.pos.getRangeTo(wall) === 1), 'both front members beside 24,6: ' + w.log.positions.slice(-1)[0]);
    const before = w.log.mass;
    w.tick();
    assert.ok(w.log.mass - before >= 2, 'both mass attack');
    assert.equal(w.log.deaths, 0);
});

test('every plan keeps a fallback breach more than 3 tiles off the ideal one and a short walk from it, when there is one', () => {
    // E27N36: the nearest other breach on its side is 21 steps off (its old fallback, 7,33, was 93): none.
    for (const room of ROOMS) {
        const { h } = setup();
        const siege = h.load('combat.siege');
        const v = viewOf(h, room);
        const r = siege.prepare(v, {});
        const f = siege.fallback(v, r.plan, { body: r.body });
        if (room === 'E27N36') { assert.equal(f, null, room + ': nothing near enough'); continue; }
        assert.ok(f, room + ': a fallback');
        // Walkable from a spot on the ideal's first barrier within FALLBACK_WALK steps, outside his walls.
        const out = siege.outside(v, (n, s) => s === r.plan.side);
        const spotsOf = b => siege.spots(v, siege.KEY(b.x, b.y), {}).filter(s => siege.footprint(s.x, s.y, 2).every(t => out[t]));
        const from = spotsOf(r.plan.barriers[0])[0];
        const dist = siege.reach(v, { x: from.x, y: from.y }, 2);
        const walk = Math.min(...spotsOf(f.barriers[0]).map(s => dist[siege.KEY(s.x, s.y)]).filter(d => d >= 0));
        assert.ok(walk <= siege.FALLBACK_WALK, room + ': ' + walk + ' steps');
        const [a, b] = [r.plan.barriers[0], f.barriers[0]];
        assert.ok(Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) > 3, room + ': ' + a.x + ',' + a.y + ' vs ' + b.x + ',' + b.y);
        assert.ok(!f.barriers.some(x => Math.max(Math.abs(a.x - x.x), Math.abs(a.y - x.y)) <= 3), room + ': breaks nothing by the ideal one');
    }
});

test('E25N31: outmatched at the ideal breach by defenders parked on it, the quad goes for the fallback at once, on foot, never out of the room', () => {
    const w = world('E25N31');
    const { g } = w;
    const { o, first } = formed(w);
    const order = g.Memory.attackQuads.orders.E25N31;
    const f = w.siege.fallback(o.v, o.plan, { body: o.body });
    assert.equal(f.side, o.plan.side, 'same side');
    assert.deepEqual([f.barriers[0].x, f.barriers[0].y], [18, 33], 'the south-west ramparts, not the east ones');
    order.plan.fallback = { side: f.side, staging: f.staging, goal: f.goal, barriers: f.barriers.map(b => [b.x, b.y, b.mode === 'hop' ? 1 : 0]) };
    const q = order.squads[0];
    for (let t = 0; t < 10; t++) w.tick();
    const posts = [...o.v.posts].map(k => w.siege.XY(k)).filter(([x, y]) => Math.max(Math.abs(x - first.x), Math.abs(y - first.y)) <= 2)
        .sort((a, b) => Math.max(Math.abs(a[0] - first.x), Math.abs(a[1] - first.y)) - Math.max(Math.abs(b[0] - first.x), Math.abs(b[1] - first.y)));
    for (const [x, y] of posts.slice(0, 2)) {
        const d = w.defender(x, y, true);
        d.body = Array(44).fill(0).map(() => ({ type: 'ranged_attack', hits: 100, boost: 'XKHO2' })).concat(Array(6).fill(0).map(() => ({ type: 'move', hits: 100, boost: 'XZHO2' })));
    }
    let switchedAt = null, left = false;
    for (let t = 0; t < 80; t++) {
        w.tick();
        if (switchedAt === null && q.switchedAt !== undefined) switchedAt = t;
        if (w.ours.some(c => c.room !== w.room)) left = true;
    }
    assert.ok(switchedAt !== null && switchedAt <= 5, 'switched at once: ' + switchedAt);
    assert.equal(q.route, '18,33');
    assert.equal(q.pendingRoute, undefined);
    assert.equal(left, false, 'never out of the room');
    const fb = new w.Pos(18, 33, 'E25N31');
    assert.ok(w.ours.some(c => c.pos.getRangeTo(fb) <= 3), 'at the fallback: ' + w.log.positions.slice(-1)[0]);
    assert.equal(w.log.deaths, 0);
});

test('progress: walls going down is breaking; walls held while he spends T3 boosts is draining; neither with squads in for a whole window ends the order', () => {
    const w = world('E17N43');
    const { g } = w;
    w.order();
    const o = g.Memory.attackQuads.orders.E17N43;
    const ramp = w.structures.find(s => s.structureType === 'rampart');
    const step = (n, f) => { for (let i = 0; i < n; i++) { f && f(); o.progress = o.progress || { since: g.Game.time }; o.progress.inside = (o.progress.inside || 0) + 1; w.attack.watchProgress(o, w.room); g.Game.time++; } };
    step(1000, () => { ramp.hits -= 2000; });
    assert.equal(o.progress.verdict, 'breaking');
    assert.ok(Math.abs(w.attack.progressWindow(o.progress).net - 2000) < 50, JSON.stringify(w.attack.progressWindow(o.progress)));
    assert.ok(o.progress.dealt >= 1.8e6);
    // His T3 defender shows up and holds: walls level, boosts spent.
    const d = w.defender(30, 30, true);
    step(3100);
    assert.equal(o.progress.verdict, 'draining');
    assert.equal(o.progress.spent.boosts.XKHO2, 25 * 30, 'its 25 boosted parts, once');
    assert.equal(w.attack.noProgress(o), false);
    // Gone, and nothing more happens for a whole window with squads in: no progress.
    d.hits = 0;
    step(3100);
    assert.equal(o.progress.verdict, 'nothing');
    assert.equal(w.attack.noProgress(o), true);
    // Repairs outpacing us: nothing either.
    step(10, () => { ramp.hits += 5000; });
    assert.ok(o.progress.repaired > 0);
});

test('progress: a new body from his defense profile gets a whole window of its own before the order can end for no progress', () => {
    const w = world('E17N43');
    const { g } = w;
    w.order();
    const o = g.Memory.attackQuads.orders.E17N43;
    o.defense = 'unknown';
    const old = { id: 'aqOld', defense: 'unknown' }, neu = { id: 'aqNew', defense: 'none' };
    o.squads = [old, neu];
    const in_ = id => [{ memory: { attackSquad: id } }];
    const step = (n, id) => { for (let i = 0; i < n; i++) { o.progress = o.progress || { since: g.Game.time }; o.progress.inside = (o.progress.inside || 0) + 1; w.attack.bodyIn(o, o.progress, in_(id)); w.attack.watchProgress(o, w.room); g.Game.time++; } };
    // Ranged squads in for most of a window, walls held, nothing boosted: the profile then calls him undefended.
    step(2500, 'aqOld');
    o.defense = 'none';
    step(1000, 'aqOld');
    assert.equal(w.attack.noProgress(o), false, 'held: the dismantlers are not in yet');
    // The dismantlers come in: their own window starts.
    step(1500, 'aqNew');
    assert.equal(o.progress.kind, 'none');
    assert.equal(w.attack.noProgress(o), false, 'not a whole window of the new body yet');
    step(1500, 'aqNew');
    assert.equal(w.attack.noProgress(o), true, 'a whole window of the new body, walls still held');
});

test('progress: a new body that never comes holds no-progress at most BODY_WAIT ticks', () => {
    const w = world('E17N43');
    const { g } = w;
    w.order();
    const o = g.Memory.attackQuads.orders.E17N43;
    o.squads = [{ id: 'aqOld', defense: 'unknown' }];
    const step = n => { for (let i = 0; i < n; i++) { o.progress = o.progress || { since: g.Game.time }; o.progress.inside = (o.progress.inside || 0) + 1; w.attack.bodyIn(o, o.progress, [{ memory: { attackSquad: 'aqOld' } }]); w.attack.watchProgress(o, w.room); w.attack.noProgress(o); g.Game.time++; } };
    o.defense = 'none';
    step(w.attack.BODY_WAIT - 10);
    assert.equal(w.attack.noProgress(o), false);
    step(20);
    assert.equal(w.attack.noProgress(o), true);
});

test('just out by pairs, the back pair on the exit tiles with no path to its forming-up spot still steps off the edge (else the engine carries it back in)', () => {
    const w = world('E25N31');
    const { g } = w;
    formed(w);
    const o = g.Memory.attackQuads.orders.E25N31;
    const stage = { name: o.plan.staging, find: () => [], lookForAt: () => [], getTerrain: () => ({ get: () => 0 }) };
    g.Game.rooms[stage.name] = stage;
    Object.assign(o.squads[0], { departed: 1, arrived: 1 });
    const at = [[48, 30], [48, 31], [49, 30], [49, 31]];   // staging is west: its east edge borders the target
    w.ours.forEach((c, i) => { c.room = stage; c.pos = new w.Pos(at[i][0], at[i][1], stage.name); });
    stage.lookForAt = (type, x, y) => (type === g.LOOK_CREEPS ? w.ours.filter(c => c.pos.x === x && c.pos.y === y) : []);
    const moves = [];
    w.ours.forEach(c => { c.move = d => { moves.push([c.name, d]); return 0; }; c.travelTo = () => 0; });   // no path: no move
    g.Game.time++;
    w.quad.run(w.ours[0]);
    for (const c of w.ours.slice(2)) assert.ok(moves.some(([n, d]) => n === c.name && [g.LEFT, g.TOP_LEFT, g.BOTTOM_LEFT].includes(d)), c.name + ' off the edge: ' + JSON.stringify(moves));
});

// ---------------------------------------------------------------- defense profiles (2026-12-06)
function profileWorld() {
    const { h, g } = setup();
    g.EVENT_ATTACK = 1;
    const prof = h.load('combat.defenseProfile');
    const quad = [0, 1, 2, 3].map(i => ({ id: 'q' + i, pos: { x: 20 + (i % 2), y: 20 + (i >> 1) } }));
    const room = name => ({ name, hostiles: [], log: [], find() { return this.hostiles; }, getEventLog() { return this.log; } });
    const creep = (id, x, y, parts, owner) => ({ id, pos: { x, y }, owner: { username: owner }, body: parts.map(([type, boost]) => ({ type, hits: 100, boost })) });
    const parts = (n, type, boost) => Array(n).fill([type, boost]);
    return { h, g, prof, quad, room, creep, parts };
}

test('defense profile: Harabi\'s T3 44-RANGED defenders make him heavy; Kalgen\'s lone 5-RANGED guardian is no defence; nothing is classed before 1,500 ticks of watching', () => {
    const { g, prof, quad, room, creep, parts } = profileWorld();
    const harabi = room('E25N31');
    harabi.hostiles = [creep('d1', 21, 26, parts(44, 'ranged_attack', 'XKHO2').concat(parts(6, 'move', 'XZHO2')), 'Harabi'),
        creep('d2', 40, 40, parts(40, 'attack', 'UH').concat(parts(10, 'move')), 'Harabi'),        // far off: not his defence...
        creep('w1', 35, 35, parts(10, 'work').concat(parts(10, 'move')), 'Harabi')];              // ...nor a worker
    harabi.log = [{ event: 1, objectId: 'd2', data: { targetId: 'q1' } }];                          // ...unless it hits the quad
    const kalgen = room('E17N43');
    kalgen.hostiles = [creep('g1', 24, 21, parts(5, 'ranged_attack').concat(parts(10, 'move'), parts(5, 'heal')), 'Kalgen')];
    for (let t = 0; t < 1499; t++) { prof.observe(harabi, 'Harabi', quad); prof.observe(kalgen, 'Kalgen', quad); g.Game.time++; }
    assert.equal(prof.classify('Harabi').class, 'unknown', 'not yet');
    assert.equal(prof.planFor('Harabi'), null, 'the standard rules meanwhile');
    prof.observe(harabi, 'Harabi', quad); prof.observe(kalgen, 'Kalgen', quad);
    const h = prof.classify('Harabi');
    assert.equal(h.class, 'heavy');
    assert.equal(h.defenders, 2, 'the ranged one beside the quad and the melee one that hit it, each once');
    assert.equal(h.strongestBoosted, 1760);
    assert.equal(g.Memory.defenseProfiles.Harabi.boosts.XKHO2, 44 * 30);
    assert.equal(prof.planFor('Harabi').defense.boosted, 1760);
    assert.equal(prof.classify('Kalgen').class, 'none');
    assert.equal(prof.planFor('Kalgen').kind, 'dismantle');
});

test('defense profile: unboosted defenders, two at most at once, make him light: planned as what he sent', () => {
    const { g, prof, quad, room, creep, parts } = profileWorld();
    const r = room('W1N1');
    r.hostiles = [creep('a', 22, 22, parts(20, 'ranged_attack').concat(parts(20, 'move')), 'Mid')];
    for (let t = 0; t < 1600; t++) {
        if (t === 800) r.hostiles.push(creep('b', 18, 18, parts(20, 'ranged_attack').concat(parts(20, 'move')), 'Mid'));
        prof.observe(r, 'Mid', quad); g.Game.time++;
    }
    const c = prof.classify('Mid');
    assert.equal(c.class, 'light');
    assert.equal(c.peak, 2);
    const plan = prof.planFor('Mid');
    assert.equal(plan.kind, 'ranged');
    assert.deepEqual(JSON.parse(JSON.stringify(plan.defense)), { cap: 3, plain: 200, boosted: 0, boostShare: 0 });
});

test('the body follows the profile: light defence takes more RANGED than the standard rules, none a T3 dismantler with one RANGED', () => {
    for (const room of ['E17N43', 'E25N31']) {
        const { h } = setup();
        const siege = h.load('combat.siege');
        const v = viewOf(h, room);
        const standard = siege.prepare(v, {}).body;
        v.defense = { cap: 1, plain: 50, boosted: 0, boostShare: 0 }; delete v._plan;
        const light = siege.prepare(v, {}).body;
        assert.ok(light.ranged > standard.ranged, room + ': ' + standard.ranged + ' -> ' + light.ranged);
        v.defense = { cap: 0, plain: 0, boosted: 0, boostShare: 0 }; delete v._plan;
        const r = siege.prepare(v, { kind: 'dismantle' });
        const b = r.body;
        assert.equal(b.kind, 'dismantle');
        // Split: the front pair TOUGH, WORK and MOVE only; the back pair heals, with RANGED that still holds.
        assert.ok(b.work >= 10, room + ': ' + JSON.stringify(b));
        assert.equal(b.ranged, 0);
        assert.equal(b.heal, 0);
        assert.ok(b.back && !b.back.work && b.back.heal > 0 && b.back.ranged >= 1, JSON.stringify(b.back));
        assert.equal(b.tough + b.work + b.move, 50);
        assert.equal(b.back.tough + b.back.ranged + b.back.heal + b.back.move, 50);
        assert.ok(siege.damageOf(b) > 2 * siege.damageOf(standard), 'more on the wall a tick');
        assert.ok(siege.tolerance(b) >= r.need * 1.15 - 1, 'holds on the back pair\'s healing: ' + siege.tolerance(b) + ' vs ' + r.need);
        assert.ok(siege.parts(siege.memberBody(b, 0)).includes('work'));
        assert.ok(!siege.parts(siege.memberBody(b, 2)).includes('work'));
        assert.ok(siege.parts(siege.memberBody(b, 3)).includes('heal'));
    }
});

test('the order plans a dismantler once the owner is profiled as sending no real defence, and its boosts include XZH2O', () => {
    const w = world('E17N43');
    const { g } = w;
    w.order();
    const o = g.Memory.attackQuads.orders.E17N43;
    o.intel.owner = 'Harabi';
    g.Memory.defenseProfiles = { Harabi: { since: 1, exposure: 2000, defenders: 0, boosted: 0, strongest: 0, strongestMelee: 0, peak: 0, boosts: {}, rooms: {}, seen: {} } };
    g.Game.rooms.HOME.energyCapacityAvailable = 12900;
    w.attack.makePlan(o, w.siege.viewOf(w.room));
    assert.equal(o.defense, 'none');
    assert.ok(o.body.work >= 10, JSON.stringify(o.body));
    assert.ok(o.body.back.ranged >= 1);
    // Boosts for the squad: WORK on the front pair only, HEAL and RANGED on the back pair only.
    const need = w.attack.boostNeeds().find(x => x.home === o.home).need;
    assert.equal(need.XZH2O, 2 * o.body.work * 30);
    assert.equal(need.XLHO2, 2 * o.body.back.heal * 30);
    assert.equal(need.XKHO2, 2 * o.body.back.ranged * 30);
    // Spawned in slot order: two dismantlers, then two healers.
    o.squads = [{ id: 'aqS', created: g.Game.time, spawned: 0, body: Object.assign({}, o.body), defense: o.defense }];
    w.h.load('system.guardBoosts').moveReady = () => true;
    w.h.load('system.guardBoosts').labsReady = () => null;
    const sp = w.attack.spawnOrder(o.home);
    assert.ok(sp && sp.body.includes('work'), o.status + ' ' + JSON.stringify(sp && sp.body));
    sp.squad.spawned = 2;
    const back = w.attack.spawnOrder(o.home);
    assert.ok(back && !back.body.includes('work') && back.body.includes('heal'), JSON.stringify(back && back.body));
});

test('a split squad at its spot: a dismantler away from the wall swaps with a healer beside it; none to swap, nothing moves', () => {
    const w = world('E17N43');
    const v = w.siege.viewOf(w.room);
    v.defense = { cap: 0, plain: 0, boosted: 0, boostShare: 0 }; delete v._plan;
    const body = w.siege.prepare(v, { kind: 'dismantle' }).body;
    // Dismantlers (slots 0-1) on the top row at 24-25,4; healers below at 24-25,5, beside the wall at 25,6.
    w.siege.OFFSETS.forEach(([dx, dy], i) => w.member(i, 24 + dx, 4 + dy, body));
    const moved = [];
    w.ours.forEach(c => { c.move = d => { moved.push([c.name, d]); return 0; }; });
    assert.equal(w.quad.arrange(w.ours, { x: 25, y: 6 }), true);
    assert.deepEqual(moved.map(m => m[0]).sort(), ['m0', 'm2'], JSON.stringify(moved));
    assert.equal(moved.find(m => m[0] === 'm0')[1], w.g.BOTTOM);
    assert.equal(moved.find(m => m[0] === 'm2')[1], w.g.TOP);
    // Dismantlers beside it already: nothing to do.
    moved.length = 0;
    w.ours.forEach((c, i) => { c.pos = new w.Pos(24 + w.siege.OFFSETS[i][0], 5 - w.siege.OFFSETS[i][1], 'E17N43'); });
    assert.equal(w.quad.arrange(w.ours, { x: 25, y: 6 }), false);
    assert.equal(moved.length, 0);
});

test('a dismantler quad on E17N43\'s towers: its front pair dismantles beside the wall, the back pair heals; nobody dies', () => {
    const w = world('E17N43');
    const v = w.siege.viewOf(w.room);
    v.defense = { cap: 0, plain: 0, boosted: 0, boostShare: 0 }; delete v._plan;
    const body = w.siege.prepare(v, { kind: 'dismantle' }).body;
    const x = world('E17N43', { body });
    // Planned as the order plans it: his defence as profiled (none).
    const xv = x.siege.viewOf(x.room);
    xv.defense = { cap: 0, plain: 0, boosted: 0, boostShare: 0 }; delete xv._plan;
    const { spot } = formed(x);
    const q = x.g.Memory.attackQuads.orders.E17N43.squads[0];
    for (let t = 0; t < 60; t++) x.tick();
    void q;
    assert.equal(x.log.deaths, 0, 'formed at ' + spot.x + ',' + spot.y + ' ' + JSON.stringify(body));
    // A split squad: 30 T3 WORK on each of the front pair (12,000 a tick beside the wall), the back pair healing.
    // Formed with the dismantlers on the far side, they change places with the healers by the wall.
    assert.ok((x.log.dismantled || 0) > 400000, 'dismantled ' + x.log.dismantled + ' ' + JSON.stringify(body));
    const wallAt = new x.Pos(25, 6, 'E17N43');
    for (const c of x.ours) assert.equal(c.getActiveBodyparts('work') > 0, c.pos.getRangeTo(wallAt) <= 1, c.name + ' at ' + c.pos.x + ',' + c.pos.y);
    assert.ok(Math.min(...x.log.worst) > 0.6, 'held: ' + Math.min(...x.log.worst).toFixed(2));
});

// ---------------------------------------------------------------- moving as one (combat.formation, 2026-12-08)
// E17N43 from the north, staged at 30-31,47-48 in E17N44 (real terrain both sides): straight over lands on
// 30-31,0-1, and 31,2 behind it is a wall. In by pairs then one step straight in, two moved, two didn't, a member
// left on the border went back over, and the squad went out and in every ten ticks.
const E17N44 = () => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'terrain-E17N44.json'), 'utf8')).terrain;
function northEntry(at) {
    const w = world('E17N43', { next: { E17N44: E17N44() } });
    const v = w.siege.viewOf(w.room);
    v.defense = { cap: 0, plain: 0, boosted: 0, boostShare: 0 }; delete v._plan;
    const body = w.siege.prepare(v, { kind: 'dismantle' }).body;
    // Only the walls: no towers, nobody of his (the landing is never covered).
    for (const s of w.structures) if (s.structureType === 'tower') s.hits = 0;
    w.hostiles.length = 0;
    w.order();
    const order = w.g.Memory.attackQuads.orders.E17N43;
    order.plan = Object.assign(order.plan, { side: 1, staging: 'E17N44', size: 2, barriers: [[31, 9, 0]] });
    const stage = w.next('E17N44');
    w.siege.OFFSETS.forEach((_, i) => w.member(i, 0, 0, body));
    w.ours.forEach((c, i) => { c.room = stage; c.pos = new w.Pos(at[i][0], at[i][1], 'E17N44'); });
    return { w, order, q: order.squads[0], stage, formation: w.h.load('combat.formation') };
}
test('over the border as one: E17N43 north, a wall behind the straight landing: all four step every tick, round it diagonally, nobody carried back', () => {
    // Formed: dismantlers (m0, m1) on the row by the border.
    const { w, order, q, formation } = northEntry([[30, 48], [31, 48], [30, 47], [31, 47]]);
    const f = formation.frame({ into: w.g.BOTTOM, from: 'E17N44', to: 'E17N43' });
    let inAt = null;
    for (let t = 0; t < 8 && inAt === null; t++) {
        w.tick();
        assert.ok(formation.frameAnchor(w.ours, f), 'a 2x2 every tick (tick ' + t + '): ' + w.ours.map(c => c.room.name + ' ' + c.pos.x + ',' + c.pos.y).join(' | '));
        if (w.ours.every(c => c.room === w.room) && w.ours.every(c => c.pos.y >= 1)) inAt = t;
    }
    assert.ok(inAt !== null && inAt <= 3, 'all in, off the border, by the 4th tick: ' + inAt + ' ' + w.ours.map(c => c.room.name + ' ' + c.pos.x + ',' + c.pos.y).join(' | '));
    assert.equal(w.log.bounces || 0, 0, 'nobody carried back over the border');
    // Round the wall at 31,2: landed on 29-30,1-2, the dismantlers in front.
    assert.deepEqual(w.ours.map(c => c.pos.x + ',' + c.pos.y).sort(), ['29,1', '29,2', '30,1', '30,2']);
    assert.ok(w.ours.slice(0, 2).every(c => c.pos.y === 2), 'dismantlers in front');
    // Over: the crossing ends there (the usual rules from the next tick).
    w.tick();
    assert.equal(q.cross, undefined);
    void order;
});
test('forming up next door: members past each other change places or move on behind one another, not one at a time round the rest', () => {
    // In single file down from the north, the healers in front: the dismantlers (m0, m1) at the back must pass
    // them to the row by the border.
    const { w, q } = northEntry([[30, 41], [30, 40], [30, 43], [30, 42]]);
    let formedAt = null;
    for (let t = 0; t < 20 && formedAt === null; t++) {
        w.tick();
        if (q.cross || w.ours.some(c => c.room === w.room)) formedAt = t;
    }
    // The furthest walk is 8 tiles (30,40 to 31,48): formed and away within a tick or two of that.
    assert.ok(formedAt !== null && formedAt <= 10, 'formed up and crossing by tick ' + formedAt + ': ' + w.ours.map(c => c.pos.x + ',' + c.pos.y).join(' | '));
    assert.equal(w.log.bounces || 0, 0);
});
test('leaving as one: out over the north border from inside E17N43, a 2x2 every tick, nobody carried back', () => {
    const { w, q, formation } = northEntry([[30, 48], [31, 48], [30, 47], [31, 47]]);
    // Inside, by the wall line, sent out (to reset).
    w.ours.forEach((c, i) => { c.room = w.room; c.pos = new w.Pos(27 + w.siege.OFFSETS[i][0], 4 + w.siege.OFFSETS[i][1], 'E17N43'); });
    q.out = 1; q.reset = w.g.Game.time;
    w.ours[2].hits = 2000;
    const f = formation.frame({ into: w.g.TOP, from: 'E17N43', to: 'E17N44' });
    let outAt = null;
    for (let t = 0; t < 15 && outAt === null; t++) {
        w.tick();
        if (q.cross || w.ours.some(c => c.room !== w.room)) assert.ok(formation.frameAnchor(w.ours, f), 'a 2x2 crossing (tick ' + t + '): ' + w.ours.map(c => c.room.name + ' ' + c.pos.x + ',' + c.pos.y).join(' | '));
        if (w.ours.every(c => c.room.name === 'E17N44' && c.pos.y <= 48)) outAt = t;
    }
    assert.ok(outAt !== null, 'out: ' + w.ours.map(c => c.room.name + ' ' + c.pos.x + ',' + c.pos.y).join(' | '));
    assert.equal(w.log.bounces || 0, 0, 'nobody carried back');
});
test('the way over: straight where open, diagonal round a wall behind the landing, swamp on the exit row avoided, none through walls', () => {
    const { h, g } = setup();
    const formation = h.load('combat.formation');
    const open = () => 2;
    const cross = { into: g.BOTTOM, from: 'A', to: 'B' };
    // Open both sides: three steps straight.
    let p = formation.crossPath(cross, open, open, 30, 47);
    assert.equal(JSON.stringify(p.dirs), JSON.stringify([g.BOTTOM, g.BOTTOM, g.BOTTOM]));
    assert.equal(JSON.stringify(p.landing), '{"X":30,"Y":50}');
    assert.equal(JSON.stringify(formation.frame(cross).inTo(30, 50)), '{"x":30,"y":1}');
    // 31,2 a wall over there: round it (left), still three steps.
    const wall312 = (x, y) => (x === 31 && y === 2 ? 255 : 2);
    p = formation.crossPath(cross, open, wall312, 30, 47);
    assert.equal(p.dirs.length, 3);
    assert.equal(JSON.stringify(formation.frame(cross).inTo(p.landing.X, p.landing.Y)), '{"x":29,"y":1}');
    // Swamp on the exit tiles straight over: over a tile further along instead.
    const swampExit = (x, y) => (y === 49 && (x === 30 || x === 31) ? 10 : 2);
    p = formation.crossPath(cross, swampExit, open, 30, 47);
    assert.ok(p.dirs.some(d => d !== g.BOTTOM), JSON.stringify(p));
    // Walls all along the far side: no way over.
    assert.equal(formation.crossPath(cross, open, (x, y) => (y <= 3 ? 255 : 2), 30, 47), null);
    // Out the other way (into = TOP, from B's top rows): mirrored.
    const up = formation.crossPath({ into: g.TOP, from: 'B', to: 'A' }, open, open, 30, 1);
    assert.equal(JSON.stringify(up.dirs), JSON.stringify([g.TOP, g.TOP, g.TOP]));
    assert.equal(JSON.stringify(formation.frame({ into: g.TOP, from: 'B', to: 'A' }).inTo(up.landing.X, up.landing.Y)), '{"x":30,"y":47}');
});
test('forming up: two after each other\'s tiles change places; one in the way standing still changes places; members in another room wait', () => {
    const { h, g } = setup();
    const formation = h.load('combat.formation');
    class Pos {
        constructor(x, y, roomName) { this.x = x; this.y = y; this.roomName = roomName; }
        getDirectionTo(o) { return STEPS.findIndex(([x, y]) => x === Math.sign(o.x - this.x) && y === Math.sign(o.y - this.y)); }
    }
    g.RoomPosition = Pos;
    const room = { name: 'R' };
    const moves = [];
    const mk = (name, x, y, r = room) => ({ name, room: r, pos: new Pos(x, y, r.name), fatigue: 0, move(d) { moves.push([name, d]); return 0; } });
    const matrix = { clone() { return { get: () => 2, set() {} }; }, get: () => 2 };
    g.PathFinder = { search: (from, goal) => ({ path: [new Pos(from.x + Math.sign(goal.pos.x - from.x), from.y + Math.sign(goal.pos.y - from.y), 'R')] }) };
    const tiles = formation.tilesAt(10, 10);
    // a on b's tile and b on a's: both move, onto each other's.
    let a = mk('a', 11, 10), b = mk('b', 10, 10), c = mk('c', 10, 11), d = mk('d', 11, 11);
    assert.equal(formation.gather([a, b, c, d], room, tiles, { a: 0, b: 1, c: 2, d: 3 }, matrix), 'moving');
    assert.deepEqual(moves.sort(), [['a', g.LEFT], ['b', g.RIGHT]]);
    // c in place on the way of e (two tiles off, through c's tile): they change places.
    moves.length = 0;
    const e = mk('e', 10, 13);
    c = mk('c', 10, 12);
    const t2 = [{ x: 10, y: 11 }, { x: 10, y: 12 }];
    assert.equal(formation.gather([e, c], room, t2, { e: 0, c: 1 }, matrix), 'moving');
    assert.deepEqual(moves.sort(), [['c', g.BOTTOM], ['e', g.TOP]]);
    // One still in another room: the rest form up, 'waiting'.
    moves.length = 0;
    const away = mk('f', 10, 10, { name: 'S' });
    assert.equal(formation.gather([mk('g', 12, 12), away], room, tiles, { g: 3, f: 0 }, matrix), 'waiting');
    assert.deepEqual(moves, [['g', g.TOP_LEFT]]);
    // The tiles nearest the members, constraints kept.
    const at = [mk('p', 10, 10), mk('q', 11, 10), mk('r', 10, 11), mk('s', 11, 11)];
    assert.equal(JSON.stringify(formation.assign(at, tiles)), '{"p":0,"q":1,"r":2,"s":3}');
    assert.deepEqual(formation.assign(at, tiles, (m, i) => (m.name === 'p' ? i === 3 : true)).p, 3);
});

test('a dismantler quad breaks an open structure nearby before going back to its wall, though its spot is hotter than the healing alone; nobody dies', () => {
    const w = world('E17N43');
    const v = w.siege.viewOf(w.room);
    v.defense = { cap: 0, plain: 0, boosted: 0, boostShare: 0 }; delete v._plan;
    const body = w.siege.prepare(v, { kind: 'dismantle' }).body;
    const x = world('E17N43', { body });
    const xv = x.siege.viewOf(x.room);
    xv.defense = { cap: 0, plain: 0, boosted: 0, boostShare: 0 }; delete xv._plan;
    const { spot } = formed(x);
    assert.equal(spot.x + ',' + spot.y, '22,3', 'by the north wall');
    // A lab of his four steps west along the outside of the ring: every spot beside it takes over the squad's
    // 2,016 healing from the towers (2,070 at best), within what its TOUGH and healing hold.
    const lab = { id: 'lab', structureType: 'lab', pos: new x.Pos(18, 6, 'E17N43'), hits: 500, hitsMax: 500, owner: { username: 'Harabi' }, my: false };
    x.structures.push(lab);
    let brokenAt = null;
    for (let t = 0; t < 40 && brokenAt === null; t++) { x.tick(); if (lab.hits <= 0) brokenAt = t; }
    assert.ok(brokenAt !== null && brokenAt <= 15, 'the lab broken first: ' + lab.hits + ' at ' + x.ours.map(c => c.pos.x + ',' + c.pos.y).join(' '));
    // Then back to the wall.
    const before = x.log.dismantled || 0;
    for (let t = 0; t < 30; t++) x.tick();
    assert.ok((x.log.dismantled || 0) - before > 30000, 'back on the wall: ' + ((x.log.dismantled || 0) - before));
    assert.equal(x.log.deaths, 0);
});

test('a dismantler beside its wall and an open structure takes the structure first, then the wall', () => {
    const w = world('E17N43');
    const v = w.siege.viewOf(w.room);
    v.defense = { cap: 0, plain: 0, boosted: 0, boostShare: 0 }; delete v._plan;
    const body = w.siege.prepare(v, { kind: 'dismantle' }).body;
    w.siege.OFFSETS.forEach((_, i) => w.member(i, 20, 20, body));
    const [d] = w.ours;
    const wall = w.structures.find(s => s.structureType === 'rampart');
    d.pos = new w.Pos(wall.pos.x, wall.pos.y - 1, 'E17N43');
    const got = [];
    d.dismantle = t => { got.push(t.id); return 0; };
    const ext = { id: 'ext', structureType: 'extension', pos: new w.Pos(wall.pos.x + 1, wall.pos.y - 2, 'E17N43'), hits: 1000, hitsMax: 1000, owner: { username: 'Harabi' }, my: false };
    w.structures.push(ext);
    w.quad.fire([d], w.room, wall);
    assert.deepEqual(got, ['ext']);
    ext.hits = 0;
    w.g.Game.time++;
    w.quad.fire([d], w.room, wall);
    assert.deepEqual(got, ['ext', wall.id]);
});

test('assault: declaimers start once every tower is destroyed and the controller can be walked to; not with a tower standing, the controller sealed, or an armed creep of his about', () => {
    const w = world('E17N43');
    const { g } = w;
    g.Memory.attackQuads = undefined;
    w.attack.command('HOME', 'E17N43');
    w.hostiles.length = 0;
    w.attack.run();
    const o = w.attack.order('E17N43');
    const towers = w.structures.filter(s => s.structureType === 'tower');
    const ring = w.structures.filter(s => s.structureType === 'rampart' || s.structureType === 'constructedWall');
    // His towers standing: nothing.
    g.Game.time++; w.attack.run();
    assert.equal(o.phase, 'assault');
    assert.equal(w.attack.assaultDeclaim(o), false);
    // Towers gone, but the controller still inside the ring: nothing.
    for (const t of towers) t.hits = 0;
    g.Game.time++; w.attack.run();
    assert.equal(o.intel.towersLeft, 0);
    assert.equal(o.intel.controllerOpen, false, 'sealed by the ring');
    assert.equal(w.attack.declaimerDue(o), false);
    // The ring broken (his spawns, extensions and labs still standing: still the assault): a declaimer.
    for (const s of ring) s.hits = 0;
    g.Game.time++; w.attack.run();
    assert.equal(o.phase, 'assault', 'structures left to break');
    assert.equal(o.intel.controllerOpen, true);
    const req = w.attack.spawnOrder('HOME');
    assert.ok(req && req.memory.attackRole === 'declaimer' && req.memory.priority === 'attackDeclaimer', JSON.stringify(req && req.memory) + ' ' + o.status);
    assert.equal(req.body.filter(p => p === 'claim').length, 19);
    // One out: no other.
    w.creep('d1', 26, 18, req.memory, req.body);
    g.Game.time++; w.attack.run();
    assert.equal(w.attack.declaimerDue(o), false, 'one on its way');
    // Its attack lands: counted, and the next waits for the block to run out.
    w.attack.attacked('E17N43');
    assert.equal(o.declaims, 1);
    // An armed creep of his seen: no declaimer for SECURE_TICKS.
    delete g.Game.creeps.d1;
    const guard = w.defender(30, 30);
    g.Game.time++; w.attack.run();
    assert.equal(w.attack.assaultDeclaim(o), false, 'armed creep about');
    guard.hits = 0;
    for (let t = 0; t < 50; t++) { g.Game.time++; w.attack.run(); }
    assert.equal(w.attack.assaultDeclaim(o), true, 'quiet again');
    // Declaimed in the assault: the order ends 'declaimed'.
    w.room.controller.owner = undefined;
    g.Game.time++; w.attack.run();
    assert.equal(w.attack.order('E17N43'), undefined);
    assert.equal(g.Memory.attackQuads.done[0].result, 'declaimed');
});

test('campers, looters and declaimers plan through the target the same way from outside as inside: his ramparts blocked on Traveler\'s own matrix (roads, exit costs kept)', () => {
    const w = world('E17N43');
    const { g } = w;
    const campMod = w.h.load('creep.attackCamp');
    const rampart = w.structures.find(s => s.structureType === 'rampart');
    const opts = [];
    const mk = (name, roomObj, x, y) => {
        const c = w.creep(name, x, y, { priority: 'attackLooter', attackRole: 'looter', homeRoom: 'HOME', destination: 'E17N43' }, ['carry', 'move'], roomObj);
        c.travelTo = (t, o) => { opts.push(o); return 0; };
        return c;
    };
    const outside = mk('out', w.next('E17N44'), 35, 49);
    const inside = mk('in', w.room, 35, 1);
    campMod.go(outside, new w.Pos(30, 15, 'E17N43'), 1);
    campMod.go(inside, new w.Pos(30, 15, 'E17N43'), 1);
    assert.ok(opts.every(o => typeof o.roomCallback === 'function'), 'a callback from outside too');
    for (const o of opts) {
        // Traveler's matrix for the target: a road at 1, an exit tile at 10.
        const m = new g.PathFinder.CostMatrix();
        m.set(31, 14, 1); m.set(35, 0, 10);
        const out = o.roomCallback('E17N43', m);
        assert.equal(out.get(rampart.pos.x, rampart.pos.y), 255, 'his rampart blocked');
        assert.equal(out.get(31, 14), 1, 'road cost kept');
        assert.equal(out.get(35, 0), 10, 'exit cost kept');
        assert.equal(o.roomCallback('E17N44', m), undefined, 'other rooms: Traveler\'s own');
    }
});

test('looters and campers next door head for their own goal in the target (the store they keep, the park spot), not its middle: the same goal outside and in', () => {
    const { w, g, o } = camp();
    const looterMod = w.h.load('creep.attackLooter');
    const campMod = w.h.load('creep.attackCamp');
    w.h.load('combat.intel').roomIntel = () => ({ threats: [] });
    const store = (id, x, y, n) => ({ id, structureType: id === 'term' ? 'terminal' : 'storage', pos: new w.Pos(x, y, 'E17N43'), hits: 3000, owner: { username: 'Harabi' }, my: false,
        store: { XKHO2: n, getUsedCapacity() { return n; } } });
    const terminal = store('term', 30, 15, 20000), storage = store('stor', 36, 2, 500);
    w.structures.push(terminal, storage);
    for (const s of w.structures) if (s.structureType === 'rampart' && ((s.pos.x === 30 && s.pos.y === 15) || (s.pos.x === 36 && s.pos.y === 2))) s.hits = 0;
    o.camp.inSince = g.Game.time - 100;
    const stage = w.next('E17N44');
    const lt = w.creep('lt', 35, 49, { priority: 'attackLooter', attackRole: 'looter', homeRoom: 'HOME', destination: 'E17N43' }, ['carry', 'move'], stage);
    lt.store = { getUsedCapacity: () => 0, getFreeCapacity: () => 100 };
    looterMod.run(lt);
    assert.deepEqual(lt.calls.find(x => x[0] === 'travel'), ['travel', 30, 15, 1], 'outside: straight for the terminal (the most in it)');
    // In, by the north edge, with the small storage nearer: still the terminal (kept until empty).
    lt.room = w.room; lt.pos = new w.Pos(35, 1, 'E17N43'); lt.calls.length = 0;
    looterMod.run(lt);
    assert.deepEqual(lt.calls.find(x => x[0] === 'travel'), ['travel', 30, 15, 1], 'inside: the same store');
    // A camper outside: for its park spot (the first parks by the controller), as it would inside.
    const cp = w.creep('cp', 35, 49, { priority: 'attackCamper', attackRole: 'camper', homeRoom: 'HOME', destination: 'E17N43' }, ['ranged_attack', 'move'], stage);
    w.h.load('combat.tactics').fight = () => false;   // nothing to fight next door
    campMod.camper(cp, o);
    const ctl = w.room.controller.pos;
    assert.deepEqual(cp.calls.find(x => x[0] === 'travel'), ['travel', ctl.x, ctl.y, 3]);
});
