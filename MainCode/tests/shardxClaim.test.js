const test = require('node:test');
const assert = require('node:assert/strict');
const { harness, plain } = require('./harness');

// shard2 coordinating a claim on shardX E36N36 from E28N48 (via E40N40); shardX reports `progress`.
function setup(progress = {}, targets = [{ r: 'E36N36', h: 'shard2:E28N48', e: 'E40N40', t: 300 }]) {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    g.Memory.settings = Object.assign({}, g.Memory.settings, { shardX: true });
    g.BODYPART_COST = { claim: 600, move: 50, attack: 80 }; g.CLAIM = 'claim'; g.MOVE = 'move'; g.ATTACK = 'attack';
    g.Game.time = 5025;
    g.Game.shard = { name: 'shard2' };
    g.console = { log: () => {} };
    const local = { value: '' };
    const remote = { shardX: { progress, cands: [] } };
    g.InterShardMemory = { getLocal: () => local.value, setLocal: v => { local.value = v; },
        getRemote: s => (remote[s] ? JSON.stringify({ xs: remote[s] }) : null) };
    g.Game.map.getRoomLinearDistance = (a, b) => h.load('system.expansion').linear(a, b);
    g.Game.rooms = { E28N48: { name: 'E28N48', energyCapacityAvailable: 12900, controller: { my: true }, storage: {},
        find: t => (t === g.FIND_MY_SPAWNS ? [{}] : []) } };
    g.Game.creeps = {};
    g.Memory.xs = { mode: 'claim', targets: plain(targets), queue: {} };
    const x = h.load('system.shardX');
    // One queue slot per home: take the order (as the spawner would) and step 25 ticks.
    const cycle = () => { x.run(); const order = g.Memory.xs.queue.E28N48; g.Memory.xs.queue = {}; g.Game.time += 25; return order; };
    return { h, g, x, remote, cycle };
}

test('helpers set out right away alongside the first claimer, not only after the claim', () => {
    const s = setup();
    const first = s.cycle();
    assert.equal(first.kind, 'claimer');
    const kinds = [];
    for (let i = 0; i < 8; i++) { const o = s.cycle(); if (o) kinds.push(o.kind); }
    assert.ok(kinds.includes('helper'), JSON.stringify(kinds));
    assert.ok(!kinds.includes('claimer'), 'no second claimer while the first is on its way');
});

test('claimers keep coming until the room is claimed; a reservation by another player gets a breaker', () => {
    const s = setup();
    assert.equal(s.cycle().kind, 'claimer');
    s.g.Game.time += 500;                        // that claimer had time to arrive and is gone (killed, failed)
    s.remote.shardX.progress = { E36N36: { cl: 0, hp: 4, rs: { u: 'Mufuni', e: 1600 } } };
    const order = s.cycle();
    assert.equal(order.kind, 'claimer');
    assert.equal(order.memory.breaker, 1);
    s.g.Memory.xs.queue.E28N48 = order;
    const built = plain(s.x.spawnOrder('E28N48').body);
    assert.ok(built.filter(p => p === s.g.CLAIM).length >= 15, 'many CLAIM parts: ' + built.length);
    assert.equal(built.filter(p => p === s.g.ATTACK).length, 1, 'and an ATTACK part for walls');
    assert.ok(built.length <= 50 && built.filter(p => p === s.g.MOVE).length === built.length - built.filter(p => p === s.g.MOVE).length);
    // A claimer still on shardX (reported) holds the next one back.
    s.g.Memory.xs.queue = {};
    s.g.Game.time += 1000;
    s.remote.shardX.progress = { E36N36: { cl: 0, hp: 4, cx: 1 } };
    assert.equal((s.cycle() || {}).kind, undefined, 'a claimer on shardX holds the next one back');
    s.remote.shardX.progress = { E36N36: { cl: 1, hp: 4 } };
    s.g.Game.time += 1000;
    const after = s.cycle();
    assert.ok(!after || after.kind !== 'claimer', 'claimed: no more claimers');
});

