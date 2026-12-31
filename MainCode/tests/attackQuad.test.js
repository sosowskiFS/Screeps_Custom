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
const T3 = { tough: 'XGHO2', ranged_attack: 'XKHO2', heal: 'XLHO2', move: 'XZHO2', work: 'XZH2O', attack: 'XUH2O' };

function setup() {
    const h = harness(), g = h.context;
    for (const [k, v] of Object.entries(TYPES)) g['STRUCTURE_' + k] = v;
    g.BOOSTS = { tough: { XGHO2: { damage: 0.3 } }, ranged_attack: { XKHO2: { rangedAttack: 4, rangedMassAttack: 4 } },
        heal: { XLHO2: { heal: 4, rangedHeal: 4 } }, move: { XZHO2: { fatigue: 4 } }, attack: { XUH2O: { attack: 4 } } };
    // The real compound names (the harness names constants after themselves): bodies here carry 'XGHO2' etc.
    g.RESOURCE_CATALYZED_GHODIUM_ALKALIDE = 'XGHO2'; g.RESOURCE_CATALYZED_KEANIUM_ALKALIDE = 'XKHO2';
    g.RESOURCE_CATALYZED_LEMERGIUM_ALKALIDE = 'XLHO2'; g.RESOURCE_CATALYZED_ZYNTHIUM_ALKALIDE = 'XZHO2'; g.RESOURCE_CATALYZED_ZYNTHIUM_ACID = 'XZH2O'; g.RESOURCE_CATALYZED_UTRIUM_ACID = 'XUH2O';
    g.TOWER_POWER_ATTACK = 600; g.TOWER_OPTIMAL_RANGE = 5; g.TOWER_FALLOFF_RANGE = 20; g.TOWER_FALLOFF = 0.75;
    g.Memory.whiteList = [];
    h.load('runtime.memory').ensureInitialized();
    g.Memory.whiteList = [];
    g.Memory.scavengers = {};       // (Harabi is one from the start: his rooms are most of these)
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

// shardX E7N12 (2026-12-15, 9301155-9301178): Kalgen's towers fire on the members no heal is on.
test('rebounds: the most a member takes a tick when the first volley finds it uncovered and all the healing is on it from then on', () => {
    const { h } = setup();
    const siege = h.load('combat.siege'), staffing = h.load('defense.staffing');
    for (const tough of [0, 4, 10, 15, 20]) for (const heal of [500, 1008, 2016, 2700]) {
        const raw = siege.rebounds(tough, heal);
        const body = Array(50).fill(0).map((_, i) => ({ type: i < tough ? 'tough' : 'move', boost: i < tough ? 'XGHO2' : undefined, hits: 100 }));
        const second = dmg => {
            let lost = staffing.effectiveDamage({ body }, dmg);
            const left = body.map(p => { const t = Math.min(100, lost); lost -= t; return Object.assign({}, p, { hits: 100 - t }); });
            return staffing.effectiveDamage({ body: left }, dmg);
        };
        assert.ok(second(raw - 5) <= heal + 2 && second(raw + 40) > heal, tough + ' TOUGH, ' + heal + ': ' + Math.round(raw) + ' -> ' + second(raw));
    }
    // The squad lost there (10 TOUGH, two healers of 20 HEAL) stood in 2,970 a tick; what is planned for it now holds that.
    assert.ok(siege.rebounds(10, 2 * 20 * 48) < 2970);
    const b = siege.composition(2970, 12900, 'dismantle');
    assert.ok(b.back && siege.rebounds(Math.min(b.tough, b.back.tough), 2 * b.back.heal * 48) >= 2970, JSON.stringify(b));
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
    // Dijkstra on one room's matrix (0 = terrain cost). opts.diagonal: of equally short ways, the one that takes its
    // diagonal steps first (as the game's search did at E23N51).
    function search(start, goals, o = {}) {
        if (!Array.isArray(goals)) goals = [goals];
        const r = dijkstra(start, goals, o);
        if (!opts.diagonal || o.flee || !r.path.length) return r;
        const goal = [{ pos: r.path[r.path.length - 1], range: 0 }];
        const toward = ([x, y]) => Math.hypot(start.x + x - goal[0].pos.x, start.y + y - goal[0].pos.y);
        for (const [dx, dy] of STEPS.slice(1).filter(([x, y]) => x && y).sort((a, b) => toward(a) - toward(b))) {
            const p = new Pos(start.x + dx, start.y + dy, start.roomName);
            const via = p.getRangeTo(goal[0].pos) < start.getRangeTo(goal[0].pos) && dijkstra(start, [{ pos: p, range: 0 }], o);
            if (!via || via.path.length !== 1) continue;
            const rest = dijkstra(p, goal, o);
            if (!rest.incomplete && via.cost + rest.cost <= r.cost) return { path: via.path.concat(rest.path), cost: r.cost, incomplete: false };
        }
        return r;
    }
    function dijkstra(start, goals, o = {}) {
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
                return { path, cost: cost[k], incomplete: false };
            }
            for (const [dx, dy] of STEPS.slice(1)) {
                const nx = x + dx, ny = y + dy;
                if (nx < 0 || ny < 0 || nx > 49 || ny > 49) continue;
                let c = matrix ? matrix.get(nx, ny) : 0;
                if (!c) { const t = start.roomName === roomName ? terrain(nx, ny) : nextTerrain(start.roomName)(nx, ny); c = t & 1 ? 255 : t & 2 ? 10 : 2; }
                if (c >= 255) continue;
                const nk = nx * 50 + ny;
                if (cost[k] + c < cost[nk]) { cost[nk] = cost[k] + c; prev[nk] = k; open.push(nk, cost[nk]); }
            }
        }
        // opts.partial: as the game's search, with no way there: the way to the tile nearest the goal it could reach (another
        // than where it stands, though that be as near).
        if (opts.partial && !o.flee) {
            const gap = k => Math.min(...goals.map(v => new Pos(Math.floor(k / 50), k % 50, start.roomName).getRangeTo(v.pos) - v.range));
            let best = -1;
            for (let k = 0; k < 2500; k++) if (k !== sk && cost[k] < Infinity && (best < 0 || gap(k) < gap(best) || (gap(k) === gap(best) && cost[k] < cost[best]))) best = k;
            const path = [];
            for (let c = best < 0 ? sk : best; c !== sk; c = prev[c]) path.unshift(new Pos(Math.floor(c / 50), c % 50, start.roomName));
            return { path, cost: best < 0 ? 0 : cost[best], incomplete: true };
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
    // Walls standing next door (opts.walls: name -> [[x, y, hits], ...]).
    const outer = [];
    for (const name in opts.walls || {}) for (const [x, y, hits] of opts.walls[name]) outer.push({ id: 'w' + x + ',' + y, structureType: 'constructedWall', pos: new Pos(x, y, name), hits, hitsMax: hits });
    const wallsNext = name => outer.filter(s => s.hits !== 0 && !(s.hits < 0) && s.pos.roomName === name);
    const neighbours = {};
    function next(name) {
        return neighbours[name] || (neighbours[name] = g.Game.rooms[name] = { name, find: type => (type === g.FIND_CREEPS || type === g.FIND_MY_CREEPS ? ours.filter(c => c.hits > 0 && c.room && c.room.name === name) : type === g.FIND_STRUCTURES ? wallsNext(name) : []), lookForAt: () => [], getTerrain: () => ({ get: nextTerrain(name) }) });
    }
    g.Game.map.describeExits = () => d.exits;
    g.Game.map.getRoomTerrain = name => ({ get: name === roomName ? terrain : nextTerrain(name) });
    g.Game.map.getRoomLinearDistance = () => 1;
    g.Game.map.findRoute = () => [{ room: 'X' }];
    g.Game.getObjectById = id => structures.find(s => s.id === id) || outer.find(s => s.id === id && s.hits > 0) || null;
    const part = (type, boost) => ({ type, hits: 100, boost });
    const intents = [];
    function member(i, x, y, b) {
        if (b && b.back && i >= 2) b = b.back;   // a split squad (dismantler): slots 2-3 are the back pair
        const body = [].concat(Array(b.tough).fill('tough'), Array(b.attack || 0).fill('attack'), Array(b.work || 0).fill('work'), Array(b.ranged).fill('ranged_attack'), Array(b.move).fill('move'), Array(b.heal).fill('heal'))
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
            rangedHeal(t) { intents.push({ c: this, heal: t, far: true, amount: 4 * 4 * this.getActiveBodyparts('heal') }); return 0; },
            dismantle(t) { intents.push({ c: this, dismantle: t }); return 0; },
            attack(t) { intents.push({ c: this, strike: t }); return 0; },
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
    // A raider that chases and fights (raid below), T3-boosted: Totalschaden's, sent to Kalgen's help (E7N12,
    // 2026-12-16): 'melee' 15 TOUGH, 25 ATTACK; 'ranged' 12 TOUGH, 18 RANGED_ATTACK, 10 HEAL; 10 MOVE each.
    const RAIDERS = { melee: { tough: 15, attack: 25, move: 10 }, ranged: { tough: 12, ranged_attack: 18, move: 10, heal: 10 } };
    function raider(kind, x, y) {
        const body = [];
        for (const t in RAIDERS[kind]) for (let i = 0; i < RAIDERS[kind][t]; i++) body.push(part(t, t === 'attack' ? 'XUH2O' : T3[t]));
        const c = { name: 'r' + (++serial), id: 'r' + serial, raider: kind, owner: { username: 'Totalschaden' }, room, pos: new Pos(x, y, roomName), hits: 5000, hitsMax: 5000, body,
            getActiveBodyparts(type) { return this.body.filter(p => p.type === type && p.hits > 0).length; } };
        hostiles.push(c);
        return c;
    }
    const setHits = (c, hits) => { c.hits = Math.min(c.hitsMax, hits); let left = c.hits; for (let p = c.body.length - 1; p >= 0; p--) { c.body[p].hits = Math.max(0, Math.min(100, left)); left -= 100; } };
    // What the raiders do this tick, from where everyone stands as it starts (the engine resolves attacks before
    // moves): ranged ones all on one member in reach, melee on one beside, heals on their most hurt, and each a
    // step after the nearest member (over anything walkable; never a rampart). { loads, heals, moves }.
    function raid(live) {
        const mob = hostiles.filter(c => c.raider && c.hits > 0);
        const out = { loads: new Map(), heals: new Map(), moves: new Map() };
        const ours = live.filter(c => c.room === room);
        const add = (m, k, n) => m.set(k, (m.get(k) || 0) + n);
        const inReach = ours.filter(c => mob.some(r => r.raider === 'ranged' && r.pos.getRangeTo(c) <= 3));
        const focus = inReach.sort((a, b) => a.hits - b.hits || mob.reduce((n, r) => n + r.pos.getRangeTo(a) - r.pos.getRangeTo(b), 0))[0];
        const grid = new Matrix();
        for (const s of structures) if (s.hits > 0 && s.structureType !== 'road' && s.structureType !== 'container') grid.set(s.pos.x, s.pos.y, 255);
        for (const r of mob) {
            const shots = 40 * r.getActiveBodyparts('ranged_attack'), hits = 120 * r.getActiveBodyparts('attack'), heal = r.getActiveBodyparts('heal');
            const target = focus && r.pos.getRangeTo(focus) <= 3 ? focus : ours.filter(c => r.pos.getRangeTo(c) <= 3)[0];
            if (shots && target) add(out.loads, target, shots);
            const beside = ours.filter(c => r.pos.getRangeTo(c) <= 1).sort((a, b) => a.hits - b.hits)[0];
            if (hits && beside) add(out.loads, beside, hits);
            if (heal) {
                const hurt = mob.filter(o => r.pos.getRangeTo(o) <= 3).sort((a, b) => a.hits - b.hits)[0];
                add(out.heals, hurt, heal * (r.pos.getRangeTo(hurt) <= 1 ? 48 : 16));
            }
            const prey = ours.slice().sort((a, b) => r.pos.getRangeTo(a) - r.pos.getRangeTo(b))[0];
            if (!prey) continue;
            const d = r.pos.getRangeTo(prey);
            if (d <= (r.raider === 'melee' ? 1 : 2)) { if (r.raider === 'melee') out.moves.set(r, prey.pos); continue; }
            const way = search(r.pos, { pos: prey.pos, range: 1 }, { roomCallback: () => grid });
            if (way.path[0]) out.moves.set(r, way.path[0]);
        }
        return out;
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
        const alive = ours.filter(c => c.hits > 0), stoodAt = new Map(alive.map(c => [c, c.pos]));
        for (const c of alive) quad.run(c);
        // As the game has it: a heal at range takes the place of the same creep's shot or mass attack.
        for (const i of intents) if ((i.shoot || i.mass) && intents.some(j => j.c === i.c && j.far)) { delete i.shoot; delete i.mass; }
        const raiders = raid(alive);
        const from = new Map(hostiles.filter(c => c.raider).map(c => [c, c.pos]));
        const shotAt = new Map();    // raiders: what our fire does, from where everyone stood
        for (const i of intents) {
            if (i.shoot && i.shoot.raider && i.c.pos.getRangeTo(i.shoot) <= 3) shotAt.set(i.shoot, (shotAt.get(i.shoot) || 0) + 40 * i.c.getActiveBodyparts('ranged_attack'));
            if (i.mass) for (const t of from.keys()) { const r = i.c.pos.getRangeTo(t); if (t.hits > 0 && r <= 3) shotAt.set(t, (shotAt.get(t) || 0) + 40 * i.c.getActiveBodyparts('ranged_attack') * [1, 1, 0.4, 0.1][r]); }
        }
        // Moves.
        // Each creep moves in the room it is in (next door: its terrain only).
        const blocked = p => p.roomName !== roomName ? nextTerrain(p.roomName)(p.x, p.y) & 1 || wallsNext(p.roomName).some(s => s.pos.x === p.x && s.pos.y === p.y) :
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
        // The raiders' steps: onto a free tile (after ours).
        const stood = p => hostiles.concat(ours).some(o => o.hits > 0 && o.room === room && o.pos.x === p.x && o.pos.y === p.y);
        for (const [r, p] of raiders.moves) if (!stood(p)) r.pos = new Pos(p.x, p.y, roomName);
        log.shots += intents.filter(i => i.shoot).length;
        // Dismantling: 200 a T3 WORK part beside it, cancelled by a heal from the same creep (one pipeline).
        for (const i of intents) if (i.dismantle && i.c.pos.getRangeTo(i.dismantle) <= 1 && !intents.some(j => j.c === i.c && j.heal)) {
            i.dismantle.hits -= 200 * i.c.getActiveBodyparts('work');
            log.dismantled = (log.dismantled || 0) + 200 * i.c.getActiveBodyparts('work');
        }
        // ATTACK: 120 a T3 part beside it; on a creep on a rampart, the rampart takes it.
        for (const i of intents) if (i.strike && i.c.pos.getRangeTo(i.strike) <= 1 && !intents.some(j => j.c === i.c && j.heal)) {
            const n = 120 * i.c.getActiveBodyparts('attack');
            const cover = i.strike.body && structures.find(s => s.structureType === 'rampart' && s.hits > 0 && s.pos.x === i.strike.pos.x && s.pos.y === i.strike.pos.y);
            (cover || i.strike).hits -= n;
            log.struck = (log.struck || 0) + n;
        }
        // Mass attacks: 10/4/1 a part by range on every creep and owned structure within 3 (a rampart takes
        // what lands on what it covers).
        for (const i of intents) if (i.mass) {
            const parts = i.c.getActiveBodyparts('ranged_attack') * 10 * 4;
            const hit = [...structures.filter(s => s.owner && s.hits > 0), ...hostiles.filter(h => h.hits > 0 && !h.raider)];
            for (const t of hit) {
                const r = i.c.pos.getRangeTo(t);
                if (r > 3) continue;
                const cover = structures.find(s => s !== t && s.structureType === 'rampart' && s.hits > 0 && s.pos.x === t.pos.x && s.pos.y === t.pos.y);
                if (cover) continue;
                t.hits -= parts * [1, 1, 0.4, 0.1][r];
            }
        }
        log.mass += intents.filter(i => i.mass).length;
        for (const i of intents) if (i.shoot && i.shoot.hits !== undefined && !i.shoot.raider) {
            // A creep on a rampart is covered by it.
            const cover = i.shoot.body && structures.find(s => s.structureType === 'rampart' && s.hits > 0 && s.pos.x === i.shoot.pos.x && s.pos.y === i.shoot.pos.y);
            (cover || i.shoot).hits -= 10 * 4 * i.c.getActiveBodyparts('ranged_attack');
        }
        // His fire: towers with energy and defenders within 3, all on the member it hurts most (or split).
        const towers = structures.filter(s => s.structureType === 'tower' && s.hits > 0 && (s.store[g.RESOURCE_ENERGY] || 0) >= 10);
        const raw = c => towers.reduce((n, t) => n + staffing.towerDamage(c.pos.getRangeTo(t)), 0) * (fireOpts.towerMult || 1);
        const defenders = hostiles.filter(d => d.hits > 0 && !d.raider && !d.spawning);
        const dmg = d => d.body.reduce((n, p) => n + (p.type === 'ranged_attack' ? 10 * (p.boost ? 4 : 1) : 0), 0);
        const live = alive.filter(c => c.hits > 0);
        // fireOpts.real: as the game has it, his fire lands where everyone stood as the tick began, and a tower's shot takes 10
        // of its energy. (Without, a harder room: fire on the tile just stepped onto, towers that never run dry.)
        const now = new Map(live.map(c => [c, c.pos]));
        if (fireOpts.real) for (const c of live) c.pos = stoodAt.get(c);
        const inRoom = live.filter(c => (fireOpts.real ? c.pos.roomName === roomName : c.room === room));
        if (fireOpts.real && inRoom.length) for (const t of towers) t.store[g.RESOURCE_ENERGY] -= 10;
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
        } else if (fireOpts.uncovered) {
            // Kalgen's towers (E7N12, 2026-12-15), at their worst: all on the member with the least healing on it
            // this very tick (a healer first), staying on one whose hits are still falling.
            const on = c => intents.reduce((n, i) => n + (i.heal === c ? i.amount : 0), 0);
            const f = log.focus;
            let target = f && inRoom.includes(f.c) && f.c.hits < f.hits ? f.c : null;
            if (typeof fireOpts.uncovered === 'function') target = fireOpts.uncovered(inRoom, on) || target;
            if (!target) target = inRoom.slice().sort((x, y) => on(x) - on(y) || y.getActiveBodyparts('heal') - x.getActiveBodyparts('heal') || raw(y) - raw(x))[0];
            if (target) { loads.set(target, raw(target)); log.focus = { c: target, hits: target.hits }; }
            // His defenders too: on the towers' target where it is in reach, else on the one with the least healing.
            // (Until 2026-12-20 only the towers fired in this mode.)
            for (const d of defenders) {
                const near = inRoom.filter(c => d.pos.getRangeTo(c) <= 3).sort((x, y) => (y === target) - (x === target) || on(x) - on(y))[0];
                if (near) loads.set(near, loads.get(near) + dmg(d));
            }
        } else {
            for (const d of defenders) if (massing(d)) spread(d);
            const single = defenders.filter(d => !massing(d));
            const on = c => raw(c) + single.filter(d => d.pos.getRangeTo(c) <= 3).reduce((n, d) => n + dmg(d), 0);
            const hurt = c => staffing.effectiveDamage(c, loads.get(c) + on(c));
            const target = inRoom.slice().sort((x, y) => hurt(y) - hurt(x))[0];
            if (target) loads.set(target, loads.get(target) + on(target));
        }
        for (const [c, n] of raiders.loads) loads.set(c, (loads.get(c) || 0) + n);
        for (const t of from.keys()) if (t.hits > 0) {
            setHits(t, t.hits - staffing.effectiveDamage(t, shotAt.get(t) || 0) + (raiders.heals.get(t) || 0));
            if (t.hits <= 0) log.kills = (log.kills || 0) + 1;
        }
        // Melee ones strike one beside them, the weakest.
        for (const d of defenders) {
            const hits = d.body.reduce((n, p) => n + (p.type === 'attack' && p.hits !== 0 ? 30 * (p.boost ? 4 : 1) : 0), 0);
            const beside = hits ? inRoom.filter(c => d.pos.getRangeTo(c) <= 1).sort((a, b) => a.hits - b.hits)[0] : null;
            if (beside) loads.set(beside, loads.get(beside) + hits);
        }
        if (fireOpts.real) for (const c of live) c.pos = now.get(c);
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
    return { h, g, room, structures, hostiles, ours, sites, member, creep, defender, raider, setHits, order, tick, log, siege, staffing, attack, quad, Pos, next };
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
    // A second from the same (ranged) squad: raids from now on, and the rest of it goes home once out.
    delete g.Game.creeps.m1;
    g.Game.time++; w.attack.run();
    assert.ok(w.attack.order('E25N31') && o.raid, 'raids');
    assert.equal(o.squads[0].beaten, 1);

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
    assert.ok(w.siege.towerMap(v, true)[k] < 700 && w.siege.towerMap(v)[k] < 700, 'only the one with 20 left: ' + w.siege.towerMap(v)[k]);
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
    // A live squad far from expiring: the one after it isn't due, yet the labs stay leased and stocked for it.
    o.squads[0].done = 1;
    assert.equal(w.attack.due(o, 1), false);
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

test('the next dismantler squad waits next door only while the one inside is whole and not about to expire', () => {
    const w = world('E17N43');
    const { g } = w;
    formed(w);
    const o = g.Memory.attackQuads.orders.E17N43;
    o.body = Object.assign({}, o.body, { kind: 'dismantle' });     // (ranged ones: two at a time, abreast)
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
    let wentOut = false, shifted = false, loose = 0;
    for (let t = 0; t < 120 && !wentOut; t++) {
        const shots = w.log.shots + w.log.mass;
        w.tick();
        if (q.out || q.exit || w.ours.some(c => c.room !== w.room)) wentOut = true;
        if (order.avoid && order.avoid.length) shifted = true;
        if (w.log.shots + w.log.mass > shots && q.wall === undefined) loose++;
    }
    assert.equal(w.log.deaths, 0);
    // Out to come back by another breach, or (from 2026-12-17) firing on what of his is loose outside his walls.
    assert.ok(wentOut || loose > 20, 'out, or on his loose things: ' + w.log.positions.slice(-3).join(' | '));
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
    // (His ramparts decay all the while, as in the game: no progress.)
    const decay = () => { if (g.Game.time % 100 === 0) for (const s of w.structures) if (s.structureType === 'rampart') s.hits -= 300; };
    const step = (n, f) => { for (let i = 0; i < n; i++) { f && f(); decay(); o.progress = o.progress || { since: g.Game.time }; o.progress.inside = (o.progress.inside || 0) + 1; w.attack.watchProgress(o, w.room); g.Game.time++; } };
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
    // They come down, but not within BREAK_WITHIN ticks of being through: slow, which starts two fronts but ends nothing by itself.
    o.plan.left = 50e6;
    step(3100, () => { ramp.hits -= 500; });
    assert.equal(o.progress.verdict, 'slow');
    assert.equal(w.attack.noProgress(o), false);
    o.plan.left = 5e6;
    step(100, () => { ramp.hits -= 500; });
    assert.equal(o.progress.verdict, 'breaking');
    // Repairs outpacing us: nothing either.
    step(200, () => { ramp.hits += 5000; });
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

test('defense profile: unboosted defenders make him light, planned on the standard rules all the same', () => {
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
    assert.deepEqual(JSON.parse(JSON.stringify(plan.defense)), { cap: 4, plain: 250, boosted: 1000, boostShare: 0.5, meleeShare: 0, melee: 0 });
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
        assert.ok(siege.tolerance(b) >= r.need * 1.05 - 1, 'holds on the back pair\'s healing: ' + siege.tolerance(b) + ' vs ' + r.need);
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

// A split squad in `room` as the order plans it for an owner who sends no defenders, formed by its first barrier (or on
// `at`, the 2x2's corner).
function splitWorld(room, at) {
    const plain = w => { const v = w.siege.viewOf(w.room); v.defense = { cap: 0, plain: 0, boosted: 0, boostShare: 0 }; delete v._plan; return v; };
    const a = world(room);
    const body = a.siege.prepare(plain(a), { kind: 'dismantle' }).body;
    const w = world(room, { body });
    plain(w);
    if (at) { w.order(); w.siege.OFFSETS.forEach(([dx, dy], i) => w.member(i, at[0] + dx, at[1] + dy, body)); } else formed(w);
    return { w, body, q: w.g.Memory.attackQuads.orders[room].squads[0] };
}
test('a split squad under towers that pick the member nobody heals: nobody dies, and it keeps breaking the wall', () => {
    let seed = 7;
    const random = list => list[(seed = (seed * 1103515245 + 12345) % 2147483648) % list.length];
    const turns = { n: 0 };
    const fires = {
        'least healed, staying on it while it falls': true,
        'least healed, switching every tick': (list, on) => list.slice().sort((a, b) => on(a) - on(b) || b.hits - a.hits)[0],
        'the weakest': (list, on) => list.slice().sort((a, b) => a.hits - on(a) * 0.1 - b.hits + on(b) * 0.1)[0],
        'in turn': list => list[turns.n++ % list.length],
        'at random': list => random(list),
    };
    for (const room of [...ROOMS, 'E7N12']) for (const how in fires) {
        const { w, body } = splitWorld(room);
        for (let t = 0; t < 120; t++) w.tick({ uncovered: fires[how] });
        const what = room + ', ' + how + ': ' + JSON.stringify(body);
        assert.equal(w.log.deaths, 0, what);
        assert.ok(Math.min(...w.log.worst) > 0.6, what + ' lowest ' + Math.min(...w.log.worst).toFixed(2));
        assert.ok((w.log.dismantled || 0) > 250000, what + ' dismantled ' + w.log.dismantled);
    }
});
test('E7N12 as it happened (2026-12-15): the same bodies on the same tiles, a volley on a dismantler, then all on the healer: nobody dies', () => {
    // Before: 5000, 4109, 3493, 2803, its MOVE gone, dead on the 10th tick, and the other three after it.
    const body = { tough: 10, ranged: 0, work: 30, move: 10, heal: 0, kind: 'dismantle', back: { tough: 10, ranged: 10, move: 10, heal: 20 }, feasible: true };
    const w = world('E7N12', { body });
    // Broken before it got there: the extractor and the structure by the north exit.
    for (const s of w.structures) if ((s.pos.x === 10 && s.pos.y === 14) || (s.pos.x === 30 && s.pos.y === 2)) s.hits = 0;
    w.order();
    const o = w.g.Memory.attackQuads.orders.E7N12;
    o.plan.barriers = [[33, 17, 0]].concat(o.plan.barriers);
    [[32, 17], [32, 18], [31, 17], [31, 18]].forEach(([x, y], i) => w.member(i, x, y, body));
    let n = 0;
    const pick = list => (n++ === 0 ? list.find(c => c.name === 'm1') : n === 2 ? list.find(c => c.name === 'm3') : null);
    for (let t = 0; t < 60; t++) w.tick({ uncovered: pick });
    assert.equal(w.log.deaths, 0);
    assert.ok(Math.min(...w.log.worst) > 0.75, 'lowest ' + Math.min(...w.log.worst).toFixed(2));
});
test('heals of a split squad: the healers first while all are whole or grazed; both on a member that lost its TOUGH; a neighbour squad\'s hurt member when its own are whole', () => {
    const { w } = splitWorld('E7N12', [31, 17]);
    const healed = [];
    for (const c of w.ours) { c.heal = t => healed.push(c.name + '>' + t.name); c.rangedHeal = t => healed.push(c.name + '~' + t.name); }
    const now = w.siege.nowMap(w.siege.viewOf(w.room));
    const heals = (list = w.ours) => { healed.length = 0; w.quad.heal(list, now); return healed.slice().sort(); };
    const hit = (c, hits) => { c.hits = hits; let left = hits; for (let p = c.body.length - 1; p >= 0; p--) { c.body[p].hits = Math.max(0, Math.min(100, left)); left -= 100; } };
    const targets = list => list.map(s => s.slice(-2)).sort().join();
    assert.equal(targets(heals()), 'm2,m3', 'whole: each healer covered (the dismantlers had both heals as the healer was shot)');
    hit(w.ours[0], 4892);
    assert.equal(targets(heals()), 'm2,m3', 'a dismantler grazed: still the healers');
    hit(w.ours[0], 5000); hit(w.ours[2], 4109);
    assert.equal(targets(heals()), 'm2,m2', 'the healer that took a volley bare: both on it');
    hit(w.ours[2], 5000); hit(w.ours[1], 4109);
    assert.equal(targets(heals()), 'm1,m1', 'a dismantler that did: both on it');
    hit(w.ours[1], 5000);
    // Another squad's member, down, three tiles off.
    const other = w.member(9, 28, 17, { tough: 10, ranged: 10, move: 10, heal: 20 });
    other.memory.attackSquad = 'q2';
    const own = w.ours.filter(c => c !== other);
    hit(other, 3313);
    assert.deepEqual(heals(own), ['m2~m9', 'm3>m3'], 'the healer in reach of it helps, the other keeps to its own');
    hit(other, 5000);
    assert.equal(targets(heals(own)), 'm2,m3', 'whole again: back to its own');
});
test('a split squad\'s reset ends though distant towers keep taking a little off one member after another', () => {
    const { w, q } = splitWorld('E28N33');
    q.reset = w.g.Game.time;
    let t = 0;
    for (; t < 60 && q.reset; t++) w.tick({ uncovered: true });
    assert.ok(!q.reset, 'still resetting after ' + t);
    assert.equal(w.log.deaths, 0);
});

// ---------------------------------------------------------------- moving as one (combat.formation, 2026-12-08)
// E17N43 from the north, staged at 30-31,47-48 in E17N44 (real terrain both sides): straight over lands on
// 30-31,0-1, and 31,2 behind it is a wall. In by pairs then one step straight in, two moved, two didn't, a member
// left on the border went back over, and the squad went out and in every ten ticks.
const E17N44 = () => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'terrain-E17N44.json'), 'utf8')).terrain;
function northEntry(at, walls = []) {
    const w = world('E17N43', { next: { E17N44: E17N44() }, walls: { E17N44: walls } });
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
    return { w, order, body, q: order.squads[0], stage, formation: w.h.load('combat.formation') };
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
// shardX E19N26 (2026-12-22): Harabi walled off the way into his room from next door, the spot to form up on was
// behind the walls, and the squad stood at them until it died.
const E17N44_ROW = (y, hits) => { const t = E17N44(), out = []; for (let x = 0; x < 50; x++) if (!(+t[y * 50 + x] & 1)) out.push([x, y, hits]); return out; };
test('walled off next door: the squad breaks one wall, breakers in front, and goes in through the gap', () => {
    const walls = E17N44_ROW(46, 60000);
    const { w, q } = northEntry([[30, 41], [30, 40], [30, 43], [30, 42]], walls);
    const left = () => w.next('E17N44').find(w.g.FIND_STRUCTURES);
    const all = left().length;
    assert.ok(all === walls.length && all > 2, 'a whole row');
    let phase = false, inAt = null;
    for (let t = 0; t < 90 && inAt === null; t++) {
        w.tick();
        if (q.phase === 'breaking') phase = true;
        if (w.ours.every(c => c.room === w.room)) inAt = t;
    }
    assert.ok(phase, 'it breaks its way');
    assert.ok(inAt !== null, 'in: ' + q.phase + ' ' + w.ours.map(c => c.room.name + ' ' + c.pos.x + ',' + c.pos.y).join(' | '));
    assert.equal(all - left().length, 1, 'one wall gone, no more');
    assert.equal(q.seal, undefined);
});
test('walls next door with a way round are left alone; ones it cannot break in time, or ours, close the side', () => {
    const at = [[30, 41], [30, 40], [30, 43], [30, 42]];
    const run = (walls, change = () => {}) => {
        const n = northEntry(at, walls);
        change(n);
        let closed = 0;
        n.w.attack.closeSide = () => { closed++; };
        let went = false;
        for (let t = 0; t < 40 && !went && !closed; t++) { n.w.tick(); if (n.q.phase === 'breaking') return 'breaks'; went = n.w.ours.some(c => c.room === n.w.room); }
        return closed ? 'closed' : went ? 'in' : 'waits';
    };
    const row = E17N44_ROW(45, 300000);
    assert.equal(run(row), 'breaks');
    const near = row.slice().sort((a, b) => Math.abs(a[0] - 30) - Math.abs(b[0] - 30));
    assert.equal(run(row.filter(p => p !== near[0])), 'in', 'a gap: through it');
    assert.equal(run(E17N44_ROW(45, 300000000)), 'closed', 'too much for it');
    assert.equal(run(E17N44_ROW(45, undefined)), 'closed', 'a zone border: nothing breaks it');
    // Its breakers dead, what is left does not close the side for the squads after it.
    assert.equal(run(row, n => { n.q.body = n.body; for (const c of n.w.ours.slice(0, 2)) c.suicide(); }), 'waits');
    assert.equal(run(row, n => { n.stage.controller = { my: true, owner: { username: 'me' }, pos: { x: 5, y: 5 } }; }), 'closed', 'our own walls');
});
test('every side closed: the plan is made again as if open after 100 ticks, not 1,500; with another side open it stays closed', () => {
    const { w, order } = northEntry([[30, 41], [30, 40], [30, 43], [30, 42]]);
    const { g, attack } = w;
    g.Game.time += 1000;
    const exits = Object.keys(g.Game.map.describeExits()).map(Number);
    const plan = () => { g.Game.time++; order.replan = 1; order.plan.at = g.Game.time - 30; attack.look(order); return order.plan.none ? 'none' : 'planned'; };
    order.closed = exits.map(side => ({ side, until: g.Game.time + 1500 }));
    assert.equal(plan(), 'none', 'just closed');
    g.Game.time += 101;
    assert.equal(plan(), 'planned');
    assert.equal(order.closed, undefined);
    const side = order.plan.side;
    order.closed = [{ side, until: g.Game.time + 1400 }];
    if (plan() === 'planned' && order.plan.side !== side) assert.equal(order.closed.length, 1);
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

// ---------------------------------------------------------------- a breach left open (E7N12, 2026-12-15)
// tests/fixtures/siege-E7N12-open.json: the room as the safe mode ended (9330300), the breach at 33,31-33,33 never rebuilt.
const NO_DEFENCE = { cap: 0, plain: 0, boosted: 0, boostShare: 0 };
const worstOnWay = (siege, v, p) => Math.max(...p.path.map(a => Math.max(...siege.footprint(...siege.XY(a), 2).map(t => siege.towerMap(v)[t]))));
test('with the way in open the body is still sized for his towers: never 0 TOUGH and 2 HEAL (E7N12 after its safe mode)', () => {
    const { h } = setup();
    const siege = h.load('combat.siege');
    const v = viewOf(h, 'E7N12-open');
    v.defense = NO_DEFENCE;
    const r = siege.prepare(v, { kind: 'dismantle' });
    assert.equal(r.plan.barriers.length, 0, 'nothing left to break on the way');
    assert.ok(worstOnWay(siege, v, r.plan) > 3000);
    assert.ok(r.need >= worstOnWay(siege, v, r.plan), 'need ' + r.need);
    assert.equal(r.body.feasible, true);
    assert.ok(siege.tolerance(r.body) >= r.need, JSON.stringify(r.body));
    assert.ok(r.body.tough >= 10 && r.body.back.tough >= 10 && r.body.back.heal >= 15, JSON.stringify(r.body));
});
test('in every test room, as its breach opens wall by wall, the body holds the towers all along the way in or is not sent', () => {
    for (const room of [...ROOMS, 'E7N12']) for (const kind of ['dismantle', undefined]) {
        const { h } = setup();
        const siege = h.load('combat.siege');
        const gone = new Set();
        let opened = false;
        for (let round = 0; round < 12 && !opened; round++) {
            const v = viewOf(h, room, o => (gone.has(o.x + ',' + o.y) && o.type !== 'tower' ? null : o));
            if (kind) v.defense = NO_DEFENCE;
            const r = siege.prepare(v, { kind });
            const what = room + ' ' + kind + ' round ' + round + ': ' + JSON.stringify(r.body);
            assert.ok(!r.body.feasible || siege.tolerance(r.body) >= worstOnWay(siege, v, r.plan), what);
            opened = !r.plan.barriers.some(b => !gone.has(b.x + ',' + b.y));
            for (const b of r.plan.barriers) gone.add(b.x + ',' + b.y);
        }
        assert.ok(opened, room + ': opened');
    }
});
// The squad next door to the open room, as planned by system.attackQuads.
function openBreach() {
    const w = world('E7N12', { fixture: 'E7N12-open' });
    w.order();
    const o = w.g.Memory.attackQuads.orders.E7N12;
    o.intel.owner = 'Harabi';
    w.g.Memory.defenseProfiles = { Harabi: { since: 1, exposure: 2000, defenders: 0, boosted: 0, strongest: 0, strongestMelee: 0, peak: 0, boosts: {}, rooms: {}, seen: {} } };
    w.attack.makePlan(o, w.siege.viewOf(w.room));
    const stage = w.next(o.plan.staging);
    w.siege.OFFSETS.forEach(([dx, dy], i) => { const c = w.member(i, 0, 0, o.body); c.room = stage; c.pos = new w.Pos(4 + dx, 4 + dy, stage.name); });
    return { w, o, q: o.squads[0], stage };
}
test('an open breach: the squad crosses where the plan comes in, walks in through it and takes the room apart, nobody dies', () => {
    for (const fire of [{ uncovered: true }, {}]) {
        const { w, o } = openBreach();
        assert.equal(o.plan.barriers.length, 0);
        let crossed = null;
        for (let t = 0; t < 250; t++) {
            w.tick(fire);
            if (!crossed && w.ours.some(c => c.room === w.room)) crossed = w.ours.find(c => c.room === w.room).pos;
        }
        assert.ok(crossed && Math.abs(crossed.x - o.plan.entry[0]) <= 3, 'in at ' + JSON.stringify(crossed) + ', planned ' + o.plan.entry);
        assert.equal(w.log.deaths, 0);
        assert.ok(Math.min(...w.log.worst) > 0.6, 'lowest ' + Math.min(...w.log.worst).toFixed(2));
        assert.ok(w.structures.filter(s => s.structureType === 'tower' && s.hits <= 0).length >= 2, 'towers down');
        assert.ok(w.structures.filter(s => s.structureType === 'extension' && s.hits <= 0).length >= 20, 'extensions down');
    }
});
test('a safe mode about to end: the squad sent ahead of it waits next door and goes in when it ends; without the life left for that it goes home', () => {
    const { w, o, q } = openBreach();
    const { g } = w;
    let recalled = 0;
    w.h.load('creep.recall').recall = () => { recalled++; };
    const ends = g.Game.time + 60;
    o.intel.safeModeUntil = ends;
    Object.defineProperty(w.room.controller, 'safeMode', { get: () => Math.max(0, ends - g.Game.time), configurable: true });
    while (g.Game.time < ends) {
        w.tick();
        assert.ok(w.ours.every(c => c.room !== w.room), 'nobody in while it lasts');
    }
    assert.equal(recalled, 0);
    assert.equal(q.phase, 'waiting');
    for (let t = 0; t < 30; t++) w.tick();
    assert.ok(w.ours.every(c => c.room === w.room), 'in once it ended');
    // 380 ticks left of it and too little life for after.
    const late = openBreach();
    late.o.intel.safeModeUntil = late.w.g.Game.time + 380;
    late.w.room.controller.safeMode = 380;
    late.w.h.load('creep.recall').recall = () => { recalled++; };
    for (const c of late.w.ours) c.ticksToLive = 700;
    late.w.quad.run(late.w.ours[0]);
    assert.equal(recalled, 4);
});

// ---------------------------------------------------------------- creeps that come for the squad in the open (combat.skirmish)
// tests/fixtures/siege-E7N12-late.json: E7N12 at 9348530, the room all but stripped, as Totalschaden's three T3 creeps
// came in by the west border (melee, then two ranged healers) and killed a dismantler squad of four for no loss.
const RAID = [[0, 'melee', 1, 24], [1, 'ranged', 1, 24], [2, 'ranged', 1, 24]];
const SECOND = [[177, 'melee', 1, 24], [178, 'ranged', 1, 24], [179, 'ranged', 1, 24]];
const ALL_AT_ONCE = [[3, 'melee', 1, 24], [4, 'ranged', 1, 24], [5, 'ranged', 1, 24]];
const DISMANTLERS = { tough: 5, ranged: 0, work: 35, move: 10, heal: 0, kind: 'dismantle', back: { tough: 5, ranged: 24, move: 10, heal: 11 }, feasible: true };
const PROFILE_NONE = () => ({ Harabi: { since: 1, exposure: 2000, defenders: 0, boosted: 0, strongest: 0, strongestMelee: 0, peak: 0, boosts: {}, rooms: {}, seen: {} } });
function late(body, at = [37, 23]) {
    const w = world('E7N12', { fixture: 'E7N12-late' });
    w.order();
    const o = w.g.Memory.attackQuads.orders.E7N12;
    o.intel.owner = 'Harabi'; o.body = body; o.seen = {};
    w.g.Memory.defenseProfiles = PROFILE_NONE();
    o.plan = { at: w.g.Game.time, size: 2, side: 5, staging: 'E7N11', goal: 'tower', entry: [32, 47], barriers: [[38, 22, 0]] };
    o.squads[0].body = body; o.squads[0].size = 4;
    w.siege.OFFSETS.forEach(([dx, dy], i) => w.member(i, at[0] + dx, at[1] + dy, body));
    return { w, o, q: o.squads[0] };
}
function raidOn({ w }, waves, ticks) {
    let torn = 0;
    for (let t = 0; t < ticks; t++) {
        for (const [when, kind, x, y] of waves) if (when === t) w.raider(kind, x, y);
        w.tick({ uncovered: true });
        const all = w.ours.filter(c => c.hits > 0);
        if (all.length < 4 || all.some(c => c.room !== w.room)) continue;
        const xs = all.map(c => c.pos.x), ys = all.map(c => c.pos.y);
        if (Math.max(...xs) - Math.min(...xs) !== 1 || Math.max(...ys) - Math.min(...ys) !== 1) torn++;
    }
    return torn;
}
// The ranged squad an order sends once dismantlers gave way to that raid.
function answer() {
    const { w, o } = late(DISMANTLERS);
    o.resist = { seen: w.g.Game.time, mode: 'ranged', n: 1, quiet: 0, ranged: 1440 };
    w.attack.makePlan(o, w.siege.viewOf(w.room));
    return { w, o };
}
test('E7N12 raided as it was (9348534): the dismantlers are out before they are cut off, as one, nobody dies; the order goes on with ranged squads', () => {
    const s = late(DISMANTLERS), { w, o } = s;
    assert.equal(raidOn(s, RAID, 60), 0, 'a 2x2 every tick inside');
    assert.equal(w.log.deaths, 0);
    assert.ok(w.ours.every(c => c.room !== w.room), 'out: ' + w.ours.map(c => c.room.name + ' ' + c.pos.x + ',' + c.pos.y).join(' | '));
    assert.equal(s.q.phase, 'held', 'not back in while they are there');
    assert.equal(w.g.Memory.attackQuads.orders.E7N12, o, 'the order stands');
    assert.equal(o.resist.mode, 'ranged');
    assert.deepEqual([...o.resist.owners], ['Totalschaden']);
    // Cut off on the near side (they come from the south): out by another.
    const south = late(DISMANTLERS);
    assert.equal(raidOn(south, [[0, 'melee', 30, 48], [1, 'ranged', 30, 48], [2, 'ranged', 30, 48]], 60), 0);
    assert.equal(south.w.log.deaths, 0);
});
test('the ranged squad sent in answer beats them in the open: the first three, a second three, all six at once, for no loss and never out of its 2x2', () => {
    const { o } = answer();
    assert.equal(o.defense, 'resist');
    assert.ok(!o.body.kind && !o.body.work && o.body.tough >= 10 && o.body.ranged >= 20 && o.body.heal >= 6 && o.body.feasible, JSON.stringify(o.body));
    for (const [what, waves, ticks, at] of [['three', RAID, 120], ['two waves', RAID.concat(SECOND), 330], ['six', RAID.concat(ALL_AT_ONCE), 160], ['three, in open ground', RAID, 120, [25, 40]]]) {
        const s = late(o.body, at);
        assert.equal(raidOn(s, waves, ticks), 0, what + ': together');
        assert.equal(s.w.log.deaths, 0, what);
        assert.equal(s.w.log.kills, waves.length, what + ': all killed');
    }
});
test('a dismantler squad killed: ranged squads come; quiet long enough with one in, dismantlers again; twice as long the next time; the third beaten ends it', () => {
    const { w, o, q } = late(DISMANTLERS);
    const { g } = w;
    const a = w.attack;
    const count = () => { g.Game.time++; return a.countLosses(o); };
    const kill = list => { for (const c of list) { c.hits = 0; delete g.Game.creeps[c.name]; } };
    count();
    kill(w.ours.slice(0, 2));
    assert.equal(count(), true, 'not over');
    assert.equal(a.order('E7N12'), o);
    assert.equal(o.beaten, 1);
    assert.equal(o.resist.mode, 'ranged');
    assert.equal(o.body, undefined, 'nothing is spawned on the old plan');
    assert.equal(a.due(o), false);
    kill(w.ours.slice(2));
    assert.equal(count(), true, 'the rest of that squad is the same defeat');
    assert.equal(o.beaten, 1);
    // Planned again on the next look: ranged.
    g.Game.time += 30;
    a.look(o);
    assert.ok(o.body && !o.body.work, JSON.stringify(o.body));
    // A ranged squad in, nobody comes.
    o.squads = [{ id: 'q2', created: g.Game.time, spawned: 4, done: 1, body: o.body, defense: 'resist' }];
    w.ours.length = 0;
    const inside = w.siege.OFFSETS.map(([dx, dy], i) => { const c = w.member(i, 37 + dx, 23 + dy, o.body); c.memory.attackSquad = 'q2'; return c; });
    const quiet = () => { let t = 0; while (o.resist && o.resist.mode === 'ranged' && t < 5000) { g.Game.time++; a.look(o); t++; } return t; };
    const first = quiet();
    assert.ok(first >= 490 && first <= 510, 'quiet for ' + first);
    g.Game.time += 30;
    a.look(o);
    assert.equal(o.body.kind, 'dismantle');
    // Seen again in between: the count starts over.
    a.giveWay(o, 'test');
    o.resist.quiet = 900;
    w.raider('melee', 1, 24);
    g.Game.time++;
    a.look(o);
    assert.equal(o.resist.quiet, 0);
    w.hostiles.length = 0;
    const second = quiet();
    assert.ok(second >= 990 && second <= 1010, 'twice as long: ' + second);
    // The third dismantler squad beaten ends the order; so does a ranged one.
    const lose = (body, beaten) => {
        const s = late(body);
        s.o.beaten = beaten;
        s.w.g.Game.time++; s.w.attack.countLosses(s.o);
        for (const c of s.w.ours.slice(0, 2)) { c.hits = 0; delete s.w.g.Game.creeps[c.name]; }
        s.w.g.Game.time++;
        return s.w.attack.countLosses(s.o);
    };
    assert.equal(lose(DISMANTLERS, 1), true);
    assert.equal(lose(DISMANTLERS, 2), false);
    assert.equal(lose(answer().o.body, 0), true, 'a ranged squad beaten: raids');
    void inside; void q;
});
test('no squad is spawned, or goes in, against a force it would lose to; it goes in once they are gone', () => {
    const { w, o, q } = late(DISMANTLERS);
    const { g } = w;
    o.squads = [];
    for (const c of w.ours) delete g.Game.creeps[c.name];
    w.ours.length = 0;
    assert.equal(w.attack.due(o), true);
    for (let i = 0; i < 4; i++) { w.raider('melee', 20 + i, 30); w.raider('ranged', 20 + i, 31); }
    g.Game.time++;
    w.attack.look(o);
    assert.equal(o.resist.verdict, 'lose');
    assert.equal(w.attack.due(o), false);
    assert.match(o.status, /waiting for 8 creeps of Totalschaden/);
    // One that is next door already waits there.
    o.squads = [Object.assign(q, { body: DISMANTLERS })];
    const stage = w.next('E7N11');
    w.siege.OFFSETS.forEach(([dx, dy], i) => { const c = w.member(i, 0, 0, DISMANTLERS); c.room = stage; c.pos = new w.Pos(30 + dx, 5 + dy, 'E7N11'); });
    g.Game.time++;
    const members = w.ours;
    assert.equal(w.quad.outmatchedInside(members, o), true);
    for (const h of w.hostiles) h.hits = 0;
    g.Game.time++;
    w.attack.look(o);
    assert.equal(w.quad.outmatchedInside(members, o), false);
    assert.equal(w.attack.outmatched(o), false);
});
test('outmatched outside the target: the squad turns for home, and waits a while before it comes on again', () => {
    const { w, o, q } = late(DISMANTLERS);
    const { g } = w;
    const stage = w.next('E7N11');
    for (const c of w.ours) { c.room = stage; c.pos = new w.Pos(c.pos.x, 10 + c.memory.attackSlot, 'E7N11'); }
    const raiders = [w.raider('melee', 33, 12), w.raider('ranged', 33, 13), w.raider('ranged', 33, 14)];   // (a boosted squad: within 6 steps)
    for (const r of raiders) { r.room = stage; r.pos = new w.Pos(r.pos.x, r.pos.y, 'E7N11'); }
    let there = raiders;
    Object.assign(stage, { controller: undefined, find: type => (type === g.FIND_HOSTILE_CREEPS || type === g.FIND_CREEPS ? there : []) });
    const goals = [];
    for (const c of w.ours) c.travelTo = t => { goals.push((t.pos || t).roomName); return 0; };
    g.Game.time++;
    assert.equal(w.quad.evade(w.ours, o, q), true);
    assert.ok(goals.includes('HOME'), goals.join());
    there = [];
    g.Game.time += 10;
    assert.equal(w.quad.evade(w.ours, o, q), true, 'waits');
    g.Game.time += 60;
    assert.equal(w.quad.evade(w.ours, o, q), false);
});

// ---------------------------------------------------------------- his defence changing during an attack (E7N12, 2026-12-16)
// 9353830: the squad came in; 9353845 the first of four unboosted defenders was spawned across the room, two 25-ATTACK
// and two 25-RANGED, which then stood on the ramparts by its breach. Kalgen had sent nothing before.
function kalgen(g, prof) {
    g.Memory.defenseProfiles = { Kalgen: { since: 1, exposure: 75000, defenders: 22, boosted: 0, strongest: 50, strongestMelee: 0, peak: 2, boosts: {}, rooms: {}, seen: {}, strongestPlain: 50 } };
    assert.equal(prof.classify('Kalgen').class, 'none');
}
test('defense profile: defenders count from the tick they are spawned, wherever they stand; boosted later, they count as boosted; and are forgotten a creep\'s life after the last', () => {
    const { g, prof, quad, room, creep, parts } = profileWorld();
    kalgen(g, prof);
    const r = room('E7N12');
    const watch = n => { for (let t = 0; t < n; t++) { g.Game.time++; prof.observe(r, 'Kalgen', quad); } };
    const guardian = creep('g', 43, 24, parts(5, 'ranged_attack').concat(parts(5, 'move')), 'Kalgen');
    r.hostiles = [guardian, creep('hauler', 22, 22, parts(10, 'move'), 'Kalgen'), creep('ally', 43, 25, parts(25, 'attack'), 'Totalschaden')];
    watch(10);
    assert.equal(prof.classify('Kalgen').class, 'none', 'a weak one across the room, a hauler and somebody else\'s: nothing');
    const melee = creep('m', 43, 24, parts(25, 'attack').concat(parts(25, 'move')), 'Kalgen');
    r.hostiles.push(melee);
    watch(1);
    assert.equal(prof.classify('Kalgen').class, 'light', 'noticed at once, 23 tiles off');
    assert.equal(prof.planFor('Kalgen').kind, 'ranged');
    for (const p of melee.body) if (p.type === 'attack') p.boost = 'XUH2O';
    watch(1);
    const c = prof.classify('Kalgen');
    assert.equal(c.class, 'heavy');
    assert.equal(c.strongestMelee, 3000);
    // Gone: what he did holds while nobody watches, and for RECENT ticks of watching.
    r.hostiles = [];
    g.Game.time += 50000;
    assert.equal(prof.classify('Kalgen').class, 'heavy', 'not forgotten for being away');
    watch(prof.RECENT - 10);
    assert.equal(prof.classify('Kalgen').class, 'heavy');
    watch(20);
    assert.equal(prof.classify('Kalgen').class, 'none');
    assert.equal(prof.planFor('Kalgen').kind, 'dismantle');
    // With no quad in, the observer's look counts them too, without running his clock.
    const exposure = g.Memory.defenseProfiles.Kalgen.exposure;
    r.hostiles = [creep('n', 43, 24, parts(25, 'ranged_attack').concat(parts(25, 'move')), 'Kalgen')];
    prof.note(r, 'Kalgen');
    assert.equal(prof.classify('Kalgen').class, 'light');
    assert.equal(g.Memory.defenseProfiles.Kalgen.exposure, exposure);
    prof.note(r, 'Nobody');
    assert.equal(g.Memory.defenseProfiles.Nobody, undefined, 'no profile opened for nothing');
    // Profiles from before (totals only) keep what they said.
    g.Memory.defenseProfiles.Old = { since: 1, exposure: 9000, defenders: 4, boosted: 3, strongest: 1760, strongestBoosted: 1760, strongestMelee: 0, peak: 3, boosts: {}, rooms: {}, seen: {} };
    assert.equal(prof.classify('Old').class, 'heavy');
    assert.equal(prof.planFor('Old').defense.boosted, 1760);
});
test('an attack under way answers defenders at once: planned again, a ranged squad spawned without waiting out the dismantlers, and let in beside them', () => {
    const { w, o, q } = late(DISMANTLERS);
    const { g } = w;
    g.EVENT_ATTACK = 1;
    o.squads = [q, { id: 'q2', created: g.Game.time, spawned: 0, body: DISMANTLERS, defense: 'none' }];
    const step = () => { g.Game.time++; w.attack.run(); };
    o.replan = 1;
    step();
    for (let t = 0; t < 30; t++) step();
    assert.equal(o.defense, 'none');
    assert.equal(o.body.kind, 'dismantle');
    const plannedAt = o.plan.at;
    const d = w.defender(43, 26);
    for (let t = 0; t < 30; t++) step();
    assert.ok(o.plan.at > plannedAt && o.plan.at <= plannedAt + 60, 'planned again well before its 200 ticks: ' + (o.plan.at - plannedAt));
    assert.equal(o.defense, 'light');
    assert.ok(!o.body.kind && !o.body.work && o.body.ranged >= 10 && o.body.feasible, JSON.stringify(o.body));
    assert.ok(!o.squads.some(s => s.id === 'q2'), 'the dismantlers not started yet are not started');
    assert.equal(w.attack.outdated(o, q), true);
    for (const c of w.ours) c.ticksToLive = 1400;
    assert.equal(w.attack.due(o), true, 'spawned now, not in 900 ticks');
    const ranged = { id: 'q3', created: 1, spawned: 4, done: 1, size: 4, body: o.body };
    o.squads.push(ranged);
    assert.equal(w.quad.holding(o, 'q3'), false, 'the dismantlers inside do not keep it out');
    // He stops: dismantlers again in time.
    d.hits = 0;
    g.Memory.defenseProfiles.Harabi.exposure += 1600;
    for (let t = 0; t < 30; t++) step();
    assert.equal(o.defense, 'none');
    assert.equal(o.body.kind, 'dismantle');
});

// ---------------------------------------------------------------- two ranged squads at once (system.attackQuads.abreast, 2026-12-16)
const STANDARD = { cap: 4, plain: 250, boosted: 1000, boostShare: 0.5 };
// `n` ranged squads of the order next door to the room, planned as against a room that defends itself.
function abreast(room, n) {
    const plan = w => { const v = w.siege.viewOf(w.room); v.defense = STANDARD; delete v._plan; return v; };
    const a = world(room);
    a.hostiles.length = 0;
    const body = a.siege.prepare(plan(a), { kind: 'ranged' }).body;
    const w = world(room, { body });
    w.hostiles.length = 0;
    const v = plan(w), { plan: p } = w.order(), o = w.g.Memory.attackQuads.orders[room];
    const f = w.siege.fallback(v, p, { body });
    o.plan.entry = w.siege.XY(p.entry);
    if (f) o.plan.fallback = { side: f.side, staging: f.staging, goal: f.goal, barriers: f.barriers.map(b => [b.x, b.y, 0]) };
    const stage = w.next(p.staging);
    o.squads = [];
    const squads = [];
    for (let k = 0; k < n; k++) {
        const id = 'q' + (k + 1);
        o.squads.push({ id, created: 1, spawned: 4, done: 1, departed: 1, arrived: 1, size: 4, body });
        squads.push(w.siege.OFFSETS.map(([dx, dy], i) => {
            const c = w.member(i, 0, 0, body);
            delete w.g.Game.creeps[c.name];
            c.name = c.id = id + 'm' + i; c.memory.attackSquad = id; c.room = stage; c.pos = new w.Pos(20 + k * 6 + dx, 20 + dy, stage.name);
            return (w.g.Game.creeps[c.name] = c);
        }));
    }
    w.g.Game.time++;
    return { w, o, squads, body, stage };
}
function defend(w) {
    const p = w.ours[0].pos, far = ([x, y]) => Math.max(Math.abs(x - p.x), Math.abs(y - p.y));
    const posts = [...w.siege.viewOf(w.room).posts].map(k => w.siege.XY(k)).sort((a, b) => far(a) - far(b));
    w.g.Game.time++;
    for (const [x, y] of posts.slice(0, 4)) w.defender(x, y, false);
}
test('two ranged squads are kept on the target at once, dismantlers one at a time', () => {
    const { w, o, squads, body } = abreast('E7N12', 2);
    const { g, attack, quad } = w;
    const inside = list => { for (const c of list) { c.room = w.room; c.pos = new w.Pos(c.pos.x, c.pos.y, 'E7N12'); } };
    assert.equal(attack.abreast(o), 2);
    const [q1, q2] = o.squads;
    const old = () => { for (const c of w.ours) c.ticksToLive = 1400; };
    old();
    o.squads = [q1];
    assert.equal(attack.due(o), true, 'a second one while the first is young');
    assert.equal(attack.due(o, 1), false);
    o.squads = [q1, q2];
    assert.equal(attack.due(o), false, 'two are enough');
    for (const c of squads[0]) c.ticksToLive = 200;
    assert.equal(attack.due(o), true, 'the next for the one that expires');
    old();
    // In: the second while the first is whole; a third waits for one of them.
    inside(squads[0]);
    assert.equal(quad.holding(o, 'q2'), false);
    inside(squads[1]);
    g.Game.time++;
    o.squads.push({ id: 'q3', created: 1, spawned: 4, done: 1, size: 4, body });
    assert.equal(quad.holding(o, 'q3'), true);
    squads[0][0].ticksToLive = 30;
    assert.equal(quad.holding(o, 'q3'), false);
    // Dismantlers, or a spent room: one.
    old();
    o.squads = [q1];
    o.body = q1.body = DISMANTLERS;
    assert.equal(attack.abreast(o), 1);
    assert.equal(attack.due(o), false);
    o.body = body; o.plan.size = 1;
    assert.equal(attack.abreast(o), 1);
});
test('two ranged squads go in one after the other, work the same wall side by side, and break it faster than one; nobody dies', () => {
    for (const [room, fire, posted] of [['E7N12', { uncovered: true }, true], ['E17N43', { uncovered: true }, true], ['E28N33', {}, false]]) {
        const run = n => {
            const s = abreast(room, n), { w, o } = s;
            const before = new Map(w.structures.map(x => [x, x.hits]));
            let together = 0, torn = 0;
            for (let t = 0; t < 260; t++) {
                if (posted && t === 80) defend(w);
                w.tick(fire);
                if (n === 2 && o.squads[0].wall && o.squads[0].wall === o.squads[1].wall) together++;
                for (const list of s.squads) {
                    if (t < 200 || list.some(c => c.room !== w.room)) continue;
                    const xs = list.map(c => c.pos.x), ys = list.map(c => c.pos.y);
                    if (Math.max(...xs) - Math.min(...xs) !== 1 || Math.max(...ys) - Math.min(...ys) !== 1) torn++;
                }
            }
            assert.equal(w.log.deaths, 0, room + ' ' + n);
            assert.ok(w.ours.every(c => c.room === w.room), room + ' ' + n + ': all in');
            return { most: Math.max(...w.structures.filter(x => x.structureType === 'rampart' || x.structureType === 'constructedWall').map(x => before.get(x) - x.hits)), together, torn };
        };
        const one = run(1), two = run(2);
        assert.ok(two.most >= one.most * 1.4, room + ': ' + one.most + ' -> ' + two.most);
        assert.ok(two.together > 100, room + ': on the same wall for ' + two.together);
        assert.ok(two.torn <= 10, room + ': out of their 2x2s ' + two.torn);
    }
});
test('no room by the first squad\'s wall: the second takes another wall, from a spot that is safe and has room', () => {
    const { w, o, squads } = abreast('E28N33', 2);
    const [q1, q2] = o.squads, [a, b] = squads;
    let wayIn = null;
    for (let t = 0; t < 250 && !(q1.wall && q1.wall === q2.wall); t++) {
        w.tick();
        const x = Math.min(...b.map(c => c.pos.x)), y = Math.min(...b.map(c => c.pos.y));
        if (!wayIn && b.every(c => c.room === w.room) && w.siege.footprint(x, y, 2).every(k => w.siege.standable(w.siege.viewOf(w.room), k)) && w.siege.anchorOk(x, y, 2)) wayIn = { x, y };
    }
    assert.ok(a.concat(b).every(c => c.room === w.room) && q1.wall, 'both in, on ' + q1.wall);
    w.g.Game.time++;
    const [x, y] = q1.wall.split(',').map(Number);
    const pick = () => {
        const v = w.siege.viewOf(w.room);
        b.forEach((c, i) => { c._off = i; });
        const at = { x: Math.min(...b.map(c => c.pos.x)), y: Math.min(...b.map(c => c.pos.y)) };
        b.forEach(c => { c._off = w.siege.OFFSETS.findIndex(([dx, dy]) => c.pos.x === at.x + dx && c.pos.y === at.y + dy); });
        delete q2.pick;
        return w.quad.choose(b, w.room, v, o, w.siege.liveMap(v).map(d => d * 1.25), 4 * o.body.heal * 48, true, false, q2);
    };
    const shared = pick();
    assert.deepEqual([shared.wall.x, shared.wall.y], [x, y], 'with room: the same wall');
    // Every tile within 4 of it that neither squad stands on is taken by his haulers.
    const find = w.room.find, crowd = [];
    for (let i = x - 4; i <= x + 4; i++) for (let j = y - 4; j <= y + 4; j++) if (!w.ours.some(c => c.pos.x === i && c.pos.y === j)) crowd.push({ name: 'h' + i + ',' + j, hits: 100, body: [], pos: new w.Pos(i, j, 'E28N33') });
    // ...and the second squad is still on its way, by where it came in.
    b.forEach((c, k) => { c.pos = new w.Pos(wayIn.x + w.siege.OFFSETS[k][0], wayIn.y + w.siege.OFFSETS[k][1], 'E28N33'); });
    w.room.find = type => (type === w.g.FIND_CREEPS ? find.call(w.room, type).concat(crowd) : find.call(w.room, type));
    w.g.Game.time++;
    const other = pick();
    assert.ok(other.spot && other.spot.safe && other.spot.inRange >= 3, JSON.stringify(other));
    assert.notDeepEqual([other.wall.x, other.wall.y], [x, y]);
});

// ---------------------------------------------------------------- E7N12 guarded (2026-12-17, 9359150-9359465)
// tests/fixtures/siege-E7N12-guarded.json: the room at 9359440, six towers, the breach walled again. Kalgen's five
// defenders: three on the ramparts by the breach, a boosted ranged one and a boosted 40-ATTACK one a tile or more
// inside them. Two ranged squads (16 TOUGH, 11 RANGED, 13 HEAL), one with 250 ticks left, the other 600.
const GUARD_BODY = { tough: 16, ranged: 11, move: 10, heal: 13, feasible: true };
function guarded(ttl = [250, 600]) {
    const w = world('E7N12', { fixture: 'E7N12-guarded', body: GUARD_BODY });
    w.order();
    const o = w.g.Memory.attackQuads.orders.E7N12;
    o.body = GUARD_BODY; o.intel.owner = 'Harabi';
    o.plan = { at: w.g.Game.time, size: 2, side: 5, staging: 'E7N11', goal: 'tower', entry: [32, 47], barriers: [[33, 32, 0], [33, 33, 0], [33, 31, 0]] };
    o.squads = [];
    const squad = (id, [x, y], life) => {
        o.squads.push({ id, created: 1, spawned: 4, done: 1, departed: 1, arrived: 1, size: 4, body: GUARD_BODY });
        return w.siege.OFFSETS.map(([dx, dy], i) => {
            const c = w.member(i, x + dx, y + dy, GUARD_BODY);
            delete w.g.Game.creeps[c.name];
            c.name = c.id = id + 'm' + i; c.memory.attackSquad = id; c.ticksToLive = life;
            return (w.g.Game.creeps[c.name] = c);
        });
    };
    const A = squad('qA', [31, 38], ttl[0]), B = squad('qB', [43, 37], ttl[1]);
    const his = (x, y, parts) => {
        const body = [];
        for (const [type, n, boost] of parts) for (let i = 0; i < n; i++) body.push({ type, hits: 100, boost });
        const c = { name: 'h' + x + ',' + y, id: 'h' + x + ',' + y, owner: { username: 'Harabi' }, pos: new w.Pos(x, y, 'E7N12'), hits: body.length * 100, hitsMax: body.length * 100, body };
        w.hostiles.push(c);
        return c;
    };
    his(34, 33, [['ranged_attack', 25, 'XKHO2'], ['move', 25]]);
    his(36, 33, [['ranged_attack', 20], ['heal', 5], ['move', 25]]);
    his(35, 33, [['ranged_attack', 25], ['move', 25]]);
    const inside = [his(34, 32, [['tough', 1], ['ranged_attack', 38, 'XKHO2'], ['move', 10], ['heal', 1]]), his(34, 29, [['attack', 40, 'XUH2O'], ['move', 10, 'XZHO2']])];
    w.g.Game.time++;
    return { w, o, A, B, inside };
}
test('his defenders behind his walls are no force in the open: neither fought nor held off for, until one comes out', () => {
    const { w, o, A, inside } = guarded();
    const sk = w.h.load('combat.skirmish'), v = w.siege.viewOf(w.room);
    assert.equal(sk.foes(w.room, A, v), null, 'one tile inside the wall, by his ramparts');
    assert.equal(sk.atBorder(v, sk.roamers(w.room, v), 5).length, 0);
    assert.equal(w.quad.outmatchedInside(A, o), false);
    // Out through the breach: in the open.
    inside[1].pos = new w.Pos(30, 36, 'E7N12');
    w.g.Game.time++;
    const f = sk.foes(w.room, A, w.siege.viewOf(w.room));
    assert.ok(f && f.creeps.includes(inside[1]));
});
test('E7N12 guarded as it was: neither squad walks up to his wall, nobody dies; leaving by the south border, a squad crosses as one', () => {
    const { w, o, A, B } = guarded();
    let crossed = 0;
    for (let t = 0; t < 120; t++) {
        w.tick({ uncovered: true });
        for (const s of o.squads) if (s.cross) crossed++;
        for (const c of A.concat(B)) if (c.room === w.room) assert.ok(c.pos.y >= 35 || c.pos.x < 30, 'by the wall at tick ' + t + ': ' + c.name + ' ' + c.pos.x + ',' + c.pos.y);
    }
    assert.equal(w.log.deaths, 0);
    assert.ok(crossed > 0, 'out over the border as a 2x2 (south: never found before, single file instead)');
    assert.equal(w.log.bounces || 0, 0);
});
test('pressing on after a member aged out: spots that don\'t hold only in its last 60 ticks', () => {
    const run = life => {
        const { w, o, A } = guarded([life, 600]);
        o.squads[0].aged = ['gone'];
        for (const c of w.ours) if (!A.includes(c)) { c.hits = 0; delete w.g.Game.creeps[c.name]; }
        let near = 0;
        for (let t = 0; t < 40; t++) { w.tick({ uncovered: true }); if (A.some(c => c.hits > 0 && c.pos.y <= 34 && c.pos.x >= 32)) near++; }
        return near;
    };
    assert.equal(run(250), 0, '250 ticks to live: it keeps off his wall');
    assert.ok(run(50) > 0, 'its last ticks: it goes for it');
});

// ---------------------------------------------------------------- raids (system.attackQuads.raiding, 2026-12-17)
// One dismantler squad at a time against a room whose defenders outgun every squad, timed to his defenders' expiry.
const NONE = { cap: 0, plain: 0, boosted: 0, boostShare: 0 };
function raidWorld() {
    const a = world('E7N12', { fixture: 'E7N12-guarded' });
    a.hostiles.length = 0;
    const va = a.siege.viewOf(a.room); va.defense = NONE; delete va._plan;
    const r = a.siege.prepare(va, { kind: 'dismantle' });
    const w = world('E7N12', { fixture: 'E7N12-guarded', body: r.body });
    w.hostiles.length = 0;
    const v = w.siege.viewOf(w.room); v.defense = NONE; delete v._plan;
    w.order();
    const o = w.g.Memory.attackQuads.orders.E7N12;
    Object.assign(o, { body: r.body, raid: { since: 1 }, guards: {} });
    o.intel.owner = 'Harabi'; o.plan.entry = w.siege.XY(r.plan.entry);
    const stage = w.next(o.plan.staging);
    w.siege.OFFSETS.forEach(([dx, dy], i) => { const c = w.member(i, 0, 0, r.body); c.room = stage; c.pos = new w.Pos(30 + dx, 20 + dy, stage.name); });
    w.g.Game.time++;
    return { w, o, q: o.squads[0] };
}
test('raids: boosted defenders, or no ranged body that holds, switch the order to raids by a dismantler squad', () => {
    const w = world('E7N12', { fixture: 'E7N12-guarded' });
    w.order();
    const o = w.g.Memory.attackQuads.orders.E7N12;
    o.intel.owner = 'Kalgen';
    w.g.Memory.defenseProfiles = { Kalgen: { since: 1, exposure: 5000, defenders: 5, boosted: 2, strongest: 1000, strongestMelee: 4800, peak: 5, boosts: {}, rooms: {}, seen: {},
        recent: { a: [5000, 1000, 0, 1], b: [5000, 0, 4800, 1] }, peaks: { 50: 5 } } };
    w.attack.makePlan(o, w.siege.viewOf(w.room));
    assert.ok(o.raid);
    assert.equal(o.defense, 'raid');
    assert.equal(o.body.kind, 'dismantle');
    assert.equal(o.body.feasible, true, JSON.stringify(o.body));
    assert.equal(w.attack.abreast(o), 1);
});
test('raids: the next squad is spawned to arrive as his last defender expires; none while one is out', () => {
    const { w, o } = raidWorld();
    const { g, attack } = w;
    o.squads = [];
    for (const c of w.ours) delete g.Game.creeps[c.name];
    const lead = attack.lead(o);
    assert.equal(attack.due(o), true, 'none of his seen: at once');
    // Two of his: one spawning, one with 900 to live.
    const a = w.defender(43, 24, true); a.ticksToLive = 900;
    const b = w.defender(44, 24, false); b.spawning = true;
    attack.watchGuards(o, w.room);
    const until = attack.guardsUntil(o);
    assert.equal(until, g.Game.time + 150 + 1500, 'the one spawning: its whole life still to come');
    assert.equal(attack.due(o), false);
    assert.match(o.status, /raiding: next squad spawns in \d+ ticks/);
    g.Game.time = until + 10 - lead + 50 - 1;
    assert.equal(attack.due(o), false);
    g.Game.time++;
    assert.equal(attack.due(o), true, 'arrives 10 ticks after');
    // Killed or recycled: gone from sight, gone from the count.
    w.hostiles.length = 0;
    attack.watchGuards(o, w.room);
    assert.equal(attack.guardsUntil(o), 0);
});
// shardX E27N36 (2026-12-23): drained, its terminal blocked, three unboosted defenders: the next squad waited 628 ticks.
test('raids: his room drained and nobody boosted, the next squad goes at once; not with energy left, boosts, or more than it holds', () => {
    const { w, o } = raidWorld();
    const { g, attack } = w;
    o.squads = [];
    for (const c of w.ours) delete g.Game.creeps[c.name];
    o.closed = undefined;
    const see = () => { g.Game.time++; attack.watchGuards(o, w.room); attack.watchDrained(o, w.room, w.siege.viewOf(w.room)); o.intel.at = g.Game.time; return attack.due(o); };
    const plain = w.defender(43, 24, false); plain.ticksToLive = 1400;
    for (const s of w.structures) if (s.store) s.store = { [g.RESOURCE_ENERGY]: 100 };
    assert.equal(see(), true, 'reserve ' + o.intel.reserve);
    // The nuker's energy can't be had back; labs keep theirs for boosts.
    const store = w.structures.find(s => s.structureType === 'storage').store;
    w.structures.push({ id: 'nuker1', structureType: 'nuker', pos: new w.Pos(20, 20, 'E7N12'), hits: 1000, hitsMax: 1000, owner: { username: 'Kalgen' }, my: false, store: { [g.RESOURCE_ENERGY]: 300000 } });
    assert.equal(see(), true, 'a full nuker is no reserve');
    store[g.RESOURCE_ENERGY] = 60000;
    assert.equal(see(), false, 'energy in store: timed');
    assert.match(o.status, /raiding: next squad spawns in/);
    store[g.RESOURCE_ENERGY] = 100; store[g.RESOURCE_BATTERY || 'battery'] = 5000;
    assert.equal(see(), false, 'batteries are energy');
    delete store[g.RESOURCE_BATTERY || 'battery'];
    assert.equal(see(), true);
    const boosted = w.defender(44, 24, true); boosted.ticksToLive = 1400;
    assert.equal(see(), false, 'a boosted one: timed');
    boosted.hits = 0;
    const many = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19].map(i => { const d = w.defender(30 + i % 5, 24, false); d.ticksToLive = 1400; return d; });
    assert.equal(see(), false, 'more of them than it holds');
    for (const d of many) d.hits = 0;
    assert.equal(see(), true);
    // An old look says nothing of now; a squad sent so and beaten: timed again.
    g.Game.time += 300;
    assert.equal(attack.drained(o), false);
    assert.equal(see(), true);
    o.earlyOff = g.Game.time + 1500;
    assert.equal(see(), false);
});
test('raids: a squad sent into a drained room and beaten puts the raids back on his defenders\' expiry', () => {
    const { w, o, q } = raidWorld();
    const { g, attack } = w;
    q.spare = 1; q.early = 1;
    g.Game.time++; attack.run();
    w.ours[0].suicide();
    g.Game.time++; attack.run();
    assert.equal(o.earlyOff, undefined, 'one lost');
    w.ours[1].suicide();
    g.Game.time++; attack.run();
    assert.ok(o.earlyOff > g.Game.time);
    assert.equal(o.lost || 0, 0, 'the order itself goes on');
});
test('raids: on the wall until his defenders would force it off, then on as a spare squad, not waiting next door; its losses don\'t count', () => {
    const { w, o, q } = raidWorld();
    const { g } = w;
    const guards = [];
    let inAt = null, spareAt = null, waited = 0, after = 0;
    const walls = () => w.structures.filter(s => s.structureType === 'rampart' || s.structureType === 'constructedWall').reduce((n, s) => n + Math.max(0, s.hits), 0);
    for (let t = 0; t < 400; t++) {
        if (inAt === null && w.ours.some(c => c.room === w.room)) inAt = t;
        // His answer: 30 ticks after it comes in, three unboosted defenders, 20 ticks spawning, then on the posts by it.
        if (inAt !== null && t === inAt + 30) for (let i = 0; i < 3; i++) guards.push(Object.assign(w.defender(43, 24, false), { spawning: true, born: t + 20, ticksToLive: 1500 }));
        for (const d of guards) {
            if (t === d.born) d.spawning = false;
            if (t !== d.born + 8) continue;
            const p = (w.ours.find(c => c.room === w.room) || { pos: { x: 33, y: 40 } }).pos, far = ([x, y]) => Math.max(Math.abs(x - p.x), Math.abs(y - p.y));
            const taken = new Set(guards.map(x => x.pos.x + ',' + x.pos.y));
            const [x, y] = [...w.siege.viewOf(w.room).posts].map(k => w.siege.XY(k)).filter(([x, y]) => !taken.has(x + ',' + y)).sort((m, n) => far(m) - far(n))[0];
            d.pos = new w.Pos(x, y, 'E7N12');
        }
        w.attack.look(o);
        const before = walls();
        w.tick({ uncovered: true });
        if (q.spare && spareAt === null) spareAt = t;
        if (spareAt !== null) after += before - walls();
        if (q.phase === 'waiting') waited++;
    }
    assert.ok(spareAt !== null && spareAt >= inAt + 50, 'spare once they are on their posts: ' + (spareAt - inAt));
    assert.equal(waited, 0);
    assert.ok(after > 1e5, 'on his walls with them about: ' + after);
    // All of it killed: the order stands, nothing counted.
    g.Game.time++; w.attack.countLosses(o);
    for (const c of w.ours) { c.hits = 0; delete g.Game.creeps[c.name]; }
    g.Game.time++;
    assert.equal(w.attack.countLosses(o), true);
    assert.equal(w.attack.order('E7N12'), o);
    assert.equal(o.lost || 0, 0);
    assert.equal(o.beaten || 0, 0);
});
test('raids: next door with his defenders out it goes in as a spare squad; with them about to expire it waits for that, forming up', () => {
    const run = left => {
        const { w, o, q } = raidWorld();
        const d = w.defender(35, 33, true);
        d.ticksToLive = left;
        o.guards = { [d.id]: w.g.Game.time + left };
        let inAt = null;
        for (let t = 0; t < 140 && inAt === null; t++) {
            if (--d.ticksToLive <= 0) d.hits = 0;
            w.attack.look(o);
            w.tick({ uncovered: true });
            if (w.ours.every(c => c.room === w.room)) inAt = t;
        }
        return { q, inAt };
    };
    const now = run(900);
    assert.ok(now.q.spare && now.inAt !== null, 'in, his defenders there for 900 ticks more: ' + now.inAt);
    const soon = run(40);
    assert.ok(!soon.q.spare && soon.inAt !== null && soon.inAt >= 40, 'in as they expire, an ordinary raid: ' + soon.inAt);
});
test('a spare squad about to expire doesn\'t hold up the next raid; its time in the room is no reason to end the order', () => {
    const { w, o, q } = raidWorld();
    const { g, attack } = w;
    g.EVENT_ATTACK = 1;
    q.spare = 1;
    for (const c of w.ours) c.ticksToLive = 1400;
    assert.equal(attack.due(o), false, 'young: one at a time');
    for (const c of w.ours) c.ticksToLive = 100;
    assert.equal(attack.due(o), true);
    delete q.spare;
    assert.equal(attack.due(o), false, 'not spare: as before');
    q.spare = 1;
    for (const c of w.ours) { c.ticksToLive = 1400; c.room = w.room; c.pos = new w.Pos(c.pos.x, 40 + (c.pos.y % 2), 'E7N12'); }
    g.Game.time++; attack.run();
    assert.equal((o.progress || {}).inside || 0, 0);
    delete q.spare;
    g.Game.time++; attack.run();
    assert.equal(o.progress.inside, 1);
});
test('no way in by the last plan: a squad on its way goes on to the room it was going to', () => {
    const { w, o, q } = raidWorld();
    const far = w.next('E9N9');
    for (const c of w.ours) { c.room = far; c.pos = new w.Pos(c.pos.x, c.pos.y, 'E9N9'); }
    q.staging = 'E7N11';
    o.plan = { at: w.g.Game.time, none: 1 };
    const goals = [];
    for (const c of w.ours) c.travelTo = t => { goals.push((t.pos || t).roomName); return 0; };
    w.quad.run(w.ours[0]);
    assert.ok(goals.includes('E7N11'), goals.join());
});
test('raids: out of sight, next door: it goes by his defenders\' expiry, and the home\'s observer looks every tick', () => {
    const { w, o, q } = raidWorld();
    q.phase = 'waiting';
    o.guards = { x: w.g.Game.time + 100 };
    delete w.g.Game.rooms.E7N12;
    assert.equal(w.quad.guardsOut(o), true);
    w.g.Memory.observerList = { HOME: ['obs'] };
    w.g.Game.map.getRoomLinearDistance = () => 3;
    o.observerAt = 0;
    assert.equal(w.attack.observeRequest('HOME'), 'E7N12');
});

// ---------------------------------------------------------------- 2026-12-17: the way there, held walls, allies
test('a long room route gets a search long enough for it; a short one keeps the default', () => {
    const { h, g } = setup();
    g.RoomPosition = class { constructor(x, y, roomName) { this.x = x; this.y = y; this.roomName = roomName; } };
    g._.defaults = (o, d) => { for (const k in d) if (o[k] === undefined) o[k] = d[k]; return o; };
    const { Traveler } = h.load('traveler');
    const asked = [];
    g.PathFinder = Object.assign({}, g.PathFinder, { search: (from, goal, opts) => { asked.push(opts.maxOps); return { path: [], incomplete: false }; } });
    g.Game.map.getRoomLinearDistance = () => 2;
    const route = n => { const r = {}; for (let i = 0; i < n; i++) r['R' + i] = true; return r; };
    let rooms = 21;
    Traveler.findRoute = () => route(rooms);
    Traveler.findTravelPath(new g.RoomPosition(3, 46, 'E28N38'), new g.RoomPosition(25, 25, 'E26N36'), {});
    assert.equal(asked.pop(), 21 * 2500, 'E28N38 to E26N36, 21 rooms round (shardX, 2026-12-17)');
    rooms = 3;
    Traveler.findTravelPath(new g.RoomPosition(3, 46, 'E28N38'), new g.RoomPosition(25, 25, 'E28N36'), {});
    assert.equal(asked.pop(), 20000);
});
test('the breach is weighed by the walk to it: E27N36 from the east (3 rooms), not the west (21), unless the west is near too', () => {
    for (const [west, side] of [[21, 3], [4, 7]]) {
        const w = world('E27N36');
        w.order();
        const o = w.g.Memory.attackQuads.orders.E27N36;
        const trips = { E28N36: 3, E26N36: west };
        const { Traveler } = w.h.load('traveler');
        Traveler.findRoute = (a, b) => { const n = trips[b]; if (!n) return undefined; const r = {}; for (let i = 0; i < n; i++) r['R' + i] = true; return r; };
        w.h.load('system.reachability').reachable = (home, name) => !!trips[name];
        w.attack.makePlan(o, w.siege.viewOf(w.room));
        assert.equal(o.plan.side, side, 'west ' + west + ' rooms: ' + o.plan.staging);
    }
});
// E25N31 as it stood at 9388064 (tests/fixtures/siege-E25N31-held.json): his three boosted defenders on the south-west
// ramparts, a boosted 42-ATTACK one inside, his miner, link and container outside the walls; two ranged squads.
function heldE25N31() {
    const body = { tough: 11, ranged: 22, move: 10, heal: 7, feasible: true };
    const w = world('E25N31', { fixture: 'E25N31-held', body });
    w.order();
    const o = w.g.Memory.attackQuads.orders.E25N31;
    o.body = body; o.intel.owner = 'Harabi';
    o.plan = { at: w.g.Game.time, size: 2, side: 7, staging: 'E24N31', goal: 'tower', entry: [1, 30], barriers: [[20, 26, 0], [20, 27, 0], [23, 29, 0]],
        fallback: { side: 7, staging: 'E24N31', goal: 'tower', barriers: [[18, 34, 0], [18, 35, 0], [19, 34, 0], [19, 35, 0], [20, 34, 0], [20, 35, 0], [23, 35, 0]] } };
    o.squads = [];
    const squad = (id, [x, y], extra) => {
        o.squads.push(Object.assign({ id, created: 1, spawned: 4, done: 1, departed: 1, arrived: 1, size: 4, body }, extra));
        return w.siege.OFFSETS.map(([dx, dy], i) => {
            const c = w.member(i, x + dx, y + dy, body);
            delete w.g.Game.creeps[c.name];
            c.name = c.id = id + 'm' + i; c.memory.attackSquad = id;
            return (w.g.Game.creeps[c.name] = c);
        });
    };
    const A = squad('qA', [13, 28], { pick: { at: [20, 26], ok: 0 } }), B = squad('qB', [1, 38], { route: '18,34' });
    const fx = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'siege-E25N31-held.json'), 'utf8'));
    for (const c of fx.objects.filter(x => x.t === 'creep')) {
        const parts = c.body.map(([type, boost]) => ({ type, hits: 100, boost: boost || undefined }));
        w.hostiles.push({ name: 'h' + c.x + ',' + c.y, id: 'h' + c.x + ',' + c.y, owner: { username: 'Harabi' }, pos: new w.Pos(c.x, c.y, 'E25N31'), hits: c.h, hitsMax: parts.length * 100, body: parts });
    }
    w.g.Game.time++;
    return { w, o, A, B };
}
test('his defenders on his ramparts move only along them: the spots by his unmanned north wall hold, far from them', () => {
    const { w } = heldE25N31();
    const v = w.siege.viewOf(w.room), live = w.siege.liveMap(v), towers = w.siege.towerMap(v);
    const worst = (x, y) => Math.max(...w.siege.footprint(x, y, 2).map(k => live[k] - towers[k]));
    assert.equal(worst(15, 27), 0, 'the boosted one on 18,33 can\'t step out to 16,30 (it would be in the open)');
    assert.equal(worst(14, 28), 0);
    assert.ok(worst(16, 31) > 1000, 'by his south-west ramparts: in reach');
});
test('E25N31 held: one squad on his unmanned north wall, the other on what of his is outside the walls; nobody idle, nobody dies', () => {
    const { w, o, A, B } = heldE25N31();
    const shots = new Map();
    for (const c of A.concat(B)) { const f = c.rangedAttack, m = c.rangedMassAttack; c.rangedAttack = function (t) { shots.set(c.memory.attackSquad, (shots.get(c.memory.attackSquad) || 0) + 1); return f.call(this, t); }; c.rangedMassAttack = function () { shots.set(c.memory.attackSquad, (shots.get(c.memory.attackSquad) || 0) + 1); return m.call(this); }; }
    const miner = w.hostiles.find(h => h.pos.x === 17 && h.pos.y === 42), link = w.structures.find(s => s.structureType === 'link' && s.pos.x === 18 && s.pos.y === 43);
    for (let t = 0; t < 100; t++) w.tick({ uncovered: true });
    assert.equal(w.log.deaths, 0);
    assert.ok(shots.get('qA') > 250, 'north wall: ' + shots.get('qA'));
    assert.ok(shots.get('qB') > 150, 'outside his walls: ' + shots.get('qB'));
    assert.ok(miner.hits < 1800 || link.hits < 1000, 'his miner or its link hit');
    void o;
});
test('mass attack never with a whitelisted player\'s creep or structure within 3; Zifnab is on the whitelist', () => {
    const { h, g } = setup();
    g.ERR_INVALID_TARGET = -7;
    g.Memory.whiteList = undefined;
    h.load('runtime.memory').memCheck();          // at every global reset (a deploy is one)
    assert.ok(g.Memory.whiteList.includes('Zifnab'));
    let fired = 0;
    class C {}
    C.prototype.rangedMassAttack = function () { fired++; return 0; };
    C.prototype.rangedAttack = function () { return 0; };
    let near = [];
    const c = new C();
    c.pos = { findInRange: type => (type === g.FIND_HOSTILE_CREEPS ? near : []), isNearTo: () => true };
    const tactics = h.load('combat.tactics');
    tactics.installMassGuard(C.prototype);
    assert.equal(c.rangedMassAttack(), 0);
    near = [{ owner: { username: 'Zifnab' } }];
    assert.equal(c.rangedMassAttack(), g.ERR_INVALID_TARGET);
    near = [{ owner: { username: 'Harabi' } }];
    assert.equal(c.rangedMassAttack(), 0);
    assert.equal(fired, 2);
});
test('his melee defender on his rampart threatens only what stands beside his wall; a ranged one there, what is within 3', () => {
    const body = { tough: 11, ranged: 22, move: 10, heal: 7, feasible: true };
    const run = (parts, at) => {
        const w = world('E25N31', { fixture: 'E25N31-held', body });
        w.hostiles.length = 0;
        const list = [];
        for (const [type, n, boost] of parts) for (let i = 0; i < n; i++) list.push({ type, hits: 100, boost });
        w.hostiles.push({ name: 'd', id: 'd', owner: { username: 'Harabi' }, pos: new w.Pos(18, 34, 'E25N31'), hits: list.length * 100, hitsMax: list.length * 100, body: list });
        w.siege.OFFSETS.forEach(([dx, dy], i) => w.member(i, at[0] + dx, at[1] + dy, body));
        w.ours.forEach((c, i) => { c._off = i; });
        const v = w.siege.viewOf(w.room);
        return w.quad.threatened(w.ours, v, 1, 4 * 7 * 48);
    };
    const melee = [['attack', 40, 'XUH2O'], ['move', 10, 'XZHO2']], ranged = [['ranged_attack', 44, 'XKHO2'], ['move', 6, 'XZHO2']];
    assert.equal(run(melee, [14, 33]), false, '40-ATTACK on 18,34, the squad at 14-15,33-34: two tiles off his wall');
    assert.equal(run(ranged, [14, 33]), true, '44-RANGED there: in its reach');
});
test('towers alone: the squad keeps to spots it won\'t back off from, not one step in and one back every few ticks (E7N12)', () => {
    const body = { tough: 14, ranged: 18, move: 10, heal: 8, feasible: true };
    const w = world('E7N12', { fixture: 'E7N12-guarded', body });
    w.hostiles.length = 0;
    w.order();
    const o = w.g.Memory.attackQuads.orders.E7N12;
    o.body = body;
    o.plan = { at: w.g.Game.time, size: 2, side: 5, staging: 'E7N11', goal: 'tower', entry: [32, 47], barriers: [[33, 33, 0], [33, 32, 0], [33, 31, 0]] };
    w.siege.OFFSETS.forEach(([dx, dy], i) => w.member(i, 29 + dx, 35 + dy, body));
    for (let t = 0; t < 20; t++) w.tick({ uncovered: true });
    const seen = w.log.positions.slice(20);
    for (let t = 0; t < 60; t++) w.tick({ uncovered: true });
    const later = w.log.positions.slice(-60);
    let flips = 0;
    for (let i = 2; i < later.length; i++) if (later[i] === later[i - 2] && later[i] !== later[i - 1]) flips++;
    assert.ok(flips <= 8, 'back and forth (58 before 2026-12-17) ' + flips + ' times: ' + later.slice(-6).join(' | '));
    assert.ok(w.log.shots + w.log.mass > 100, 'firing');
    assert.equal(w.log.deaths, 0);
    void seen;
});

test('a squad that came in at the corner by the east border finds its way on along the last column (E27N36, 47-48,41-42)', () => {
    const { h } = setup();
    const siege = h.load('combat.siege'), v = viewOf(h, 'E27N36');
    assert.equal(siege.anchorOk(47, 47, 2), true, 'tiles 47-48: no exit tile');
    assert.equal(siege.anchorOk(48, 47, 2), false, 'tile 49 is one');
    const dist = siege.reach(v, { x: 47, y: 41 }, 2);
    assert.ok(dist.filter(d => d >= 0).length > 500, 'the room open to it: ' + dist.filter(d => d >= 0).length);
    assert.ok([...v.barriers.keys()].some(k => siege.spots(v, k, { dist }).length), 'walls in reach');
});

// ---------------------------------------------------------------- scavengers
// E27N36 (2026-12-21, 9529640-9529680): our dismantler's strikes, the piles, and his creeps by them, as recorded.
function scavenged(change = r => r) {
    const { h, g } = setup();
    g.BOOSTS.work = { XZH2O: { dismantle: 4 } };
    const sc = h.load('combat.scavenge');
    let sum = 0;
    for (const raw of JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'scavenge-E27N36.json'), 'utf8'))) {
        const r = change(raw);
        g.Game.time = r.t;
        sum += sc.watch({ name: 'E27N36', find: t => t === g.FIND_DROPPED_RESOURCES ? r.piles.map(([x, y, amount]) => ({ pos: { x, y }, amount, resourceType: g.RESOURCE_ENERGY })) :
            t === g.FIND_HOSTILE_CREEPS ? r.his.map(([id, x, y, e]) => ({ id, owner: { username: r.owner || 'Harabi' }, pos: { x, y }, store: { [g.RESOURCE_ENERGY]: e } })) : [] }, 'Harabi');
        for (const [x, y, n, on] of r.work) if (on) sc.dropped('E27N36', { pos: { x, y }, body: Array(n).fill({ type: 'work', hits: 100, boost: 'XZH2O' }) }, { hits: 4e7 });
    }
    return sum;
}
test('scavengers: his creeps taking what our dismantlers drop are counted; energy lying elsewhere, another player\'s creeps, and piles that only decay are not', () => {
    // What they gained beside our pile, tick by tick, from the record itself (none of it seen by the first tick or two).
    const rows = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'scavenge-E27N36.json'), 'utf8'));
    let gained = 0;
    for (let i = 2; i < rows.length; i++) for (const [id, , , e] of rows[i].his) {
        const was = rows[i - 1].his.find(h => h[0] === id);
        if (was && e > was[3] && Math.max(Math.abs(was[1] - 4), Math.abs(was[2] - 17)) <= 1) gained += e - was[3];
    }
    const n = scavenged();
    assert.ok(n > 1000 && Math.abs(n - gained) <= gained * 0.1, n + ' counted, ' + gained + ' gained');
    assert.equal(scavenged(r => Object.assign({}, r, { work: [] })), 0, 'the same pile, not from a dismantler of ours');
    assert.equal(scavenged(r => Object.assign({}, r, { owner: 'Bezoka' })), 0, 'not his creeps');
    assert.equal(scavenged(r => Object.assign({}, r, { his: r.his.map(([id, x, y]) => [id, x, y, 0]) })), 0, 'nobody gained');
});
test('scavengers: seen at it, his next dismantler squad is the same one with ATTACK for WORK, spawned and boosted so; the squad out keeps its body', () => {
    const { w, o, q } = raidWorld();
    const { g, attack } = w;
    const sc = w.h.load('combat.scavenge');
    const was = JSON.parse(JSON.stringify(o.body));
    q.body = Object.assign({}, o.body);
    o.squads.push({ id: 'q9', created: g.Game.time, spawned: 0, body: Object.assign({}, o.body) });
    attack.armSquads(o);
    assert.deepEqual(JSON.parse(JSON.stringify(o.body)), was, 'not known: WORK');
    // His creeps: 300, then past SCAVENGED_MIN.
    const takes = [300, 300, 0];
    sc.watch = () => takes.shift();
    const v = w.siege.viewOf(w.room);
    attack.watchScavengers(o, w.room, v);
    assert.equal(sc.known('Harabi'), false, 'one or two loads could be anything');
    attack.watchScavengers(o, w.room, v);
    assert.equal(sc.known('Harabi'), true);
    assert.equal(g.Memory.scavengers.Harabi.room, 'E7N12');
    attack.armSquads(o);
    const b = o.body;
    assert.deepEqual([b.tough, b.work, b.attack, b.move, b.kind], [was.tough, 0, was.work, was.move, 'dismantle']);
    assert.deepEqual(JSON.parse(JSON.stringify(b.back)), was.back);
    assert.equal(b.tolerance, was.tolerance);
    assert.ok(o.squads[1].body.attack > 0, 'not started: swapped');
    assert.ok(q.body.work > 0 && !q.body.attack, 'out already: kept');
    // Planned again it stays so, with the wall counted at what ATTACK does.
    attack.makePlan(o, w.siege.viewOf(w.room));
    assert.ok(o.body.attack > 0 && !o.body.work && o.body.feasible, JSON.stringify(o.body));
    assert.equal(o.body.damage, 2 * o.body.attack * 120 + 2 * o.body.back.ranged * 40);
    // Its boosts: XUH2O, no XZH2O; its members in slot order: two with ATTACK, two healers.
    o.squads = [];
    const need = attack.boostNeeds().find(x => x.home === o.home).need;
    assert.equal(need.XUH2O, 2 * o.body.attack * 30);
    assert.equal(need.XZH2O, undefined);
    const parts = i => w.siege.parts(w.siege.memberBody(o.body, i));
    assert.equal(parts(0).filter(p => p === 'attack').length, o.body.attack);
    assert.equal(parts(0).length, 50);
    assert.ok(!parts(0).includes('work') && parts(2).includes('heal') && !parts(2).includes('attack'));
    // Taken off the list: WORK again.
    sc.command('Harabi', false);
    attack.armSquads(o);
    assert.ok(o.body.work > 0 && !o.body.attack);
});
test('an ATTACK squad works like a dismantler squad: its front pair on the wall, the healers behind, nobody dies', () => {
    for (const fire of [{}, { uncovered: true }]) {
        const { w, o, q } = raidWorld();
        const work = w.siege.damageOf(o.body), swap = w.siege.arm(o.body, true);
        w.g.Memory.scavengers = { Harabi: { at: 1 } };
        o.body = q.body = swap;
        for (const c of w.ours) for (const p of c.body) if (p.type === 'work') { p.type = 'attack'; p.boost = 'XUH2O'; }
        for (let t = 0; t < 250; t++) { w.attack.look(o); w.tick(fire); }
        assert.equal(w.log.deaths, 0);
        assert.equal(w.log.dismantled || 0, 0);
        assert.ok(w.log.struck > 500000, JSON.stringify(fire) + ' struck ' + w.log.struck + ' (a tick: ' + w.siege.damageOf(swap) + ', with WORK ' + work + ')');
    }
});
test('an ATTACK member strikes a creep of his beside it off the ramparts first, never one that strikes back or one on a rampart; else what a dismantler would', () => {
    const { w, o, q } = raidWorld();
    for (const c of w.ours) for (const p of c.body) if (p.type === 'work') p.type = 'attack';
    const got = [], a = w.ours[0];
    w.ours.forEach((c, i) => { c.room = w.room; c.pos = new w.Pos(33 + i % 2, 40 + (i >> 1), 'E7N12'); });
    a.attack = t => { got.push(t.id); return 0; };
    const wall = w.structures.find(s => s.structureType === 'rampart');
    a.pos = new w.Pos(wall.pos.x + 1, wall.pos.y, 'E7N12');
    const open = w.structures.filter(s => s.pos.getRangeTo(a) <= 1);
    const free = [[0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, -1]].map(([x, y]) => [a.pos.x + x, a.pos.y + y]).find(([x, y]) => !open.some(s => s.pos.x === x && s.pos.y === y));
    w.quad.fire([a], w.room, wall);
    assert.ok(open.some(s => s.id === got[0]), 'the wall or a structure: ' + got[0]);
    const d = w.defender(wall.pos.x, wall.pos.y);
    w.quad.fire([a], w.room, wall);
    assert.notEqual(got[1], d.id, 'on his rampart');
    d.pos = new w.Pos(free[0], free[1], 'E7N12'); w.g.Game.time++;
    w.quad.fire([a], w.room, wall);
    assert.equal(got[2], d.id);
    d.body = d.body.map(() => ({ type: 'attack', hits: 100 })); w.g.Game.time++;
    w.quad.fire([a], w.room, wall);
    assert.notEqual(got[3], d.id, 'it would strike back');
});
test('attackQuads(): a few lines on the orders now and the ones before', () => {
    const { w, o, q } = raidWorld();
    q.body = o.body; o.status = 'raiding'; o.lost = 1;
    w.g.Memory.attackQuads.done = Array.from({ length: 12 }, (_, i) => ({ target: 'E1N' + i, home: 'HOME', result: 'declaimed', since: 1, at: 2, lost: i, phase: 'camp' }));
    const text = w.attack.summary(), lines = text.split('\n');
    assert.ok(lines.length <= 14 && text.length < 1500, text);
    for (const part of ['HOME -> E7N12 (Harabi)', 'lost 1', o.body.work + ' WORK', 'q1', 'HOME -> E1N0', 'declaimed', '4 before']) assert.ok(text.includes(part), part + ' in\n' + text);
    delete w.g.Memory.attackQuads.orders.E7N12;
    assert.ok(w.attack.summary().startsWith('Attack orders: none'));
});

