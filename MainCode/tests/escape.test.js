const test = require('node:test');
const assert = require('node:assert/strict');
const { harness } = require('./harness');

class Matrix {
    constructor() { this.data = new Uint8Array(2500); }
    get(x, y) { return this.data[x * 50 + y]; }
    set(x, y, v) { this.data[x * 50 + y] = v; }
    clone() { const m = new Matrix(); m.data.set(this.data); return m; }
}
const at = (x, y, roomName = 'R') => ({ x, y, roomName,
    inRangeTo: (o, r) => { const p = o.pos || o; return Math.max(Math.abs(p.x - x), Math.abs(p.y - y)) <= r; },
    getRangeTo: o => { const p = o.pos || o; return Math.max(Math.abs(p.x - x), Math.abs(p.y - y)); },
    getDirectionTo: () => 3 });

// Room R with an armed hostile ranger at 20,20 (and whatever else is given).
function setup({ hostiles = [{ x: 20, y: 20 }], towers = [], guards = [] } = {}) {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    const searches = [];
    g.PathFinder = { CostMatrix: Matrix, search: (from, goals, opts) => { searches.push(opts); return g.__answer(opts); } };
    g.__answer = () => ({ path: [{ x: 1, y: 1 }], incomplete: false });
    const enemy = p => ({ id: 'e' + p.x, owner: { username: 'Harabi' }, pos: at(p.x, p.y), hits: 1000, hitsMax: 1000,
        body: [{ type: g.RANGED_ATTACK, hits: 100 }, { type: g.MOVE, hits: 100 }], getActiveBodyparts: t => (t === g.RANGED_ATTACK ? 1 : 0) });
    const list = hostiles.map(enemy);
    const towerObjs = towers.map(p => ({ structureType: g.STRUCTURE_TOWER, pos: at(p.x, p.y) }));
    const guardObjs = guards.map(p => ({ memory: { priority: 'roomGuard' }, pos: at(p.x, p.y) }));
    const room = { name: 'R', find: type => type === g.FIND_HOSTILE_CREEPS ? list : type === g.FIND_MY_STRUCTURES ? towerObjs :
        type === g.FIND_MY_CREEPS ? guardObjs : [] };
    g.Game.rooms = { R: room };
    h.load('traveler').Traveler.getCreepMatrix = () => new Matrix();
    const moves = [];
    const creep = { name: 'helper', room, pos: at(18, 20), memory: { priority: 'helper' }, move: d => moves.push(d) };
    return { h, g, room, creep, moves, searches, tactics: h.load('combat.tactics') };
}

test('the reach of an armed hostile (ranged 3, plus the step it can take, plus the ticks to spare a kite keeps) is marked as danger', () => {
    const s = setup();
    const m = s.tactics.markDanger('R', new Matrix(), 255);
    assert.equal(m.get(24, 20), 255, '4 tiles away: still in reach next tick');
    assert.equal(m.get(26, 20), 255, '6 tiles away: close enough to set off a kite for a full-speed creep, so not a path');
    assert.equal(m.get(27, 20), 0, '7 tiles away: a path');
});

test('a worker with an armed hostile close heads for a tower only by a path that stays out of reach', () => {
    const s = setup({ towers: [{ x: 5, y: 20 }] });
    assert.equal(s.tactics.escape(s.creep), true);
    assert.equal(s.searches.length, 1, 'the haven path was safe: no flee needed');
    assert.ok(!s.searches[0].flee);
    const matrix = s.searches[0].roomCallback('R');
    assert.equal(matrix.get(17, 20), 255, 'never steps into the hostile\'s reach');
    // No safe path to the tower: flee, two rooms allowed, hostiles' reach costly but passable.
    const t = setup({ towers: [{ x: 22, y: 20 }] });
    t.g.__answer = opts => (opts.flee ? { path: [{ x: 1, y: 1 }], incomplete: false } : { path: [], incomplete: true });
    assert.equal(t.tactics.escape(t.creep), true);
    const flee = t.searches[1];
    assert.equal(flee.flee, true);
    assert.equal(flee.maxRooms, 2, 'may leave the room');
    assert.equal(flee.roomCallback('R').get(17, 20), 50);
    assert.equal(t.moves.length, 1);
});