test('a target someone else claimed first is dropped and replaced by the next candidate', () => {
    const s = setup({ E36N36: { ow: 'Harabi' } });
    s.remote.shardX.cands = [{ r: 'E36N36', h: 'shard2:E28N48', e: 'E40N40', t: 300, s: 9 },
        { r: 'E37N37', h: 'shard2:E28N48', e: 'E40N40', t: 320, s: 8 },
        { r: 'E33N33', h: 'shard2:E28N48', e: 'E30N30', t: 400, s: 7 }];
    s.x.run();
    const targets = plain(s.g.Memory.xs.targets).map(t => t.r);
    assert.deepEqual(targets, ['E33N33'], 'E36N36 dropped; E37N37 is next to it, so E33N33');
    assert.ok(s.g.Memory.xs.skip.E36N36, 'not picked again for a while');
});

test('pick never takes two neighbouring candidates', () => {
    const s = setup();
    const picks = plain(s.x.pick([{ r: 'E22N31', h: 'shard2:A', t: 300 }, { r: 'E22N32', h: 'shard2:B', t: 300 },
        { r: 'E19N28', h: 'shard2:C', t: 300 }]));
    assert.deepEqual(picks.map(p => p.r), ['E22N31', 'E19N28']);
});

// The claimer on shardX.
function claimerAt(controller) {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    g.Game.shard = { name: 'shardX' }; g.COLOR_GREEN = 5; g.COLOR_WHITE = 10;
    const calls = [];
    const room = { name: 'E36N36', controller };
    controller.pos = { createFlag: () => calls.push('flag') };
    const creep = { name: 'c', owner: { username: 'Montblanc' }, room, memory: { priority: 'claimer', destination: 'E36N36', xTarget: 1 },
        pos: { isNearTo: () => true }, travelTo: () => calls.push('travel'), suicide: () => calls.push('suicide'),
        attackController: () => { calls.push('attack'); return g.OK; },
        claimController: () => { calls.push('claim'); return controller.result === undefined ? g.OK : controller.result; } };
    const claimer = h.load('creep.claimer');
    claimer.run(creep);
    const block = (g.Memory.xs && g.Memory.xs.block || {}).E36N36;
    return { g, calls, creep, again: () => claimer.run(creep), block: block ? plain(block) : {} };
}

test('shardX claimer: wears down another reservation, never attacks an owned room, reports failures', () => {
    let r = claimerAt({ reservation: { username: 'Mufuni', ticksToEnd: 900 } });
    assert.deepEqual(r.calls, ['attack']);
    assert.equal(r.block.rs, 'Mufuni');
    r = claimerAt({ owner: { username: 'Harabi' } });
    assert.deepEqual(r.calls, ['suicide'], 'no attack on an owned controller');
    assert.equal(r.block.ow, 'Harabi');
    r = claimerAt({});
    assert.deepEqual(r.calls, ['claim'], 'queued: no suicide on the claim tick (it would come first and drop the claim)');
    r.g.Game.time++;
    r.creep.room.controller.my = true;
    r.again();
    assert.deepEqual(r.calls, ['claim', 'flag', 'suicide'], 'ours next tick: flag, then done');
    r = claimerAt({ result: -15 });
    assert.deepEqual(r.calls, ['claim', 'suicide']);
    assert.equal(r.block.err, -15);
});