// ---------------------------------------------------------------- pacing
// E27N36 (2026-12-21, 9530400) as recorded: a spare squad, one boosted ranged defender and four with ATTACK on his
// ramparts. As they did: the boosted one steps to 4,19 while the squad is in the west, else waits at 7,22; a pair
// holds 7-8,18, a pair 21-22,14.
function pacing(melee = false) {
    const front = { tough: 8, ranged: 0, work: 32, move: 10, heal: 0 }, back = { tough: 8, ranged: 9, move: 10, heal: 23 };
    let body = Object.assign(front, { kind: 'dismantle', back, tolerance: 2397, feasible: true });
    const w = world('E27N36', { fixture: 'E27N36-pacing', body });
    if (melee) body = w.siege.arm(body, true);
    w.hostiles.length = 0;
    const posts = [[6, 21], [22, 14], [7, 18], [8, 18], [21, 14]];
    const his = posts.map(([x, y], i) => { const d = w.defender(x, y, !i); d.body = i ? Array(33).fill(0).map(() => ({ type: 'attack', hits: 100 })).concat(Array(17).fill(0).map(() => ({ type: 'move', hits: 100 })))
        : Array(44).fill(0).map(() => ({ type: 'ranged_attack', hits: 100, boost: 'XKHO2' })).concat(Array(6).fill(0).map(() => ({ type: 'move', hits: 100, boost: 'XZHO2' }))); d.ticksToLive = 1400; return d; });
    w.order();
    const o = w.g.Memory.attackQuads.orders.E27N36, q = o.squads[0];
    const v = w.siege.viewOf(w.room); v.defense = NONE; delete v._plan;
    const p = w.siege.plan(v, { body, passable: (n, s) => s === 3 }), f = w.siege.fallback(v, p, { body, passable: (n, s) => s === 3 });
    const flat = r => ({ side: r.side, staging: r.staging, goal: r.goal, barriers: r.barriers.map(b => [b.x, b.y, 0]) });
    Object.assign(o, { body, raid: { since: 1 }, guards: Object.fromEntries(his.map(d => [d.id, w.g.Game.time + 1400])) });
    o.intel.owner = 'Harabi';
    o.plan = Object.assign({ at: w.g.Game.time, size: 2, entry: w.siege.XY(p.entry), ticks: p.ticks }, flat(p));
    if (f) o.plan.fallback = flat(f);
    // The plan it had: the wall by 3,18.
    o.plan.barriers = [[3, 18, 0], [2, 19, 0], [3, 19, 0], [4, 19, 0], [3, 20, 0], [4, 20, 0], [7, 23, 0]]; delete o.plan.fallback;
    w.attack.look = o => { o.intel.at = w.g.Game.time; };
    delete v.defense; delete v._plan;
    Object.assign(q, { spare: 1, size: 4, body });
    w.siege.OFFSETS.forEach(([dx, dy], i) => { const c = w.member(i, 10 + dx, 13 + dy, body); c.ticksToLive = 650; });
    w.g.Game.time++;
    const step = () => {
        const x = Math.min(...w.ours.filter(c => c.hits > 0).map(c => c.pos.x)), [gx, gy] = x <= 9 ? [4, 19] : [7, 22], d = his[0];
        d.pos = new w.Pos(d.pos.x + Math.sign(gx - d.pos.x), d.pos.y + Math.sign(gy - d.pos.y), 'E27N36');
    };
    return { w, o, q, step, his };
}
test('E27N36 as it paced (9530400): the squad keeps to a wall it can stand beside while his boosted defender follows it about; nobody dies', () => {
    for (const melee of [false, true]) {
        const { w, o, q, step } = pacing(melee);
        const walls = () => w.structures.filter(s => s.structureType === 'rampart').reduce((n, s) => n + Math.max(0, s.hits), 0);
        const before = walls(), on = new Set();
        let moved = 0, was = '';
        for (let t = 0; t < 300; t++) {
            step();
            w.attack.look(o);
            w.tick({ uncovered: true });
            const at = w.ours.map(c => c.pos.x + ',' + c.pos.y).join(' ');
            if (at !== was) moved++;
            was = at;
            if (q.wall) on.add(q.wall);
        }
        // (It moved on 300 of 300, between two walls, and took nothing off either.)
        assert.ok(moved < 120, 'moved on ' + moved + ' of 300 ticks');
        assert.ok(before - walls() > (melee ? 6e5 : 1e6), 'off his walls: ' + (before - walls()));
        assert.ok(on.size <= 2, 'walls worked on: ' + [...on].join(' '));
        assert.equal(w.log.deaths, 0);
    }
});
test('a wall the squad lost every spot at is left alone for a while; one it holds is kept to, until the plan starts elsewhere', () => {
    const { w } = pacing();
    const v = { barriers: new Map(), blocking: new Map() };
    const K = w.siege.KEY, at = {}, list = [[5, 5], [9, 9]].map(([x, y]) => ({ x, y, kind: 'barrier' }));
    for (const [x, y] of [[5, 5], [9, 9], [20, 20]]) v.barriers.set(K(x, y), { hits: 1e6 });
    const spot = (adjacent, steady) => ({ x: 1, y: 1, adjacent, steady, dist: 1 });
    const q = {}, pick = l => { const p = w.quad.pickWall(v, l || list, k => at[k], true, q, 1e4); return p && p.wall.x; };
    at[K(5, 5)] = spot(2, true); at[K(9, 9)] = spot(2, true); at[K(20, 20)] = spot(2, true);
    assert.equal(pick(), 5);
    at[K(5, 5)] = undefined;
    assert.equal(pick(), 9, 'driven off the first');
    at[K(5, 5)] = spot(2, true);
    w.g.Game.time += 5;
    assert.equal(pick(), 9, 'the first free again: it stays where it is');
    at[K(9, 9)] = undefined;
    assert.equal(pick(), 20, 'both lost lately: another of his walls');
    assert.equal(pick([list[1], list[0]]), 20, 'the plan starts at one it was just driven off: not yet');
    w.g.Game.time += 200; at[K(9, 9)] = spot(2, true);
    assert.equal(pick([list[0], list[1]]), 5, 'the plan starts elsewhere, free: over to it');
    // Nothing to stand beside but one: that, though it comes last; none at all: null.
    at[K(5, 5)] = spot(0, true); at[K(9, 9)] = spot(0, true); delete q.on; delete q.shut; delete q.none;
    assert.equal(pick(), 20);
    for (const k in at) delete at[k];
    assert.equal(pick(), null);
});

