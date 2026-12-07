const test = require('node:test');
const assert = require('node:assert/strict');
const { harness, plain } = require('./harness');

// The controller container of young rooms (room.upgradeContainer): placed by the controller before
// links, fed by the distributor in its downtime, used and kept up by the upgraders, removed once
// the room runs on links. shardSeason E18S22: every upgrade tile round its controller is swamp.

function load() {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    g.Game.time = 1000;
    return { h, g, mod: h.load('room.upgradeContainer') };
}

const posAt = (g, x, y) => ({ x, y, roomName: 'NEW',
    inRangeTo: (p, r) => Math.max(Math.abs((p.pos || p).x - x), Math.abs((p.pos || p).y - y)) <= r,
    getRangeTo: p => Math.max(Math.abs((p.pos || p).x - x), Math.abs((p.pos || p).y - y)),
    findClosestByRange: list => list[0] || null, lookFor: () => [], findInRange: () => [] });

// A room at the given level with a source container (past bootstrap); sites and structures given.
function room(g, { level = 3, structures = [], sites = [], walls = () => false, storage } = {}) {
    const src = { id: 'src', pos: posAt(g, 10, 10) };
    const srcBox = { id: 'srcBox', structureType: g.STRUCTURE_CONTAINER, pos: posAt(g, 11, 10), store: { [g.RESOURCE_ENERGY]: 500 }, hits: 250000, hitsMax: 250000 };
    const made = [];
    const r = {
        name: 'NEW', storage, energyAvailable: 800, energyCapacityAvailable: 800,
        controller: { my: true, level, pos: posAt(g, 28, 35) },
        getTerrain: () => ({ get: (x, y) => (walls(x, y) ? g.TERRAIN_MASK_WALL : 0) }),
        find: type => {
            if (type === g.FIND_STRUCTURES) return [srcBox].concat(structures);
            if (type === g.FIND_CONSTRUCTION_SITES) return sites;
            if (type === g.FIND_SOURCES) return [src];
            if (type === g.FIND_MY_SPAWNS) return [{ pos: posAt(g, 25, 30) }];
            if (type === g.FIND_MY_STRUCTURES) return structures.filter(s => s.my !== false);
            return [];
        },
        createConstructionSite: (x, y, type) => { made.push([x, y, type]); return g.OK; },
    };
    g.Memory.sourceList = { NEW: ['src'] };
    g.Game.getObjectById = id => (id === 'src' ? src : null);
    return { r, made, srcBox };
}

test('pickTile: within 3 of the controller, most upgrade spots, nearest the hub, off taken/planned tiles', () => {
    const { mod } = load();
    const none = new Set();
    // Open ground: the tile toward the hub (up-left) with a full 3x3 of spots.
    const open = mod.pickTile({ x: 28, y: 35 }, { x: 20, y: 30 }, () => false, none, none, none);
    const ox = Math.floor(open / 50), oy = open % 50;
    assert.ok(Math.max(Math.abs(ox - 28), Math.abs(oy - 35)) <= 3, 'in upgrade range');
    assert.ok(Math.max(Math.abs(ox - 28), Math.abs(oy - 35)) >= 1);
    // Only one free tile per side: walls everywhere but column x=26.
    const wall = (x, y) => x !== 26;
    const t = mod.pickTile({ x: 28, y: 35 }, { x: 26, y: 20 }, wall, none, none, none);
    assert.equal(Math.floor(t / 50), 26);
    assert.equal(t % 50, 33, 'nearest the hub of the tiles with 3 spots');
    // Taken and planned tiles are skipped.
    const t2 = mod.pickTile({ x: 28, y: 35 }, { x: 26, y: 20 }, wall, new Set([26 * 50 + 33]), none, new Set([26 * 50 + 34]));
    assert.equal(t2, 26 * 50 + 35);
    // A lone tile with no room round it: none.
    assert.equal(mod.pickTile({ x: 28, y: 35 }, undefined, (x, y) => !(x === 26 && y === 35), none, none, none), undefined);
});

