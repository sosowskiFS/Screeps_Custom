const test = require('node:test');
const assert = require('node:assert/strict');
const { harness, plain } = require('./harness');

// The collapsed room from the field report (E14N18): RCL8, 354k in storage, extensions nearly
// empty (1369/12900), only an emergency distributor and a storage miner left, 6 towers.
function collapsed({ creeps = ['distributor', 'miner'], energy = 1369 } = {}) {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    g.RESOURCE_ENERGY = 'energy';
    g.HARVEST_POWER = 2;
    g.BODYPART_COST = { move: 50, carry: 50, work: 100, attack: 80, ranged_attack: 150, heal: 250, claim: 600, tough: 10 };
    const towers = Array.from({ length: 6 }, (_, i) => ({ id: 't' + i, structureType: g.STRUCTURE_TOWER, my: true }));
    const spawn = { id: 'Spawn16', name: 'Spawn16', structureType: g.STRUCTURE_SPAWN, my: true, spawning: null, isActive: () => true,
        pos: { x: 45, y: 4, isNearTo: () => false, getDirectionTo: () => g.TOP } };
    const room = { name: 'E14N18', energyAvailable: energy, energyCapacityAvailable: 12900,
        controller: { my: true, level: 8, ticksToDowngrade: 181689 },
        storage: { id: 'storage', store: { energy: 354385 } },
        find: (type, opts) => {
            let list = [];
            if (type === g.FIND_MY_STRUCTURES || type === g.FIND_STRUCTURES) list = [...towers, spawn];
            if (type === g.FIND_SOURCES) list = [{ id: 'src1' }, { id: 'src2' }];
            const f = opts && opts.filter;
            return f && f.structureType ? list.filter(s => s.structureType === f.structureType) : list;
        } };
    g.Game.rooms.E14N18 = room;
    spawn.room = room;
    g.Game.spawns.Spawn16 = spawn;
    const roomCreeps = creeps.map((role, n) => {
        const creep = { name: role + n, memory: { priority: role, homeRoom: 'E14N18', jobSpecific: role === 'miner' ? 'storageMiner' : undefined } };
        g.Game.creeps[creep.name] = creep;
        return creep;
    });
    g.Memory.RoomsAt5 = ['E14N18'];
    g.Memory.sourceList.E14N18 = ['src1', 'src2'];
    g.Memory.linkList.E14N18 = ['l0', 'l1', 'l2', 'l3'];
    g.Memory.CurrentRoomEnergy = ['E14N18', energy];
    const orders = [];
    spawn.spawnCreep = (body, name, opts) => { orders.push({ body: plain(body), role: opts.memory.priority }); return g.OK; };
    return { h, g, room, spawn, roomCreeps, orders };
}

const cost = (g, body) => body.reduce((sum, part) => sum + g.BODYPART_COST[part], 0);

test('essentials: refill, tower supplier and storage miner', () => {
    const { h, room } = collapsed({ creeps: [] });
    assert.deepEqual(plain(h.load('spawn.essentials').missing(room)), ['refill', 'supplier', 'miner']);
    const ok = collapsed({ creeps: ['distributor', 'supplier', 'miner'] });
    assert.deepEqual(plain(ok.h.load('spawn.essentials').missing(ok.room)), []);
    const short = collapsed();
    assert.deepEqual(plain(short.h.load('spawn.essentials').missing(short.room)), ['supplier']);
});

test('the collapsed room spawns its tower supplier now, sized to the 1369 energy on hand', () => {
    const { h, g, room, spawn, roomCreeps, orders } = collapsed();
    h.load('spawn.state');
    g.isSpawnBusy = () => false;
    h.load('spawn.BuildCreeps5').run(spawn, room, roomCreeps, 1);
    assert.equal(orders.length, 1, JSON.stringify(orders));
    assert.equal(orders[0].role, 'supplier', 'not the 1600-energy mule it used to wait for');
    assert.ok(cost(g, orders[0].body) <= 1369);
});

test('with no refill creep at all, the distributor comes first and fits the energy on hand', () => {
    const { h, g, room, spawn, roomCreeps, orders } = collapsed({ creeps: ['miner', 'supplier'], energy: 900 });
    h.load('spawn.state');
    g.isSpawnBusy = () => false;
    h.load('spawn.BuildCreeps5').run(spawn, room, roomCreeps, 1);
    assert.equal(orders[0].role, 'distributor');
    assert.ok(cost(g, orders[0].body) <= 900 && orders[0].body.length >= 6);
});

test('while essentials are missing: no flag commands, remote creeps, scouts or harassers', () => {
    const calls = [];
    const stub = name => ({ run: (...args) => calls.push([name, args[1]]) });
    const { h, g, room, spawn } = collapsed();
    const h2 = harness({ 'spawn.BuildInstruction': stub('instruction'), 'spawn.BuildFarCreeps': stub('far'),
        'spawn.BuildCreeps5': stub('room'), 'spawn.BuildCreeps': stub('young') });
    // Share the collapsed room's state with the second harness.
    Object.assign(h2.context.Game, g.Game);
    h2.context.Memory = g.Memory;
    h2.context.RESOURCE_ENERGY = 'energy';
    g.Game.flags.E14N18PowerPickup = { pos: { roomName: 'E15N18' } };
    h2.context.Game.flags = g.Game.flags;
    h2.context.Game.creeps = g.Game.creeps;
    const spawning = h2.load('system.spawning');
    spawning.processSpawnCommands(spawn, room, 1, null);
    assert.deepEqual(calls.map(c => c[0]), ['room'], 'only the room staffing ran');

    // Observer: a reserved neighbour does not pull a harasser out of a collapsing room.
    calls.length = 0;
    const observed = { name: 'E15N18', controller: { reservation: { username: 'rival' } }, find: () => [] };
    h2.context.Memory.whiteList = [];
    h2.load('system.observers').handleHarasserOperations(room, observed, 'E14N18', 'E15N18');
    assert.deepEqual(calls, []);
});

