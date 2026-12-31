const test = require('node:test');
const assert = require('node:assert/strict');
const { harness, plain } = require('./harness');

const COST = { MOVE: 50, WORK: 100, CARRY: 50, move: 50, work: 100, carry: 50 };

function load() {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    g.BODYPART_COST = COST;
    return { h, g, build: h.load('spawn.BuildCreeps') };
}

test('harvester bodies never cost more than the energy they are sized for (they used to cost 50 more)', () => {
    const { build } = load();
    const cost = body => body.reduce((n, p) => n + COST[p], 0);
    for (let energy = 200; energy <= 1300; energy += 50) {
        const body = build.getMinerConfig(energy, 5, 0);
        assert.ok(cost(body) <= energy, energy + ': ' + body.join(',') + ' costs ' + cost(body));
    }
    assert.deepEqual(plain(build.getMinerConfig(400, 5, 0)), ['work', 'work', 'work', 'carry', 'move'], '400 exactly (it used to ask for 450)');
});

test('a young room with only visiting helpers and 400 energy spawns its harvester (shardX E29N36)', () => {
    const { g, build } = load();
    const spawned = [];
    g.Memory.sourceList = { NEW: ['s1', 's2'] };
    g.Memory.CurrentRoomEnergy = ['NEW', 400];
    g.Memory.autoBuildRooms = [];
    g.setSpawnBusy = () => {};
    const room = { name: 'NEW', energyAvailable: 400, energyCapacityAvailable: 400, controller: { level: 2 }, find: () => [] };
    const spawn = { name: 'S', pos: { isNearTo: () => false },
        spawnCreep: (body, name, opts) => { spawned.push([body.reduce((n, p) => n + COST[p], 0), opts.memory.priority]); return g.OK; } };
    // The room's creeps: two helpers and a guard from elsewhere, none of its own.
    const visitors = [{ memory: { priority: 'helper', homeRoom: 'E32N39' } }, { memory: { priority: 'helper', homeRoom: 'E32N39' } },
        { memory: { priority: 'roomGuard', homeRoom: 'E32N39' } }];
    build.run(spawn, [], room, visitors, 1);
    assert.equal(spawned.length, 1);
    assert.equal(spawned[0][1], 'harvester');
    assert.ok(spawned[0][0] <= 400, 'within the 400 on hand');
});

test('with less energy on hand than full capacity, it spawns a smaller body now instead of waiting', () => {
    const { g, build } = load();
    const spawned = [];
    g.Memory.sourceList = { NEW: ['s1', 's2'] };
    g.Memory.CurrentRoomEnergy = ['NEW', 250];
    g.Memory.autoBuildRooms = [];
    g.setSpawnBusy = () => {};
    const room = { name: 'NEW', energyAvailable: 250, energyCapacityAvailable: 550, controller: { level: 2 }, find: () => [] };
    const spawn = { name: 'S', pos: { isNearTo: () => false },
        spawnCreep: (body) => { spawned.push(body.reduce((n, p) => n + COST[p], 0)); return g.OK; } };
    build.run(spawn, [], room, [{ memory: { priority: 'harvester', homeRoom: 'NEW', sourceLocation: 's1' } }], 1);
    assert.equal(spawned.length, 1, 'not waiting for the 550 capacity');
    assert.ok(spawned[0] <= 250);
});
function wallRoom({wall=true,wallX=11,repairer=false,visitor=false,focus=false,energy=400}={}) {
    const {h,g,build}=load(),spawned=[];
    g.Memory.sourceList={NEW:['s1','s2']};g.Memory.CurrentRoomEnergy=['NEW',energy];g.Memory.autoBuildRooms=[];g.setSpawnBusy=()=>{};
    if(focus)g.Game.flags.NEWupFocus={};
    const walls=wall?[{id:'wall',structureType:g.STRUCTURE_WALL,pos:{x:wallX,y:10},hits:50000,hitsMax:300000000}]:[];
    const room={name:'NEW',controller:{my:true,level:2,pos:{x:10,y:10}},energyAvailable:energy,energyCapacityAvailable:800,
        find:type=>type===g.FIND_STRUCTURES?walls:[]};
    const residents=[['harvester','s1'],['harvester','s2'],['distributor'],['upgrader']].map(([priority,sourceLocation])=>({memory:{priority,sourceLocation,homeRoom:'NEW'}}));
    if(repairer||visitor)residents.push({memory:{priority:'repair',homeRoom:visitor?'OTHER':'NEW'}});
    const spawn={name:'S',pos:{isNearTo:()=>false},spawnCreep:(body,name,opts)=>{spawned.push({body:plain(body),role:opts.memory.priority});return g.OK;}};
    build.run(spawn,[],room,residents,1);
    return {h,g,spawned,room,walls};
}
test('young controller enclosures maintain one local repairer, including during upgrade focus',()=>{
    assert.equal(wallRoom().spawned[0].role,'repair');
    assert.equal(wallRoom({focus:true}).spawned[0].role,'repair');
    assert.equal(wallRoom({visitor:true}).spawned[0].role,'repair');
    assert.notEqual(wallRoom({repairer:true}).spawned[0].role,'repair');
    assert.notEqual(wallRoom({wall:false}).spawned[0].role,'repair');
    assert.notEqual(wallRoom({wallX:20}).spawned[0].role,'repair');
});
test('controller-wall repairers have usable affordable bodies at low energy budgets',()=>{
    for(let energy=200;energy<=800;energy+=50){
        const {spawned}=wallRoom({energy});assert.equal(spawned[0].role,'repair');
        for(const part of ['work','carry','move'])assert.ok(spawned[0].body.includes(part));
        assert.ok(spawned[0].body.reduce((n,p)=>n+COST[p],0)<=energy);
    }
});
test('young repairers keep strengthening the weakest controller wall beyond helper hit limits',()=>{
    const {h,g,room,walls}=wallRoom();
    walls.push({id:'other',structureType:g.STRUCTURE_WALL,pos:{x:10,y:11},hits:60000,hitsMax:300000000});
    const repaired=[];
    g.Game.getObjectById=id=>walls.find(w=>w.id===id);
    const creep={id:'repairer',room,memory:{priority:'repair',homeRoom:'NEW',structureTarget:'other',deathWarn:0},ticksToLive:1000,
        carry:{energy:100},carryCapacity:100,getActiveBodyparts:()=>1,
        pos:{lookFor:()=>[],findInRange:()=>[]},repair:target=>{repaired.push(target.id);return g.OK;}};
    h.load('creep.workV2').run(creep,25);assert.equal(repaired[0],'wall');
    walls[0].hits=70000;g.Game.time++;h.load('creep.workV2').run(creep,25);assert.equal(repaired[1],'other');
    assert.equal(h.load('creep.registry').tierOf(creep),'essential');
});