test('no armed hostile close: no escape (the worker keeps working)', () => {
    const s = setup({ hostiles: [{ x: 40, y: 40 }] });
    assert.equal(s.tactics.escape(s.creep), false);
    assert.equal(s.moves.length, 0);
});

test('re-entering a room: unsafe while armed hostiles are seen in it, or it was recently marked dangerous', () => {
    const s = setup();
    assert.equal(s.tactics.unsafeToEnter('R'), true, 'seen with an armed hostile');
    const clear = setup({ hostiles: [] });
    assert.equal(clear.tactics.unsafeToEnter('R'), false);
    assert.equal(clear.tactics.unsafeToEnter('OUT_OF_SIGHT'), false, 'never marked');
});

test('a hostile just across the border counts: the worker that fled over it keeps going, and its reach is marked', () => {
    const s = setup({ hostiles: [] });
    const enemy = { id: 'n', owner: { username: 'Harabi' }, pos: at(20, 47, 'N'), hits: 1000, hitsMax: 1000,
        body: [{ type: s.g.RANGED_ATTACK, hits: 100 }], getActiveBodyparts: t => (t === s.g.RANGED_ATTACK ? 1 : 0) };
    s.g.Game.rooms.N = { name: 'N', find: type => (type === s.g.FIND_HOSTILE_CREEPS ? [enemy] : []) };
    s.g.Game.map.describeExits = r => (r === 'R' ? { 1: 'N' } : { 5: 'R' });
    // 2 tiles inside R, the hostile 2 tiles from N's border with R: 4 apart in effect.
    s.creep.pos = at(20, 2);
    assert.equal(s.tactics.escape(s.creep), true);
    const flee = s.searches[s.searches.length - 1];
    assert.equal(flee.flee, true);
    const m = s.tactics.markDanger('R', new Matrix(), 255);
    assert.equal(m.get(20, 2), 255, 'within its reach once it steps over');
    assert.equal(m.get(20, 3), 255, 'within its flee range');
    assert.equal(m.get(20, 4), 255, 'close enough to set off a kite');
    assert.equal(m.get(20, 5), 0);
    // Far enough in: it stops fleeing and works.
    const t = setup({ hostiles: [] });
    t.g.Game.rooms.N = s.g.Game.rooms.N; t.g.Game.map.describeExits = s.g.Game.map.describeExits;
    t.creep.pos = at(20, 8);
    assert.equal(t.tactics.escape(t.creep), false);
});

test('out of flee range in a room with attackers: no flee, and its travel goes around them, planned afresh (shardX W1N9)', () => {
    const s = setup();
    s.creep.pos = at(10, 20);                       // 10 tiles from the ranger: no flee
    const calls = [];
    s.creep.travelTo = (target, opts) => calls.push(opts);
    s.creep.memory.priority = 'farMule';
    assert.equal(s.tactics.avoidDanger(s.creep, null), false, 'it carries on working');
    assert.deepEqual(s.moves, []);
    s.creep.travelTo({ x: 30, y: 20 }, { range: 1 });
    assert.equal(calls[0].repath, 1);
    assert.equal(calls[0].range, 1, 'its own options kept');
    const m = calls[0].roomCallback('R', new Matrix());
    assert.equal(m.get(25, 20), 255, 'the ranger\'s flee zone is not walked through');
});