// shard3 E29N43: mid migration, a power spawn and an extension site untouched for days with 100k
// stored. Only mules built there, and only once every spawn and extension was full.
test('a room on links with construction sites keeps dedicated builders', () => {
    const { h, g, room } = collapsed();
    const sites = [];
    room.find = (type) => (type === g.FIND_MY_CONSTRUCTION_SITES ? sites : []);
    const spawns = h.load('spawn.BuildCreeps5');
    const max = () => { g.Game.time++; return spawns.builderMax(room); };
    assert.equal(max(), 0, 'nothing to build');
    sites.push({ progress: 38077, progressTotal: 100000 }, { progress: 540, progressTotal: 3000 });
    room.storage.store.energy = 99454;
    assert.equal(max(), 2, 'over 20k of work left and 50k stored');
    room.storage.store.energy = 30000;
    assert.equal(max(), 1, 'under 50k stored: one');
    room.storage.store.energy = 15000;
    assert.equal(max(), 0, 'under 20k stored: none');
    sites.splice(0, 1);
    room.storage.store.energy = 99454;
    assert.equal(max(), 1, 'a small site: one');
});

test('with its essentials staffed, the room spawns a builder for its sites', () => {
    const { h, g, room, spawn, roomCreeps, orders } = collapsed({ creeps: ['distributor', 'supplier', 'miner', 'miner', 'mule'], energy: 12900 });
    const find = room.find;
    room.find = (type, opts) => (type === g.FIND_MY_CONSTRUCTION_SITES ? [{ progress: 0, progressTotal: 100000 }] : find(type, opts));
    h.load('spawn.state');
    g.isSpawnBusy = () => false;
    g.setSpawnBusy = () => {};
    h.load('spawn.BuildCreeps5').run(spawn, room, roomCreeps, 1);
    assert.deepEqual(orders.map(o => o.role), ['builder'], JSON.stringify(orders));
});

// shardSeason W24N8: a room with a storage but no links runs on harvesters (spawn.BuildCreeps). The
// storage miner was required there too, so every scout and remote creep stood down for good.
test('before links, a harvester is the room miner essential; on links, a storage miner', () => {
    const { h, g, room } = collapsed({ creeps: ['distributor', 'supplier', 'harvester'] });
    g.Memory.RoomsAt5 = [];
    const essentials = h.load('spawn.essentials');
    assert.deepEqual(plain(essentials.missing(room)), []);
    g.Game.time++;
    g.Memory.RoomsAt5 = ['E14N18'];
    const linked = collapsed({ creeps: ['distributor', 'supplier', 'harvester'] });
    assert.deepEqual(plain(linked.h.load('spawn.essentials').missing(linked.room)), ['miner']);
});

// shardX E19N44 (2026-12-22): its operator (OPERATE_EXTENSION 5) set distributorMax and muleMax to 0; with every other role
// staffed nothing was "short", so the refill creep that spawn.essentials waits for was never ordered, nor its attack squads.
test('an operator room with every other role staffed still orders the refill creep it lacks', () => {
    const { h, g, room, spawn, roomCreeps, orders } = collapsed({ energy: 12900,
        creeps: ['miner', 'miner', 'supplier', 'repair', 'repair', 'repair', 'labWorker', 'upgrader', 'upgrader', 'salvager', 'scraper', 'builder', 'builder', 'upSupplier'] });
    g.PWR_OPERATE_EXTENSION = 6; g.PWR_REGEN_SOURCE = 13;
    g.Game.powerCreeps = { Op: { name: 'Op', room, memory: { homeRoom: 'E14N18' }, ticksToLive: 4000, powers: { 6: { level: 5 } } } };
    roomCreeps[1].memory.jobSpecific = 'upgradeMiner';
    h.load('spawn.state');
    g.isSpawnBusy = () => false;
    h.load('spawn.BuildCreeps5').run(spawn, room, roomCreeps, 1);
    assert.deepEqual(orders.map(o => o.role), ['distributor']);
});

test('a nuke coming: repairers of the largest body right after the essentials, whatever the usual count', () => {
    const { h, g, room, spawn, roomCreeps, orders } = collapsed({ energy: 12900, creeps: ['miner', 'supplier', 'distributor', 'mule'] });
    const find = room.find, extension = { id: 'x', structureType: g.STRUCTURE_EXTENSION, my: true, hits: 1000, pos: { x: 25, y: 25 } };
    let nukes = [{ id: 'n', pos: { x: 25, y: 25 }, timeToLand: 40000 }];
    room.find = (type, o) => (type === g.FIND_NUKES ? nukes : type === g.FIND_STRUCTURES && !(o && o.filter) ? find(type, o).filter(s => s.pos).concat(extension) : find(type, o));
    h.load('spawn.state');
    g.isSpawnBusy = () => false;
    h.load('spawn.BuildCreeps5').run(spawn, room, roomCreeps, 1);
    assert.equal(orders[0].role, 'repair');
    assert.equal(orders[0].body.filter(p => p === 'work').length, 16);
    nukes = [];
    orders.length = 0;
    g.Game.time++;
    h.load('spawn.BuildCreeps5').run(spawn, room, roomCreeps, 1);
    assert.notEqual(orders[0] && orders[0].role, 'repair');
});
