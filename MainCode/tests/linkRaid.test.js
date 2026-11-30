const test = require('node:test');
const assert = require('node:assert/strict');
const { harness, plain } = require('./harness');

// Kalgen's E17N43 as seen on 8724800: six towers; open border tiles east x 49 y 9-14 (E18N43 x 0-1 too),
// north y 0 x 34-38 (E17N44 y 48-49 too).
const TOWERS = [[27, 10], [27, 9], [30, 22], [31, 9], [30, 19], [29, 21]];
function terrain(room) {
    const open = (x, y) => {
        if (room === 'E17N43') return (x === 49 && y >= 9 && y <= 14) || (y === 0 && x >= 34 && x <= 38) || (x === 0 && y >= 5 && y <= 13) ||
            (y === 49 && x >= 7 && x <= 15) || (x > 0 && x < 49 && y > 0 && y < 49);
        if (room === 'E16N43') return (x >= 48 && y >= 5 && y <= 13) || (x > 0 && x < 48 && y > 0 && y < 49);
        if (room === 'E17N42') return (y <= 1 && x >= 7 && x <= 15) || (x > 0 && x < 49 && y > 1 && y < 49);
        if (room === 'E18N43') return (x <= 1 && y >= 9 && y <= 14) || (x > 1 && x < 49 && y > 0 && y < 49);
        if (room === 'E17N44') return (y >= 48 && x >= 34 && x <= 38) || (x > 0 && x < 49 && y > 0 && y < 48);
        return x > 0 && x < 49 && y > 0 && y < 49;
    };
    return { get: (x, y) => (open(x, y) ? 0 : 1) };
}

function setup() {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    Object.assign(g, { RANGED_ATTACK: 'ranged_attack', HEAL: 'heal', MOVE: 'move', CLAIM: 'claim', ATTACK: 'attack', WORK: 'work', CARRY: 'carry',
        TERRAIN_MASK_WALL: 1, LOOK_STRUCTURES: 'structure', STRUCTURE_LINK: 'link', STRUCTURE_TOWER: 'tower' });
    g.BODYPART_COST = { ranged_attack: 150, heal: 250, move: 50 };
    g.Memory.whiteList = [];
    g.Memory.linkRaid = { links: { east: 'east-link', north: 'north-link' }, towers: TOWERS, seen: g.Game.time, deaths: 0, next: 0 };
    g.Game.map.getRoomTerrain = terrain;
    g.Game.rooms.E19N44 = { name: 'E19N44', controller: { my: true }, energyCapacityAvailable: 12900 };
    h.load('spawn.essentials').ok = () => true;
    g.RoomPosition = function (x, y, roomName) { Object.assign(this, { x, y, roomName }); };
    const raid = h.load('special.linkRaid');
    return { h, g, raid };
}

// A raider at x,y in a room: what it did this tick.
function raider(g, roomName, x, y, hits = 5000) {
    const log = [];
    const creep = { name: 'lr', hits, hitsMax: 5000, ticksToLive: 1200, memory: { priority: 'linkRaider', destination: 'E18N44', deathWarn: 0, travelDistance: 1 },
        room: { name: roomName, find: () => [] },
        pos: { x, y, roomName, inRangeTo: (o, r) => Math.max(Math.abs(o.pos.x - x), Math.abs(o.pos.y - y)) <= r,
            getDirectionTo: (tx, ty) => tx + ',' + ty },
        heal: () => log.push('heal'), rangedAttack: t => log.push('shoot:' + t.id), move: d => log.push('move:' + d),
        travelTo: (p, o) => log.push('travel:' + p.roomName + '@' + p.x + ',' + p.y + (o && o.routeCallback ? ' avoiding' : '')) };
    return { creep, log };
}

