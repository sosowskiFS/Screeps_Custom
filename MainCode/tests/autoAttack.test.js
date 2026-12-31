// Attack orders opened by themselves on shardX (system.autoAttack).
const test = require('node:test');
const assert = require('node:assert/strict');
const { harness, plain } = require('./harness');

const T3 = { GHODIUM_ALKALIDE: 'XGHO2', KEANIUM_ALKALIDE: 'XKHO2', ZYNTHIUM_ALKALIDE: 'XZHO2', LEMERGIUM_ALKALIDE: 'XLHO2', ZYNTHIUM_ACID: 'XZH2O', UTRIUM_ACID: 'XUH2O' };
const FULL = { XGHO2: 3000, XKHO2: 3000, XZHO2: 3000, XLHO2: 3000, XZH2O: 3000 };
const xy = name => { const m = /^([WE])(\d+)([NS])(\d+)$/.exec(name); return [m[1] === 'E' ? +m[2] : -m[2] - 1, m[3] === 'S' ? +m[4] : -m[4] - 1]; };

// homes: { name: { level, stock } }; bad: { room: owner }; costs: { 'HOME>TARGET': ticks }
function world({ homes = { E19N44: {} }, bad = { E14N47: 'Totalschaden' }, costs = {}, shard = 'shardX' } = {}) {
    const h = harness(), g = h.context;
    for (const r in T3) g['RESOURCE_CATALYZED_' + r] = T3[r];
    h.load('runtime.memory').ensureInitialized();
    g.Game.time = 100000;
    g.Game.shard = { name: shard };
    g.Game.map.getRoomLinearDistance = (a, b) => Math.max(Math.abs(xy(a)[0] - xy(b)[0]), Math.abs(xy(a)[1] - xy(b)[1]));
    g.Game.map.findRoute = (from, to) => [{ room: to }];
    g.Game.map.getRoomStatus = () => ({ status: 'normal' });
    g.RoomPosition = class { constructor(x, y, roomName) { Object.assign(this, { x, y, roomName }); } };
    const searches = [];
    g.PathFinder = { search: (from, goal, o) => {
        for (const name of [from.roomName, goal.pos.roomName, 'E1N1']) o.roomCallback(name);
        const key = from.roomName + '>' + goal.pos.roomName, cost = costs[key] === undefined ? 300 : costs[key];
        searches.push(key);
        return { path: [], cost: Math.min(cost, o.maxCost), incomplete: cost > o.maxCost };
    } };
    g.Memory.observerList = {};
    g.Memory.labList = {};
    for (const name in homes) {
        const room = { name, energyCapacityAvailable: 12900, controller: { my: true, level: homes[name].level || 8 },
            storage: { my: true, store: Object.assign({ [g.RESOURCE_ENERGY]: homes[name].energy === undefined ? 300000 : homes[name].energy }, homes[name].stock || FULL) }, find: () => [] };
        g.Game.rooms[name] = room;
        g.Game.spawns['S' + name] = { room, pos: { x: 25, y: 25, roomName: name } };
        g.Memory.observerList[name] = ['o'];
    }
    g.Memory.badRooms = {};
    // (bad: owner, or 'owner 5' with the level; 8 without.)
    for (const name in bad) { const [o, l] = bad[name].split(' '); g.Memory.badRooms[name] = { o, t: g.Game.time - 100, l: +(l || 8) }; }
    // Matrices of rooms in sight: not what is tested here.
    h.load('traveler').Traveler.getStructureMatrix = () => undefined;
    const attack = h.load('system.attackQuads'), auto = h.load('system.autoAttack');
    const orders = () => (assert.equal(g.Memory.autoAttackError, undefined), Object.values(attack.orders())).map(o => o.home + '>' + o.target).sort();
    return { h, g, attack, auto, orders, searches };
}

test('opens an order from an RCL8 home with the boosts, on a listed player in reach', () => {
    const { auto, attack, orders } = world();
    auto.run();
    assert.deepEqual(orders(), ['E19N44>E14N47']);
    assert.equal(attack.order('E14N47').auto, 1);
});

