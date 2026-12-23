// Ramparts against incoming nukes (defense.nukes).
const test = require('node:test');
const assert = require('node:assert/strict');
const { harness, plain } = require('./harness');

const TYPE = { RAMPART: 'rampart', ROAD: 'road', CONTAINER: 'container', WALL: 'constructedWall', CONTROLLER: 'controller', SPAWN: 'spawn', STORAGE: 'storage',
    TERMINAL: 'terminal', TOWER: 'tower', EXTENSION: 'extension', LAB: 'lab' };

function world({ level = 8, nukes = [], structures = [], energy = 2000000, shard = 'shard2' } = {}) {
    const h = harness(), g = h.context, told = [];
    for (const k in TYPE) g['STRUCTURE_' + k] = TYPE[k];
    g.RESOURCE_ENERGY = 'energy';
    h.load('runtime.memory').ensureInitialized();
    g.Game.time = 1000;
    g.Game.shard = { name: shard };
    g.Game.notify = t => told.push(t);
    const range = (a, b) => Math.max(Math.abs((a.pos || a).x - (b.pos || b).x), Math.abs((a.pos || a).y - (b.pos || b).y));
    const live = structures.map(([structureType, x, y, hits], i) => ({ id: structureType + i, structureType, pos: { x, y, roomName: 'R' }, hits: hits || 1000, hitsMax: 3e8, my: structureType !== 'constructedWall' && structureType !== 'road' }));
    const flying = nukes.map(([x, y, timeToLand], i) => ({ id: 'n' + i, pos: { x, y, roomName: 'R' }, timeToLand, launchRoomName: 'E1N1' }));
    const sites = [];
    const by = { [g.FIND_NUKES]: () => flying, [g.FIND_STRUCTURES]: () => live, [g.FIND_MY_STRUCTURES]: () => live.filter(s => s.my), [g.FIND_MY_CONSTRUCTION_SITES]: () => sites, [g.FIND_CONSTRUCTION_SITES]: () => sites };
    const room = { name: 'R', energyCapacityAvailable: 12900, controller: { my: true, level }, storage: { my: true, store: { energy } },
        find: (type, o) => { const list = (by[type] || (() => []))(), f = o && o.filter; return !f ? list.slice() : list.filter(typeof f === 'function' ? f : s => Object.keys(f).every(k => s[k] === f[k])); },
        createConstructionSite: (x, y, structureType) => { if (sites.length >= room.siteLimit) return g.ERR_FULL; sites.push({ id: 'site' + x + ',' + y, structureType, pos: { x, y, roomName: 'R' }, my: true, progress: 0, progressTotal: 1 }); return 0; }, siteLimit: 100 };
    g.Game.rooms.R = room;
    g.Game.getObjectById = id => live.concat(sites).find(s => s.id === id) || null;
    h.load('room.chokepoints').clearTile = () => false;
    h.load('traveler').Traveler.giveWay = () => false;
    const N = h.load('defense.nukes');
    // As the engine: build (1 hit), repair 100 a WORK, decay 300 every 100 ticks.
    const creep = (parts = 16, x = 25, y = 25) => ({ room, memory: { priority: 'repair' }, pos: { x, y, roomName: 'R' }, store: { energy: 800 }, moved: 0,
        getActiveBodyparts: () => parts, travelTo(t) { this.moved++; this.pos = { x: (t.pos || t).x, y: (t.pos || t).y, roomName: 'R' }; },
        build(s) { if (range(this, s) > 3) return g.ERR_NOT_IN_RANGE; sites.splice(sites.indexOf(s), 1); live.push({ id: 'r' + s.pos.x + ',' + s.pos.y, structureType: 'rampart', pos: s.pos, hits: 1, hitsMax: 3e8, my: true }); return 0; },
        repair(s) { if (range(this, s) > 3) return g.ERR_NOT_IN_RANGE; s.hits += 100 * parts; return 0; } });
    const tick = (list = [], n = 1) => {
        for (let i = 0; i < n; i++) {
            N.run();
            for (const c of list) c.did = N.work(c);
            g.Game.time++;
            for (const s of live) if (s.structureType === 'rampart' && g.Game.time % 100 === 0) s.hits -= 300;
            for (let k = live.length - 1; k >= 0; k--) if (live[k].hits <= 0) live.splice(k, 1);
            for (const f of flying.slice()) if (--f.timeToLand <= 0) { land(f); flying.splice(flying.indexOf(f), 1); }
        }
    };
    const land = n => {
        for (let dx = -2; dx <= 2; dx++) for (let dy = -2; dy <= 2; dy++) {
            let damage = dx || dy ? 5e6 : 1e7;
            const here = live.filter(s => s.pos.x === n.pos.x + dx && s.pos.y === n.pos.y + dy);
            const rampart = here.find(s => s.structureType === 'rampart');
            if (rampart) { const before = rampart.hits; rampart.hits -= damage; damage -= before; }
            if (damage > 0) for (const s of here) if (s !== rampart) s.hits -= damage;
        }
        for (let k = live.length - 1; k >= 0; k--) if (live[k].hits <= 0) live.splice(k, 1);
    };
    const need = (x, y) => { const t = N.plan(room).tiles.get(x * 50 + y); return t && t.need; };
    return { h, g, room, live, sites, flying, told, N, creep, tick, need };
}

