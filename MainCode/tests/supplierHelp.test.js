const test = require('node:test');
const assert = require('node:assert/strict');
const { harness } = require('./harness');

// Up to RCL6 the supplier also fills spawns and extensions (creep.supplier.fillSinks); under attack it
// keeps to its tile and the towers. Before, it stood on its tile feeding one tower most of its life.

function setup({ level = 4, attacked = false, energyAvailable = 800, claimed, atTile = true, used = 300, towerNeed = [] } = {}) {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    g.Memory.roomsUnderAttack = attacked ? ['R'] : [];
    g.Memory.towerNeedEnergy = { R: towerNeed };
    const flagPos = { x: 15, y: 38, roomName: 'R', lookFor: () => [] };
    g.Game.flags = { RSupply: { pos: flagPos } };
    const sink = (id, type, x, y, free) => ({ id, structureType: type, pos: { x, y }, store: { getFreeCapacity: () => free } });
    const near = sink('near', g.STRUCTURE_EXTENSION, 17, 38, 50);
    const far = sink('far', g.STRUCTURE_EXTENSION, 25, 30, 50);
    const full = sink('full', g.STRUCTURE_EXTENSION, 16, 38, 0);
    const structures = [near, far, full];
    g.Game.getObjectById = id => structures.find(s => s.id === id) || null;
    const others = claimed ? [{ memory: { priority: 'distributor', structureTarget: claimed } }] : [];
    const room = { name: 'R', storage: { id: 'st' }, controller: { my: true, level }, energyAvailable, energyCapacityAvailable: 1300,
        lookForAt: () => [], getTerrain: () => ({ get: () => 0 }),
        find: type => (type === g.FIND_MY_STRUCTURES || type === g.FIND_STRUCTURES ? structures : type === g.FIND_MY_CREEPS ? others : []) };
    const went = [], gave = [];
    const dist = p => Math.max(Math.abs(p.x - 15), Math.abs(p.y - 38));
    const creep = { name: 's', room, memory: { priority: 'supplier', spot: '15,38', atSpot: atTile, spawns: [], spawnsAt: g.Game.time, deathWarn: 0 }, ticksToLive: 1000,
        carry: { energy: used }, store: { getFreeCapacity: () => 400 - used, getUsedCapacity: () => used },
        pos: { x: atTile ? 15 : 20, y: atTile ? 38 : 30, lookFor: () => [], isNearTo: () => false,
            findClosestByRange: list => list.slice().sort((a, b) => dist(a.pos) - dist(b.pos))[0] || null },
        travelTo: t => { went.push(t.id || (t.pos === flagPos ? 'tile' : '?')); return g.OK; },
        transfer: t => { gave.push(t.id); return g.ERR_NOT_IN_RANGE; } };
    h.load('creep.supplier').run(creep);
    return { creep, went, gave };
}

test('RCL6 and under: with the towers fed it fills the nearest spawn or extension another creep is not taking energy to', () => {
    const r = setup();
    assert.deepEqual(r.gave, ['near']);
    assert.deepEqual(r.went, ['near']);
    assert.equal(r.creep.memory.fillTarget, 'near');
    assert.deepEqual(setup({ claimed: 'near' }).gave, ['far'], 'the distributor is taking energy to that one');
    assert.deepEqual(setup({ level: 6 }).gave, ['near'], 'RCL6 still helps');
});

test('nothing to fill, RCL7+, or under attack: back to its Supply tile, towers only', () => {
    const full = setup({ energyAvailable: 1300, atTile: false });
    assert.deepEqual(full.gave, []);
    assert.deepEqual(full.went, ['tile'], 'spawn and extensions full: back to the tile');
    const big = setup({ level: 7, atTile: false });
    assert.deepEqual(big.gave, [], 'RCL7: the distributors fill them');
    assert.deepEqual(big.went, ['tile']);
    const attacked = setup({ attacked: true, atTile: false });
    assert.deepEqual(attacked.gave, [], 'under attack: no extensions');
    assert.deepEqual(attacked.went, ['tile'], 'under attack: back to its tile');
    assert.deepEqual(setup({ attacked: true }).went, [], 'on its tile under attack: stays');
});

test('a tower needing energy still comes first', () => {
    const h = setup({ towerNeed: ['near'] });   // any id the run resolves: the tower branch takes it
    assert.deepEqual(h.gave, ['near']);
    assert.equal(h.creep.memory.fillTarget, undefined, 'not the extension fill');
});

// shard2 E12N15 under attack: a tower two tiles from the Supply tile stood empty. Its supplier, walled in on the
// tile, searched a path to it every tick, and a full distributor waited right beside it.
test('a supplier walled in on its tile goes nowhere; the tower it cannot reach is the distributor\'s', () => {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    g.Memory.roomsUnderAttack = ['R'];
    g.Memory.towerNeedEnergy = { R: ['core', 'stray'] };
    g.Game.flags = { RSupply: { pos: { x: 15, y: 38, roomName: 'R', lookFor: () => [] } } };
    const tower = (id, x, free) => ({ id, pos: { x, y: 38 }, store: { getFreeCapacity: () => free } });
    const towers = { core: tower('core', 16, 800), stray: tower('stray', 17, 1000) };
    g.Game.getObjectById = id => towers[id] || null;
    let open = false;
    const room = { name: 'R', energyAvailable: 1300, energyCapacityAvailable: 1300, controller: { my: true, level: 8 },
        getTerrain: () => ({ get: () => (open ? 0 : g.TERRAIN_MASK_WALL) }), lookForAt: () => [], find: () => [] };
    const supplier = h.load('creep.supplier');
    assert.equal(supplier.strayTower(room), towers.stray);
    towers.stray.store.getFreeCapacity = () => 200;
    assert.equal(supplier.strayTower(room), null, 'nearly full: not worth the trip');
    g.Memory.towerNeedEnergy.R = ['stray'];
    const went = [];
    const creep = { name: 's', room, memory: { priority: 'supplier', spot: '15,38', atSpot: true, deathWarn: 0 }, ticksToLive: 1000, carry: { energy: 250 },
        store: { getFreeCapacity: () => 0 }, pos: { x: 15, y: 38, lookFor: () => [], isNearTo: () => false }, travelTo: t => went.push(t.id), transfer: () => g.ERR_NOT_IN_RANGE };
    supplier.run(creep);
    assert.deepEqual(went, [], 'walled in');
    open = true;
    g.Game.time += 60;
    supplier.run(creep);
    assert.deepEqual(went, ['stray'], 'open ground: it walks there as before');
});