test('repairing under fire: never from a tile a ranger can hit; the walk goes to the nearest safe tile in repair range', () => {
    const s = setup();                              // a ranger at 20,20
    s.room.getTerrain = () => ({ get: () => 0 });
    s.g.RoomPosition = function (x, y, roomName) { return { x, y, roomName }; };
    const wall = { id: 'w', structureType: s.g.STRUCTURE_RAMPART, pos: at(22, 20), hits: 1000, hitsMax: 300000000 };
    const calls = [];
    s.creep.pos = at(19, 20);                       // 1 tile from the ranger
    s.creep.memory.priority = 'builder';
    s.creep.repair = t => { calls.push(['repair', t.id]); return s.g.OK; };
    s.creep.travelTo = (dest, opts) => { calls.push(['travel', dest.x, dest.y, opts.range]); return s.g.OK; };
    assert.equal(s.tactics.guardRepairs(s.creep), true, 'in reach: it steps out first, and does nothing else');
    assert.equal(s.moves.length, 1);
    // Out of reach and out of repair range (27,25): repair is the game's to refuse; the walk goes to
    // the nearest tile in repair range that the ranger cannot hit.
    const u = setup();
    u.room.getTerrain = () => ({ get: () => 0 });
    u.g.RoomPosition = function (x, y, roomName) { return { x, y, roomName }; };
    u.creep.pos = at(27, 25);
    u.creep.repair = () => u.g.OK;
    u.creep.travelTo = (dest, opts) => { calls.push(['travel', dest.x, dest.y, opts.range]); return u.g.OK; };
    assert.equal(u.tactics.guardRepairs(u.creep), false);
    u.creep.repair(wall);
    u.creep.travelTo(wall, { range: 3 });
    assert.equal(calls.length, 1);
    const [, x, y, range] = calls[0];
    assert.equal(range, 0);
    assert.ok(Math.max(Math.abs(x - 20), Math.abs(y - 20)) > 3, 'out of reach of the ranger: ' + x + ',' + y);
    assert.ok(Math.max(Math.abs(x - 22), Math.abs(y - 20)) <= 3, 'within repair range of the wall');
    // From a safe tile in range it repairs.
    const t = setup();
    t.room.getTerrain = () => ({ get: () => 0 });
    const done = [];
    t.creep.pos = at(24, 21);
    t.creep.repair = x => { done.push(x.id); return t.g.OK; };
    t.creep.travelTo = () => t.g.OK;
    t.tactics.guardRepairs(t.creep);
    assert.equal(t.creep.repair(wall), t.g.OK);
    assert.deepEqual(done, ['w']);
});

test('a repair target no safe tile reaches is swapped for the weakest barrier that has one', () => {
    // Rangers at 20,20 and 20,26: every tile within 3 of the ring rampart at 20,23 is in reach.
    const s = setup({ hostiles: [{ x: 20, y: 20 }, { x: 20, y: 26 }] });
    s.room.find(s.g.FIND_HOSTILE_CREEPS)[1].id = 'e20b';
    s.room.getTerrain = () => ({ get: () => 0 });
    s.g.RoomPosition = function (x, y, roomName) { return { x, y, roomName }; };
    // 500 hits: under 50 ticks of their 20 a tick, so no shelter to stand on either.
    const inReach = { id: 'A', structureType: s.g.STRUCTURE_RAMPART, my: true, pos: at(20, 23), hits: 500, hitsMax: 300000000 };
    const elsewhere = { id: 'B', structureType: s.g.STRUCTURE_RAMPART, my: true, pos: at(30, 20), hits: 5000, hitsMax: 300000000 };
    const find = s.room.find;
    s.room.find = type => (type === s.g.FIND_STRUCTURES ? [inReach, elsewhere] : find(type));
    const calls = [];
    s.creep.pos = at(36, 28);
    s.creep.repair = t => { calls.push(['repair', t.id]); return s.g.ERR_NOT_IN_RANGE; };
    s.creep.travelTo = (dest, opts) => { calls.push(['travel', dest.x, dest.y]); return s.g.OK; };
    assert.equal(s.tactics.guardRepairs(s.creep), false);
    assert.equal(s.creep.repair(inReach), s.g.ERR_NOT_IN_RANGE);
    s.creep.travelTo(inReach, { range: 3 });
    assert.deepEqual(calls[0], ['repair', 'B'], 'the reachable rampart instead');
    const [, x, y] = calls[1];
    assert.ok(Math.max(Math.abs(x - 30), Math.abs(y - 20)) <= 3, 'walks to repair range of B: ' + x + ',' + y);
});