test('the border tiles: in reach of each link, open both sides, the least tower fire; the hits it needs to step on', () => {
    const { raid } = setup();
    const east = raid.spot('east'), north = raid.spot('north');
    assert.equal(east.in[0], 49);
    assert.ok(east.in[1] >= 9 && east.in[1] <= 14, JSON.stringify(east));
    assert.deepEqual([east.out[0], east.wait[0]], [0, 1], 'E18N43 x 0, waiting at x 1');
    assert.ok(Math.abs(east.fire - 1020) < 60, 'east: about 1,020 a tick from six towers: ' + east.fire);
    assert.equal(north.in[1], 0);
    assert.ok(north.in[0] >= 35 && north.in[0] <= 38, JSON.stringify(north));
    assert.deepEqual([north.out[1], north.wait[1]], [49, 48]);
    assert.ok(north.fire > 1700 && north.fire < 1950, 'north: about 1,800: ' + north.fire);
    const me = { hitsMax: 5000 };
    assert.equal(raid.enterAt(me, east), 4750, 'east: 95% (its front parts working); two ticks of fire is less');
    assert.equal(raid.enterAt(me, north), 4750, 'north: two ticks of fire with the margin (4,620) is under 95% too');
    assert.equal(raid.enterAt(me, { fire: 2000 }), 5100 > 5000 ? 5000 : 0, 'fire past what two ticks allow: full health');
    // Body: 15 RANGED_ATTACK, 25 MOVE, 10 HEAL (HEAL last, lost last); 6,000 energy.
    const body = plain(raid.body());
    assert.equal(body.length, 50);
    assert.deepEqual([body[0], body[14], body[15], body[39], body[40], body[49]], ['ranged_attack', 'ranged_attack', 'move', 'move', 'heal', 'heal']);
});

test('one raider while a link stands; killed ones delay the next (doubling), expired ones do not; a broken link resets it', () => {
    const { g, raid } = setup();
    const order = raid.spawnOrder('E19N44');
    assert.equal(order.memory.priority, 'linkRaider');
    assert.equal(raid.spawnOrder('E18N44'), null, 'only from E19N44');
    g.Game.creeps = { lr: { name: 'lr', memory: { priority: 'linkRaider' } } };
    assert.equal(raid.spawnOrder('E19N44'), null, 'one out');
    // Killed with life left.
    g.Memory.linkRaid.name = 'lr'; g.Memory.linkRaid.ttl = 900;
    g.Game.creeps = {};
    assert.equal(raid.spawnOrder('E19N44'), null);
    assert.equal(g.Memory.linkRaid.next - g.Game.time, raid.KILLED_DELAY);
    g.Game.time += raid.KILLED_DELAY;
    g.Memory.linkRaid.seen = g.Game.time;   // the observer looks every 100 ticks
    assert.ok(raid.spawnOrder('E19N44'), 'after the delay');
    g.Memory.linkRaid.name = 'lr2'; g.Memory.linkRaid.ttl = 500;
    raid.spawnOrder('E19N44');
    assert.equal(g.Memory.linkRaid.next - g.Game.time, 2 * raid.KILLED_DELAY, 'killed again: twice as long');
    // Expired: no delay.
    g.Game.time += 2 * raid.KILLED_DELAY;
    g.Memory.linkRaid.seen = g.Game.time;
    g.Memory.linkRaid.name = 'lr3'; g.Memory.linkRaid.ttl = 3;
    assert.ok(raid.spawnOrder('E19N44'));
    assert.equal(g.Memory.linkRaid.deaths, 2);
    // A link seen broken resets the count; with both down (or the sighting stale) none is ordered.
    const room = { lookForAt: (t, x, y) => (x === 38 ? [{ id: 'north-link', structureType: 'link', owner: { username: 'Kalgen' }, my: false }] : []),
        find: () => [] };
    g.Game.time++;
    raid.noteLinks(room);
    assert.deepEqual(plain(g.Memory.linkRaid.links), { east: null, north: 'north-link', west: null, south: null });
    assert.equal(g.Memory.linkRaid.deaths, 0);
    g.Memory.linkRaid.links.north = null;
    assert.equal(raid.spawnOrder('E19N44'), null, 'both down');
    g.Memory.linkRaid.links.north = 'north-link';
    g.Game.time += 2000;
    assert.equal(raid.spawnOrder('E19N44'), null, 'not seen for 2,000 ticks');
    // Off switch.
    g.Memory.linkRaid.seen = g.Game.time;
    g.Memory.settings = { linkRaid: false };
    assert.equal(raid.spawnOrder('E19N44'), null);
    assert.equal(raid.observeRequest('E19N44'), undefined);
});

