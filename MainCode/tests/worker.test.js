const test = require('node:test');
const assert = require('node:assert/strict');
const { harness } = require('./harness');

// A worker (the 'builder' role, creep.workV2) in a room before links.
function setup({ carry = 0, ticksToDowngrade = 20000, sites = [], piles = [], containers = [] } = {}) {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    g.RESOURCE_ENERGY = 'energy';
    g.CONTROLLER_DOWNGRADE = { 3: 20000 };
    const range = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
    const at = (x, y) => ({ x, y, roomName: 'R' });
    const controller = { id: 'ctrl', my: true, level: 3, ticksToDowngrade, pos: at(30, 30), sign: { username: 'Montblanc' } };
    const room = { name: 'R', controller, energyAvailable: 300, energyCapacityAvailable: 800,
        find: type => (type === g.FIND_CONSTRUCTION_SITES ? sites : type === g.FIND_DROPPED_RESOURCES ? piles :
            type === g.FIND_STRUCTURES ? containers : []) };
    const calls = [];
    const pos = Object.assign(at(10, 10), {
        getRangeTo: o => range(at(10, 10), o.pos || o), lookFor: () => [], isNearTo: o => range(at(10, 10), o.pos || o) <= 1,
        findClosestByRange: (list, opts) => {
            if (!Array.isArray(list)) list = room.find(list).filter(opts && opts.filter ? opts.filter : () => true);
            return list.slice().sort((a, b) => range(at(10, 10), a.pos) - range(at(10, 10), b.pos))[0] || null;
        },
    });
    const creep = { name: 'w', room, pos, carryCapacity: 200, carry: { energy: carry },
        store: { energy: carry, getFreeCapacity: () => 200 - carry },
        memory: { priority: 'builder', homeRoom: 'R' },
        upgradeController: () => { calls.push('upgrade'); return g.ERR_NOT_IN_RANGE; },
        build: t => { calls.push('build:' + t.id); return g.OK; }, repair: () => g.ERR_INVALID_TARGET,
        pickup: t => { calls.push('pickup:' + t.id); return g.OK; },
        withdraw: t => { calls.push('withdraw:' + t.id); return g.OK; },
        travelTo: () => { calls.push('travel'); return g.OK; }, say: () => {} };
    g.Game.getObjectById = () => null;
    return { h, g, creep, calls, run: () => h.load('creep.workV2').run(creep, 25) };
}

test('a worker upgrades first when the downgrade timer runs low, else builds, else upgrades', () => {
    const site = { id: 'site', pos: { x: 12, y: 10 } };
    let s = setup({ carry: 100, ticksToDowngrade: 3000, sites: [site] });
    s.run();
    assert.equal(s.calls[0], 'upgrade', 'timer at 3,000 (under 30% of 20,000): the controller first');
    s = setup({ carry: 100, sites: [site] });
    s.run();
    assert.ok(s.calls.includes('build:site'), 'a site: build it');
    s = setup({ carry: 100 });
    s.run();
    assert.ok(s.calls.includes('upgrade'), 'nothing to build: upgrade');
});

test('an empty worker takes dropped energy first when it is as close as a container', () => {
    const pile = { id: 'pile', resourceType: 'energy', amount: 3000, pos: { x: 14, y: 10 } };
    const s0 = setup();
    const container = { id: 'box', structureType: s0.g.STRUCTURE_CONTAINER, store: { energy: 1500 }, pos: { x: 12, y: 10 } };
    const s = setup({ piles: [pile], containers: [container] });
    s.run();
    assert.ok(s.calls.includes('pickup:pile'), JSON.stringify(s.calls));
    const far = setup({ piles: [Object.assign({}, pile, { pos: { x: 40, y: 40 } })], containers: [container] });
    far.run();
    assert.ok(far.calls.includes('withdraw:box'), 'a pile far off: the container ' + JSON.stringify(far.calls));
});

test('a worker goes only to working range (3) and is parked while it works there; not once it walks off', () => {
    const site = { id: 'site', progressTotal: 3000, pos: { x: 12, y: 10 } };
    const s = setup({ carry: 100, sites: [site] });
    const ranges = [];
    s.creep.travelTo = (t, o) => { ranges.push(o && o.range); return s.g.OK; };
    s.creep.build = () => s.g.OK;
    s.run();
    assert.equal(s.creep.memory.onPoint, true, 'built this tick: parked');
    const far = setup({ carry: 100, sites: [site] });
    far.creep.travelTo = (t, o) => { ranges.push(o && o.range); return far.g.OK; };
    far.creep.build = () => far.g.ERR_NOT_IN_RANGE;
    far.creep.memory.onPoint = true;
    far.run();
    assert.equal(far.creep.memory.onPoint, undefined, 'on its way: not parked');
    assert.equal(ranges[ranges.length - 1], 3, 'to the site only as far as range 3');
});

