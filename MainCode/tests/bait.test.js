const test = require('node:test');
const assert = require('node:assert/strict');
const { harness } = require('./harness');

function setup() {
    const h = harness({ 'room.status': { open: () => true }, 'system.badRooms': { isBad: () => false } }), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    g.Game.shard = { name: 'shardX' };
    g.Game.time = 1000;
    g.CREEP_CLAIM_LIFE_TIME = 600;
    g.BODYPART_COST = { move: 50, carry: 50, work: 100, attack: 80, ranged_attack: 150, heal: 250, claim: 600, tough: 10,
        MOVE: 50, CARRY: 50, WORK: 100, ATTACK: 80, RANGED_ATTACK: 150, HEAL: 250, CLAIM: 600, TOUGH: 10 };
    g.RESOURCE_ENERGY = 'energy';
    g.Game.gcl = { level: 10 };
    g.Memory.expandIntel = {};
    return { h, g, bait: h.load('system.bait') };
}
const target = { r: 'W1N22', h: 'shard2:E1N16', e: 'W0N20', t: 300 };

test('decoys: only right beside a target (north, east, south, west), unclaimed and unreserved by others, claimable within a claimer\'s life', () => {
    const { g, bait } = setup();
    const intel = g.Memory.expandIntel;
    intel.W2N22 = { n: 1, t: 1 };                       // west: 1-source rooms count
    intel.W1N21 = { n: 2, t: 1 };                       // south
    intel.W1N23 = { n: 2, t: 1, r: 'Harabi' };          // north: reserved by someone else
    intel.W0N22 = { n: 2, t: 1 };                       // east: a highway
    intel.W2N23 = { n: 2, t: 1 };                       // diagonal
    intel.W3N22 = { n: 2, t: 1 };                       // two away
    g.Memory.xs = { tag: { W3N22: { h: 'shard2:E1N16', e: 'W0N20', t: 200 } } };    // scouted: no reason any more
    const names = list => list.map(b => b.r).sort().join();
    const list = bait.report([target]);
    assert.equal(names(list), 'W1N21,W2N22');
    const near = list.find(b => b.r === 'W2N22');
    assert.equal(near.cl, 0);
    assert.equal(near.k, 350, 'the target\'s trip plus 50 a room');
    assert.equal(near.h, 'shard2:E1N16', 'ordered by the target\'s sponsor');
    g.Memory.bait.block.W1N21 = 5000;                    // refused a creep until 5000
    assert.equal(names(bait.report([target])), 'W2N22');
    // A slower target: no claimer gets there in time any more.
    assert.equal(bait.report([Object.assign({}, target, { t: 520 })]).length, 0);
    assert.equal(bait.report([]).length, 0, 'no claim or done mode: nothing');
});

test('a bait room we hold stays listed first (a keeper creep), with its upgrade block', () => {
    const { g, bait } = setup();
    g.Memory.bait = { rooms: { W2N22: { t: 'W1N22' } } };
    g.Game.rooms.W2N22 = { name: 'W2N22', controller: { my: true, upgradeBlocked: 400 }, find: () => [{}, {}] };
    g.Memory.expandIntel.W1N21 = { n: 2, t: 1 };
    const list = bait.report([target]);
    assert.equal(list[0].r, 'W2N22');
    assert.equal(list[0].cl, 1);
    assert.equal(list[0].ub, 400);
    assert.equal(list[0].ns, 2, 'its sources, for a focus shift');
    assert.equal(bait.isBait('W2N22'), true);
    // One of our real rooms is never a bait room.
    g.Game.rooms.W1N21 = { name: 'W1N21', controller: { my: true } };
    assert.equal(bait.report([target]).some(b => b.r === 'W1N21'), false);
});

test('GCL: free slots after every shard\'s rooms, the targets not held, and claimers on the way', () => {
    const { g, bait } = setup();
    g.Game.rooms.A = { controller: { my: true } };
    // 10 levels; 5 + 2 rooms on the home shards, 1 here; one of two targets not held.
    const prog = { W1N22: { cl: 1 } };
    // and one slot kept for the next expansion.
    assert.equal(bait.freeSlots([4, 2, undefined], [target, { r: 'W9N9' }], prog), 1);
    g.Game.creeps.c = { memory: { priority: 'xBait', destination: 'W2N22' }, getActiveBodyparts: t => (t === g.CLAIM ? 1 : 0) };
    assert.equal(bait.freeSlots([4, 2], [target, { r: 'W9N9' }], prog), 0);
    delete g.Game.creeps.c;
    bait.noteGcl();
    assert.equal(bait.freeSlots([0], [], {}), 0, 'a claim refused for GCL backs off');
});

test('orders: one creep per room, claims only within free slots, none while blocked past arrival', () => {
    const { bait } = setup();
    const bt = [
        { r: 'A', h: 'shard2:E1N16', e: 'W0N20', cl: 1, k: 350 },
        { r: 'B', h: 'shard2:E1N16', e: 'W0N20', cl: 0, k: 350 },
        { r: 'C', h: 'shard2:E1N16', e: 'W0N20', cl: 0, k: 350 },
        { r: 'D', h: 'shard2:E1N16', e: 'W0N20', cl: 1, k: 350, ub: 500 },
        { r: 'E', h: 'shard2:E1N16', e: 'W0N20', cl: 1, k: 350, n: 1 },
        { r: 'F', h: 'shard1:E9N9', e: 'W0N20', cl: 1, k: 350 },
    ];
    const last = {};
    const first = bait.due(bt, 1, 'shard2', ['E1N16'], [], [], last);
    assert.equal(JSON.stringify(first.map(o => o.memory.destination)), JSON.stringify(['A']), 'one order per home (the spawn queue holds one)');
    assert.equal(first[0].memory.claim, 0, 'held: a keeper body');
    assert.equal(bait.due(bt, 1, 'shard2', ['E1N16'], [], [{ r: 'A' }], last, ['E1N16']).length, 0, 'home busy: nothing more');
    const out = bait.due(bt, 1, 'shard2', ['E1N16'], [], [{ r: 'A' }], last);
    assert.equal(JSON.stringify(out.map(o => o.memory.destination)), JSON.stringify(['B']));
    assert.equal(out[0].memory.claim, 1);
    assert.equal(out[0].memory.xShard.c, 'W0N20');
    // Already ordered (gap), on the way, or queued: nothing more.
    const queued = [{ r: 'A' }, { r: 'B', claim: 1 }];
    assert.equal(bait.due(bt, 1, 'shard2', ['E1N16'], [], queued, {}).length, 0, 'queued: the slot is used');
    const later = {};
    const inFlight = [{ memory: { destination: 'A' } }, { memory: { destination: 'C', claim: 1 } }];
    assert.equal(JSON.stringify(bait.due(bt, 1, 'shard2', ['E1N16'], inFlight, [], later).map(o => o.memory.destination)), JSON.stringify([]),
        'the one free slot is taken by the claimer on its way');
});

function room(g, level, extra = {}) {
    const sites = [], structures = extra.structures || [];
    const r = {
        name: 'W2N22', controller: { my: level > 0, level, pos: pos(g, 25, 25), upgradeBlocked: extra.ub },
        getTerrain: () => ({ get: () => 0 }),
        find: t => (t === g.FIND_SOURCES || t === g.FIND_SOURCES_ACTIVE ? [{ pos: pos(g, 30, 25) }] :
            t === g.FIND_MY_STRUCTURES ? structures : t === g.FIND_MY_CONSTRUCTION_SITES ? sites :
            t === g.FIND_STRUCTURES ? structures : t === g.FIND_CONSTRUCTION_SITES ? sites : t === g.FIND_HOSTILE_CREEPS ? [] : []),
        createConstructionSite: (x, y, type) => { sites.push({ pos: pos(g, x, y), structureType: type }); return g.OK; },
    };
    r.sites = sites;
    return r;
}
function pos(g, x, y) {
    return { x, y, roomName: 'W2N22', findClosestByRange: list => (Array.isArray(list) ? list[0] : { pos: pos(g, 30, 25) }) };
}
function creep(g, r, carry, extra = {}) {
    const calls = [];
    return Object.assign({ name: 'b', room: r, pos: pos(g, 26, 25), owner: { username: 'me' },
        memory: { priority: 'xBait', destination: 'W2N22', baitFor: 'W1N22', full: carry > 0 },
        store: { energy: carry, getFreeCapacity: () => 100 - carry },
        getActiveBodyparts: t => (t === g.CLAIM && extra.claim ? 1 : 0),
        upgradeController: () => { calls.push('upgrade'); return g.OK; },
        build: () => { calls.push('build'); return g.OK; },
        repair: w => { calls.push('repair:' + w.id); return g.OK; },
        transfer: () => { calls.push('transfer'); return g.OK; },
        harvest: () => { calls.push('harvest'); return g.OK; },
        claimController: () => { calls.push('claim'); return extra.claimResult === undefined ? g.OK : extra.claimResult; },
        suicide: () => calls.push('suicide'), travelTo: () => calls.push('travel'), calls }, extra.creep);
}
function creepSetup() {
    const s = setup();
    s.g.CONTROLLER_STRUCTURES = { [s.g.STRUCTURE_TOWER]: { 1: 0, 2: 0, 3: 1 }, [s.g.STRUCTURE_WALL]: { 1: 0, 2: 0, 3: 0 } };
    s.h.load('combat.tactics').escape = () => false;
    return Object.assign(s, { role: s.h.load('creep.xBait') });
}