test('the border hop: on with the hits for it, a step back to heal without; over the border it shoots and heals and stays on the edge', () => {
    const { g, raid } = setup();
    g.Game.getObjectById = id => ({ 'east-link': { id: 'east-link', pos: { x: 47, y: 11 } } }[id] || null);
    const sp = raid.spot('east');
    const y = sp.in[1];
    // Waiting a step back in E18N43, full health: onto the border.
    let r = raider(g, 'E18N43', 1, y);
    raid.run(r.creep);
    assert.deepEqual(r.log, ['move:0,' + y]);
    // On the border, full: stays (the game carries it over).
    r = raider(g, 'E18N43', 0, y);
    raid.run(r.creep);
    assert.deepEqual(r.log, []);
    // Back from a volley, hurt: off the border to heal.
    r = raider(g, 'E18N43', 0, y, 3900);
    raid.run(r.creep);
    assert.deepEqual(r.log, ['heal', 'move:1,' + y]);
    // Waiting, still healing: stays.
    r = raider(g, 'E18N43', 1, y, 4600);
    raid.run(r.creep);
    assert.deepEqual(r.log, ['heal']);
    // Over the border in E17N43: heal, shoot the link (range 2), no move.
    r = raider(g, 'E17N43', 49, y);
    const link = id => [{ id, structureType: 'link', owner: { username: 'Kalgen' }, my: false }];
    r.creep.room.lookForAt = (t, x, yy) => (x === 47 && yy === 11 ? link('east-link') : x === 38 && yy === 2 ? link('north-link') : []);
    r.creep.room.find = () => [];
    g.Game.time++;
    raid.run(r.creep);
    assert.deepEqual(r.log.filter(l => !l.startsWith('move') && !l.startsWith('travel')), ['heal', 'shoot:east-link']);
    assert.ok(!r.log.some(l => l.startsWith('move') || l.startsWith('travel')), 'stays on the edge');
    // Elsewhere: travels to the waiting tile, never through E17N43.
    g.Memory.linkRaid.links.east = 'east-link';
    r = raider(g, 'E18N44', 25, 25);
    raid.run(r.creep);
    assert.deepEqual(r.log, ['travel:E18N43@1,' + y + ' avoiding']);
});

test('the north link next, from E17N44; both down: it harasses E18N44, off the border first', () => {
    const { h, g, raid } = setup();
    g.Memory.linkRaid.links = { east: null, north: 'north-link' };
    const sp = raid.spot('north');
    let r = raider(g, 'E18N43', 10, 10);
    raid.run(r.creep);
    assert.deepEqual(r.log, ['travel:E17N44@' + sp.wait[0] + ',48 avoiding']);
    // Both down.
    g.Memory.linkRaid.links = { east: null, north: null };
    const runs = [];
    h.load('creep.harasser').run = c => { runs.push(c.memory.destination); c.memory.priority = 'harasserNearDeath'; };
    g.Game.map.describeExits = room => ({ E18N43: { 7: 'E17N43', 1: 'E18N44' }, E17N44: { 5: 'E17N43' } }[room] || {});
    const steps = [];
    h.load('combat.tactics').stepInward = c => steps.push(c.pos.x + ',' + c.pos.y);
    r = raider(g, 'E18N43', 0, 11);
    raid.run(r.creep);
    assert.deepEqual(steps, ['0,11'], 'on the border into E17N43: off it first');
    assert.deepEqual(runs, []);
    r = raider(g, 'E18N43', 5, 11);
    raid.run(r.creep);
    assert.deepEqual(r.log, ['travel:E18N44@25,25 avoiding'], 'back to E18N44 round E17N43, not by the harasser own travel');
    assert.deepEqual(runs, []);
    r = raider(g, 'E18N44', 5, 11);
    raid.run(r.creep);
    assert.deepEqual(runs, ['E18N44'], 'a harasser for E18N44');
    assert.equal(r.creep.memory.priority, 'linkRaider', 'and stays a link raider, to go back for a rebuilt link');
});

test('kiting never flees into another player\'s tower room, and never stands on its border', () => {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    Object.assign(g, { TERRAIN_MASK_WALL: 1, TERRAIN_MASK_SWAMP: 2 });
    g.Memory.whiteList = [];
    g.Memory.remoteIntel = { E17N43: { o: 'Kalgen', tw: 6, t: 1 }, E18N44: { t: 1 } };
    g.Game.map.describeExits = () => ({ 7: 'E17N43', 1: 'E18N44' });
    g.Game.map.getRoomTerrain = () => ({ get: () => 0 });
    const room = { name: 'E18N43', find: () => [], getTerrain: () => ({ get: () => 0 }) };
    g.Game.rooms = { E18N43: room };
    const k = h.load('combat.tactics').kiteRoom(room);
    assert.ok(!k.grid.exits.has(0 * 50 + 20) && k.grid.walk[0 * 50 + 20] === 0, 'west border (E17N43): no exit, not a tile to stand on');
    assert.ok(k.grid.exits.has(20 * 50 + 0) && k.grid.walk[20 * 50 + 0] === 1, 'north border (E18N44): a way out');
});

