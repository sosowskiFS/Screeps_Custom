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
    const freed = [];
    const remote = h.load('system.remoteMining');
    remote.recordIntel = r => freed.push('intel:' + r.name);
    remote.replanNear = name => freed.push('replan:' + name);
    remote.isDisabled = () => false;
    return { h, g, room, hostiles, freed, harass: h.load('system.harass') };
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
    intel.focusTarget = () => null;   // never takes these guards on (overpowers: no focus)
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


test('a room the planner contests is harassed by that home; a contest it stops confirming expires; seen free it is planned again', () => {
    const { g, room, freed, harass } = setup();
    g.Game.time = 10000;
    harass.contest('R2', 'H', 'rival', 9000);
    assert.deepEqual(plain(g.Memory.remoteLost.R2), { h: 'H', n: 0, c: 1, p: 10000, by: 'rival', res: 1, t: 9000 });
    harass.contest('R2', 'X', 'rival', 9000);
    assert.equal(g.Memory.remoteLost.R2.h, 'H', 'another home does not take a fresh contest over');
    const order = harass.spawnOrder('H');
    assert.equal(order.kind, 'harasser');
    assert.equal(order.room, 'R2');
    // Seen still reserved: kept (and the harasser's sighting counts as seen).
    harass.observe(room('R2'));
    assert.equal(g.Memory.remoteLost.R2.t, g.Game.time);
    // Seen free: forgotten, its intel recorded and the homes around replan at once.
    const free = room('R2'); free.controller = {};
    harass.observe(free);
    assert.equal(g.Memory.remoteLost.R2, undefined);
    assert.deepEqual(freed, ['intel:R2', 'replan:R2']);
    // Not confirmed by the planner for CONTEST_TTL: dropped, and another home may contest it then.
    harass.contest('R3', 'H', 'rival', g.Game.time);
    g.Game.time += harass.CONTEST_TTL;
    assert.equal(harass.spawnOrder('H'), null, 'stale: no harasser');
    harass.contest('R3', 'X', 'rival', g.Game.time);
    assert.equal(g.Memory.remoteLost.R3.h, 'X');
    g.Game.time += harass.CONTEST_TTL;
    harass.expire();
    assert.equal(g.Memory.remoteLost.R3, undefined);
});

test('a reserver goes to wear their reservation off only with our harasser there, nothing of theirs fighting or reserving, and a reservation it can finish', () => {
    const { g, hostiles, harass } = setup();
    g.FIND_HOSTILE_CREEPS = 'hostiles';
    harass.contest('R2', 'H', 'rival', g.Game.time);
    const reservation = { username: 'rival', ticksToEnd: 3000 };
    g.Game.rooms.R2 = { name: 'R2', controller: { reservation }, find: () => hostiles };
    const harasser = { memory: { priority: 'harasser', destination: 'R2' }, room: { name: 'R1' } };
    g.Game.creeps = { hz: harasser };
    const kind = () => { const o = harass.spawnOrder('H'); return o ? o.kind : null; };
    assert.equal(kind(), null, 'harasser still on its way: nothing (one already out)');
    harasser.room = { name: 'R2' };
    const order = harass.spawnOrder('H');
    assert.equal(order.kind, 'reserver');
    assert.deepEqual(plain(order.memory), { priority: 'farClaimer', destination: 'R2', homeRoom: 'H', deathWarn: 80, contest: 1 });
    assert.deepEqual(plain(order.body).filter(p => p === 'claim').length, 8, '8 CLAIM: 9 ticks off their reservation a tick');
    // Too much reservation left for one reserver: wait for their harassed reservation to run down.
    reservation.ticksToEnd = 4000;
    assert.equal(kind(), null);
    reservation.ticksToEnd = 3000;
    // Their reserver or a guard in sight: the harasser deals with it first.
    hostiles.push({ owner: { username: 'rival' }, body: [{ type: 'claim', hits: 100 }] });
    assert.equal(kind(), null);
    hostiles[0].body[0].hits = 0;
    assert.equal(kind(), 'reserver', 'its CLAIM parts shot off: no reserver of theirs');
    // Whitelisted reservation: never.
    g.Memory.whiteList = ['rival'];
    assert.equal(kind(), null);
    g.Memory.whiteList = [];
    // Ordered: none again for the gap, nor while ours is out.
    harass.spawned('R2', 'reserver');
    assert.equal(kind(), null);
    g.Game.time += harass.RESERVER_GAP;
    g.Game.creeps.res = { memory: { priority: 'farClaimer', destination: 'R2' }, room: { name: 'H' } };
    assert.equal(kind(), null, 'one on its way');
    delete g.Game.creeps.res;
    assert.equal(kind(), 'reserver');
    assert.equal(g.Memory.remoteLost.R2.n, 0, 'the reserver order does not hold the next harasser back');
});