// shardX E27N39: a container on the Supply tile, the storage, a spawn and towers on every tile round it.
// Two builders kept walking at it (the closest store) and jammed the way in front of the storage.
test('an empty worker passes over energy nobody can stand beside, saved or new', () => {
    const s0 = setup();
    const g = s0.g;
    const boxed = { id: 'boxed', structureType: g.STRUCTURE_CONTAINER, store: { energy: 2000 }, pos: { x: 11, y: 11 } };
    const open = { id: 'open', structureType: g.STRUCTURE_CONTAINER, store: { energy: 2000 }, pos: { x: 15, y: 15 } };
    const round = [];
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        if (dx || dy) round.push({ structureType: g.STRUCTURE_TOWER, pos: { x: 11 + dx, y: 11 + dy } });
    }
    for (const role of ['builder', 'upgrader']) {
        let s = setup({ containers: [boxed, open].concat(round) });
        s.creep.memory.priority = role;
        s.run();
        assert.ok(s.calls.includes('withdraw:open') && !s.calls.includes('withdraw:boxed'), role + ': ' + JSON.stringify(s.calls));
        // Already set on it: it picks again.
        s = setup({ containers: [boxed, open].concat(round) });
        s.creep.memory.priority = role;
        s.creep.memory.storageTarget = 'boxed';
        s.g.Game.getObjectById = id => (id === 'boxed' ? boxed : null);
        s.run();
        assert.ok(s.calls.includes('withdraw:open') && !s.calls.includes('withdraw:boxed'), role + ' (saved): ' + JSON.stringify(s.calls));
    }
    // One tile beside it free: it is used again.
    const s = setup({ containers: [boxed, open].concat(round.slice(1)) });
    s.run();
    assert.ok(s.calls.includes('withdraw:boxed'), JSON.stringify(s.calls));
});

// shardSeason W24N8: workers and the upgrader stood 2-3 tiles from the storage, empty, with 105k in
// it. Working range (3) applied to every structure they walked to, the storage included.
test('an empty worker or upgrader walks right up to the storage, not to working range', () => {
    for (const role of ['builder', 'upgrader']) {
        const s = setup();
        s.creep.memory.priority = role;
        const storage = { id: 'storage', structureType: s.g.STRUCTURE_STORAGE, store: { energy: 105000 }, pos: { x: 12, y: 12 } };
        s.creep.room.storage = storage;
        const ranges = [];
        s.creep.withdraw = () => s.g.ERR_NOT_IN_RANGE;
        s.creep.travelTo = (t, o = {}) => { ranges.push(o.range); return s.g.OK; };
        s.run();
        assert.deepEqual(ranges, [1], role + ': ' + JSON.stringify(ranges));
    }
});

// shardSeason W24N8: small harvesters at a source with no container were swapped off their tile,
// walked a few energy home to the storage, and the source container was never rebuilt.
test('a harvester is parked at its source; a few energy carried does not send it home', () => {
    const source = { id: 'src', pos: { x: 11, y: 10, findInRange: () => [] } };
    const harvest = (inRange, carry, full) => {
        const s = setup({ carry });
        s.creep.memory = { priority: 'harvester', homeRoom: 'R', sourceLocation: 'src' };
        s.creep.store.getFreeCapacity = () => (full ? 0 : 40);
        s.creep.room.storage = { id: 'storage', structureType: s.g.STRUCTURE_STORAGE, pos: { x: 20, y: 20 } };
        s.creep.pos.inRangeTo = (o, r) => inRange && r >= 1;
        s.g.Game.getObjectById = id => (id === 'src' ? source : null);
        const moves = [];
        s.creep.harvest = () => (inRange ? s.g.OK : s.g.ERR_NOT_IN_RANGE);
        s.creep.transfer = () => s.g.ERR_NOT_IN_RANGE;
        s.creep.travelTo = t => { moves.push(t.id); return s.g.OK; };
        s.run();
        return { memory: s.creep.memory, moves };
    };
    let r = harvest(true, 6, false);
    assert.equal(r.memory.onPoint, true, 'parked while harvesting');
    assert.deepEqual(r.moves, []);
    r = harvest(false, 6, false);
    assert.ok(!r.memory.onPoint);
    assert.deepEqual(r.moves, ['src'], 'pushed off with 6 energy: back to the source, not the storage');
    r = harvest(false, 50, true);
    assert.deepEqual(r.moves, ['src', 'storage'], 'full and away: delivers');
});


test('a harvester standing on a storage site steps to another tile beside its source, so the storage can be built (E27N39)', () => {
    const source = { id: 'src', pos: { x: 11, y: 10, findInRange: () => [] } };
    const s = setup({ carry: 0 });
    s.g.RoomPosition = function (x, y, roomName) { return { x, y, roomName }; };
    s.creep.memory = { priority: 'harvester', homeRoom: 'R', sourceLocation: 'src', storageUnit: 'gone', onContainer: true };
    s.creep.getActiveBodyparts = () => 1;
    s.creep.pos.inRangeTo = () => true;
    s.creep.transfer = () => s.g.ERR_NOT_IN_RANGE;
    s.creep.room.getTerrain = () => ({ get: (x, y) => (x === 12 ? 1 : 0) });
    const site = { id: 'storageSite', structureType: s.g.STRUCTURE_STORAGE, pos: { x: 10, y: 10 } };
    s.creep.pos.lookFor = type => (type === s.g.LOOK_CONSTRUCTION_SITES ? [site] : []);
    s.g.Game.getObjectById = id => (id === 'src' ? source : null);
    const moves = [];
    s.creep.travelTo = (t, o) => { moves.push([t.x, t.y, o && o.range]); return s.g.OK; };
    s.creep.harvest = () => s.g.OK;
    s.run();
    assert.equal(moves.length, 1);
    const [x, y, range] = moves[0];
    assert.equal(range, 0);
    assert.ok(Math.max(Math.abs(x - 11), Math.abs(y - 10)) === 1 && !(x === 10 && y === 10) && x !== 12, 'beside the source, off the site: ' + x + ',' + y);
    assert.equal(s.creep.memory.storageUnit, undefined, 'its old container is gone');
    // A road site underfoot is no reason to move.
    site.structureType = s.g.STRUCTURE_ROAD;
    moves.length = 0;
    s.run();
    assert.deepEqual(moves, []);
});
