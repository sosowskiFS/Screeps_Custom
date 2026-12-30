const test = require('node:test');
const assert = require('node:assert/strict');
const { harness } = require('./harness');

function setup() {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    g.Game.cpu.limit = 20;
    g.Game.cpu.bucket = 5000;
    return { h, g, gov: h.load('runtime.cpuGovernor') };
}

// Run `ticks` ticks at a fixed CPU usage.
function run(g, gov, ticks, used) {
    for (let i = 0; i < ticks; i++) {
        g.Game.time++;
        gov.update(used);
    }
}

test('shed level moves one step per 100 ticks while over budget, and back down once under', () => {
    const { g, gov } = setup();
    run(g, gov, 50, 25);               // ticks 2-51
    assert.equal(gov.shedLevel(), 0, 'first adjustment window not reached');
    run(g, gov, 50, 25);               // tick 100: first step
    assert.equal(gov.shedLevel(), 1);
    run(g, gov, 98, 25);               // ticks 102-199: still within 100 ticks of the step
    assert.equal(gov.shedLevel(), 1, 'no second step within 100 ticks');
    run(g, gov, 1, 25);                // tick 200: second step
    assert.equal(gov.shedLevel(), 2);
    run(g, gov, 1000, 25);
    assert.equal(gov.shedLevel(), 3, 'capped at 3');

    run(g, gov, 150, 19);           // just under the limit: holds (hysteresis band 90-100%)
    assert.equal(gov.shedLevel(), 3);
    run(g, gov, 600, 12);           // well under: steps down one level per 100 ticks
    assert.equal(gov.shedLevel(), 0);
});

test('a pixel at 9800 bucket (9000 deluxe, 800 kept); not while one of our rooms is under a player attack', () => {
    const { g, gov } = setup();
    let generated = 0;
    g.Game.cpu.generatePixel = () => { generated++; g.Game.cpu.bucket -= 9000; return g.OK; };
    run(g, gov, 300, 14);

    g.Game.cpu.bucket = 9700;
    gov.maybeGeneratePixel();
    assert.equal(generated, 0, 'under 9800');

    g.Game.cpu.bucket = 9800;
    const hostiles = [{ owner: { username: 'Harabi' }, body: [{ type: g.RANGED_ATTACK, hits: 100 }] }];
    g.Game.rooms.A = { name: 'A', controller: { my: true }, find: () => hostiles };
    g.Memory.roomsUnderAttack = ['A'];
    gov.maybeGeneratePixel();
    assert.equal(generated, 0, 'keeps the buffer while a player attacks our room');
    g.Game.shard = { name: 'shardX' };
    gov.maybeGeneratePixel();
    assert.equal(generated, 1, 'shardX makes them anyway: CPU to spare');
    g.Game.shard = { name: 'shard2' };
    g.Game.cpu.bucket = 9800;
    generated = 0;

    g.Game.rooms.A.controller.safeMode = 12000;
    g.Game.time++;
    gov.maybeGeneratePixel();
    assert.equal(generated, 1, 'in safe mode the attackers waiting there are no attack');
    // A decoy room on shardX under attack: not a reason either.
    g.Game.shard = { name: 'shardX' };
    g.Memory.bait = { rooms: { A: {} } };
    delete g.Game.rooms.A.controller.safeMode;
    g.Game.cpu.bucket = 9800;
    g.Game.time++;
    gov.maybeGeneratePixel();
    assert.equal(generated, 2, 'decoy rooms are there to be attacked');
    delete g.Memory.bait;
    g.Game.cpu.bucket = 9800;
    generated = 0;

    // An unarmed scout (E32N45's border): no attack.
    hostiles[0].body = [{ type: g.MOVE, hits: 100 }];
    g.Game.time++;
    gov.maybeGeneratePixel();
    assert.equal(generated, 1, 'a scout is no attack');
    g.Game.cpu.bucket = 9800;
    generated = 0;
    hostiles[0].body = [{ type: g.RANGED_ATTACK, hits: 100 }];
    hostiles[0].owner.username = 'Invader';
    g.Game.time++;
    gov.maybeGeneratePixel();
    assert.equal(generated, 1, 'invaders do not count');
    assert.equal(g.Game.cpu.bucket, 800, 'the critical reserve stays');
    run(g, gov, 50, 14);
    assert.equal(gov.shedLevel(), 0, 'the low bucket right after a pixel is expected: nothing shed');
});