test('an armed creep it clearly beats through its healing is chased down and fought, not kited; a fight it would not win, or more of them just over the border, still sends it off', () => {
    const { h, g } = setup();
    const tactics = h.load('combat.tactics');
    const log = [];
    tactics.fight = () => { log.push('fight'); return true; };
    tactics.escape = () => { log.push('kite'); return true; };
    tactics.act = () => {};
    tactics.incomingDamage = () => 10;
    let across = [];
    tactics.threatsAround = () => across;
    const intel = h.load('combat.intel');
    const part = (type, n) => Array.from({ length: n }, () => ({ type, hits: 100 }));
    // Kalgen's guardian in shardX E18N44: 1 RANGED_ATTACK, 1 HEAL, 2 MOVE.
    const guardian = { id: 'g', owner: { username: 'Kalgen' }, hits: 400, hitsMax: 400, body: [...part('move', 2), ...part('ranged_attack', 1), ...part('heal', 1)],
        pos: { x: 20, y: 20, roomName: 'R1' } };
    const ours = { id: 'hz', name: 'hz', hits: 800, hitsMax: 800, body: [...part('ranged_attack', 3), ...part('move', 4), ...part('heal', 1)] };
    const room = { name: 'R1' };
    const us = intel.assess(ours), them = intel.assess(guardian);
    const view = list => {
        const sum = side => side.reduce((t, c) => { const s = intel.assess(c); return { dps: t.dps + s.dps, heal: t.heal + s.heal, ehp: t.ehp + s.ehp }; }, { dps: 0, heal: 0, ehp: 0 });
        const u = sum([ours]), t = sum(list);
        return { room: 'R1', hostiles: list, threats: list, friends: [ours], us: u, them: t, verdict: intel.verdictFor(u, t) };
    };
    let current = view([guardian]);
    intel.roomIntel = () => current;
    intel.focusTarget = () => current.threats[0];
    intel.killTime = () => 5;
    assert.ok(us.dps === 30 && them.dps === 10 && them.heal === 12);
    const creep = Object.assign(ours, { room, ticksToLive: 1000, memory: { priority: 'harasser', destination: 'R1', deathWarn: 30 },
        pos: { x: 25, y: 25, roomName: 'R1', inRangeTo: () => false } });
    const harasser = h.load('creep.harasser');
    harasser.run(creep);
    assert.deepEqual(log, ['fight'], 'outguns it 3 to 1 against 1 HEAL: chases and fights');
    // Three of them: no longer a clear win.
    log.length = 0;
    const more = [1, 2, 3].map(i => Object.assign({}, guardian, { id: 'g' + i }));
    current = view(more);
    harasser.run(creep);
    assert.deepEqual(log, ['kite']);
    // One here, two more just across the border close by: kited as well.
    log.length = 0;
    current = view([guardian]);
    across = [1, 2].map(i => ({ t: Object.assign({}, guardian, { id: 'x' + i, pos: { x: 20, y: 48, roomName: 'R0' } }), x: 20, y: 28 - 49 + 49 }));
    harasser.run(creep);
    assert.deepEqual(log, ['kite']);
    // Far from them across the border: only the one here counts.
    log.length = 0;
    across.forEach(v => { v.y = -20; });
    harasser.run(creep);
    assert.deepEqual(log, ['fight']);
    // Badly hurt: it kites, whoever would win.
    log.length = 0;
    creep.hits = 200;
    harasser.run(creep);
    assert.deepEqual(log, ['kite']);
});