test('run: a site from RCL2 once past bootstrap, kept on its tile; none at RCL1, in a linked room, or with a container already in range', () => {
    let { g, mod } = load();
    let { r, made } = room(g, { level: 3 });
    mod.run(r);
    assert.equal(made.length, 1, 'one site');
    const [x, y, type] = made[0];
    assert.equal(type, g.STRUCTURE_CONTAINER);
    assert.ok(Math.max(Math.abs(x - 28), Math.abs(y - 35)) <= 3);
    assert.equal(g.Memory.upgradeContainer.NEW, x * 50 + y, 'tile kept');

    ({ g, mod } = load());
    ({ r, made } = room(g, { level: 1 }));
    mod.run(r);
    assert.deepEqual(made, [], 'RCL1: none');

    ({ g, mod } = load());
    ({ r, made } = room(g, { level: 4 }));
    g.Memory.RoomsAt5 = ['NEW'];
    mod.run(r);
    assert.deepEqual(made, [], 'linked: none');

    ({ g, mod } = load());
    const near = { id: 'near', structureType: g.STRUCTURE_CONTAINER, pos: posAt(g, 30, 36), store: {} };
    ({ r, made } = room(g, { level: 3, structures: [near] }));
    mod.run(r);
    assert.deepEqual(made, [], 'a source container in upgrade range already serves');
});

test('remove: the container goes with its tile once linked (system.rooms.clearSourceContainers)', () => {
    const { g, mod } = load();
    let destroyed = 0;
    const box = { id: 'box', structureType: g.STRUCTURE_CONTAINER, pos: posAt(g, 26, 33), store: {}, destroy: () => { destroyed++; return g.OK; } };
    const { r } = room(g, { level: 5, structures: [box], storage: { id: 'st', store: { [g.RESOURCE_ENERGY]: 1000 } } });
    g.Memory.upgradeContainer = { NEW: 26 * 50 + 33 };
    g.Memory.RoomsAt5 = ['NEW'];
    assert.equal(mod.container(r), null, 'linked: not for the creeps any more');
    assert.equal(mod.remove(r), true);
    assert.equal(destroyed, 1);
    assert.equal(g.Memory.upgradeContainer.NEW, undefined);
});

// An upgrader by the controller container, empty or loaded.
function upgrader(g, r, { used = 0, priority = 'upgrader', at = [27, 33] } = {}) {
    const log = [];
    const pos = posAt(g, at[0], at[1]);
    const creep = { name: priority, room: r, memory: { priority, homeRoom: 'NEW', deathWarn: 0 }, ticksToLive: 1000,
        carry: { energy: used }, carryCapacity: 200, getActiveBodyparts: () => 2,
        store: { [g.RESOURCE_ENERGY]: used, energy: used, getUsedCapacity: () => used, getFreeCapacity: () => 200 - used },
        pos, withdraw: t => { log.push(['withdraw', t.id]); return pos.inRangeTo(t, 1) ? g.OK : g.ERR_NOT_IN_RANGE; },
        pickup: t => { log.push(['pickup', t.id]); return g.OK; },
        build: t => { log.push(['build', t.id]); return g.OK; }, repair: t => { log.push(['repair', t.id]); return g.OK; },
        upgradeController: () => { log.push(['upgrade']); return g.OK; },
        travelTo: (t, o) => { log.push(['travel', t.id, o && o.range]); return g.OK; }, say: () => {}, signController: () => g.OK };
    r.controller.sign = { username: 'Montblanc' };
    return { creep, log };
}

test('upgraders take from the controller container first, even while the spawner holds energy', () => {
    const { h, g, mod } = load();
    const box = { id: 'box', structureType: g.STRUCTURE_CONTAINER, pos: posAt(g, 26, 33), store: { [g.RESOURCE_ENERGY]: 400, getFreeCapacity: () => 1600 }, hits: 250000, hitsMax: 250000 };
    const { r } = room(g, { structures: [box] });
    g.Memory.upgradeContainer = { NEW: 26 * 50 + 33 };
    h.load('spawn.BuildCreeps').holdEnergy('NEW');
    const { creep, log } = upgrader(g, r);
    h.load('creep.workV2').run(creep, 25);
    assert.deepEqual(log, [['withdraw', 'box']], 'from the controller container');
    assert.equal(creep.memory.tookFrom, 'box');

    // Nearly empty: the usual sources (none here, and held anyway).
    box.store[g.RESOURCE_ENERGY] = 20;
    g.Game.time++;
    const other = upgrader(g, r);
    h.load('creep.workV2').run(other.creep, 25);
    assert.deepEqual(other.log, []);
    assert.equal(mod.find(r), box);
});