// A young room for the staffing pass: structures, sources and residents as given.
function staffRoom({ residents = [], structures = [], sources = [], storage, energy = 800, level = 3, sites = 0, flags = {}, containers = true, cap, slots, before } = {}) {
    const { h, g, build } = load(), spawned = [];
    // A container beside each source (the miners' economy), unless the room is still bootstrapping.
    if (containers) structures = structures.concat(sources.map(src => ({ structureType: 'container', hits: 250000, hitsMax: 250000, store: { energy: 0 }, pos: near(src.pos.x + 1, src.pos.y) })));
    g.Memory.sourceList = { NEW: sources.map(s => s.id) };
    g.Memory.CurrentRoomEnergy = ['NEW', energy];
    g.Memory.autoBuildRooms = ['NEW'];
    g.setSpawnBusy = () => {};
    Object.assign(g.Game.flags, flags);
    const objects = {};
    for (const s of sources) objects[s.id] = s;
    g.Game.getObjectById = id => objects[id];
    const room = { name: 'NEW', storage, energyAvailable: energy, energyCapacityAvailable: cap || energy, controller: { my: true, level, pos: { x: 40, y: 40 } },
        // slots: open tiles round each source (the first ones clockwise), the rest walls.
        getTerrain: () => ({ get: (x, y) => {
            if (!slots) return 0;
            for (const src of sources) {
                const ring = [[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0]];
                const i = ring.findIndex(([dx, dy]) => src.pos.x + dx === x && src.pos.y + dy === y);
                if (i >= 0) return i < slots ? 0 : g.TERRAIN_MASK_WALL;
            }
            return 0;
        } }),
        find: type => type === g.FIND_STRUCTURES || type === g.FIND_MY_STRUCTURES ? structures :
            type === g.FIND_CONSTRUCTION_SITES ? Array(sites).fill({}) : [] };
    for (const s of sources) s.room = room;
    for (const s of structures) {
        s.room = room;
        if (!s.structureType.startsWith('STRUCTURE_')) s.structureType = g['STRUCTURE_' + s.structureType.toUpperCase()];
        if (s.store && s.store.energy !== undefined) s.store[g.RESOURCE_ENERGY] = s.store.energy;
    }
    const spawn = { name: 'S', pos: { isNearTo: () => false },
        spawnCreep: (body, name, opts) => { spawned.push({ role: opts.memory.priority, source: opts.memory.sourceLocation, body: plain(body) }); return g.OK; } };
    if (before) before(h, g);
    const placed = residents.map(r => Object.assign({}, r, { memory: Object.assign({ homeRoom: 'NEW' }, r.memory) }));
    build.run(spawn, [], room, placed, 1);
    return { spawned, g, placed, h, build };
}
const near = (x, y) => ({ inRangeTo: (p, r) => Math.max(Math.abs(p.x - x), Math.abs(p.y - y)) <= r, x, y });
const source = (id, x, y) => ({ id, pos: Object.assign(near(x, y), { x, y }) });
const worker = (priority, work = 5, extra = {}) => ({ memory: Object.assign({ priority }, extra), getActiveBodyparts: t => (t === 'work' || t === 'WORK' ? work : 1) });
// A distributor at the size the room affords (a small one gets a full-size second one).
const dist = () => ({ memory: { priority: 'distributor' }, getActiveBodyparts: t => (t === 'carry' || t === 'CARRY' ? 8 : 0) });

