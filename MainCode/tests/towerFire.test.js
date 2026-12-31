const test = require('node:test');
const assert = require('node:assert/strict');
const { harness } = require('./harness');

// shardX W1N9: three towers at 16-17,7-9; one healer quad at 24-25,13-14 (two members with 18 XLHO2
// HEAL each, the others ranged), well away from the second quad; storage and terminal nearly empty.
function setup({ defenderAt = null, defenderHits = 4000, heal = 18 } = {}) {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    Object.assign(g, { TOWER_POWER_ATTACK: 600, TOWER_OPTIMAL_RANGE: 5, TOWER_FALLOFF_RANGE: 20, TOWER_FALLOFF: 0.75,
        HEAL_POWER: 12, RANGED_HEAL_POWER: 4, RANGED_ATTACK_POWER: 10, ATTACK_POWER: 30, RESOURCE_ENERGY: 'energy',
        BOOSTS: { heal: { XLHO2: { heal: 4, rangedHeal: 4 } }, tough: {}, ranged_attack: {} } });
    g.console = { log() {} };
    g.Game.notify = () => {};
    const range = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
    const pos = (x, y) => ({ x, y, roomName: 'W1N9',
        getRangeTo: o => range({ x, y }, o.pos || o), inRangeTo: (o, r) => range({ x, y }, o.pos || o) <= r,
        findInRange: (type, r, opts) => hostiles.filter(c => range({ x, y }, c.pos) <= r && (!opts || !opts.filter || opts.filter(c))),
        findClosestByRange: list => list[0] });
    const part = (type, boost) => ({ type, hits: 100, boost });
    const member = (id, x, y, heal) => ({ id, name: id, owner: { username: 'Harabi' }, pos: pos(x, y), hits: 5000, hitsMax: 5000,
        body: [].concat(Array(heal).fill(part('heal', 'XLHO2')), Array(25 - heal).fill(part('ranged_attack')), Array(25).fill(part('move'))) });
    const hostiles = [member('h1', 24, 13, heal), member('h2', 25, 13, heal), member('r1', 24, 14, 0), member('r2', 25, 14, 0)];
    const attacks = [], heals = [];
    const towers = [[16, 8], [17, 7], [17, 9]].map(([x, y], n) => ({ id: 't' + n, structureType: g.STRUCTURE_TOWER, pos: pos(x, y),
        energy: 864, energyCapacity: 1000, store: { energy: 864 }, isActive: () => true, effects: [],
        attack: t => attacks.push(['t' + n, t.id]), heal: t => heals.push(['t' + n, t.id]), repair() {} }));
    const mine = [];
    if (defenderAt) mine.push({ id: 'd', name: 'd', memory: { priority: 'defender' }, pos: pos(...defenderAt), hits: defenderHits, hitsMax: 4000,
        body: Array(20).fill(part('ranged_attack')) });
    const room = { name: 'W1N9', controller: { my: true, level: 7 }, storage: { store: { energy: 0 } }, terminal: { store: { energy: 900 } },
        find: (type, opts) => {
            let list = type === g.FIND_HOSTILE_CREEPS ? hostiles : type === g.FIND_STRUCTURES || type === g.FIND_MY_STRUCTURES ? towers : [];
            if (opts && typeof opts.filter === 'function') list = list.filter(opts.filter);
            return list;
        } };
    for (const t of towers) t.room = room;
    g.Game.rooms.W1N9 = room;
    g.Game.getObjectById = id => hostiles.find(c => c.id === id) || null;   // the towers share one pick a tick
    g.Memory.roomsUnderAttack = ['W1N9'];
    const tower = h.load('tower.Operate');
    const run = () => {
        h.load('runtime.cache').current().roomCreeps = { W1N9: mine };
        for (const t of towers) tower.run(t, 0, 0, null);
    };
    return { g, run, attacks, heals, mine, hostiles, towerModule: tower };
}