test("hand-picked claim: shardX('claim', [...]) takes the named candidates, sponsors can be overridden and must differ", () => {
    const s = setup({}, []);
    s.g.Memory.xs.mode = 'scout';
    s.g.Game.rooms.E32N33 = { name: 'E32N33', energyCapacityAvailable: 12900, controller: { my: true }, storage: {},
        find: t => (t === s.g.FIND_MY_SPAWNS ? [{}] : []) };
    s.remote.shardX.cands = [
        { r: 'E36N36', h: 'shard2:E28N48', e: 'E40N40', t: 300, s: 9 },
        { r: 'E31N31', h: 'shard2:E28N48', e: 'E30N30', t: 250, s: 8 },
        { r: 'E33N47', h: 'shard3:E29N43', e: 'E30N50', t: 400, s: 7 }];
    assert.match(s.x.command('claim', ['E36N36', 'E31N31']), /both have sponsor shard2:E28N48/);
    assert.match(s.x.command('claim', ['E99N99']), /not one of the 3 candidates/);
    assert.match(s.x.command('claim', ['E31N31@shard3:E29N43']), /can only be the scouted one/);
    const msg = s.x.command('claim', ['E36N36', 'E31N31@E32N33', 'E33N47']);
    assert.match(msg, /^claiming E36N36/);
    const targets = plain(s.g.Memory.xs.targets);
    assert.deepEqual(targets.map(t => t.r + '<' + t.h + '>' + t.e), ['E36N36<shard2:E28N48>E40N40', 'E31N31<shard2:E32N33>E30N30', 'E33N47<shard3:E29N43>E30N50']);
    assert.equal(s.g.Memory.xs.mode, 'claim');
    assert.equal(s.g.Memory.xs.manual, 1);
});

test('hand-picked targets are not topped up automatically when one is lost', () => {
    const s = setup({ E36N36: { ow: 'Harabi' } });
    s.g.Memory.xs.manual = 1;
    s.remote.shardX.cands = [{ r: 'E33N33', h: 'shard2:E28N48', e: 'E30N30', t: 400, s: 7 }];
    s.x.run();
    assert.deepEqual(plain(s.g.Memory.xs.targets), [], 'dropped, nothing picked in its place');
    // Plain shardX('claim') goes back to automatic picks.
    assert.match(s.x.command('claim'), /picking/);
    assert.equal(s.g.Memory.xs.manual, undefined);
});

test('a lost room is reclaimed: claimer and helpers wait while armed players hold it or the controller is blocked', () => {
    const s = setup({ E36N36: { cl: 0, lost: 1, hz: 2, hp: 0 } });
    s.g.Game.notify = () => {};
    const kinds = [];
    for (let i = 0; i < 6; i++) { const o = s.cycle(); if (o) kinds.push(o.kind); }
    assert.deepEqual(kinds, [], 'armed hostiles and no guard of ours: nothing walks in');
    s.remote.shardX.progress = { E36N36: { cl: 0, lost: 1, hz: 2, gq: 4, hp: 0 } };
    assert.equal(s.cycle().kind, 'claimer', 'our quad holds the room: the claimer goes');
    s.g.Game.time += 1000;
    s.remote.shardX.progress = { E36N36: { cl: 0, lost: 1, hz: 0, ub: 900, hp: 0 } };
    assert.equal(s.cycle(), undefined, 'controller blocked longer than the trip (300): wait');
    s.remote.shardX.progress = { E36N36: { cl: 0, lost: 1, hz: 0, ub: 100, hp: 0 } };
    assert.equal(s.cycle().kind, 'claimer');
});

test('rooms all done, then one is lost: back to claim mode, which reclaims it', () => {
    const s = setup({ E36N36: { cl: 0, lost: 1, hz: 0 } });
    const notes = [];
    s.g.Game.notify = t => notes.push(t);
    s.g.Memory.xs.mode = 'done';
    s.g.Game.time = 5050;
    s.x.run();
    assert.equal(s.g.Memory.xs.mode, 'claim');
    assert.match(notes[0], /E36N36 lost/);
});

