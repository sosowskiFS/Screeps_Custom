const test = require('node:test');
const assert = require('node:assert/strict');
const { harness, plain } = require('./harness');

// Home E10N10 (sponsor), candidate E14N10 four rooms east. Every room nearby is scouted and empty.
function setup({ ema = 150, harasser = 10, roomCpu = 5, scouted = true } = {}) {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    g.RESOURCE_ENERGY = 'energy';
    g.ERR_GCL_NOT_ENOUGH = -15;
    g.Game.time = 100000;
    g.Game.cpu.limit = 230;
    g.Game.gcl = { level: 40 };
    g.Game.shard = { name: 'shard3' };   // shard1/shard2 never expand (system.expansion NO_EXPAND_SHARDS)
    g.console = { log: () => {} };
    const expansion = h.load('system.expansion');
    const home = { name: 'E10N10', controller: { my: true, level: 7 }, storage: { store: { energy: 200000 } },
        find: type => type === g.FIND_MY_SPAWNS ? [{ owner: { username: 'me' } }] : [] };
    g.Game.rooms = { E10N10: home };
    g.Game.spawns = { S: { owner: { username: 'me' }, room: home } };
    g.Memory.cpuGov = { ema, shed: 0 };
    // A guard already posted at the candidate (creep.roomGuard): these tests are about the other orders.
    g.Game.creeps = { guard: { memory: { priority: 'roomGuard', destination: 'E14N10' }, ticksToLive: 1400 } };
    g.Memory.roomCPU = { E10N10: { a: roomCpu, n: 500, l: 1 }, '~harasser': { a: harasser, n: 500, l: 1 } };
    g.Game.map.getRoomLinearDistance = (a, b) => expansion.linear(a, b);
    g.Game.map.findRoute = (from, to) => [{ room: to }];
    g.Game.map.describeExits = name => {
        const p = expansion.parse(name);
        return { 1: expansion.format(p.x, p.y - 1), 3: expansion.format(p.x + 1, p.y), 5: expansion.format(p.x, p.y + 1), 7: expansion.format(p.x - 1, p.y) };
    };
    g.Game.map.getRoomTerrain = () => ({ get: (x, y) => (x === 0 || y === 0 || x === 49 || y === 49 ? 1 : 0) });
    g.Memory.expandIntel = {};
    for (const name of expansion.around('E12N10', 4).concat(scouted ? expansion.around('E10N10', 6) : [])) g.Memory.expandIntel[name] = { t: g.Game.time };
    const candidate = { t: g.Game.time, n: 2, c: [25, 10], s: [[10, 30], [40, 30]], m: [20, 40] };
    g.Memory.expandIntel.E14N10 = candidate;
    return { h, g, expansion, candidate };
}

test('room coordinates: names round-trip and distance works across the W/E and N/S lines', () => {
    const { expansion } = setup();
    for (const name of ['E0N0', 'W0S0', 'E14N10', 'W3S12']) assert.equal(expansion.format(expansion.parse(name).x, expansion.parse(name).y), name);
    assert.equal(expansion.linear('E0N5', 'W0N5'), 1);
    assert.equal(expansion.linear('E3N0', 'E3S0'), 1);
    assert.equal(expansion.around('E5N5', 1).length, 8);
});

test('CPU budget: shard average minus harassers plus one average room must stay at or under 85% of the limit', () => {
    let s = setup({ ema: 150 });
    assert.deepEqual([s.expansion.budget().projected, s.expansion.budget().allowed], [145, true]);
    s = setup({ ema: 200, harasser: 10 });      // 200 - 10 + 5 = 195 <= 195.5
    assert.equal(s.expansion.budget().allowed, true, 'harasser CPU is free CPU');
    s = setup({ ema: 200, harasser: 0 });       // 205 > 195.5
    assert.equal(s.expansion.budget().allowed, false);
});

test('candidate rules: spacing from our and whitelisted rooms, claimed neighbours, reservations, keepers, scouting', () => {
    const { g, expansion, candidate } = setup();
    const ctx = () => ({ mine: ['E10N10'], me: 'me', bad: {} });
    assert.equal(expansion.invalidReason('E14N10', candidate, ctx()), null);
    assert.match(expansion.invalidReason('E12N10', Object.assign({}, candidate), ctx()), /within 2 of our room/);
    g.Memory.whiteList = ['friend'];
    g.Memory.expandIntel.E16N11 = { t: g.Game.time, o: 'friend' };
    assert.match(expansion.invalidReason('E14N10', candidate, ctx()), /whitelisted E16N11/);
    delete g.Memory.expandIntel.E16N11.o;
    g.Memory.badRooms = { E15N9: { o: 'enemy', t: g.Game.time } };
    assert.match(expansion.invalidReason('E14N10', candidate, ctx()), /next to claimed E15N9/);
    g.Memory.badRooms = {};
    g.Memory.expandIntel.E15N10 = { t: g.Game.time, r: 'enemy' };   // reserved neighbour: fine
    assert.equal(expansion.invalidReason('E14N10', candidate, ctx()), null);
    assert.match(expansion.invalidReason('E14N10', Object.assign({}, candidate, { r: 'enemy' }), ctx()), /reserved by enemy/);
    assert.match(expansion.invalidReason('E14N10', Object.assign({}, candidate, { k: 1 }), ctx()), /source keepers/);
    delete g.Memory.expandIntel.E13N11;
    assert.match(expansion.invalidReason('E14N10', candidate, ctx()), /not scouted/);
});