test('a source gets more harvesters until it has 5 WORK (small early bodies); then none', () => {
    const s1 = source('s1', 10, 10), s2 = source('s2', 30, 30);
    let r = staffRoom({ sources: [s1, s2], energy: 300, level: 1, residents: [worker('harvester', 2, { sourceLocation: 's1' }), worker('harvester', 5, { sourceLocation: 's2' })] });
    assert.equal(r.spawned[0].role, 'harvester');
    assert.equal(r.spawned[0].source, 's1', 'the source short of WORK gets a second harvester');
    r = staffRoom({ sources: [s1, s2], residents: [worker('harvester', 5, { sourceLocation: 's1' }), worker('harvester', 5, { sourceLocation: 's2' }), dist(), worker('upgrader'), worker('builder', 4), worker('builder', 4)] });
    assert.ok(!r.spawned.some(c => c.role === 'harvester'), 'both sources at 5 WORK: ' + JSON.stringify(r.spawned));
});

test('no supplier before the storage (it only takes from the storage), even with a Supply flag', () => {
    const s1 = source('s1', 10, 10);
    const residents = [worker('harvester', 5, { sourceLocation: 's1' }), dist(), worker('upgrader'), worker('builder', 4), worker('builder', 4)];
    const tower = { structureType: 'tower', hits: 3000, hitsMax: 3000, pos: near(20, 20) };
    let r = staffRoom({ sources: [s1], residents, structures: [tower], flags: { NEWSupply: { pos: { isNearTo: () => false } } } });
    assert.ok(!r.spawned.some(c => c.role === 'supplier'), JSON.stringify(r.spawned));
    r = staffRoom({ sources: [s1], residents, structures: [tower], storage: { store: { energy: 1000 } }, level: 4 });
    assert.equal(r.spawned[0].role, 'supplier', 'storage and towers: the supplier feeds the towers');
});

test('decaying roads and walls alone spawn no repairer; a damaged spawn or a half-broken container does', () => {
    const s1 = source('s1', 10, 10);
    const residents = [worker('harvester', 5, { sourceLocation: 's1' }), dist(), worker('upgrader'), worker('builder', 4), worker('builder', 4)];
    const road = { structureType: 'road', hits: 1000, hitsMax: 5000, pos: near(5, 5) };
    const rampart = { structureType: 'rampart', hits: 1000, hitsMax: 300000, pos: near(6, 6) };
    const container = { structureType: 'container', hits: 200000, hitsMax: 250000, store: { energy: 0 }, pos: near(11, 11) };
    let r = staffRoom({ sources: [s1], residents, structures: [road, rampart, container] });
    assert.ok(!r.spawned.some(c => c.role === 'repair'), JSON.stringify(r.spawned));
    r = staffRoom({ sources: [s1], residents, structures: [road, Object.assign({}, container, { hits: 100000 })] });
    assert.equal(r.spawned[0].role, 'repair');
});

test('before links: one dedicated upgrader always (first after harvesters and distributors), workers for the rest; helpers stand in for workers', () => {
    const s1 = source('s1', 10, 10);
    const base = [worker('harvester', 5, { sourceLocation: 's1' }), dist()];
    const helper = worker('helper', 8, { destination: 'NEW', homeRoom: 'E1N1' });
    let r = staffRoom({ sources: [s1], residents: base, sites: 3 });
    assert.equal(r.spawned[0].role, 'upgrader', 'the upgrader first');
    r = staffRoom({ sources: [s1], residents: base.concat([worker('upgrader')]), sites: 3 });
    assert.equal(r.spawned[0].role, 'builder', 'then workers');
    assert.equal(r.spawned[0].body.filter(p => p === 'work').length, 4, 'sized to the room: 4 WORK at 800');
    r = staffRoom({ sources: [s1], residents: base.concat([worker('upgrader'), worker('upgrader'), worker('builder', 4), worker('builder', 4)]) });
    assert.ok(!r.spawned.some(c => c.role === 'upgrader'), 'one is enough: ' + JSON.stringify(r.spawned));
    r = staffRoom({ sources: [s1], residents: base.concat([worker('upgrader'), worker('builder', 4), helper, helper, helper]), sites: 3 });
    assert.equal(r.spawned.length, 0, 'helpers cover the second worker: ' + JSON.stringify(r.spawned));
});

test('energy waiting (containers, dropped, storage) adds a worker per 3,000', () => {
    const s1 = source('s1', 10, 10);
    const residents = [worker('harvester', 5, { sourceLocation: 's1' }), dist(), worker('upgrader'), worker('builder', 4), worker('builder', 4)];
    const container = { structureType: 'container', hits: 250000, hitsMax: 250000, store: { energy: 300 }, pos: near(11, 11) };
    let r = staffRoom({ sources: [s1], residents, structures: [container] });
    assert.equal(r.spawned.length, 0, '2 workers of 4 WORK for one source: enough');
    r = staffRoom({ sources: [s1], residents, structures: [Object.assign({}, container, { store: { energy: 3500 } })] });
    assert.equal(r.spawned[0].role, 'builder', 'energy piling up: one more worker');
});

