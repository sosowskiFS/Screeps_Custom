const test = require('node:test');
const assert = require('node:assert/strict');
const { harness } = require('./harness');

function base() {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    g.RESOURCE_ENERGY = 'energy';
    return { h, g };
}
const near = (x, y) => ({ x, y, inRangeTo: (o, r) => Math.max(Math.abs((o.pos || o).x - x), Math.abs((o.pos || o).y - y)) <= r,
    isNearTo: o => Math.max(Math.abs((o.pos || o).x - x), Math.abs((o.pos || o).y - y)) <= 1 });
const link = (id, x, y, energy) => ({ id, structureType: 'STRUCTURE_LINK', pos: near(x, y), store: { energy, getFreeCapacity: () => 800 - energy } });

test('roles: the two receivers by purpose, every other link a sender', () => {
    const { h } = base();
    const r = h.load('system.links').classify([{ id: 'a' }, { id: 'up' }, { id: 'b' }, { id: 'hub' }], 'hub', 'up');
    assert.equal(r.up, 'up');
    assert.equal(r.store, 'hub');
    assert.deepEqual([...r.senders], ['a', 'b']);
});

test('the upgrade miner stores in whichever link beside it has most room', () => {
    const { h, g } = base();
    const full = link('full', 10, 11, 800), half = link('half', 11, 10, 400), far = link('far', 20, 20, 0);
    g.Game.getObjectById = id => ({ full, half, far })[id];
    const creep = { pos: near(10, 10), room: { find: () => [full, half, far] }, memory: { atSpot: true } };
    const miner = h.load('creep.miner');
    const adj = miner.adjacentLinks(creep).map(l => l.id);
    assert.deepEqual([...adj].sort(), ['full', 'half'], 'only those beside it');
});

test('the upgrade supplier fills the upgrade link only when it and the miner links are low; it upgrades otherwise', () => {
    const { h, g } = base();
    const up = link('up', 30, 30, 100), minerLink = link('m', 10, 11, 600);
    g.Memory.sourceList = { R: ['s0', 's1'] };
    g.Memory.linkRoles = { R: { up: 'up', store: 'hub', senders: ['m'] } };
    const source = { id: 's1', pos: near(10, 10) };
    g.Game.getObjectById = id => ({ up, m: minerLink, s1: source })[id];
    const room = { name: 'R', controller: { my: true, level: 7 } };
    const sup = h.load('creep.upsupplier');
    assert.equal(sup.linkLow(room, up), false, 'the miner link holds 600: energy is coming');
    minerLink.store.energy = 50;
    assert.equal(sup.linkLow(room, up), true, 'both low: fill it');
    up.store.energy = 300;
    assert.equal(sup.linkLow(room, up), false, 'the upgrade link holds 300');
});

test('the upgrade supplier body: 8 CARRY, the WORK asked for (at most 10), MOVE for road speed', () => {
    const { h, g } = base();
    const s5 = h.load('spawn.BuildCreeps5');
    const count = (b, t) => b.filter(p => p === t).length;
    g.BODYPART_COST = { [g.WORK]: 100, [g.CARRY]: 50, [g.MOVE]: 50 };
    const parts = b => [count(b, g.WORK), count(b, g.CARRY), count(b, g.MOVE)];
    assert.deepEqual(parts(s5.upSupplierBody(5600, 3)), [3, 8, 6]);
    assert.deepEqual(parts(s5.upSupplierBody(5600, 25)), [10, 8, 9], 'capped at 10 WORK');
    assert.deepEqual(parts(s5.upSupplierBody(5600, 0)), [0, 8, 4], 'nothing to spare: a hauler');
    assert.deepEqual(parts(s5.upSupplierBody(800, 10)), [1, 8, 5], 'what the room can pay for');
});

test('the upgrade supplier WORK comes from the budget left after upgraders and repairers', () => {
    const { h } = base();
    const s5 = h.load('spawn.BuildCreeps5');
    assert.equal(s5.upSupplierWork(null), 2, 'no trusted budget: the default');
    assert.equal(s5.upSupplierWork({ spare: 2.6 }), 3);
    assert.equal(s5.upSupplierWork({ spare: 0 }), 0);
    assert.equal(s5.upSupplierWork({ spare: 40 }), 10);
});