test('ranking: farther from our rooms and more free remote sources around rank higher', () => {
    const { g, expansion } = setup();
    const near = expansion.score('E13N10', ['E10N10']);
    const far = expansion.score('E15N10', ['E10N10']);
    assert.ok(far.score > near.score);
    g.Memory.expandIntel.E16N10 = { t: g.Game.time, n: 2 };   // east of E15N10: free remote sources
    g.Memory.expandIntel.E15N9 = { t: g.Game.time, n: 1, r: 'enemy' };   // reserved by someone else: not counted
    // E16N10 (2) and E14N10 (2, the other candidate) count; E15N9 is reserved by someone else.
    assert.equal(expansion.score('E15N10', ['E10N10']).remote, 4);
});

test('the planner check uses terrain plus recorded positions', () => {
    const { expansion, candidate } = setup();
    assert.equal(expansion.planCheck('E14N10', candidate), true);
    assert.equal(candidate.p, 1);
});

test('claim, then helpers until the terminal is built; the sponsor spawns them', () => {
    const { g, expansion } = setup();
    expansion.run();
    assert.equal(g.Memory.expansion.t, 'E14N10');
    assert.deepEqual(plain(expansion.spawnOrder('E10N10')), { type: 'claim', target: 'E14N10' });
    assert.equal(expansion.spawnOrder('E1N1'), null);
    expansion.claimed('E14N10');
    assert.deepEqual(plain(expansion.spawnOrder('E10N10')), { type: 'helper', target: 'E14N10', max: expansion.HELPERS });
    const room = { name: 'E14N10', controller: { my: true, level: 6 }, find: () => [] };
    g.Game.rooms.E14N10 = room;
    expansion.run();
    assert.equal(g.Memory.expansion.t, 'E14N10', 'still developing');
    room.terminal = { my: true };
    expansion.run();
    assert.equal(g.Memory.expansion.t, undefined, 'done once the terminal stands');
    assert.equal(expansion.spawnOrder('E10N10'), null);
});

test('no spare CPU: no expansion and no scanning; GCL refusal backs off; failures cool down', () => {
    let s = setup({ ema: 220, harasser: 0 });
    s.expansion.run();
    assert.equal(s.g.Memory.expansion.t, undefined);
    assert.ok(!s.g.Memory.expansion.scan, 'no intel gathering while capped');

    s = setup();
    s.expansion.run();
    s.expansion.claimFailed('E14N10', s.g.ERR_GCL_NOT_ENOUGH);
    assert.equal(s.g.Memory.expansion.t, undefined);
    assert.ok(s.g.Memory.expansion.gcl > s.g.Game.time);
    assert.ok(!s.g.Memory.expansion.bad.E14N10, 'the room itself is still fine');

    s = setup();
    s.expansion.run();
    s.g.Game.time += 6000;   // claimer never made it
    s.expansion.run();
    assert.ok(s.g.Memory.expansion.bad.E14N10);
    s.g.Memory.expansion.next = 0;
    s.expansion.run();
    assert.equal(s.g.Memory.expansion.t, undefined, 'not retried during the cool-down');
});

test('the claim does not time out while a claimer is on its way (shard3 E25N43)', () => {
    const { g, expansion } = setup();
    expansion.run();
    assert.equal(g.Memory.expansion.t, 'E14N10');
    g.Game.creeps = { c: { memory: { priority: 'claimer', destination: 'E14N10' } } };
    g.Game.time += 6000;
    expansion.run();
    assert.equal(g.Memory.expansion.t, 'E14N10', 'still claiming');
    assert.ok(!g.Memory.expansion.bad.E14N10);
});

test('a refused claim on a room that is already ours is ignored', () => {
    const { g, expansion } = setup();
    expansion.run();
    g.Game.rooms.E14N10 = { name: 'E14N10', controller: { my: true }, find: () => [] };
    expansion.claimFailed('E14N10', g.ERR_INVALID_TARGET);
    assert.equal(g.Memory.expansion.t, 'E14N10');
    assert.ok(!g.Memory.expansion.bad.E14N10);
});