test('shardX reports a room it held and no longer owns as lost, with armed hostiles and the controller block', () => {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    g.Memory.settings = Object.assign({}, g.Memory.settings, { shardX: true });
    g.Game.shard = { name: 'shardX' };
    g.console = { log: () => {} };
    const written = {};
    g.InterShardMemory = { getLocal: () => written.v || '', setLocal: v => { written.v = v; },
        getRemote: sh => (sh === 'shard2' ? JSON.stringify({ xs: { mode: 'claim', targets: [{ r: 'E36N36', h: 'shard2:E28N48', e: 'E40N40', t: 300 }] } }) : null) };
    g.Game.map.getRoomLinearDistance = () => 3;
    const controller = { my: true, upgradeBlocked: 0 };
    const hostiles = [];
    g.Game.rooms = { E36N36: { name: 'E36N36', controller, find: type => (type === g.FIND_HOSTILE_CREEPS ? hostiles : []) } };
    g.Game.creeps = {};
    g.Memory.xs = { seen: {}, tag: {} };
    const x = h.load('system.shardX');
    const report = () => { h.load('runtime.cache').invalidateRoom && h.load('runtime.cache').invalidateRoom('E36N36'); g.Game.time += 100; x.run(); return JSON.parse(written.v).xs.progress.E36N36; };
    g.Game.time = 0;
    assert.equal(report().lost, undefined, 'ours: not lost');
    controller.my = false; controller.upgradeBlocked = 800;
    hostiles.push({ owner: { username: 'Harabi' }, body: [{ type: g.RANGED_ATTACK }] }, { owner: { username: 'Invader' }, body: [{ type: g.ATTACK }] });
    const p = report();
    assert.equal(p.lost, 1);
    assert.equal(p.hz, 1, 'players only, not NPC invaders');
    assert.equal(p.ub, 800);
    assert.equal(g.Memory.xs.losses.E36N36, 1, 'the loss is counted (the room is built fortified once reclaimed)');
    report();
    assert.equal(g.Memory.xs.losses.E36N36, 1, 'once per loss, not per report');
    controller.my = true; report();
    controller.my = false; report();
    assert.equal(g.Memory.xs.losses.E36N36, 2, 'lost again after a reclaim');
    assert.match(x.command('fortify', ['W1N22']), /fortify: W1N22/);
    assert.ok(g.Memory.xs.fortify.W1N22, 'marked by hand');
});

test('a fortified room gets 2 more helpers from its second supporting room; the sponsor keeps its own 4', () => {
    const s = setup({ E36N36: { cl: 1, ft: 1, hp: 4, hh: { E28N48: 4 } } });
    s.g.Game.rooms.E29N48 = { name: 'E29N48', energyCapacityAvailable: 12900, controller: { my: true }, storage: {},
        find: t => (t === s.g.FIND_MY_SPAWNS ? [{}] : []) };
    s.h.load('system.guardSquads').state().targets['shardX:E36N36'] = { helper: 'E29N48', helperAt: s.g.Game.time, squads: [] };
    s.x.run();
    const order = s.g.Memory.xs.queue.E29N48;
    assert.ok(order && order.kind === 'helper', JSON.stringify(s.g.Memory.xs.queue));
    assert.equal(order.memory.homeRoom, 'E29N48');
    assert.equal(order.memory.destination, 'E36N36');
    // Two of them there already: no more.
    s.g.Memory.xs.queue = {}; s.g.Game.time += 1000;
    s.remote.shardX.progress = { E36N36: { cl: 1, ft: 1, hp: 6, hh: { E28N48: 4, E29N48: 2 } } };
    s.x.run();
    assert.equal(s.g.Memory.xs.queue.E29N48, undefined);
    // Not fortified (second tower built): none.
    s.g.Game.time += 1000;
    s.remote.shardX.progress = { E36N36: { cl: 1, ft: 0, hp: 4, hh: { E28N48: 4 } } };
    s.x.run();
    assert.equal(s.g.Memory.xs.queue.E29N48, undefined);
    // The sponsor counts only its own helpers: with 2 from the second home it still keeps its 4.
    s.g.Game.time += 1000;
    s.g.Memory.xs.queue = {};
    s.remote.shardX.progress = { E36N36: { cl: 1, ft: 1, hp: 5, gd: 1500, hh: { E28N48: 3, E29N48: 2 } } };
    s.x.run();
    assert.equal(s.g.Memory.xs.queue.E28N48 && s.g.Memory.xs.queue.E28N48.kind, 'helper');
});

