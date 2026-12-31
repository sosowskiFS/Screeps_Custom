// Travel along the highway row between a respawn zone and a novice zone (shardX E0N10-E7N10, 2026-12-15): rooms
// split by the zones' walls, planned out of sight. The real Traveler and the quad's single file over the real
// rooms, with a small engine: simultaneous moves, exit tiles carrying creeps over the border, sight only where
// a creep stands.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { harness, plain } = require('./harness');

const STEP = [null, [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]];
const ROOMS = {};
const raw = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'highway-E0N10.json'), 'utf8')).rooms;
for (const name in raw) {
    const terrain = [];
    for (const run of raw[name].terrain.split(' ')) { const [n, mask] = run.split(',').map(Number); for (let i = 0; i < n; i++) terrain.push(mask); }
    const walls = [];
    for (let i = 0; i < raw[name].walls.length; i += 2) walls.push([raw[name].walls[i], raw[name].walls[i + 1]]);
    ROOMS[name] = { terrain, walls, closed: new Set(walls.map(([x, y]) => x * 50 + y)) };
}
const coords = name => { const m = /^E(\d+)N(\d+)$/.exec(name); return [+m[1], -m[2]]; };
const named = (x, y) => 'E' + x + 'N' + -y;

// bias: how equal paths are told apart (cost per world row: the game's pathfinder kept to the north here).
function highway(start, bias = 0.0001) {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    g._.defaults = (o, d) => { for (const k in d) if (o[k] === undefined) o[k] = d[k]; return o; };
    g._.round = Math.round;
    g.Game.cpu.getUsed = () => 0;
    const creeps = [], foes = [];
    class Pos {
        constructor(x, y, roomName) { this.x = x; this.y = y; this.roomName = roomName; }
        getRangeTo(o) { const p = o.pos || o; return p.roomName === this.roomName ? Math.max(Math.abs(p.x - this.x), Math.abs(p.y - this.y)) : Infinity; }
        getDirectionTo(o) { const p = o.pos || o, dx = Math.sign(p.x - this.x), dy = Math.sign(p.y - this.y); return STEP.findIndex(d => d && d[0] === dx && d[1] === dy); }
        lookFor(type) { return type === g.LOOK_CREEPS ? creeps.filter(c => c.pos.x === this.x && c.pos.y === this.y && c.pos.roomName === this.roomName) : []; }
    }
    class Matrix {
        constructor() { this.a = new Uint8Array(2500); }
        get(x, y) { return this.a[x * 50 + y]; }
        set(x, y, v) { this.a[x * 50 + y] = v; }
        clone() { const m = new Matrix(); m.a.set(this.a); return m; }
    }
    g.RoomPosition = Pos;
    const mask = (name, x, y) => (ROOMS[name] ? ROOMS[name].terrain[y * 50 + x] : 1);
    const terrainOf = name => ({ get: (x, y) => (mask(name, x, y) & 1 ? g.TERRAIN_MASK_WALL : 0) });
    const exitsOf = name => {
        const [x, y] = coords(name), out = {};
        for (const d of [1, 3, 5, 7]) if (x + STEP[d][0] >= 0) out[d] = named(x + STEP[d][0], y + STEP[d][1]);
        return out;
    };
    g.Game.map = {
        getRoomTerrain: terrainOf, describeExits: exitsOf,
        getRoomStatus: name => ({ status: ROOMS[name] ? 'normal' : 'novice' }),
        getRoomLinearDistance: (a, b) => { const p = coords(a), q = coords(b); return Math.max(Math.abs(p[0] - q[0]), Math.abs(p[1] - q[1])); },
        findRoute: (from, to, opts) => {
            const seen = new Set([from]), queue = [[from]];
            while (queue.length) {
                const way = queue.shift(), last = way[way.length - 1];
                if (last === to) return way.slice(1).map(room => ({ room }));
                for (const next of Object.values(exitsOf(last))) {
                    if (seen.has(next) || !(opts.routeCallback(next, last) < Infinity)) continue;
                    seen.add(next);
                    queue.push(way.concat(next));
                }
            }
            return -2;
        },
    };
    function search(from, goal, opts) {
        const world = p => { const [x, y] = coords(p.roomName); return [x * 50 + p.x, y * 50 + p.y]; };
        const [gx, gy] = world(goal.pos), [sx, sy] = world(from), range = goal.range || 0;
        const matrices = {};
        const cost = (x, y) => {
            const rx = Math.floor(x / 50), ry = Math.floor(y / 50), name = named(rx, ry);
            if (!(name in matrices)) matrices[name] = ROOMS[name] ? opts.roomCallback(name) : false;
            if (matrices[name] === false) return 255;
            const lx = x - rx * 50, ly = y - ry * 50, set = matrices[name] ? matrices[name].get(lx, ly) : 0;
            if (set) return set;
            const t = mask(name, lx, ly);
            return t & 1 ? 255 : t & 2 ? opts.swampCost : opts.plainCost;
        };
        const left = (x, y) => Math.max(0, Math.max(Math.abs(x - gx), Math.abs(y - gy)) - range);
        const key = (x, y) => (x + 1000) * 10000 + y + 5000;
        const best = new Map([[key(sx, sy), 0]]), parent = new Map(), heap = [];
        const push = n => { heap.push(n); for (let i = heap.length - 1; i;) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
        const pop = () => {
            const top = heap[0], last = heap.pop();
            if (heap.length) {
                heap[0] = last;
                for (let i = 0, c; (c = 2 * i + 1) < heap.length; i = c) {
                    if (c + 1 < heap.length && heap[c + 1][0] < heap[c][0]) c++;
                    if (heap[i][0] <= heap[c][0]) break;
                    [heap[i], heap[c]] = [heap[c], heap[i]];
                }
            }
            return top;
        };
        push([0, sx, sy, 0]);
        let near = [sx, sy], nearest = left(sx, sy), incomplete = true;
        for (let ops = 0; heap.length && ops < opts.maxOps; ops++) {
            const [, x, y, c] = pop();
            if (left(x, y) < nearest) { nearest = left(x, y); near = [x, y]; }
            if (!left(x, y)) { near = [x, y]; incomplete = false; break; }
            const lx = ((x % 50) + 50) % 50, ly = ((y % 50) + 50) % 50;
            for (let d = 1; d < 9; d++) {
                const [dx, dy] = STEP[d], nx = x + dx, ny = y + dy;
                const over = Math.floor(nx / 50) !== Math.floor(x / 50) || Math.floor(ny / 50) !== Math.floor(y / 50);
                if (over ? dx && dy : (lx % 49 === 0 && !dx) || (ly % 49 === 0 && !dy)) continue;   // straight over; never along a border
                const step = cost(nx, ny), k = key(nx, ny);
                if (step >= 255 || (best.has(k) && best.get(k) <= c + step)) continue;
                best.set(k, c + step); parent.set(k, [x, y]);
                push([c + step + left(nx, ny) * 1.2 * opts.plainCost + ny * bias, nx, ny, c + step]);
            }
        }
        const steps = [];
        for (let p = near; p[0] !== sx || p[1] !== sy; p = parent.get(key(p[0], p[1]))) {
            const rx = Math.floor(p[0] / 50), ry = Math.floor(p[1] / 50);
            steps.unshift(new Pos(p[0] - rx * 50, p[1] - ry * 50, named(rx, ry)));
        }
        return { path: steps, incomplete };
    }
    g.PathFinder = { CostMatrix: Matrix, search };
    const rooms = {};
    for (const name in ROOMS) {
        const walls = ROOMS[name].walls.map(([x, y]) => ({ structureType: g.STRUCTURE_WALL, pos: new Pos(x, y, name) }));   // a zone wall has no hits
        rooms[name] = { name, memory: {}, getTerrain: () => terrainOf(name),
            find: type => (type === g.FIND_STRUCTURES ? walls : type === g.FIND_HOSTILE_CREEPS ? foes.filter(c => c.pos.roomName === name) : type === g.FIND_CREEPS || type === g.FIND_MY_CREEPS ? creeps.filter(c => c.pos.roomName === name) : []),
            lookForAt: (type, x, y) => (type === g.LOOK_STRUCTURES ? walls : creeps.filter(c => c.pos.roomName === name)).filter(o => o.pos.x === x && o.pos.y === y) };
    }
    start.forEach(([x, y, name], i) => {
        const c = new g.Creep();
        creeps.push(Object.assign(c, { name: 'm' + i, id: 'm' + i, my: true, fatigue: 0, body: [], pos: new Pos(x, y, name), say() {},
            memory: { priority: 'attackQuad', attackSlot: i, attackSquad: 'aq1', homeRoom: 'W1N9', destination: 'E7N12' } }));
    });
    const quad = h.load('creep.attackQuad');
    h.load('traveler');
    const order = { target: 'E7N12', plan: { staging: 'E7N11', side: 5 } };
    function tick() {
        g.Game.time++;
        g.Game.rooms = {};
        for (const c of creeps) {
            c.room = g.Game.rooms[c.pos.roomName] = rooms[c.pos.roomName];
            c._dir = 0; c._moved = false;
            c.move = d => { c._dir = d; c._moved = true; return 0; };
        }
        if (!world.q || !quad.evade(creeps, order, world.q)) quad.file(creeps, new Pos(25, 25, 'E7N11'), order);
        quad.offEdge(creeps);
        const at = p => p.roomName + ':' + p.x + ',' + p.y;
        const to = new Map();
        for (const c of creeps) {
            const d = STEP[c._dir];
            if (!d) continue;
            const x = c.pos.x + d[0], y = c.pos.y + d[1], name = c.pos.roomName;
            if (x < 0 || y < 0 || x > 49 || y > 49 || mask(name, x, y) & 1 || ROOMS[name].closed.has(x * 50 + y)) continue;
            to.set(c, new Pos(x, y, name));
        }
        for (let again = true; again;) {
            again = false;
            for (const [c, p] of to) {
                if (!creeps.some(o => o !== c && at(to.get(o) || o.pos) === at(p))) continue;
                to.delete(c); again = true;
                break;
            }
        }
        for (const [c, p] of to) c.pos = p;
        for (const c of creeps) {
            const { x, y, roomName } = c.pos, [rx, ry] = coords(roomName);
            if (x === 0) c.pos = new Pos(49, y, named(rx - 1, ry));
            else if (x === 49) c.pos = new Pos(0, y, named(rx + 1, ry));
            else if (y === 0) c.pos = new Pos(x, 49, named(rx, ry - 1));
            else if (y === 49) c.pos = new Pos(x, 0, named(rx, ry + 1));
        }
    }
    const world = { g, h, creeps, foes, tick, Pos };
    return world;
}
// Ticks until all are next door to the target (limit: not there by then).
function trip(start, bias, limit = 700) {
    const w = highway(start, bias);
    let t = 0;
    while (t < limit && !w.creeps.every(c => c.pos.roomName === 'E7N11')) { w.tick(); t++; }
    return t;
}

test('E1N10: a squad goes past the zone walls at full speed, not back and forth over the border', () => {
    const walking = [[48, 18], [47, 19], [46, 20], [45, 21]].map(p => p.concat('E1N10'));      // as recorded at 9306946
    const bunched = [[48, 21], [48, 20], [47, 21], [48, 22]].map(p => p.concat('E1N10'));      // stuck, 9306963 on
    const coming = [[24, 35], [22, 37], [20, 39], [19, 41]].map(p => p.concat('E0N10'));
    // 7 borders apart at 49 tiles a room: about 280 ticks from E1N10's east end, 350 from E0N10.
    for (const bias of [0.0001, -0.0001]) {
        assert.ok(trip(walking, bias) <= 290, 'walking up to the border, bias ' + bias);
        assert.ok(trip(bunched, bias) <= 290, 'already bunched up at it, bias ' + bias);
        assert.ok(trip(coming, bias) <= 365, 'from a room before, bias ' + bias);
    }
});

test('single file: one standing still in the way of the member it follows trades places, and the leader waits over a border', () => {
    // E1N10, 9306963 to 9307390: the third (47,21) had to pass the fourth (48,22), which stood beside it.
    const w = highway([[3, 25, 'E2N10'], [1, 25, 'E2N10'], [47, 21, 'E1N10'], [48, 22, 'E1N10']], -0.0001);
    w.tick();
    const [, , third, fourth] = w.creeps;
    assert.deepEqual([third.pos.x, third.pos.y, fourth.pos.x, fourth.pos.y], [48, 22, 47, 21]);
    assert.equal(w.creeps[0].pos.x, 3, 'a gap of 4 over the border: the leader waits');
    const near = highway([[2, 25, 'E2N10'], [1, 25, 'E2N10'], [48, 25, 'E1N10'], [47, 25, 'E1N10']]);
    near.tick();
    assert.equal(near.creeps[0].pos.x, 3, 'one of 3 is still under way');
    const left = highway([[25, 25, 'E2N10'], [24, 25, 'E2N10'], [30, 25, 'E1N10'], [29, 25, 'E1N10']]);
    left.tick();
    assert.deepEqual([left.creeps[0].pos.x, left.creeps[0].pos.y], [25, 25], 'left far behind in the last room: the leader waits');
});

test('from any spot in E1N10, in any order, the squad gets through', () => {
    let n = 7;
    const random = k => { n = (n * 1103515245 + 12345) % 2147483648; return Math.floor(n / 2147483648 * k); };
    for (let run = 0; run < 12; run++) {
        const start = [];
        while (start.length < 4) {
            const x = 40 + random(9), y = 17 + random(12);
            if (ROOMS.E1N10.terrain[y * 50 + x] & 1 || ROOMS.E1N10.closed.has(x * 50 + y) || start.some(s => s[0] === x && s[1] === y)) continue;
            start.push([x, y, 'E1N10']);
        }
        const t = trip(start, run % 2 ? 0.0001 : -0.0001);
        assert.ok(t <= 310, 'run ' + run + ': ' + t + ' ticks from ' + JSON.stringify(start));
    }
});

test('a cached path into a wall is replanned on entering the room, a clear one is kept', () => {
    const w = highway([[0, 21, 'E2N10']]);
    const { Traveler } = w.h.load('traveler');
    const [c] = w.creeps;
    w.g.Game.rooms = { E2N10: { name: 'E2N10', find: () => [] } };
    w.tick();
    c.pos = new w.Pos(0, 21, 'E2N10');
    assert.equal(Traveler.wallAhead(c, '233', 0), true, 'up and right: the zone wall at 1,20');
    assert.equal(Traveler.wallAhead(c, '3332', 0), true, 'further on');
    assert.equal(Traveler.wallAhead(c, '333', 0), false);
    assert.equal(Traveler.wallAhead(c, '2333', 1), false, 'a step already taken does not count');
    assert.equal(Traveler.wallAhead(c, '7', 0), true, 'off the edge of the room');
});

test('zone walls are remembered for rooms out of sight, and forgotten when gone or long unseen', () => {
    const w = highway([[0, 21, 'E2N10']]);
    const status = w.h.load('room.status');
    w.tick();
    assert.ok(w.g.Memory.zoneWalls.E2N10.w.length <= 16, 'kept as straight runs');
    w.g.Game.rooms = {};
    const m = status.zoneMatrix('E2N10');
    for (let x = 0; x < 50; x++) for (let y = 0; y < 50; y++) assert.equal(m.get(x, y) === 255, ROOMS.E2N10.closed.has(x * 50 + y), x + ',' + y);
    assert.equal(status.zoneMatrix('E3N10'), undefined);
    const { Traveler } = w.h.load('traveler');
    const search = w.g.PathFinder.search;
    let callback;
    w.g.PathFinder.search = (from, goal, opts) => { callback = opts.roomCallback; return search(from, goal, opts); };
    const ret = Traveler.findTravelPath(new w.Pos(48, 21, 'E1N10'), new w.Pos(25, 25, 'E7N11'), { range: 3 });
    assert.ok(callback('E2N10').get(10, 20) === 255, 'used planning a room out of sight');
    assert.ok(!ret.path.some(p => p.roomName === 'E2N10' && ROOMS.E2N10.closed.has(p.x * 50 + p.y)));
    // An ordinary wall (hits) is not one; a room without any left is dropped.
    w.g.Game.time += 1000;
    status.noteZoneWalls({ name: 'E2N10', find: () => [{ structureType: w.g.STRUCTURE_WALL, hits: 5, pos: { x: 3, y: 3 } }] });
    assert.deepEqual(Object.keys(plain(w.g.Memory.zoneWalls)), []);
    w.g.Memory.zoneWalls.E4N10 = { w: [0, 20, 49, 20], t: w.g.Game.time };
    assert.ok(status.zoneMatrix('E4N10'));
    w.g.Game.time += 10001;
    assert.equal(status.zoneMatrix('E4N10'), undefined, 'the zone may have ended');
});

// ---------------------------------------------------------------- closed up (2026-12-31)
// Tiles between each two of the line, over borders too.
function gaps(w) {
    const at = p => { const m = /^([WE])(\d+)([NS])(\d+)$/.exec(p.roomName); return [(m[1] === 'E' ? +m[2] : -m[2] - 1) * 50 + p.x, (m[3] === 'S' ? +m[4] : -m[4] - 1) * 50 + p.y]; };
    const list = w.creeps.map(c => at(c.pos)), order = list.slice(1).map((p, i) => Math.max(Math.abs(p[0] - list[i][0]), Math.abs(p[1] - list[i][1])));
    return Math.max(...order);
}
test('on its way a squad is one closed line: each on the tile the one before it just left, over borders too, no slower for it', () => {
    const start = [[24, 35], [22, 37], [20, 39], [19, 41]].map(p => p.concat('E0N10'));      // strung out as they used to walk
    for (const bias of [0.0001, -0.0001]) {
        const w = highway(start, bias);
        let t = 0, open = 0, wide = 0;
        for (; t < 700 && !w.creeps.every(c => c.pos.roomName === 'E7N11'); t++) {
            w.tick();
            const g = gaps(w), oneRoom = new Set(w.creeps.map(c => c.pos.roomName)).size === 1;
            if (t > 10 && oneRoom && g > 1) open++;
            if (t > 10) wide = Math.max(wide, g);
        }
        assert.ok(t <= 365, t + ' ticks');
        assert.ok(open <= 20, open + ' ticks open in one room, just off a border');
        assert.ok(wide <= 3, 'never more than ' + wide + ' apart');
    }
});
test('one tired holds up the whole line; a leader on an exit tile goes on all the same; facing the wrong way it turns within a few ticks', () => {
    const row = (...xs) => xs.map(x => [x, 25, 'E2N10']);
    const w = highway(row(24, 23, 22, 21));
    w.creeps[2].fatigue = 4;
    w.tick();
    assert.deepEqual(w.creeps.map(c => c.pos.x), [24, 23, 22, 21]);
    w.creeps[2].fatigue = 0;
    w.tick();
    assert.deepEqual(w.creeps.map(c => c.pos.x), [25, 24, 23, 22]);
    const edge = highway([[0, 25, 'E2N10'], [47, 25, 'E1N10'], [46, 25, 'E1N10'], [41, 25, 'E1N10']]);
    edge.tick();
    assert.notDeepEqual([edge.creeps[0].pos.x, edge.creeps[0].pos.roomName], [0, 'E2N10']);
    // The first of them at the back, in the open or with walls on both sides.
    for (const bias of [0.0001, -0.0001, 0]) {
        const back = highway(row(21, 22, 23, 24), bias);
        for (let i = 0; i < 12; i++) back.tick();
        const x = back.creeps.map(c => c.pos.x);
        assert.ok(Math.min(...x) >= 28 && Math.max(...x) - Math.min(...x) === 3, x.join());
    }
});

// ---------------------------------------------------------------- past a force that stays where it is (E2N6, 2026-12-31)
// The squad for E5N3 crossed an ally's room under siege by Atanner's two pairs: a step up to them, one back, 50 ticks' wait, for good.
const parts = (list, boosts = {}) => [].concat(...Object.entries(list).map(([type, n]) => Array.from({ length: n }, () => ({ type, hits: 100, boost: boosts[type] }))));
const T3 = { tough: 'XGHO2', ranged_attack: 'XKHO2', move: 'XZHO2', heal: 'XLHO2', attack: 'XUH2O' };
function siegeOnTheWay({ boosted = true, at = [[25, 25], [26, 25]], start = [[4, 25], [3, 25], [2, 25], [1, 25]] } = {}) {
    const w = highway(start.map(p => p.concat('E2N10')));
    w.g.BOOSTS = { tough: { XGHO2: { damage: 0.3 } }, ranged_attack: { XKHO2: { rangedAttack: 4, rangedMassAttack: 4 } }, heal: { XLHO2: { heal: 4, rangedHeal: 4 } },
        attack: { XUH2O: { attack: 4 } }, move: { XZHO2: { fatigue: 4 } } };
    const arm = (c, body) => { Object.assign(c, { body, hits: 5000, hitsMax: 5000, ticksToLive: 1200, getActiveBodyparts: t => body.filter(p => p.type === t && p.hits > 0).length }); c.shots = []; for (const k of ['rangedAttack', 'heal', 'rangedHeal', 'attack']) c[k] = t => { c.shots.push([k, t.name]); return 0; }; c.rangedMassAttack = () => { c.shots.push(['mass']); return 0; }; return c; };
    for (const c of w.creeps) arm(c, parts({ tough: 2, ranged_attack: 36, move: 10, heal: 2 }, boosted ? T3 : {}));
    const bodies = [parts({ tough: 10, heal: 30, move: 10 }, T3), parts({ tough: 10, ranged_attack: 30, move: 10 }, T3)];
    at.forEach(([x, y], i) => w.foes.push(arm({ name: 'his' + i, id: 'his' + i, owner: { username: 'Atanner' }, pos: new w.Pos(x, y, 'E2N10') }, bodies[i % 2])));
    for (const c of w.creeps) c.memory.homeRoom = 'E1N10';
    w.q = { id: 'aq1' };
    return w;
}
// Ticks to cross the room, how near it came to one of them with RANGED_ATTACK, the ticks it backed off and the shots at them.
function cross(w, limit = 200) {
    const armed = w.foes.filter(f => f.getActiveBodyparts('ranged_attack'));
    let t = 0, nearest = 99, evaded = 0;
    for (; t < limit && w.creeps.some(c => c.pos.roomName === 'E2N10'); t++) {
        w.tick();
        if (w.q.phase === 'evading') evaded++;
        for (const c of w.creeps) if (c.pos.roomName === 'E2N10') for (const f of armed) nearest = Math.min(nearest, c.pos.getRangeTo(f));
    }
    return { t, nearest, evaded };
}
const verdict = w => w.h.load('combat.skirmish').outlook(w.creeps, w.foes).verdict;
const TWO = [[25, 25], [26, 25], [25, 26], [26, 26]];
test('a squad goes on past a force that stays where it is, out of its reach, instead of pacing up and down before it', () => {
    for (const [boosted, at, keep] of [[true, TWO, 4], [false, TWO.slice(0, 2), 5]]) {
        const w = siegeOnTheWay({ boosted, at });
        assert.equal(verdict(w), 'lose');
        const r = cross(w);
        assert.ok(r.t < 90 && !r.evaded && r.nearest >= keep, boosted + ': ' + JSON.stringify(r));
    }
});
test('a boosted squad walks on by one pair, whatever else of theirs is at the other end of the room', () => {
    const w = siegeOnTheWay({ at: [[20, 26], [21, 26], [44, 2], [45, 2]] });
    assert.equal(verdict(w), 'lose', 'all four of them at once');
    const r = cross(w);
    assert.ok(r.t < 70 && !r.evaded, JSON.stringify(r));
});
test('with no way past them it backs off and waits, as before', () => {
    const line = [];
    for (let y = 1; y < 49; y += 6) line.push([25, y], [25, y + 1]);
    const w = siegeOnTheWay({ boosted: false, at: line });
    const r = cross(w, 60);
    assert.ok(r.t === 60 && r.evaded > 0 && r.nearest > 3, JSON.stringify(r));
});