test('a room of ours without a terminal is supported even after its expansion was dropped', () => {
    const { g, expansion } = setup({ ema: 220, harasser: 0 });   // no CPU to expand: only the safety net acts
    g.Memory.expansion = { next: 0, bad: { E14N10: g.Game.time - 10 } };
    g.Game.rooms.E14N10 = { name: 'E14N10', controller: { my: true, level: 1 }, find: () => [] };
    g.Game.time = 100100;
    expansion.run();
    assert.equal(g.Memory.expansion.t, 'E14N10');
    assert.equal(g.Memory.expansion.st, 'develop');
    assert.ok(!g.Memory.expansion.bad.E14N10, 'its old failure mark is cleared');
    assert.deepEqual(plain(expansion.spawnOrder('E10N10')), { type: 'helper', target: 'E14N10', max: expansion.HELPERS });
});

test('shard1/shard2 never expand; a room an expansion there already claimed is handed to retirement (shard2 E26N27)', () => {
    const { g, expansion } = setup();
    g.Game.shard = { name: 'shard2' };
    g.Memory.expansion = { next: 0, bad: {}, t: 'E14N10', sp: 'E10N10', st: 'develop', since: 1 };
    g.Game.rooms.E14N10 = { name: 'E14N10', controller: { my: true, level: 2 }, find: () => [] };
    expansion.run();
    assert.equal(g.Memory.expansion.t, undefined);
    assert.equal(g.Memory.retire.rooms.E14N10.st, 'drain', 'retired: drained, then unclaimed');
    assert.equal(expansion.spawnOrder('E10N10'), null);
    g.Memory.expansion.next = 0;
    expansion.run();
    assert.equal(g.Memory.expansion.t, undefined, 'no new expansion');
    assert.ok(!g.Memory.expansion.scan, 'no scanning either');
});

// shardX W1N9 adopted the bait room E2N11 as a young room and sent it helpers and guards for days,
// instead of rushing its own controller to RCL8.
test('shardX: normal rooms sponsor and scout, a decoy never does; it is never adopted, and a support under way is dropped', () => {
    const { g, expansion } = setup();
    g.Game.shard = { name: 'shardX' };
    g.Memory.bait = { rooms: { E11N10: { t: 'E11N10' } } };
    g.Game.rooms.E11N10 = Object.assign({}, g.Game.rooms.E10N10, { name: 'E11N10' });
    assert.deepEqual(plain(expansion.sponsors()), ['E10N10'], 'a decoy with a full base sponsors nothing');
    assert.deepEqual(plain(expansion.scoutHomes()), ['E10N10']);
    g.Game.rooms.E11N10 = { name: 'E11N10', controller: { my: true, level: 3 }, find: () => [] };
    g.Game.rooms.E10N10.terminal = { my: true };
    g.Memory.expansion = { next: 0, bad: {}, t: 'E11N10', sp: 'E10N10', st: 'develop', since: 1 };
    g.Game.creeps.h1 = { memory: { priority: 'helper', destination: 'E11N10', homeRoom: 'E10N10', path: ['E11N10'] } };
    g.Game.creeps.other = { memory: { priority: 'helper', destination: 'E11N10', homeRoom: 'E9N10' } };
    g.Game.time = 100001;
    expansion.run();
    assert.equal(g.Memory.expansion.t, undefined, 'the bait room is no longer supported');
    assert.equal(g.Memory.expansion.bad.E11N10, undefined, 'not marked bad');
    assert.equal(g.Game.creeps.h1.memory.destination, 'E10N10', "the sponsor's helper goes home");
    assert.equal(g.Game.creeps.other.memory.destination, 'E11N10');
    assert.equal(expansion.spawnOrder('E10N10'), null, 'no more helpers or guards');
    g.Memory.expansion.next = Infinity;
    g.Game.time = 100100;
    expansion.run();
    assert.equal(g.Memory.expansion.t, undefined, 'and it is not adopted again');
    // Made a normal room: adopted.
    delete g.Memory.bait.rooms.E11N10;
    g.Game.time = 100200;
    expansion.run();
    assert.equal(g.Memory.expansion.t, 'E11N10');
    assert.equal(g.Memory.expansion.sp, 'E10N10');
});

test('shardX: a room 2 away (room, decoy, new room) and next to a whitelisted player will do; next door to ours or to anyone else will not', () => {
    const { g, expansion, candidate } = setup();
    const ctx = { mine: ['E10N10'], me: 'me', bad: {} };
    g.Memory.whiteList = ['Bezoka'];
    g.Memory.expandIntel.E12N11 = { t: g.Game.time, o: 'Bezoka' };
    assert.match(expansion.invalidReason('E12N10', candidate, ctx), /within 2 of our room/, 'elsewhere: as before');
    g.Game.shard = { name: 'shardX' };
    assert.equal(expansion.invalidReason('E12N10', candidate, ctx), null);
    assert.match(expansion.invalidReason('E11N11', candidate, ctx), /within 1 of our room/, 'diagonal too');
    assert.match(expansion.invalidReason('E12N10', { t: g.Game.time, n: 1 }, ctx), /fewer than 2 sources/);
    g.Memory.expandIntel.E12N11.o = 'enemy';
    assert.match(expansion.invalidReason('E12N10', candidate, ctx), /next to claimed E12N11/);
});