test('harassers beaten there again and again come less often, but never stop: every 4,500 ticks at most', () => {
    const { g, harass } = setup();
    harass.contest('R2', 'H', 'rival', g.Game.time);
    const gapAfter = strikes => {
        g.Memory.remoteStatus = strikes ? { R2: { strikes, last: g.Game.time, until: g.Game.time + 99999 } } : {};
        harass.spawned('R2', 'harasser');
        return g.Memory.remoteLost.R2.n - g.Game.time;
    };
    assert.deepEqual([0, 1, 2, 3, 4, 12].map(gapAfter), [1500, 1500, 3000, 4500, 4500, 4500]);
    // Struck out (disabled for 99,999 ticks): the next harasser still comes once the gap is over.
    g.Game.creeps = {};
    assert.equal(harass.spawnOrder('H'), null);
    g.Game.time += 4500;
    assert.equal(harass.spawnOrder('H').kind, 'harasser');
});

test('a fighter it took on is finished off even with its weapons shot off, not left for the miner while it heals them back', () => {
    const { h, g } = setup();
    const tactics = h.load('combat.tactics');
    const log = [];
    tactics.fight = (c, opts) => { log.push('fight:' + (opts && opts.focus ? opts.focus.id : '-')); return true; };
    let armedNear = true;
    tactics.escape = () => { if (armedNear) log.push('kite'); return armedNear; };
    tactics.noteHop = () => {};
    tactics.hopWait = () => false;
    tactics.safeApproach = (c, t) => { log.push('prey:' + t.id); return true; };
    tactics.act = () => {};
    tactics.incomingDamage = () => 0;
    tactics.threatsAround = () => [];
    const intel = h.load('combat.intel');
    const part = (type, n, hits = 100) => Array.from({ length: n }, () => ({ type, hits }));
    const guardian = { id: 'g', owner: { username: 'Kalgen' }, hits: 400, hitsMax: 400, body: [...part('move', 2), ...part('ranged_attack', 1), ...part('heal', 1)],
        pos: { x: 20, y: 20, roomName: 'R1' } };
    const miner = { id: 'm', owner: { username: 'Kalgen' }, hits: 1600, hitsMax: 1600, body: [...part('work', 10), ...part('carry', 1), ...part('move', 5)],
        pos: { x: 18, y: 33, roomName: 'R1' } };
    const ours = { id: 'hz', name: 'hz', hits: 800, hitsMax: 800, body: [...part('ranged_attack', 3), ...part('move', 4), ...part('heal', 1)] };
    g.Game.getObjectById = id => ({ g: guardian, m: miner }[id] || null);
    const view = () => {
        const tick = {};
        const stats = c => intel.verdictFor ? (() => { let dps = 0, heal = 0, ehp = 0; for (const p of c.body) { if (p.hits <= 0) continue; ehp += p.hits;
            if (p.type === 'ranged_attack') dps += 10; if (p.type === 'heal') heal += 12; } return { dps, heal, ehp, combat: dps > 0 || heal > 0 }; })() : tick;
        intel.assess = stats;
        const threats = [guardian].filter(c => stats(c).combat);
        const sum = list => list.reduce((t, c) => { const s = stats(c); return { dps: t.dps + s.dps, heal: t.heal + s.heal, ehp: t.ehp + s.ehp }; }, { dps: 0, heal: 0, ehp: 0 });
        const u = sum([ours]), t = sum(threats);
        return { room: 'R1', hostiles: [guardian, miner], threats, friends: [ours], us: u, them: t, verdict: threats.length ? intel.verdictFor(u, t) : 'win' };
    };
    intel.roomIntel = () => view();
    intel.focusTarget = () => guardian;
    intel.killTime = () => 5;
    const creep = Object.assign(ours, { room: { name: 'R1' }, ticksToLive: 1000, memory: { priority: 'harasser', destination: 'R1', deathWarn: 30 },
        pos: { x: 25, y: 25, roomName: 'R1', inRangeTo: () => false, getRangeTo: () => 5 } });
    const harasser = h.load('creep.harasser');
    harasser.run(creep);
    assert.deepEqual(log, ['fight:g']);
    assert.equal(creep.memory.duel, 'g');
    // Its RANGED_ATTACK shot off, only its HEAL left: still the one it runs down, not the miner.
    log.length = 0;
    guardian.body[2].hits = 0;
    harasser.run(creep);
    assert.deepEqual(log, ['fight:g']);
    // Everything but its MOVE gone: still finished off.
    log.length = 0;
    guardian.body[3].hits = 0;
    harasser.run(creep);
    assert.deepEqual(log, ['fight:g']);
    // Dead: back to the miner.
    log.length = 0;
    g.Game.getObjectById = id => (id === 'm' ? miner : null);
    guardian.body = [];
    armedNear = false;
    intel.roomIntel = () => ({ room: 'R1', hostiles: [miner], threats: [], friends: [ours], us: { dps: 30, heal: 12, ehp: 800 }, them: { dps: 0, heal: 0, ehp: 0 }, verdict: 'win' });
    intel.assess = () => ({ dps: 0, heal: 0, ehp: 1600 });
    harasser.run(creep);
    assert.deepEqual(log, ['prey:m']);
    assert.equal(creep.memory.duel, undefined);
});

