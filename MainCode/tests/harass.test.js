const test = require('node:test');
const assert = require('node:assert/strict');
const { harness, plain } = require('./harness');

// Home H mines R1 (a plan node); R2 is nobody's remote.
function setup() {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    g.BODYPART_COST = { attack: 80, ranged_attack: 150, move: 50, heal: 250, claim: 600 };
    Object.assign(g, { ATTACK: 'attack', RANGED_ATTACK: 'ranged_attack', MOVE: 'move', HEAL: 'heal', CLAIM: 'claim', WORK: 'work', CARRY: 'carry' });
    g.Memory.whiteList = [];
    g.Memory.remotePlan = { H: { list: [{ r: 'R1', id: 's1' }] } };
    g.Game.rooms.H = { name: 'H', controller: { my: true }, energyCapacityAvailable: 5600 };
    const hostiles = [];
    const room = name => ({ name, controller: { reservation: { username: 'rival', ticksToEnd: 4000 } }, find: () => hostiles });
    h.load('spawn.essentials').ok = () => true;
    h.load('system.reachability').reachable = () => true;
    return { h, g, room, hostiles, harass: h.load('system.harass') };
}

test('a remote of ours another player reserves is recorded lost, for the home that mined it; others are not', () => {
    const { g, room, harass } = setup();
    harass.observe(room('R1'));
    assert.deepEqual(plain(g.Memory.remoteLost.R1), { h: 'H', n: 0, by: 'rival', t: g.Game.time, res: 1 });
    harass.observe(room('R2'));
    assert.equal(g.Memory.remoteLost.R2, undefined, 'never ours to mine: left alone');
    // Seen free of them: forgotten. Claimed outright: forgotten too (towers, not a remote).
    const free = room('R1'); free.controller = {};
    harass.observe(free);
    assert.equal(g.Memory.remoteLost.R1, undefined);
    harass.observe(room('R1'));
    const claimed = room('R1'); claimed.controller = { owner: { username: 'rival' }, my: false };
    harass.observe(claimed);
    assert.equal(g.Memory.remoteLost.R1, undefined);
});

test('one harasser at a time for each lost room, the next only after the gap; ranged, no CLAIM (it would halve its life)', () => {
    const { g, room, harass } = setup();
    harass.observe(room('R1'));
    const order = harass.spawnOrder('H');
    assert.equal(order.room, 'R1');
    assert.deepEqual(plain(order.body).sort(), ['heal', 'move', 'move', 'move', 'move', 'ranged_attack', 'ranged_attack', 'ranged_attack']);
    assert.ok(!order.body.includes('claim') && !order.body.includes('attack'), 'reserved or not: no CLAIM, no melee');
    assert.equal(order.body[order.body.length - 1], 'heal', 'HEAL last: the last part damage takes out');
    assert.equal(harass.spawnOrder('X'), null, 'another home: nothing');
    harass.spawned('R1');
    g.Game.creeps = { h1: { memory: { priority: 'harasser', destination: 'R1' } } };
    assert.equal(harass.spawnOrder('H'), null, 'one out already');
    g.Game.creeps = {};
    assert.equal(harass.spawnOrder('H'), null, 'and none again before the gap');
    g.Game.time += harass.HARASS_GAP;
    assert.ok(harass.spawnOrder('H'));
    assert.deepEqual(plain(harass.body(500)).sort(), ['move', 'move', 'ranged_attack', 'ranged_attack'], 'a poor room: the small one');
});

test('no harassers while the CPU governor sheds them', () => {
    const { h, room, harass } = setup();
    harass.observe(room('R1'));
    h.load('runtime.cpuGovernor').allows = feature => feature !== 'harasser';
    assert.equal(harass.spawnOrder('H'), null);
});