test('the rampart shell over the spawn is repaired up to its cap; ramparts off the shell are not', () => {
    const s1 = source('s1', 10, 10);
    const residents = [worker('harvester', 5, { sourceLocation: 's1' }), dist(), worker('upgrader'), worker('builder', 4), worker('builder', 4)];
    const spawn = () => ({ structureType: 'spawn', my: true, hits: 5000, hitsMax: 5000, pos: near(20, 20) });
    const rampart = hits => ({ structureType: 'rampart', my: true, hits, hitsMax: 1000000, pos: near(20, 20) });
    let r = staffRoom({ sources: [s1], residents, structures: [spawn(), rampart(1000)] });
    assert.equal(r.spawned[0] && r.spawned[0].role, 'repair', 'shell rampart at 1000: repairer');
    r = staffRoom({ sources: [s1], residents, structures: [spawn(), rampart(60000)] });
    assert.ok(!r.spawned.some(c => c.role === 'repair'), 'at the 50k cap: none');
    r = staffRoom({ sources: [s1], residents, structures: [spawn(), Object.assign(rampart(1000), { pos: near(30, 30) })] });
    assert.ok(!r.spawned.some(c => c.role === 'repair'), 'a rampart off the shell: none');
});

test('bootstrap (no storage, no source container): carrying 5-part harvesters, at most 3 per source, nothing cut down, no distributor or upgrader', () => {
    const s1 = source('s1', 10, 10), s2 = source('s2', 30, 30);
    const r = n => staffRoom({ sources: [s1, s2], energy: n, level: 1, containers: false, residents: [] .concat(
        [carryless('s1'), carryless('s1')]) });
const carryless = id => Object.assign(worker('harvester', 1, { sourceLocation: id }), { getActiveBodyparts: t => (t === 'work' ? 1 : 0) });
    // Two carry-less [MOVE, WORK] harvesters at s1 don't count: s1 (or s2) gets a carrying one.
    let out = r(300);
    assert.equal(out.spawned[0].role, 'harvester');
    assert.deepEqual(out.spawned[0].body.map(p => p[0]).join(''), 'wccmm', 'the 300-energy default unit');
    assert.equal(out.spawned[0].source, 's1', 'its two [MOVE, WORK] harvesters cannot carry, so s1 still gets a carrier');
    out = r(150);
    assert.equal(out.spawned.length, 0, 'at 150 it waits instead of making a creep that cannot carry');
    // Three carriers on each source: no more harvesters, and no distributor/upgrader either.
    const carriers = [];
    for (const id of ['s1', 's2']) for (let i = 0; i < 3; i++) carriers.push(Object.assign(worker('harvester', 1, { sourceLocation: id }), { getActiveBodyparts: () => 1 }));
    out = staffRoom({ sources: [s1, s2], energy: 800, level: 2, containers: false, residents: carriers });
    assert.equal(out.spawned.length, 0, JSON.stringify(out.spawned));
});

test('bootstrap bodies scale by whole blocks, up to 3', () => {
    const { build } = load();
    assert.equal(build.getBootstrapConfig(299).length, 0);
    assert.equal(build.getBootstrapConfig(550).length, 5);
    assert.equal(build.getBootstrapConfig(1300).length, 15);
});

// shardSeason W24N8: harvesters sized to the energy on hand came out at 1 WORK (one with no CARRY),
// filled every tile at their source and kept it a third mined: income 13 a tick of 20.
test('a harvester replacement waits for full size while energy still comes in; without income it takes what fits', () => {
    const s1 = source('h1', 10, 10), s2 = source('h2', 30, 30);
    const others = [worker('harvester', 5, { sourceLocation: 'h2' }), dist(), worker('upgrader'), worker('builder', 4)];
    let r = staffRoom({ sources: [s1, s2], energy: 300, cap: 1350, level: 5, residents: others });
    assert.deepEqual(r.spawned, [], 'saving up: ' + JSON.stringify(r.spawned));
    r = staffRoom({ sources: [s1, s2], energy: 800, cap: 1350, level: 5, residents: others });
    assert.equal(r.spawned[0].role, 'harvester');
    assert.equal(r.spawned[0].body.filter(p => p === 'work').length, 5, 'full size: ' + r.spawned[0].body);
    // Nothing else harvesting: whatever fits now.
    r = staffRoom({ sources: [s1, s2], energy: 300, cap: 1350, level: 5, residents: [dist()] });
    assert.equal(r.spawned[0].role, 'harvester');
    assert.ok(r.spawned[0].body.includes('carry'));
});

test('a harvester is never made without CARRY (it would drop all it mines)', () => {
    const s1 = source('c1', 10, 10);
    const r = staffRoom({ sources: [s1], energy: 150, cap: 1350, level: 5, residents: [dist()] });
    assert.deepEqual(r.spawned, [], JSON.stringify(r.spawned));
});