test('after a border hop it waits longer when it cannot see the room it left, and heals up before going back in', () => {
    const { h, g } = setup();
    const tactics = h.load('combat.tactics');
    h.load('combat.intel').assess = c => ({ heal: c.heals ? 12 : 0, dps: 0 });
    g.Game.map.findRoute = () => ({});
    const creep = { name: 'hz', heals: true, hits: 800, hitsMax: 800, room: { name: 'R0' }, memory: { hop: { r: 'R1', x: 49, y: 12, t: g.Game.time } },
        pos: { x: 45, y: 12 } };
    const waits = () => tactics.hopWait(creep);
    g.Game.time += tactics.HOP_WAIT;
    assert.equal(waits(), true, 'blind: still waiting after the short wait');
    g.Game.time += tactics.HOP_BLIND - tactics.HOP_WAIT;
    creep.hits = 600;
    assert.equal(waits(), true, 'hurt, and it heals itself: mends first');
    creep.hits = 760;
    assert.equal(waits(), false, 'healed (95%) and the blind wait over: back in');
    // A creep that cannot heal does not wait on its hits.
    creep.memory.hop = { r: 'R1', x: 49, y: 12, t: g.Game.time - tactics.HOP_BLIND };
    Object.assign(creep, { heals: false, hits: 100 });
    assert.equal(waits(), false);
});

test('blind after a hop it backs off from where it came in before waiting; with sight of the room it left it does not', () => {
    const { h, g } = setup();
    const tactics = h.load('combat.tactics');
    h.load('combat.intel').assess = () => ({ heal: 0, dps: 0 });
    g.Game.map.findRoute = () => ({});
    const searches = [];
    g.PathFinder = {
        CostMatrix: function () { this.set = () => {}; },
        search: (from, goals, opts) => { searches.push({ goals, opts }); return { path: [{ x: from.x + 1, y: from.y }] }; },
    };
    g.RoomPosition = function (x, y, roomName) { Object.assign(this, { x, y, roomName }); };
    const moves = [];
    // Fled west out of R1 (crossed at 0,12): it came into R0 at 49,12, and stands 2 inside.
    const creep = { name: 'hz', hits: 800, hitsMax: 800, body: [], room: { name: 'R0' }, memory: { hop: { r: 'R1', x: 0, y: 12, t: g.Game.time } },
        pos: { x: 47, y: 12, getDirectionTo: () => 7 }, move: d => moves.push(d) };
    assert.deepEqual(plain(tactics.hopArrival(creep.memory.hop)), { x: 49, y: 12 });
    assert.equal(tactics.hopWait(creep), true);
    assert.deepEqual(moves, [7], 'steps away from the crossing');
    assert.equal(searches[0].opts.flee, true);
    assert.equal(searches[0].goals[0].range, tactics.BLIND_GAP);
    assert.deepEqual([searches[0].goals[0].pos.x, searches[0].goals[0].pos.y], [49, 12]);
    // BLIND_GAP away: it only waits.
    creep.pos.x = 49 - tactics.BLIND_GAP;
    moves.length = 0;
    assert.equal(tactics.hopWait(creep), true);
    assert.deepEqual(moves, [], 'far enough: holds there');
    // It can see R1 (nothing armed by the crossing): no back-off, and back in after the short wait.
    creep.pos.x = 47;
    h.load('combat.intel').roomIntel = () => ({ threats: [] });
    g.Game.rooms.R1 = { name: 'R1', find: () => [] };
    g.Game.time += tactics.HOP_WAIT;
    assert.equal(tactics.hopWait(creep), false);
    assert.deepEqual(moves, []);
});