test('the harasser shoots what is in reach every tick, kites what could hit it, and closes on prey to range 2', () => {
    const { h, g } = setup();
    const tactics = h.load('combat.tactics');
    let threatened = false;
    const log = [];
    tactics.escape = () => { if (threatened) log.push('kite'); return threatened; };
    tactics.routeAround = () => {};
    tactics.safeApproach = (c, t, r) => { if (c.pos.getRangeTo(t.pos || t) <= r) return false; c.travelTo(t, { range: r }); return true; };
    tactics.act = (creep, room, focus) => log.push('shoot:' + (focus ? focus.id : '-'));
    const intel = h.load('combat.intel');
    let hostiles = [];
    intel.roomIntel = () => ({ hostiles, threats: hostiles });
    intel.assess = c => ({ dps: c.armed ? 100 : 0 });
    const at = (x, y) => ({ x, y });
    const range = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
    const creep = { name: 'hz', room: { name: 'R1', controller: { pos: at(30, 30) } }, ticksToLive: 1000, hits: 100, hitsMax: 100,
        memory: { priority: 'harasser', destination: 'R1', deathWarn: 30 },
        pos: Object.assign(at(25, 25), { inRangeTo(o, r) { return range(this, o.pos) <= r; }, getRangeTo(o) { return range(this, o.pos || o); },
            findClosestByRange: list => list[0] }),
        travelTo: (t, o) => { log.push('move:' + (t.id || 'ctl') + '@' + o.range); return g.OK; } };
    const harasser = h.load('creep.harasser');
    // Their reserver 5 off: nothing in reach to shoot; it closes to range 2.
    hostiles = [{ id: 'res', body: [{ type: 'claim', hits: 100 }], pos: at(30, 25) }];
    harasser.run(creep);
    assert.deepEqual(log, ['shoot:-', 'move:res@2']);
    // In reach (3 off): shot. Already within 2 after this tick's step: no move needed then.
    log.length = 0;
    hostiles[0].pos = at(27, 25);
    harasser.run(creep);
    assert.deepEqual(log, ['shoot:res']);
    // A guard comes in reach: it still fires, and kites.
    log.length = 0;
    hostiles.push({ id: 'guard', armed: true, body: [{ type: 'ranged_attack', hits: 100 }], pos: at(26, 26) });
    threatened = true;
    harasser.run(creep);
    assert.deepEqual(log, ['shoot:res', 'kite']);
    // Only guards there, none close: it closes to range 3 of the nearest, to bring it into its fire.
    log.length = 0;
    threatened = false;
    hostiles = [{ id: 'guard', armed: true, body: [{ type: 'ranged_attack', hits: 100 }], pos: at(35, 25) }];
    harasser.run(creep);
    assert.deepEqual(log, ['shoot:-', 'move:guard@3']);
});


test('passing an enemy that is not its target, it still hits it (the real combat.act, melee and ranged bodies)', () => {
    const { h, g } = setup();
    const tactics = h.load('combat.tactics');
    tactics.escape = () => false;
    tactics.routeAround = () => {};
    tactics.safeApproach = (c, t, r) => { if (c.pos.getRangeTo(t.pos || t) <= r) return false; c.travelTo(t, { range: r }); return true; };
    const intel = h.load('combat.intel');
    const at = (x, y) => ({ x, y, lookFor: () => [] });
    const range = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
    const part = (type, extra) => Object.assign({ type, hits: 100 }, extra);
    const reserver = { id: 'res', owner: { username: 'rival' }, hits: 600, hitsMax: 600, body: [part('claim'), part('move')], pos: at(40, 25) };
    const scout = { id: 'scout', owner: { username: 'rival' }, hits: 50, hitsMax: 50, body: [part('move')], pos: at(26, 25) };
    const hostiles = [reserver, scout];
    const realRoomIntel = intel.roomIntel;
    intel.roomIntel = () => ({ hostiles, threats: [], friends: [], them: {}, us: {} });
    const make = type => {
        const calls = [];
        const creep = { id: 'hz-' + type, name: 'hz-' + type, room: { name: 'R1' }, ticksToLive: 1000, hits: 1000, hitsMax: 1000,
            memory: { priority: 'harasser', destination: 'R1', deathWarn: 30 },
            body: [part(type), part(type), part('move'), part('move')],
            pos: Object.assign(at(25, 25), { inRangeTo(o, r) { return range(this, o.pos) <= r; }, getRangeTo(o) { return range(this, o.pos || o); },
                isNearTo(o) { return range(this, o.pos || o) <= 1; }, findInRange: () => [], findClosestByRange: l => l[0], lookFor: () => [] }),
            attack: t => { calls.push('attack:' + t.id); return g.OK; }, rangedAttack: t => { calls.push('ranged:' + t.id); return g.OK; },
            rangedMassAttack: () => { calls.push('mass'); return g.OK; }, heal: () => g.OK, rangedHeal: () => g.OK,
            travelTo: t => { calls.push('move:' + t.id); return g.OK; } };
        return { creep, calls };
    };
    const harasser = h.load('creep.harasser');
    const melee = make('attack');
    harasser.run(melee.creep);
    assert.ok(melee.calls.includes('attack:scout'), 'struck the scout beside it: ' + JSON.stringify(melee.calls));
    assert.ok(melee.calls.includes('move:res'), 'while still chasing the reserver');
    const ranged = make('ranged_attack');
    harasser.run(ranged.creep);
    assert.ok(ranged.calls.some(c => c === 'ranged:scout' || c === 'mass'), 'shot the scout in reach: ' + JSON.stringify(ranged.calls));
    intel.roomIntel = realRoomIntel;
});