test('undersized harvesters filling every tile at a source: the smallest makes way for a full one when affordable', () => {
    const s1 = source('w1', 10, 10), s2 = source('w2', 30, 30);
    const small = [1, 1, 1, 1].map((w, i) => Object.assign(worker('harvester', w, { sourceLocation: 'w1' }), { name: 'tiny' + i }));
    let gone = [];
    const residents = small.map(c => Object.assign(c, { suicide() { gone.push(c.name); } }))
        .concat([worker('harvester', 5, { sourceLocation: 'w2' }), dist(), worker('upgrader'), worker('builder', 4)]);
    let r = staffRoom({ sources: [s1, s2], energy: 1350, cap: 1350, level: 5, slots: 4, residents });
    assert.equal(r.spawned[0].role, 'harvester', JSON.stringify(r.spawned));
    assert.equal(r.spawned[0].source, 'w1');
    assert.equal(r.spawned[0].body.filter(p => p === 'work').length, 5);
    assert.equal(gone.length, 1, 'one tiny harvester retired');
    gone = [];
    r = staffRoom({ sources: [s1, s2], energy: 500, cap: 1350, level: 5, slots: 4, residents });
    assert.equal(gone.length, 0, 'not before a full one is affordable');
    assert.ok(!r.spawned.some(c => c.role === 'harvester'));
});

// shardSeason W24N8: energy in the storage, a harvester bringing more, but no distributor: every
// body after that came out at what the spawn regenerates.
test('harvesters at work and energy stored but no distributor: the distributor comes first', () => {
    const s1 = source('d1', 10, 10), s2 = source('d2', 30, 30);
    const storage = { id: 'st', structureType: 'storage', store: { energy: 999, RESOURCE_ENERGY: 999 }, pos: near(20, 20) };
    const r = staffRoom({ sources: [s1, s2], energy: 130, cap: 1350, level: 5, storage,
        residents: [worker('harvester', 2, { sourceLocation: 'd1' })] });
    assert.equal(r.spawned[0] && r.spawned[0].role, 'distributor', JSON.stringify(r.spawned));
});

// shardSeason E18S22 (RCL2, 550 capacity): a full harvester is 4 WORK, and the 5-WORK rule gave a
// source with a container a second one that stood beside it spilling energy.
test('a source with a container keeps one harvester once it has 4 WORK; a smaller one still gets help', () => {
    const s1 = source('e1', 10, 10), s2 = source('e2', 30, 30);
    const rest = [dist(), worker('upgrader'), worker('builder', 4), worker('builder', 4), worker('builder', 4)];
    let r = staffRoom({ sources: [s1, s2], energy: 550, level: 2,
        residents: [worker('harvester', 4, { sourceLocation: 'e1' }), worker('harvester', 4, { sourceLocation: 'e2' })].concat(rest) });
    assert.ok(!r.spawned.some(c => c.role === 'harvester'), 'two 4-WORK container miners are enough: ' + JSON.stringify(r.spawned));
    r = staffRoom({ sources: [s1, s2], energy: 550, level: 2,
        residents: [worker('harvester', 3, { sourceLocation: 'e1' }), worker('harvester', 4, { sourceLocation: 'e2' })].concat(rest) });
    assert.equal(r.spawned[0] && r.spawned[0].source, 'e1', '3 WORK: a second one');
});

test('a harvester near death is replaced at its source (it no longer counts)', () => {
    const s1 = source('n1', 10, 10), s2 = source('n2', 30, 30);
    const r = staffRoom({ sources: [s1, s2], energy: 550, level: 2,
        residents: [worker('harvesterNearDeath', 4, { sourceLocation: 'n1' }), worker('harvester', 4, { sourceLocation: 'n2' }), dist(), worker('upgrader')] });
    assert.equal(r.spawned[0].role, 'harvester');
    assert.equal(r.spawned[0].source, 'n1');
});

test('replacement warning: spawn time + the walk + a margin, measured on arrival', () => {
    const { g, build } = load();
    const body = ['work', 'work', 'work', 'work', 'carry', 'move', 'move'];
    // 11 tiles at 2 ticks a tile (4 WORK, 2 MOVE, empty CARRY): 22; spawn 7 x 3 = 21; margin 15.
    assert.equal(build.estimateTravel(body, { x: 8, y: 29 }, { x: 19, y: 35 }), 22);
    assert.equal(build.replaceWarn(body, 22), 58);
    assert.equal(build.estimateTravel(['work', 'carry', 'move'], undefined, { x: 1, y: 1 }), 0, 'no position: no walk');
    // A fresh creep: its age is the walk.
    const fresh = { memory: {}, body: body.map(type => ({ type })), ticksToLive: 1460, pos: { x: 19, y: 35 } };
    build.noteArrival(fresh, { x: 8, y: 29 });
    assert.equal(fresh.memory.travel, 40);
    assert.equal(fresh.memory.deathWarn, 21 + 40 + 15);
    // One from before (old): estimated from the spawn instead.
    const old = { memory: { deathWarn: 42 }, body: body.map(type => ({ type })), ticksToLive: 300, pos: { x: 19, y: 35 } };
    build.noteArrival(old, { x: 8, y: 29 });
    assert.equal(old.memory.deathWarn, 58);
    // Measured once only.
    old.ticksToLive = 1490; build.noteArrival(old, { x: 8, y: 29 });
    assert.equal(old.memory.deathWarn, 58);
});

const idleDist = (idle, ttl) => ({ memory: { priority: 'distributor', idle }, ticksToLive: ttl, getActiveBodyparts: t => (t === 'carry' || t === 'CARRY' ? 8 : 0) });
const lossy = h => { h.load('system.energyFlow').staffing = () => ({ extraDistributor: true, workers: 1 }); };

