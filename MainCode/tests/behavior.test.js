const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { harness, plain } = require('./harness');
function legacy(h, name) {
    const module = { exports: {} };
    const source = fs.readFileSync(path.join(__dirname, 'fixtures', name + '.js.txt'), 'utf8');
    vm.runInContext('(function(require,module){' + source + '\n})', h.context)(h.load, module);
    return module.exports;
}

test('all role aliases match legacy dispatch across bucket, war, RCL, HEAL and spawning states', () => {
    function setup(old) {
        const calls = [];
        const overrides = new Proxy({}, {
            getOwnPropertyDescriptor: (_, id) => id.startsWith('creep.') && id !== 'creep.registry' && id !== 'creep.speech' && id !== 'creep.logistics' ? { configurable: true, enumerable: true } : undefined,
            get: (_, id) => ({ run(creep, arg) { calls.push([id, arg]); } }),
        });
        const h = harness(overrides);
        const run = old ? legacy(h, 'legacy-dispatch').handleCreepOperations : h.load('system.creeps').handleCreepOperations;
        return { ...h, calls, run };
    }
    const before = setup(true), after = setup(false);
    // Roles added after the legacy dispatcher have nothing to compare against.
    const NEW_ROLES = new Set(['retireHauler', 'xScout', 'xBait', 'xNuisance', 'supportHauler', 'claimHunter', 'roomGuard', 'xBoostHauler', 'linkRaider', 'attackQuad', 'attackCamper', 'attackDeclaimer', 'attackLooter', 'attackNode', 'attackNodeGuard', 'nodeDefender']);
    const roleNames = Object.keys(after.load('creep.registry').roles).filter(r => !NEW_ROLES.has(r)).concat(['mule', 'builder', 'harvester', 'distributor', 'mineralMiner', 'unknown', undefined]);
    let scenarios = 0;
    // Low-bucket odd-tick throttling was replaced by the CPU governor (tests/governor.test.js);
    // without throttling, dispatch must still match legacy exactly.
    for (const role of roleNames) for (const bucket of [1000, 5000, 9000])
    for (const time of [1, 2]) for (const war of [false, true]) for (const at5 of [false, true])
    for (const heal of [0, 1]) for (const spawning of [false, true]) {
        const results = [];
        for (const h of [before, after]) {
            h.calls.length = 0;
            h.context.Game.time = time;
            h.context.Game.cpu.bucket = bucket;
            // Speech is opt-in now; enable it here so dispatch is compared exactly with legacy.
            h.context.Memory = { RoomsAt5: at5 ? ['A'] : [], warMode: war, settings: { creepSpeech: true } };
            const creep = { memory: { priority: role }, room: { name: 'A', find: () => [] }, spawning,
                getActiveBodyparts: () => heal, say: (...args) => h.calls.push(['say', ...args]) };
            h.context.Game.creeps = { unit: creep };
            h.run();
            results.push(plain({ calls: h.calls, memory: creep.memory }));
        }
        assert.deepEqual(results[1], results[0], JSON.stringify({ role, bucket, time, war, at5, heal, spawning }));
        scenarios++;
    }
    console.log(`Compared ${scenarios} legacy dispatch scenarios.`);
});