test('a hostile that hopped out is still counted for 10 ticks', () => {
    const s = setup();                              // a ranger at 20,20
    s.room.getTerrain = () => ({ get: () => 0 });
    s.g.Game.time = 100;
    s.creep.pos = at(30, 30);
    s.creep.repair = () => s.g.OK;
    s.creep.travelTo = () => s.g.OK;
    s.tactics.guardRepairs(s.creep);
    // It steps over the border: the room looks empty.
    s.room.find = () => [];
    s.g.Game.time = 105;
    s.g.RoomPosition = function (x, y, roomName) { return { x, y, roomName }; };
    const stepped = [];
    const c2 = { name: 'r2', room: s.room, pos: at(19, 20), memory: {}, move: d => stepped.push(d), repair: () => s.g.OK, travelTo: () => s.g.OK };
    assert.equal(s.tactics.guardRepairs(c2), true, 'still in its reach: it steps out, and does nothing else');
    assert.equal(stepped.length, 1);
    s.g.Game.time = 120;
    const c3 = { name: 'r3', room: s.room, pos: at(19, 20), memory: {}, repair: () => s.g.OK, travelTo: () => s.g.OK };
    assert.equal(s.tactics.guardRepairs(c3), false, 'gone 20 ticks: no guard');
});

test('a worker keeps clear of the reach plus the ticks it would be stuck on a tile: fatigue counts, roads help', () => {
    const s = setup();                              // a ranger at 20,20
    s.g.TERRAIN_MASK_SWAMP = 2;
    s.room.getTerrain = () => ({ get: (x, y) => (y === 30 ? 2 : 0) });
    const road = { structureType: s.g.STRUCTURE_ROAD, pos: at(25, 21) };
    const find = s.room.find;
    s.room.find = type => (type === s.g.FIND_STRUCTURES ? [road] : find(type));
    // A loaded repairer: WORK, CARRY (full), MOVE. 2 parts weigh, 1 MOVE: 2 ticks a plain step, 1 on a road.
    const creep = { name: 'rep', room: s.room, pos: at(30, 30), fatigue: 0, memory: {},
        store: { getUsedCapacity: () => 50 }, body: [{ type: s.g.WORK, hits: 100 }, { type: s.g.CARRY, hits: 100 }, { type: s.g.MOVE, hits: 100 }] };
    const danger = s.tactics.workerDanger(creep);
    const has = (x, y) => danger.has(x * 50 + y);
    assert.ok(has(24, 20), '4 off: the ranger steps in and shoots before it can react');
    assert.ok(has(25, 20), '5 off on plain: stuck 2 ticks after the step');
    assert.ok(!has(26, 20), '6 off on plain: clear');
    assert.ok(!has(25, 21), '5 off on a road: stuck 1 tick');
    assert.ok(has(20, 30), 'swamp, 10 off: stuck 10 ticks there');
    // Its own tile: only its fatigue now counts.
    creep.pos = at(24, 24);
    s.g.Game.time++;

    const still = s.tactics.workerDanger(creep);
    assert.ok(still.has(24 * 50 + 24), '4 off, standing: in reach next tick');
    creep.pos = at(25, 25);
    s.g.Game.time++;
    assert.ok(!s.tactics.workerDanger(creep).has(25 * 50 + 25), '5 off, standing still with no fatigue: clear');
    creep.fatigue = 4;
    s.g.Game.time++;
    assert.ok(s.tactics.workerDanger(creep).has(25 * 50 + 25), 'still fatigued (2 more ticks): not clear');
});


