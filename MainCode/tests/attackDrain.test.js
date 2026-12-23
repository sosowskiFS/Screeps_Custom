// What an attack order does about a room holding out on boosted defenders (system.attackDrain, creep.nodeStriker).
const test = require('node:test');
const assert = require('node:assert/strict');
const { harness, plain } = require('./harness');

const expectError = { on: false };
const TARGET = 'E23N51', HOME = 'E19N44', AROUND = ['E23N52', 'E24N51', 'E23N50', 'E22N51'];
const xy = name => { const m = /^([WE])(\d+)([NS])(\d+)$/.exec(name); return [m[1] === 'E' ? +m[2] : -m[2] - 1, m[3] === 'S' ? +m[4] : -m[4] - 1]; };

function world({ xuh2o = 10000, walks = {}, owners = {}, nodes = AROUND, inactive = [], structures = [] } = {}) {
    const h = harness(), g = h.context, logs = [];
    g.console = { log: t => logs.push(t) };
    g.RESOURCE_CATALYZED_UTRIUM_ACID = 'XUH2O';
    g.STRUCTURE_RAMPART = 'rampart';
    h.load('runtime.memory').ensureInitialized();
    g.Game.time = 100000;
    g.Game.shard = { name: 'shardX' };
    g.Game.notify = () => {};
    class Pos {
        constructor(x, y, roomName) { Object.assign(this, { x, y, roomName }); }
        getRangeTo(o) { o = o.pos || o; return o.roomName === this.roomName ? Math.max(Math.abs(o.x - this.x), Math.abs(o.y - this.y)) : Infinity; }
        isNearTo(o) { return this.getRangeTo(o) <= 1; }
    }
    g.RoomPosition = Pos;
    g.Game.map.getRoomLinearDistance = (a, b) => Math.max(Math.abs(xy(a)[0] - xy(b)[0]), Math.abs(xy(a)[1] - xy(b)[1]));
    g.Game.map.getRoomStatus = () => ({ status: 'normal' });
    // The game's route: a straight hop, unless the callback closes the destination.
    g.Game.map.findRoute = (from, to, o) => (o.routeCallback(to) === Infinity ? g.ERR_NO_PATH : [{ room: to }]);
    g.PathFinder = { search: (from, goal, o) => {
        for (const name of [from.roomName, goal.pos.roomName]) o.roomCallback(name);
        const cost = walks[goal.pos.roomName] || 400;
        return { path: [], cost, incomplete: cost > o.maxCost };
    } };
    h.load('traveler').Traveler.getStructureMatrix = () => undefined;
    const finder = things => (type, o) => {
        const f = o && o.filter, list = things()[type] || [];
        return !f ? list : list.filter(typeof f === 'function' ? f : s => Object.keys(f).every(k => s[k] === f[k]));
    };
    const lab = { id: 'lab', pos: new Pos(20, 20, HOME), store: { XUH2O: 3000, [g.RESOURCE_ENERGY]: 2000 }, boosted: [],
        boostCreep(c, n) { this.boosted.push([c.name, n]); for (const p of c.body) if (p.type === 'attack') p.boost = 'XUH2O'; return 0; } };
    const nuker = { id: 'nuker', cooldown: 0, launched: [], store: { getFreeCapacity: () => 0 }, launchNuke(p) { this.launched.push(p); this.cooldown = 100000; return 0; } };
    g.Game.getObjectById = id => ({ lab, nuker })[id] || null;
    const home = g.Game.rooms[HOME] = { name: HOME, energyCapacityAvailable: 12900, controller: { my: true, level: 8, owner: { username: 'Me' } },
        storage: { my: true, store: { XUH2O: xuh2o } }, find: () => [] };
    g.Game.spawns.S = { room: home, pos: new Pos(25, 25, HOME), owner: { username: 'Me' } };
    const nukes = [];
    g.Game.rooms[TARGET] = { name: TARGET, controller: { owner: { username: 'Kalgen' } }, find: finder(() => ({ FIND_STRUCTURES: structures.map(s => Object.assign({ hits: 1000 }, s, { pos: new Pos(s.x, s.y, TARGET) })), FIND_NUKES: nukes })) };
    const standing = {};
    for (const name of AROUND) {
        if (nodes.includes(name)) standing[name] = { id: 'n' + name, structureType: 'STRUCTURE_TERMINAL_NODE', pos: new Pos(30, 30, name), hits: 2000000, isActive: () => !inactive.includes(name) };
        g.Game.rooms[name] = { name, controller: owners[name] ? { owner: { username: owners[name] } } : {}, find: finder(() => ({ FIND_STRUCTURES: standing[name] ? [standing[name]] : [] })) };
    }
    g.Memory.nukerList = { [HOME]: ['nuker'] };
    g.Memory.observerList = { [HOME]: ['obs'] };
    g.Memory.guardBoosts = { rooms: { [HOME]: { need: {}, guardNeed: {}, assignments: { lab: 'XUH2O' } } } };
    const attack = h.load('system.attackQuads'), drain = h.load('system.attackDrain');
    attack.command(HOME, TARGET);
    const o = attack.order(TARGET);
    Object.assign(o, { raid: { since: 1 }, progress: { inside: 500, verdict: 'draining' } });
    const run = (n = 1) => { for (let i = 0; i < n; i++) { g.Game.time++; drain.run(); if (!expectError.on) assert.equal(g.Memory.attackDrainError, undefined); } };
    const spawnAll = () => {
        const out = [];
        for (let req; (req = drain.spawnRequest(o, HOME));) {
            attack.spawned(req);
            const c = { name: 's' + g.Game.time + req.memory.nodeRoom, room: home, pos: new Pos(21, 20, HOME), memory: req.memory, body: req.body.map(type => ({ type, hits: 100 })), did: [],
                attack(t) { this.did.push(['attack', t.id]); return 0; }, travelTo(p, opts) { this.did.push(['go', (p.pos || p).roomName]); this.opts = opts; return 0; } };
            g.Game.creeps[c.name] = c;
            out.push(c);
        }
        return out;
    };
    return { h, g, attack, drain, o, run, nuker, lab, nukes, standing, logs, spawnAll, Pos };
}