test('the bait creep upgrades below RCL3; at RCL3 it places, builds and fills one tower first', () => {
    const { g, role } = creepSetup();
    const r2 = room(g, 2);
    g.Game.rooms.W2N22 = r2;
    const c2 = creep(g, r2, 100);
    role.run(c2);
    assert.equal(JSON.stringify(c2.calls), JSON.stringify(['upgrade']));
    const r3 = room(g, 3);
    g.Game.rooms.W2N22 = r3;
    const c3 = creep(g, r3, 100);
    // Not planned yet: the tower waits for the plan's tile.
    role.run(c3);
    assert.equal(r3.sites.length, 0, 'no plan yet: no tower site');
    // No base fits the room: the creep picks its own tile (once its idle hold, IDLE_RECHECK, is over).
    g.Memory.basePlan = { W2N22: { v: 1, fail: g.Game.time } };
    delete c3.memory.idle;
    role.run(c3);
    assert.equal(r3.sites.length, 1, 'a tower site placed');
    assert.equal(r3.sites[0].structureType, g.STRUCTURE_TOWER);
    assert.ok(Math.max(Math.abs(r3.sites[0].pos.x - 25), Math.abs(r3.sites[0].pos.y - 25)) >= 2);
    role.run(c3);
    assert.equal(c3.calls[c3.calls.length - 1], 'build');
    const tower = { structureType: g.STRUCTURE_TOWER, pos: pos(g, 23, 23), store: { energy: 100, getCapacity: () => 1000 } };
    const r3t = room(g, 3, { structures: [tower] });
    g.Game.rooms.W2N22 = r3t;
    const c3t = creep(g, r3t, 100);
    role.run(c3t);
    assert.equal(JSON.stringify(c3t.calls), JSON.stringify(['transfer']));
    tower.store.energy = 900;
    role.run(c3t);
    assert.equal(c3t.calls[c3t.calls.length - 1], 'transfer', '900 of 1000: filled up, not left at half');
    tower.store.energy = 1000;
    role.run(c3t);
    assert.equal(c3t.calls[c3t.calls.length - 1], 'upgrade', 'full: upgrade');
});

test('the bait creep claims; a blocked or taken controller is noted and the creep recycled; a GCL refusal backs off', () => {
    const { g, role, bait } = creepSetup();
    const free = room(g, 0);
    g.Game.rooms.W2N22 = free;
    const claimer = creep(g, free, 0, { claim: true });
    role.run(claimer);
    assert.equal(JSON.stringify(claimer.calls), JSON.stringify(['claim']));
    assert.equal(bait.isBait('W2N22'), true, 'marked as a bait room once claimed');
    const blocked = room(g, 0, { ub: 700 });
    const c = creep(g, blocked, 0, { claim: true });
    role.run(c);
    assert.equal(JSON.stringify(c.calls), JSON.stringify(['suicide']));
    assert.equal(g.Memory.bait.block.W2N22, 1700);
    const gcl = creep(g, room(g, 0), 0, { claim: true, claimResult: g.ERR_GCL_NOT_ENOUGH });
    role.run(gcl);
    assert.ok(g.Memory.bait.gcl > g.Game.time);
});

test('from RCL2 the bait creep walls the controller (not the harvesting tiles) and keeps the walls at 2,000 hits', () => {
    const { g, role } = creepSetup();
    g.CONTROLLER_STRUCTURES[g.STRUCTURE_WALL] = { 1: 0, 2: 2500, 3: 2500 };
    // A source right by the controller (26,26 next to 25,25): its neighbours stay open.
    const r = room(g, 2);
    const find = r.find;
    r.find = t => (t === g.FIND_SOURCES || t === g.FIND_SOURCES_ACTIVE ? [{ pos: pos(g, 27, 27) }] : find(t));
    g.Game.rooms.W2N22 = r;
    const c = creep(g, r, 100);
    role.run(c);
    assert.equal(r.sites.length, 1, 'one wall site at a time: the sites are the main rooms\'');
    assert.equal(c.calls[c.calls.length - 1], 'build');
    // Each finished, the next: the 8 controller neighbours minus 26,26 (next to the source).
    const walls = [], spots = [];
    const roomFind = r.find;
    r.find = t => (t === g.FIND_STRUCTURES ? walls : roomFind(t));
    for (let i = 0; i < 12 && r.sites.length; i++) {
        const done = r.sites.pop();
        spots.push(done.pos.x + ',' + done.pos.y);
        walls.push({ id: 'w' + i, structureType: g.STRUCTURE_WALL, pos: done.pos, hits: 5000 });
        g.Game.time += 101;
        role.run(c);
    }
    assert.equal(spots.length, 7, spots.join(' '));
    assert.ok(!spots.includes('26,26'));
    // Built: repaired up to 2,000 hits, then back to upgrading.
    const wall = (id, x, y, hits) => ({ id, structureType: g.STRUCTURE_WALL, pos: pos(g, x, y), hits });
    const built = room(g, 2, { structures: [wall('w1', 24, 24, 1500), wall('w2', 25, 24, 400)] });
    built.find = t => (t === g.FIND_SOURCES || t === g.FIND_SOURCES_ACTIVE ? [{ pos: pos(g, 27, 27) }] :
        t === g.FIND_MY_CONSTRUCTION_SITES || t === g.FIND_CONSTRUCTION_SITES ? [] : t === g.FIND_STRUCTURES ? built.walls : []);
    built.walls = [wall('w1', 24, 24, 1500), wall('w2', 25, 24, 400)];
    g.Game.time += 1;
    const c2 = creep(g, built, 100, { creep: { memory: { priority: 'xBait', destination: 'W2N22', full: true, wallCheck: g.Game.time + 50 } } });
    role.run(c2);
    assert.equal(c2.calls[c2.calls.length - 1], 'repair:w2', 'the weakest first');
    built.walls = [wall('w1', 24, 24, 2000), wall('w2', 25, 24, 2100)];
    g.Game.time += 1;
    const c3 = creep(g, built, 100, { creep: { memory: { priority: 'xBait', destination: 'W2N22', full: true, wallCheck: g.Game.time + 50 } } });
    role.run(c3);
    assert.equal(c3.calls[c3.calls.length - 1], 'upgrade');
});

test('no controller walls where the ring would cut a source off from the upgrading tiles', () => {
    const { g, h } = creepSetup();
    // The controller in a 3-wide corridor (x 24-26), a source above it, the room below.
    const r = room(g, 2);
    r.getTerrain = () => ({ get: (x, y) => (x < 24 || x > 26 ? 1 : 0) });
    r.find = t => (t === g.FIND_SOURCES ? [{ pos: pos(g, 25, 10) }] : []);
    assert.equal(h.load('creep.xBait').wallSpots(r).length, 0);
});