test('closing in never steps back into danger: it stops short of their reach, and goes round a swamp it would be held on (E38N35)', () => {
    const s = setup({ hostiles: [{ x: 30, y: 20 }] });   // a ranger, full speed
    s.g.TERRAIN_MASK_WALL = 1; s.g.TERRAIN_MASK_SWAMP = 2;
    s.room.getTerrain = () => ({ get: (x, y) => (x === 22 && y === 20 ? 2 : 0) });
    s.g.Game.map.describeExits = () => ({});
    const body = [{ type: s.g.RANGED_ATTACK, hits: 100 }, { type: s.g.MOVE, hits: 100 }];
    const target = s.room.find(s.g.FIND_HOSTILE_CREEPS)[0];
    const run = (x, y) => {
        s.g.Game.time++;
        s.moves.length = 0;
        const creep = { name: 'hz' + x, room: s.room, body, fatigue: 0, pos: Object.assign(at(x, y), { getRangeTo: o => Math.max(Math.abs((o.pos || o).x - x), Math.abs((o.pos || o).y - y)) }),
            move: d => s.moves.push(d), travelTo: () => s.moves.push('travel') };
        assert.equal(s.tactics.safeApproach(creep, target, 3), true);
        return s.moves.slice();
    };
    // 21,20: straight on is the swamp (held 5 ticks there, in reach by then): a diagonal instead.
    const step = run(21, 20);
    assert.equal(step.length, 1);
    assert.ok(step[0] === 2 || step[0] === 4, 'round the swamp, not onto it: ' + step);
    // 24,20: every step closer is in their reach next tick: it holds.
    assert.deepEqual(run(24, 20), [], 'holds short of their reach');
});

// ---------------------------------------------------------------- remote haulers: the multi-room flee
// A loaded far mule (storing: going home) from setup's room R; a neighbouring room N with a ranger in it.
function mule(s, extra = {}) {
    Object.assign(s.creep, { name: 'mule', memory: Object.assign({ priority: 'farMule', homeRoom: 'HOME', storing: true }, extra),
        travelTo: () => s.moves.push('travel') });
    return s.creep;
}
const ranger = (s, x, y, roomName) => ({ id: 'n' + x + y, owner: { username: 'Harabi' }, pos: at(x, y, roomName), hits: 1000, hitsMax: 1000,
    body: [{ type: s.g.RANGED_ATTACK, hits: 100 }], getActiveBodyparts: t => (t === s.g.RANGED_ATTACK ? 1 : 0) });
// Traveler's room route, as the mule's travel would take it.
function route(s, table) {
    s.g.Game.map.findRoute = () => [];
    s.h.load('traveler').Traveler.findRoute = (from, to) => table[from + '>' + to];
}

test('a hauler kites a hostile seen just across the border, with none in its own room (it used to wait for them to come in)', () => {
    const s = setup({ hostiles: [] });
    const enemy = ranger(s, 20, 47, 'N');
    s.g.Game.rooms.N = { name: 'N', find: type => (type === s.g.FIND_HOSTILE_CREEPS ? [enemy] : []) };
    s.g.Game.map.describeExits = r => (r === 'R' ? { 1: 'N' } : { 5: 'R' });
    const creep = mule(s);
    creep.pos = at(20, 2);
    assert.equal(s.tactics.avoidDanger(creep, null), true);
    assert.equal(s.moves.length, 1, 'stepped away from the border');
    assert.notEqual(s.moves[0], 'travel');
});