test('income lost on the ground adds a distributor only while every one is busy; idle extras are recycled', () => {
    const s1 = source('i1', 10, 10), s2 = source('i2', 30, 30);
    const miners = [worker('harvester', 5, { sourceLocation: 'i1' }), worker('harvester', 5, { sourceLocation: 'i2' }), worker('upgrader')];
    // E18S22: three loaded distributors waiting by the full spawn.
    let r = staffRoom({ sources: [s1, s2], energy: 800, level: 3, before: lossy,
        residents: miners.concat([idleDist(0.9, 900), idleDist(0.9, 600), idleDist(0.9, 1200)]) });
    assert.ok(!r.spawned.some(c => c.role === 'distributor'), JSON.stringify(r.spawned));
    const marked = r.placed.filter(c => c.memory.recycle);
    assert.equal(marked.length, 1, 'one at a time');
    assert.equal(marked[0].ticksToLive, 600, 'the oldest');
    // Kept busy: the extra one.
    r = staffRoom({ sources: [s1, s2], energy: 800, level: 3, before: lossy, residents: miners.concat([idleDist(0.1, 900)]) });
    assert.equal(r.spawned[0] && r.spawned[0].role, 'distributor', JSON.stringify(r.spawned));
    // A new one without data counts as idle.
    r = staffRoom({ sources: [s1, s2], energy: 800, level: 3, before: lossy, residents: miners.concat([idleDist(undefined, 1499)]) });
    assert.ok(!r.spawned.some(c => c.role === 'distributor'));
    assert.ok(!r.placed.some(c => c.memory.recycle), 'the only one is never recycled');
});

test('distributor idle share: waiting loaded with the extensions full counts, delivering does not', () => {
    const { h, g } = load();
    const dist = h.load('creep.distributor');
    const room = { energyAvailable: 550, energyCapacityAvailable: 550 };
    const creep = { room, memory: {}, store: { getUsedCapacity: () => 250 } };
    dist.trackIdle(creep);
    assert.equal(creep.memory.idle, 1, 'starts idle');
    room.energyAvailable = 300;
    for (let i = 0; i < 40; i++) dist.trackIdle(creep);
    assert.ok(creep.memory.idle < 0.5, 'busy: ' + creep.memory.idle);
    room.storage = {};
    dist.trackIdle(creep);
    assert.equal(creep.memory.idle, undefined, 'not tracked with a storage');
});

// Pre-storage upgraders from income and the stock in containers and on the floor (E18S22: income
// 14.8, spawning 4.4, both source containers full).
function stockRoom(g, name, { containers = [], dropped = [], cap = 550, storage } = {}) {
    const structures = containers.map(e => ({ structureType: g.STRUCTURE_CONTAINER, store: { [g.RESOURCE_ENERGY]: e } }));
    const piles = dropped.map(amount => ({ resourceType: g.RESOURCE_ENERGY, amount }));
    return { name, storage, energyCapacityAvailable: cap, controller: { my: true, level: 2 },
        find: type => (type === g.FIND_STRUCTURES ? structures : type === g.FIND_DROPPED_RESOURCES ? piles : []) };
}

test('pre-storage upgraders: one, plus what income and the container/floor stock leave after the workers', () => {
    const { h, g, build } = load();
    const flow = h.load('system.energyFlow');
    // 550 capacity: 2-WORK upgraders and workers, 1.6 a tick each at 80% duty (workers 2.4 while building).
    assert.equal(build.stockEnergy(stockRoom(g, 'A', { containers: [2000, 2000], dropped: [150, 50] })), 4200);
    // No income data yet: only the stock above two refills (1,100), over 750 ticks: 3.9 -> 2 more.
    flow.budget = () => null;
    assert.equal(build.youngUpgraders(stockRoom(g, 'B', { containers: [2000, 2000] }), 3, false), 3);
    assert.equal(build.youngUpgraders(stockRoom(g, 'C', { containers: [500, 300] }), 3, false), 1, 'under the buffer: just the one');
    // E18S22: 10.4 to spend from income, 3 workers with no sites (upgrading, 4.8): 1.6 + 4.8 used, 4.0 left -> 2 more.
    flow.budget = () => 10.4;
    assert.equal(build.youngUpgraders(stockRoom(g, 'D', { containers: [400, 300] }), 3, false), 3);
    // ...and the full containers on top: 3.9 more -> 4 more.
    assert.equal(build.youngUpgraders(stockRoom(g, 'E', { containers: [2000, 2000] }), 3, false), 5);
    // Building: the workers take 7.2 of it.
    assert.equal(build.youngUpgraders(stockRoom(g, 'F', { containers: [400, 300] }), 3, true), 1);
    // Never more than 6; never fewer than 1; one with a storage.
    flow.budget = () => 100;
    assert.equal(build.youngUpgraders(stockRoom(g, 'G'), 1, false), 6);
    flow.budget = () => -5;
    assert.equal(build.youngUpgraders(stockRoom(g, 'H'), 3, false), 1);
    flow.budget = () => 100;
    assert.equal(build.youngUpgraders(stockRoom(g, 'I', { storage: {} }), 1, false), 1);
});