test('shardX: decoys are no rooms of ours to keep a distance from; the nearer our normal rooms and the more of them, the higher', () => {
    const { g, expansion, candidate } = setup();
    g.Game.shard = { name: 'shardX' };
    delete g.Memory.expandIntel.E14N10;
    g.Memory.expandIntel.E13N12 = Object.assign({}, candidate);
    g.Memory.expandIntel.E12N8 = Object.assign({}, candidate);
    g.Memory.bait = { rooms: { E11N8: { t: 'E10N10' } } };
    g.Game.rooms.E11N8 = { name: 'E11N8', controller: { my: true, level: 3, owner: { username: 'me' } }, find: () => [] };
    let list = expansion.candidates().filter(c => !c.reason);
    assert.equal(list.map(c => c.room + ' ' + c.near).join(), 'E12N8 4,E13N12 3', 'beside a decoy: fine, and the nearer first');
    // A second normal room near the farther one: two that can help beat one.
    g.Game.rooms.E15N12 = { name: 'E15N12', controller: { my: true, level: 7, owner: { username: 'me' } }, find: () => [] };
    list = expansion.candidates().filter(c => !c.reason);
    assert.equal(list.map(c => c.room + ' ' + c.near).join(), 'E13N12 7,E12N8 6');
});

test('shardX: E26N31 and E29N33 go first, before the area is known; GCL counts every shard\'s rooms', () => {
    const { g, h, expansion, candidate } = setup();
    g.Game.shard = { name: 'shardX' };
    const home = g.Game.rooms.E10N10;
    g.Game.rooms = { E28N31: Object.assign(home, { name: 'E28N31', terminal: { my: true } }) };
    g.Memory.roomCPU.E28N31 = g.Memory.roomCPU.E10N10;
    g.Memory.expandIntel = {};
    for (const name of expansion.around('E29N33', 1).concat(expansion.around('E31N31', 1))) g.Memory.expandIntel[name] = { t: g.Game.time };
    g.Memory.expandIntel.E31N31 = Object.assign({}, candidate);
    g.Memory.expandIntel.E29N33 = Object.assign({}, candidate);
    h.load('system.shardX').homeCounts = () => [30, 9, undefined];
    assert.equal(expansion.roomsOwned(), 40);
    g.Game.time = 100001;
    expansion.run();
    assert.equal(g.Memory.expansion && g.Memory.expansion.t, undefined, 'GCL 40, all taken');
    assert.ok(!g.Memory.expansion.scan, 'and no decoy to give one up: not even scanning');
    // A decoy next door gives its slot up.
    const gone = [];
    g.Memory.bait = { rooms: { E29N34: { t: 'E29N36' } } };
    g.Game.rooms.E29N34 = { name: 'E29N34', controller: { my: true, level: 4, owner: { username: 'me' }, unclaim: () => { gone.push('E29N34'); return g.OK; } }, find: () => [] };
    g.Memory.expansion.next = 0;
    expansion.run();
    h.load('system.bait').leave();
    assert.equal(gone.join(), 'E29N34');
    assert.equal(g.Memory.expansion.t, 'E29N33');
    // With a slot free, no decoy goes.
    delete g.Memory.expansion.t;
    g.Memory.bait.rooms.E29N34 = { t: 'E29N36' };
    g.Game.gcl.level = 42;
    g.Memory.expansion.next = 0;
    expansion.run();
    h.load('system.bait').leave();
    assert.equal(gone.length, 1);
    assert.equal(g.Memory.expansion.t, 'E29N33');
    assert.equal(g.Memory.expansion.sp, 'E28N31');
    assert.ok(g.Memory.expansion.cov < 50);
});

// shardX with three normal rooms able to sponsor, and candidates near them.
function several(shard = 'shardX', { ema = 100, gcl = 40 } = {}) {
    const s = setup({ ema, harasser: 0 }), { g, h, expansion, candidate } = s;
    g.Game.shard = { name: shard };
    h.load('system.shardX').homeCounts = () => [];
    g.Game.gcl.level = gcl;
    const fit = Object.assign(g.Game.rooms.E10N10, { terminal: { my: true } });
    g.Game.rooms = {};
    for (const name of ['E11N12', 'E16N12', 'E13N16']) {
        g.Game.rooms[name] = Object.assign({}, fit, { name, controller: { my: true, level: 7, owner: { username: 'me' } } });
        g.Memory.roomCPU[name] = { a: 5, n: 500, l: 1 };
    }
    delete g.Memory.roomCPU.E10N10;
    g.Memory.expandIntel = {};
    for (const name of expansion.around('E13N13', 9)) g.Memory.expandIntel[name] = { t: g.Game.time };
    for (const name of ['E13N12', 'E18N12', 'E13N18', 'E11N17']) g.Memory.expandIntel[name] = Object.assign({}, candidate);
    g.Game.creeps = {};
    // Ticks until nothing more is started.
    s.go = (n = 60) => { for (let i = 0; i < n; i++) { g.Game.time += 10; expansion.run(); } return plain(expansion.jobs()); };
    return s;
}