test('with a link standing it never chases a guard it beats: it fires on it in passing and keeps going for the link', () => {
    const { h, g, raid } = setup();
    const guard = { id: 'guard', pos: { x: 30, y: 30 } };
    h.load('combat.intel').roomIntel = () => ({ hostiles: [guard], threats: [guard] });
    h.load('creep.harasser').overpowers = () => guard;
    const tactics = h.load('combat.tactics');
    const log = [];
    tactics.fight = () => { log.push('chase'); return true; };
    tactics.act = (c, room, focus) => log.push('fire:' + (focus ? focus.id : '-'));
    tactics.escape = () => { log.push('kite'); return true; };
    const sp = raid.spot('east');
    const r = raider(g, 'E18N44', 25, 25);
    raid.run(r.creep);
    assert.deepEqual(log, ['fire:guard']);
    assert.deepEqual(r.log, ['travel:E18N43@1,' + sp.wait[1] + ' avoiding'], 'on its way to the link');
    // A fight it would lose: it kites.
    h.load('creep.harasser').overpowers = () => null;
    log.length = 0;
    const r2 = raider(g, 'E18N44', 25, 25);
    raid.run(r2.creep);
    assert.deepEqual(log, ['fire:-', 'kite']);
    assert.deepEqual(r2.log, []);
});

test('west and south links too, each from its own border, the way there round E17N43 (keeper rooms allowed)', () => {
    const { g, raid } = setup();
    const west = raid.spot('west'), south = raid.spot('south');
    assert.equal(west.in[0], 0);
    assert.ok(west.in[1] >= 5 && west.in[1] <= 11, JSON.stringify(west));
    assert.deepEqual([west.out[0], west.wait[0]], [49, 48]);
    assert.equal(south.in[1], 49);
    assert.ok(south.in[0] >= 7 && south.in[0] <= 13, JSON.stringify(south));
    assert.deepEqual([south.out[1], south.wait[1]], [0, 1]);
    assert.ok(west.fire < 1100 && south.fire < 1100, 'far from his towers: ' + west.fire + ', ' + south.fire);
    // East and north down: the west next, then the south.
    g.Memory.linkRaid.links = { east: null, north: null, west: 'west-link', south: 'south-link' };
    const opts = [];
    let r = raider(g, 'E17N44', 30, 30);
    r.creep.travelTo = (p, o) => opts.push([p.roomName, p.x, p.y, o.routeCallback('E17N43'), o.routeCallback('E16N44'), o.allowSK]);
    raid.run(r.creep);
    assert.deepEqual(opts, [['E16N43', 48, west.wait[1], Infinity, undefined, true]]);
    g.Memory.linkRaid.links.west = null;
    r = raider(g, 'E16N43', 30, 30);
    raid.run(r.creep);
    assert.deepEqual(r.log, ['travel:E17N42@' + south.wait[0] + ',1 avoiding']);
});

test('no link standing: it holds whichever of E18N44 and E18N43 has his creeps in it; the observer looks at the other', () => {
    const { g, raid } = setup();
    g.Memory.linkRaid.links = { east: null, north: null, west: null, south: null };
    g.FIND_HOSTILE_CREEPS = 'hostiles';
    const kalgen = [{ owner: { username: 'Kalgen' } }];
    g.Game.rooms.E18N44 = { name: 'E18N44', find: () => [] };
    g.Game.rooms.E18N43 = { name: 'E18N43', find: () => kalgen };
    const r = raider(g, 'E18N44', 25, 25);
    r.creep.room = g.Game.rooms.E18N44;
    assert.equal(raid.parkRoom(r.creep), 'E18N43', 'his guard in E18N43: there');
    g.Game.rooms.E18N44 = { name: 'E18N44', find: () => kalgen };
    r.creep.room = g.Game.rooms.E18N44;
    assert.equal(raid.parkRoom(r.creep), 'E18N44', 'his creeps here too: stays');
    g.Game.rooms.E18N44 = { name: 'E18N44', find: () => [] };
    g.Game.rooms.E18N43 = { name: 'E18N43', find: () => [] };
    r.creep.room = g.Game.rooms.E18N44;
    assert.equal(raid.parkRoom(r.creep), 'E18N44', 'none anywhere: where it was holding');
    // Observer: the park room it is not in, when out of sight.
    g.Memory.linkRaid.name = 'lr';
    g.Game.creeps = { lr: r.creep };
    delete g.Game.rooms.E18N43;
    g.Game.time = 120;
    assert.equal(raid.observeRequest('E19N44'), 'E18N43');
    g.Game.time = 200;
    assert.equal(raid.observeRequest('E19N44'), 'E17N43', 'E17N43 every 100 ticks still');
});