test('a scraper only while 500+ energy lies dropped by the sender links', () => {
    const { h, g } = base();
    const m = link('m', 10, 10, 800);
    g.Memory.linkRoles = { R: { up: 'up', store: 'hub', senders: ['m'] } };
    g.Game.getObjectById = id => (id === 'm' ? m : null);
    const piles = [];
    const room = { name: 'R', find: t => (t === g.FIND_DROPPED_RESOURCES ? piles : []) };
    const s5 = h.load('spawn.BuildCreeps5');
    assert.equal(s5.scraperWanted(room), false);
    piles.push({ resourceType: 'energy', amount: 400, pos: { x: 11, y: 11 } }, { resourceType: 'energy', amount: 300, pos: { x: 30, y: 30 } });
    g.Game.time++;
    assert.equal(s5.scraperWanted(room), false, '400 near, 300 far away');
    piles.push({ resourceType: 'energy', amount: 200, pos: { x: 12, y: 9 } });
    g.Game.time++;
    assert.equal(s5.scraperWanted(room), true, '600 near');
});

test('the upgrade link dry and an upgrader beside it out of energy: the supplier puts its load in the link, whatever the miner links hold', () => {
    const { h, g } = base();
    const up = link('up', 30, 30, 20), minerLink = link('m', 10, 11, 350);   // under 400: sends nothing yet
    g.Memory.sourceList = { R: ['s0', 's1'] };
    g.Memory.linkRoles = { R: { up: 'up', store: 'hub', senders: ['m'] } };
    const source = { id: 's1', pos: near(10, 10) };
    g.Game.getObjectById = id => ({ up, m: minerLink, s1: source })[id];
    const upgrader = { memory: { priority: 'upgrader' }, store: { energy: 0 }, pos: near(31, 31) };
    const room = { name: 'R', controller: { my: true, level: 7 }, find: type => (type === g.FIND_MY_CREEPS ? [upgrader] : []) };
    const creep = { room };
    const sup = h.load('creep.upsupplier');
    assert.equal(sup.energyTarget(creep, up, null), up, 'upgraders idle: the link first');
    // The upgrader still has energy: it upgrades on, and the supplier with it.
    upgrader.store.energy = 50;
    g.Game.time++;
    assert.equal(sup.energyTarget(creep, up, null), null);
    upgrader.store.energy = 0;
    // The link not dry: the upgrader is about to draw from it.
    up.store.energy = 150;
    g.Game.time++;
    assert.equal(sup.energyTarget(creep, up, null), null);
    up.store.energy = 20;
    // Under attack below RCL8 upgraders keep going; at RCL8 they hold on purpose.
    g.Memory.roomsUnderAttack = ['R'];
    room.controller.ticksToDowngrade = 140000;
    g.CONTROLLER_DOWNGRADE = { 7: 150000, 8: 200000 };
    g.Game.time++;
    assert.equal(sup.energyTarget(creep, up, null), up, 'RCL7: keeps upgrading under attack');
    room.controller.level = 8;
    room.controller.ticksToDowngrade = 190000;
    g.Game.time++;
    assert.equal(sup.energyTarget(creep, up, null), null);
});


// shardX: big upgraders idle by a dry upgrade link, the storage full.
function feedCase({ upEnergy = 50, hubEnergy = 800, stored = 500000, upgraderAt = [31, 31], attacked = false, level = 7 } = {}) {
    const { h, g } = base();
    const up = link('up', 30, 30, upEnergy), hub = link('hub', 10, 10, hubEnergy);
    const sent = [];
    for (const l of [up, hub]) l.transferEnergy = (to, n) => { sent.push([l.id, to.id, n]); return g.OK; };
    g.Memory.linkRoles = { R: { up: 'up', store: 'hub', senders: [] } };
    g.Game.getObjectById = id => ({ up, hub })[id];
    const creeps = upgraderAt ? [{ memory: { priority: 'upgrader' }, pos: near(upgraderAt[0], upgraderAt[1]) }] : [];
    const room = { name: 'R', controller: { my: true, level, ticksToDowngrade: 200000 }, storage: { store: { energy: stored } },
        find: type => (type === g.FIND_MY_CREEPS ? creeps : []) };
    g.Memory.roomsUnderAttack = attacked ? ['R'] : [];
    g.CONTROLLER_DOWNGRADE = { 7: 150000, 8: 200000 };
    return { h, g, room, up, hub, sent, links: h.load('system.links') };
}