test('shardX: several rooms are claimed and built at once, each from a sponsor of its own', () => {
    const s = several(), { g, expansion } = s;
    const under = s.go();
    assert.equal(under.length, 3, 'as many as there are sponsors');
    assert.equal(new Set(under.map(j => j.sp)).size, 3);
    assert.equal(new Set(under.map(j => j.t)).size, 3);
    for (const a of under) for (const b of under) if (a !== b) assert.ok(expansion.linear(a.t, b.t) > 1, 'never next door to each other');
    for (const j of under) assert.deepEqual(plain(expansion.spawnOrder(j.sp)), { type: 'claim', target: j.t }, 'each sponsor its own');
    // The second is claimed, the others go on; the first is lost to someone else.
    const [first, second, third] = under;
    expansion.claimed(second.t);
    assert.equal(expansion.job(second.t).st, 'develop');
    assert.equal(expansion.job(first.t).st, 'claim');
    g.Game.rooms[second.t] = { name: second.t, controller: { my: true, level: 1, owner: { username: 'me' } }, find: () => [] };
    g.Game.rooms[first.t] = { name: first.t, controller: { owner: { username: 'rival' } }, find: () => [] };
    g.Memory.expansion.next = Infinity;
    g.Game.time++;
    expansion.run();
    assert.deepEqual(plain(expansion.jobs()).map(j => [j.t, j.sp, j.st]), [[second.t, second.sp, 'develop'], [third.t, third.sp, 'claim']]);
    assert.ok(g.Memory.expansion.bad[first.t]);
    // The second stands on its own: only the third is left.
    g.Game.rooms[second.t].terminal = { my: true };
    g.Game.time++;
    expansion.run();
    assert.deepEqual(plain(expansion.jobs()).map(j => j.t), [third.t]);
    assert.equal(g.Memory.expansion.more, undefined);
});

test('several rooms at once: only as many as GCL and the CPU of all of them grown up allow; elsewhere one at a time', () => {
    // 3 rooms owned: rooms being claimed take their slots too.
    assert.equal(several('shardX', { gcl: 5 }).go().length, 2);
    // Cap 195.5: 183 + 5 for the next + 5 for each under way.
    assert.equal(several('shardX', { ema: 183 }).go().length, 2);
    const other = several('shard3');
    for (const name of ['E21N12', 'E13N21']) other.g.Memory.expandIntel[name] = Object.assign({}, other.candidate);
    assert.equal(other.expansion.candidates().filter(c => !c.reason).length, 2);
    assert.equal(other.go().length, 1);
});

test('shardX: the scan goes on while rooms are built up; not without CPU to spare', () => {
    const s = several(), { g, expansion } = s;
    s.go();
    assert.ok(g.Memory.expansion.scan > g.Game.time);
    g.Memory.cpuGov.ema = 229;
    s.go();
    assert.equal(g.Memory.expansion.scan, undefined);
    assert.equal(expansion.jobs().length, 3, 'those under way go on');
});

test('shardX: a scout goes to an unseen first pick from the nearest home, observer or not, while another room is built up', () => {
    const { g, h, expansion } = setup();
    g.Game.shard = { name: 'shardX' };
    h.load('system.reachability').reachable = () => true;
    const fit = g.Game.rooms.E10N10;
    g.Game.rooms = {};
    for (const name of ['E28N31', 'E19N44']) g.Game.rooms[name] = Object.assign({}, fit, { name });
    g.Memory.observerList = { E28N31: ['o'] };
    g.Memory.expandIntel = {};
    for (const name of expansion.around('E29N33', 1).concat('E29N33')) if (name !== 'E28N33' && name !== 'E29N33') g.Memory.expandIntel[name] = { t: g.Game.time };
    g.Memory.expansion = { next: Infinity, bad: {}, t: 'E26N31', sp: 'E28N31', st: 'develop', since: 1, scan: g.Game.time + 500 };
    assert.deepEqual(plain(expansion.burstScoutTargets('E19N44')), [], 'not the nearest home');
    assert.deepEqual(plain(expansion.burstScoutTargets('E28N31')).sort(), ['E28N33', 'E29N33']);
    g.Game.time += 20;
    g.Game.creeps = { s: { memory: { priority: 'farScout', homeRoom: 'E28N31', targets: ['E29N33'] } } };
    assert.deepEqual(plain(expansion.burstScoutTargets('E28N31')), [], 'one at a time');
    g.Game.creeps = {};
    g.Memory.expandIntel.E29N33 = g.Memory.expandIntel.E28N33 = { t: g.Game.time };
    g.Game.time += 20;
    assert.deepEqual(plain(expansion.burstScoutTargets('E28N31')), [], 'seen');
});

