// What an attack order does about a room holding out on boosted defenders (system.attackDrain, creep.nodeStriker).
const test = require('node:test');
const assert = require('node:assert/strict');
const { harness, plain } = require('./harness');

const expectError = { on: false };
const TARGET = 'E23N51', HOME = 'E19N44', AROUND = ['E23N52', 'E24N51', 'E23N50', 'E22N51'];
const xy = name => { const m = /^([WE])(\d+)([NS])(\d+)$/.exec(name); return [m[1] === 'E' ? +m[2] : -m[2] - 1, m[3] === 'S' ? +m[4] : -m[4] - 1]; };

function world({ xuh2o = 10000, walks = {}, owners = {}, nodes = AROUND, inactive = [], structures = [], more = [] } = {}) {
    const h = harness(), g = h.context, logs = [];
    g.console = { log: t => logs.push(t) };
    g.RESOURCE_CATALYZED_UTRIUM_ACID = 'XUH2O';
    g.STRUCTURE_RAMPART = 'rampart';
    g.ATTACK_POWER = 30;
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
        storage: { my: true, store: { XUH2O: xuh2o, [g.RESOURCE_ENERGY]: 300000 } }, find: () => [] };
    g.Game.spawns.S = { room: home, pos: new Pos(25, 25, HOME), owner: { username: 'Me' } };
    const nukes = [];
    g.Game.rooms[TARGET] = { name: TARGET, controller: { owner: { username: 'Kalgen' } }, find: finder(() => ({ FIND_STRUCTURES: structures.map(s => Object.assign({ hits: 1000 }, s, { pos: new Pos(s.x, s.y, TARGET) })), FIND_NUKES: nukes })) };
    const standing = {}, ruins = {};
    for (const name of AROUND.concat(more)) {
        if (nodes.includes(name) || more.includes(name)) standing[name] = { id: 'n' + name, structureType: 'STRUCTURE_TERMINAL_NODE', pos: new Pos(30, 30, name), hits: 2000000, isActive: () => !inactive.includes(name) };
        g.Game.rooms[name] = { name, controller: owners[name] ? { owner: { username: owners[name] } } : {}, find: finder(() => ({ FIND_STRUCTURES: standing[name] ? [standing[name]] : [], FIND_RUINS: ruins[name] ? [ruins[name]] : [] })) };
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
            const c = { name: 's' + g.Game.time + req.memory.nodeRoom, ticksToLive: 1500, room: home, pos: new Pos(21, 20, HOME), memory: req.memory, body: req.body.map(type => ({ type, hits: 100 })), did: [],
                attack(t) { this.did.push(['attack', t.id]); return 0; }, travelTo(p, opts) { this.did.push(['go', (p.pos || p).roomName]); this.opts = opts; return 0; } };
            g.Game.creeps[c.name] = c;
            out.push(c);
        }
        return out;
    };
    return { h, g, attack, drain, o, run, nuker, lab, nukes, standing, ruins, logs, spawnAll, Pos };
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