test('a tile needs the damage of every nuke that reaches it, the decay till it lands and a margin', () => {
    const { N, need } = world({ nukes: [[25, 25, 40000], [26, 25, 40000], [30, 25, 40000]], structures: [['spawn', 25, 25], ['tower', 27, 25], ['storage', 28, 25], ['lab', 32, 27], ['extension', 40, 40]] });
    const over = N.MARGIN + N.DECAY * 40000;
    assert.equal(need(25, 25), 15e6 + over, 'the centre of one, the edge of another');
    assert.equal(need(27, 25), 10e6 + over, 'the edge of two');
    assert.equal(need(28, 25), 10e6 + over);
    assert.equal(need(32, 27), 5e6 + over);
    assert.equal(need(40, 40), undefined, 'out of every blast');
});

test('every structure but roads and containers, ramparts of the ring and walls too; nothing of a decoy\'s, or with no nuke', () => {
    const structures = [['road', 24, 24], ['container', 24, 25], ['extension', 25, 24], ['rampart', 26, 26, 1e6], ['constructedWall', 27, 27, 1e6], ['controller', 23, 23]];
    const { N, room } = world({ nukes: [[25, 25, 40000]], structures });
    assert.deepEqual([...N.plan(room).tiles.values()].map(t => t.what).sort(), ['constructedWall', 'extension', 'rampart']);
    assert.equal(world({ structures }).N.plan(world({ structures }).room), null);
    const bait = world({ shard: 'shardX', nukes: [[25, 25, 40000]], structures });
    bait.g.Memory.bait = { rooms: { R: {} } };
    bait.N.run();
    assert.deepEqual([bait.N.incoming(bait.room).length, bait.sites.length, bait.told.length], [0, 0, 0]);
});

test('sites go down at once for what has no rampart, the most valuable first, and it is told once', () => {
    const w = world({ nukes: [[25, 25, 40000]], structures: [['extension', 24, 24], ['spawn', 25, 25], ['tower', 26, 26], ['rampart', 26, 26, 1e6]] });
    w.room.siteLimit = 1;
    w.N.run();
    assert.deepEqual(w.sites.map(s => [s.pos.x, s.pos.y]), [[25, 25]]);
    w.room.siteLimit = 100;
    w.g.Game.time += 10;
    w.N.run();
    assert.deepEqual(w.sites.map(s => [s.pos.x, s.pos.y]), [[25, 25], [24, 24]]);
    assert.equal(w.told.length, 1);
    assert.match(w.told[0], /25,25 from E1N1/);
    w.flying.push({ id: 'n9', pos: { x: 24, y: 24, roomName: 'R' }, timeToLand: 49000, launchRoomName: 'E2N2' });
    w.g.Game.time += 10;
    w.N.run();
    assert.equal(w.told.length, 2, 'another one');
});

