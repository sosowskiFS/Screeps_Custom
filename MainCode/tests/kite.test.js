const test = require('node:test');
const assert = require('node:assert/strict');
const kite = require('../combat.kite');

const I = (x, y) => x * 50 + y;
// An open room with a wall border; swamp/wall/blocked tiles as given.
function room({ swamp = () => false, wall = () => false, threatBlock = () => false } = {}) {
    const cost = new Int8Array(2500), walk = new Uint8Array(2500), threatWalk = new Uint8Array(2500);
    for (let x = 0; x < 50; x++) for (let y = 0; y < 50; y++) {
        const k = I(x, y);
        if (x === 0 || y === 0 || x === 49 || y === 49 || wall(x, y)) continue;
        cost[k] = swamp(x, y) ? 10 : 2;
        walk[k] = 1;
        threatWalk[k] = threatBlock(x, y) ? 0 : 1;
    }
    return { cost, walk, threatWalk, havens: new Set(), firstBlocked: new Set(), exits: new Set() };
}
const ranger = (x, y) => ({ x, y, reach: 3, weight: 1, power: 2 });      // full speed on plain
const hauler = (x, y) => ({ x, y, weight: 2, power: 2, fatigue: 0 });     // loaded, a MOVE per two parts

test('hit times: reach and walking speed; our ramparts hold the hostiles back', () => {
    const r = room();
    const at = kite.threatField(r, [ranger(10, 25)]);
    assert.equal(at[I(13, 25)], 0, 'in reach now');
    assert.equal(at[I(14, 25)], 1, 'one step away');
    assert.equal(at[I(20, 25)], 7);
    const walled = room({ threatBlock: (x, y) => x === 15 });
    const behind = kite.threatField(walled, [ranger(10, 25)]);
    assert.equal(behind[I(17, 25)], 4, 'in reach over the ramparts once it stands at x 14');
    assert.ok(behind[I(19, 25)] >= kite.NEVER, 'beyond their reach behind the ramparts: never');
});

test('a loaded hauler does not run into a swamp it would be caught in: it goes round on plain', () => {
    // A ranger chasing from the west; swamp everywhere east and north-east, plain open to the north-west and south.
    const r = room({ swamp: (x, y) => x >= 15 && y >= 15 && y <= 35 });
    const at = kite.threatField(r, [ranger(9, 25)]);
    const step = kite.plan(r, hauler(13, 25), at);
    assert.ok(step, 'a step');
    const nx = 13 + step.dx, ny = 25 + step.dy;
    assert.ok(nx < 15, 'not into the swamp: ' + nx + ',' + ny);
});

test('open ground over a dead-end corridor, though the corridor is further from the chaser', () => {
    // A one-wide corridor north from 25,20 to 25,6, walled both sides and closed at the top; the creep at
    // its mouth, the chaser to the south-west. Its far end is out of the chaser's reach for longest.
    const r = room({ wall: (x, y) => ((x === 24 || x === 26) && y >= 5 && y <= 20) || (x === 25 && y === 5) });
    const at = kite.threatField(r, [ranger(19, 24)]);
    // As fast as its chaser (an empty courier): open ground stays safe, the corridor only for a while.
    const step = kite.plan(r, { x: 25, y: 21, weight: 1, power: 2, fatigue: 0 }, at);
    assert.ok(step);
    assert.ok(!(step.dx === 0 && step.dy === -1), 'not into the corridor: ' + step.dx + ',' + step.dy);
});

