const test = require('node:test');
const assert = require('node:assert/strict');
const { harness, plain } = require('./harness');

const T = (x, y) => x * 50 + y;

// E18S22 (shardSeason): links planned source 20,35, controller 29,33, source 19,34, storage 12,26;
// storage 10,27, controller 28,35.
test('links are built source, controller, then the storage link: the core link comes at RCL6', () => {
    const h = harness();
    const builder = h.load('base.builder');
    const plan = { structures: { link: [T(20, 35), T(29, 33), T(19, 34), T(12, 26)], storage: [T(10, 27)] } };
    const room = { controller: { pos: { x: 28, y: 35 } } };
    assert.deepEqual(plain(builder.linkBuildOrder(plan, room)), [T(20, 35), T(29, 33), T(12, 26), T(19, 34)]);
    assert.deepEqual(plain(plan.structures.link), [T(20, 35), T(29, 33), T(19, 34), T(12, 26)], 'the stored plan is left alone');
    // No storage link in the plan (none within 3 of the storage away from the controller): as planned.
    const noCore = { structures: { link: [T(20, 35), T(29, 33), T(19, 34), T(40, 40)], storage: [T(10, 27)] } };
    assert.deepEqual(plain(builder.linkBuildOrder(noCore, room)), plain(noCore.structures.link));
    // Fewer than four links planned: as planned.
    const three = { structures: { link: [T(20, 35), T(29, 33), T(12, 26)], storage: [T(10, 27)] } };
    assert.deepEqual(plain(builder.linkBuildOrder(three, room)), plain(three.structures.link));
});

function distributorSetup({ storageLink = true, feeding = true, level = 6 } = {}) {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    g.RESOURCE_ENERGY = 'energy';
    const up = { id: 'up', store: { energy: 100, getFreeCapacity: () => 700 } };
    const st = { id: 'st', store: { energy: 0, getFreeCapacity: () => 800 } };
    const links = h.load('system.links');
    links.upgradeLink = () => up;
    links.storageLink = () => (storageLink ? st : null);
    links.feedUpgrade = () => feeding;
    const room = { name: 'A', controller: { level, my: true } };
    return { h, up, st, creep: { room, memory: {} }, d: h.load('creep.distributor') };
}

test('with a storage link the distributor drops upgrader energy into it while it feeds the upgrade link', () => {
    let s = distributorSetup();
    assert.equal(s.d.upgradeDrop(s.creep), s.st, 'into the core link, the link sends it on');
    s = distributorSetup({ feeding: false });
    assert.equal(s.d.upgradeDrop(s.creep), null, 'not feeding: no walk to the controller, the load waits for the spawns');
    s = distributorSetup({ storageLink: false });
    assert.equal(s.d.upgradeDrop(s.creep), s.up, 'no core link yet: walked to the upgrade link as before');
    s = distributorSetup({ level: 8 });
    assert.equal(s.d.upgradeDrop(s.creep), null, 'RCL8: no upgrade runs');
});