test('a bait claimer finding the controller walled in (our walls from before the room was lost) breaks through the weakest', () => {
    const { g, h, role } = creepSetup();
    const r = room(g, 0);
    const walls = [];
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        if (dx || dy) walls.push({ id: 'w' + dx + dy, structureType: g.STRUCTURE_WALL, pos: pos(g, 25 + dx, 25 + dy), hits: dx === 1 && dy === 1 ? 300 : 2000 });
    }
    r.find = t => (t === g.FIND_STRUCTURES ? walls : t === g.FIND_SOURCES ? [{ pos: pos(g, 30, 25) }] : []);
    g.Game.rooms.W2N22 = r;
    // PathFinder (creep.breach): walls crossable at a cost, the weakest cheapest; the path goes
    // through it.
    g.PathFinder = { CostMatrix: function () { const m = {}; this.get = (x, y) => m[x * 50 + y] || 0; this.set = (x, y, v) => { m[x * 50 + y] = v; }; },
        search: (from, goal, opts) => {
            const m = opts.roomCallback('W2N22');
            const cheapest = walls.slice().sort((a, b) => m.get(a.pos.x, a.pos.y) - m.get(b.pos.x, b.pos.y))[0];
            return { incomplete: false, path: [{ x: cheapest.pos.x, y: cheapest.pos.y }] };
        } };
    const c = creep(g, r, 0, { claim: true, claimResult: g.ERR_NOT_IN_RANGE });
    c.dismantle = w => { c.calls.push('dismantle:' + w.id); return g.OK; };
    c.getActiveBodyparts = t => (t === g.WORK || t === g.ATTACK || t === g.CLAIM ? 1 : 0);
    c.pos.inRangeTo = () => false;
    c.pos.isNearTo = () => true;
    g.Game.getObjectById = id => walls.find(w => w.id === id) || null;
    g.Game.time = 5000;
    role.run(c);
    assert.equal(c.calls[c.calls.length - 1], 'dismantle:w11', JSON.stringify(c.calls));
    assert.equal(c.memory.breachId, 'w11', 'kept until it is gone');
    assert.ok(h.load('system.bait').body(true).includes(g.ATTACK), 'the claimer carries an ATTACK part');
});

// Real room W1N22 (the target) with its neighbours, able to send its own decoy creeps.
function realRoom(g, h, name, extra = {}) {
    h.load('spawn.essentials').ok = () => true;
    g.Game.map.describeExits = r => { const e = h.load('system.expansion'), p = e.parse(r);
        return { 1: e.format(p.x, p.y - 1), 3: e.format(p.x + 1, p.y), 5: e.format(p.x, p.y + 1), 7: e.format(p.x - 1, p.y) }; };
    return g.Game.rooms[name] = Object.assign({ name, storage: {}, energyCapacityAvailable: 5600, energyAvailable: 5600,
        controller: { my: true, level: 7 }, find: t => (t === g.FIND_MY_SPAWNS ? [{}] : []) }, extra);
}

test('a shardX room sends its own decoy creeps next door; one that can\'t leaves it to the home over the portal', () => {
    const { g, h, bait } = setup();
    g.Memory.expandIntel.W2N22 = { n: 1, t: 1 };
    const home = realRoom(g, h, 'W1N22');
    const entry = () => bait.report([target]).find(b => b.r === 'W2N22');
    assert.equal(entry().h, 'shardX:W1N22');
    assert.equal(entry().k, 100, 'a walk next door');
    const [order] = bait.due(bait.report([target]), 1, 'shardX', ['W1N22'], [], [], {});
    assert.equal(order.home, 'W1N22');
    assert.equal(JSON.stringify([order.memory.destination, order.memory.claim, order.memory.xShard]), JSON.stringify(['W2N22', 1, undefined]), 'no portal');
    assert.equal(bait.due(bait.report([target]), 1, 'shard2', ['E1N16'], [], [], {}).length, 0, 'not ordered twice');
    assert.ok(bait.report([Object.assign({}, target, { t: 590 })]).find(b => b.r === 'W2N22'), 'even too far for a claimer over the portal');
    for (const [why, change] of [['under attack', () => { g.Memory.roomsUnderAttack = ['W1N22']; }],
        ['too small', () => { g.Memory.roomsUnderAttack = []; home.energyCapacityAvailable = 800; }],
        ['no storage', () => { home.energyCapacityAvailable = 5600; delete home.storage; }],
        ['no way there', () => { home.storage = {}; g.Game.map.describeExits = () => ({}); }]]) {
        change();
        assert.equal(entry().h, 'shard2:E1N16', why);
    }
});

test('decoys stand beside any normal room of ours, not only the targets; one beside a decoy does not count', () => {
    const { g, h, bait } = setup();
    realRoom(g, h, 'E26N31');                             // no target: grown by system.expansion
    g.Memory.expandIntel.E27N31 = { n: 1, t: 1 };
    g.Memory.expandIntel.E28N31 = { n: 1, t: 1 };
    assert.equal(bait.report([target]).map(b => b.r + '@' + b.h).join(), 'E27N31@shardX:E26N31');
    g.Memory.bait.rooms.E27N31 = { t: 'E26N31' };
    g.Game.rooms.E27N31 = { name: 'E27N31', controller: { my: true, level: 3 }, find: () => [] };
    assert.equal(bait.report([target]).map(b => b.r).join(), 'E27N31');
});

test('decoys beside none of our real rooms are unclaimed at once, their sites and leftovers cleared; the others stay', () => {
    const { g, h, bait } = setup();
    realRoom(g, h, 'W1N22');
    const gone = [], removed = [];
    g.STRUCTURE_CONTROLLER = 'controller';
    const decoy = name => {
        g.Memory.bait.rooms[name] = { t: 'W1N22' };
        const standing = [];
        for (const type of [g.STRUCTURE_WALL, g.STRUCTURE_SPAWN, g.STRUCTURE_CONTAINER, 'controller']) {
            const s = { structureType: type, destroy: () => { if (name === 'W5N5') return -4; standing.splice(standing.indexOf(s), 1); return g.OK; } };
            standing.push(s);
        }
        g.Game.rooms[name] = { name, standing, controller: { my: true, level: 3, unclaim: () => { gone.push(name); return g.OK; } },
            find: t => (t === g.FIND_MY_CONSTRUCTION_SITES ? [{ remove: () => removed.push(name) }] : t === g.FIND_STRUCTURES ? standing.slice() : []) };
    };
    bait.state();
    ['W2N22', 'W2N23', 'W3N22', 'W5N5'].forEach(decoy);
    decoy('E29N35');                                      // beside a target that is lost just now
    g.Memory.remoteIntel = { W2N23: { t: 1, s: [], c: 1, b: 1 } };
    g.Memory.remoteLost = { W2N23: { h: 'W1N22', decoy: 1, t: 1 } };
    const targets = [target, { r: 'E29N36', h: 'shard2:E32N39', e: 'E30N40', t: 369 }];
    assert.equal(bait.release([]).length, 0, 'no targets read: nothing given up');
    assert.equal(gone.length, 0);
    bait.release(targets);
    // Torn down first (only possible while it is ours), containers left for the miners; then unclaimed, once.
    bait.leave();
    assert.equal(gone.length, 0);
    assert.equal(g.Game.rooms.W2N23.standing.map(s => s.structureType).join(), g.STRUCTURE_CONTAINER + ',controller');
    assert.equal(g.Game.rooms.W2N22.standing.length, 4, 'a decoy we keep is not touched');
    g.Game.time++;
    bait.leave();
    assert.equal(gone.sort().join(), 'W2N23,W3N22');
    // Others' creeps in W5N5: nothing there can be destroyed; unclaimed as it is in the end.
    g.Game.time += bait.LEAVE_MAX;
    bait.leave();
    bait.leave();
    assert.equal(gone.sort().join(), 'W2N23,W3N22,W5N5');
    assert.equal(removed.sort().join(), 'W2N23,W3N22,W5N5');
    // Ours until the tick ends: no normal rooms meanwhile (to stand decoys beside, or support), and not unclaimed twice.
    assert.equal(bait.realRooms(targets).sort().join(), 'E29N36,W1N22');
    assert.equal(h.load('system.expansion').normalRooms().join(), 'W1N22');
    assert.equal(bait.report(targets).map(b => b.r).sort().join(), 'E29N35,W2N22');
    bait.release(targets);
    assert.equal(gone.length, 3);
    for (const name of gone) delete g.Game.rooms[name];
    bait.report(targets);
    assert.equal(Object.keys(g.Memory.bait.rooms).sort().join(), 'E29N35,W2N22');
    assert.equal(g.Memory.remoteIntel.W2N23.b, undefined, 'mined as any remote from now on, with a reserver');
    assert.equal(g.Memory.remoteLost.W2N23, undefined, 'no more guards for it');
    assert.ok(g.Game.rooms.W1N22, 'real rooms are never touched');
});