test('workers with sites to build skip the controller container; with none they use it', () => {
    const { h, g } = load();
    const box = { id: 'box', structureType: g.STRUCTURE_CONTAINER, pos: posAt(g, 26, 33), store: { [g.RESOURCE_ENERGY]: 400 }, hits: 250000, hitsMax: 250000 };
    const site = { id: 'site', structureType: g.STRUCTURE_EXTENSION, pos: posAt(g, 20, 20), progress: 0, progressTotal: 3000 };
    let { r } = room(g, { structures: [box], sites: [site] });
    g.Memory.upgradeContainer = { NEW: 26 * 50 + 33 };
    let w = upgrader(g, r, { priority: 'builder' });
    h.load('creep.workV2').run(w.creep, 25);
    assert.ok(!w.log.some(e => e[1] === 'box'), 'sites waiting: not from the controller container');

    g.Game.time++;
    ({ r } = room(g, { structures: [box], sites: [] }));
    w = upgrader(g, r, { priority: 'builder' });
    h.load('creep.workV2').run(w.creep, 25);
    assert.deepEqual(w.log[0], ['withdraw', 'box']);
});

test('upgrading creeps build the container site and repair it below 80% before upgrading', () => {
    const { h, g } = load();
    const site = { id: 'csite', structureType: g.STRUCTURE_CONTAINER, pos: posAt(g, 26, 33), progress: 0, progressTotal: 5000 };
    let { r } = room(g, { sites: [site] });
    g.Memory.upgradeContainer = { NEW: 26 * 50 + 33 };
    let u = upgrader(g, r, { used: 100 });
    h.load('creep.workV2').run(u.creep, 25);
    assert.deepEqual(u.log, [['build', 'csite']]);

    g.Game.time++;
    const box = { id: 'box', structureType: g.STRUCTURE_CONTAINER, pos: posAt(g, 26, 33), store: { [g.RESOURCE_ENERGY]: 0 }, hits: 150000, hitsMax: 250000 };
    ({ r } = room(g, { structures: [box] }));
    u = upgrader(g, r, { used: 100 });
    h.load('creep.workV2').run(u.creep, 25);
    assert.deepEqual(u.log, [['repair', 'box']], 'below 80%: repaired');

    g.Game.time++;
    box.hits = 240000;
    ({ r } = room(g, { structures: [box] }));
    u = upgrader(g, r, { used: 100 });
    h.load('creep.workV2').run(u.creep, 25);
    assert.deepEqual(u.log, [['upgrade']], 'in good repair: it upgrades');
});

test('the controller container is not offered to distributors, repairers or workers through findEnergy', () => {
    const { h, g } = load();
    const box = { id: 'box', structureType: g.STRUCTURE_CONTAINER, pos: posAt(g, 26, 33), store: { [g.RESOURCE_ENERGY]: 2000 } };
    const { r, srcBox } = room(g, { structures: [box] });
    g.Memory.upgradeContainer = { NEW: 26 * 50 + 33 };
    const d = { room: r, memory: { priority: 'distributor' }, pos: posAt(g, 26, 34), store: { getFreeCapacity: () => 200 } };
    d.pos.findClosestByRange = list => list[0] || null;
    assert.equal(h.load('creep.workV2').findEnergy(d, 100), srcBox);
});