test('only on shardX, and not when switched off', () => {
    for (const shard of ['shard2', 'shardSeason']) {
        const w = world({ shard });
        w.auto.run();
        assert.deepEqual(w.orders(), []);
        assert.equal(w.auto.observeRequest('E19N44'), undefined);
    }
    const w = world();
    w.g.Memory.settings.autoAttack = false;
    w.auto.run();
    assert.deepEqual(w.orders(), []);
});

test('needs RCL8, each compound in stock above the guard quads\' reserve, and a home not under attack', () => {
    let w = world({ homes: { E19N44: { level: 7 } } });
    w.auto.run();
    assert.deepEqual(w.orders(), []);
    for (const res in FULL) {
        w = world({ homes: { E19N44: { stock: Object.assign({}, FULL, { [res]: 1300 }) } } });
        w.auto.run();
        assert.deepEqual(w.orders(), [], res);
        assert.equal(w.auto.short('E19N44', 'Kalgen').res, res);
    }
    w = world();
    w.g.Memory.guardBoosts = { rooms: { E19N44: { need: {}, assignments: {}, guardNeed: { XGHO2: 1000 } } } };
    w.auto.run();
    assert.deepEqual(w.orders(), []);
    w = world();
    w.g.Memory.roomsUnderAttack = ['E19N44'];
    w.auto.run();
    assert.deepEqual(w.orders(), []);
});

test('a known scavenger: ATTACK boosts wanted, not dismantle ones', () => {
    const { auto } = world();   // Harabi is one from the start (runtime.memory)
    assert.equal(auto.short('E19N44', 'Harabi').res, 'XUH2O');
    assert.equal(auto.short('E19N44', 'Kalgen'), null);
});

test('the stock wanted covers the biggest squad planned against a towered room', () => {
    const { h, auto } = world();
    const siege = h.load('combat.siege'), want = auto.stockWanted('Kalgen');
    const res = { tough: 'XGHO2', ranged: 'XKHO2', move: 'XZHO2', heal: 'XLHO2', work: 'XZH2O' };
    for (const kind of [undefined, 'dismantle']) for (let need = 3000; need <= 5750; need += 50) {
        const parts = siege.squadParts(siege.composition(need, 12900, kind));
        for (const p in res) assert.ok(parts[p] * 30 < want[res[p]], kind + ' ' + need + ' ' + p + ' ' + parts[p] * 30);
    }
});

test('a home short of energy, or attacked by a player a moment ago, opens none; one left in peace since does', () => {
    const poor = world({ homes: { E19N44: { energy: 115000 } } });
    poor.auto.run();
    assert.deepEqual(poor.orders(), []);
    const w = world();
    w.g.Memory.defenseWatch = { E19N44: { first: w.g.Game.time - 3000, last: w.g.Game.time - 460, deep: true } };
    w.auto.run();
    assert.deepEqual(w.orders(), []);
    w.g.Memory.defenseWatch.E19N44.last = w.g.Game.time - 1450;
    w.auto.run();
    assert.deepEqual(w.orders(), ['E19N44>E14N47']);
});

test('targets: listed players only (any case), seen lately, not whitelisted, in range, within 500 ticks', () => {
    let w = world({ bad: { E14N47: 'Jasper_185' } });
    w.auto.run();
    assert.deepEqual(w.orders(), []);
    w = world({ bad: { E14N47: 'totalschaden' } });
    w.auto.run();
    assert.equal(w.orders().length, 1);
    w = world();
    w.g.Memory.whiteList.push('Totalschaden');
    w.auto.run();
    assert.deepEqual(w.orders(), []);
    w = world();
    w.g.Memory.badRooms.E14N47.t = w.g.Game.time - 6000;
    w.auto.run();
    assert.deepEqual(w.orders(), []);
    w = world({ bad: { E8N47: 'Totalschaden' } });
    w.auto.run();
    assert.deepEqual([w.orders(), w.searches], [[], []]);
    w = world({ costs: { 'E19N44>E14N47': 501 } });
    w.auto.run();
    assert.deepEqual(w.orders(), []);
    w = world({ costs: { 'E19N44>E14N47': 500 } });
    w.auto.run();
    assert.equal(w.orders().length, 1);
});