test('full source containers and no sites: the young spawner orders another upgrader', () => {
    const s1 = source('u1', 10, 10), s2 = source('u2', 30, 30);
    const full = [s1, s2].map(src => ({ structureType: 'container', hits: 250000, hitsMax: 250000, store: { energy: 2000 }, pos: near(src.pos.x - 1, src.pos.y) }));
    const residents = [worker('harvester', 4, { sourceLocation: 'u1' }), worker('harvester', 4, { sourceLocation: 'u2' }), dist(), worker('upgrader'),
        worker('builder', 2), worker('builder', 2), worker('builder', 2)];
    const before = h => {
        const flow = h.load('system.energyFlow');
        flow.budget = () => 10.4;
        flow.staffing = () => ({ workers: 3 });
    };
    const r = staffRoom({ sources: [s1, s2], structures: full, energy: 550, level: 2, before, residents });
    assert.equal(r.spawned[0] && r.spawned[0].role, 'upgrader', JSON.stringify(r.spawned));
});

// Young rooms run distributors through creep.workV2: the idle share and recycling have to run there
// (they were only in creep.distributor, so E18S22 kept its three idle ones).
test('young-room distributors (workV2) track their idle share and recycle when marked', () => {
    const { h, g } = load();
    const recycled = [];
    const spawn = { id: 'sp', recycleCreep: c => { recycled.push(c.name); return g.OK; } };
    g.Game.getObjectById = id => (id === 'sp' ? spawn : null);
    const room = { name: 'NEW', energyAvailable: 550, energyCapacityAvailable: 550, find: () => [] };
    const mk = (name, memory, used) => ({ name, room, memory: Object.assign({ priority: 'distributor', homeRoom: 'NEW', fromSpawn: 'sp', deathWarn: 0 }, memory),
        ticksToLive: 1000, carry: { energy: used }, carryCapacity: 250,
        store: { getUsedCapacity: () => used, [g.RESOURCE_ENERGY]: used }, pos: { lookFor: () => [], findInRange: () => [] } });
    const marked = mk('spare', { recycle: true, idle: 0.9 }, 0);
    h.load('creep.workV2').run(marked, 25);
    assert.deepEqual(recycled, ['spare']);
    assert.ok(marked.memory.idle < 0.9 + 1e-9, 'tracked');
    const waiting = mk('loaded', {}, 250);
    try { h.load('creep.workV2').run(waiting, 25); } catch (e) { /* the delivery path needs more of the room; only the tracking matters here */ }
    assert.equal(waiting.memory.idle, 1, 'loaded with the extensions full: idle');
});

// shardSeason E18S22 at RCL3: the spawner saved for a 600-energy miner for source B while the
// workers, upgraders and repairer took every bit of the one small harvester's income.
test('saving for a miner: spenders take no energy until the spawn has it (no storage)', () => {
    const s1 = source('x1', 10, 10), s2 = source('x2', 30, 30);
    const residents = [worker('harvester', 2, { sourceLocation: 'x1' }), dist(), worker('upgrader', 2), worker('builder', 2)];
    const r = staffRoom({ sources: [s1, s2], energy: 111, cap: 600, level: 3, residents });
    assert.deepEqual(r.spawned, [], 'saving up for the full miner');
    assert.ok(r.build.energyHeld('NEW'), 'held while it saves');
    const { g, h } = r;
    g.ERR_BUSY = -4;
    const container = { id: 'cont', structureType: g.STRUCTURE_CONTAINER, store: { [g.RESOURCE_ENERGY]: 500, energy: 500 }, pos: { x: 11, y: 10 } };
    g.Game.getObjectById = id => (id === 'cont' ? container : null);
    const took = [];
    const room = { name: 'NEW', energyAvailable: 111, energyCapacityAvailable: 600, controller: { my: true, level: 3, ticksToDowngrade: 20000, pos: { x: 40, y: 40 } },
        find: type => (type === g.FIND_STRUCTURES ? [container] : []) };
    const spender = priority => ({ name: priority, room, memory: { priority, homeRoom: 'NEW', storageTarget: 'cont', deathWarn: 0 }, ticksToLive: 1000,
        carry: { energy: 0 }, carryCapacity: 100, store: { getFreeCapacity: () => 100, getUsedCapacity: () => 0, energy: 0 },
        getActiveBodyparts: () => 2, pos: { x: 12, y: 10, lookFor: () => [], findInRange: () => [], getRangeTo: () => 1, findClosestByRange: l => l[0], inRangeTo: () => true },
        withdraw: () => { took.push(priority); return g.OK; }, pickup: () => { took.push(priority); return g.OK; }, travelTo: () => g.OK });
    for (const role of ['upgrader', 'builder']) h.load('creep.workV2').run(spender(role), 25);
    assert.deepEqual(took, [], 'nothing taken while held');
    g.Game.time += 5;
    h.load('creep.workV2').run(spender('upgrader'), 25);
    assert.deepEqual(took, ['upgrader'], 'the hold lapses once the spawner stops waiting');
});