test('young distributor: with the spawn and extensions full it tops the controller container up (busy, not idle)', () => {
    const run = ({ energyAvailable = 800, towerFree = 0, boxFree = 1500, storage, upFull = null, used = 600 } = {}) => {
        const { h, g } = load();
        const box = { id: 'box', structureType: g.STRUCTURE_CONTAINER, pos: posAt(g, 26, 33),
            store: { [g.RESOURCE_ENERGY]: 2000 - boxFree, getFreeCapacity: () => boxFree }, hits: 250000, hitsMax: 250000 };
        const tower = { id: 'tw', structureType: g.STRUCTURE_TOWER, pos: posAt(g, 24, 30), energy: 1000 - towerFree, energyCapacity: 1000,
            store: { getFreeCapacity: () => towerFree } };
        const { r, srcBox } = room(g, { structures: [box, tower], storage });
        r.energyAvailable = energyAvailable;
        g.Memory.upgradeContainer = { NEW: 26 * 50 + 33 };
        const sent = [];
        const creep = { name: 'd', room: r, memory: { priority: 'distributor', homeRoom: 'NEW', deathWarn: 0, upFull }, ticksToLive: 1000,
            carry: { energy: used }, carryCapacity: 600, store: { getUsedCapacity: () => used, getFreeCapacity: () => 600 - used, energy: used },
            pos: Object.assign(posAt(g, 25, 31), { findClosestByPath: () => null, findClosestByRange: l => (Array.isArray(l) ? l[0] || null : null) }),
            withdraw: t => { sent.push('take:' + t.id); return g.OK; },
            transfer: t => { sent.push(t.id); return g.ERR_NOT_IN_RANGE; }, travelTo: () => g.OK };
        h.load('creep.workV2').run(creep, 25);
        return { sent, creep, srcBox };
    };
    const r = run();
    assert.deepEqual(r.sent, ['box']);
    assert.equal(r.creep.memory.upHaul, 1000);
    // The next tick: the haul counts as work (creep.distributor.trackIdle).
    const { h, g } = load();
    const loaded = { room: { name: 'NEW', energyAvailable: 800, energyCapacityAvailable: 800 }, memory: { upHaul: g.Game.time - 1 },
        store: { getUsedCapacity: () => 300 } };
    h.load('creep.distributor').trackIdle(loaded);
    assert.ok(loaded.memory.idle < 1, 'hauling counts as busy');
    loaded.memory.upHaul = g.Game.time - 5;
    loaded.memory.idle = 0.5;
    h.load('creep.distributor').trackIdle(loaded);
    assert.ok(loaded.memory.idle > 0.5, 'waiting loaded again: idle');
    assert.deepEqual(run({ energyAvailable: 300 }).sent, [], 'extensions short: not to the container (nothing in reach here)');
    assert.ok(!run({ towerFree: 500 }).sent.includes('box'), 'a tower short: the tower first (the fill code)');
    assert.deepEqual(run({ boxFree: 50 }).sent, [], 'container full enough: waits');
    // A room with a storage (RCL4 before links; E18S22): it hauls too, and a tower short is the supplier's.
    const st = { id: 'st', structureType: 'storage', pos: { x: 10, y: 27 }, store: { energy: 50000 } };
    assert.deepEqual(run({ storage: st, towerFree: 500 }).sent, ['box'], 'with a storage: hauls, the supplier feeds the towers');
    // A partial load is topped off first, once per trip.
    const top = run({ upFull: null, used: 300 });
    assert.deepEqual(top.sent, ['take:srcBox'], 'tops off from a source container first');
    assert.equal(top.creep.memory.upFull, true);
    assert.deepEqual(run({ upFull: null, used: 600 }).sent, ['box'], 'already full: straight there');
    assert.equal(run().creep.memory.upFull, true, 'set off: the trip is committed');
    // Committed: a spawn emptying the extensions meanwhile does not turn it round.
    assert.deepEqual(run({ upFull: true, used: 300, energyAvailable: 300 }).sent, ['box'], 'committed: delivers first');
    assert.deepEqual(run({ upFull: true, used: 300, energyAvailable: 300, boxFree: 0 }).sent, [], 'container full: back to the extensions');
});

test('young distributors grow to 16 CARRY/MOVE pairs for the container hauls', () => {
    const { h } = load();
    const b = h.load('spawn.BuildCreeps');
    const carry = e => plain(b.getDistributorConfig(e, 5, 2)).filter(p => p === 'carry' || p === 'CARRY').length;
    assert.equal(carry(1300), 13);
    assert.equal(carry(2300), 16);
});