test('after kiting over a border a hauler waits while its chaser is at the crossing, then goes back through the room round their reach', () => {
    const s = setup();                              // a ranger at 20,20 in R
    s.g.Game.map.getRoomTerrain = () => ({ get: () => 0 });
    route(s, { 'S>HOME': { S: true, R: true, HOME: true } });
    const creep = mule(s);
    s.g.Game.time = 100;
    assert.equal(s.tactics.avoidDanger(creep, null), true, 'kites in R');
    // Next tick: over the border, on S's east edge. Its way home is back through R.
    const tick = pos => { s.g.Game.time++; s.moves.length = 0; creep.pos = pos; return s.tactics.avoidDanger(creep, null); };
    creep.room = { name: 'S', find: () => [] };
    assert.equal(tick(at(49, 20, 'S')), true);
    assert.deepEqual(s.moves, [3], 'off the edge at once (the game would put it back)');
    assert.equal(creep.memory.hop.r, 'R');
    for (let i = 1; i < s.tactics.HOP_WAIT; i++) assert.equal(tick(at(48, 20, 'S')), true, 'waiting');
    assert.equal(tick(at(48, 20, 'S')), true, 'its chaser is still at the crossing');
    assert.deepEqual(s.moves, []);
    // The ranger walks off from the crossing but stays in R: back through R, its travel round their reach.
    const hostile = s.room.find(s.g.FIND_HOSTILE_CREEPS)[0];
    hostile.pos = at(40, 40);
    let options;
    creep.travelTo = (dest, opts) => { options = opts; };
    assert.equal(tick(at(48, 20, 'S')), false, 'R still held: it goes on all the same');
    assert.equal(creep.memory.hop, undefined, 'the hop is over');
    assert.equal(creep.memory.ahead, 'R');
    creep.travelTo({ x: 25, y: 25, roomName: 'HOME' }, { range: 1 });
    assert.equal(options.roomCallback('R', new Matrix()).get(40, 40), 255, 'never into their reach');
    assert.equal(options.range, 1, 'its own options kept');
    // R clear: the note goes.
    s.room.find = () => [];
    assert.equal(tick(at(48, 20, 'S')), false);
    assert.equal(creep.memory.ahead, undefined);
});

test('a hauler that kited out toward home carries on: only a way back into the room it fled is held up', () => {
    const s = setup();
    s.g.Game.map.getRoomTerrain = () => ({ get: () => 0 });
    route(s, { 'S>HOME': { S: true, HOME: true } });
    const creep = mule(s);
    s.g.Game.time = 100;
    assert.equal(s.tactics.avoidDanger(creep, null), true);
    s.g.Game.time++; s.moves.length = 0;
    creep.room = { name: 'S', find: () => [] };
    creep.pos = at(49, 20, 'S');
    assert.equal(s.tactics.avoidDanger(creep, null), false, 'its own travel takes it on home');
    assert.deepEqual(s.moves, []);
});

test('a room on its way that campers hold is passed through round their reach, planned afresh once when they show; no waiting (shardX E22N31)', () => {
    const s = setup({ hostiles: [] });
    route(s, { 'R>HOME': { R: true, T: true, HOME: true }, 'R>W': { R: true, T: true, W: true } });
    const camper = ranger(s, 20, 20, 'T');
    let inT = [camper];
    s.g.Game.rooms.T = { name: 'T', find: type => (type === s.g.FIND_HOSTILE_CREEPS ? inT : []) };
    const creep = mule(s);
    creep.pos = at(25, 25);
    creep.memory._trav = { path: '3333' };
    let options;
    creep.travelTo = (dest, opts) => { options = opts; };
    assert.equal(s.tactics.avoidDanger(creep, null), false, 'loaded, it goes on home through T');
    assert.deepEqual(s.moves, []);
    assert.equal(creep.memory._trav.path, undefined, 'its old path (through them) dropped');
    creep.travelTo({ x: 25, y: 25, roomName: 'HOME' }, {});
    const m = options.roomCallback('T', new Matrix());
    assert.equal(m.get(23, 20), 255, 'their reach is a wall');
    assert.equal(m.get(30, 20), 0, 'the rest of T is open');
    assert.equal(options.repath, undefined, 'not replanned every tick from outside');
    // Next tick, same campers: the path planned round them is kept.
    s.g.Game.time++;
    creep.memory._trav.path = '4444';
    assert.equal(s.tactics.avoidDanger(creep, null), false);
    assert.equal(creep.memory._trav.path, '4444');
    // Empty, bound for W past T: on its way too.
    creep.memory.storing = false;
    s.g.Game.time++;
    assert.equal(s.tactics.avoidDanger(creep, 'W'), false);
    // T clear.
    inT = [];
    s.g.Game.time++;
    assert.equal(s.tactics.avoidDanger(creep, 'W'), false);
    assert.equal(creep.memory.ahead, undefined);
});