test('towers alone against a healer quad: hold fire (energy kept, the burst saved)', () => {
    const s = setup();
    s.g.Game.time = 100;
    s.run();
    assert.deepEqual(s.attacks, [], '1,728 healing on a member beats ~1,590 tower damage');
});

test('a defender in range: every tower fires on the same member with it, whatever the stores hold', () => {
    const s = setup({ defenderAt: [22, 12] });
    s.g.Game.time = 100;
    s.run();
    assert.equal(s.attacks.length, 3, 'all three towers (storage 0, terminal 900: no reserve gate)');
    assert.equal(new Set(s.attacks.map(a => a[1])).size, 1, 'one target');
});

test('mid-burst the towers keep firing over a scratched defender; one in real trouble is healed', () => {
    let s = setup({ defenderAt: [22, 12], defenderHits: 3000 });
    s.g.Game.time = 100;
    s.run();
    assert.equal(s.attacks.length, 3);
    assert.deepEqual(s.heals, []);
    s = setup({ defenderAt: [22, 12], defenderHits: 1000 });
    s.g.Game.time = 100;
    s.run();
    assert.ok(s.heals.length > 0, '25% hits: healed');
});

test('fire that should wear a quad down but does not stops after 3 ticks, whoever else moves about', () => {
    const s = setup({ defenderAt: [22, 12] });   // 1,728 healing, towers + defender ~1,790; and yet it stays full
    for (let t = 100; t <= 105; t++) { s.g.Game.time = t; s.hostiles[3].pos.y = 14 + t % 2; s.run(); }   // (one of them steps to and fro)
    assert.equal(s.attacks.length, 12, 'the test: three ticks and the one that ends it');
    s.attacks.length = 0;
    for (let t = 106; t < 116; t++) { s.g.Game.time = t; s.run(); }
    assert.deepEqual(s.attacks, [], 'nothing moved, nothing worn down: suspended');
});

test('fire goes on while the one shot at backs off, or falls to a new low; healed back up to where it was, it stops', () => {
    const s = setup({ defenderAt: [22, 12] });
    const fire = n => { s.attacks.length = 0; for (let i = 0; i < n; i++) { s.g.Game.time++; s.run(); } return s.attacks.length; };
    s.g.Game.time = 100;
    fire(3);
    const shot = s.hostiles.find(h => h.id === s.attacks[0][1]);
    shot.hits = 4500;
    assert.equal(fire(3), 9, 'a new low: the test starts again');
    shot.hits = 5000; fire(1);
    shot.hits = 4500;                      // no lower than before
    assert.ok(fire(6) <= 6, 'back up and down again is no effect');
    assert.equal(fire(20), 0, 'held');
});

test('fire that was to kill but does not is held too, and each time for longer; a kill within three ticks always goes', () => {
    const s = setup({ heal: 6 });           // 1,152 healing on a member against ~1,590: dead in ten ticks or so, were it all
    s.g.Game.time = 100;
    const shots = [];
    for (let i = 0; i < 400; i++) { s.g.Game.time++; const n = s.attacks.length; s.run(); if (s.attacks.length > n) shots.push(s.g.Game.time); }
    assert.ok(shots.length < 30, shots.length + ' ticks of fire in 400 on creeps healed to full every tick');
    const gaps = shots.map((t, i) => (i ? t - shots[i - 1] : 0)).filter(g => g > 5);
    assert.ok(gaps[1] > gaps[0], 'held longer the second time: ' + gaps);
    s.hostiles[2].hits = 900;
    s.g.Game.time++; s.attacks.length = 0; s.run();
    assert.equal(s.attacks.length, 3);
});