test('repairers: new ramparts out of danger first, then sites, then the raising, one at a time by worth', () => {
    const w = world({ nukes: [[25, 25, 40000]], structures: [['spawn', 25, 25], ['rampart', 25, 25, 1e6], ['extension', 24, 24], ['rampart', 24, 24, 2e6], ['tower', 26, 26]] });
    const c = w.creep(16);
    w.tick([c], 1);
    assert.equal(c.did, true);
    assert.equal(w.sites.length, 0, 'the tower\'s rampart first: built');
    const fresh = w.live.find(s => s.id === 'r26,26');
    w.tick([c], 40);
    assert.ok(fresh.hits >= w.N.FRESH_FULL && fresh.hits < w.N.FRESH_FULL + 2000, 'then out of danger: ' + fresh.hits);
    assert.ok(w.live.find(s => s.pos.x === 25 && s.structureType === 'rampart').hits > 1e6, 'then the spawn\'s');
    assert.equal(w.live.find(s => s.pos.x === 24 && s.structureType === 'rampart').hits, 2e6);
    c.store.energy = 0;
    assert.equal(w.N.work(c), false, 'out of energy: fetches more as usual');
});

test('one nuke, and several together: everything in the blast stands afterwards', () => {
    const block = [];
    for (let x = 22; x <= 30; x++) for (let y = 23; y <= 27; y++) if ((x + y) % 2) block.push([x === 25 ? 'spawn' : 'extension', x, y, 1000]);
    for (const nukes of [[[25, 25, 12000]], [[25, 25, 12000], [25, 25, 12000], [27, 25, 12040]]]) {
        const w = world({ nukes, structures: block });
        const parts = 320;   // one creep doing the work of twenty, to keep it short
        w.tick([w.creep(parts)], 12100);
        assert.equal(w.flying.length, 0);
        assert.equal(w.live.filter(s => s.structureType !== 'rampart').length, block.length, nukes.length + ' nukes');
        assert.ok(w.live.filter(s => s.structureType === 'rampart').every(s => s.hits > 0));
        assert.equal(w.g.Memory.nukeDefenseError, undefined);
    }
});

test('nukes in waves: ready for the first one first, then for them all', () => {
    const w = world({ nukes: [[25, 25, 10000], [30, 25, 30000], [25, 25, 30000]], structures: [['extension', 25, 25], ['spawn', 30, 25]] });
    const over = t => w.N.MARGIN + w.N.DECAY * t;
    assert.equal(w.need(25, 25), 10e6 + over(10000));
    assert.equal(w.need(30, 25), 10e6 + over(30000));
    w.N.run(); w.g.Game.time++;
    w.tick([w.creep(160)], 1200);
    const at = x => w.live.find(s => s.structureType === 'rampart' && s.pos.x === x);
    assert.ok(at(25).hits > 10e6, 'the extension first: its nuke lands first');
    // Then the spawn, and the extension for its second nuke too, the first one counted as still to come.
    w.tick([w.creep(160)], 3000);
    assert.ok(at(25).hits > 20e6 && at(30).hits > 10e6, at(25).hits + ' ' + at(30).hits);
    w.tick([w.creep(160)], 26000);
    assert.equal(w.live.filter(s => s.structureType !== 'rampart').length, 2);
});