test('draining: driven off by his defenders, with his walls holding; nothing before that', () => {
    const { drain, o, run, nuker } = world();
    assert.equal(drain.draining(o), true);
    for (const change of [{ progress: { inside: 500, verdict: 'breaking' } }, { progress: { verdict: 'draining' } }, { raid: undefined }, { phase: 'camp' }]) {
        assert.equal(drain.draining(Object.assign({}, o, change)), false);
    }
    assert.equal(drain.draining(Object.assign({}, o, { raid: undefined, resist: { n: 1 } })), true);
    o.progress.verdict = 'breaking';
    run(10);
    assert.deepEqual([nuker.launched.length, o.strike], [0, undefined]);
});

test('the nuke goes to the spawns and stores, not to extensions or behind ramparts that hold; once a cooldown', () => {
    const at = (structureType, x, y, hits = 1000) => ({ structureType: 'STRUCTURE_' + structureType, x, y, hits });
    const types = { spawn: 'SPAWN', storage: 'STORAGE', terminal: 'TERMINAL', extension: 'EXTENSION', rampart: 'RAMPART' };
    const real = list => list.map(s => Object.assign(s, { structureType: Object.keys(types).find(k => 'STRUCTURE_' + types[k] === s.structureType) }));
    const extensions = [];
    for (let i = 0; i < 12; i++) extensions.push(at('EXTENSION', 38 + i % 4, 38 + Math.floor(i / 4)));
    const w = world({ structures: real([at('SPAWN', 10, 10), at('SPAWN', 12, 10), at('STORAGE', 25, 25), at('RAMPART', 25, 25, 90e6)].concat(extensions)) });
    w.run();
    assert.equal(w.nuker.launched.length, 1);
    const p = w.nuker.launched[0];
    assert.ok(Math.max(Math.abs(p.x - 10), Math.abs(p.y - 10)) <= 2 && Math.max(Math.abs(p.x - 12), Math.abs(p.y - 10)) <= 2, p.x + ',' + p.y + ' hits both spawns');
    assert.equal(p.roomName, TARGET);
    assert.equal(w.o.nuke.lands, w.g.Game.time + 50000);
    w.run(5);
    assert.equal(w.nuker.launched.length, 1);
    // With that one on its way, the next goes elsewhere.
    w.nukes.push({ pos: p });
    const next = w.drain.aim(w.g.Game.rooms[TARGET]);
    assert.ok(next.x > 20, next.x + ',' + next.y);
    // A rampart one nuke breaks through doesn't protect what is under it.
    const v = world({ structures: real([at('TERMINAL', 30, 30), at('RAMPART', 30, 30, 9e6), at('EXTENSION', 10, 10)]) });
    const spot = v.drain.aim(v.g.Game.rooms[TARGET]);
    assert.deepEqual([spot.x, spot.y], [30, 30]);
});