test('a decoy too far from our rooms that expansion wants becomes a normal room, its own neighbours decoys', () => {
    const { g, h, bait } = setup();
    realRoom(g, h, 'E28N31');
    const gone = [];
    bait.state();
    for (const name of ['E26N31', 'E27N32', 'E25N31']) {
        g.Memory.bait.rooms[name] = { t: 'E28N31' };
        g.Game.rooms[name] = { name, controller: { my: true, level: 3, unclaim: () => { gone.push(name); return g.OK; } }, find: () => [] };
    }
    h.load('system.expansion').takeOver = name => name === 'E26N31';
    bait.release([{ r: 'E28N31', h: 'shard2:E32N33', e: 'E30N30', t: 323 }]);
    bait.leave();
    assert.equal(gone.join(), 'E27N32');
    assert.equal(bait.isBait('E26N31'), false);
    assert.equal(bait.isBait('E25N31'), true, 'beside the new normal room');
});

test('no GCL slot left for an expansion: the decoy beside its room is unclaimed, else the lowest; decoys can\'t take the slot back', () => {
    const { g, role, bait, h } = creepSetup();
    const expansion = h.load('system.expansion');
    const gone = [];
    bait.state();
    const decoy = (name, level) => { g.Memory.bait.rooms[name] = { t: 'x' };
        g.Game.rooms[name] = { name, controller: { my: true, level, unclaim: () => { gone.push(name); g.Game.rooms[name].controller.my = false; return g.OK; } }, find: () => [] }; };
    decoy('E28N34', 1); decoy('E29N34', 4); decoy('W2N22', 2); decoy('W1N21', 3);
    assert.equal(bait.dropFor('E29N33'), 'E29N34', 'sharing an edge before a corner, whatever its level');
    assert.equal(bait.dropFor('E29N33'), 'E28N34', 'one leaving already does not count');
    assert.equal(bait.dropFor('E29N33'), 'W2N22', 'none next to it: the lowest');
    bait.leave();
    assert.equal(gone.length, 3);
    // The slot freed waits for the expansion's claimer.
    g.Game.gcl.level = 2;                                  // W1N21 and the free one
    g.Memory.expansion = { t: 'E29N33', st: 'claim', bad: {} };
    assert.equal(expansion.roomsOwned(), 1);
    const c = creep(g, room(g, 0), 0, { claim: true });
    role.run(c);
    assert.equal(c.calls.join(), 'suicide');
    g.Memory.expansion.st = 'develop';
    g.Game.rooms.E29N33 = { name: 'E29N33', controller: { my: true, level: 1 }, find: () => [] };
    c.calls.length = 0;
    role.run(c);
    assert.equal(c.calls.join(), 'claim');
});

test('a creep bound for a room that is no decoy any more goes, instead of claiming it again', () => {
    const { g, role, bait } = creepSetup();
    bait.report([target]);
    const r = room(g, 0);
    const c = creep(g, r, 0, { claim: true });
    role.run(c);
    assert.equal(c.calls.join(), 'claim', 'beside W1N22');
    c.calls.length = 0;
    c.memory.destination = 'W3N22';
    role.run(c);
    assert.equal(c.calls.join(), 'suicide');
});

test('no decoy in a room a whitelisted player reserves, owns or already works', () => {
    const { g, bait } = setup();
    g.Memory.whiteList = ['Bezoka'];
    g.Memory.expandIntel.W2N22 = { n: 1, t: 1 };
    const listed = () => bait.report([target]).some(b => b.r === 'W2N22');
    assert.equal(listed(), true);
    g.Memory.remoteIntel = { W2N22: { t: 1, s: [], c: 1, r: 'Bezoka' } };     // seen by remote mining, not by a scout
    assert.equal(listed(), false);
    g.Memory.remoteIntel = {};
    const miner = { owner: { username: 'Bezoka' }, pos: { x: 30, y: 26 }, body: [{ type: g.WORK, hits: 100 }] };
    g.Game.rooms.W2N22 = { name: 'W2N22', controller: { my: false, pos: { x: 10, y: 10 } },
        find: t => (t === g.FIND_HOSTILE_CREEPS ? [miner] : t === g.FIND_SOURCES ? [{ pos: { x: 30, y: 25 } }] : []) };
    assert.equal(listed(), false, 'its miner at the source');
    g.Game.time++;
    miner.pos = { x: 5, y: 40 };
    assert.equal(listed(), true, 'only passing through');
});

test('no new bait claims while shardX is short of CPU', () => {
    const { g, h, bait } = setup();
    g.Game.cpu.bucket = 9000;
    assert.equal(bait.freeSlots([0], [], {}), 9);
    g.Game.cpu.bucket = 3000;
    assert.equal(bait.freeSlots([0], [], {}), 0, 'low bucket');
    g.Game.cpu.bucket = 9000;
    h.load('runtime.cpuGovernor');
    g.Memory.cpuGov = { ema: 0, shed: 1, adjusted: 0, pixel: 0 };
    assert.equal(bait.freeSlots([0], [], {}), 0, 'the governor is shedding');
});

test('a bait room gets a spawn site built to about 200 energy and no further; a destroyed one is replaced only after a while', () => {
    const { g, role, bait } = creepSetup();
    const r = room(g, 1);
    g.Game.rooms.W2N22 = r;
    g.Memory.basePlan = { W2N22: { v: 1, fail: g.Game.time } };   // no base fits: the creep's own tile
    bait.claimed('W2N22', 'W1N22');
    const c = creep(g, r, 100);
    role.run(c);
    const site = r.sites.find(s => s.structureType === g.STRUCTURE_SPAWN);
    assert.ok(site, 'spawn site placed');
    assert.equal(c.calls[c.calls.length - 1], 'upgrade', 'placed this tick, built from the next');
    site.progress = 50;
    role.run(c);
    assert.equal(c.calls[c.calls.length - 1], 'build');
    site.progress = 200;
    role.run(c);
    assert.equal(c.calls[c.calls.length - 1], 'upgrade', '200 in: left as it is');
    // Stomped: not placed again right away.
    r.sites.length = 0;
    role.run(c);
    assert.equal(r.sites.length, 0);
    g.Game.time += 1500;
    role.run(c);
    assert.equal(r.sites.filter(s => s.structureType === g.STRUCTURE_SPAWN).length, 1);
});

test('a bait creep that finds the room reserved by someone else records it before leaving (it may become a pest room)', () => {
    const { g, role } = creepSetup();
    const r = room(g, 0);
    r.controller.reservation = { username: 'Harabi' };
    g.Game.rooms.W2N22 = r;
    g.Memory.expandIntel = {};
    const c = creep(g, r, 0, { claim: true });
    role.run(c);
    const recorded = g.Memory.expandIntel.W2N22;
    assert.ok(recorded, 'recorded');
    assert.equal(recorded.r, 'Harabi');
    assert.equal(c.calls[c.calls.length - 1], 'suicide');
});

// Decoy bases: the plan built by the room's creep, one site at a time.
function decoyRoom(level, { sources = [[10, 10]], structures = [], sites = [] } = {}) {
    const { harness } = require('./harness');
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    g.Game.shard = { name: 'shardX' };
    g.RESOURCE_ENERGY = 'energy';
    g.CONTROLLER_STRUCTURES = {
        [g.STRUCTURE_TOWER]: { 1: 0, 2: 0, 3: 1, 4: 1 }, [g.STRUCTURE_WALL]: { 1: 0, 2: 0, 3: 0, 4: 0 },
        [g.STRUCTURE_SPAWN]: { 1: 1, 2: 1, 3: 1, 4: 1 }, [g.STRUCTURE_EXTENSION]: { 1: 0, 2: 5, 3: 10, 4: 20 },
    };
    g.CONTROLLER_DOWNGRADE = { 1: 20000, 2: 10000, 3: 20000, 4: 40000 };
    const posAt = (x, y) => ({ x, y, roomName: 'D', lookFor: () => [],
        findClosestByRange: list => (Array.isArray(list) ? list[0] : null) });
    g.Game.map.getRoomTerrain = () => ({ get: (x, y) => (x === 0 || y === 0 || x === 49 || y === 49 ? 1 : 0) });
    g.Game.constructionSites = {};
    const room = { name: 'D', controller: { my: true, level, pos: posAt(25, 40), ticksToDowngrade: 19000 },
        getTerrain: () => g.Game.map.getRoomTerrain('D'),
        find: t => (t === g.FIND_SOURCES || t === g.FIND_SOURCES_ACTIVE ? sources.map(([x, y]) => ({ pos: posAt(x, y) })) :
            t === g.FIND_MINERALS ? [] : t === g.FIND_STRUCTURES || t === g.FIND_MY_STRUCTURES ? structures :
            t === g.FIND_MY_CONSTRUCTION_SITES || t === g.FIND_CONSTRUCTION_SITES ? sites : []),
        createConstructionSite: (x, y, type) => { sites.push({ pos: posAt(x, y), structureType: type, progress: 0 }); return g.OK; } };
    g.Game.rooms = { D: room };
    g.Memory.bait = { rooms: { D: { t: 'T', since: 1, spawnAt: 1 } }, block: {} };
    const builder = h.load('base.builder');
    const calls = [];
    const creep = { name: 'b', room, pos: posAt(25, 30), owner: { username: 'me' },
        memory: { priority: 'xBait', destination: 'D', full: true }, store: { energy: 100, getFreeCapacity: () => 0 },
        getActiveBodyparts: () => 0, upgradeController: () => { calls.push('upgrade'); return g.OK; },
        build: t => { calls.push('build:' + t.structureType); return g.OK; }, travelTo: () => calls.push('travel') };
    h.load('combat.tactics').escape = () => false;
    return { h, g, room, sites, structures, builder, creep, calls, role: h.load('creep.xBait'), posAt };
}