test('more than the controller level\'s ramparts can have: held for the waves they can take, else left', () => {
    const structures = [['spawn', 25, 25], ['extension', 26, 25]];
    const five = world({ level: 5, nukes: [[25, 25, 40000]], structures });
    assert.equal(five.need(25, 25), undefined, '10M and a margin is over RCL5\'s 10M');
    assert.ok(five.need(26, 25) > 5e6);
    assert.deepEqual(plain(five.N.plan(five.room).beyond.map(t => t.what)), ['spawn']);
    const four = world({ level: 4, nukes: [[25, 25, 40000]], structures });
    four.N.run();
    assert.equal(four.sites.length, 0);
    assert.match(four.told[0], /2 tiles take more than an RCL4/);
    const six = world({ level: 6, nukes: [[25, 25, 9000], [25, 25, 20000], [25, 25, 30000]], structures });
    assert.ok(six.need(25, 25) > 10e6 && six.need(25, 25) < 11e6, 'three are over 30M: ready for the first');
});

test('repairers by the work and the time left; upgraders wait and other rooms are asked while energy is short', () => {
    const structures = [];
    for (let x = 23; x <= 27; x++) for (let y = 23; y <= 27; y++) structures.push(['extension', x, y]);
    const one = world({ nukes: [[25, 25, 49000]], structures });
    const a = one.N.staffing(one.room, 16);
    assert.ok(a.repairers >= 2 && a.repairers < 7, JSON.stringify(a));
    assert.equal(a.short, false);
    assert.equal(one.N.behind(one.room), false);
    const late = world({ nukes: [[25, 25, 5000]], structures, energy: 100000 });
    assert.deepEqual(plain(late.N.staffing(late.room, 16)), { repairers: 6, short: true });
    assert.equal(late.N.behind(late.room), true);
    assert.equal(late.N.energyShort(late.room), true);
    const none = world({ structures });
    assert.equal(none.N.staffing(none.room, 16), null);
    assert.equal(none.N.energyShort(none.room), false);
    const done = world({ nukes: [[25, 25, 5000]], structures: [['spawn', 25, 25], ['rampart', 25, 25, 11e6]] });
    assert.equal(done.N.staffing(done.room, 16), null, 'ready');
    assert.equal(done.N.repairTarget(done.room), undefined);
});

test('creep.repair works on them before the room\'s usual target, but not before a barrier about to fall', () => {
    const w = world({ nukes: [[25, 25, 40000]], structures: [['spawn', 25, 25], ['rampart', 25, 25, 1e6], ['rampart', 26, 40, 5000]] });
    const { g, h } = w;
    const weak = w.live[2], ours = w.live[1];
    h.load('combat.tactics').guardRepairs = () => false;
    g.Memory.repairTarget = { R: weak.id };
    const c = Object.assign(w.creep(16, 25, 33), { carryCapacity: 850, ticksToLive: 1000 });
    c.store.getUsedCapacity = () => 800;
    c.memory.structureTarget = weak.id;
    h.load('creep.repair').run(c);
    assert.equal(c.moved, 1, 'on its way to the one against the nuke');
    h.load('creep.repair').run(c);
    assert.ok(ours.hits > 1e6);
    g.Memory.roomsUnderAttack = ['R'];
    h.load('combat.intel').barriersUnderFire = () => [{ id: weak.id, ttb: 100, structure: weak }];
    const before = ours.hits;
    c.pos = { x: 26, y: 38, roomName: 'R' };
    h.load('creep.repair').run(c);
    assert.equal(ours.hits, before);
    assert.ok(weak.hits > 5000);
});

test('base.builder keeps those ramparts and their sites; report and errors', () => {
    const w = world({ nukes: [[25, 25, 40000]], structures: [['extension', 25, 25], ['extension', 10, 10]] });
    const allowed = w.h.load('base.builder').rampartTiles(w.room, {});
    assert.ok(allowed.has(25 * 50 + 25));
    assert.ok(!allowed.has(10 * 50 + 10));
    assert.match(w.N.report(), /extension 25,25/);
    w.room.createConstructionSite = () => { throw new Error('boom'); };
    w.N.run();
    assert.match(w.g.Memory.nukeDefenseError.stack, /boom/);
});