test('a hopper one volley kills is shot, border tile or not under attack; one it cannot kill is left alone', () => {
    const s = setup();
    s.g.Memory.roomsUnderAttack = [];
    const scout = { id: 'sc', name: 'sc', owner: { username: 'Harabi' }, hits: 100, hitsMax: 100,
        pos: Object.assign({}, s.hostiles[0].pos, { x: 10, y: 49, getRangeTo: o => Math.max(Math.abs((o.pos || o).x - 10), Math.abs((o.pos || o).y - 49)) }),
        body: [{ type: 'move', hits: 100 }] };
    s.hostiles.length = 0;
    s.hostiles.push(scout);
    s.g.Game.time = 200;
    s.run();
    assert.equal(s.attacks.length, 3, 'E32N45\'s 1-MOVE border hopper: all three towers');
    s.attacks.length = 0;
    scout.hits = scout.hitsMax = 5000;
    s.g.Game.time++;
    s.run();
    assert.deepEqual(s.attacks, [], 'a volley cannot kill it: no shots wasted');
});

test('tower repairs: as often as the budget pays for, scaled by how well the towers reach the target; far towers skip all but critical repairs', () => {
    const s = setup();
    const tower = s.g.Game.rooms.W1N9.find(s.g.FIND_MY_STRUCTURES)[0];
    const at = (x, y) => ({ x, y, roomName: 'W1N9' });
    const towerOp = s.towerModule;
    const near = { structureType: 'rampart', hits: 50000, hitsMax: 300000000, pos: at(18, 9) };     // 1-2 from the towers
    const far = { structureType: 'rampart', hits: 50000, hitsMax: 300000000, pos: at(40, 40) };     // 30+ away
    assert.equal(towerOp.worthRepair(tower, near), true);
    assert.equal(towerOp.worthRepair(tower, far), false, 'a quarter strength: repairers do it better');
    far.hits = 5000;
    assert.equal(towerOp.worthRepair(tower, far), true, 'critical: any tower');
    // Roads: towers are the only ones repairing them, so a far road is always worth it.
    const farRoad = { structureType: 'road', hits: 4000, hitsMax: 5000, pos: at(40, 40) };
    assert.equal(towerOp.repairEfficiency(tower, farRoad) < 0.5, true);
    assert.equal(towerOp.worthRepair(tower, farRoad), true, 'distant roads are never left to decay');
    // 20 a tick to spare, the target beside the three towers: 3 x 10 / (20 x 0.5 x 1) = every 3 ticks.
    s.g.Memory.energyFlow = { W1N9: { n: 40, in: 30, up: 10, bu: 0, re: 10, sp: 0, nb: 0, bank: 50000 } };
    s.g.Game.rooms.W1N9.controller.level = 7;
    s.g.Memory.repairTarget = { W1N9: 'nearR' };
    s.g.Game.getObjectById = id => (id === 'nearR' ? near : null);
    assert.equal(towerOp.budgetRepairDelay(s.g.Game.rooms.W1N9, null), 3);
    s.g.Game.getObjectById = id => (id === 'nearR' ? Object.assign({}, far, { hits: 50000 }) : null);
    assert.equal(towerOp.budgetRepairDelay(s.g.Game.rooms.W1N9, null), 250, 'no tower near enough: the slow pace');
});

test('a defender in range with damage parts shot off is healed back before the towers fire short of a kill', () => {
    const s = setup({ defenderAt: [22, 12], defenderHits: 3500 });
    Object.assign(s.g, { TOWER_POWER_HEAL: 400, RANGED_ATTACK: 'ranged_attack', ATTACK: 'attack' });
    for (let i = 0; i < 5; i++) s.mine[0].body[i] = { type: 'ranged_attack', hits: 0 };   // 500 hits: 5 parts down
    s.g.Game.time = 100;
    s.run();
    // ~385 a heal from range 6: two towers cover the 500 missing; the third, nothing left to mend, fires.
    assert.deepEqual(s.heals.map(x => x[1]), ['d', 'd']);
    assert.equal(s.attacks.length, 1);
});

test('a kill this volley still comes before mending', () => {
    const s = setup({ defenderAt: [22, 12], defenderHits: 3500, heal: 0 });
    Object.assign(s.g, { TOWER_POWER_HEAL: 400, RANGED_ATTACK: 'ranged_attack', ATTACK: 'attack' });
    for (let i = 0; i < 5; i++) s.mine[0].body[i] = { type: 'ranged_attack', hits: 0 };
    for (const h of s.hostiles) h.hits = 300;
    s.g.Game.time = 100;
    s.run();
    assert.equal(s.attacks.length, 3);
    assert.deepEqual(s.heals, []);
});