test('pixels regardless of shedding, the CPU average, and remote rooms on the attack list', () => {
    const { g, gov } = setup();
    let generated = 0;
    g.Game.cpu.generatePixel = () => { generated++; return g.OK; };
    run(g, gov, 300, 19);                          // averaging 95% of the limit
    g.Memory.roomsUnderAttack = ['W41S24'];        // a remote, not ours (shard1)
    g.Game.rooms.W41S24 = { name: 'W41S24', controller: { my: false }, find: () => [{ owner: { username: 'Harabi' } }] };
    g.Game.cpu.bucket = 10000;
    gov.maybeGeneratePixel();
    assert.equal(generated, 1);
});

test('an unexplained near-empty bucket jumps straight to full shedding', () => {
    const { g, gov } = setup();
    run(g, gov, 10, 15);
    g.Game.cpu.bucket = 300;
    run(g, gov, 1, 15);
    assert.equal(gov.shedLevel(), 3);
});

test('thinned creeps are staggered: each tick sheds about the same share, essentials always run', () => {
    const { g, gov } = setup();
    gov.shedLevel(); // creates the state
    g.Memory.cpuGov.shed = 2;
    const names = Array.from({ length: 400 }, (_, i) => 'creep' + i);
    for (let t = 0; t < 4; t++) {
        g.Game.time = 1000 + t;
        const optional = names.filter(n => gov.shouldRun(n, 'optional')).length;
        assert.ok(optional > 150 && optional < 250, 'about half of optional creeps run each tick, not all-or-nothing');
        assert.equal(names.filter(n => gov.shouldRun(n, 'essential')).length, 400);
    }
    // Each optional creep runs exactly 2 of every 4 ticks.
    const runs = [0, 1, 2, 3].filter(t => { g.Game.time = 2000 + t; return gov.shouldRun('repair_X', 'optional'); }).length;
    assert.equal(runs, 2);
});

test('features turn off in order as shedding rises; path-heavy ones also wait for some bucket', () => {
    const { g, gov } = setup();
    gov.shedLevel();
    const on = () => ['roads', 'excessScans', 'scouting', 'harasser', 'planning', 'remoteSpawning'].filter(f => gov.allows(f));
    assert.deepEqual(on(), ['roads', 'excessScans', 'scouting', 'harasser', 'planning', 'remoteSpawning']);
    g.Memory.cpuGov.shed = 1;
    assert.deepEqual(on(), ['scouting', 'harasser', 'planning', 'remoteSpawning']);
    g.Memory.cpuGov.shed = 2;
    assert.deepEqual(on(), ['remoteSpawning']);
    g.Memory.cpuGov.shed = 3;
    assert.deepEqual(on(), []);
    g.Memory.cpuGov.shed = 0;
    g.Game.cpu.bucket = 500;
    assert.deepEqual(on(), ['roads', 'excessScans', 'harasser', 'remoteSpawning'], 'right after a pixel: no path-heavy planning');
});

test('creep tiers keep spawn energy, towers and urgent work running', () => {
    const { h, g } = setup();
    const { tierOf } = h.load('creep.registry');
    const creep = (priority, extra = {}) => Object.assign({ memory: { priority, homeRoom: 'A' }, room: { name: 'A', controller: { my: true, ticksToDowngrade: 100000 } },
        getActiveBodyparts: () => 0 }, extra);
    assert.equal(tierOf(creep('mule')), 'essential');
    assert.equal(tierOf(creep('distributor')), 'essential');
    assert.equal(tierOf(creep('supplier')), 'essential');
    assert.equal(tierOf(creep('farMule')), 'economy');
    assert.equal(tierOf(creep('farMiner')), 'economy');
    assert.equal(tierOf(creep('farMiner', { getActiveBodyparts: () => 4 })), 'essential', 'keeper-room miner');
    assert.equal(tierOf(creep('repair')), 'optional');
    g.Memory.roomsUnderAttack = ['A'];
    assert.equal(tierOf(creep('repair')), 'essential', 'repairs matter during an attack');
    g.Game.flags.AWarBoosts = {};
    assert.equal(tierOf(creep('labWorker')), 'essential', 'boosts being staged');
    assert.equal(tierOf(creep('upSupplier', { room: { name: 'A', controller: { my: true, ticksToDowngrade: 5000 } } })), 'essential');
});