test('fatigue counts: a step onto swamp holds it there, and the creep still fatigued waits first', () => {
    assert.equal(kite.waitOn(2, 2, 2), 2, 'loaded hauler on plain');
    assert.equal(kite.waitOn(10, 2, 2), 10, 'on swamp');
    assert.equal(kite.waitOn(1, 2, 2), 1, 'on a road');
    // Hemmed in by a wall to the east, a fatigued creep with a ranger 4 off: the step it can take counts
    // its wait first, so it is not told a tile is safe when it cannot reach it in time.
    const r = room();
    const at = kite.threatField(r, [ranger(10, 25)]);
    const fresh = kite.plan(r, hauler(14, 25), at);
    const tired = kite.plan(r, Object.assign(hauler(14, 25), { fatigue: 8 }), at);
    assert.ok(fresh.hitIn > tired.hitIn, 'less time in hand when it has to wait: ' + fresh.hitIn + ' vs ' + tired.hitIn);
});

test('a haven (beside a tower) pulls it in when reachable safely', () => {
    const r = room();
    for (let x = 23; x <= 27; x++) for (let y = 33; y <= 37; y++) r.havens.add(I(x, y));
    const at = kite.threatField(r, [ranger(25, 15)]);
    const step = kite.plan(r, hauler(25, 20), at);
    assert.equal(step.dy, 1, 'toward the tower to the south');
});

test('nowhere safe: the step hit latest; cannot move: none', () => {
    const r = room({ wall: (x, y) => Math.max(Math.abs(x - 25), Math.abs(y - 25)) === 2 });
    const at = kite.threatField(r, [ranger(25, 23)]);
    assert.ok(kite.plan(r, hauler(25, 25), at), 'still a step');
    assert.equal(kite.plan(r, { x: 25, y: 25, weight: 2, power: 0 }, at), null);
});


// shard2 E39N36, its north-west corner as it is (x 0-24, y 0-20; # wall, ~ swamp): the dead end round 5,5.
const E39N36 = [
    '###############..........',
    '###############..........',
    '###############....###...',
    '###############~~~######.',
    '##############...~#######',
    '#####...#####..~~~#######',
    '#####....###......#######',
    '####...........~..#######',
    '####...........~..#######',
    '###.......~....~..#######',
    '###.....~~~.....~.#######',
    '###.............~~#######',
    '####...........##~.######',
    '####...........##...####.',
    '######...................',
    '#######..................',
    '#######................##',
    '#######.......#####....##',
    '######...~~..######....##',
    '######.......######......',
    '######...................',
];
test('chased up from the controller, it does not run into the dead end at 5,5 (E39N36)', () => {
    const cell = (x, y) => (x <= 24 && y <= 20 ? E39N36[y][x] : (x === 0 || x === 49 || y === 49 ? '#' : '.'));
    const r = room({ wall: (x, y) => cell(x, y) === '#', swamp: (x, y) => cell(x, y) === '~' });
    // The open north edge (x 15-24) leads into a room that is not dangerous.
    for (let x = 15; x <= 24; x++) { r.walk[I(x, 0)] = 1; r.cost[I(x, 0)] = 2; r.exits.add(I(x, 0)); }
    // Two melee chasers coming up from the controller (5,21) side.
    const melee = (x, y) => ({ x, y, reach: 1, weight: 1, power: 2 });
    const at = kite.threatField(r, [melee(7, 14), melee(10, 14)]);
    // The harasser just north of them, by the pocket's mouth.
    const step = kite.plan(r, { x: 7, y: 9, weight: 4, power: 8, fatigue: 0 }, at);
    assert.ok(step);
    const nx = 7 + step.dx, ny = 9 + step.dy;
    assert.ok(!(nx <= 7 && ny <= 8 && step.dx <= 0 && step.dy < 0), 'not up into the pocket: ' + nx + ',' + ny);
    // Its territory one step into the pocket against one step into the open: the pocket keeps far less.
    const pocket = kite.territory(r, { weight: 4, power: 8 }, at, I(7, 9), I(6, 8), 1);
    const open = kite.territory(r, { weight: 4, power: 8 }, at, I(7, 9), I(8, 8), 1);
    assert.ok(open.count > pocket.count, 'open ' + open.count + ' vs pocket ' + pocket.count);
});