test('an intact defender is not mended: the towers fire with it as before', () => {
    const s = setup({ defenderAt: [22, 12], defenderHits: 3900 });
    Object.assign(s.g, { TOWER_POWER_HEAL: 400, RANGED_ATTACK: 'ranged_attack', ATTACK: 'attack' });
    s.g.Game.time = 100;
    s.run();
    assert.deepEqual(s.heals, []);
    assert.equal(s.attacks.length, 3);
});

test('killNow counts boosted TOUGH as a layer: a member down to its last TOUGH part is a kill the flat 0.3 missed', () => {
    const h = require('./harness').harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    g.RESOURCE_ENERGY = 'energy';
    g.BOOSTS = { heal: {}, tough: { XGHO2: { damage: 0.3 } } };
    const pos = (x, y) => ({ x, y, roomName: 'R', getRangeTo: o => Math.max(Math.abs((o.pos || o).x - x), Math.abs((o.pos || o).y - y)) });
    const towers = [0, 1, 2].map(n => ({ id: 't' + n, structureType: g.STRUCTURE_TOWER, pos: pos(20 + n, 20), store: { energy: 1000 } }));
    // 1,800 from three towers at range 5; 1,200 hits left, one TOUGH part (100) in front of it.
    const target = { id: 'x', hits: 1200, pos: pos(25, 20), owner: { username: 'Harabi' },
        body: [].concat(Array(37).fill({ type: g.TOUGH, hits: 0, boost: 'XGHO2' }), [{ type: g.TOUGH, hits: 100, boost: 'XGHO2' }],
            Array(11).fill({ type: g.MOVE, hits: 100 }), [{ type: g.MOVE, hits: 0 }]) };
    const room = { name: 'R', find: (type, opts) => {
        let list = type === g.FIND_MY_STRUCTURES ? towers : type === g.FIND_HOSTILE_CREEPS ? [target] : [];
        const f = opts && opts.filter;
        if (f && typeof f !== 'function') list = list.filter(o => Object.entries(f).every(([k, v]) => o[k] === v));
        return list;
    } };
    const tower = h.load('tower.Operate');
    // Layer: 100 + (1,800 - 333) = 1,567 >= 1,200. The flat 0.3 made it 540.
    assert.equal(tower.killNow(target, room), true);
});

test('in safe mode the attackers cannot heal: towers fire on them (every hit sticks)', () => {
    const s = setup();
    s.g.Game.rooms.W1N9.controller.safeMode = 5000;
    s.g.Game.time = 100;
    s.run();
    assert.equal(s.attacks.length, 3, JSON.stringify(s.attacks));
});

test('in safe mode a quad by the exit is no drain bait, and a border creep counts no healing for the volley', () => {
    const s = setup();
    for (const c of s.hostiles) { c.pos.y -= 12; c.getActiveBodyparts = t => c.body.filter(p => p.type === t && p.hits > 0).length; }   // rows 1-2: within 2 of the north exit
    s.g.Game.time = 100;
    s.run();
    assert.equal(s.attacks.length, 0, 'not in safe mode: drain bait, energy kept');
    s.g.Game.rooms.W1N9.controller.safeMode = 5000;
    s.g.Game.time = 101;
    s.attacks.length = 0;
    s.run();
    assert.equal(s.attacks.length, 3, 'safe mode: they cannot heal, every hit sticks');
    const weak = s.hostiles[2];
    weak.hits = 1000;
    assert.equal(s.towerModule.killNow(weak, s.g.Game.rooms.W1N9), true, 'no healing in safe mode: ~1,500 kills 1,000');
});

test('in safe mode the Harabi burst-or-hold order stands aside', () => {
    const h = require('./harness').harness();
    const harabi = h.load('combat.harabi');
    assert.equal(harabi.towerOrder({ name: 'R', controller: { my: true, safeMode: 100 } }), null);
});