test('industry lab recipes produce legacy intents; links send while a target has room', () => {
    function run(old, controllerEnergy, storageEnergy, recipe) {
        const h = harness(), g = h.context, calls = [];
        h.load('runtime.memory').ensureInitialized();
        const energy = g.RESOURCE_ENERGY;
        const objects = {};
        const room = { name: 'A', storage: { store: { [energy]: 300000 } } };
        const positions = { getRangeTo: () => 1 };
        for (const [id, amount] of [['s1', 800], ['c', controllerEnergy], ['s2', 600], ['store', storageEnergy]]) {
            objects[id] = { id, energy: amount, cooldown: 0, transferEnergy: target => { calls.push(['link', id, target.id]); return 0; } };
        }
        g.LAB_REACTION_AMOUNT = 5;
        // Boost labs l1-l3 out of reach (they never react), l4-l6 together.
        const at = { l1: [40, 10], l2: [41, 10], l3: [42, 10], l4: [10, 10], l5: [11, 10], l6: [12, 10] };
        for (const id of ['l1', 'l2', 'l3', 'l4', 'l5', 'l6']) objects[id] = { id, pos: Object.assign({ x: at[id][0], y: at[id][1] }, positions), cooldown: 0,
            mineralType: recipe === 'OH' ? (id === 'l4' ? g.RESOURCE_HYDROGEN : g.RESOURCE_OXYGEN) : g.RESOURCE_CATALYST,
            store: { [g.RESOURCE_HYDROGEN]: 100, [g.RESOURCE_OXYGEN]: 100, [g.RESOURCE_CATALYST]: 100 },
            mineralAmount: 100, mineralCapacity: 3000,
            runReaction: (a, b) => { calls.push(['reaction', id, a.id, b.id]); return 0; } };
        g.Memory.linkList.A = ['s1', 'c', 's2', 'store'];
        g.Memory.linkRoles = { A: { up: 'c', store: 'store', senders: ['s1', 's2'] } };
        g.Memory.labList.A = ['l1', 'l2', 'l3', 'l4', 'l5', 'l6'];
        g.Game.getObjectById = id => objects[id];
        if (recipe) g.Game.flags['A' + recipe + (recipe === 'OH' ? 'Producer(3)' : 'Producer')] = {};
        // The planner replaced producer flags; same recipe through Memory.labJobs.
        if (recipe) g.Memory.labJobs = { A: recipe === 'OH'
            ? { p: g.RESOURCE_HYDROXIDE, a: g.RESOURCE_HYDROGEN, b: g.RESOURCE_OXYGEN }
            : { p: g.RESOURCE_CATALYZED_GHODIUM_ACID, a: g.RESOURCE_GHODIUM_ACID, b: g.RESOURCE_CATALYST } };
        const industry = old ? legacy(h, 'legacy-industry') : h.load('system.industry');
        industry.manageLinkOperations(room);
        industry.manageLabOperations(room);
        return calls;
    }
    assert.ok(run(false, 0, 0, 'OH').some(call => call[0] === 'reaction'));
    // Lab reactions match the legacy code; link sends changed on purpose (they send while the target
    // has 200 free, not only under 400: tests/haulers.test.js).
    const labsOnly = calls => calls.filter(call => call[0] !== 'link');
    for (const c of [0, 399, 400, 800]) for (const s of [0, 400, 800]) for (const recipe of ['', 'OH', 'XGH2O']) {
        assert.deepEqual(labsOnly(run(false, c, s, recipe)), labsOnly(run(true, c, s, recipe)));
    }
    // Links: the hub at 589 (211 free) takes a send now; full ones do not.
    assert.ok(run(false, 800, 589, '').some(call => call[0] === 'link' && call[2] === 'store'));
    assert.ok(!run(false, 800, 800, '').some(call => call[0] === 'link'));
});

test('extension road grid preserves legacy tile order, obstructions and site-cap exit', () => {
    for (const cap of [0, 2, 100]) {
        const { context: g, load } = harness();
        const structs = [[10, 10], [10, 12], [12, 10], [12, 12], [1, 1], [1, 3]].map(([x, y]) => ({ structureType: g.STRUCTURE_EXTENSION, pos: { x, y } }));
        structs.push({ structureType: g.STRUCTURE_ROAD, pos: { x: 11, y: 11 } });
        const sites = [{ pos: { x: 11, y: 10 } }];
        const walls = new Set(['10,11']);
        const expected = [];
        outer: for (let x = 1; x <= 48; x++) for (let y = 1; y <= 48; y++) {
            if (walls.has(`${x},${y}`) || structs.concat(sites).some(s => s.pos.x === x && s.pos.y === y)) continue;
            const count = structs.filter(s => s.structureType === g.STRUCTURE_EXTENSION && Math.max(Math.abs(s.pos.x - x), Math.abs(s.pos.y - y)) === 1).length;
            if (count >= 2) { expected.push([x, y]); if (expected.length > cap) break outer; }
        }
        const calls = [];
        let terrainReads = 0;
        const room = { name: 'A', find: type => type === g.FIND_STRUCTURES ? structs : sites,
            createConstructionSite: (x, y) => { calls.push([x, y]); return calls.length > cap ? g.ERR_FULL : g.OK; } };
        g.Game.map.getRoomTerrain = () => { terrainReads++; return { get: (x, y) => walls.has(`${x},${y}`) ? g.TERRAIN_MASK_WALL : 0 }; };
        load('system.construction').buildExtensionRoads(room);
        assert.deepEqual(calls, expected);
        assert.equal(terrainReads, 1);
    }
});