// CPU: at shed 0 every tier runs on every tick, so the creep loop skips working out each creep's tier.
test('nothing shed: no creep tier is worked out; shedding: asked only on ticks where the tier decides', () => {
    const { g, gov } = setup();
    assert.equal(gov.thinsNothing(), true, 'shed 0');
    const tiers = [];
    const ran = [];
    const local = harness({
        'creep.registry': { roles: { work: c => ran.push(c.name) }, fallback() {}, tierOf: c => { tiers.push(c.name); return 'optional'; } },
        'creep.baseOp': { run() {} },
    });
    local.context.Memory = g.Memory;
    local.context.Game = g.Game;
    const creeps = local.load('system.creeps');
    g.Game.creeps = {
        a: { name: 'a', memory: { priority: 'work', homeRoom: 'R' }, room: { name: 'R' } },
        b: { name: 'b', memory: { priority: 'work', homeRoom: 'R' }, room: { name: 'R' } },
    };
    creeps.handleCreepOperations();
    assert.deepEqual(tiers, [], 'no tier asked at shed 0');
    assert.deepEqual(ran, ['a', 'b'], 'everyone ran');
    g.Memory.cpuGov.shed = 1;
    assert.equal(gov.thinsNothing(), false, 'optional creeps are thinned at shed 1');
    // Shed 1: an optional creep runs 3 ticks in 4 whatever its tier, so its tier is asked on the fourth only,
    // and it runs exactly when shouldRun says so.
    ran.length = 0;
    const want = [];
    for (let t = 0; t < 4; t++) {
        g.Game.time++;
        for (const n of ['a', 'b']) if (gov.shouldRun(n, 'optional')) want.push(n);
        creeps.handleCreepOperations();
    }
    assert.deepEqual(tiers.slice().sort(), ['a', 'b'], 'each asked once in 4 ticks');
    assert.deepEqual(ran, want);
});

// shard2, 2026-12-23: bucket empty at shed 3, one tick in six lost, the average still rising.
test('an empty bucket: work that can wait does, economy creeps run one tick in four, until the bucket is back', () => {
    const { h, g, gov } = setup();
    const metrics = h.load('runtime.metrics');
    const ran = () => { const out = []; metrics.runPhases(['defense', 'creeps', 'minerals', 'construction', 'roads'].map(n => [n, () => out.push(n)])); return out.join(); };
    const share = tier => { let n = 0; for (let t = 0; t < 8; t++) { g.Game.time++; if (gov.shouldRun('c', tier)) n++; } return n; };
    assert.equal(ran(), 'defense,creeps,minerals,construction,roads');
    g.Memory.cpuGov.shed = 3;
    g.Game.cpu.bucket = 100;
    assert.equal(ran(), 'defense,creeps,minerals');
    assert.equal(share('essential'), 8);
    assert.equal(share('economy'), 2);
    assert.equal(share('optional'), 2, 'lab workers and the like: as at shed 3');
    g.Game.cpu.bucket = 1500;
    assert.equal(ran(), 'defense,creeps,minerals', 'not until it is well clear');
    g.Game.cpu.bucket = 2000;
    assert.equal(ran(), 'defense,creeps,minerals,construction,roads');
    assert.equal(share('economy'), 4, 'shed 3 again');
    // Right after a pixel (800 kept): no recovery.
    g.Game.cpu.bucket = 800;
    assert.equal(gov.recovering(), false);
});

// shard2, 2026-12-23/24: a creep on an exit tile changes rooms every tick it stands there. Running one tick in four it was
// always back where it came from on its turn, and nobody thinned so got over a border: remote haulers 91 -> 49, claimers 0,
// a new path searched on every turn (12 CPU a tick).
test('thinned creeps get over room borders: on an exit tile they run every tick', () => {
    for (const [shed, bucket] of [[3, 5000], [3, 100]]) for (const tier of ['economy', 'optional']) for (const name of ['a', 'b', 'c', 'd']) {
        const { g, gov } = setup();
        gov.shedLevel();   // makes cpuGov
        g.Memory.cpuGov.shed = shed;
        g.Game.cpu.bucket = bucket;
        const c = { name, memory: { priority: 'work', homeRoom: 'A' }, room: { name: 'A' }, pos: { x: 45, y: 20 } };
        let dx = 0, turns = 0;
        const local = harness({
            'creep.registry': { roles: { work: () => { dx = 1; turns++; } }, fallback() {}, tierOf: () => tier },
            'creep.baseOp': { run() {} },
        });
        local.context.Memory = g.Memory;
        local.context.Game = g.Game;
        const creeps = local.load('system.creeps');
        g.Game.creeps = { [name]: c };
        for (let t = 0; t < 60; t++) {
            g.Game.time++;
            dx = 0;
            creeps.handleCreepOperations();
            // The engine: the step (none off the map), then whoever is on an exit tile is put in the next room.
            const x = c.pos.x + dx;
            if (x <= 49) c.pos.x = x;
            if (c.pos.x === 49) { c.room.name = 'B'; c.pos.x = 0; }
            else if (c.pos.x === 0) { c.room.name = 'A'; c.pos.x = 49; }
        }
        assert.equal(c.room.name + (c.pos.x > 0 && c.pos.x < 49), 'Btrue', `${tier}, bucket ${bucket}, ${name}: over and off the border`);
        assert.ok(turns < 40, 'still thinned elsewhere');
        assert.ok(gov.shedLevel() === 3);
    }
});