// Season E21S28, 2026-12-30: three towers 21-23 tiles off (450 a tick together) and one NPC invader killing the miners at the source.
function invaded({ at = [38, 30], body = null, others = 0 } = {}) {
    const s = setup({ heal: others ? 18 : 0 });
    const parts = (type, n) => Array.from({ length: n }, () => ({ type, hits: 100 }));
    const [x, y] = at, range = o => Math.max(Math.abs((o.pos || o).x - x), Math.abs((o.pos || o).y - y));
    const invader = { id: 'inv', name: 'invader_E21S28_324', owner: { username: 'Invader' }, hits: 5000, hitsMax: 5000,
        pos: Object.assign({}, s.hostiles[0].pos, { x, y, getRangeTo: range, inRangeTo: (o, r) => range(o) <= r,
            findInRange: (type, r, o) => s.hostiles.filter(c => range(c) <= r && (!o || !o.filter || o.filter(c))) }),
        body: body ? body(parts) : [].concat(parts('tough', 16), parts('move', 25), parts('ranged_attack', 3), parts('work', 4), parts('attack', 2)) };
    s.hostiles.splice(0, others ? 0 : 4, invader);
    s.g.Game.time = 300;
    return Object.assign(s, { invader });
}

test('an NPC invader is shot however long the kill takes, every tick', () => {
    const s = invaded();
    for (let i = 0; i < 30; i++) { s.g.Game.time++; s.run(); }
    assert.equal(s.attacks.length, 90, 'all three towers, thirty ticks, never suspended');
    assert.ok(s.attacks.every(a => a[1] === 'inv'));
});

test('a player creep with no healing is shot however long the kill takes, as it falls', () => {
    const s = invaded();
    s.invader.owner.username = 'Harabi';
    assert.ok(s.towerModule.killTicks(s.invader, 450, 0) > 10);
    for (let i = 0; i < 20; i++) { s.g.Game.time++; s.run(); s.invader.hits -= 60; }   // (slowly: a little under what each volley should take off)
    assert.ok(s.attacks.length >= 12, 's.attacks ' + s.attacks.length);
});

// shardX W1N9, 2026-12-30: a lone T3 ranger with its own healing at 33,5, the defenders five tiles off.
test('a lone boosted creep: held for while it heals more than the towers do, shot once a defender in range tips it', () => {
    const lone = defenderAt => {
        const s = invaded({ at: [33, 5], body: p => [].concat(p('tough', 7), p('ranged_attack', 28), p('heal', 5), p('move', 10)) });
        s.g.BOOSTS.tough = { XGHO2: { damage: 0.3 } };
        s.invader.owner.username = 'Atanner';
        for (const p of s.invader.body) if (p.type === 'tough') p.boost = 'XGHO2'; else if (p.type === 'heal') p.boost = 'XLHO2';
        if (defenderAt) s.mine.push({ id: 'd', name: 'd', memory: { priority: 'defender' }, hits: 4000, hitsMax: 4000, body: Array(20).fill({ type: 'ranged_attack', hits: 100 }),
            pos: Object.assign({}, s.invader.pos, { x: defenderAt[0], y: defenderAt[1],
                getRangeTo: o => Math.max(Math.abs((o.pos || o).x - defenderAt[0]), Math.abs((o.pos || o).y - defenderAt[1])) }) });
        s.run();
        return s.attacks.length;
    };
    assert.equal(lone(null), 0, '780 from the towers is 234 through its TOUGH: under the 240 it heals');
    assert.equal(lone([28, 10]), 0, 'a defender out of range adds nothing');
    assert.equal(lone([30, 5]), 3, 'with its 200 it is 294');
});