test('expansion() between ticks: the CPU line uses the averages kept in heap; valid and ruled-out rooms apart', () => {
    const { g, h, expansion, candidate } = setup();
    g.Game.shard = { name: 'shardX' };
    let text = '';
    g.console = { log: t => { text += t; } };
    g.Memory.expandIntel.E13N10 = Object.assign({}, candidate, { r: 'KyberPrizrak' });
    h.load('runtime.heapMemory').detach();
    assert.equal(g.Memory.roomCPU, undefined);
    assert.equal(expansion.report(), '1 valid candidates');
    assert.match(text, /\(1 rooms, .*: room to expand/);
    assert.match(text, /Valid candidates \(1\), best first:\n {2}E14N10: score/);
    assert.match(text, /ruled out for now \(1;[^\n]*\n {2}E13N10: reserved by KyberPrizrak/);
    assert.match(text, /First picks not scouted yet: E26N31, E29N33/);
    assert.equal(g.Memory.roomCPU, undefined, 'and off Memory again');
});

test('shardX: a far decoy on the FIRST list stays as a normal room when the rules allow it, no other does', () => {
    const { g, expansion } = setup();
    g.Game.shard = { name: 'shardX' };
    g.Memory.whiteList = ['Bezoka'];
    g.Memory.expandIntel = { E26N32: { t: g.Game.time, o: 'Bezoka' } };      // the rest unscouted: no matter, it is ours
    const at = (x, y) => ({ pos: { x, y } });
    const held = name => { g.Game.rooms[name] = { name, controller: { my: true, level: 3, owner: { username: 'me' }, pos: { x: 25, y: 10 } },
        find: t => (t === g.FIND_SOURCES ? [at(10, 30), at(40, 30)] : t === g.FIND_MINERALS ? [at(20, 40)] : []) }; };
    held('E26N31'); held('E17N44');
    assert.equal(expansion.takeOver('E26N31', ['E28N31']), true);
    assert.equal(expansion.takeOver('E17N44', ['E19N44']), false);
    assert.equal(expansion.takeOver('E26N31', ['E27N31']), false, 'next door to a real room');
    g.Memory.expandIntel.E26N32.o = 'enemy';
    assert.equal(expansion.takeOver('E26N31', ['E28N31']), false, 'next door to an enemy');
    g.Memory.expandIntel.E26N32.o = 'Bezoka';
    g.Memory.settings = { autoExpand: false };
    assert.equal(expansion.takeOver('E26N31', ['E28N31']), false, 'expansion switched off');
});

test('scouting starts at RCL6 whatever is stored; a claim waits for a fit sponsor', () => {
    const { g, expansion } = setup();
    const home = g.Game.rooms.E10N10;
    home.controller.level = 5;
    expansion.run();
    assert.ok(!g.Memory.expansion.scan, 'RCL5: no scouting');
    home.controller.level = 6;
    home.storage.store.energy = 5000;
    g.Memory.expansion.next = 0;
    expansion.run();
    assert.ok(g.Memory.expansion.scan > g.Game.time, 'RCL6 with 5,000 stored: scanning');
    assert.equal(g.Memory.expansion.t, undefined, 'but no claim: it cannot sponsor yet');
    home.storage.store.energy = 200000;
    g.Memory.expansion.next = 0;
    expansion.run();
    assert.equal(g.Memory.expansion.t, 'E14N10');
});

test('no claim until most of the area is known (the best room, not the first seen); after long enough, from what is known', () => {
    const { g, expansion } = setup({ scouted: false });
    expansion.run();
    assert.equal(g.Memory.expansion.t, undefined, 'a valid candidate, but only part of the area scouted');
    assert.ok(g.Memory.expansion.cov < expansion.COVERAGE * 100);
    assert.ok(g.Memory.expansion.scan > g.Game.time, 'scanning on');
    g.Game.time += expansion.SCAN_PATIENCE;
    for (const name in g.Memory.expandIntel) g.Memory.expandIntel[name].t = g.Game.time;
    g.Memory.expansion.next = 0;
    expansion.run();
    assert.equal(g.Memory.expansion.t, 'E14N10', 'scanned long enough: the best of what is known');
});

// Seasonal World: 100 CPU, one young home.
function seasonSetup(opts = {}) {
    const s = setup(Object.assign({ ema: 30, harasser: 0 }, opts));
    s.g.Game.shard = { name: 'shardSeason' };
    s.g.Game.cpu.limit = 100;
    return s;
}

test('Seasonal World: scouting from RCL3 without a storage, sponsoring from RCL4 with 10k stored', () => {
    const { g, expansion } = seasonSetup();
    const home = g.Game.rooms.E10N10;
    home.controller.level = 2;
    delete home.storage;
    expansion.run();
    assert.ok(!g.Memory.expansion.scan, 'RCL2: no scouting');
    home.controller.level = 3;
    g.Memory.expansion.next = 0;
    expansion.run();
    assert.ok(g.Memory.expansion.scan > g.Game.time, 'RCL3, no storage: scanning');
    assert.equal(g.Memory.expansion.t, undefined, 'no sponsor yet');
    assert.ok(g.Memory.expansion.next <= g.Game.time + 100, 'evaluated again within 100 ticks');
    home.controller.level = 4;
    home.storage = { store: { energy: 10000 } };
    g.Memory.expansion.next = 0;
    expansion.run();
    assert.equal(g.Memory.expansion.t, 'E14N10', 'RCL4 with 10k: claims');
    assert.equal(expansion.sponsorFit(home), true);
    // The MMO keeps its bar.
    const mmo = setup();
    mmo.g.Game.rooms.E10N10.controller.level = 4;
    assert.equal(mmo.expansion.sponsorFit(mmo.g.Game.rooms.E10N10), false);
    assert.equal(mmo.expansion.scoutFit(mmo.g.Game.rooms.E10N10), false);
});

test('Seasonal World: scans ahead while GCL is short, claims as soon as it allows; GCL refusal backs off briefly', () => {
    const { g, expansion } = seasonSetup();
    g.Game.gcl = { level: 1 };
    expansion.run();
    assert.ok(g.Memory.expansion.scan > g.Game.time, 'scanning while GCL 1 holds one room');
    assert.equal(g.Memory.expansion.t, undefined, 'no claim at GCL 1');
    g.Game.gcl = { level: 2 };
    g.Memory.expansion.next = 0;
    expansion.run();
    assert.equal(g.Memory.expansion.t, 'E14N10');
    expansion.claimFailed('E14N10', g.ERR_GCL_NOT_ENOUGH);
    assert.equal(g.Memory.expansion.gcl, g.Game.time + expansion.SEASON.GCL_BACKOFF);
    // The MMO does not scan while GCL is short.
    const mmo = setup();
    mmo.g.Game.gcl = { level: 1 };
    mmo.expansion.run();
    assert.ok(!mmo.g.Memory.expansion.scan);
});

test('Seasonal World: half the area known is enough to claim', () => {
    const { g, expansion } = seasonSetup({ scouted: false });
    // Know a little over half of the area around the home.
    const area = expansion.around('E10N10', 6);
    for (const name of area.slice(0, Math.ceil(area.length * 0.55))) g.Memory.expandIntel[name] = g.Memory.expandIntel[name] || { t: g.Game.time };
    expansion.run();
    assert.ok(g.Memory.expansion.cov >= 50);
    assert.equal(g.Memory.expansion.t, 'E14N10');
});

test('Seasonal World: support ends once the new room has RCL3, a spawn and a tower; it is not adopted again', () => {
    const { g, expansion } = seasonSetup();
    expansion.run();
    expansion.claimed('E14N10');
    const structures = [];
    const room = { name: 'E14N10', controller: { my: true, level: 3 },
        find: (type, opts) => type === g.FIND_MY_SPAWNS ? structures.filter(s => s.structureType === 'spawn')
            : type === g.FIND_MY_STRUCTURES ? structures.filter(s => !opts || s.structureType === opts.filter.structureType) : [] };
    g.Game.rooms.E14N10 = room;
    structures.push({ structureType: 'spawn' });
    expansion.run();
    assert.equal(g.Memory.expansion.t, 'E14N10', 'no tower yet: still supported');
    structures.push({ structureType: g.STRUCTURE_TOWER });
    expansion.run();
    assert.equal(g.Memory.expansion.t, undefined, 'on its own: the next claim may follow');
    g.Game.time = 100100;   // the adoption check (every 100 ticks) leaves it alone
    g.Memory.expansion.next = g.Game.time + 1000;
    expansion.run();
    assert.equal(g.Memory.expansion.t, undefined);
    // On the MMO the same room is supported until its terminal.
    assert.equal(setup().expansion.onOwn(room), false);
});

test('Seasonal World: rooms with a highway exit near a crossroads rank above rooms with more remotes', () => {
    const { g, expansion } = seasonSetup();
    const t = g.Game.time;
    // shardSeason around E18S22 / E15S21 (2026-12-04), with the rooms' real exits: E21S22 has 3 free
    // remote sources but no west exit onto the E20 highway; E21S19 exits south onto E21S20 and is 1
    // from the E20S20 crossroads; E19S19 exits onto two highways and sits diagonal to E20S20.
    Object.assign(g.Memory.expandIntel, {
        E21S21: { t, n: 1 }, E21S23: { t, n: 2 }, E18S19: { t, n: 1 },
    });
    const all = g.Game.map.describeExits;
    const only = { E21S22: ['1', '3', '5'], E21S19: ['1', '3', '5'] };
    g.Game.map.describeExits = name => {
        const exits = all(name);
        if (only[name]) for (const dir of Object.keys(exits)) if (!only[name].includes(dir)) delete exits[dir];
        return exits;
    };
    const mine = ['E18S22', 'E15S21'];
    const top = expansion.score('E19S19', mine);
    assert.deepEqual([top.highway, top.corner, top.score], [true, 1, 3 + 1 + 3 + 6]);
    const south = expansion.score('E21S19', mine);
    assert.deepEqual([south.highway, south.corner, south.score], [true, 1, 3 + 0 + 3 + 6]);
    const walled = expansion.score('E21S22', mine);
    assert.deepEqual([walled.highway, walled.corner, walled.score], [false, 2, 3 + 3], 'no highway exit: no crossroads bonus either');
    assert.ok(top.score > south.score && south.score > walled.score);
    assert.equal(expansion.cornerDistance('W1N9'), 1);
    assert.equal(expansion.cornerDistance('E15S15'), 5);
});

test('persistent world: no highway or crossroads bonus', () => {
    const { expansion } = setup();
    const s = expansion.score('E19S19', ['E18S22']);
    assert.equal(s.corner, undefined);
    assert.equal(s.score, 3, "distance 3 only");
});

test('shardSeason E15S21, wiped and unclaimed by hand, is never claimed again; only on that shard', () => {
    const { g, expansion, candidate } = setup();
    const ctx = { mine: ['E10N10'], me: 'me', bad: {} };
    g.Game.shard = { name: 'shardSeason' };
    assert.match(expansion.invalidReason('E15S21', candidate, ctx), /given up for good/);
    g.Game.shard = { name: 'shard2' };
    assert.doesNotMatch(expansion.invalidReason('E15S21', candidate, ctx) || '', /given up/);
});

test('a helper near the end of its life does not count: its replacement is ordered in time to arrive as it dies (shardSeason E19S19)', () => {
    const { g, expansion } = setup();
    expansion.run();
    expansion.claimed('E14N10');
    g.Memory.expansion.guardTrip = 200;
    const s = g.Memory.expansion;
    const helper = ttl => ({ ticksToLive: ttl, memory: { priority: 'helper', destination: 'E14N10' } });
    g.Game.creeps = {};
    for (let i = 0; i < 6; i++) g.Game.creeps['h' + i] = helper(1000);
    assert.equal(expansion.helpersOnStation(s, 'E10N10'), 6);
    g.Game.creeps.h0 = helper(250);   // spawn 96 + trip 200 + margin: not there in time
    assert.equal(expansion.helpersOnStation(s, 'E10N10'), 5, 'the dying one is replaced now');
    g.Game.creeps.h6 = Object.assign(helper(undefined), { spawning: true });
    assert.equal(expansion.helpersOnStation(s, 'E10N10'), 6, 'its replacement spawning: counted');
});

test('unseen rooms holding back candidates are scanned first, in walking order, never highways (shardSeason E22S24)', () => {
    const { g, expansion } = setup();
    // E14N10 is held back by its unseen neighbour E15N11 only; E16N9 lies further out, unseen too.
    delete g.Memory.expandIntel.E15N11;
    delete g.Memory.expandIntel.E16N9;
    const blocking = expansion.blockers();
    assert.deepEqual([...blocking.keys()], ['E15N11']);
    const queue = expansion.scanQueue('E10N10');
    assert.equal(queue[0], 'E15N11', 'the blocker first, though others are nearer');
    assert.ok(!queue.some(r => /^E10|N10$/.test(r)), 'highways are known by name: never scanned');
    // A walk: each next room the nearest left.
    assert.deepEqual(plain(expansion.walkOrder('E10N10', ['E16N10', 'E11N10', 'E15N10', 'E12N10'])), ['E11N10', 'E12N10', 'E15N10', 'E16N10']);
});

test('a free GCL slot held up only by unseen rooms: several scouts at once, each with its own rooms', () => {
    const { g, expansion } = setup();
    g.Memory.expansion = { scan: g.Game.time + 1000 };
    g.Game.time = 100020;
    g.Memory.expansion.scan = g.Game.time + 1000;
    for (const r of ['E15N11', 'E15N9', 'E13N11']) delete g.Memory.expandIntel[r];
    const first = expansion.burstScoutTargets('E10N10');
    assert.ok(first.length >= 1 && first.length <= expansion.BURST_ROOMS, JSON.stringify(first));
    assert.deepEqual(plain(expansion.burstScoutTargets('E10N10')), [], 'one order per home per tick');
    // Its rooms are taken once it is out: the next scout gets none of them.
    g.Game.creeps.s1 = { memory: { priority: 'farScout', homeRoom: 'E10N10', expandScout: 1, targets: first } };
    g.Game.time += 20;
    g.Memory.expansion.scan = g.Game.time + 1000;
    const second = expansion.burstScoutTargets('E10N10');
    assert.ok(second.every(r => !first.includes(r)), JSON.stringify([first, second]));
    // No free GCL slot: none.
    g.Game.gcl.level = 1;
    g.Game.time += 20;
    assert.deepEqual(plain(expansion.burstScoutTargets('E10N10')), []);
});