test('upgraders round the controller container make way for a distributor bringing a load', () => {
    const setup = ({ freeTile = false, hauling = true, at = [30, 30] } = {}) => {
        const { h, g } = load();
        const box = { id: 'box', structureType: g.STRUCTURE_CONTAINER, pos: posAt(g, 26, 33), store: { [g.RESOURCE_ENERGY]: 0 }, hits: 250000, hitsMax: 250000 };
        const { r } = room(g, { structures: [box] });
        g.Memory.upgradeContainer = { NEW: 26 * 50 + 33 };
        const creeps = [];
        const moves = {};
        const mk = (name, x, y, memory) => {
            const c = { name, my: true, room: r, memory, fatigue: 0, pos: Object.assign(posAt(g, x, y), { getDirectionTo: (tx, ty) => tx + ',' + ty }),
                store: { getUsedCapacity: () => 300 }, move: d => { moves[name] = d; return g.OK; } };
            creeps.push(c);
            return c;
        };
        // Names sort so that 27,32 (nearest the distributor at 30,30, with 27,33) is 'a'.
        const ring = [[27, 32], [27, 33], [27, 34], [26, 34], [25, 34], [25, 33], [25, 32], [26, 32], [26, 33]];
        ring.forEach(([x, y], i) => { if (!(freeTile === true ? i === 2 : freeTile === i)) mk(String.fromCharCode(97 + i), x, y, { priority: 'upgrader', onPoint: true }); });
        mk('d', at[0], at[1], { priority: 'distributor', upHaul: hauling ? g.Game.time : g.Game.time - 10 });
        const orig = r.find;
        r.find = type => (type === g.FIND_MY_CREEPS ? creeps : orig(type));
        r.lookForAt = (look, x, y) => creeps.filter(c => c.pos.x === x && c.pos.y === y);
        const work = h.load('creep.workV2');
        const yielded = creeps.filter(c => c.memory.priority === 'upgrader').filter(c => work.yieldUpgradeTile(c)).map(c => c.name);
        return { yielded, moves };
    };
    const r = setup();
    assert.deepEqual(r.yielded, ['a'], 'one of them: the nearest the distributor');
    assert.equal(r.moves.a, '28,32', 'to a free tile still in range 3 of the controller');
    assert.deepEqual(setup({ freeTile: true }).yielded, [], 'a free tile beside the container: nobody moves');
    assert.deepEqual(setup({ freeTile: 8 }).yielded, [], 'the container tile itself free: nobody moves');
    assert.deepEqual(setup({ hauling: false }).yielded, [], 'no haul under way');
    assert.deepEqual(setup({ at: [40, 20] }).yielded, [], 'distributor still far off');
});

test('an upgrader on its way to another source keeps to it when the controller container fills meanwhile', () => {
    const { h, g } = load();
    const box = { id: 'box', structureType: g.STRUCTURE_CONTAINER, pos: posAt(g, 26, 33), store: { [g.RESOURCE_ENERGY]: 400 }, hits: 250000, hitsMax: 250000 };
    const { r, srcBox } = room(g, { structures: [box] });
    g.Memory.upgradeContainer = { NEW: 26 * 50 + 33 };
    g.Game.getObjectById = id => ({ srcBox, box })[id] || null;
    const run = (energyThere, priority = 'upgrader') => {
        srcBox.store[g.RESOURCE_ENERGY] = energyThere;
        g.Game.time++;
        const u = upgrader(g, r, { priority });
        u.creep.memory.storageTarget = 'srcBox';
        h.load('creep.workV2').run(u.creep, 25);
        return u;
    };
    const kept = run(500);
    assert.deepEqual(kept.log[0], ['withdraw', 'srcBox'], 'keeps to the source it set off for');
    assert.equal(kept.creep.memory.storageTarget, 'srcBox');
    const gone = run(20);
    assert.deepEqual(gone.log[0], ['withdraw', 'box'], 'that source running short: the controller container');
    assert.equal(gone.creep.memory.storageTarget, undefined);
    assert.deepEqual(run(500, 'builder').log[0], ['withdraw', 'srcBox'], 'a worker with nothing to build too');
});