test('E19N44 harassers beat two of Kalgen\'s 5 RANGED_ATTACK + 5 HEAL guards; other homes keep the cheap body', () => {
    const { g, harass } = setup();
    const strong = plain(harass.body(12900, 'E19N44'));
    const count = t => strong.filter(p => p === t).length;
    assert.deepEqual([count('ranged_attack'), count('heal'), count('move'), strong.length], [15, 10, 25, 50]);
    assert.equal(strong[49], 'heal', 'HEAL last');
    const intel = require('./harness').harness().load('combat.intel');
    const us = { dps: 150, heal: 120, ehp: 5000 }, two = { dps: 100, heal: 120, ehp: 4000 };
    assert.equal(intel.verdictFor(us, two), 'win');
    assert.equal(plain(harass.body(12900, 'H')).length, 8, 'another home: 3 RANGED_ATTACK + HEAL');
    assert.equal(plain(harass.body(5000, 'E19N44')).length, 8, 'E19N44 short of 6,000: the usual body');
    harass.contest('R2', 'E19N44', 'Kalgen', g.Game.time);
    g.Game.rooms.E19N44 = { name: 'E19N44', controller: { my: true }, energyCapacityAvailable: 12900 };
    assert.equal(harass.spawnOrder('E19N44').body.length, 50);
});

test('a struck contested room still gets its reserver once held (by a harasser or the parked link raider); taken, its strikes go', () => {
    const { g, hostiles, freed, harass } = setup();
    g.FIND_HOSTILE_CREEPS = 'hostiles';
    harass.contest('R2', 'H', 'Kalgen', g.Game.time);
    g.Memory.remoteStatus = { R2: { strikes: 10, last: g.Game.time, until: g.Game.time + 40000 } };
    const remote = require('./harness');
    const reservation = { username: 'Kalgen', ticksToEnd: 1100 };
    g.Game.rooms.R2 = { name: 'R2', controller: { reservation }, find: () => hostiles };
    g.Game.creeps = { lr: { memory: { priority: 'linkRaider', destination: 'E18N44' }, room: { name: 'R2' } } };
    const order = harass.spawnOrder('H');
    assert.equal(order.kind, 'reserver', 'struck, held by the link raider: a reserver');
    assert.equal(order.memory.contest, 1, 'goes whatever the back-off');
    // Ours now: forgotten, and its strikes with it.
    const ours = { name: 'R2', controller: { reservation: { username: 'Montblanc' } }, find: () => [] };
    harass.observe(ours);
    assert.equal(g.Memory.remoteLost.R2, undefined);
    assert.equal(g.Memory.remoteStatus.R2, undefined);
    assert.deepEqual(freed, ['intel:R2', 'replan:R2']);
});

test('a home with the strong body keeps a harasser on each contested room, and answers their creeps at once', () => {
    const { g, hostiles, harass } = setup();
    g.FIND_HOSTILE_CREEPS = 'hostiles';
    g.Game.rooms.E19N44 = { name: 'E19N44', controller: { my: true }, energyCapacityAvailable: 12900 };
    harass.contest('R2', 'E19N44', 'Kalgen', g.Game.time);
    g.Memory.remoteStatus = { R2: { strikes: 10, last: g.Game.time, until: g.Game.time + 40000 } };
    harass.spawned('R2', 'harasser');
    assert.equal(g.Memory.remoteLost.R2.n - g.Game.time, harass.HARASS_GAP, 'no stretching for strikes');
    g.Game.creeps = {};
    assert.equal(harass.spawnOrder('E19N44'), null, 'within the gap, nothing of theirs seen');
    g.Game.rooms.R2 = { name: 'R2', controller: {}, find: () => hostiles };
    hostiles.push({ owner: { username: 'Kalgen' }, body: [{ type: 'ranged_attack', hits: 100 }] });
    assert.equal(harass.spawnOrder('E19N44').kind, 'harasser', 'their guard there and none of ours: at once');
    g.Game.creeps = { lr: { memory: { priority: 'linkRaider', destination: 'R2' }, room: { name: 'R2' } } };
    assert.equal(harass.spawnOrder('E19N44'), null, 'the link raider holding it counts');
    // Another home: strikes still stretch it.
    harass.contest('R3', 'H', 'rival', g.Game.time);
    g.Memory.remoteStatus.R3 = { strikes: 10 };
    harass.spawned('R3', 'harasser');
    assert.equal(g.Memory.remoteLost.R3.n - g.Game.time, 3 * harass.HARASS_GAP);
});