test('one order a home, each target from one home, the shortest walk first', () => {
    const { g, auto, orders } = world({ homes: { E19N44: {}, E15N43: {} }, bad: { E14N47: 'Totalschaden', E17N48: 'Kalgen' },
        costs: { 'E19N44>E14N47': 400, 'E19N44>E17N48': 350, 'E15N43>E14N47': 200, 'E15N43>E17N48': 250 } });
    // Two searches a check: nothing opens until every walk is known.
    auto.run();
    assert.deepEqual(orders(), []);
    g.Game.time += 50;
    auto.run();
    assert.deepEqual(orders(), ['E15N43>E14N47']);
    g.Game.time += 50;
    auto.run();
    assert.deepEqual(orders(), ['E15N43>E14N47', 'E19N44>E17N48']);
    g.Memory.badRooms.E18N47 = { o: 'Harabi', t: g.Game.time };
    g.Game.time += 50;
    auto.run();
    assert.equal(orders().length, 2);
});

test('an order that ended is not opened again for a while; one stopped by hand not until attack() is run', () => {
    const { g, auto, attack, orders } = world();
    const again = ticks => { g.Game.time += ticks; g.Memory.badRooms.E14N47.t = g.Game.time; auto.run(); return orders().length; };
    auto.run();
    attack.end(attack.order('E14N47'), 'too many losses');
    assert.equal(again(4950), 0);
    assert.equal(again(50), 1);
    attack.stop('E14N47');
    assert.equal(again(50000), 0);
    attack.command('E19N44', 'E14N47');
    assert.deepEqual(plain(attack.state().held), {});
    attack.end(attack.order('E14N47'), 'too many losses');
    assert.equal(again(5000), 1);
});

test('upkeep: ends its own order on a room that changed hands, or one no squad can be sent to; never a manual one', () => {
    const { g, auto, attack } = world();
    auto.run();
    attack.order('E14N47').intel.owner = 'Somebody';
    auto.upkeep();
    assert.equal(attack.order('E14N47'), undefined);
    assert.match(attack.state().done[0].result, /Somebody/);

    attack.command('E19N44', 'E14N47');
    attack.command('E19N44', 'E14N48');
    const mine = attack.order('E14N48');
    mine.auto = 1;
    for (const o of [mine, attack.order('E14N47')]) o.plan = { none: 1 };
    auto.upkeep();
    g.Game.time += 1499; auto.upkeep();
    assert.ok(attack.order('E14N48'));
    g.Game.time += 1; auto.upkeep();
    assert.equal(attack.order('E14N48'), undefined);
    assert.ok(attack.order('E14N47'), 'opened by hand: left alone');
});

test('the observer: listed rooms not seen lately first, then the claimable rooms around in turn', () => {
    const { g, auto } = world();
    g.Game.time = 100009;
    g.Memory.badRooms.E14N47.t = g.Game.time - 2000;
    assert.equal(auto.observeRequest('E19N44'), 'E14N47');
    g.Memory.badRooms.E14N47.t = g.Game.time;
    const seen = new Set();
    for (let i = 0; i < 400; i++) seen.add(auto.observeRequest('E19N44'));
    assert.ok(seen.has('E14N48') && seen.has('E11N52') && !seen.has('E14N47'));
    for (const name of seen) {
        assert.ok(g.Game.map.getRoomLinearDistance('E19N44', name) <= 10, name);
        assert.ok(!/^E\d*0N|N\d*0$/.test(name), name + ' is a highway');
    }
    g.Game.time++;
    assert.equal(auto.observeRequest('E19N44'), undefined);
    assert.match(auto.report(), /E19N44/);
});

test('an error does not stop the tick, and is kept', () => {
    const w = world();
    w.g.PathFinder.search = () => { throw new Error('boom'); };
    w.auto.run();
    assert.match(w.g.Memory.autoAttackError.stack, /boom/);
});