test('a one-source decoy gets a normal base plan, and its creep builds it one site at a time, tower first', () => {
    const s = decoyRoom(3);
    assert.ok(s.builder.planRoom(s.room), 'the plan fits with one source');
    const plan = s.builder.planOf('D');
    assert.ok(plan.structures.spawn.length === 3 && plan.structures.extension.length === 60);
    assert.equal(plan.flags.upgradeMiner, undefined, 'no second source to work');
    const X = t => (t / 50) | 0, Y = t => t % 50;
    s.role.run(s.creep);
    assert.equal(s.sites.length, 1);
    assert.equal(s.sites[0].structureType, s.g.STRUCTURE_TOWER, 'the tower first');
    s.role.run(s.creep);
    assert.equal(s.sites.length, 1, 'no second site while one is open');
    assert.equal(s.calls[s.calls.length - 1], 'build:' + s.g.STRUCTURE_TOWER);
    // The tower stands (full): the next site is the planned spawn.
    const towerSite = s.sites.pop();
    s.structures.push({ structureType: s.g.STRUCTURE_TOWER, my: true, pos: towerSite.pos, store: { energy: 1000, getCapacity: () => 1000 } });
    s.g.Game.time++;
    s.role.run(s.creep);
    assert.equal(s.sites[0].structureType, s.g.STRUCTURE_SPAWN);
    assert.ok(plan.structures.spawn.some(t => X(t) === s.sites[0].pos.x && Y(t) === s.sites[0].pos.y), 'on its planned tile');
    assert.equal(s.calls[s.calls.length - 1], 'upgrade', 'placed this tick; building starts on the next');
});

// shardX E21N32: its tower stood on the planned first spawn tile and its spawn beside it, off the plan
// (both placed 2-4 from the controller before the room had a plan).
test('a decoy\'s spawn bait and first tower go on the plan\'s tiles', () => {
    const X = t => (t / 50) | 0, Y = t => t % 50;
    const s = decoyRoom(1);
    s.g.Memory.bait.rooms.D.spawnAt = undefined;
    s.role.run(s.creep);
    assert.equal(s.sites.length, 0, 'not planned yet: the spawn bait waits for the plan');
    s.builder.planRoom(s.room);
    const plan = s.builder.planOf('D');
    delete s.creep.memory.idle;   // nothing to do went idle (IDLE_RECHECK): looks again once that is over
    s.role.run(s.creep);
    const spawnSite = s.sites.find(x => x.structureType === s.g.STRUCTURE_SPAWN);
    assert.ok(spawnSite, 'spawn bait placed');
    assert.deepEqual([spawnSite.pos.x, spawnSite.pos.y], [X(plan.structures.spawn[0]), Y(plan.structures.spawn[0])], 'on the first planned spawn tile');

    const t = decoyRoom(3);
    t.builder.planRoom(t.room);
    const towers = t.builder.planOf('D').structures.tower;
    t.role.run(t.creep);
    const towerSite = t.sites.find(x => x.structureType === t.g.STRUCTURE_TOWER);
    assert.ok(towerSite && towers.includes(towerSite.pos.x * 50 + towerSite.pos.y), 'the tower on a planned tower tile');
});

test('a decoy off its plan: its stray sites are placed again on the plan; what it built moves only once it is promoted', () => {
    const s = decoyRoom(3);
    // Exits (a gap in each edge), so the paths the sites are checked against lead somewhere.
    s.g.Game.map.getRoomTerrain = () => ({ get: (x, y) => ((x === 0 || y === 0 || x === 49 || y === 49) && !(x > 20 && x < 26) && !(y > 20 && y < 26) ? 1 : 0) });
    s.builder.planRoom(s.room);
    const plan = s.builder.planOf('D');
    const X = t => (t / 50) | 0, Y = t => t % 50;
    const planned = new Set([].concat(...Object.values(plan.structures), plan.roads, plan.paths, Object.values(plan.flags)));
    let off;
    for (let x = 40; x < 47 && off === undefined; x++) for (let y = 40; y < 47; y++) if (!planned.has(x * 50 + y)) { off = x * 50 + y; break; }
    const destroyed = [];
    const mk = (type, tile) => {
        const o = { structureType: type, my: true, pos: s.posAt(X(tile), Y(tile)), store: { energy: 1000, getCapacity: () => 1000 } };
        o.destroy = () => { destroyed.push(type + '@' + X(tile) + ',' + Y(tile)); s.structures.splice(s.structures.indexOf(o), 1); return s.g.OK; };
        s.structures.push(o);
        return o;
    };
    // A spawn bait site off the plan: removed, and placed again at once.
    s.sites.push({ pos: s.posAt(X(off), Y(off)), structureType: s.g.STRUCTURE_SPAWN, progress: 200, remove() { s.sites.splice(s.sites.indexOf(this), 1); } });
    s.g.Memory.bait.rooms.D.spawnAt = s.g.Game.time;
    assert.equal(s.builder.straightenDecoy(s.room), 'site');
    assert.equal(s.sites.length, 0);
    assert.equal(s.g.Memory.bait.rooms.D.spawnAt, undefined, 'the spawn bait goes down again without waiting');

    // E21N32: a tower on the first planned spawn tile, the spawn off the plan.
    const firstSpawn = plan.structures.spawn[0];
    mk(s.g.STRUCTURE_TOWER, firstSpawn);
    mk(s.g.STRUCTURE_SPAWN, off);
    mk(s.g.STRUCTURE_TOWER, plan.structures.tower[0]);
    assert.equal(s.builder.straightenDecoy(s.room), null, 'a decoy keeps what it built');
    assert.deepEqual(destroyed, []);

    // Promoted to a full room (system.shardX): they move, the room never without a tower or a spawn site.
    s.builder.markPromoted('D');
    assert.equal(s.g.Memory.basePlan.D.dx, 1);
    const stray = s.structures.pop();      // the planned tower not built yet: the only tower stays
    assert.equal(s.builder.straightenDecoy(s.room, true), null, 'its only tower stays; the spawn has no free first tile yet');
    s.structures.push(stray);
    assert.equal(s.builder.straightenDecoy(s.room, true), 'tower', 'another tower stands: the stray goes');
    assert.equal(s.builder.straightenDecoy(s.room, true), 'spawn', 'its first spawn tile free now: the spawn goes');
    assert.deepEqual(destroyed, [s.g.STRUCTURE_TOWER + '@' + X(firstSpawn) + ',' + Y(firstSpawn), s.g.STRUCTURE_SPAWN + '@' + X(off) + ',' + Y(off)]);
    assert.equal(s.builder.straightenDecoy(s.room, true), 'done', 'nothing left off the plan');
    assert.deepEqual(JSON.parse(JSON.stringify(s.builder.decoyNext(s.room))), { x: X(firstSpawn), y: Y(firstSpawn), type: s.g.STRUCTURE_SPAWN }, 'rebuilt on its tile');
});