test('shardX sends no harassers for now, whatever the record; a setting resumes them, and those out carry on', () => {
    const { g, harass } = setup();
    harass.contest('R2', 'H', 'rival', g.Game.time);
    assert.equal(harass.spawnOrder('H').kind, 'harasser');
    g.Game.shard = { name: 'shardX' };
    assert.equal(harass.spawnOrder('H'), null);
    assert.equal(harass.stopped(), false, 'nobody is sent home');
    g.Memory.settings = { harassers: true };
    assert.equal(harass.spawnOrder('H').kind, 'harasser');
});

test('a decoy of ours held by their armed guard gets guards sized to beat it, gap or not, until it is clear', () => {
    const { h, g, harass } = setup();
    g.FIND_HOSTILE_CREEPS = 'hostiles';
    g.Game.shard.name = 'shardX';
    g.Memory.settings = { harassers: true };       // paused there otherwise (PAUSED)
    g.Memory.bait = { rooms: { D: { t: 'E19N44' } } };
    g.Memory.remotePlan = {};
    g.Game.map.getRoomLinearDistance = (a, b) => (a === 'E19N44' && b === 'D' ? 1 : 5);
    g.Game.rooms.E19N44 = { name: 'E19N44', controller: { my: true }, storage: {}, energyCapacityAvailable: 12900 };
    const part = (type, n) => Array.from({ length: n }, () => ({ type, hits: 100 }));
    // Kalgen's guard: 5 RANGED_ATTACK, 5 HEAL, 10 MOVE.
    let hostiles = [{ owner: { username: 'Kalgen' }, hits: 2000, hitsMax: 2000, body: [...part('move', 10), ...part('ranged_attack', 5), ...part('heal', 5)] }];
    const decoy = { name: 'D', controller: { my: true }, find: () => hostiles };
    h.load('spawn.BuildFarCreeps').guardPlanFor = th => ({ body: ['guard-for-' + th.d + '/' + th.h], count: 1 });
    harass.observe(decoy);
    const entry = g.Memory.remoteLost.D;
    assert.deepEqual([entry.h, entry.by, entry.decoy, entry.th.d, entry.th.h], ['E19N44', 'Kalgen', 1, 50, 60]);
    g.Game.creeps = {};
    const order = harass.spawnOrder('E19N44');
    assert.equal(order.kind, 'guard');
    assert.deepEqual(order.body, ['guard-for-50/60'], 'sized to their force');
    assert.equal(order.memory.destination, 'D');
    g.Game.creeps = { gd: { memory: { priority: 'harasser', destination: 'D' }, room: { name: 'E19N44' } } };
    assert.equal(harass.spawnOrder('E19N44'), null, 'enough on the way');
    // Nothing affordable wins: none sent.
    g.Game.creeps = {};
    h.load('spawn.BuildFarCreeps').guardPlanFor = () => null;
    assert.equal(harass.spawnOrder('E19N44'), null);
    // Gone: forgotten, strikes too.
    g.Memory.remoteStatus = { D: { strikes: 10 } };
    hostiles = [];
    harass.observe(decoy);
    assert.equal(g.Memory.remoteLost.D, undefined);
    assert.equal(g.Memory.remoteStatus.D, undefined);
    // A room of ours that is no decoy: nothing.
    g.Memory.bait.rooms = {};
    hostiles = [{ owner: { username: 'Kalgen' }, body: part('ranged_attack', 1) }];
    harass.observe(decoy);
    assert.equal(g.Memory.remoteLost.D, undefined);
});