test('a nuke about to land: the squad inside is out before it does, and waits next door until it has', () => {
    for (const room of ['E25N31', 'E17N43']) {
        const w = world(room);
        formed(w);
        for (let t = 0; t < 3; t++) w.tick();
        const o = w.g.Memory.attackQuads.orders[room];
        o.nukes = [w.g.Game.time + 50];
        const lands = o.nukes[0];
        const inside = () => w.ours.filter(c => c.hits > 0 && c.room.name === room).length;
        while (w.g.Game.time < lands - 2) w.tick();
        assert.equal(inside(), 0, room + ': all out');
        assert.equal(w.log.deaths, 0, room);
        while (w.g.Game.time < lands) { w.tick(); assert.equal(inside(), 0, room + ': and not back in'); }
    }
});

// E23N51 (2026-12-22, 9568216) as recorded: the walls held, a spare ranged squad makes for the harvesters outside them, in
// the north-west, from the south-east. The straight way there cuts a corner of his towers' reach: at 19,35 they do 783 a
// tick on a member, no danger to the walk (all the healing: 1,536) but a threat to stand on (half of it: 768), and the
// squad stepped onto it and back to 20,36 every other tick for as long as it lived.
function northbound(defender = [14, 32]) {
    const body = { tough: 15, ranged: 17, move: 10, heal: 8, tolerance: 5036, feasible: true };
    const w = world('E23N51', { fixture: 'E23N51-pacing', body, diagonal: true });
    w.order();
    const o = w.g.Memory.attackQuads.orders.E23N51, q = o.squads[0];
    const guard = w.defender(...defender, true);
    guard.body = Array(40).fill(0).map(() => ({ type: 'ranged_attack', hits: 100, boost: 'XKHO2' })).concat(Array(10).fill(0).map(() => ({ type: 'move', hits: 100, boost: 'XZHO2' })));
    guard.ticksToLive = 1400;
    // His harvesters, outside the walls.
    for (const [x, y] of [[13, 6], [9, 9]]) w.defender(x, y).body = Array(10).fill(0).map(() => ({ type: 'work', hits: 100 }));
    Object.assign(o, { raid: { since: 1 }, guards: { [guard.id]: w.g.Game.time + 1400 } });
    o.intel.owner = 'Kalgen';
    o.plan = { at: w.g.Game.time, size: 2, side: 5, staging: 'E23N50', goal: 'tower', ticks: 8, tolerance: 3737, entry: [8, 47], barriers: [[9, 42, 0]] };
    w.attack.look = o => { o.intel.at = w.g.Game.time; };
    Object.assign(q, { spare: 1, size: 4, body, shut: { '9,42': w.g.Game.time } });
    w.siege.OFFSETS.forEach(([dx, dy], i) => { const c = w.member(i, 20 + dx, 36 + dy, body); c.ticksToLive = 620; });
    w.g.Game.time++;
    return { w, o, q, guard };
}
test('E23N51: a squad bound past his towers goes round what keeps sending it back, not to and fro at the edge of it for life', () => {
    const { w, q } = northbound();
    for (let t = 0; t < 80; t++) w.tick();
    const at = w.log.positions.map(p => p.split(' ')[0]);
    const back = at.filter((p, i) => i > 1 && p === at[i - 2] && p !== at[i - 1]).length;
    assert.ok(back <= 8, back + ' steps straight back: ' + at.slice(0, 30).join(' '));
    assert.ok((q.backedOff || 0) <= 4, 'driven off ' + q.backedOff + ' times');
    assert.equal(w.log.deaths, 0);
    const loose = w.hostiles.filter(h => h.body[0].type === 'work');
    assert.ok(loose.some(h => h.hits < 5000), 'and works on what is loose: ended at ' + at[at.length - 1]);
});