test('Traveler reuses topology but invalidates structures, rampart access and sites', () => {
    const { context: g, load } = harness();
    let allocations = 0;
    class Matrix {
        constructor() { allocations++; this.values = new Map(); }
        set(x, y, cost) { this.values.set(x * 50 + y, cost); }
        get(x, y) { return this.values.get(x * 50 + y) || 0; }
        clone() { const clone = new Matrix(); clone.values = new Map(this.values); return clone; }
    }
    g.PathFinder = { CostMatrix: Matrix };
    const road = Object.assign(new g.StructureRoad(), { structureType: g.STRUCTURE_ROAD, pos: { x: 10, y: 10 } });
    const rampart = Object.assign(new g.StructureRampart(), { structureType: g.STRUCTURE_RAMPART, pos: { x: 11, y: 10 }, my: false, isPublic: false });
    let structures = [road, rampart], sites = [], creeps = [];
    const room = { name: 'A', find: type => type === g.FIND_STRUCTURES ? structures : type === g.FIND_CREEPS ? creeps : sites };
    const Traveler = load('traveler').Traveler;
    const first = Traveler.getStructureMatrix(room);
    assert.equal(first.get(10, 10), 1); assert.equal(first.get(11, 10), 255);
    for (let i = 0; i < 10; i++) { g.Game.time++; assert.equal(Traveler.getStructureMatrix(room), first); }
    assert.equal(allocations, 1);
    g.Game.time++; rampart.isPublic = true;
    const opened = Traveler.getStructureMatrix(room);
    assert.notEqual(opened, first); assert.equal(opened.get(11, 10), 0);
    g.Game.time++; sites = [{ structureType: g.STRUCTURE_SPAWN, pos: { x: 20, y: 20 } }];
    assert.equal(Traveler.getStructureMatrix(room).get(20, 20), 255);
    g.Game.time++; structures = [rampart]; sites = [];
    const removed = Traveler.getStructureMatrix(room);
    assert.equal(removed.get(10, 10), 0); assert.equal(removed.get(20, 20), 0);
    creeps = [{ pos: { x: 15, y: 15 } }];
    const withCreeps = Traveler.getCreepMatrix(room);
    assert.equal(withCreeps.get(15, 15), 255); assert.equal(removed.get(15, 15), 0);
    g.Game.time++; creeps = [];
    assert.equal(Traveler.getCreepMatrix(room).get(15, 15), 0);
});


test('extracted mature-room roles preserve legacy actions and memory transitions', () => {
    function run(old, role, carried, stored, nearDeath, outOfRange, returnToLabs) {
        const h = harness(), g = h.context, calls = [];
        h.load('runtime.memory').ensureInitialized();
        const energy = g.RESOURCE_ENERGY;
        const position = { x: 25, y: 25, roomName: 'A', lookFor: () => [], findInRange: () => [],
            findClosestByPath: () => null, findClosestByRange: () => null, getRangeTo: () => 2 };
        const storage = { id: 'storage', store: { [energy]: stored, getFreeCapacity: () => 10000 }, pos: position };
        const mineral = { id: 'mineral', mineralAmount: stored, pos: position };
        g.Game.getObjectById = id => ({ storage, mineral })[id];
        const room = { name: 'A', storage, controller: { level: 8 }, energyAvailable: 300, energyCapacityAvailable: 500,
            find: () => [], createConstructionSite: (...args) => calls.push(['site', ...args]) };
        g.Game.rooms.A = room;
        g.Memory.linkList.A = [];
        const creep = { id: 'unit', room, pos: position, ticksToLive: nearDeath ? 10 : 1000, body: [],
            memory: { priority: role, deathWarn: 50, mineralID: 'mineral', nextMine: 0, onPoint: true,
                previousPriority: returnToLabs ? 'labWorker' : undefined, hasDistributed: returnToLabs },
            carry: { [energy]: carried, energy: carried }, carryCapacity: 100,
            store: { getFreeCapacity: () => 100 - carried }, getActiveBodyparts: () => 1 };
        // In-game energy constant is 'energy'; use both keys without double-counting.
        delete creep.carry[energy]; creep.carry.energy = carried; g.RESOURCE_ENERGY = 'energy'; storage.store.energy = stored;
        for (const method of ['withdraw', 'transfer', 'harvest', 'pickup', 'upgradeController', 'suicide', 'say', 'move', 'travelTo']) {
            creep[method] = (...args) => { calls.push([method, ...args.map(a => a && a.id || a)]); return outOfRange ? g.ERR_NOT_IN_RANGE : g.OK; };
        }
        (old ? legacy(h, 'legacy-work5') : h.load('creep.work5')).run(creep);
        return plain({ calls, memory: creep.memory });
    }
    let scenarios = 0;
    // mineralMiner was intentionally rewritten (stuck/never-suicide fix); see its own tests below.
    for (const role of ['mule', 'muleNearDeath', 'distributor', 'distributorNearDeath'])
    for (const carried of [0, 10, 100]) for (const stored of [0, 49, 50, 599, 600, 1000])
    for (const nearDeath of [false, true]) for (const outOfRange of [false, true]) for (const returnToLabs of [false, true]) {
        assert.deepEqual(run(false, role, carried, stored, nearDeath, outOfRange, returnToLabs), run(true, role, carried, stored, nearDeath, outOfRange, returnToLabs),
            JSON.stringify({ role, carried, stored, nearDeath, outOfRange, returnToLabs }));
        scenarios++;
    }
    console.log(`Compared ${scenarios} legacy logistics scenarios.`);
});