test('a melee defender beside the target counts, one two tiles off does not', () => {
    for (const [x, shots] of [[32, 3], [31, 0]]) {
        const s = invaded({ at: [33, 5], body: p => [].concat(p('heal', 25), p('move', 25)) });
        for (const p of s.invader.body.slice(0, 25)) p.boost = 'XLHO2';      // 1,200 a tick
        s.invader.owner.username = 'Atanner';
        s.mine.push({ id: 'd', name: 'd', memory: { priority: 'defender' }, hits: 4000, hitsMax: 4000, body: Array(20).fill({ type: 'attack', hits: 100 }),
            pos: Object.assign({}, s.invader.pos, { x, y: 5, getRangeTo: o => Math.max(Math.abs((o.pos || o).x - x), Math.abs((o.pos || o).y - 5)) }) });
        s.run();
        assert.equal(s.attacks.length, shots, 'at ' + x);
    }
});

test('an NPC invader on the border, by the exit, or healed past our damage is shot too', () => {
    for (const at of [[49, 30], [48, 30]]) {
        const s = invaded({ at });
        s.run();
        assert.equal(s.attacks.length, 3, 'at ' + at);
    }
    const s = invaded({ body: p => [].concat(p('heal', 25), p('ranged_attack', 1), p('move', 24)) });
    for (const p of s.invader.body) if (p.type === 'heal') p.boost = 'XLHO2';
    for (let i = 0; i < 10; i++) { s.g.Game.time++; s.run(); }
    assert.equal(s.attacks.length, 30);
});

test('an unarmed NPC healer in a room not under attack is shot', () => {
    const s = invaded({ body: p => [].concat(p('heal', 10), p('move', 10)) });
    s.g.Memory.roomsUnderAttack = [];
    s.run();
    assert.equal(s.attacks.length, 3);
});

test('an NPC invader is shot while the towers hold fire on a healer quad', () => {
    const s = invaded({ others: 4 });
    for (let i = 0; i < 10; i++) { s.g.Game.time++; s.run(); }
    assert.equal(s.attacks.length, 30);
    assert.ok(s.attacks.every(a => a[1] === 'inv'));
});

test('an operator boost on the towers counts for firing and for the one-volley kill', () => {
    const boost = s => {
        s.g.PWR_OPERATE_TOWER = 3; s.g.PWR_DISRUPT_TOWER = 15;
        s.g.POWER_INFO = { 3: { effect: [1.1, 1.2, 1.3, 1.4, 1.5] }, 15: { effect: [0.9, 0.8, 0.7, 0.6, 0.5] } };
        for (const t of s.g.Game.rooms.W1N9.find(s.g.FIND_MY_STRUCTURES)) t.effects = [{ effect: 3, power: 3, level: 3, ticksRemaining: 40 }];
    };
    let s = setup();
    s.g.Game.time = 100; boost(s); s.run();
    assert.equal(s.attacks.length, 3, 'the quad they hold for unboosted: ~2,060 against 1,728 healing');
    const lone = on => {
        const t = setup();
        const scout = t.hostiles[2];
        t.hostiles.length = 0; t.hostiles.push(scout);
        scout.hits = 1800;
        if (on) boost(t);
        return t.towerModule.killNow(scout, t.g.Game.rooms.W1N9);
    };
    assert.equal(lone(false), false);
    assert.equal(lone(true), true);
});

test('NPC invaders in a room not under attack: every tower, every tick, the one that dies soonest first', () => {
    const s = invaded();
    s.g.Memory.roomsUnderAttack = [];
    for (let i = 0; i < 20; i++) { s.g.Game.time++; s.run(); }
    assert.equal(s.attacks.length, 60);
    assert.ok(s.attacks.every(a => a[1] === 'inv'));
    // A squad: the first listed is out-healed by its boosted healer beside it; the one standing apart is not.
    const squad = invaded({ at: [38, 30], others: 4 });
    squad.g.Memory.roomsUnderAttack = [];
    for (const c of squad.hostiles) c.owner = { username: 'Invader' };
    squad.hostiles.push(squad.hostiles.shift());      // 'inv', alone, listed last
    squad.run();
    assert.deepEqual(squad.attacks.map(a => a[1]), ['inv', 'inv', 'inv']);
});