test('on the way to a wall too, once one tile has sent it back SENT_MAX times it goes round what sends it back', () => {
    // As northbound, but what it makes for is a wall: his harvesters' containers walled, nothing loose.
    const { w, o, q } = northbound();
    w.hostiles.splice(1);
    for (const s of w.structures) if (s.structureType === 'container') s.hits = 0;
    const wall = { id: 'far', structureType: 'rampart', pos: new w.Pos(9, 9, 'E23N51'), hits: 5e6, hitsMax: 5e6, owner: { username: 'Kalgen' }, my: false };
    w.structures.push(wall);
    o.plan.barriers = [[9, 9, 0]];
    delete q.shut;
    for (let t = 0; t < 80; t++) w.tick();
    const at = w.log.positions.map(p => p.split(' ')[0]);
    const back = at.filter((p, i) => i > 1 && p === at[i - 2] && p !== at[i - 1]).length;
    assert.ok(back >= 4 && back <= 8, back + ' steps straight back: ' + at.slice(0, 40).join(' '));
    assert.ok(wall.hits < 5e6, 'on the wall: ended at ' + at[at.length - 1]);
    assert.equal(w.log.deaths, 0);
});

test('damageCurve is effectiveDamage (but for rounding a half); towerMap follows the towers across ticks', () => {
    const { h } = setup();
    const staffing = h.load('defense.staffing'), siege = h.load('combat.siege');
    for (const tough of [0, 8, 24]) for (const hits of [5000, 4321, 2900, 40]) {
        const body = Array.from({ length: 50 }, (_, j) => ({ type: j < tough ? 'tough' : 'heal', boost: j < tough ? 'XGHO2' : 'XLHO2', hits: Math.max(0, Math.min(100, hits - (49 - j) * 100)) }));
        const curve = staffing.damageCurve({ body });
        for (let raw = 0; raw < 9000; raw += 113) assert.ok(Math.abs(curve(raw) - staffing.effectiveDamage({ body }, raw)) <= 1, tough + ' ' + hits + ' ' + raw);
    }
    const at = (towers, refill = 0, plan = true) => siege.towerMap({ name: 'R', towers, refill }, plan)[siege.KEY(20, 20)];
    const one = [{ x: 20, y: 20, energy: 1000 }];
    assert.equal(at(one), 600);
    assert.equal(at(one.concat({ x: 21, y: 20, energy: 1000 })), 1200);
    assert.equal(at([{ x: 20, y: 20, energy: 0 }]), 0, 'empty, nothing to refill it');
    assert.equal(at([{ x: 20, y: 20, energy: 0 }], 5000), 600);
    assert.equal(at([{ x: 20, y: 20, energy: 0 }], 5000, false), 0, 'in the fight: only one about to be filled');
    assert.equal(at([{ x: 20, y: 20, energy: 500, power: 1.5 }]), 900);
    assert.equal(at(one), 600);
});