// shard2 E38N35 (x 22-45, y 34-49), the swamp the harasser died in at 33,43.
const E38N35 = ['..#####...~~~~..####....', '...#####..~~~~...###....', '....#####...~.....###...', '....#####...~~.....###..',
    '.....###.....~......####', '.....~~~~~~~~~~......###', '....~~~~~~~~~~~.......##', '....~~~~~~~~~~~.......~#',
    '....~~~.~~~~~~~........~', '.........~~~~~~.........', '..........~~~~~.........', '...........~~~~.........',
    '...........~~~~.........', '............~~..###.....', '...............#####....', '#########.....#######...'];
test('nowhere safe in a swamp: it makes for the nearest firm ground, not deeper in (E38N35)', () => {
    const cell = (x, y) => (x >= 22 && x <= 45 && y >= 34 && y <= 49 ? E38N35[y - 34][x - 22] : (x === 0 || y === 0 || x === 49 || y === 49 ? '#' : '.'));
    const r = room({ wall: (x, y) => cell(x, y) === '#', swamp: (x, y) => cell(x, y) === '~' });
    // A ranger with MOVE enough to cross swamp at full speed; the harasser (3 RA, a HEAL, 4 MOVE) 5 ticks a swamp step.
    for (const [hx, hy] of [[29, 43], [30, 46], [33, 47], [36, 46]]) {
        const at = kite.threatField(r, [{ x: hx, y: hy, reach: 3, weight: 1, power: 10 }]);
        const step = kite.plan(r, { x: 33, y: 43, weight: 4, power: 8, fatigue: 0 }, at);
        const nx = 33 + step.dx, ny = 43 + step.dy;
        // Firm ground within one more step from where it goes (31,44 / 32,45 / 30,43 side), never up into rows 39-42.
        const firmNear = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]].some(([a, b]) => cell(nx + a, ny + b) === '.');
        assert.ok(firmNear && step.dy >= 0, 'ranger at ' + hx + ',' + hy + ': stepped to ' + nx + ',' + ny);
    }
});

// shardX E18N44's east side: open ground, the border into our E19N44 (no hostiles there) a safe exit.
function eastExit() {
    const r = room();
    for (let y = 1; y < 49; y++) { const k = I(49, y); r.cost[k] = 2; r.walk[k] = 1; r.threatWalk[k] = 1; r.exits.add(k); }
    return r;
}
// The harasser (3 RANGED_ATTACK, 4 MOVE, a HEAL) and Kalgen's guardian (5 RANGED_ATTACK, 5 HEAL, 10 MOVE): both a tick a plain step.
const harasser = (x, y) => ({ x, y, weight: 4, power: 8, fatigue: 0 });
const guardian = (x, y) => ({ x, y, reach: 3, weight: 10, power: 20 });
test('in reach of a chaser as fast as it, nowhere safe this side: it makes for the safe border, not along the edge (shardX E18N44)', () => {
    const r = eastExit();
    for (const [[cx, cy], [gx, gy]] of [[[47, 9], [47, 12]], [[48, 8], [47, 10]], [[44, 4], [46, 6]], [[45, 1], [43, 3]]]) {
        const at = kite.threatField(r, [guardian(gx, gy)]);
        const step = kite.plan(r, harasser(cx, cy), at);
        assert.ok(step && step.dx === 1, 'at ' + cx + ',' + cy + ' (guardian ' + gx + ',' + gy + '): east, got ' + JSON.stringify(step));
    }
    // One step from the edge: straight onto the exit.
    const at = kite.threatField(r, [guardian(46, 10)]);
    const step = kite.plan(r, harasser(48, 9), at);
    assert.equal(48 + step.dx, 49);
});

test('no exit and nowhere safe on open ground: it still keeps moving away rather than standing', () => {
    const r = room();
    const at = kite.threatField(r, [guardian(25, 28)]);
    const step = kite.plan(r, harasser(25, 25), at);
    assert.ok(step && step.dy <= 0, JSON.stringify(step));
});