test('no nuke while the nuker is not ready or the room out of range', () => {
    const structures = [{ structureType: 'spawn', x: 10, y: 10 }];
    let w = world({ structures });
    w.nuker.cooldown = 5;
    w.run();
    assert.equal(w.nuker.launched.length, 0);
    w = world({ structures });
    w.nuker.store.getFreeCapacity = () => 100;
    w.run();
    assert.equal(w.nuker.launched.length, 0);
    w = world({ structures });
    w.g.Game.map.getRoomLinearDistance = () => 11;
    w.run();
    assert.equal(w.nuker.launched.length, 0);
});

test('all four rooms reachable: one 25 ATTACK 25 MOVE creep a node, ordered together, before the next squad', () => {
    const w = world();
    w.run(6);
    assert.deepEqual(Object.keys(w.o.strike.rooms).sort(), AROUND.slice().sort());
    assert.deepEqual(plain(w.attack.boostNeeds()), [{ home: HOME, need: { XUH2O: 3000 }, lease: true }]);
    const list = [w.attack.spawnOrder(HOME)].concat();
    assert.equal(list[0].memory.priority, 'attackNode');
    const out = w.spawnAll();
    assert.deepEqual(out.map(c => c.memory.nodeRoom).sort(), AROUND.slice().sort());
    assert.deepEqual([out[0].body.filter(p => p.type === 'attack').length, out[0].body.filter(p => p.type === 'move').length], [25, 25]);
    w.run();
    assert.deepEqual(plain(w.attack.boostNeeds()), [{ home: HOME, need: { XUH2O: 3000 }, lease: true }], 'still to be applied');
    assert.equal(w.drain.spawnRequest(w.o, HOME), null);
});

test('one room out of reach: no strike at all', () => {
    for (const opts of [{ owners: { E24N51: 'Somebody' } }, { owners: { E24N51: 'Bezoka' } }, { walks: { E24N51: 601 } }]) {
        const w = world(opts);
        w.run(20);
        assert.equal(w.o.strike, undefined);
        assert.match(w.drain.held(w.o), /^E24N51: /);
    }
    // Not even where that one has no node.
    const w = world({ owners: { E24N51: 'Somebody' }, nodes: ['E23N52', 'E23N50', 'E22N51'] });
    w.run(20);
    assert.equal(w.o.strike, undefined);
    // One of our own rooms is no obstacle.
    const mine = world({ owners: { E24N51: 'Me' } });
    mine.run(20);
    assert.ok(mine.o.strike);
});

test('a creep only for the rooms with a node; none when no node is active, a squad is forming, or the boost is short', () => {
    let w = world({ nodes: ['E23N52', 'E22N51'] });
    w.run(6);
    assert.deepEqual(Object.keys(w.o.strike.rooms).sort(), ['E22N51', 'E23N52']);
    w = world({ inactive: AROUND });
    w.run(6);
    assert.equal(w.drain.held(w.o), 'all four down');
    w = world({ xuh2o: 2000 });
    w.lab.store.XUH2O = 0;
    w.run(6);
    assert.match(w.drain.held(w.o), /short of XUH2O/);
    w = world();
    w.o.squads.push({ id: 'q', created: w.g.Game.time, spawned: 1 });
    w.run(6);
    assert.equal(w.drain.held(w.o), 'a squad is forming');
    w.o.squads[0].done = 1;
    w.run();
    assert.ok(w.o.strike);
});

test('the route keeps out of the target and of rooms owned by others, allies too', () => {
    const { drain, g } = world({ owners: { E24N51: 'Bezoka', E22N51: 'Me' } });
    const cb = drain.routeCallback(HOME, TARGET);
    assert.deepEqual([cb(TARGET), cb('E24N51'), cb('E22N51'), cb('E23N50')], [Infinity, Infinity, undefined, undefined]);
    g.Memory.badRooms = { E21N47: { o: 'Harabi', t: g.Game.time } };
    assert.equal(cb('E21N47'), Infinity);
});