test('the storage link feeds a low upgrade link while an upgrader stands by it', () => {
    let c = feedCase();
    assert.equal(c.links.feedUpgrade(c.room), true);
    c.links.runLinks(c.room);
    assert.deepEqual(c.sent, [['hub', 'up', 750]], 'what fits');
    // Half a load: it waits for the rest (a send costs the same cooldown whatever it carries).
    c = feedCase({ hubEnergy: 400 });
    c.links.runLinks(c.room);
    assert.deepEqual(c.sent, [], 'waits for a full load');
    c = feedCase({ hubEnergy: 400, upEnergy: 450 });
    c.links.runLinks(c.room);
    assert.deepEqual(c.sent, []);
    c = feedCase({ hubEnergy: 400, upEnergy: 150 });
    c.links.runLinks(c.room);
    assert.deepEqual(c.sent, [], '650 of room: 400 is not enough');
    // Under attack below RCL8 it still feeds.
    c = feedCase({ attacked: true });
    c.links.runLinks(c.room);
    assert.deepEqual(c.sent, [['hub', 'up', 750]], 'RCL7 under attack');
    // No upgrader in place, the link not low, the storage short, or under attack at RCL8: no feed.
    for (const opts of [{ upgraderAt: null }, { upgraderAt: [40, 40] }, { upEnergy: 300 }, { stored: 5000 }, { attacked: true, level: 8 }]) {
        c = feedCase(opts);
        c.links.runLinks(c.room);
        assert.deepEqual(c.sent, [], JSON.stringify(opts));
    }
});

test('while it feeds, haulers leave the storage link alone and the upgrade supplier fills it from the storage', () => {
    const c = feedCase({ hubEnergy: 100 });
    const logistics = c.h.load('creep.logistics');
    const hauler = { room: c.room, store: { getFreeCapacity: () => 500 } };
    assert.equal(logistics.overflowSource(hauler), null, 'the hub link is for the upgraders now');
    // The supplier, loaded, at the storage: the hub link, not a walk to the controller.
    const calls = [];
    const sup = c.h.load('creep.upsupplier');
    sup.energyTarget = () => c.up;
    const creep = { room: c.room, memory: { priority: 'upSupplier', linkTarget: 'up' }, ticksToLive: 1000, carry: { energy: 400 }, store: { energy: 400 },
        pos: Object.assign(near(11, 11), { findInRange: () => [] }), getActiveBodyparts: () => 0,
        transfer: (t, r) => { calls.push(['transfer', t.id]); return c.g.OK; }, travelTo: t => calls.push(['travel', t.id]) };
    c.g.Memory.powerSpawnList = { R: [] };
    sup.run(creep);
    assert.deepEqual(calls[0], ['transfer', 'hub']);
});


// shardX E27N39: two 36-WORK upgraders, the upgrade link 20 tiles from the storage link.
function hubCase({ work = 36, upgraders = 2, upEnergy = 500, hubEnergy = 0, upAt = [24, 15], hubAt = [4, 24] } = {}) {
    const { h, g } = base();
    const up = link('up', upAt[0], upAt[1], upEnergy), hub = link('hub', hubAt[0], hubAt[1], hubEnergy);
    const sent = [];
    for (const l of [up, hub]) l.transferEnergy = (to, n) => { sent.push([l.id, to.id, n]); return g.OK; };
    g.Memory.linkRoles = { R: { up: 'up', store: 'hub', senders: [] } };
    const storage = { id: 'storage', pos: near(5, 24), store: { energy: 168000, power: 0 } };
    g.Game.getObjectById = id => ({ up, hub, storage })[id];
    const body = Array.from({ length: work }, () => ({ type: 'WORK', hits: 100 }));
    const creeps = Array.from({ length: upgraders }, () => ({ memory: { priority: 'upgrader' }, pos: near(upAt[0] + 1, upAt[1]), body }));
    const room = { name: 'R', controller: { my: true, level: 7, ticksToDowngrade: 200000 }, storage, find: type => (type === g.FIND_MY_CREEPS ? creeps : []) };
    g.Memory.roomsUnderAttack = [];
    g.CONTROLLER_DOWNGRADE = { 7: 150000 };
    g.WORK = 'WORK';
    g.Memory.powerSpawnList = { R: [] };
    return { h, g, room, up, hub, storage, sent, links: h.load('system.links') };
}

test('hub mode: upgraders burning more during a walk than a load holds keep the supplier at the storage link', () => {
    const c = hubCase();
    assert.equal(c.links.upgradeDraw(c.room, c.up), 72);
    assert.equal(c.links.hubMode(c.room), true, '72 a tick for 20 tiles: 1,440 against a 400 load');
    assert.equal(c.links.feedUpgrade(c.room), true, 'fed even with 500 in the upgrade link');
    assert.equal(hubCase({ work: 4, upgraders: 1, upAt: [18, 24] }).links.hubMode(hubCase({ work: 4, upgraders: 1, upAt: [18, 24] }).room), false, '4 a tick for 14 tiles: walking still pays');
});