// Minimal creep/room mocks for the CPU-focused role changes.
function roleHarness() {
    const h = harness(), g = h.context, calls = [];
    h.load('runtime.memory').ensureInitialized();
    g.RESOURCE_ENERGY = 'energy';
    const pos = (x, y) => ({ x, y, roomName: 'A',
        isEqualTo: other => other.x === x && other.y === y,
        isNearTo: other => Math.max(Math.abs((other.pos || other).x - x), Math.abs((other.pos || other).y - y)) <= 1,
        getRangeTo: other => Math.max(Math.abs((other.pos || other).x - x), Math.abs((other.pos || other).y - y)),
        findInRange: () => [], lookFor: () => [],
        findClosestByRange: list => list.slice().sort((a, b) => Math.max(Math.abs(a.pos.x - x), Math.abs(a.pos.y - y)) - Math.max(Math.abs(b.pos.x - x), Math.abs(b.pos.y - y)))[0] });
    const objects = {};
    g.Game.getObjectById = id => objects[id] || null;
    const room = { name: 'A', find: () => [], createConstructionSite: (...args) => calls.push(['site', ...args]) };
    g.Game.rooms.A = room;
    function creep(memory, at = pos(25, 25)) {
        const unit = { id: 'unit', name: 'unit', room, pos: at, ticksToLive: 1000, body: [], memory,
            store: { energy: 0, getFreeCapacity: () => 100 }, carry: {} };
        for (const method of ['harvest', 'withdraw', 'travelTo', 'suicide', 'say', 'move', 'repair', 'transfer']) {
            unit[method] = (...args) => { calls.push([method, ...args.map(a => a && a.id || a)]); return unit.results && unit.results[method] !== undefined ? unit.results[method] : g.OK; };
        }
        return unit;
    }
    return { h, g, calls, pos, objects, room, creep };
}

test('mineral miner settles on its container, suicides when depleted, survives a missing mineral', () => {
    const { h, calls, pos, objects, creep } = roleHarness();
    const miner = h.load('creep.mineralMiner');
    objects.mineral = { id: 'mineral', mineralAmount: 1000, pos: pos(10, 10) };
    objects.box = { id: 'box', pos: pos(10, 11), store: { getFreeCapacity: () => 1000 } };

    // Not on the container yet: walk there instead of harvesting from the wrong tile.
    const unit = creep({ mineralID: 'mineral', storageUnit: 'box', nextMine: 0 }, pos(9, 11));
    miner.run(unit);
    assert.deepEqual(plain(calls), [['travelTo', 'box']]);

    // On the container: the old `pos != pos` check never set onPoint; now it does.
    calls.length = 0;
    unit.pos = pos(10, 11);
    miner.run(unit);
    assert.equal(unit.memory.onPoint, true);
    assert.deepEqual(plain(calls), [['harvest', 'mineral']]);
    assert.equal(unit.memory.nextMine, 1 + 5 + 1);

    // Cooldown ticks do no work at all.
    calls.length = 0;
    miner.run(unit);
    assert.deepEqual(plain(calls), []);

    // Depleted: suicide instead of idling until death.
    objects.mineral.mineralAmount = 0;
    miner.run(unit);
    assert.deepEqual(plain(calls), [['suicide']]);

    // Missing/unseen mineral no longer throws.
    calls.length = 0;
    const lost = creep({ mineralID: 'gone', homeRoom: 'A' });
    assert.doesNotThrow(() => miner.run(lost));
});