// E18S22 at RCL3: the distributor filled the tower beside the spawn (it repairs roads and
// containers) while the extensions stood empty and the spawn saved for a miner.
test('young-room distributor: spawn and extensions before the tower; the tower once they are full or under attack', () => {
    const run = ({ energyAvailable, attacked = false, invader = false, saved } = {}) => {
        const { h, g } = load();
        g.Memory.roomsUnderAttack = attacked ? ['NEW'] : [];
        const tower = { id: 'tw', structureType: g.STRUCTURE_TOWER, energy: 500, energyCapacity: 1000, range: 1 };
        const ext = { id: 'ex', structureType: g.STRUCTURE_EXTENSION, energy: energyAvailable >= 600 ? 50 : 0, energyCapacity: 50, range: 4 };
        g.Game.getObjectById = id => ({ tw: tower, ex: ext }[id] || null);
        const npc = { id: 'inv', owner: { username: 'Invader' }, body: [], pos: { x: 5, y: 5 } };
        const room = { name: 'NEW', energyAvailable, energyCapacityAvailable: 600, find: type => (invader && type === g.FIND_HOSTILE_CREEPS ? [npc] : []) };
        const sent = [];
        const creep = { name: 'd', room, memory: { priority: 'distributor', homeRoom: 'NEW', deathWarn: 0, structureTarget: saved }, ticksToLive: 1000,
            carry: { energy: 150 }, carryCapacity: 150, store: { getUsedCapacity: () => 150, getFreeCapacity: () => 0, energy: 150 },
            pos: { lookFor: () => [], findInRange: () => [],
                findClosestByPath: (type, opts) => [tower, ext].filter(opts.filter).sort((a, b) => a.range - b.range)[0] || null,
                findClosestByRange: (type, opts) => [tower, ext].filter(opts.filter).sort((a, b) => a.range - b.range)[0] || null },
            transfer: target => { sent.push(target.id); return g.ERR_NOT_IN_RANGE; }, travelTo: () => g.OK };
        h.load('creep.workV2').run(creep, 25);
        return { sent, creep };
    };
    assert.deepEqual(run({ energyAvailable: 100 }).sent, ['ex'], 'extensions first, though the tower is closer');
    const r = run({ energyAvailable: 100, saved: 'tw' });
    assert.deepEqual(r.sent, ['ex'], 'a tower picked earlier waits');
    assert.equal(r.creep.memory.structureTarget, 'ex');
    assert.deepEqual(run({ energyAvailable: 600 }).sent, ['tw'], 'spawn and extensions full: the tower');
    assert.deepEqual(run({ energyAvailable: 100, attacked: true }).sent, ['tw'], 'under attack: the tower as before');
    assert.deepEqual(run({ energyAvailable: 100, invader: true }).sent, ['tw'], 'an NPC invader (no attack): the tower that shoots it');
});

// E18S22 at RCL4: the container at the source by the controller was destroyed and its harvester
// kept the dead id as storageUnit, so it never looked for or built another and mined onto the floor.
test('a harvester whose container is gone forgets it and puts a new container site on its tile', () => {
    const { h, g } = load();
    g.Game.time = 400;   // a container check tick (every 4)
    const source = { id: 'src', energy: 3000, pos: { x: 18, y: 36, findInRange: () => [] } };
    g.Game.getObjectById = id => (id === 'src' ? source : null);
    const sites = [];
    const room = { name: 'NEW', storage: { id: 'st' }, controller: { my: true, level: 4 }, getTerrain: () => ({ get: () => 0 }),
        find: () => [], createConstructionSite: (x, y, type) => { sites.push([x, y, type]); return g.OK; } };
    const creep = { name: 'miner', room, memory: { priority: 'harvester', homeRoom: 'NEW', sourceLocation: 'src', storageUnit: 'gone', onContainer: true, travel: 89, deathWarn: 131 },
        ticksToLive: 900, carry: { energy: 50, [g.RESOURCE_ENERGY]: 50 }, store: { energy: 50, getFreeCapacity: () => 0, getUsedCapacity: () => 50 }, getActiveBodyparts: t => (t === 'carry' || t === 'CARRY' ? 1 : 5),
        pos: { x: 19, y: 35, inRangeTo: () => true, isNearTo: () => true, isEqualTo: () => false, lookFor: () => [], findInRange: () => [] },
        harvest: () => g.OK, travelTo: () => g.OK, repair: () => g.OK, transfer: () => g.OK };
    h.load('creep.workV2').run(creep, 25);
    assert.equal(creep.memory.storageUnit, undefined, 'the dead id is dropped');
    assert.equal(creep.memory.onContainer, undefined);
    assert.deepEqual(sites[0], [19, 35, g.STRUCTURE_CONTAINER], 'a new container site where it stands, the same tick');
});

test('bootstrap: no carrying harvesters are spawned while helpers here are short of source tiles (shardSeason E19S19)', () => {
    const s1 = source('s1', 10, 10), s2 = source('s2', 30, 30);
    const opts = demand => ({ sources: [s1, s2], energy: 300, level: 1, containers: false, residents: [],
        before: h => { const hp = h.load('creep.helper'); hp.helperDemand = () => demand; hp.helpersIn = () => 6; } });
    assert.equal(staffRoom(opts(false)).spawned[0].role, 'harvester', 'helpers not asking for tiles: a harvester as before');
    assert.ok(!staffRoom(opts(true)).spawned.some(c => c.role === 'harvester'), 'helpers asking: none');
});