test('rooms with a full node get boosted creeps, one whose node is just gone an unboosted one in time for the next; none while a squad is forming or the boost is short', () => {
    let w = world({ nodes: ['E23N52', 'E22N51', 'E24N51'] });
    w.ruins.E23N50 = { structure: { structureType: 'STRUCTURE_TERMINAL_NODE' }, ticksToDecay: 480 };
    w.standing.E24N51.hits = 40000;
    w.standing.E24N51.isActive = () => false;
    w.run(6);
    assert.deepEqual(plain(w.drain.wanted(w.o, w.o.strike.rooms)).sort((a, b) => (a.name < b.name ? -1 : 1)),
        [{ name: 'E22N51', boost: true }, { name: 'E23N50', boost: false }, { name: 'E23N52', boost: true }, { name: 'E24N51', boost: false }]);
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

test('a striker boosts, walks to its room and hits the node until it is gone; one with too little life left for the next goes home to unboost, the strike goes on', () => {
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
    w.ruins[name] = { structure: { structureType: 'STRUCTURE_TERMINAL_NODE' }, ticksToDecay: 499 };
    c.ticksToLive = 460;
    striker.run(c);
    assert.deepEqual([w.o.strike.rooms[name].on, w.o.strike.rooms[name].back], [0, g.Game.time + 499]);
    g.Game.time++;
    striker.run(c);
    assert.deepEqual(recalled, [c.name]);
    // With life enough left it stays for the next one.
    const d = out[1], there = d.memory.nodeRoom;
    d.room = g.Game.rooms[there]; d.pos = new w.Pos(29, 30, there); d.ticksToLive = 700;
    delete w.standing[there];
    w.ruins[there] = w.ruins[name];
    striker.run(d);
    striker.run(d);
    assert.deepEqual([recalled.length, d.memory.attackRecall], [1, undefined]);
    for (const x of out.slice(2)) { delete w.standing[x.memory.nodeRoom]; w.drain.down(w.o, x.memory.nodeRoom); }
    w.run();
    assert.deepEqual([w.o.strike.held, w.o.strikes], [g.Game.time, 1]);
    w.o.phase = 'camp';
    w.run();
    assert.equal(w.o.strike, undefined, 'over with the assault');
    assert.ok(d.memory.attackRecall);
});

test('strikers killed are replaced twice, then the strike is given up and the rest come home; one that dies of age is no loss', () => {
    const w = world(), kill = () => { delete w.g.Game.creeps[Object.keys(w.g.Game.creeps)[0]]; w.g.Game.time++; w.attack.countLosses(w.o); };
    w.run(6);
    const out = w.spawnAll();
    w.run(3);
    w.attack.countLosses(w.o);
    for (let i = 0; i < 2; i++) {
        kill();
        w.run(3);
        assert.equal(w.spawnAll().length, 1);
        w.run(3);
        w.attack.countLosses(w.o);
    }
    Object.values(w.g.Game.creeps)[0].ticksToLive = 1;
    w.attack.countLosses(w.o);
    kill();
    w.run(2);
    assert.ok(w.o.strike, 'died of age');
    kill();
    w.run(2);
    assert.equal(w.o.strike, undefined);
    assert.ok(w.o.strikeRetry > w.g.Game.time);
    assert.ok(out.concat(Object.values(w.g.Game.creeps)).filter(c => w.g.Game.creeps[c.name]).every(c => c.memory.attackRecall));
});

// The game's node timers (docs.screeps.com/api #StructureTerminalNode), creeps that take 150 ticks to spawn and `walk` to
// get there, and to a node wherever it appears: the strike from its first creep on. kill(t, creep): killed that tick?
function siege({ walk = 400, ticks = 12000, kill = () => false } = {}) {
    const w = world({ walks: Object.fromEntries(AROUND.map(n => [n, walk])), xuh2o: 1e6 }), { g, o, Pos } = w;
    const striker = w.h.load('creep.nodeStriker');
    w.h.load('creep.recall').recall = c => { delete g.Game.creeps[c.name]; };
    w.h.load('runtime.cache').pendingCreeps = () => [];
    for (const name of AROUND) { delete g.Game.rooms[name].controller; }
    const rooms = Object.assign({}, g.Game.rooms), out = { killed: {}, grown: {}, plain: 0, boosted: 0, active: 0, downAt: null, peak: 0, w };
    let serial = 0;
    const nodes = Object.fromEntries(AROUND.map(n => [n, { hits: 2e6, on: true }]));
    const put = (name, x, y) => { const n = nodes[name]; w.standing[name] = { id: name + serial++, structureType: 'STRUCTURE_TERMINAL_NODE', pos: new Pos(x, y, name), get hits() { return n.hits; }, isActive: () => n.on }; };
    for (const name of AROUND) put(name, 30, 30);
    for (let i = 0; i < ticks; i++) {
        g.Game.time++;
        const t = g.Game.time;
        // Seen only with a creep there, or now and then by the observer.
        for (const name of AROUND) {
            if (t % 1000 < 3 || i < 6 || Object.values(g.Game.creeps).some(c => c.room.name === name)) g.Game.rooms[name] = rooms[name]; else delete g.Game.rooms[name];
            const n = nodes[name];
            if (w.ruins[name] && --w.ruins[name].ticksToDecay <= 0) { delete w.ruins[name]; n.hits = 0; n.on = false; put(name, 5 + (t * 7) % 40, 5 + (t * 13) % 40); }
            if (w.standing[name]) { n.hits = Math.min(2e6, n.hits + 400); if (n.hits === 2e6) n.on = true; }
        }
        w.lab.store.XUH2O = 3000; w.lab.store[g.RESOURCE_ENERGY] = 2000;
        w.attack.countLosses(o);
        w.drain.run();
        assert.equal(g.Memory.attackDrainError, undefined);
        if (!o.strike) { if (i < 10) continue; out.ended = i; break; }
        const req = Object.values(g.Game.creeps).filter(c => c.spawning).length < 3 && w.drain.spawnRequest(o, HOME);
        if (req) {
            w.attack.spawned(req);
            if (req.memory.nodeBoost) out.boosted++; else out.plain++;
            const c = { name: 'an' + serial++, born: t, spawning: true, room: rooms[HOME], pos: new Pos(21, 20, HOME), memory: req.memory, left: walk,
                body: req.body.map(type => ({ type, hits: 100 })), move() { return 0; },
                attack(n) { const r = nodes[c.room.name]; r.hits -= c.body.reduce((s, p) => s + (p.type === 'attack' ? (p.boost ? 120 : 30) : 0), 0); assert.ok(c.pos.getRangeTo(n) <= 1); return 0; },
                travelTo(p) {
                    p = p.pos || p;
                    if (c.room.name === HOME) { if (p.roomName !== HOME && --c.left <= 0) { c.room = rooms[p.roomName]; c.pos = new Pos(2, 25, p.roomName); } return 0; }
                    c.pos = new Pos(c.pos.x + Math.sign(p.x - c.pos.x), c.pos.y + Math.sign(p.y - c.pos.y), c.room.name);
                    return 0;
                } };
            g.Game.creeps[c.name] = c;
        }
        for (const c of Object.values(g.Game.creeps)) {
            if (c.spawning && t - c.born >= 150) { c.spawning = false; c.ticksToLive = 1500; }
            if (c.spawning) continue;
            if (--c.ticksToLive <= 0) { delete g.Game.creeps[c.name]; continue; }
            if (kill(i, c)) { out.killed[c.memory.nodeRoom] = (out.killed[c.memory.nodeRoom] || 0) + 1; delete g.Game.creeps[c.name]; continue; }
            if (c.room.name === HOME || g.Game.rooms[c.room.name]) striker.run(c);
        }
        for (const name of AROUND) if (w.standing[name] && nodes[name].hits <= 0) { delete w.standing[name]; w.ruins[name] = { structure: { structureType: 'STRUCTURE_TERMINAL_NODE' }, ticksToDecay: 500 }; }
        const on = AROUND.filter(name => w.standing[name] && nodes[name].on).length;
        if (!on && out.downAt === null) out.downAt = i;
        if (out.downAt !== null) { for (const n of AROUND) if (w.standing[n]) out.grown[n] = Math.max(out.grown[n] || 0, nodes[n].hits); if (on) out.active++; out.peak = Math.max(out.peak, ...AROUND.map(name => (w.standing[name] ? nodes[name].hits : 0))); }
    }
    return out;
}

test('once down, the four nodes stay down for the whole assault, on unboosted creeps alone, one at a time in each room', () => {
    for (const walk of [100, 400, 590]) {
        const s = siege({ walk });
        assert.ok(s.downAt !== null && s.downAt < 1800, walk + ': down at ' + s.downAt);
        assert.equal(s.active, 0, walk + ': never active again');
        assert.equal(s.boosted, 4, walk + ': boosts for the first four only');
        assert.ok(s.peak < 400000, walk + ': at most ' + s.peak + ' hits regrown');
        assert.ok(s.plain <= 4 * Math.ceil(12000 / (1500 - walk - 550)) && s.plain >= 4 * 7, walk + ': ' + s.plain + ' unboosted creeps');
        if (process.env.SHOW) console.log(walk, s.downAt, s.plain, s.peak);
    }
});

test('a creep killed while holding is replaced before the node is back; hunted down over and over, the hold is given up', () => {
    let killed = 0;
    const s = siege({ ticks: 8000, kill: (i, c) => i > 3000 && i % 1700 === 0 && c.room.name === AROUND[1] && !!++killed });
    assert.ok(killed >= 2, killed + ' killed');
    assert.deepEqual([s.active, s.boosted, s.ended], [0, 4, undefined]);
    const hunted = siege({ ticks: 8000, kill: (i, c) => i > 3000 && c.room.name !== HOME });
    assert.ok(hunted.ended > 3000, 'ended at ' + hunted.ended);
    assert.ok(hunted.w.o.strikeRetry > 0);
});

test('a new node nobody can get at: no more creeps to that room, and the strike goes on until that node is active', () => {
    const w = world();
    w.run(6);
    for (const name of AROUND) { delete w.standing[name]; w.drain.down(w.o, name); }
    w.run();
    assert.ok(w.o.strike.held);
    const name = AROUND[0], n = w.o.nodes[name];
    n.why = 'over 600 ticks away or walled off'; n.t = w.g.Game.time + 1e6; n.w = Infinity;
    assert.ok(!w.drain.wanted(w.o, w.o.strike.rooms).some(x => x.name === name));
    for (const other of AROUND) delete w.g.Game.rooms[other];
    w.run(100);
    assert.ok(w.o.strike);
    w.g.Game.time = w.o.strike.rooms[name].back + 5000;
    for (const other of AROUND.slice(1)) w.o.strike.rooms[other].back = w.g.Game.time;
    w.run();
    assert.equal(w.o.strike, undefined);
});

const BEHIND = ['E22N52', 'E22N50', 'E21N51'];   // the other three sides of E22N51
test('a neighbour the target\'s owner has claimed: the nodes behind it instead; two of them eight nodes, and no more than that', () => {
    const w = world({ owners: { E22N51: 'Kalgen' }, more: BEHIND });
    w.run(20);
    assert.deepEqual(Object.keys(plain(w.o.strike.rooms)).sort(), AROUND.filter(n => n !== 'E22N51').concat(BEHIND).sort());
    const sent = w.spawnAll();
    assert.equal(sent.length, 6);
    for (const c of sent) assert.equal(w.drain.routeCallback(HOME, TARGET)('E22N51'), Infinity, c.memory.nodeRoom + ': round the claimed room');
    // One behind it out of reach: no strike.
    const shut = world({ owners: { E22N51: 'Kalgen' }, more: BEHIND, walks: { E21N51: 601 } });
    shut.run(20);
    assert.equal(shut.o.strike, undefined);
    assert.match(shut.drain.held(shut.o), /^E21N51: /);
    const ring = owners => { const x = world({ owners }), r = plain(x.drain.ring(TARGET)); return [r.rooms.length, r.inside.length]; };
    assert.deepEqual(ring({}), [4, 0]);
    assert.deepEqual(ring({ E22N51: 'Kalgen', E24N51: 'Kalgen' }), [8, 2]);
    assert.deepEqual(ring({ E22N51: 'Kalgen', E23N52: 'Kalgen' }), [7, 2], 'the corner room between them once');
    assert.deepEqual(ring({ E22N51: 'Kalgen', E23N52: 'Kalgen', E24N51: 'Kalgen', E23N50: 'Kalgen' }), [8, 4], 'all round: the eight beyond');
    assert.deepEqual(ring({ E22N51: 'Somebody' }), [4, 0], 'not round a third party\'s room');
});
test('claimed while the nodes are held down: the strike goes on behind it once those rooms were seen, and comes back when he loses it', () => {
    const w = world({ more: BEHIND }), { g, o } = w;
    const hidden = Object.fromEntries(BEHIND.map(n => [n, g.Game.rooms[n]]));
    for (const n of BEHIND) delete g.Game.rooms[n];
    w.run(10);
    const crew = w.spawnAll();
    for (const name of AROUND) { delete w.standing[name]; w.drain.down(o, name); }
    w.run();
    assert.ok(o.strike.held);
    o.strike.lost = [[g.Game.time, 'E22N51'], [g.Game.time, 'E23N52']];
    g.Game.rooms.E22N51.controller.owner = { username: 'Kalgen' };
    w.run(60);
    assert.deepEqual(Object.keys(o.strike.rooms).sort(), AROUND.slice().sort(), 'not before they are seen');
    assert.ok(BEHIND.includes(w.drain.observeRequest(HOME)), 'the observer looks at them');
    Object.assign(g.Game.rooms, hidden);
    w.run(60);
    assert.deepEqual(Object.keys(o.strike.rooms).sort(), AROUND.filter(n => n !== 'E22N51').concat(BEHIND).sort());
    assert.equal(o.strike.held, undefined);
    assert.deepEqual(crew.filter(c => c.memory.attackRecall).map(c => c.memory.nodeRoom), ['E22N51'], 'the one there comes home');
    assert.deepEqual(plain(o.strike.lost).map(l => l[1]), ['E23N52']);
    const next = w.spawnAll();
    assert.deepEqual(next.map(c => [c.memory.nodeRoom, c.memory.nodeBoost]).sort(), BEHIND.map(n => [n, 1]).sort(), 'boosted, for full nodes');
    for (const name of BEHIND) { delete w.standing[name]; w.drain.down(o, name); }
    w.run();
    assert.ok(o.strike.held);
    // Unclaimed again: its own node, the three behind it left.
    delete g.Game.rooms.E22N51.controller.owner;
    w.run(120);
    assert.deepEqual(Object.keys(o.strike.rooms).sort(), AROUND.slice().sort());
    assert.ok(o.strike.held);
});
test('a claimed room is walked through only without another way and without towers; a room with no way is looked at again soon', () => {
    const w = world({ owners: { E22N51: 'Kalgen', E24N51: 'Somebody' }, more: BEHIND }), { g, o } = w, through = name => w.drain.routeCallback(HOME, TARGET)(name);
    const level = l => { g.Game.rooms.E22N51.controller.level = l; };
    level(2);
    assert.deepEqual([through('E22N51'), through('E24N51'), through(TARGET), through('E22N50')], [10, Infinity, Infinity, undefined]);
    level(3);
    assert.equal(through('E22N51'), Infinity, 'towers from level 3');
    // Out of sight: as last seen, not for long.
    level(2);
    w.run(10);
    delete g.Game.rooms.E22N51;
    g.Memory.badRooms = { E22N51: { o: 'Kalgen', t: g.Game.time } };
    assert.equal(through('E22N51'), 10);
    g.Game.time += 1600;
    assert.equal(through('E22N51'), Infinity);
    // E22N52 opens on the claimed room only: no strike while that has towers, one as soon as it can be crossed.
    const x = world({ owners: { E22N51: 'Kalgen' }, more: BEHIND }), hop = x.g.Game.map.findRoute;
    x.g.Game.map.findRoute = (from, to, opts) => (to !== 'E22N52' ? hop(from, to, opts) : opts.routeCallback('E22N51') === Infinity ? x.g.ERR_NO_PATH : [{ room: 'E22N51' }, { room: to }]);
    x.g.Game.rooms.E22N51.controller.level = 3;
    x.run(20);
    assert.match(x.drain.held(x.o), /^E22N52: no way there/);
    x.g.Game.rooms.E22N51.controller.level = 2;
    x.run(300);
    assert.ok(x.o.strike && x.o.strike.rooms.E22N52);
    x.g.Game.time++;
    const seen = x.o.nodes.E22N52;
    delete x.g.Game.rooms.E22N52;
    for (const n of Object.values(x.o.nodes)) n.t = x.g.Game.time;
    seen.t = x.g.Game.time - 300;
    assert.equal(x.drain.observeRequest(HOME), undefined);
    seen.why = 'no way there';
    assert.equal(x.drain.observeRequest(HOME), 'E22N52');
});
test('claimed, and a room behind it out of reach: held as it was until the claimed room\'s node is active, then called off', () => {
    const w = world({ more: BEHIND, walks: { E21N51: 601 } }), { g, o } = w;
    w.run(10);
    for (const name of AROUND) { delete w.standing[name]; w.drain.down(o, name); }
    w.run();
    g.Game.rooms.E22N51.controller.owner = { username: 'Kalgen' };
    w.run(100);
    assert.deepEqual(Object.keys(o.strike.rooms).sort(), AROUND.slice().sort());
    assert.ok(o.strike.held);
    o.strike.rooms.E22N51.back = g.Game.time - 5000;
    delete g.Game.rooms.E22N51;
    g.Memory.badRooms = { E22N51: { o: 'Kalgen', t: g.Game.time } };
    w.run();
    assert.equal(o.strike, undefined);
});

test('the observer looks at the rooms around only while draining, and not again soon', () => {
    const w = world();
    for (const name of AROUND) delete w.g.Game.rooms[name];
    assert.equal(w.drain.observeRequest(HOME), AROUND[0]);
    w.o.nodes = { [AROUND[0]]: { t: w.g.Game.time } };
    assert.equal(w.drain.observeRequest(HOME), AROUND[1]);
    w.o.progress.verdict = 'breaking';
    assert.equal(w.drain.observeRequest(HOME), undefined);
    w.o.strike = { since: 1, rooms: {} };
    assert.equal(w.drain.observeRequest(HOME), AROUND[1], 'and all through a strike');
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

// Kalgen's guards by the nodes (19 RANGED_ATTACK, 6 HEAL, 25 MOVE), or his boosted defenders.
const GUARD = [['move', 25], ['ranged_attack', 19], ['heal', 6]], HEAVY = [['ranged_attack', 39, 'XKHO2'], ['move', 10, 'XZHO2'], ['heal', 1, 'XLHO2']];
const ELITE = [['tough', 4, 'XGHO2'], ['ranged_attack', 26, 'XKHO2'], ['move', 10, 'XZHO2'], ['heal', 10, 'XLHO2']];
function posting(w, name) {
    const { g } = w, room = g.Game.rooms[name], find = room.find, there = [];
    Object.assign(g, { RESOURCE_CATALYZED_GHODIUM_ALKALIDE: 'XGHO2', RESOURCE_CATALYZED_KEANIUM_ALKALIDE: 'XKHO2', RESOURCE_CATALYZED_ZYNTHIUM_ALKALIDE: 'XZHO2', RESOURCE_CATALYZED_LEMERGIUM_ALKALIDE: 'XLHO2',
        BOOSTS: { attack: { XUH2O: { attack: 4 } }, ranged_attack: { XKHO2: { rangedAttack: 4 } }, heal: { XLHO2: { heal: 4 } }, move: { XZHO2: { fatigue: 4 } }, tough: { XGHO2: { damage: 0.3 } } } });
    const stock = g.Game.rooms[HOME].storage.store;
    for (const r of ['XGHO2', 'XKHO2', 'XZHO2', 'XLHO2']) stock[r] = 10000;
    room.find = (type, o) => (type === 'FIND_HOSTILE_CREEPS' ? there.filter((o && o.filter) || (() => true)) : find(type, o));
    let n = 0;
    return (...bodies) => {
        there.length = 0;
        for (const b of bodies) there.push({ id: 'g' + n++, owner: { username: 'Kalgen' }, pos: new w.Pos(20, 20, name), hits: 5000, hitsMax: 5000, ticksToLive: 1400,
            body: [].concat(...b.map(([type, k, boost]) => Array.from({ length: k }, () => ({ type, boost, hits: 100 })))) });
    };
}
test('a room he posts guards in: an escort that beats them first, its striker once that is out; none for one only passing, nor in the other rooms', () => {
    const w = world(), { g, drain, o } = w, name = AROUND[0], post = posting(w, name);
    // As left in Memory by the code before (.w: when the way there was worked out).
    w.run(6);
    const worked = Object.fromEntries(AROUND.map(n => [n, o.nodes[n].w]));
    w.run(60);
    assert.deepEqual(Object.fromEntries(AROUND.map(n => [n, o.nodes[n].w])), worked, 'the ways are not worked out again at every look');
    // Passing through: gone at the next look.
    post(HEAVY, HEAVY);
    w.run(20);
    post();
    w.run(80);
    assert.ok(o.strike && !drain.hasGuards(o, name));
    // Just seen: nobody to that room before the next look, which comes soon.
    post(GUARD);
    w.run(55);
    assert.ok(!drain.hasGuards(o, name) && !drain.wanted(o, o.strike.rooms).some(x => x.name === name) && drain.wanted(o, o.strike.rooms).length === 3);
    const room = g.Game.rooms[name];
    delete g.Game.rooms[name];
    g.Game.time += 60;
    for (const n of AROUND.slice(1)) o.nodes[n].t = g.Game.time;
    assert.equal(drain.observeRequest(HOME), name);
    g.Game.rooms[name] = room;
    post();
    w.run(60);
    post(GUARD, GUARD);
    w.run(160);
    assert.ok(drain.hasGuards(o, name));
    const [esc, ...more] = plain(drain.wantedEscorts(o, o.strike.rooms)), parts = b => b.tough + b.ranged + b.move + b.heal, size = parts(esc.b);
    assert.deepEqual([esc.name, esc.n, more.length], [name, 1, 0]);
    assert.ok(size <= 30 && esc.b.heal >= 4, JSON.stringify(esc.b));
    assert.ok(!drain.wanted(o, o.strike.rooms).some(x => x.name === name), 'no striker before its escort');
    const need = plain(drain.needs(o));
    assert.deepEqual([need.XGHO2 || 0, need.XKHO2, need.XZHO2, need.XLHO2, need.XUH2O], [esc.b.tough, esc.b.ranged, esc.b.move, esc.b.heal, 100].map(n => 30 * n));
    // Its compounds in the labs: it is the first out, then the striker.
    w.h.load('system.guardBoosts').labsReady = () => 'XGHO2';
    assert.notEqual(drain.spawnRequest(o, HOME).memory.attackRole, 'nodeGuard');
    w.h.load('system.guardBoosts').labsReady = () => null;
    const out = w.spawnAll();
    assert.deepEqual([out[0].memory.attackRole, out[0].memory.priority, out[0].memory.nodeRoom, out[0].body.length], ['nodeGuard', 'attackNodeGuard', name, size]);
    w.run(2);
    assert.deepEqual(plain(drain.wantedEscorts(o, o.strike.rooms)), []);
    assert.ok(drain.wanted(o, o.strike.rooms).concat(out.map(c => ({ name: c.memory.nodeRoom, r: c.memory.attackRole })).filter(x => x.r === 'nodeStriker')).some(x => x.name === name), 'and now its striker');
    assert.match(drain.describe(o), /guarded: 1 escorts out/);
    // Others there now: one made for those, not for the strongest seen before. Killed, the room is left alone, until others come.
    const kindNow = () => drain.escortFor(o, name).kind;
    post(ELITE);
    w.run(160);
    const pair = drain.wantedEscorts(o, o.strike.rooms);
    assert.deepEqual([pair.length, pair[0].n, pair[0].team === pair[1].team, drain.wanted(o, o.strike.rooms).some(x => x.name === name)], [2, 2, true, false]);
    const strong = kindNow();
    post(GUARD);
    w.run(160);
    assert.notEqual(kindNow(), strong);
    assert.equal(drain.escortFor(o, name).n, 1);
    o.strike.rooms[name].kind = kindNow();
    out[0].ticksToLive = 300;
    drain.lost(o, 'x', name, true);
    assert.deepEqual([drain.wantedEscorts(o, o.strike.rooms).length, drain.wanted(o, o.strike.rooms, true).some(x => x.name === name)], [0, false]);
    post(ELITE);
    w.run(160);
    assert.equal(drain.wantedEscorts(o, o.strike.rooms).length, 2);
});
test('the escort is worked out for whoever is there: it wins played out, each of a team holds alone, nothing is spent on more than that', () => {
    const w = world(), { drain } = w;
    posting(w, AROUND[0]);
    const cost = d => d.n * (d.b.tough + d.b.ranged + d.b.move + d.b.heal), at = {};
    for (const [what, list, n] of [['one', [GUARD], 1], ['three', [GUARD, GUARD, GUARD], 1], ['heavy', [HEAVY], 1], ['elite', [ELITE], 2], ['elite and one', [ELITE, GUARD], 2], ['two elite', [ELITE, ELITE], 3]]) {
        const lot = list.map(b => b.map(([type, k, boost]) => [type, boost || 0, k])), d = at[what] = drain.design(lot, 12900);
        assert.ok(d, what);
        assert.equal(d.n, n, what + ': ' + d.kind);
        assert.equal(d.b.tough + d.b.ranged + d.b.heal, 4 * d.b.move, what + ': full speed');
        const r = drain.against(d.n, d.b, lot);
        assert.ok(r.verdict === 'win' && r.left >= 0.6, what);
        if (n > 1) assert.notEqual(drain.against(1, d.b, lot).verdict, 'lose', what + ': one alone');
    }
    assert.ok(cost(at.one) < cost(at.elite) && cost(at.elite) < cost(at['two elite']));
    // What the home can't spawn is no answer.
    assert.equal(drain.design([ELITE.map(([type, k, boost]) => [type, boost, k])], 2000), undefined);
});
test('a team spawns one after the other, waits at home for the last to be boosted, and is replaced by the missing one only', () => {
    const w = world(), { g, drain, o } = w, name = AROUND[0], post = posting(w, name);
    post();
    w.run(20);
    post(ELITE);
    w.run(160);
    w.h.load('system.guardBoosts').labsReady = () => null;
    const both = w.spawnAll();
    w.run(3);
    const out = both.concat(w.spawnAll()).filter(c => c.memory.attackRole === 'nodeGuard');
    assert.deepEqual([out.length, out[0].memory.of, out[0].memory.team === out[1].memory.team, out[0].memory.kind], [2, 2, true, drain.escortFor(o, name).kind]);
    w.run(2);
    assert.ok(drain.escorted(o, name));
    // At home, one not boosted yet: the other parks.
    const guard = w.h.load('creep.nodeGuard'), combat = w.h.load('combat.tactics'), parked = [];
    w.h.load('creep.attackQuad').attackBoost = c => !c.memory.guardBoostDone;
    combat.parkAtHome = c => parked.push(c.name);
    for (const c of out) { c.hits = c.hitsMax = 4000; c.getActiveBodyparts = () => 0; c.heal = () => 0; }
    out[0].memory.guardBoostDone = true;
    guard.run(out[0]);
    assert.deepEqual([parked, out[0].did], [[out[0].name], []]);
    out[1].memory.guardBoostDone = true;
    g.Game.time++;
    for (const c of out) guard.run(c);
    const [lead, second] = out.slice().sort((x, y) => (x.name < y.name ? -1 : 1));
    assert.deepEqual([lead.did, parked.length], [[['go', name]], 1], 'the first by name leads');
    lead.pos = new w.Pos(25, 24, HOME);
    g.Game.time++;
    guard.run(second);
    assert.deepEqual(second.did, [['go', HOME]], 'the other after it');
    // One gone: one more, in the same team.
    delete g.Game.creeps[out[1].name];
    w.run(3);
    const next = drain.wantedEscorts(o, o.strike.rooms);
    assert.deepEqual([next.length, next[0].team], [1, out[0].memory.team]);
});
test('guards nothing of ours beats: nobody goes to that room, and no strike starts on an active node there; seen no more for 3,000 ticks, it does', () => {
    const w = world(), { drain, o } = w, name = AROUND[0], post = posting(w, name);
    post(ELITE, ELITE, ELITE);
    o.strikeRetry = w.g.Game.time + 150;
    w.run(200);
    assert.equal(o.strike, undefined);
    assert.equal(drain.held(o), name + ': no escort of ours beats his guards there');
    delete o.strikeRetry;
    // Once under way: nobody to that room, the others as ever.
    o.strike = { since: w.g.Game.time, lost: [], rooms: Object.fromEntries(AROUND.map(n => [n, { back: 0, on: 1, up: 1 }])) };
    w.run(2);
    assert.deepEqual([plain(drain.wantedEscorts(o, o.strike.rooms)), plain(drain.wanted(o, o.strike.rooms, true)).map(x => x.name).sort()], [[], AROUND.slice(1).sort()]);
    delete o.strike;
    post();
    for (let i = 0; i < 31; i++) { w.g.Game.time += 99; w.run(); }
    w.run(6);
    assert.ok(o.strike);
});
test('no strike while the compounds for an escort are short; the observer looks at a guarded room sooner', () => {
    const w = world(), { g, drain, o } = w, name = AROUND[0], post = posting(w, name);
    post(GUARD);
    o.strikeRetry = g.Game.time + 150;
    g.Game.rooms[HOME].storage.store.XLHO2 = 50;
    w.run(200);
    assert.equal(drain.held(o), 'short of XLHO2 for the escorts');
    g.Game.rooms[HOME].storage.store.XLHO2 = 5000;
    w.run();
    assert.ok(o.strike);
    delete g.Game.rooms[name];
    g.Game.time += 250;
    for (const n of AROUND.slice(1)) o.nodes[n].t = g.Game.time;
    assert.equal(drain.observeRequest(HOME), name);
    // The guard out of the room at the last look: still sooner, until he is forgotten.
    o.nodes[name].g = 0; o.nodes[name].f = {};
    assert.equal(drain.observeRequest(HOME), name);
    delete o.nodes[name].p;
    assert.equal(drain.observeRequest(HOME), undefined);
});

test('while held, creeps killed in one room leave that one alone; the other three go on. Given up with all four down: taken up again, whatever the verdict', () => {
    const [bad, ...good] = AROUND;
    const s = siege({ ticks: 9000, kill: (i, c) => i > 3000 && c.room.name === bad });
    assert.ok(!s.ended || s.ended > 7000, 'three rooms held on: ended ' + s.ended);
    assert.ok(s.killed[bad] >= 2 && s.killed[bad] <= 2 * Math.ceil(6000 / 1500) + 1, 'sent there: ' + s.killed[bad]);
    assert.ok(good.every(n => s.grown[n] < 400000), 'the others kept down: ' + JSON.stringify(s.grown));
    // As E23N51 stood: given up before this rule, his walls coming down since.
    const w = world(), { o, g } = w;
    w.run(6);
    for (const n of AROUND) { delete w.standing[n]; w.drain.down(o, n); }
    w.run();
    assert.equal(o.strikes, 1);
    delete o.strike;
    o.strikeRetry = g.Game.time + 5000;
    o.progress.verdict = 'breaking';
    w.run(2);
    assert.ok(o.strike && o.strike.held, 'taken up at once');
    // Given up by it: after a while. Not with a node active again.
    const stop = () => { delete o.strike; o.strikeRetry = g.Game.time + 5000; o.strikeOff = g.Game.time; };
    stop();
    w.run(1400);
    assert.equal(o.strike, undefined);
    w.run(150);
    assert.ok(o.strike);
    stop();
    o.strikeOff = 0;
    o.nodes[bad].back = g.Game.time - 5000;
    o.nodes[bad].t = g.Game.time + 1e6;
    w.run(2);
    assert.equal(o.strike, undefined);
});
test('a node by a keeper lair is out of reach: no strike', () => {
    const w = world(), name = AROUND[1], room = w.g.Game.rooms[name], find = room.find;
    const lair = { structureType: 'STRUCTURE_KEEPER_LAIR', pos: new w.Pos(33, 30, name) };
    room.find = (type, o) => (type === 'FIND_STRUCTURES' ? find(type, o).concat([lair].filter((o && o.filter) || (() => true))) : find(type, o));
    w.run(20);
    assert.equal(w.o.strike, undefined);
    assert.equal(w.drain.held(w.o), name + ': keepers by its node');
});
test('no two functions of one name in a module (the later one silently takes over)', () => {
    const fs = require('node:fs'), path = require('node:path'), root = path.join(__dirname, '..');
    for (const file of fs.readdirSync(root).filter(n => /^(system\.attack|creep\.(node|attack)|combat\.).*\.js$/.test(n))) {
        const names = [...fs.readFileSync(path.join(root, file), 'utf8').matchAll(/^function (\w+)/gm)].map(m => m[1]);
        assert.deepEqual(names.filter((n, i) => names.indexOf(n) !== i), [], file);
    }
});