test('a striker boosts, walks to its room, hits the node until it is gone, then goes home; the strike ends with the last', () => {
    const w = world(), { g } = w, striker = w.h.load('creep.nodeStriker');
    let recalled = [];
    w.h.load('creep.recall').recall = c => { recalled.push(c.name); };
    w.run(6);
    const out = w.spawnAll(), c = out[0], name = c.memory.nodeRoom;
    for (const x of out) striker.run(x);
    assert.deepEqual(w.lab.boosted, [[c.name, 25]], 'a lab boosts one creep a tick');
    g.Game.time++;
    striker.run(c);
    assert.deepEqual(c.did.pop(), ['go', name]);
    assert.equal(c.opts.routeCallback(TARGET), Infinity);
    c.room = g.Game.rooms[name]; c.pos = new w.Pos(29, 30, name);
    striker.run(c);
    assert.deepEqual(c.did.pop(), ['attack', 'n' + name]);
    delete w.standing[name];
    striker.run(c);
    assert.ok(w.o.strike.rooms[name].done);
    g.Game.time++;
    striker.run(c);
    assert.deepEqual(recalled, [c.name]);
    for (const x of out.slice(1)) { delete w.standing[x.memory.nodeRoom]; w.drain.down(w.o, x.memory.nodeRoom); }
    w.run();
    assert.deepEqual([w.o.strike, w.o.strikes], [undefined, 1]);
    w.run(200);
    assert.equal(w.o.strike, undefined, 'all four down: not again until one is back');
});

test('strikers lost are replaced twice, then the strike is given up and the rest come home', () => {
    const w = world();
    w.run(6);
    const out = w.spawnAll();
    w.run(3);
    for (let i = 0; i < 2; i++) {
        delete w.g.Game.creeps[Object.keys(w.g.Game.creeps)[0]];
        w.run(3);
        assert.equal(w.spawnAll().length, 1);
        w.run(3);
    }
    delete w.g.Game.creeps[Object.keys(w.g.Game.creeps)[0]];
    w.run(2);
    assert.equal(w.o.strike, undefined);
    assert.ok(w.o.strikeRetry > w.g.Game.time);
    assert.ok(out.concat(Object.values(w.g.Game.creeps)).filter(c => w.g.Game.creeps[c.name]).every(c => c.memory.attackRecall));
});

test('the observer looks at the rooms around only while draining, and not again soon', () => {
    const w = world();
    for (const name of AROUND) delete w.g.Game.rooms[name];
    assert.equal(w.drain.observeRequest(HOME), AROUND[0]);
    w.o.nodes = { [AROUND[0]]: { t: w.g.Game.time } };
    assert.equal(w.drain.observeRequest(HOME), AROUND[1]);
    w.o.progress.verdict = 'breaking';
    assert.equal(w.drain.observeRequest(HOME), undefined);
});

test('nukes seen in the target are kept while it is out of sight; a creep gone as one lands is no loss', () => {
    const { g, attack, o } = world();
    attack.noteNukes(o, { find: () => [{ timeToLand: 60 }] });
    assert.deepEqual([attack.nukeIn(o), attack.nukeSoon(o)], [60, false]);
    g.Game.time += 10;
    assert.equal(attack.nukeSoon(o), true);
    o.seen = { a: { t: 900, r: 'quad', q: 'x' } };
    o.squads = [{ id: 'x', spawned: 4, done: 1 }];
    g.Game.time += 50;
    assert.equal(attack.countLosses(o), true);
    assert.equal(o.lost, 0);
    g.Game.time += 10;
    assert.equal(attack.nukeIn(o), Infinity);
    o.seen = { a: { t: 900, r: 'quad', q: 'x' } };
    attack.countLosses(o);
    assert.equal(o.lost, 1);
});

test('campers leave for a nuke, off the border tile too, and stay out until it lands', () => {
    const { attack, g, h, o, Pos } = world();
    const { keepClear } = h.load('creep.attackCamp');
    const c = { memory: { homeRoom: HOME }, room: { name: TARGET }, pos: new Pos(20, 20, TARGET), n: 0, travelTo() { this.n++; } };
    assert.equal(keepClear(c, o), false);
    o.nukes = [g.Game.time + 40];
    assert.equal(keepClear(c, o), true);
    c.room = { name: 'E22N51' }; c.pos = new Pos(49, 20, 'E22N51');
    keepClear(c, o);
    assert.equal(c.n, 2);
    c.pos = new Pos(40, 20, 'E22N51');
    assert.equal(keepClear(c, o), true);
    assert.equal(c.n, 2);
    assert.equal(attack.nukeSoon({}), false);
});

test('an error on one order stops neither the tick nor the other orders', () => {
    const w = world();
    w.attack.orders().E1N1 = Object.assign({}, w.o, { target: 'E1N1' });
    Object.defineProperty(w.attack.orders().E1N1, 'nukeRetry', { get() { throw new Error('boom'); } });
    w.g.Game.rooms.E1N1 = w.g.Game.rooms[TARGET];
    w.attack.orders()[TARGET] = (delete w.attack.orders()[TARGET], w.o);   // after the one that fails
    expectError.on = true;
    w.run(6);
    expectError.on = false;
    assert.match(w.g.Memory.attackDrainError.stack, /boom/);
    assert.ok(w.o.strike);
});