test('after fleeing over a border it steps off the edge and waits, and only goes back once its chasers are away from the crossing', () => {
    const { h, g } = setup();
    g.TERRAIN_MASK_WALL = 1;
    g.Game.map.getRoomTerrain = () => ({ get: () => 0 });
    const tactics = h.load('combat.tactics');
    let fleeing = true;
    tactics.escape = () => fleeing;
    tactics.routeAround = () => {};
    tactics.act = () => {};
    const intel = h.load('combat.intel');
    let guards = [];
    intel.roomIntel = room => (room.name === 'R1' ? { hostiles: guards, threats: guards } : { hostiles: [], threats: [] });
    intel.assess = () => ({ dps: 100 });
    const log = [];
    const creep = { name: 'hz', room: { name: 'R1' }, ticksToLive: 1000, hits: 100, hitsMax: 100,
        memory: { priority: 'harasser', destination: 'R1', deathWarn: 30 },
        pos: { x: 1, y: 25, getDirectionTo: (x, y) => 'toward ' + x + ',' + y, inRangeTo: () => false },
        move: d => log.push('move ' + d), travelTo: t => log.push('travel ' + t.roomName) };
    g.RoomPosition = function (x, y, roomName) { return { x, y, roomName }; };
    const harasser = h.load('creep.harasser');
    harasser.run(creep);                                   // flees onto R1's west edge
    // Next tick: over the border, on R0's east edge.
    fleeing = false;
    g.Game.time++;
    creep.room = { name: 'R0' };
    creep.pos = Object.assign(creep.pos, { x: 49, y: 25 });
    harasser.run(creep);
    assert.deepEqual(log, ['move toward 48,25'], 'off the edge at once (the game would put it back)');
    // It waits: no way back for HOP_WAIT ticks.
    creep.pos.x = 48;
    for (let i = 1; i < harasser.HOP_WAIT; i++) { g.Game.time++; log.length = 0; harasser.run(creep); assert.deepEqual(log, [], 'waiting'); }
    // In sight: a guard by the crossing (R1 1,25). It keeps waiting.
    g.Game.rooms.R1 = { name: 'R1' };
    guards = [{ pos: { x: 3, y: 24 } }];
    g.Game.time++; log.length = 0;
    harasser.run(creep);
    assert.deepEqual(log, [], 'its chaser is still at the crossing');
    // The guard has gone off: back in.
    guards = [{ pos: { x: 30, y: 10 } }];
    g.Game.time++; log.length = 0;
    harasser.run(creep);
    assert.deepEqual(log, ['travel R1']);
    assert.equal(creep.memory.hop, undefined);
});