test('a shardX claimer carries an ATTACK part at full speed, and breaks the 1-hit walls closing the controller off (E28N31)', () => {
    const s = setup();
    const g = s.g;
    const body = plain(s.x.BODIES.claimer);
    assert.equal(body.filter(p => p === g.ATTACK).length, 1);
    assert.equal(body.filter(p => p === g.MOVE).length, 10, '5 MOVE for each of its 2 other parts: full speed on swamp');
    // In the room: at 8,18, the controller at 10,16 behind walls at 9,17 10,17 11,17.
    const pos = (x, y) => ({ x, y, roomName: 'E28N31',
        isNearTo: o => Math.max(Math.abs((o.pos || o).x - x), Math.abs((o.pos || o).y - y)) <= 1,
        inRangeTo: (o, r) => Math.max(Math.abs((o.pos || o).x - x), Math.abs((o.pos || o).y - y)) <= r });
    const wall = { id: 'w', structureType: g.STRUCTURE_WALL, pos: pos(9, 17), hits: 1 };
    const room = { name: 'E28N31', controller: { pos: pos(10, 16) }, find: t => (t === g.FIND_STRUCTURES ? [wall] : []) };
    g.Game.rooms.E28N31 = room;
    g.Game.getObjectById = id => (id === 'w' ? wall : null);
    g.PathFinder = { CostMatrix: function () { const m = {}; this.get = (x, y) => m[x * 50 + y] || 0; this.set = (x, y, v) => { m[x * 50 + y] = v; }; },
        search: (from, goal, opts) => { opts.roomCallback('E28N31'); return { incomplete: false, path: [{ x: 9, y: 17 }] }; } };
    const calls = [];
    const creep = { room, pos: pos(8, 18), memory: { xTarget: 1, destination: 'E28N31' }, owner: { username: 'me' },
        getActiveBodyparts: t => (t === g.ATTACK ? 1 : 0),
        attack: t => { calls.push(['attack', t.id]); return g.OK; }, dismantle: () => { calls.push(['dismantle']); return g.OK; },
        travelTo: () => { calls.push(['travelTo']); return g.OK; } };
    s.h.load('creep.claimer').claimX(creep);
    assert.deepEqual(calls, [['attack', 'w']], 'beside the wall: it attacks it');
});

test('shardX claimers sign the controller as they claim, once, and only when next to it', () => {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    const claimer = h.load('creep.claimer');
    const signs = [];
    const mk = (near, sign) => ({ owner: { username: 'Montblanc' }, pos: { isNearTo: () => near },
        signController: (c, text) => signs.push(text) });
    claimer.signClaim(mk(true), {});
    assert.deepEqual(signs, ['Automated to be as annoying as possible. Will return in 500 ticks or less!']);
    claimer.signClaim(mk(false), {});
    claimer.signClaim(mk(true), { sign: { text: claimer.CLAIM_SIGN, username: 'Montblanc' } });
    assert.equal(signs.length, 1, 'not from afar, not twice');
    claimer.signClaim(mk(true), { sign: { text: 'mine now', username: 'Harabi' } });
    assert.equal(signs.length, 2, 'over someone else\'s sign');
});

test('the shardX claim-target claimer signs before it claims or wears down a reservation', () => {
    for (const controller of [{}, { reservation: { username: 'Mufuni', ticksToEnd: 900 } }]) {
        const h = harness(), g = h.context;
        h.load('runtime.memory').ensureInitialized();
        g.Game.shard = { name: 'shardX' }; g.COLOR_GREEN = 5; g.COLOR_WHITE = 10;
        const calls = [];
        controller.pos = { createFlag: () => calls.push('flag') };
        const creep = { name: 'c', owner: { username: 'Montblanc' }, room: { name: 'E36N36', controller }, memory: { priority: 'claimer', destination: 'E36N36', xTarget: 1 },
            pos: { isNearTo: () => true }, travelTo: () => calls.push('travel'), suicide: () => calls.push('suicide'),
            signController: () => calls.push('sign'),
            attackController: () => { calls.push('attack'); return g.OK; },
            claimController: () => { calls.push('claim'); return g.OK; } };
        h.load('creep.claimer').run(creep);
        assert.equal(calls[0], 'sign');
        assert.ok(calls.includes(controller.reservation ? 'attack' : 'claim'));
    }
});