test('decorative speech is silent unless Memory.settings.creepSpeech is enabled', () => {
    const { h, g, calls, creep } = roleHarness();
    const speech = h.load('creep.speech');
    const unit = creep({});
    speech.say(unit, 'hi', true);
    assert.deepEqual(plain(calls), []);
    g.Memory.settings = { creepSpeech: true };
    speech.say(unit, 'hi', true);
    assert.deepEqual(plain(calls), [['say', 'hi', true]]);
});

test('energy sinks are picked by range from typed lists, skipping full and just-filled targets', () => {
    const { h, g, pos, room, creep } = roleHarness();
    const { findEnergySink } = h.load('creep.logistics');
    const sink = (id, structureType, x, free) => ({ id, structureType, pos: pos(x, 25), store: { getFreeCapacity: () => free } });
    const structures = [sink('far', g.STRUCTURE_EXTENSION, 40, 50), sink('full', g.STRUCTURE_EXTENSION, 26, 0), sink('near', g.STRUCTURE_SPAWN, 28, 300),
        sink('lab', g.STRUCTURE_LAB, 30, 100), sink('tower', g.STRUCTURE_TOWER, 25, 500)];
    room.find = type => type === g.FIND_MY_STRUCTURES ? structures : [];
    const unit = creep({});
    assert.equal(findEnergySink(unit).id, 'near', 'full extension and towers are ignored');
    assert.equal(findEnergySink(unit, undefined, 'near').id, 'lab', 'the target just filled is excluded');
});

test('far mules wait for a worthwhile load instead of withdrawing every tick', () => {
    const { h, g, calls, pos, objects, creep } = roleHarness();
    const farMule = h.load('creep.farMule');
    objects.box = { id: 'box', pos: pos(26, 25), store: { energy: 100 } };
    const unit = creep({ priority: 'farMule', containerTarget: 'box', storing: false, deathWarn: 0 });
    unit.getActiveBodyparts = () => 10;
    unit.store.getUsedCapacity = () => 0;
    unit.store.getCapacity = () => 1000;
    farMule.run(unit, true);
    assert.deepEqual(plain(calls), [], 'small container: wait');
    g.Game.time += 25;
    farMule.run(unit, true);
    assert.deepEqual(plain(calls), [['withdraw', 'box', 'energy']], 'waited long enough: take what is there');
    calls.length = 0;
    objects.box.store.energy = 1000;
    farMule.run(unit, true);
    assert.deepEqual(plain(calls), [['withdraw', 'box', 'energy']], 'enough to fill: withdraw immediately');
});

test('road placement stops at existing roads and inspects each tile once per tick', () => {
    const { h, g, pos, creep } = roleHarness();
    const { placeRoadOnPath } = h.load('creep.movement');
    let lookups = 0, sites = 0;
    g.Game.map.getRoomTerrain = () => ({ get: () => 0 });
    g.RoomPosition = function (x, y) { return Object.assign(pos(x, y), {
        lookFor: type => { lookups++; return type === g.LOOK_STRUCTURES ? [{ structureType: g.STRUCTURE_ROAD }] : []; },
        createConstructionSite: () => sites++ }); };
    const at = Object.assign(pos(25, 25), { lookFor: type => { lookups++; return type === g.LOOK_STRUCTURES ? [{ structureType: g.STRUCTURE_ROAD }] : []; },
        createConstructionSite: () => sites++ });
    const first = creep({ _trav: { path: '33' } }, at);
    placeRoadOnPath(first);
    assert.equal(lookups, 2, 'one structure lookup per road tile, no neighbour scan');
    assert.equal(sites, 0);
    placeRoadOnPath(creep({ _trav: { path: '33' } }, at));
    assert.equal(lookups, 2, 'second creep on the same tiles this tick does no lookups');
});