test('a decoy leaves the construction sites to the main rooms: none placed from 50 on the shard', () => {
    const s = decoyRoom(3);
    s.builder.planRoom(s.room);
    for (let i = 0; i < 50; i++) s.g.Game.constructionSites['x' + i] = {};
    s.structures.push({ structureType: s.g.STRUCTURE_TOWER, my: true, pos: s.posAt(30, 30), store: { energy: 1000, getCapacity: () => 1000 } });
    s.role.run(s.creep);
    assert.equal(s.sites.length, 0);
    assert.equal(s.calls[s.calls.length - 1], 'upgrade');
});

test('a decoy creep drops building to upgrade when the controller timer runs low, and with all its level allows built', () => {
    const s = decoyRoom(3);
    s.builder.planRoom(s.room);
    s.sites.push({ pos: s.posAt(30, 30), structureType: s.g.STRUCTURE_EXTENSION, progress: 0 });
    s.room.controller.ticksToDowngrade = 5000;     // under 30% of 20,000
    s.role.run(s.creep);
    assert.equal(s.calls[s.calls.length - 1], 'upgrade');
    s.room.controller.ticksToDowngrade = 8000;     // still under 50%: it finishes the job
    s.role.run(s.creep);
    assert.equal(s.calls[s.calls.length - 1], 'upgrade');
    s.room.controller.ticksToDowngrade = 11000;
    s.role.run(s.creep);
    assert.equal(s.calls[s.calls.length - 1], 'build:' + s.g.STRUCTURE_EXTENSION);
    // Below RCL3 the controller comes first: the tower is the point.
    const r2 = decoyRoom(2);
    r2.sites.push({ pos: r2.posAt(30, 30), structureType: r2.g.STRUCTURE_SPAWN, progress: 200 });
    r2.room.controller.ticksToDowngrade = 9000;
    r2.role.run(r2.creep);
    assert.equal(r2.calls[r2.calls.length - 1], 'upgrade');
});

test('a decoy runs no room upkeep; the room is nobody\'s home', () => {
    const s = decoyRoom(3);
    const spawning = s.h.load('system.spawning');
    let touched = 0;
    const roomGuard = new Proxy({}, { get: () => { touched++; return undefined; } });
    s.g.Game.time = 1001;     // between looks at its spawn
    s.g.Game.spawns = { Spawn1: { name: 'Spawn1', room: { name: 'D', get controller() { touched++; return roomGuard; } } } };
    s.g.Memory.settings = s.g.Memory.settings || {};
    spawning.handleSpawning();
    assert.equal(touched, 0, 'skipped before anything reads the room');
    const room = s.room;
    s.g.Game.spawns.Spawn1.room = room;
    room.storage = { store: { energy: 50000 } };
    s.g.Game.rooms.D = room;
    assert.equal(s.h.load('system.energyFlow').budget(room), null);
    assert.equal(s.h.load('system.bait').isBait('D'), true);
});

const { plain } = require('./harness');
// A decoy's own spawn keeps one creep of its own going.
function localSpawn(energy = 300, { threats = [] } = {}) {
    const s = decoyRoom(3);
    const { g } = s;
    s.h.load('combat.tactics').armedThreats = () => threats;
    g.Game.time = 1000;
    g.Game.cpu.bucket = 5000;
    g.Game.creeps = {};
    s.room.energyAvailable = energy;
    const orders = [];
    const spawn = { name: 'S', room: s.room, spawning: null, isActive: () => true,
        spawnCreep: (body, name, opts) => { orders.push({ body, name, memory: opts.memory }); return g.OK; } };
    return Object.assign(s, { spawn, orders, keep: s.h.load('system.bait').keepLocal });
}

test('a decoy spawn orders one creep with the bait job for its room', () => {
    const s = localSpawn();
    assert.equal(s.keep(s.spawn), true);
    assert.equal(s.orders.length, 1);
    const m = s.orders[0].memory;
    assert.deepEqual([m.priority, m.destination, m.baitFor, m.homeRoom, m.baitLocal], ['xBait', 'D', 'T', 'D', 1]);
    assert.equal(m.xShard, undefined, 'it is already there');
    assert.deepEqual(plain(s.orders[0].body), plain(s.h.load('system.bait').localBody(300)));
    assert.equal(s.keep(s.spawn), false, 'a second spawn the same tick orders none');
    assert.equal(s.orders.length, 1);
});

test('only one of its own at a time; a creep from the sponsor does not count', () => {
    const s = localSpawn();
    s.g.Game.creeps = { ext: { memory: { priority: 'xBait', destination: 'D', xShard: { c: 'X' } } } };
    assert.equal(s.keep(s.spawn), true, 'works alongside the sponsor creep');
    s.g.Game.time += 10;
    s.g.Game.creeps.own = { memory: { priority: 'xBait', destination: 'D', baitLocal: 1 } };
    assert.equal(s.keep(s.spawn), false);
    delete s.g.Game.creeps.own;
    s.g.Game.time += 10;
    assert.equal(s.keep(s.spawn), true, 'the next once it is gone');
});

test('no order short of energy, between looks, spawning, inactive, on a low bucket or with armed hostiles in the room', () => {
    let s = localSpawn(299);
    assert.equal(s.keep(s.spawn), false, 'under 300');
    s = localSpawn(1250);
    assert.equal(s.keep(s.spawn), true);
    assert.equal(plain(s.orders[0].body).filter(p => p === s.g.WORK).length, 5, 'the largest body when the room has it');
    s = localSpawn();
    s.g.Game.time = 1003;
    assert.equal(s.keep(s.spawn), false, 'between looks');
    s = localSpawn();
    s.spawn.spawning = { name: 'x' };
    assert.equal(s.keep(s.spawn), false, 'busy');
    s = localSpawn();
    s.spawn.isActive = () => false;
    assert.equal(s.keep(s.spawn), false, 'over its level allows');
    s = localSpawn();
    s.g.Game.cpu.bucket = 500;
    assert.equal(s.keep(s.spawn), false, 'low bucket');
    s = localSpawn(300, { threats: [{}] });
    assert.equal(s.keep(s.spawn), false, 'it would be shot');
});

test('the next decoy worker is as large as the room\'s energy pays for, up to 5 WORK', () => {
    const { g, h } = localSpawn();
    const { localBody } = h.load('system.bait');
    const cost = parts => parts.reduce((n, p) => n + (p === g.WORK ? 100 : 50), 0);
    const works = e => plain(localBody(e)).filter(p => p === g.WORK).length;
    assert.equal(works(300), 1);
    assert.equal(works(550), 2);
    assert.equal(works(800), 3);
    assert.equal(works(1250), 5);
    assert.equal(works(5000), 5, 'more would be wasted on one source');
    for (const e of [300, 350, 449, 550, 800, 1249, 1250, 5000]) {
        assert.ok(cost(plain(localBody(e))) <= e, 'affordable at ' + e);
        assert.ok(plain(localBody(e)).includes(g.CARRY) && plain(localBody(e)).includes(g.MOVE));
    }
});

function fillCase({ energyAvailable = 300, ext = [], builtTower = true } = {}) {
    const s = decoyRoom(5);
    const { g, room, creep, structures } = s;
    g.CONTROLLER_STRUCTURES[g.STRUCTURE_TOWER][5] = 2;
    g.CONTROLLER_STRUCTURES[g.STRUCTURE_WALL][5] = 0;
    g.CONTROLLER_DOWNGRADE[5] = 80000;
    g.RESOURCE_ENERGY = 'energy';
    room.energyAvailable = energyAvailable;
    room.controller.ticksToDowngrade = 79000;
    if (builtTower) structures.push({ structureType: g.STRUCTURE_TOWER, my: true, pos: s.posAt(40, 40), store: { energy: 1000, getCapacity: () => 1000 } });
    const list = ext.map(([x, y, free, active = true]) => ({ id: 'e' + x, structureType: g.STRUCTURE_EXTENSION, my: true, pos: s.posAt(x, y), store: { getFreeCapacity: () => free }, isActive: () => active }));
    structures.push(...list);
    const realFind = room.find;
    room.find = (type, opts) => {
        const all = realFind(type);
        if (!opts) return all;
        return all.filter(typeof opts.filter === 'function' ? opts.filter : o => o.structureType === opts.filter.structureType);
    };
    const gave = [];
    creep.transfer = t => { gave.push(t.id); return g.OK; };
    creep.pos.findClosestByRange = l => l[0] || null;
    s.g.Game.time += 101;
    return Object.assign(s, { gave, list });
}