test('a camped target (cp) gets one helper at a time, all homes together; cleared, the usual four again', () => {
    // Claimed, camped, one helper already there: nothing more.
    let s = setup({ E36N36: { cl: 1, hp: 1, hh: { E28N48: 1 }, cp: 1, gd: 1400 } });
    const kinds = [];
    for (let i = 0; i < 12; i++) { const o = s.cycle(); if (o) kinds.push(o.kind); }
    assert.ok(!kinds.includes('helper'), JSON.stringify(kinds));
    // None there: one goes; once it is on its way, no second.
    s = setup({ E36N36: { cl: 1, hp: 0, hh: {}, cp: 1, gd: 1400 } });
    let first = null;
    for (let i = 0; i < 12 && !first; i++) { const o = s.cycle(); if (o && o.kind === 'helper') first = o; }
    assert.ok(first, 'one helper ordered');
    s.g.Game.creeps.h1 = { name: 'h1', memory: first.memory };
    const after = [];
    for (let i = 0; i < 12; i++) { const o = s.cycle(); if (o) after.push(o.kind); }
    assert.ok(!after.includes('helper'), 'no second while camped: ' + JSON.stringify(after));
    // Cleared: back to the usual numbers.
    s.remote.shardX.progress = { E36N36: { cl: 1, hp: 0, hh: {}, gd: 1400 } };
    const cleared = [];
    for (let i = 0; i < 12; i++) { const o = s.cycle(); if (o) cleared.push(o.kind); }
    assert.ok(cleared.includes('helper'), JSON.stringify(cleared));
});

test('shardX marks a target camped only once armed players have held it through CAMP_TICKS; clear, at once unmarked', () => {
    const s = setup();
    s.g.Game.shard = { name: 'shardX' };
    s.g.Memory.xs = {};
    const x = s.x;
    s.g.Game.time = 1000;
    assert.equal(x.campCheck('E27N39', true), false, 'just arrived');
    s.g.Game.time = 1000 + x.CAMP_TICKS;
    assert.equal(x.campCheck('E27N39', true), true, 'still there a report later');
    assert.equal(x.campCheck('E27N39', false), false);
    s.g.Game.time += 10;
    assert.equal(x.campCheck('E27N39', true), false, 'a new visit starts over');
});

test('a shardX claimer waits outside a target held by armed players, off the border; clear, it goes in', () => {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    g.Game.shard = { name: 'shardX' };
    g.RoomPosition = function (x, y, roomName) { Object.assign(this, { x, y, roomName }); };
    let unsafe = true;
    h.load('combat.tactics').unsafeToEnter = () => unsafe;
    const moves = [];
    const creep = { name: 'c', owner: { username: 'Montblanc' }, room: { name: 'E26N40' }, pos: { x: 49, y: 20 },
        memory: { priority: 'claimer', destination: 'E27N39', xTarget: 1 }, travelTo: t => moves.push(t) };
    h.load('creep.claimer').run(creep);
    assert.deepEqual([moves[0].x, moves[0].y, moves[0].roomName], [25, 25, 'E26N40'], 'off the border, in the room it is in');
    creep.pos = { x: 30, y: 20 };
    h.load('creep.claimer').run(creep);
    assert.equal(moves.length, 1, 'off the border: it just waits');
    unsafe = false;
    h.load('creep.claimer').run(creep);
    assert.equal(moves[1].roomName, 'E27N39', 'clear: on its way in');
});