// ---------------------------------------------------------------- weak rooms first, and homes that aren't safe (2026-12-30)
test('a room below RCL8 comes before one at RCL8, however much nearer that is', () => {
    const w = world({ homes: { W1N9: {} }, bad: { W2N9: 'Harabi', W4N9: 'Totalschaden 5' }, costs: { 'W1N9>W2N9': 60, 'W1N9>W4N9': 400 } });
    for (let i = 0; i < 4 && !w.orders().length; i++) { w.auto.run(); w.g.Game.time += w.auto.CHECK_EVERY; }
    assert.deepEqual(w.orders(), ['W1N9>W4N9']);
});
// W1N9 on W9N8 for a while, his walls holding, a T3 squad on its way there.
function stalled({ verdict = 'draining', level = 8, age = 5000, squad = true, at = 'W5N8', ttl = 1100, auto = 1, energy = 300000, stock } = {}) {
    const w = world({ homes: { W1N9: { energy, stock } }, bad: { W9N8: 'Harabi', W4N9: 'Totalschaden 5' }, costs: { 'W1N9>W4N9': 300 } }), { g, attack } = w;
    attack.command('W1N9', 'W9N8');
    const o = attack.order('W9N8');
    Object.assign(o, { since: g.Game.time - age, progress: { verdict }, squads: [] });
    if (auto) o.auto = 1;
    o.intel.level = level;
    if (squad) {
        o.squads.push({ id: 'aq1', created: 1, spawned: 4, done: 1, body: { ranged: 18 } });
        for (let i = 0; i < 4; i++) g.Game.creeps['c' + i] = { name: 'c' + i, ticksToLive: ttl, room: { name: at }, memory: { attackSquad: 'aq1', attackSlot: i, homeRoom: 'W1N9', destination: 'W9N8' } };
    }
    for (let i = 0; i < 3; i++) { w.auto.check(); g.Game.time += 50; }
    return Object.assign(w, { squadGoes: () => [...new Set(Object.values(g.Game.creeps).map(c => c.memory.destination + (c.memory.attackRecall ? ' home' : '')))].join() });
}
test('an attack on an RCL8 room that gets nowhere gives way to a weak room in reach: the squad on its way goes there', () => {
    const w = stalled();
    assert.deepEqual(w.orders(), ['W1N9>W4N9']);
    assert.equal(w.squadGoes(), 'W4N9');
    const o = w.attack.order('W4N9');
    assert.deepEqual([o.auto, o.squads.length, o.squads[0].id, o.squads[0].done], [1, 1, 'aq1', 1]);
    assert.match(w.attack.state().done[0].result, /gives way to W4N9 \(RCL5\); 1 squads go there/);
});
test('that goes for any attack of its own on an RCL8 room, however it is doing; not from a room below that, nor for one ordered by hand', () => {
    for (const opts of [{ verdict: 'breaking' }, { age: 10 }, { at: 'W9N8' }]) {
        const w = stalled(opts);
        assert.deepEqual([w.orders(), w.squadGoes()], [['W1N9>W4N9'], 'W4N9'], JSON.stringify(opts));
        assert.equal(w.attack.order('W4N9').squads[0].staging, 'W1N9', 'on their way back until it is planned');
    }
    for (const opts of [{ level: 7 }, { auto: 0 }]) assert.deepEqual(stalled(opts).orders(), ['W1N9>W9N8'], JSON.stringify(opts));
});
test('of the rooms below RCL8 the highest level goes first, however much nearer a smaller one is; of the same level the nearest', () => {
    const first = (bad, costs = {}) => { const w = world({ homes: { W1N9: {} }, bad, costs }); for (let i = 0; i < 5 && !w.orders().length; i++) { w.auto.check(); w.g.Game.time += 50; } return w.orders().join(); };
    assert.equal(first({ W2N8: 'Atanner 3', W5N8: 'Atanner 5', W8N8: 'Harabi 7' }, { 'W1N9>W2N8': 60, 'W1N9>W5N8': 200, 'W1N9>W8N8': 650 }), 'W1N9>W8N8');
    assert.equal(first({ W5N8: 'Atanner 5', W3N8: 'Atanner 5' }, { 'W1N9>W5N8': 200, 'W1N9>W3N8': 120 }), 'W1N9>W3N8');
    assert.equal(first({ W8N8: 'Harabi 7', W5N8: 'Atanner 5' }, { 'W1N9>W8N8': 750 }), 'W1N9>W5N8', 'out of reach');
});
test('a home without an attack takes the weak room, rather than one that would have to leave an RCL8 one', () => {
    const w = world({ homes: { W1N9: {}, W3N12: {} }, bad: { W9N8: 'Harabi', W4N9: 'Totalschaden 5' }, costs: { 'W1N9>W4N9': 100, 'W3N12>W4N9': 300 } });
    w.attack.command('W1N9', 'W9N8');
    Object.assign(w.attack.order('W9N8'), { auto: 1 });
    w.attack.order('W9N8').intel.level = 8;
    for (let i = 0; i < 3; i++) { w.auto.check(); w.g.Game.time += 50; }
    assert.deepEqual(w.orders(), ['W1N9>W9N8', 'W3N12>W4N9']);
});
test('from a home that isn\'t safe it gives way only with a squad out already; too old a squad comes home, and a new one takes a safe home', () => {
    assert.deepEqual(stalled({ energy: 900, stock: {} }).orders(), ['W1N9>W4N9']);
    assert.deepEqual(stalled({ energy: 900, squad: false }).orders(), ['W1N9>W9N8']);
    assert.deepEqual(stalled({ energy: 900, ttl: 300 }).orders(), ['W1N9>W9N8']);
    const old = stalled({ ttl: 300 });
    assert.deepEqual([old.orders(), old.squadGoes()], [['W1N9>W4N9'], 'W9N8 home']);
});
test('a home cut off from our other terminals opens no attack', () => {
    const w = world({ homes: { W1N9: {}, E3N9: { stock: {} } }, bad: { W4N9: 'Totalschaden 5' } });
    for (const n of ['W1N9', 'E3N9']) w.g.Game.rooms[n].terminal = { my: true, store: {} };
    let linked = false;
    w.g.Game.map.hasTerminalConnection = () => linked;
    assert.match(w.auto.busy('W1N9'), /cut off/);
    linked = true;
    assert.equal(w.auto.busy('W1N9'), null);
});
test('the observer: rooms whose level isn\'t known yet first, the nearest of them, however lately seen', () => {
    const w = world({ homes: { W1N9: {} }, bad: { W9N8: 'Harabi', W8N9: 'Harabi', W4N9: 'Totalschaden' } }), bad = w.g.Memory.badRooms;
    bad.W9N8.t -= 4000;
    delete bad.W8N9.l; delete bad.W4N9.l;
    bad.W8N9.t -= 3000;
    w.g.Game.time = 100000 + w.auto.SCAN_AT;
    assert.equal(w.auto.observeRequest('W1N9'), 'W4N9');
    bad.W4N9.l = 5; bad.W8N9.l = 8;
    assert.equal(w.auto.observeRequest('W1N9'), 'W9N8');
});