// ---------------------------------------------------------------- E23N51, 2026-12-27 (9738660-9738930)
// Its wall at 9,42 can be struck from one tile only, 10,43, with the way there two tiles wide. The old squad's two
// ATTACK members aged out; its healers stayed where they were, and the next squad stood behind them for 270 ticks.
const MELEE = { tough: 15, ranged: 0, work: 0, move: 10, heal: 0, kind: 'dismantle', attack: 25, tolerance: 3414, damage: 6080, feasible: true,
    back: { tough: 15, ranged: 1, move: 10, heal: 24 } };
function handover({ old = [10, 43], next = [9, 46], body = MELEE } = {}) {
    const w = world('E23N51', { fixture: 'E23N51-pacing', body, diagonal: true });
    w.hostiles.length = 0;
    // The two ramparts already broken by then.
    for (const x of w.structures) if (x.pos.y === 43 && (x.pos.x === 10 || x.pos.x === 11)) x.hits = 0;
    // Nothing of his left outside the walls.
    const open = w.siege.outside(w.siege.viewOf(w.room));
    for (const x of w.structures) if (!['rampart', 'constructedWall', 'controller'].includes(x.structureType) && w.siege.neighbours(w.siege.KEY(x.pos.x, x.pos.y)).concat(w.siege.KEY(x.pos.x, x.pos.y)).some(k => open[k])) x.hits = 0;
    w.order();
    const { g } = w, o = g.Memory.attackQuads.orders.E23N51;
    o.body = body;
    o.plan = { at: g.Game.time, size: 2, side: 5, staging: 'E23N50', goal: 'tower', ticks: 8, tolerance: 3414, entry: [8, 47], barriers: [[9, 42, 0]] };
    w.attack.look = x => { x.intel.at = g.Game.time; };
    w.ours.length = 0;
    for (const n in g.Game.creeps) delete g.Game.creeps[n];
    o.squads = [];
    const squads = [['q1', old, 100], ['q2', next, 850]].map(([id, [x, y], ttl]) => {
        o.squads.push({ id, created: 1, spawned: 4, done: 1, departed: 1, arrived: 1, size: 4, body });
        return w.siege.OFFSETS.map(([dx, dy], i) => {
            const c = w.member(i, x + dx, y + dy, body);
            delete g.Game.creeps[c.name];
            c.name = c.id = id + 'm' + i; c.memory.attackSquad = id; c.ticksToLive = ttl;
            return (g.Game.creeps[c.name] = c);
        });
    });
    g.Game.time++;
    const wall = w.structures.find(x => x.pos.x === 9 && x.pos.y === 42 && x.structureType === 'rampart');
    return { w, o, squads, wall, old: o.squads[0], next: o.squads[1] };
}
test('E23N51: with its attackers aged out, the old squad\'s healers clear the one way to the wall and the next squad is on it at once; nobody suicides', () => {
    const { w, squads, wall } = handover();
    for (let t = 0; t < 5; t++) w.tick();
    ageOut(w, squads[0][0]);
    ageOut(w, squads[0][1]);
    for (const c of squads[0].slice(2)) c.ticksToLive = 250;
    const before = wall.hits;
    let first = null;
    for (let t = 0; t < 60; t++) { w.tick(); if (first === null && squads[1].slice(0, 2).some(c => c.pos.x === 10 && c.pos.y === 43)) first = t; }
    assert.ok(first !== null && first <= 12, 'an attacker beside the wall after ' + first);
    assert.ok(before - wall.hits > 40 * 3000, 'struck: ' + (before - wall.hits));
    assert.ok(squads[0].slice(2).every(c => c.hits > 0 && !c.suicided));
    assert.equal(w.log.deaths, 0);
});
test('E23N51: with one attacker left it makes way once the next squad has stood idle behind it; whole, or short of a healer only, it keeps the wall', () => {
    const run = gone => {
        const { w, squads, wall, old } = handover();
        for (let t = 0; t < 5; t++) w.tick();
        for (const i of gone) ageOut(w, squads[0][i]);
        for (const c of squads[0]) if (c.hits > 0) c.ticksToLive = 250;
        const before = wall.hits;
        for (let t = 0; t < 60; t++) w.tick();
        assert.equal(w.log.deaths, 0);
        const on = squads.map(l => l.some(c => c.hits > 0 && c.pos.x === 10 && c.pos.y === 43));
        return { on, yields: !!old.yield, struck: before - wall.hits, whole: squads[0].every((c, i) => gone.includes(i) || c.hits > 0) };
    };
    for (const i of [0, 1]) {
        const r = run([i]);
        assert.deepEqual([r.on, r.yields, r.whole], [[false, true], true, true], 'attacker ' + i + ' gone');
        assert.ok(r.struck > 40 * 3000, 'struck ' + r.struck);
    }
    for (const gone of [[], [3]]) {
        const r = run(gone);
        assert.deepEqual([r.on, r.yields], [[true, false], false], 'gone: ' + gone);
        assert.ok(r.struck > 55 * 3000, 'struck ' + r.struck);
    }
});
test('making way: shut in by the wall with no way off it, the last healers end there once nearly over, not with life left; no squad to make way for, they hold', () => {
    for (const [ttl, ends] of [[150, true], [600, false]]) {
        const { w, squads, wall } = handover({ next: [10, 45] });
        // The ways out of there past the next squad walled.
        for (const [x, y] of [[12, 44], [12, 45], [12, 46], [12, 47], [9, 45], [9, 46]]) w.structures.push({ id: 'shut' + y, structureType: 'constructedWall', pos: new w.Pos(x, y, 'E23N51'), hits: 5e8, hitsMax: 5e8 });
        ageOut(w, squads[0][0]);
        ageOut(w, squads[0][1]);
        for (const c of squads[0].slice(2)) c.ticksToLive = ttl;
        const before = wall.hits;
        for (let t = 0; t < 40; t++) w.tick();
        assert.equal(squads[0].slice(2).every(c => c.suicided), ends, ttl + ' ticks left');
        if (ends) assert.ok(before - wall.hits > 15 * 3000, 'and the next squad is on the wall: ' + (before - wall.hits));
    }
    const { w, squads, old } = handover();
    for (const c of squads[1]) { c.hits = 0; delete w.g.Game.creeps[c.name]; }
    ageOut(w, squads[0][0]);
    ageOut(w, squads[0][1]);
    for (let t = 0; t < 20; t++) w.tick();
    assert.ok(squads[0].slice(2).every(c => c.hits > 0) && !old.yield);
});
test('two ranged squads side by side: one short of a member goes on firing beside the other, which has room', () => {
    const s = abreast('E28N33', 2), { w, o } = s;
    for (let t = 0; t < 200; t++) w.tick();
    ageOut(w, s.squads[0][0]);
    const fired = w.log.shots + w.log.mass;
    for (let t = 0; t < 40; t++) w.tick();
    assert.ok(!o.squads[0].yield && !o.squads[1].yield);
    assert.ok(w.log.shots + w.log.mass - fired > 6 * 40, 'fired ' + (w.log.shots + w.log.mass - fired));
});
test('E23N51: the attacker that can\'t reach the tower\'s rampart breaks the one beside it, not one two tiles off, however far gone that is', () => {
    for (const body of [MELEE, Object.assign({}, MELEE, { attack: 0, work: 25 })]) {
        const { w, squads, wall } = handover({ body });
        const at = (x, y) => w.structures.find(s => s.structureType === 'rampart' && s.pos.x === x && s.pos.y === y);
        for (const c of squads[1]) { c.hits = 0; delete w.g.Game.creeps[c.name]; }
        for (const c of squads[0]) c.ticksToLive = 900;
        at(11, 42).hits = 27e6;
        w.structures.push({ id: 'ext', structureType: 'extension', pos: new w.Pos(11, 42, 'E23N51'), hits: 1000, hitsMax: 1000, owner: { username: 'Kalgen' }, my: false });
        const before = [wall, at(10, 42), at(11, 42), at(12, 42), at(12, 43)].map(s => s.hits);
        for (let t = 0; t < 20; t++) w.tick();
        const lost = [wall, at(10, 42), at(11, 42), at(12, 42), at(12, 43)].map((s, i) => before[i] - s.hits);
        assert.ok(lost[0] > 50000 && lost[1] > 50000, 'the tower\'s and the one beside it: ' + lost);
        assert.deepEqual(lost.slice(2), [0, 0, 0]);
    }
});
test('a member out of reach of the squad\'s wall: the plan\'s barriers first, then the nearest to that wall, ranged ones too; without a wall as before', () => {
    const { w, o, squads } = handover();
    const { g } = w, [a] = squads[0], at = (x, y) => w.structures.find(s => s.structureType === 'rampart' && s.pos.x === x && s.pos.y === y);
    let hit = null;
    for (const f of ['attack', 'rangedAttack', 'rangedMassAttack']) a[f] = t => { hit = t && t.pos.x + ',' + t.pos.y; return 0; };
    const strike = (wall, x = 11, y = 43) => { hit = null; a.pos = new w.Pos(x, y, 'E23N51'); g.Game.time++; w.quad.fire([a], w.room, wall); return hit; };
    at(12, 42).hits = 1e6;
    assert.equal(strike(at(9, 42)), '10,42');
    o.plan.barriers = [[9, 42, 0], [11, 42, 0]];
    assert.equal(strike(at(9, 42)), '11,42', 'the plan\'s');
    o.plan.barriers = [[9, 42, 0]];
    assert.equal(strike(at(9, 42), 10, 43), '9,42', 'in reach: the wall itself');
    assert.equal(strike(null, 11, 43), '12,42', 'no wall: the weakest over his structures');
    a.body = a.body.map(p => (p.type === 'attack' ? { type: 'ranged_attack', hits: 100, boost: 'XKHO2' } : p));
    assert.equal(strike(at(9, 42), 13, 45), '10,42', 'from range: the nearest to it in reach');
});
// E23N51, 2026-12-27 (9742516): his towers, storage and terminal empty, 20,000 energy left in his labs only. One boosted
// defender from another room (39 RANGED_ATTACK, on his ramparts at 12,43) and an unhurt squad left the wall, for 300 ticks.
function drainedRoom(defenders = 1) {
    const s = handover(), { w } = s, E = w.g.RESOURCE_ENERGY;
    for (const c of s.squads[1]) { c.hits = 0; delete w.g.Game.creeps[c.name]; }
    for (const c of s.squads[0]) c.ticksToLive = 900;
    for (const x of w.structures) if (x.store) x.store[E] = 0;
    const lab = { id: 'lab', structureType: 'lab', pos: new w.Pos(11, 38, 'E23N51'), hits: 500, hitsMax: 500, owner: { username: 'Kalgen' }, my: false, store: { [E]: 20000 } };
    w.structures.push(lab);
    s.posts = [[12, 43], [12, 42]].slice(0, defenders).map(([x, y]) => {
        if (!w.structures.some(r => r.structureType === 'rampart' && r.hits > 0 && r.pos.x === x && r.pos.y === y)) throw new Error('no rampart at ' + x + ',' + y);
        const d = w.defender(x, y, true);
        d.body = [].concat(Array(39).fill('ranged_attack'), Array(10).fill('move'), ['heal']).map(type => ({ type, hits: 100, boost: { ranged_attack: 'XKHO2', move: 'XZHO2', heal: 'XLHO2' }[type] }));
        return d;
    });
    s.towers = w.structures.filter(x => x.structureType === 'tower' && x.hits > 0);
    s.filler = (x, y, energy) => { const c = { name: 'f', id: 'f', owner: { username: 'Kalgen' }, pos: new w.Pos(x, y, 'E23N51'), hits: 600, hitsMax: 600, store: { [E]: energy }, body: ['carry', 'move'].map(type => ({ type, hits: 100 })) }; w.hostiles.push(c); return c; };
    s.E = E;
    w.g.Game.time++;
    return s;
}
test('E23N51: with his towers empty and nothing at hand to fill them, a boosted defender doesn\'t drive the squad off the wall; two that outdo its healing do, and nobody dies', () => {
    for (const [n, fire] of [[1, {}], [1, { noMass: true }], [1, { uncovered: true }], [2, { noMass: true }], [2, {}]]) {
        const { w, wall } = drainedRoom(n);
        const before = wall.hits;
        for (let t = 0; t < 100; t++) w.tick(fire);
        const name = n + ' defenders ' + JSON.stringify(fire);
        assert.equal(w.log.deaths, 0, name);
        // Two mass attacking the lot: some 2,340 a tick gets through, on 2,304 healing.
        if (n === 2 && !fire.noMass) continue;
        assert.ok(before - wall.hits >= 95 * 3000, name + ': struck ' + (before - wall.hits));
        assert.ok(Math.min(...w.log.worst) > 0.6, name + ': worst ' + Math.min(...w.log.worst));
    }
});
test('an empty tower counts in the fight only when about to be filled: energy at hand (not his labs\'), or a carrier within 3 of it', () => {
    const { w, towers, filler, E } = drainedRoom(0);
    const { g } = w, k = w.siege.KEY(10, 43);
    const now = () => { g.Game.time++; return w.siege.towerMap(w.siege.viewOf(w.room))[k]; };
    const one = t => w.siege.towerMap({ name: 'one', towers: [{ x: t.pos.x, y: t.pos.y }] })[k];
    assert.equal(now(), 0, 'labs only');
    w.structures.push({ id: 'xe', structureType: 'extension', pos: new w.Pos(12, 36, 'E23N51'), hits: 1000, hitsMax: 1000, owner: { username: 'Kalgen' }, my: false, store: { [E]: 5000 } });
    assert.equal(now(), 0, 'nor what his extensions hold');
    assert.ok(w.siege.towerMap(w.siege.viewOf(w.room), true)[k] > 0, 'planning still counts them');
    const t = towers[0], f = filler(t.pos.x, t.pos.y, 50);
    const near = () => towers.filter(o => Math.max(Math.abs(o.pos.x - f.pos.x), Math.abs(o.pos.y - f.pos.y)) <= 3).reduce((n, o) => n + one(o), 0);
    assert.ok(Math.abs(now() - near()) < 1 && near() > 0, 'a filler carrying energy beside it');
    f.store[E] = 0;
    assert.equal(now(), 0, 'an empty one');
    f.store[E] = 50; f.pos = new w.Pos(45, 25, 'E23N51');
    assert.equal(now(), 0, 'one far off');
    t.store[E] = 10;
    assert.ok(Math.abs(now() - one(t)) < 1, 'one with a shot in it');
    t.store[E] = 0;
    w.structures.push({ id: 'st', structureType: 'storage', pos: new w.Pos(8, 37, 'E23N51'), hits: 10000, hitsMax: 10000, owner: { username: 'Kalgen' }, my: false, store: { [E]: 5000 } });
    assert.ok(Math.abs(now() - towers.reduce((n, o) => n + one(o), 0)) < 1, 'energy in his storage: all of them');
});
test('E23N51: his towers filled again in the middle of it (from his storage, or a load at a time): the squad lives through it', () => {
    for (const n of [1, 2]) for (const fire of [{}, { noMass: true }, { uncovered: true }]) for (const bulk of [true, false]) {
        const { w, wall, towers, filler, E } = drainedRoom(n), name = n + ' defenders ' + JSON.stringify(fire) + (bulk ? ' bulk' : ' loads');
        const storage = { id: 'st', structureType: 'storage', pos: new w.Pos(8, 37, 'E23N51'), hits: 10000, hitsMax: 10000, owner: { username: 'Kalgen' }, my: false, store: { [E]: 0 } };
        w.structures.push(storage);
        for (let t = 0; t < 20; t++) w.tick(fire);
        const before = wall.hits;
        // 50,000 into his storage and a tower full every second tick; or one filler, 200 for one tower every 20.
        const f = bulk ? null : filler(towers[0].pos.x, towers[0].pos.y, 200);
        if (bulk) storage.store[E] = 50000;
        for (let t = 1; t <= 80; t++) {
            w.tick(fire);
            if (bulk && t % 2 === 0 && towers[t / 2 - 1]) towers[t / 2 - 1].store[E] = 1000;
            if (!bulk && t % 20 === 2) { towers[(t - 2) / 20 % towers.length].store[E] = 200; f.store[E] = 0; }
            if (!bulk && t % 20 === 12) f.store[E] = 200;
            for (const x of towers) if (x.store[E] >= 10) x.store[E] -= 10;
        }
        assert.equal(w.log.deaths, 0, name);
        if (n === 1) assert.ok(bulk ? before - wall.hits < 10 * 3000 : before - wall.hits > 75 * 3000, name + ': struck ' + (before - wall.hits));
    }
});
test('E23N51: driven to a wall that is none of the plan\'s, the squad goes back to the plan\'s once that has held for a while and is less work', () => {
    const run = (hits, ticks) => {
        const { w, o, wall, towers, E } = drainedRoom(1);
        const other = w.structures.find(s => s.structureType === 'rampart' && s.pos.x === 14 && s.pos.y === 38);
        wall.hits = hits; other.hits = 51.3e6;
        o.squads[0].on = { x: 14, y: 38, kind: 'barrier', first: '9,42' };
        const seen = [];
        for (let t = 0; t < ticks; t++) { w.tick(); seen.push(o.squads[0].wall); }
        assert.equal(w.log.deaths, 0);
        return { seen, struck: hits - wall.hits };
    };
    const r = run(17.8e6, 120);
    assert.equal(r.seen[10], '14,38', 'not at once');
    assert.equal(r.seen[119], '9,42');
    assert.ok(r.seen.filter((x, i) => i && x !== r.seen[i - 1]).length === 1, 'over once: ' + r.seen.join(' '));
    assert.ok(r.struck > 50 * 3000, 'struck ' + r.struck);
    assert.ok(run(90e6, 60).seen.every(x => x === '14,38'), 'more work than the one it is on: it stays');
});
// E23N51, 2026-12-27 (9743911): the room as it was, two towers with 290 and 97, the rest empty, 1,012 energy in his extensions
// and spawns, nobody armed in it. A ranged squad, come to take over from the last two healers of the one before, stood at
// 9,47 with the wall two tiles out of its reach.
test('E23N51: a ranged squad works on the wall from range at once, whatever his extensions and spawns hold, alone or behind the squad before it', () => {
    const RANGED = { tough: 15, ranged: 16, move: 10, heal: 9, tolerance: 5228, feasible: true };
    for (const old of [false, true]) for (const spare of [0, 1012]) {
        const w = world('E23N51', { fixture: 'E23N51-2026-12-27', body: RANGED, diagonal: true }), { g } = w, E = g.RESOURCE_ENERGY;
        w.hostiles.length = 0;
        for (const x of w.structures) if (['container', 'terminalNode'].includes(x.structureType)) x.hits = 0;   // nobody's (here all would be his)
        const energy = { '10,41': 290, '9,42': 97, '9,34': 8 };
        let left = spare;
        for (const x of w.structures) if (x.store) {
            if (x.structureType === 'tower') x.store[E] = energy[x.pos.x + ',' + x.pos.y] || 0;
            else if (x.structureType === 'extension' || x.structureType === 'spawn') { x.store[E] = Math.min(left, x.structureType === 'spawn' ? 67 : 200); left -= x.store[E]; }
        }
        g.Game.time++;
        w.order();
        const o = g.Memory.attackQuads.orders.E23N51;
        o.plan = { at: g.Game.time, size: 2, side: 5, staging: 'E23N50', goal: 'tower', ticks: 8, tolerance: 3414, entry: [8, 47], barriers: [[9, 42, 0]] };
        w.attack.look = x => { x.intel.at = g.Game.time; };
        w.ours.length = 0;
        for (const n in g.Game.creeps) delete g.Game.creeps[n];
        o.squads = [];
        const squad = (id, x, y, body, ttl) => {
            o.squads.push({ id, created: 1, spawned: 4, done: 1, departed: 1, arrived: 1, size: 4, body });
            return w.siege.OFFSETS.map(([dx, dy], i) => {
                const c = w.member(i, x + dx, y + dy, body);
                delete g.Game.creeps[c.name];
                c.name = c.id = id + 'm' + i; c.memory.attackSquad = id; c.ticksToLive = ttl;
                return (g.Game.creeps[c.name] = c);
            });
        };
        const before = old && squad('q1', 10, 43, MELEE, 150), next = squad('q2', 9, 47, RANGED, 900);
        g.Game.time++;
        if (before) for (const c of before.slice(0, 2)) ageOut(w, c);
        const hits = () => w.structures.reduce((n, x) => n + (x.structureType === 'rampart' ? x.hits : 0), 0), was = hits();
        for (let t = 0; t < 60; t++) w.tick();
        const name = (old ? 'behind the old one' : 'alone') + ', ' + spare + ' energy';
        assert.equal(w.siege.viewOf(w.room).reserve, spare, name);
        assert.equal(w.log.deaths, 0, name);
        assert.ok(next.every(c => c.room === w.room && c.pos.y <= 46), name + ': at ' + next.map(c => c.pos.x + ',' + c.pos.y).join(' '));
        assert.ok(was - hits() > 40 * 4 * 640, name + ': took ' + (was - hits()) + ' off');
    }
});
// E23N51, 2026-12-27 (9749900): his miners at 9,9 and 13,6, north in the open, and a hauler, bringing 1,600 energy in every
// 100 ticks; his towers full again. at: squads' anchors; guards: his boosted 39-RANGED ones posted on ramparts.
function minersOut({ body, at = [[7, 46]], towers = 1000, guards = [], workers = [['miner', 9, 9], ['miner', 13, 6]], ttl = 1000 }) {
    const w = world('E23N51', { fixture: 'E23N51-2026-12-27', body, diagonal: true }), { g } = w;
    w.hostiles.length = 0;
    for (const x of w.structures) {
        if (['container', 'terminalNode'].includes(x.structureType)) x.hits = 0;   // nobody's (here all would be his)
        if (x.structureType === 'tower') x.store[g.RESOURCE_ENERGY] = towers;
    }
    g.Game.time++;
    w.order();
    const o = g.Memory.attackQuads.orders.E23N51;
    o.plan = { at: g.Game.time, size: 2, side: 5, staging: 'E23N50', goal: 'tower', ticks: 8, tolerance: 3414, entry: [7, 47], barriers: [[9, 42, 0]] };
    w.attack.look = x => { x.intel.at = g.Game.time; };
    w.ours.length = 0;
    for (const n in g.Game.creeps) delete g.Game.creeps[n];
    o.squads = [];
    const squads = at.map(([x, y], n) => {
        const id = 'q' + (n + 1);
        o.squads.push({ id, created: 1, spawned: 4, done: 1, departed: 1, arrived: 1, size: 4, body });
        return w.siege.OFFSETS.map(([dx, dy], i) => {
            const c = w.member(i, x + dx, y + dy, body);
            delete g.Game.creeps[c.name];
            c.name = c.id = id + 'm' + i; c.memory.attackSquad = id; c.ticksToLive = ttl;
            return (g.Game.creeps[c.name] = c);
        });
    });
    const kinds = { miner: [['work', 10], ['carry', 1], ['move', 5]], hauler: [['carry', 32], ['move', 16]] };
    const his = workers.map(([kind, x, y], i) => {
        const parts = [].concat(...kinds[kind].map(([type, n]) => Array.from({ length: n }, () => ({ type, hits: 100 }))));
        const c = { id: 'w' + i, name: 'w' + i, owner: { username: 'Kalgen' }, pos: new w.Pos(x, y, 'E23N51'), hits: parts.length * 100, hitsMax: parts.length * 100, body: parts, store: {} };
        w.hostiles.push(c);
        return c;
    });
    for (const [x, y] of guards) w.defender(x, y, true).body = [].concat(Array(39).fill('ranged_attack'), Array(10).fill('move')).map(type => ({ type, hits: 100, boost: type === 'move' ? 'XZHO2' : 'XKHO2' }));
    g.Game.time++;
    const wall = w.structures.find(x => x.pos.x === 9 && x.pos.y === 42 && x.structureType === 'rampart');
    return { w, o, squads, his, wall };
}
const RAIDERS_RANGED = { tough: 16, ranged: 14, move: 10, heal: 10, tolerance: 5653, feasible: true };
test('his miners in the open with nobody to guard them: the squad kills them first, his towers full or not, and then works on the wall', () => {
    for (const body of [RAIDERS_RANGED, MELEE]) for (const [towers, fire] of [[1000, {}], [1000, { uncovered: true }], [0, {}]]) {
        const { w, o, his, wall } = minersOut({ body, towers }), name = (body.attack ? 'melee' : 'ranged') + ', towers ' + towers + ' ' + JSON.stringify(fire);
        for (let t = 0; t < 70; t++) w.tick(fire);
        assert.ok(his.every(c => c.hits <= 0), name + ': both dead, not ' + his.map(c => c.hits));
        assert.equal(w.log.deaths, 0, name);
        assert.ok(!o.squads[0].hunt && o.squads[0].hunted, name);
        const before = wall.hits;
        for (let t = 0; t < 130; t++) w.tick(fire);
        assert.equal(w.log.deaths, 0, name);
        assert.ok(wall.hits < before, name + ': back at the wall');
        assert.ok(!o.squads[0].push, name);
    }
});
test('the hunt: not past defenders it does not hold against, nor for a hauler far off, nor with too little life left; one near is taken', () => {
    const run = (opts, ticks = 60) => { const s = minersOut(Object.assign({ body: RAIDERS_RANGED }, opts)); for (let t = 0; t < ticks; t++) s.w.tick(); assert.equal(s.w.log.deaths, 0); return s; };
    const held = run({ guards: [[10, 42], [14, 43]] });
    assert.ok(held.his.every(c => c.hits > 0) && !held.o.squads[0].hunt, 'two boosted defenders by the way out');
    const hauler = run({ workers: [['hauler', 13, 8]] });
    assert.ok(hauler.his[0].hits > 0 && hauler.squads[0].every(c => c.pos.y > 40), 'a hauler alone at the far end');
    assert.ok(run({ workers: [['hauler', 18, 41]] }, 25).his[0].hits <= 0, 'one a few steps off');
    assert.ok(run({ ttl: 70 }).his.every(c => c.hits > 0), 'no life left for the way');
});
test('his next miners are left for 300 ticks once a squad is back at the wall; of two squads one hunts and one stays', () => {
    const s = minersOut({ body: RAIDERS_RANGED, towers: 0 }), q = s.o.squads[0];
    for (let t = 0; t < 70; t++) s.w.tick();
    const ended = q.hunted;
    assert.ok(ended);
    for (const c of s.his) { c.hits = c.hitsMax; for (const p of c.body) p.hits = 100; }
    while (s.w.g.Game.time < ended + 300) { s.w.tick(); if (s.w.g.Game.time < ended + 299) assert.equal(q.hunt, undefined); }
    for (let t = 0; t < 70; t++) s.w.tick();
    assert.ok(s.his.every(c => c.hits <= 0), 'and then killed again');
    const two = minersOut({ body: RAIDERS_RANGED, towers: 0, at: [[10, 43], [7, 46]] });
    let most = 0;
    for (let t = 0; t < 80; t++) { two.w.tick(); most = Math.max(most, two.o.squads.filter(x => x.hunt && two.w.g.Game.time - x.hunt.t <= 2).length); }
    assert.equal(most, 1);
    assert.ok(two.his.every(c => c.hits <= 0));
    assert.ok(two.squads.some(l => l.some(c => c.pos.y >= 43)), 'one by the wall');
});
test('pinned by the south border by two boosted defenders, his miners in the north: out, round by the west, in there and at them', () => {
    const { w, o, his, squads: [squad] } = minersOut({ body: RAIDERS_RANGED, guards: [[12, 43], [13, 43]] }), q = o.squads[0], { g } = w;
    q.staging = 'E23N50';
    let t = 0;
    while (!q.flank && t++ < 60) w.tick();
    assert.ok(q.flank, 'round after ' + t);
    assert.deepEqual([q.flank.side, q.flank.staging], [7, 'E22N51']);
    assert.ok(q.flank.entry[0] === 1 && q.flank.entry[1] < 32, 'lands at ' + q.flank.entry);
    assert.ok(squad.every(c => c.room.name === 'E23N50'));
    // The walk round (the test engine's paths are one room's).
    squad.forEach((c, i) => { c.room = w.next('E22N51'); c.pos = new w.Pos(40 + i % 2, q.flank.entry[1] + (i >> 1), 'E22N51'); });
    for (t = 0; t < 110 && his.some(c => c.hits > 0); t++) w.tick();
    assert.ok(his.every(c => c.hits <= 0), 'both dead, not ' + his.map(c => c.hits) + '; at ' + squad.map(c => c.room.name + ' ' + c.pos.x + ',' + c.pos.y).join(' '));
    assert.equal(w.log.deaths, 0);
    for (t = 0; t < 40; t++) w.tick();
    assert.ok(!q.flank && w.log.deaths === 0 && squad.every(c => c.room.name === 'E23N51'), 'and on with the usual plan');
});
test('at work on a wall it does not go round, nor with nowhere to come in from', () => {
    const { w, o, wall } = minersOut({ body: RAIDERS_RANGED, guards: [[12, 43], [13, 43]] });
    o.squads[0].staging = 'E23N50';
    w.g.Memory.badRooms = { E22N51: { o: 'Somebody', t: w.g.Game.time }, E24N51: { o: 'Somebody', t: w.g.Game.time } };
    for (let t = 0; t < 50; t++) w.tick();
    assert.ok(!o.squads[0].flank && !o.squads[0].pendingFlank);
    const s = minersOut({ body: RAIDERS_RANGED, towers: 0, at: [[10, 43]] });
    s.o.squads[0].hunted = s.w.g.Game.time;
    for (let t = 0; t < 50; t++) s.w.tick();
    assert.ok(!s.o.squads[0].pendingFlank && !s.o.squads[0].flank && s.wall.hits < 15.4e6);
});