test('a camped target\'s one helper is a camp helper on the decoy\'s body', () => {
    const s = setup({ E36N36: { cl: 1, hp: 0, hh: {}, cp: 1, gd: 1400 } });
    let order = null;
    for (let i = 0; i < 12 && !order; i++) {
        s.x.run();
        const o = s.g.Memory.xs.queue.E28N48;
        if (o && o.kind === 'helper') order = o;
        else { s.g.Memory.xs.queue = {}; s.g.Game.time += 25; }
    }
    assert.ok(order && order.memory.camp === 1, JSON.stringify(order));
    const made = s.x.spawnOrder('E28N48');
    assert.deepEqual(plain(made.body), plain(s.h.load('system.bait').body(false)));
});

test('expansion claimer: flags and helpers only once the controller is ours; a claim that never went through is not a lost room (shardSeason E21S23)', () => {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    g.Game.shard = { name: 'shardSeason' }; g.COLOR_GREEN = 5; g.COLOR_WHITE = 10; g.COLOR_BLUE = 3;
    g.console = { log: () => {} };
    g.Memory.expansion = { t: 'E21S23', sp: 'E18S22', st: 'claim', since: g.Game.time };
    const calls = [];
    const controller = { pos: { createFlag: name => calls.push('flag:' + name) } };
    const room = { name: 'E21S23', controller };
    g.Game.rooms.E21S23 = room;
    const creep = { name: 'c', owner: { username: 'Montblanc' }, room, memory: { priority: 'claimer', destination: 'E21S23', homeRoom: 'E18S22' },
        pos: { isNearTo: () => true }, travelTo: () => calls.push('travel'), suicide: () => calls.push('suicide'),
        claimController: () => { calls.push('claim'); return g.OK; } };
    const claimer = h.load('creep.claimer');
    claimer.run(creep);
    assert.deepEqual(calls, ['claim']);
    assert.equal(g.Memory.expansion.st, 'claim', 'not counted claimed on the strength of OK alone');
    g.Game.time++;
    controller.my = true; controller.owner = { username: 'Montblanc' };
    claimer.run(creep);
    assert.deepEqual(calls, ['claim', 'flag:InitAutoBuild', 'suicide']);
    assert.equal(g.Memory.expansion.st, 'develop');
    // The old way: counted claimed while the room stayed unowned. Expansion goes back to claiming, no failure mark.
    const expansion = h.load('system.expansion');
    delete controller.my; delete controller.owner;
    g.Memory.expansion.since = g.Game.time;
    g.Game.time++;
    g.Memory.expansion.bad = { E21S23: 271366 };
    expansion.run();
    assert.equal(g.Memory.expansion.st, 'claim');
    assert.equal(g.Memory.expansion.t, 'E21S23');
    assert.equal(g.Memory.expansion.bad.E21S23, undefined, 'its false failure mark is cleared');
});

test('a claimer never touches a whitelisted player\'s controller: their reservation is reported as theirs, their room left', () => {
    const s = setup(), { g, h } = s;
    g.Game.shard = { name: 'shardX' };
    g.Memory.whiteList = ['Bezoka'];
    const role = h.load('creep.claimer');
    const calls = [];
    const claimer = (controller, memory) => ({ memory: Object.assign({ destination: 'E36N36', homeRoom: 'H' }, memory), owner: { username: 'me' },
        room: { name: 'E36N36', controller }, pos: { isNearTo: () => true }, travelTo: () => calls.push('travel'),
        attackController: () => { calls.push('attack'); return g.OK; }, claimController: () => { calls.push('claim'); return g.OK; }, suicide: () => calls.push('suicide') });
    role.run(claimer({ reservation: { username: 'Bezoka', ticksToEnd: 100 } }, { xTarget: 1 }));
    assert.equal(calls.join(), 'suicide');
    assert.equal(g.Memory.xs.block.E36N36.ow, 'Bezoka', 'shard2 picks another room');
    calls.length = 0;
    role.run(claimer({ owner: { username: 'Bezoka' } }, {}));
    assert.equal(calls.join(), 'suicide');
    calls.length = 0;
    role.run(claimer({ reservation: { username: 'Harabi', ticksToEnd: 100 } }, { xTarget: 1 }));
    assert.equal(calls.join(), 'attack', 'anyone else\'s: worn down as before');
});