test('standing orders: a home keeps one cheap harasser on each of its ordered rooms (as shardSeason had for Shylo132)', () => {
    const { g, harass } = setup();
    g.Game.shard = { name: 'shardT' };
    harass.ORDERS.shardT = { E16S23: ['E18S22'], E15S23: ['E18S22'], E15S22: ['E18S22'], E15S19: ['E15S21'] };
    g.Memory.remotePlan = {};
    g.Game.rooms.E18S22 = { name: 'E18S22', controller: { my: true }, energyCapacityAvailable: 2300 };
    g.Game.rooms.E15S21 = { name: 'E15S21', controller: { my: true }, energyCapacityAvailable: 1800 };
    assert.deepEqual(plain(harass.orderedRooms('E18S22')), ['E16S23', 'E15S23', 'E15S22']);
    assert.deepEqual(plain(harass.orderedRooms('E15S21')), ['E15S19']);
    const first = harass.spawnOrder('E18S22');
    assert.equal(first.room, 'E16S23');
    assert.equal(first.memory.destination, 'E16S23');
    assert.deepEqual(plain(first.body).sort(), ['heal', 'move', 'move', 'move', 'move', 'ranged_attack', 'ranged_attack', 'ranged_attack'], 'the usual 900-energy body');
    harass.spawned('E16S23', 'harasser');
    g.Game.creeps = { a: { memory: { priority: 'harasser', destination: 'E16S23' } } };
    assert.equal(harass.spawnOrder('E18S22').room, 'E15S23');
    harass.spawned('E15S23', 'harasser');
    g.Game.creeps.b = { memory: { priority: 'harasser', destination: 'E15S23' } };
    assert.equal(harass.spawnOrder('E18S22').room, 'E15S22');
    harass.spawned('E15S22', 'harasser');
    g.Game.creeps.c = { memory: { priority: 'harasser', destination: 'E15S22' } };
    assert.equal(harass.spawnOrder('E18S22'), null, 'one out per room');
    assert.equal(harass.spawnOrder('E15S21').room, 'E15S19', 'E15S21: its one room');
    harass.spawned('E15S19', 'harasser');
    assert.equal(harass.spawnOrder('E15S21'), null, 'none again before the gap');
    g.Game.creeps = {};
    g.Game.time += harass.HARASS_GAP;
    assert.equal(harass.spawnOrder('E18S22').room, 'E16S23');
    // E15S23 is also E15S21's contested remote: under E18S22's order, E15S21 leaves it alone.
    g.Memory.remoteLost = { E15S23: { h: 'E15S21', n: 0, c: 1, p: g.Game.time, by: 'Shylo132', res: 1, t: g.Game.time } };
    g.Memory.harassOrders.E15S19 = g.Game.time + 100;
    assert.equal(harass.spawnOrder('E15S21'), null, 'not E15S23: E18S22 harasses it');
    assert.equal(harass.spawnOrder('H'), null, 'other homes: no orders');
    g.Game.shard = { name: 'shard2' };
    assert.deepEqual(plain(harass.orderedRooms('E18S22')), [], 'other shards: none');
    delete harass.ORDERS.shardT;
});

test('shardSeason harassing is called off: nothing ordered, and the harassers out go home to be recycled', () => {
    const { h, g, harass } = setup();
    g.Game.shard = { name: 'shardSeason' };
    assert.equal(harass.stopped(), true);
    assert.deepEqual(plain(harass.orderedRooms('E18S22')), []);
    g.Game.rooms.E18S22 = { name: 'E18S22', controller: { my: true }, energyCapacityAvailable: 2300 };
    harass.contest('E15S23', 'E18S22', 'Shylo132', g.Game.time);
    assert.equal(harass.spawnOrder('E18S22'), null, 'not even for a contested remote');
    g.Game.shard = { name: 'shard2' };
    assert.equal(harass.stopped(), false);
    assert.ok(harass.spawnOrder('E18S22'), 'elsewhere as before');
    // A harasser still out on shardSeason is recalled.
    g.Game.shard = { name: 'shardSeason' };
    const harasser = h.load('creep.harasser');
    const memory = { priority: 'harasser', destination: 'E15S23', homeRoom: 'E18S22', deathWarn: 24 };
    const creep = { name: 'hz', ticksToLive: 900, room: { name: 'E17S23' }, memory, body: [], pos: {}, hits: 800, hitsMax: 800,
        travelTo: () => {}, getActiveBodyparts: () => 0 };
    h.load('combat.tactics').fight = () => false;
    g.RoomPosition = function (x, y, roomName) { Object.assign(this, { x, y, roomName }); };
    harasser.run(creep);
    assert.equal(memory.abandon, 1);
});