test('a camper in its own work room: it works on round their reach (it used to go home), and the kite planner takes over when they close', () => {
    const s = setup();                              // a ranger at 20,20 in R, its work room
    const creep = mule(s, { storing: false });
    creep.pos = at(35, 20);
    const calls = [];
    creep.travelTo = (dest, opts) => calls.push(opts);
    assert.equal(s.tactics.avoidDanger(creep, 'R'), false, 'works on');
    assert.deepEqual(s.moves, []);
    creep.travelTo({ x: 30, y: 30, roomName: 'R' }, {});
    assert.equal(calls[0].repath, 1, 'planned afresh as they move');
    assert.equal(calls[0].roomCallback('R', new Matrix()).get(24, 20), 255);
    // Heading in from the next room: no waiting outside either.
    const t = setup();
    const outside = mule(t, { storing: false });
    outside.room = { name: 'S', find: () => [] };
    outside.pos = at(48, 20, 'S');
    assert.equal(t.tactics.avoidDanger(outside, 'R'), false, 'goes on in');
    assert.deepEqual(t.moves, []);
    // Closing in: kited off.
    s.g.Game.time++;
    creep.pos = at(23, 20);
    assert.equal(s.tactics.avoidDanger(creep, 'R'), true);
    assert.equal(s.moves.length, 1);
});

test('a loaded hauler cornered by swamp drops just enough energy to cross swamp without fatigue, and runs into it (shardX E22N31)', () => {
    // A plain corridor (x 11-15), swamp east of it; a ranger in the corridor 4 tiles west of the hauler.
    const run = ({ energy, ranger }) => {
        const s = setup({ hostiles: [ranger] });
        s.g.TERRAIN_MASK_WALL = 1; s.g.TERRAIN_MASK_SWAMP = 2; s.g.CARRY_CAPACITY = 50; s.g.RESOURCE_ENERGY = 'energy';
        s.room.getTerrain = () => ({ get: x => (x >= 11 && x <= 15 ? 0 : 2) });
        const body = [];
        for (let i = 0; i < 25; i++) body.push({ type: s.g.CARRY, hits: 100 });
        for (let i = 0; i < 25; i++) body.push({ type: s.g.MOVE, hits: 100 });
        const dropped = [];
        const dirs = { '1,0': 3, '1,-1': 2, '1,1': 4, '0,-1': 1, '0,1': 5, '-1,0': 7, '-1,-1': 8, '-1,1': 6 };
        Object.assign(s.creep, { body, fatigue: 0, pos: Object.assign(at(15, 25), { getDirectionTo: () => 3 }),
            store: { energy, getUsedCapacity: () => energy }, drop: (type, amount) => dropped.push([type, amount]) });
        s.tactics.escape(s.creep);
        return { dropped, moves: s.moves, dirs };
    };
    const cornered = run({ energy: 1250, ranger: { x: 11, y: 25 } });
    assert.deepEqual(cornered.dropped, [['energy', 1000]], 'keeps 250: 5 full CARRY, 50 fatigue a swamp step, 50 shed a tick');
    assert.equal(cornered.moves.length, 1);
    assert.ok([2, 3, 4].includes(cornered.moves[0]), 'east, into the swamp: ' + cornered.moves[0]);
    // Light already (250 carried): nothing to drop, and it still runs into the swamp.
    const light = run({ energy: 250, ranger: { x: 11, y: 25 } });
    assert.deepEqual(light.dropped, []);
    assert.ok([2, 3, 4].includes(light.moves[0]));
    // Open ground to run on (the ranger is still far): it keeps its load.
    const clear = run({ energy: 1250, ranger: { x: 11, y: 5 } });
    assert.deepEqual(clear.dropped, []);
});