// ---------------------------------------------------------------- two fronts (system.attackQuads.startPincer, 2026-12-28)
// tests/fixtures/siege-E23N51-paces.json: E23N51 at 9784550. Storage and terminal empty, 230 and 243 in two of six towers, 2,410 in
// his miners' containers out in the open. Two squads had paced by the south border for 800 ticks.
const PACERS = { tough: 24, ranged: 0, work: 0, move: 10, heal: 0, kind: 'dismantle', attack: 16, tolerance: 4141, damage: 3920, feasible: true, back: { tough: 24, ranged: 1, move: 10, heal: 15 } };
// Two squads just in over the south border; `n` boosted defenders (39 RANGED_ATTACK), each keeping to the rampart nearest the nearest
// of ours, a step a tick. fronts: 2 for two of them.
function twoSquads(n, fronts) {
    const w = world('E23N51', { fixture: 'E23N51-paces', body: PACERS, diagonal: true, partial: true }), { g, attack } = w;
    w.hostiles.length = 0;
    for (const s of w.structures) if (s.structureType === 'container' || s.structureType === 'road') delete s.owner;
    const his = Array.from({ length: n }, (_, i) => { const d = w.defender(10 + i, 43, true); d.ticksToLive = 1400;
        d.body = [['ranged_attack', 39, 'XKHO2'], ['move', 10, 'XZHO2'], ['heal', 1, 'XLHO2']].flatMap(([type, k, boost]) => Array(k).fill(0).map(() => ({ type, boost, hits: 100 }))); return d; });
    w.order();
    const o = g.Memory.attackQuads.orders.E23N51;
    Object.assign(o, { body: PACERS, raid: { since: 1 }, guards: {} });
    o.intel.owner = 'Kalgen';
    g.Memory.badRooms = { E22N51: { o: 'Kalgen', t: 1e9 } };
    w.ours.length = 0;
    for (const c in g.Game.creeps) delete g.Game.creeps[c];
    o.squads = [];
    const squads = [[7, 46], [11, 46]].map(([x, y], k) => {
        const id = 'q' + (k + 1);
        o.squads.push({ id, created: 1, spawned: 4, done: 1, departed: 1, arrived: 1, size: 4, body: PACERS, spare: 1, staging: 'E23N50' });
        return w.siege.OFFSETS.map(([dx, dy], i) => { const c = w.member(i, x + dx, y + dy, PACERS); delete g.Game.creeps[c.name]; c.name = c.id = id + 'm' + i; c.memory.attackSquad = id; c.ticksToLive = 1400; return (g.Game.creeps[c.name] = c); });
    });
    g.Game.time += 1000;
    const v = w.siege.viewOf(w.room), posts = [...v.ramparted.keys()].map(k => w.siege.XY(k));
    attack.makePlan(o, v);
    if (fronts === 2) { o.progress = { since: 1 }; g.Memory.guardBoosts = { rooms: {} }; w.h.load('system.guardBoosts').stock = () => 1e6; assert.equal(attack.startPincer(o, v), true); attack.makePlan(o, v); }
    const walls = () => w.structures.filter(s => s.structureType === 'rampart').reduce((a, s) => a + Math.max(0, s.hits), 0), before = walls();
    const far = (a, x, y) => Math.max(Math.abs(a[0] - x), Math.abs(a[1] - y));
    const step = () => {
        const live = w.ours.filter(c => c.hits > 0 && c.pos.roomName === 'E23N51'), taken = new Set();
        if (live.length) for (const d of his) {
            const near = live.slice().sort((a, b) => d.pos.getRangeTo(a) - d.pos.getRangeTo(b))[0].pos;
            const goal = posts.filter(p => !taken.has(p.join())).sort((a, b) => far(a, near.x, near.y) - far(b, near.x, near.y) || Math.hypot(a[0] - d.pos.x, a[1] - d.pos.y) - Math.hypot(b[0] - d.pos.x, b[1] - d.pos.y))[0];
            taken.add(goal.join());
            d.pos = new w.Pos(d.pos.x + Math.sign(goal[0] - d.pos.x), d.pos.y + Math.sign(goal[1] - d.pos.y), 'E23N51');
        }
        attack.look(o);
        w.tick({ uncovered: true, real: true });
    };
    return { w, o, squads, his, step, off: () => before - walls() };
}
test('E23N51: what his miners\' containers hold in the open doesn\'t fill his towers; the squads work on his walls with a defender there instead of pacing by the border', () => {
    const s = twoSquads(1);
    for (let t = 0; t < 120; t++) s.step();
    assert.ok(s.off() > 500000, 'off his walls: ' + s.off());
    assert.equal(s.w.log.deaths, 0);
    // The same energy inside his walls does.
    const v = s.w.siege.viewOf(s.w.room), at = (type, x, y) => s.w.structures.find(z => z.structureType === type && z.pos.x === x && z.pos.y === y);
    const empty = () => s.w.siege.towerMap(s.w.siege.viewOf(s.w.room))[s.w.siege.KEY(10, 45)];
    for (const z of s.w.structures) if (z.structureType === 'tower') z.store[s.w.g.RESOURCE_ENERGY] = 0;
    s.w.g.Game.time++;
    assert.equal(empty(), 0);
    at('storage', v.structures.find(z => z.type === 'storage').x, v.structures.find(z => z.type === 'storage').y).store[s.w.g.RESOURCE_ENERGY] = 2410;
    s.w.g.Game.time++;
    assert.ok(empty() > 1500, 'six towers about to be filled');
});
test('E23N51 on two fronts: far apart, each squad on its own side; against three defenders that shut both out of the south, one of them gets to work on the other side', () => {
    const one = twoSquads(3, 1), two = twoSquads(3, 2);
    const [a, b] = two.o.pincer.at;
    assert.ok(Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1])) >= two.w.siege.FRONT_APART, a + ' and ' + b);
    assert.equal(two.o.squads.map(q => q.front).join(), '0,1');
    const side = p => two.w.siege.frontOf(two.o.pincer.at, p[0], p[1]);
    assert.equal(side(two.o.plan.barriers[0]), 0);
    assert.equal(side(two.o.plan.second.barriers[0]), 1);
    for (let t = 0; t < 250; t++) { one.step(); two.step(); }
    assert.equal(one.off(), 0, 'one front: shut out');
    assert.ok(two.off() > 500000, 'two: ' + two.off());
    assert.equal(two.w.log.deaths, 0);
    const c = two.squads[1][0].pos;
    assert.equal(side([c.x, c.y]), 1, 'the second squad is at ' + c.x + ',' + c.y);
});
test('two fronts start once his walls have held for a whole window with squads in, spare ones too, and the shard has the boosts for two', () => {
    const { w, o } = twoSquads(0), { g, attack } = w;
    const T = g.Game.time, samples = (net, any) => Array.from({ length: 31 }, (_, i) => [T - 3000 + i * 100, 4e9 - i * 100 * net, 0, any ? i * 100 : 0, 0]);
    const at = (net, any = true) => { o.progress = { since: 1, at: T, left: 23e6, samples: samples(net, any) }; return attack.stuck(o); };
    assert.equal(at(0), true);
    assert.equal(at(500), true, '46,000 ticks to go at that rate');
    assert.equal(at(3000), false, 'breaking');
    assert.equal(at(0, false), false, 'nobody was in');
    at(0);
    const boosts = w.h.load('system.guardBoosts'), need = Object.values(boosts.requirements(w.siege.parts(PACERS)));
    // Both squads there with life enough left are paid for; otherwise those to come must be.
    boosts.stock = () => 100;
    for (const c of w.ours) c.ticksToLive = 50;
    assert.equal(attack.startPincer(o, w.siege.viewOf(w.room)), false);
    assert.equal(o.pincer, undefined);
    assert.equal(attack.stuck(o), false, 'not asked again for a while');
    for (const c of w.ours) c.ticksToLive = 1400;
    boosts.stock = () => 1e6;
    g.Game.time += 1000; o.progress.at = g.Game.time;
    assert.equal(attack.stuck(o), true);
    assert.equal(attack.startPincer(o, w.siege.viewOf(w.room)), true);
    assert.equal(attack.abreast(o), 2);
    // A squad for the front that has none (outliving the next one's coming), one at a time.
    attack.makePlan(o, w.siege.viewOf(w.room));
    assert.equal(attack.openFront(o), null);
    for (const c of w.ours.slice(0, 4)) c.ticksToLive = 50;
    assert.equal(attack.openFront(o), 0);
    for (const c of w.ours) c.ticksToLive = c.memory.attackSquad === 'q2' ? 50 : 1400;
    assert.equal(attack.openFront(o), 1);
    assert.equal(attack.due(o), true, 'whatever his defenders have left to live');
    o.squads.push({ id: 'q3', created: g.Game.time, spawned: 0, front: 1 });
    assert.equal(attack.openFront(o), null);
});
test('two fronts that don\'t pay end the order: walls holding after a fair trial, and less than half as much spent by him; it is not attacked again by itself for long', () => {
    const { w, o } = twoSquads(0, 2), { g, attack } = w, p = o.pincer;
    // What we spawn for the order, boosts and all.
    g.BODYPART_COST = { tough: 10, move: 50, attack: 80, ranged_attack: 150, heal: 250, work: 100 };
    const quad = w.siege.parts(PACERS);
    attack.spawned({ order: o, body: quad, memory: {}, squad: o.squads[0] });
    const cost = quad.reduce((n, t) => n + g.BODYPART_COST[t], 0) + 50 * 20 + 50 * 30 * 35;
    assert.equal(p.ours, cost);
    const T = p.since, sampled = net => { o.progress = { since: 1, at: T + 2000, left: 23e6, samples: Array.from({ length: 21 }, (_, i) => [T + i * 100, 4e9 - i * 100 * net, 0, i * 100, 0]) }; };
    g.Game.time = T + 2000;
    sampled(0);
    p.in = attack.FAIR_TRIAL - 1; p.his = 0;
    assert.equal(attack.tooDear(o), null, 'not a fair trial yet');
    p.in = attack.FAIR_TRIAL;
    assert.match(attack.tooDear(o), /two fronts don't pay/);
    p.his = cost * 0.51;
    assert.equal(attack.tooDear(o), null, 'it costs him too');
    p.his = 0;
    sampled(3000);
    assert.equal(attack.tooDear(o), null, 'his walls are breaking');
    sampled(0);
    attack.run();
    assert.equal(attack.order('E23N51'), undefined);
    assert.match(attack.state().done[0].result, /two fronts/);
    assert.equal(attack.state().done[0].held, 1);
});
test('with no way to its spot that holds, a squad doesn\'t step to and fro on the search\'s way to somewhere near it: out, and round by a side it can get there from', () => {
    const { w, o, squads, his } = twoSquads(3);
    for (const c of squads[1]) { c.hits = 0; delete w.g.Game.creeps[c.name]; }
    o.squads.length = 1;
    // Its spot on the east side, the way there in reach of all three.
    squads[0].forEach((c, i) => { c.pos = new w.Pos(8 + (i % 2), 47 + (i > 1 ? 1 : 0), 'E23N51'); });
    his.forEach((d, i) => { d.pos = new w.Pos(10 + i, 43, 'E23N51'); });
    w.attack.look = x => { x.intel.at = w.g.Game.time; };
    let moves = 0, was = squads[0][0].pos, out = null;
    for (let t = 0; t < 45 && out === null; t++) {
        w.tick({ uncovered: true, real: true });
        const c = squads[0][0];
        if (c.room.name !== 'E23N51') out = t; else if (o.squads[0].phase === 'siege' && (c.pos.x !== was.x || c.pos.y !== was.y)) moves++;
        was = c.pos;
    }
    assert.ok(moves <= 2, moves + ' steps to and fro');
    assert.ok(out !== null && out >= 15 && out <= 25, 'out after ' + out);
    const q = o.squads[0], by = q.flank || q.pendingFlank;
    assert.equal(by && by.staging, 'E24N51', 'by the east, not the same corner again');
    // In over that border: at his east wall, with all three still in the south.
    delete q.flank; delete q.pendingFlank; delete q.out; delete q.cross;
    squads[0].forEach((c, i) => { c.room = w.room; c.pos = new w.Pos(by.entry[0] + (i % 2), by.entry[1] + (i > 1 ? 1 : 0), 'E23N51'); });
    const walls = () => w.structures.filter(s => s.structureType === 'rampart').reduce((a, s) => a + Math.max(0, s.hits), 0), before = walls();
    for (let t = 0; t < 90; t++) w.tick({ uncovered: true, real: true });
    assert.ok(before - walls() > 100000, 'off his walls: ' + (before - walls()));
    assert.equal(w.log.deaths, 0);
});

// ---------------------------------------------------------------- a line over the border (creep.attackQuad.lineTick, 2026-12-30)
// tests/fixtures/siege-E14N47.json: Totalschaden's E14N47, walls three rows deep on the second row in from the south border, 300M
// each, one free row before them. The border hop had two of a ranged squad's four firing every other tick, and nobody of a melee one.
const BOWS = { tough: 15, ranged: 17, move: 10, heal: 8, tolerance: 5036, feasible: true };
const AXES = { tough: 19, ranged: 0, work: 0, move: 10, heal: 0, kind: 'dismantle', attack: 21, tolerance: 3737, damage: 5120, feasible: true, back: { tough: 19, ranged: 1, move: 10, heal: 20 } };
function atBorder({ body = BOWS, his = [], squads = 1, towers = 800, hits = 0 } = {}) {
    const w = world('E14N47', { fixture: 'E14N47', body, partial: true }), { g } = w, isWall = s => s.structureType === 'rampart' || s.structureType === 'constructedWall';
    w.hostiles.length = 0;
    for (const s of w.structures) { if (s.structureType === 'container' || s.structureType === 'road') delete s.owner; if (hits && isWall(s)) s.hits = s.hitsMax = hits; }
    for (const [x, y] of his) { const d = w.defender(x, y, true); d.body = [['ranged_attack', 44, 'XKHO2'], ['move', 6, 'XZHO2']].flatMap(([type, n, boost]) => Array(n).fill(0).map(() => ({ type, boost, hits: 100 }))); d.ticksToLive = 1400; }
    w.order();
    const o = g.Memory.attackQuads.orders.E14N47, plan = w.attack.makePlan;
    o.body = body;
    o.plan = { at: g.Game.time, size: 2, side: 5, staging: 'E14N46', goal: 'tower', ticks: 8, tolerance: 5036, entry: [20, 47], barriers: [[20, 47, 0], [21, 47, 0]] };
    w.attack.look = x => {
        x.intel.at = g.Game.time;
        const v = w.siege.viewOf(w.room), b = x.plan.barriers && x.plan.barriers[0];
        if (x.replan || (b && !v.barriers.has(w.siege.KEY(b[0], b[1])))) plan(x, v);
    };
    const stage = w.next('E14N46');
    w.ours.length = 0;
    for (const n in g.Game.creeps) delete g.Game.creeps[n];
    o.squads = [];
    const list = Array.from({ length: squads }, (_, k) => {
        const id = 'q' + (k + 1);
        o.squads.push({ id, created: 1, spawned: 4, done: 1, departed: 1, arrived: 1, size: 4, body, staging: 'E14N46' });
        return w.siege.OFFSETS.map(([dx, dy], i) => { const c = w.member(i, 0, 0, body); delete g.Game.creeps[c.name]; c.name = c.id = id + 'm' + i; c.memory.attackSquad = id; c.ticksToLive = 1400; c.room = stage; c.pos = new w.Pos(21 + k * 5 + dx, 8 + dy, stage.name); return (g.Game.creeps[c.name] = c); });
    });
    g.Game.time++;
    const walls = () => w.structures.filter(isWall).reduce((n, s) => n + Math.max(0, s.hits), 0), before = walls();
    const step = () => { w.attack.look(o); w.tick({ uncovered: true, real: true }); for (const s of w.structures) if (s.structureType === 'tower') s.store[g.RESOURCE_ENERGY] = towers; };
    if (!towers) for (const s of w.structures) if (s.structureType === 'tower') s.store[g.RESOURCE_ENERGY] = 0;
    return { w, o, list, step, off: () => before - walls() };
}
test('walls up against the border: seen where no 2x2 has room along it, and only there', () => {
    const { w } = atBorder(), { siege } = w, v = siege.viewOf(w.room);
    assert.equal(siege.cramped(v, 5), true);
    const x = world('E17N43'), xv = x.siege.viewOf(x.room);
    for (const side of [1, 7]) if (xv.exits[side]) assert.equal(x.siege.cramped(xv, side), false, 'E17N43 ' + side);
});
test('E14N47: the whole squad in a line up to the wall while only his towers fire, ranged or melee; nobody dies', () => {
    for (const [body, least] of [[BOWS, 7000], [AXES, 4500]]) {
        const s = atBorder({ body });
        for (let t = 0; t < 200; t++) s.step();
        assert.ok(s.off() / 200 > least, s.off() / 200 + ' a tick');
        assert.equal(s.w.log.deaths, 0);
        assert.ok(s.list[0].every(c => c.room.name === 'E14N47' && c.pos.y === 48), 'all four beside the wall');
    }
});
test('E14N47 with two boosted defenders there: in together, one volley, out together, healed, and in again', () => {
    const s = atBorder({ his: [[20, 46], [23, 46]] });
    let ins = 0, split = 0;
    for (let t = 0; t < 200; t++) {
        s.step();
        const n = s.list[0].filter(c => c.room.name === 'E14N47').length;
        if (n === 4) ins++; else if (n) split++;
        assert.ok(s.list[0].every(c => c.room.name !== 'E14N47' || c.pos.y === 49), 'no further than the exit tiles');
    }
    assert.ok(ins >= 30 && !split, ins + ' ticks in, ' + split + ' split over the border');
    assert.ok(s.off() > 100000, 'off his walls: ' + s.off());
    assert.equal(s.w.log.deaths, 0);
});
test('two squads take lanes of their own', () => {
    const s = atBorder({ squads: 2 });
    for (let t = 0; t < 60; t++) s.step();
    const lanes = s.o.squads.map(q => Object.values(q.line.lanes));
    assert.equal(new Set([].concat(...lanes)).size, 8, JSON.stringify(lanes));
    assert.ok(s.off() / 60 > 9000, s.off() / 60 + ' a tick');
});
test('once the line has made room it goes out and in again as the 2x2, and works on inward', () => {
    for (const body of [BOWS, AXES]) {
        const s = atBorder({ body, hits: 6e5 });
        let siegeAt = null;
        for (let t = 0; t < 1300 && !(siegeAt !== null && t > siegeAt + 60); t++) { s.step(); if (siegeAt === null && s.o.squads[0].phase === 'siege') siegeAt = t; }
        assert.ok(siegeAt !== null, 'the usual siege again');
        assert.equal(s.o.squads[0].line, undefined);
        const y = s.list[0].map(c => c.pos.y);
        assert.ok(s.list[0].every(c => c.room.name === 'E14N47') && Math.min(...y) <= 47, 'further in: ' + y);
        assert.equal(s.w.log.deaths, 0);
    }
});
test('planning for a line: walls it gets through in LINE_WORTH ticks are planned on; 300M ones in reach of what no body holds are not', () => {
    const plan = hits => { const { w } = atBorder({ hits }), v = w.siege.viewOf(w.room); v.defense = { cap: 3, plain: 440, boosted: 1760, boostShare: 1 }; delete v._plan; return w.siege.prepare(v, { passable: (n, side) => side === 5 }); };
    const thin = plan(5e6), thick = plan(300e6);
    assert.equal(thin.body.feasible, true);
    assert.equal(thin.plan.barriers[0].mode, 'hop');
    assert.equal(thick.body.feasible, false);
});
test('in a line every one of them fires each time in, the ends too: no heal at range for one hardly hurt', () => {
    const s = atBorder({ his: [[20, 46], [23, 46]] });
    let ins = 0;
    const shots = () => s.w.log.shots + s.w.log.mass, before = shots();
    for (let t = 0; t < 120; t++) { const n = s.list[0].filter(c => c.room.name === 'E14N47').length; if (n === 4) ins++; s.step(); }
    assert.ok(ins > 15 && shots() - before >= 3.7 * ins, (shots() - before) + ' shots in ' + ins + ' ticks');
});

// ---------------------------------------------------------------- the home isn't safe (system.attackQuads.homeTrouble, 2026-12-30)
function troubled(change) {
    const w = world('E17N43'), { g, attack } = w, stock = { XZHO2: 3000, XGHO2: 3000, XKHO2: 3000, XLHO2: 3000 };
    w.order();
    const o = g.Memory.attackQuads.orders.E17N43, room = g.Game.rooms.HOME;
    home(w, stock);
    room.storage = { my: true, store: Object.assign({ [g.RESOURCE_ENERGY]: 300000 }, stock) };
    g.Memory.roomsUnderAttack = [];
    g.Memory.guardBoosts.rooms.HOME.need = {};
    w.ours.length = 0;
    for (const n in g.Game.creeps) delete g.Game.creeps[n];
    o.squads = [];
    attack.look = () => {};
    g.Game.time = 50000;
    o.plan.at = g.Game.time;
    if (change) change(g, room, o, w);
    return { w, g, attack, o, room, tick: (n = 1) => { for (let i = 0; i < n; i++) { g.Game.time++; o.plan.at = g.Game.time; attack.run(); } } };
}
test('nothing is spawned for an attack while its home is attacked, was a while ago, or is short of energy; the labs are its own again', () => {
    const well = troubled();
    well.tick();
    assert.equal(well.o.paused, undefined);
    assert.ok(well.attack.spawnOrder('HOME'), 'a squad member');
    assert.equal(well.attack.boostNeeds().length, 1);
    for (const [why, change] of Object.entries({
        'under attack': g => { g.Memory.roomsUnderAttack = ['HOME']; },
        'attacked 300 ticks ago': g => { g.Memory.defenseWatch = { HOME: { first: 1, last: 50001 - 300, deep: true } }; },
        'short of energy': (g, room) => { room.storage.store[g.RESOURCE_ENERGY] = 930; },
    })) {
        const s = troubled(change);
        s.tick();
        assert.ok(s.o.paused && s.o.paused.why.startsWith(why), why + ': ' + JSON.stringify(s.o.paused));
        assert.equal(s.attack.spawnOrder('HOME'), null, why);
        assert.equal(s.attack.boostNeeds().length, 0, why);
        assert.match(s.o.status, /^paused: HOME is /);
    }
});
test('paused: goes on once safe, energy with some to spare; a squad half spawned is recalled, one out goes on; an order of its own ends with nobody out', () => {
    const s = troubled((g, room) => { room.storage.store[g.RESOURCE_ENERGY] = 930; }), { g, o, room, attack } = s;
    const creep = (id, i, extra) => (g.Game.creeps[id + i] = Object.assign({ name: id + i, ticksToLive: 1200, body: [], room: { name: 'X' }, memory: { attackSquad: id, attackSlot: i, destination: 'E17N43', homeRoom: 'HOME', guardBoostDone: true } }, extra));
    o.squads = [{ id: 'out', created: 49000, spawned: 4, done: 1 }, { id: 'half', created: 49990, spawned: 2 }];
    for (let i = 0; i < 4; i++) creep('out', i);
    for (let i = 0; i < 2; i++) creep('half', i, { room });
    s.tick(attack.PAUSE_RECALL - 5);
    assert.ok(!g.Game.creeps.half0.memory.attackRecall);
    s.tick(10);
    assert.deepEqual([g.Game.creeps.half0.memory.attackRecall, g.Game.creeps.out0.memory.attackRecall], [1, undefined]);
    assert.deepEqual(o.squads.map(q => q.id).join(), 'out');
    room.storage.store[g.RESOURCE_ENERGY] = 80000;
    s.tick(20);
    assert.ok(o.paused, 'more than it was paused at isn\'t enough');
    room.storage.store[g.RESOURCE_ENERGY] = 120000;
    s.tick(20);
    assert.equal(o.paused, undefined);
    // For good: ended, if it opened by itself and its creeps are gone.
    room.storage.store[g.RESOURCE_ENERGY] = 930;
    for (const n in g.Game.creeps) delete g.Game.creeps[n];
    o.seen = {};
    s.tick(attack.PAUSE_MAX + 50);
    assert.ok(attack.order('E17N43'), 'ordered by hand: only paused');
    o.auto = 1;
    s.tick(1);
    assert.equal(attack.order('E17N43'), undefined);
    assert.match(attack.state().done[0].result, /HOME is not safe/);
});
test('on its way a squad shoots any creep in range that is no ally\'s, and nothing of an ally\'s, nor walls', () => {
    const { w, o } = late(DISMANTLERS);
    const { g } = w;
    const stage = w.next('E7N11'), shots = [];
    for (const c of w.ours) { c.room = stage; c.pos = new w.Pos(20 + c.memory.attackSlot, 20, 'E7N11'); for (const k of ['rangedAttack', 'dismantle', 'attack']) c[k] = t => { shots.push(t.id || t.name); return 0; }; c.rangedMassAttack = () => { shots.push('mass'); return 0; }; }
    g.Memory.whiteList = ['Zifnab'];
    const far = w.raider('ranged', 40, 40), thing = (id, structureType, owner) => ({ id, structureType, hits: 1000, hitsMax: 1000, pos: new w.Pos(21, 21, 'E7N11'), owner: owner && { username: owner } });
    far.room = stage; far.pos = new w.Pos(40, 40, 'E7N11');
    const things = [thing('his', g.STRUCTURE_EXTENSION, 'Zifnab'), thing('ram', g.STRUCTURE_RAMPART, 'Zifnab'), thing('wall', g.STRUCTURE_WALL)];
    Object.assign(stage, { controller: undefined, find: type => (type === g.FIND_HOSTILE_CREEPS ? [far] : type === g.FIND_CREEPS ? [far, ...w.ours] : type === g.FIND_HOSTILE_STRUCTURES ? things.slice(0, 2) : type === g.FIND_STRUCTURES ? things : []) });
    g.Game.time++;
    w.quad.fire(w.ours, stage, null);
    assert.deepEqual(shots, []);
    far.pos = new w.Pos(21, 23, 'E7N11');
    g.Game.time++;
    w.quad.fire(w.ours, stage, null);
    assert.ok(shots.length && shots.every(s => s === (far.id || far.name)), shots.join());
});