test('a decoy worker fills built extensions before building on; none left or the room full, it builds', () => {
    let c = fillCase({ ext: [[30, 30, 50], [31, 30, 0]] });
    c.role.run(c.creep);
    assert.deepEqual(c.gave, ['e30'], 'the one with room');
    c = fillCase({ ext: [[31, 30, 0]] });
    c.role.run(c.creep);
    assert.deepEqual(c.gave, [], 'all full');
    c = fillCase({ energyAvailable: 1250, ext: [[30, 30, 50]] });
    c.role.run(c.creep);
    assert.deepEqual(c.gave, [], 'enough for the largest next worker');
    c = fillCase({ ext: [[30, 30, 50, false]] });
    c.role.run(c.creep);
    assert.deepEqual(c.gave, [], 'not an inactive one: it would never count');
});

test('a low controller timer still comes first', () => {
    const c = fillCase({ ext: [[30, 30, 50]] });
    c.room.controller.ticksToDowngrade = 100;
    c.role.run(c.creep);
    assert.deepEqual(c.gave, []);
    assert.equal(c.calls[c.calls.length - 1], 'upgrade');
});

test('the decoy claimer signs the controller as it claims, when next to it', () => {
    const { g, role, h } = creepSetup();
    const free = room(g, 0);
    g.Game.rooms.W2N22 = free;
    const near = creep(g, free, 0, { claim: true });
    near.pos.isNearTo = () => true;
    near.signController = (c, text) => { near.calls.push('sign'); near.signText = text; return g.OK; };
    role.run(near);
    assert.deepEqual(near.calls.slice(), ['sign', 'claim']);
    assert.match(near.signText, /^Automated to be as annoying as possible/);
    h.load('creep.breach').breach = () => false;
    const far = creep(g, room(g, 0), 0, { claim: true, claimResult: g.ERR_NOT_IN_RANGE });
    far.pos.isNearTo = () => false;
    far.signController = () => far.calls.push('sign');
    role.run(far);
    assert.ok(!far.calls.includes('sign'));
});

test('a decoy bound for a camped room goes on in round the enemy\'s reach instead of waiting outside', () => {
    const { g, role, h } = creepSetup();
    g.RoomPosition = function (x, y, roomName) { Object.assign(this, { x, y, roomName }); };
    const tactics = h.load('combat.tactics');
    tactics.unsafeToEnter = name => name === 'W2N22';   // held by armed players
    tactics.armedThreats = () => [];                     // none where it is
    const marked = [];
    tactics.avoidReach = (name, m) => { marked.push(name); return m; };
    const highway = { name: 'W0N22', find: () => [] };
    const c = creep(g, highway, 0, { claim: true });
    let to = null, opts = null;
    c.pos = { x: 30, y: 25, roomName: 'W0N22' };
    c.travelTo = (t, o) => { to = t; opts = o; c.calls.push('travel'); };
    role.run(c);
    assert.equal(to && to.roomName, 'W2N22', 'on its way in');
    assert.ok(opts && typeof opts.roomCallback === 'function', 'its path kept out of their reach');
    opts.roomCallback('W2N22', {});
    assert.deepEqual(marked, ['W2N22'], 'their reach in the held room, from what we see of it');
});

test('an occupied decoy room: towers filled to the top, then the controller; no building', () => {
    const { g, role, h } = creepSetup();
    h.load('combat.tactics').armedThreats = () => [{}];
    const tower = { structureType: g.STRUCTURE_TOWER, pos: pos(g, 23, 23),
        store: { energy: 950, getCapacity: () => 1000, getFreeCapacity: () => 1000 - tower.store.energy } };
    const r = room(g, 3, { structures: [tower] });
    r.sites.push({ pos: pos(g, 27, 27), structureType: g.STRUCTURE_SPAWN, progress: 0 });
    g.Game.rooms.W2N22 = r;
    const c = creep(g, r, 100);
    role.run(c);
    assert.deepEqual(c.calls.slice(), ['transfer'], '950 of 1000: topped up (no TOWER_FILL threshold)');
    tower.store.energy = 1000;
    role.run(c);
    assert.equal(c.calls[c.calls.length - 1], 'upgrade');
    assert.ok(!c.calls.includes('build'), 'the spawn site left alone');
    assert.equal(r.sites.length, 1, 'no new sites');
});

test('walled in past what a claimer breaks: the sponsor orders a deconstructor (no claim, no GCL slot, upgrade block or not)', () => {
    const { bait } = setup();
    const walled = [{ r: 'B', h: 'shard2:E1N16', e: 'W0N20', cl: 0, k: 350, wh: 79e6, ub: 800 }];
    const out = bait.due(walled, 0, 'shard2', ['E1N16'], [], [], {});
    assert.equal(out.length, 1);
    assert.equal(out[0].memory.dig, 1);
    assert.equal(out[0].memory.claim, 0);
    assert.equal(out[0].memory.destination, 'B');
    // A few thousand hits: a claimer breaks those itself, within the free slots.
    const small = [{ r: 'B', h: 'shard2:E1N16', e: 'W0N20', cl: 0, k: 350, wh: 2000 }];
    assert.equal(bait.due(small, 0, 'shard2', ['E1N16'], [], [], {}).length, 0, 'no free slot: no claimer');
    const claimer = bait.due(small, 1, 'shard2', ['E1N16'], [], [], {})[0];
    assert.equal(claimer.memory.claim, 1);
    assert.equal(claimer.memory.dig, undefined);
    // One on its way: nothing more.
    assert.equal(bait.due(walled, 0, 'shard2', ['E1N16'], [{ memory: { destination: 'B', dig: 1 } }], [], {}).length, 0);
});

test('the deconstructor: WORK and MOVE one for one, as large as the home pays for, no CLAIM', () => {
    const { g, bait } = setup();
    const big = bait.digBody(12900);
    assert.equal(big.length, 50);
    assert.equal(big.filter(p => p === g.WORK).length, 25);
    assert.equal(big.filter(p => p === g.MOVE).length, 25);
    assert.ok(!big.includes(g.CLAIM), 'no CLAIM: it lives 1,500 ticks');
    assert.equal(big[big.length - 1], g.MOVE, 'MOVE last: the last to go when shot');
    assert.equal(bait.digBody(1000).length, 12, '6 pairs for 1,000');
});

test('the hits in a decoy room\'s way go to its sponsor; a deconstructor near its end is not counted, so its replacement comes in time', () => {
    const { g, bait } = setup();
    g.Memory.expandIntel.W2N22 = { n: 2, t: 1 };
    const entry = () => bait.report([target]).find(b => b.r === 'W2N22');
    bait.noteWalls('W2N22', 79e6);
    assert.equal(entry().wh, 79e6);
    assert.equal(entry().n, 0);
    // k is 350 here: more than k + DIG_LEAD to live counts, less doesn't.
    g.Game.creeps.d = { owner: { username: 'me' }, memory: { priority: 'xBait', destination: 'W2N22', dig: 1 }, ticksToLive: 900 };
    assert.equal(entry().n, 1);
    g.Game.creeps.d.ticksToLive = 350 + bait.DIG_LEAD;
    assert.equal(entry().n, 0, 'replaced as it nears its end');
    g.Game.creeps.d = { owner: { username: 'me' }, memory: { priority: 'xBait', destination: 'W2N22' }, ticksToLive: 10 };
    assert.equal(entry().n, 1, 'a claimer counts to the end');
    delete g.Game.creeps.d;
    // The way open: the note goes, and claimers come back.
    bait.noteWalls('W2N22', 0);
    assert.equal(entry().wh, undefined);
    // A note nobody refreshes is dropped in time.
    bait.noteWalls('W2N22', 5e6);
    g.Game.time += 20001;
    assert.equal(entry().wh, undefined);
});

// E26N31 on shardX: the controller in a pocket of someone's old ramparts, the weakest way in through
// 47,36 (63M) and 46,37 (16.4M).
function walledRoom(g) {
    const rampart = (id, x, y, hits) => ({ id, structureType: g.STRUCTURE_RAMPART, my: false, pos: pos(g, x, y), hits });
    const r = room(g, 0);
    r.walls = [rampart('r4736', 47, 36, 62976797), rampart('r4637', 46, 37, 16446039), rampart('r4735', 47, 35, 223452905)];
    r.find = t => (t === g.FIND_STRUCTURES ? r.walls : t === g.FIND_SOURCES ? [{ pos: pos(g, 30, 25) }] : []);
    g.Game.rooms.W2N22 = r;
    g.Game.getObjectById = id => r.walls.find(w => w.id === id) || null;
    // PathFinder (creep.breach): the weakest way, in from 48,36.
    g.PathFinder = { CostMatrix: function () { const m = {}; this.get = (x, y) => m[x * 50 + y] || 0; this.set = (x, y, v) => { m[x * 50 + y] = v; }; },
        search: (from, goal, opts) => {
            opts.roomCallback('W2N22');
            return { incomplete: false, path: [{ x: 48, y: 36 }, { x: 47, y: 36 }, { x: 46, y: 37 }, { x: 45, y: 38 }] };
        } };
    return r;
}