test('in hub mode the supplier fills the storage link, waits by it when full, and never walks to the controller', () => {
    const c = hubCase({ hubEnergy: 300 });
    const calls = [];
    const creep = { room: c.room, memory: { priority: 'upSupplier', linkTarget: 'up' }, ticksToLive: 1000, carry: { energy: 400 }, store: { energy: 400 },
        pos: Object.assign(near(5, 23), { findInRange: () => [] }), getActiveBodyparts: () => 0,
        transfer: (t, r) => { calls.push(['transfer', t.id]); return c.g.OK; }, withdraw: (t, r) => { calls.push(['withdraw', t.id]); return c.g.OK; },
        travelTo: t => calls.push(['travel', t.id]), upgradeController: () => calls.push(['upgrade']) };
    const sup = c.h.load('creep.upsupplier');
    sup.run(creep);
    assert.deepEqual(calls[0], ['transfer', 'hub'], 'room in the link: in it goes');
    // The link full (cooling down after a send): it waits beside it, loaded.
    calls.length = 0;
    c.hub.store.energy = 800; c.hub.store.getFreeCapacity = () => 0;
    c.g.Game.time++;
    sup.run(creep);
    assert.ok(!calls.some(x => x[0] === 'travel' && x[1] === 'up') && !calls.some(x => x[0] === 'upgrade'), JSON.stringify(calls));
    // Empty-handed: the next load from the storage.
    calls.length = 0;
    creep.carry = { energy: 0 }; creep.store = { energy: 0 };
    c.g.Game.time++;
    sup.run(creep);
    assert.deepEqual(calls[0], ['withdraw', 'storage']);
});


test('upgrade throughput: the storage link\'s feed (800 less 3% every tile-distance ticks) plus the upgrade miner\'s source', () => {
    const c = hubCase();                                  // links 20 apart
    c.g.Memory.sourceList = { R: ['s0', 's1'] };
    const source = { id: 's1', energyCapacity: 3000, pos: near(26, 17) };
    const minerLink = link('m', 25, 16, 0);
    c.g.Memory.linkRoles.R.senders = ['m'];
    const get = c.g.Game.getObjectById;
    c.g.Game.getObjectById = id => (id === 's1' ? source : id === 'm' ? minerLink : get(id));
    c.g.LINK_LOSS_RATIO = 0.03;
    c.g.ENERGY_REGEN_TIME = 300;
    assert.equal(Math.round(c.links.upgradeThroughput(c.room) * 10) / 10, 48.5, '38.8 by the link and 9.7 from the miner');
    c.g.Memory.linkRoles.R.store = null;
    assert.equal(c.links.upgradeThroughput(c.room), Infinity, 'no storage link: nothing to size by');
});

test('upgrader WORK is capped to what can reach it: fewer upgraders first, the rest shared evenly', () => {
    const { harness } = require('./harness');
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    const s5 = h.load('spawn.BuildCreeps5');
    let rate = 48.5;
    h.load('system.links').upgradeThroughput = () => rate;
    const room = { name: 'R', controller: { level: 7 } };
    const big = [].concat(Array(36).fill(g.WORK), Array(9).fill(g.MOVE), [g.CARRY]);
    const work = b => b.filter(p => p === g.WORK).length;
    let r = s5.capUpgraders(room, 2, big);
    assert.equal(r.upgraderMax, 2);
    assert.equal(work(r.upgraderConfig), 24, '2 x 24 = 48 of the 48.5 a tick, not 72');
    assert.equal(r.upgraderConfig.filter(p => p === g.MOVE).length, 6);
    rate = 30;
    r = s5.capUpgraders(room, 2, big);
    assert.deepEqual([r.upgraderMax, work(r.upgraderConfig)], [1, 30], 'one smaller upgrader');
    rate = 100;
    r = s5.capUpgraders(room, 2, big);
    assert.deepEqual([r.upgraderMax, work(r.upgraderConfig)], [2, 36], 'fits: unchanged');
    room.controller.level = 8;
    rate = 10;
    r = s5.capUpgraders(room, 1, big);
    assert.equal(work(r.upgraderConfig), 36, 'RCL8: the game caps it');
});