test('a lab worker on loan goes back to its labs once the spawns and extensions are full: its load to the storage first', () => {
    const h = harness(), g = h.context, calls = [];
    h.load('runtime.memory').ensureInitialized();
    g.RESOURCE_ENERGY = 'energy';
    const pos = { x: 25, y: 25, roomName: 'A', lookFor: () => [], findInRange: () => [], getRangeTo: () => 2 };
    const storage = { id: 'storage', store: { energy: 400000, getFreeCapacity: () => 100000 }, pos };
    const room = { name: 'A', storage, controller: { level: 8 }, energyAvailable: 12900, energyCapacityAvailable: 12900, find: () => [] };
    g.Game.rooms.A = room;
    const creep = { name: 'lw', room, pos, ticksToLive: 1000, body: [],
        memory: { priority: 'distributor', previousPriority: 'labWorker', hasDistributed: true, deathWarn: 50 },
        store: { energy: 500 }, carry: { energy: 500 }, carryCapacity: 500 };
    for (const m of ['withdraw', 'transfer', 'travelTo', 'say', 'move']) creep[m] = (...a) => { calls.push([m, ...a.map(x => x && x.id || x)]); return g.ERR_NOT_IN_RANGE; };
    const d = h.load('creep.distributor');
    d.run(creep);
    assert.deepEqual(plain(calls.slice(0, 2)), [['transfer', 'storage', 'energy'], ['travelTo', 'storage', { maxRooms: 1 }]], 'its load into the storage, not held by the spawn');
    assert.equal(creep.memory.priority, 'distributor');
    creep.store = { energy: 0 }; creep.carry = { energy: 0 };
    d.run(creep);
    assert.equal(creep.memory.priority, 'labWorker', 'empty: back to the labs');
});

test('a distributor on its way to the upgrader link delivers before turning back to refill (E18S22 RCL6)', () => {
    const h = harness(), g = h.context, calls = [];
    h.load('runtime.memory').ensureInitialized();
    g.RESOURCE_ENERGY = 'energy';
    const pos = { x: 25, y: 25, roomName: 'A', lookFor: () => [], findInRange: () => [], getRangeTo: () => 2, inRangeTo: () => true, isNearTo: () => false };
    const storage = { id: 'storage', store: { energy: 100000, getFreeCapacity: () => 100000 }, pos };
    const link = { id: 'upLink', store: { energy: 0, getFreeCapacity: () => 800 }, pos };
    const room = { name: 'A', storage, controller: { level: 6, my: true }, energyAvailable: 2300, energyCapacityAvailable: 2300, find: () => [] };
    g.Game.rooms.A = room;
    g.Game.getObjectById = id => (id === 'upLink' ? link : null);
    h.load('system.links').upgradeLink = () => link;
    h.load('base.migrate').evacuationEnergy = () => null;
    let linkResult = g.ERR_NOT_IN_RANGE;
    const creep = { name: 'd', room, pos, ticksToLive: 1000, body: [], memory: { priority: 'distributor', deathWarn: 50 },
        store: { energy: 500, getUsedCapacity: () => 500 }, carry: { energy: 500 }, carryCapacity: 500 };
    creep.transfer = (t, r) => { calls.push(['transfer', t.id]); return t === link ? linkResult : g.ERR_NOT_IN_RANGE; };
    creep.travelTo = t => { calls.push(['travelTo', t.id]); return g.OK; };
    for (const m of ['withdraw', 'say', 'move']) creep[m] = () => g.ERR_NOT_IN_RANGE;
    const d = h.load('creep.distributor');
    d.run(creep);
    assert.equal(creep.memory.upLink, 'upLink', 'spawns and extensions full: off to the upgrader link');
    room.energyAvailable = 1500;   // a spawn starts as it nears the link
    calls.length = 0;
    d.run(creep);
    assert.deepEqual(plain(calls), [['transfer', 'upLink'], ['travelTo', 'upLink']], 'keeps going to the link');
    linkResult = g.OK;
    calls.length = 0;
    d.run(creep);
    assert.deepEqual(plain(calls), [['transfer', 'upLink']], 'delivered');
    assert.equal(creep.memory.upLink, undefined, 'trip over: the refill comes next');
    // Under attack the trip is dropped at once.
    creep.memory.upLink = 'upLink';
    g.Memory.roomsUnderAttack = ['A'];
    assert.equal(d.upLinkTrip(creep), false);
    assert.equal(creep.memory.upLink, undefined);
});