test('a decoy claimer walled in past what it breaks in its life notes the walls and goes: the next is a deconstructor', () => {
    const { g, role } = creepSetup();
    const r = walledRoom(g);
    g.Game.time = 5000;
    const c = creep(g, r, 0, { claim: true, claimResult: g.ERR_NOT_IN_RANGE, creep: { ticksToLive: 200 } });
    c.getActiveBodyparts = t => (t === g.WORK || t === g.ATTACK || t === g.CLAIM ? 1 : 0);
    c.pos.inRangeTo = () => false;
    c.pos.isNearTo = () => false;
    role.run(c);
    assert.equal(c.memory.breachId, 'r4736', 'the same weakest way in');
    assert.equal(g.Memory.bait.wall.W2N22.h, 62976797 + 16446039, 'every barrier on the way');
    assert.equal(c.calls[c.calls.length - 1], 'suicide');
});

test('the deconstructor breaks the claimers\' way in, notes what is left, and goes once it is open', () => {
    const { g, h, role } = creepSetup();
    const r = walledRoom(g);
    g.Game.time = 5000;
    const d = creep(g, r, 0, { creep: { memory: { priority: 'xBait', destination: 'W2N22', baitFor: 'W1N22', claim: 0, dig: 1 }, ticksToLive: 1100 } });
    d.getActiveBodyparts = t => (t === g.WORK || t === g.MOVE ? 25 : 0);
    d.dismantle = w => { d.calls.push('dismantle:' + w.id); return g.OK; };
    d.pos.inRangeTo = () => false;
    d.pos.isNearTo = () => true;
    role.run(d);
    assert.deepEqual(d.calls.slice(), ['dismantle:r4736']);
    assert.equal(g.Memory.bait.wall.W2N22.h, 62976797 + 16446039);
    // Worn down: what is left goes to the sponsor as it goes.
    r.walls[0].hits = 1000;
    g.Game.time += 1;
    role.run(d);
    assert.equal(g.Memory.bait.wall.W2N22.h, 1000 + 16446039);
    // Both gone: the next search finds the way open; the note goes and so does it (a claimer next).
    r.walls = r.walls.slice(2);
    g.Game.time += 10;
    d.calls.length = 0;
    role.run(d);
    assert.equal(g.Memory.bait.wall.W2N22, undefined);
    assert.deepEqual(d.calls.slice(), ['suicide']);
    // Fled and kept out of reach as the decoys are: escape first, and its paths round their reach.
    const tactics = h.load('combat.tactics');
    g.Game.time += 1;                     // a fresh look at the room (runtime.cache is per tick)
    const d2 = creep(g, walledRoom(g), 0, { creep: { memory: { priority: 'xBait', destination: 'W2N22', dig: 1 } } });
    d2.getActiveBodyparts = t => (t === g.WORK ? 25 : 0);
    d2.dismantle = () => d2.calls.push('dismantle');
    tactics.escape = () => true;
    role.run(d2);
    assert.deepEqual(d2.calls.slice(), [], 'fled: nothing else this tick');
    tactics.escape = () => false;
    tactics.armedThreats = () => [{}];
    const marked = [];
    tactics.avoidReach = (name, m) => { marked.push(name); return m; };
    let opts = null;
    d2.travelTo = (t, o) => { opts = o; };
    d2.pos.inRangeTo = () => false;
    d2.pos.isNearTo = () => false;
    role.run(d2);
    assert.ok(opts && typeof opts.roomCallback === 'function', 'its way to the wall kept out of their reach');
    opts.roomCallback('W2N22', {});
    assert.deepEqual(marked, ['W2N22']);
});

test('CPU: isActive only where the room holds more than its level allows; nothing to build or repair is looked at again only after a while', () => {
    let c = fillCase({ ext: [[30, 30, 50], [31, 30, 50]] });
    c.g.CONTROLLER_STRUCTURES[c.g.STRUCTURE_EXTENSION] = Object.assign({}, c.g.CONTROLLER_STRUCTURES[c.g.STRUCTURE_EXTENSION], { 5: 30 });
    let asked = 0;
    for (const e of c.list) e.isActive = () => { asked++; return true; };
    c.role.run(c.creep);
    assert.deepEqual(c.gave, ['e30']);
    assert.equal(asked, 0, 'within its level: every one active, none asked');
    c = fillCase({ ext: [[30, 30, 50, false], [31, 30, 50]] });
    c.g.CONTROLLER_STRUCTURES[c.g.STRUCTURE_EXTENSION] = Object.assign({}, c.g.CONTROLLER_STRUCTURES[c.g.STRUCTURE_EXTENSION], { 5: 1 });
    c.role.run(c.creep);
    assert.deepEqual(c.gave, ['e31'], 'over its level (a downgrade): the inactive one skipped');
    // Nothing of the plan to place: decoyNext not asked again for a while.
    c = fillCase({ energyAvailable: 1250 });
    const builder = c.h.load('base.builder');
    let looks = 0;
    builder.decoySiteRoom = () => true;
    builder.decoyNext = () => { looks++; return null; };
    c.role.run(c.creep);
    c.role.run(c.creep);
    assert.equal(looks, 1);
    c.g.Game.time += 100;
    c.role.run(c.creep);
    assert.equal(looks, 2);
});

test('an idle decoy skips its checks for a while and, its controller timer healthy, works one tick in five', () => {
    const { g, role } = creepSetup();
    const r = room(g, 2);
    g.Game.rooms.W2N22 = r;
    const c = creep(g, r, 100);
    role.run(c);
    assert.equal(c.calls[c.calls.length - 1], 'upgrade');
    assert.equal(c.memory.idle, g.Game.time + role.IDLE_RECHECK, 'nothing to do: idle hold');
    let worked = 0;
    for (let i = 1; i <= role.IDLE_DUTY; i++) {
        g.Game.time += 1;
        const before = c.calls.length;
        role.run(c);
        if (c.calls.length > before) worked++;
    }
    assert.equal(worked, 1, 'one tick in IDLE_DUTY');
    g.Game.time += role.IDLE_RECHECK;
    const before = c.calls.length;
    role.run(c);
    assert.ok(c.calls.length > before, 'hold over: works and looks again');
});

// shardX E29N39, E19N45, E18N44: a far miner of ours held the source's only tile and the decoy searched a way
// round it, through the rooms next door, every few ticks (7-14 CPU each).
test('a decoy whose source has no free tile waits near it, and goes to a source that has one', () => {
    const { g, role } = creepSetup();
    const src = (x, y) => ({ x, y, pos: pos(g, x, y) });
    const run = (sources, others) => {
        const r = room(g, 1), find = r.find;
        r.getTerrain = () => ({ get: (x, y) => ((x === 29 && y === 24) || (x > 5 && x < 15) ? 0 : 1) });
        r.find = t => (t === g.FIND_SOURCES || t === g.FIND_SOURCES_ACTIVE ? sources : t === g.FIND_CREEPS ? others : find(t));
        g.Game.rooms.W2N22 = r;
        g.Game.time++;
        const trips = [];
        const c = creep(g, r, 0, { creep: { harvest: () => g.ERR_NOT_IN_RANGE, travelTo: (t, o) => trips.push([t.pos.x, o.range]) } });
        role.run(c);
        return JSON.stringify(trips);
    };
    const miner = { name: 'miner', pos: pos(g, 29, 24) };
    assert.equal(run([src(30, 25)], []), JSON.stringify([[30, 1]]), 'free: up to it');
    assert.equal(run([src(30, 25)], [miner]), JSON.stringify([[30, 3]]), 'taken: waits within 3, no search round the miner');
    assert.equal(run([src(30, 25), src(10, 10)], [miner]), JSON.stringify([[10, 1]]), 'the other source is free');
});