// ---------------------------------------------------------------- attacked again, by why the last one ended (2026-12-31)
test('an attack that ended for a reason of our own is taken up again at once; one his defence held off waits', () => {
    const after = (result, ours, bad = 'Totalschaden 5', intel = { owner: 'Totalschaden', level: 5 }) => {
        const w = world({ homes: { W1N9: {} }, bad: { W4N9: bad } }), { attack, auto, g } = w;
        attack.command('W1N9', 'W4N9');
        Object.assign(attack.order('W4N9').intel, intel);
        attack.end(attack.order('W4N9'), result, ours);
        g.Game.time += 50;
        auto.check();
        return w.orders().length === 1;
    };
    assert.equal(after('W1N9 is not safe: under attack', true), true);
    assert.equal(after('boosts dry', true), true);
    assert.equal(after('too many losses'), false);
    assert.equal(after('campers driven out (x)'), false);
    // Another room by now: somebody else's, lost and begun again (declaimed), or at a lower level than it was.
    assert.equal(after('too many losses', false, 'Atanner 5'), true);
    assert.equal(after('declaimed'), true);
    assert.equal(after('too many losses', false, 'Totalschaden 2'), true);
    assert.equal(after('too many losses', false, 'Totalschaden 8', { owner: 'Totalschaden', level: 7 }), false, 'a higher one is no reason');
});
test('the ends that are our own are marked: the home not safe, out of boosts, given up for a weaker room', () => {
    const w = stalled();
    assert.equal(w.attack.state().done[0].ours, 1);
    assert.deepEqual([w.attack.state().done[0].level], [8]);
    const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'system.attackQuads.js'), 'utf8');
    for (const line of src.split('\n').filter(l => /\bend\(o, /.test(l) && !/^function/.test(l))) assert.equal(/, true\)/.test(line), /is not safe|boosts dry/.test(line), line.trim().slice(0, 120));
});
test('stopped by hand it is left alone, until the room was seen unclaimed: whoever moves in after that is a new target', () => {
    const w = world({ homes: { W1N9: {} }, bad: { W11N11: 'Atanner 5' } }), { attack, auto, g } = w;
    attack.command('W1N9', 'W11N11');
    attack.stop('W11N11');
    for (let i = 0; i < 3; i++) { g.Game.time += 1000; auto.check(); }
    assert.deepEqual(w.orders(), []);
    const was = g.Memory.badRooms.W11N11;
    delete g.Memory.badRooms.W11N11;
    auto.check();
    g.Memory.badRooms.W11N11 = Object.assign(was, { l: 1, t: g.Game.time });
    auto.check();
    assert.deepEqual(w.orders(), ['W1N9>W11N11']);
});
test('a home short of what our other rooms can send it opens all the same; a weak target takes less energy', () => {
    const open = (homes, bad = 'Totalschaden 5', linked = true) => {
        const w = world({ homes, bad: { W4N9: bad } });
        for (const n in homes) w.g.Game.rooms[n].terminal = { my: true, store: homes[n].terminal || {} };
        w.g.Game.map.hasTerminalConnection = () => linked;
        w.auto.check();
        return w.orders().length === 1;
    };
    const low = Object.assign({}, FULL, { XKHO2: 2200 }), far = { terminal: { XKHO2: 1500 } };
    assert.equal(open({ W1N9: { stock: low }, E23N31: far }), true);
    assert.equal(open({ W1N9: { stock: low }, E23N31: {} }), false, 'nothing to spare there');
    assert.equal(open({ W1N9: { stock: low }, E23N31: far }, undefined, false), false, 'cut off');
    assert.equal(open({ W1N9: { energy: 120000 } }), true);
    assert.equal(open({ W1N9: { energy: 120000 } }, 'Totalschaden 8'), false);
    assert.equal(open({ W1N9: { energy: 90000 } }), false);
});
test('the observer looks again at rooms attacked before and nobody\'s since, every AGAIN ticks, before the rest around', () => {
    const w = world({ homes: { W1N9: {} }, bad: {} }), { attack, auto, g } = w;
    attack.state().done.push({ target: 'W11N11', at: 1, result: 'declaimed' }, { target: 'E40N40', at: 1, result: 'declaimed' });
    g.Game.time = 100000 + auto.SCAN_AT;
    assert.equal(auto.observeRequest('W1N9'), 'W11N11', 'from the old results, in range');
    g.Game.time += 20;
    assert.notEqual(auto.observeRequest('W1N9'), 'W11N11');
    g.Game.time += auto.AGAIN;
    assert.equal(auto.observeRequest('W1N9'), 'W11N11');
    // One attacked from now on is kept by itself.
    attack.command('W1N9', 'W3N9');
    attack.end(attack.order('W3N9'), 'declaimed');
    assert.ok(attack.state().fallen.W3N9);
});
test('a target below RCL8 takes only the boosts of the squad it needs, by its level; never more than an RCL8 one', () => {
    const w = world({ homes: { W1N9: { stock: { XGHO2: 1100, XKHO2: 3000, XZHO2: 1300, XLHO2: 700 } } }, bad: { W4N9: 'Totalschaden 5' } }), { auto } = w, full = auto.stockWanted('Totalschaden');
    for (let level = 1; level < 8; level++) { const want = auto.weakWanted('Totalschaden', level); for (const res in want) assert.ok(want[res] > 0 && want[res] <= full[res], level + ' ' + res + ' ' + want[res]); }
    assert.ok(auto.weakWanted('Totalschaden', 5).XGHO2 < full.XGHO2 / 2);
    assert.ok(auto.weakWanted('Totalschaden', 3).XGHO2 <= auto.weakWanted('Totalschaden', 7).XGHO2);
    assert.equal(auto.short('W1N9', 'Totalschaden', 5), null);
    assert.ok(auto.short('W1N9', 'Totalschaden', 8));
    auto.check();
    assert.deepEqual(w.orders(), ['W1N9>W4N9']);
});
test('while its target is in safe mode a home attacks another room, below RCL8 only, and one at a time', () => {
    const go = ({ left = 20000, bad = { W4N9: 'Totalschaden 7', W11N11: 'Atanner 5' }, creep = null } = {}) => {
        const w = world({ homes: { W1N9: {} }, bad }), { attack, auto, g } = w;
        attack.command('W1N9', 'W4N9');                       // by hand, as it was
        attack.order('W4N9').intel.safeModeUntil = g.Game.time + left;
        if (creep) g.Game.creeps.c = { name: 'c', ticksToLive: 900, room: { name: 'W3N10' }, memory: Object.assign({ attackSquad: 'aq1', homeRoom: 'W1N9', destination: 'W4N9' }, creep) };
        for (let i = 0; i < 4; i++) { auto.check(); g.Game.time += 50; }
        return w.orders();
    };
    assert.deepEqual(go(), ['W1N9>W11N11', 'W1N9>W4N9']);
    assert.deepEqual(go({ bad: { W4N9: 'Totalschaden 7', W11N11: 'Atanner 8' } }), ['W1N9>W4N9'], 'an RCL8 room waits');
    assert.deepEqual(go({ bad: { W4N9: 'Totalschaden 7', W11N11: 'Atanner 5', W2N4: 'Harabi 6' } }).length, 2, 'one more, not two');
    assert.deepEqual(go({ left: 2000 }), ['W1N9>W4N9'], 'it is about to end');
    assert.deepEqual(go({ left: 0 }), ['W1N9>W4N9']);
    assert.deepEqual(go({ creep: {} }), ['W1N9>W4N9'], 'a squad of it still out');
    assert.deepEqual(go({ creep: { attackRecall: 1 } }).length, 2, 'on its way home');
});
test('a room below RCL8 may be 700 ticks away, one at RCL8 500', () => {
    const open = (level, ticks) => { const w = world({ homes: { W1N9: {} }, bad: { W11N11: 'Atanner ' + level }, costs: { 'W1N9>W11N11': ticks } }); w.auto.check(); return w.orders().length === 1; };
    assert.deepEqual([open(5, 505), open(5, 700), open(5, 701), open(8, 500), open(8, 505)], [true, true, false, true, false]);
});
test('a weak room is attacked without waiting for the walks to RCL8 ones to be worked out', () => {
    const bad = { W11N11: 'Atanner 5' };
    for (let i = 0; i < 8; i++) { bad['E2' + i + 'N3' + i] = 'Kalgen'; }
    const w = world({ homes: { W1N9: {}, E23N31: {} }, bad, costs: { 'W1N9>W11N11': 510 } });
    w.auto.check();
    assert.deepEqual(w.orders(), ['W1N9>W11N11'], 'at the first check');
    assert.ok(w.searches.every(s => s === 'W1N9>W11N11'));
    for (let i = 0; i < 8; i++) { w.g.Game.time += 50; w.auto.check(); }
    assert.equal(w.orders().length, 2, 'then the nearest of the others from the other home');
});
