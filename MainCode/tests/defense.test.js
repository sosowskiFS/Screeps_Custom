const test = require('node:test');
const assert = require('node:assert/strict');
const { harness, plain } = require('./harness');

function setup() {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    g.RESOURCE_ENERGY = 'energy';
    const structures = [];
    const room = { name: 'A', controller: { my: true, level: 8 }, find: type => type === g.FIND_STRUCTURES || type === g.FIND_MY_STRUCTURES ? structures : [] };
    g.Game.rooms.A = room;
    function pos(x, y) {
        return { x, y, roomName: 'A',
            getRangeTo: o => { const p = o.pos || o; return Math.max(Math.abs(p.x - x), Math.abs(p.y - y)); },
            inRangeTo(o, r) { return this.getRangeTo(o) <= r; },
            isNearTo(o) { return this.getRangeTo(o) <= 1; },
            findInRange: (type, r) => structures.filter(s => Math.max(Math.abs(s.pos.x - x), Math.abs(s.pos.y - y)) <= r),
            findClosestByRange: list => list[0], lookFor: () => [], getDirectionTo: () => 1 };
    }
    function hostile(x, y, parts = { work: 0, attack: 0 }, extra = {}) {
        return Object.assign({ id: 'h' + x + y, name: 'enemy', owner: { username: 'enemy' }, pos: pos(x, y), hits: 3000, hitsMax: 3000,
            body: [{ type: g.MOVE, hits: 100 }], getActiveBodyparts: type => parts[type] || 0 }, extra);
    }
    return { h, g, room, structures, pos, hostile, watch: h.load('defense.watch') };
}

test('a creep bouncing on the border is recognised as a drain', () => {
    const { g, room, hostile, watch } = setup();
    const bouncer = hostile(0, 20);
    for (let tick = 1; tick <= 6; tick++) {
        g.Game.time = tick;
        watch.update(room, tick % 2 ? [bouncer] : []); // in, out (healed), in, out...
    }
    g.Game.time = 7;
    watch.update(room, [bouncer]);
    assert.equal(watch.isDraining('A'), true);
});

test('pushing deeper, damaging structures, or leaving ends drain mode', () => {
    const deep = setup();
    for (let tick = 1; tick <= 7; tick += 2) { deep.g.Game.time = tick; deep.watch.update(deep.room, [deep.hostile(1, 20)]); }
    deep.g.Game.time = 9;
    deep.watch.update(deep.room, [deep.hostile(10, 20)]);
    assert.equal(deep.watch.isDraining('A'), false, 'a hostile 10 tiles in is a real attack');

    const siege = setup();
    siege.structures.push({ structureType: siege.g.STRUCTURE_WALL, pos: siege.pos(2, 20) });
    for (let tick = 1; tick <= 7; tick += 2) {
        siege.g.Game.time = tick;
        siege.watch.update(siege.room, [siege.hostile(1, 20, { work: 5 })]);
    }
    assert.equal(siege.watch.isDraining('A'), false, 'a dismantler at the edge is a siege, not a drain');

    const gone = setup();
    for (let tick = 1; tick <= 7; tick += 2) { gone.g.Game.time = tick; gone.watch.update(gone.room, [gone.hostile(0, 5)]); }
    assert.equal(gone.watch.isDraining('A'), true);
    gone.g.Game.time = 40;
    assert.equal(gone.watch.isDraining('A'), false, 'quiet for 20+ ticks');
});

test('rooms stay under attack across bounces and do not flip ramparts each time', () => {
    const { g, h, room, hostile, watch } = setup();
    const defense = h.load('system.defense');
    g.Memory.attackDuration = 0;
    const bouncer = hostile(0, 20, {}, { owner: { username: 'enemy' } });
    const directions = [];
    for (let tick = 1; tick <= 10; tick++) {
        g.Game.time = tick;
        const present = tick % 2 ? [bouncer] : [];
        watch.update(room, present);
        directions.push(defense.handleHostileDetection(room, present, []));
        assert.deepEqual(plain(g.Memory.roomsUnderAttack), ['A'], 'tick ' + tick);
    }
    assert.ok(directions.every(d => d === ''), 'no Open/Closed rampart flips during the bounce');
    assert.ok(g.Memory.attackDuration <= 2, 'drain does not count toward war mode once recognised');

    g.Game.time = 40;
    watch.update(room, []);
    assert.equal(defense.handleHostileDetection(room, [], []), 'Open', 'stands down after the quiet period');
    assert.deepEqual(plain(g.Memory.roomsUnderAttack), []);
});

test('boosted attackers are recognised as threats (old check always said no)', () => {
    const { h, hostile } = setup();
    const defense = h.load('system.defense');
    const boosted = hostile(10, 10, {}, { hitsMax: 5000, body: [{ type: 'attack', hits: 100, boost: 'XUH2O' }] });
    const plainCreep = hostile(10, 10, {}, { hitsMax: 5000, body: [{ type: 'attack', hits: 100 }] });
    assert.equal(defense.determineCreepThreat(boosted, 2), true);
    assert.equal(defense.determineCreepThreat(plainCreep, 2), false);
});

test('towers skip drain bait at the exit but shoot what they can kill or what is sieging', () => {
    const { h, g, structures, pos, hostile } = setup();
    const tower = h.load('tower.Operate');
    assert.equal(tower.isDrainBait(hostile(1, 20), 400), true, 'cannot kill 3000 hits before it steps out');
    assert.equal(tower.isDrainBait(hostile(1, 20, {}, { hits: 700 }), 400), false, 'dies within two ticks');
    assert.equal(tower.isDrainBait(hostile(8, 20), 400), false, 'too deep to escape quickly');
    structures.push({ structureType: g.STRUCTURE_WALL, pos: pos(2, 20) });
    assert.equal(tower.isDrainBait(hostile(1, 20, { work: 4 }), 400), false, 'dismantling a wall');
});

test('defenders claim the rampart nearest the target and path through exposed tiles only when they can take the hit', () => {
    const { h, g, room, structures, pos } = setup();
    g.Memory.roomsUnderAttack = ['A'];
    g.Memory.towerPickedTarget = {};
    g.STRUCTURE_RAMPART = 'rampart';
    const rampart = (x, y) => structures.push({ structureType: 'rampart', my: true, pos: pos(x, y) });
    rampart(10, 10); rampart(10, 11); rampart(20, 20);
    structures.push({ structureType: 'spawn', pos: pos(20, 20) }); // rampart over a spawn: not a post
    const enemy = { id: 'foe', name: 'enemy', owner: { username: 'enemy' }, pos: pos(8, 10), hits: 1000, hitsMax: 1000,
        body: [{ type: g.RANGED_ATTACK, hits: 100 }, { type: g.MOVE, hits: 100 }] };
    const mine = [];
    room.find = type => type === g.FIND_HOSTILE_CREEPS ? [enemy] : type === g.FIND_MY_CREEPS ? mine
        : (type === g.FIND_STRUCTURES || type === g.FIND_MY_STRUCTURES) ? structures : [];
    g.RoomPosition = function (x, y) { return pos(x, y); };
    let travel;
    const intents = [];
    const make = (id, x, y) => {
        const creep = { id, name: id, room, pos: pos(x, y), hits: 1000, hitsMax: 1000, memory: { priority: 'defender', homeRoom: 'A' },
            body: [{ type: g.RANGED_ATTACK, hits: 100 }, { type: g.MOVE, hits: 100 }],
            travelTo: (target, opts) => { travel = { x: target.x, y: target.y, opts }; },
            rangedAttack: t => intents.push(['rangedAttack', id, t.id]), rangedMassAttack: () => intents.push(['mass', id]),
            heal() {}, rangedHeal() {}, attack() {}, move() {}, say() {} };
        mine.push(creep);
        return creep;
    };
    const first = make('d1', 15, 15);
    const second = make('d2', 15, 16);
    const defender = h.load('creep.combat');

    defender.run(first);
    assert.deepEqual([travel.x, travel.y], [10, 10], 'closest post to the enemy');
    const newMatrix = () => { const m = { cells: {}, set: (x, y, v) => { m.cells[x + ',' + y] = v; }, get: (x, y) => m.cells[x + ',' + y] || 0 }; return m; };
    let matrix = newMatrix();
    travel.opts.roomCallback('A', matrix);
    assert.equal(matrix.cells['9,9'], 30, '1,000 hits take 2 ticks of 10 damage easily: crossed, at a cost');
    assert.equal(matrix.cells['10,10'], undefined, 'the rampart itself stays walkable');
    first.hits = 30;
    matrix = newMatrix();
    travel.opts.roomCallback('A', matrix);
    assert.equal(matrix.cells['9,9'], 255, 'a defender that cannot take it never steps into the enemy\'s reach');
    first.hits = 1000;

    defender.run(second);
    assert.deepEqual([travel.x, travel.y], [10, 11], 'second defender takes the next post, not the same one');
});

test('defenders are only requested for hostiles inside the room, never for an empty or border-only room', () => {
    const { g, room, hostile, watch } = setup();
    g.Game.time = 1;
    watch.update(room, [hostile(0, 20)]);
    assert.equal(watch.hasInnerHostile('A'), false, 'sitting on the exit');
    g.Game.time = 2;
    watch.update(room, []);
    assert.equal(watch.hasInnerHostile('A'), false, 'outside being healed');
    g.Game.time = 3;
    watch.update(room, [hostile(12, 20)]);
    assert.equal(watch.hasInnerHostile('A'), true, 'inside the room');
});

test('a quiet shardX decoy (no hostile, not under attack, nobody hurt) runs no defense pass and its towers do nothing', () => {
    const { harness } = require('./harness');
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    g.Game.shard.name = 'shardX';
    g.Memory.bait = { rooms: { D: { t: 'X' } } };
    g.Memory.whiteList = ['friend'];
    let hostiles = [], mine = [{ hits: 100, hitsMax: 100 }];
    const room = name => ({ name, find: type => (type === g.FIND_HOSTILE_CREEPS ? hostiles : type === g.FIND_MY_CREEPS ? mine : []) });
    const defense = h.load('system.defense');
    assert.equal(defense.quietDecoy(room('D')), true);
    assert.equal(defense.quietDecoy(room('MAIN')), false, 'a main room: always the full pass');
    hostiles = [{ owner: { username: 'friend' } }];
    assert.equal(defense.quietDecoy(room('D')), true, 'an ally passing');
    g.Game.time++;
    hostiles = [{ owner: { username: 'Harabi' } }];
    assert.equal(defense.quietDecoy(room('D')), false, 'a hostile');
    g.Game.time++;
    hostiles = [];
    mine = [{ hits: 50, hitsMax: 100 }];
    assert.equal(defense.quietDecoy(room('D')), false, 'our creep hurt: the towers heal it');
    g.Game.time++;
    mine = [];
    g.Memory.roomsUnderAttack = ['D'];
    assert.equal(defense.quietDecoy(room('D')), false, 'still listed: the pass takes it off');
});

// Season E21S28, 2026-12-30: an NPC invader put the room under attack, siege rules and all.
test('an NPC invader puts no room under attack; the ramparts by it close, and open once it is gone', () => {
    const { g, h, room, structures, pos, hostile, watch } = setup();
    const defense = h.load('system.defense');
    g.Memory.attackDuration = 0;
    const tower = { id: 't', structureType: g.STRUCTURE_TOWER, my: true, pos: pos(25, 25), room };
    const rampart = { id: 'ramp', structureType: g.STRUCTURE_RAMPART, my: true, isPublic: true, pos: pos(22, 20), setPublic(v) { this.isPublic = v; } };
    structures.push(tower, rampart);
    g.Game.getObjectById = id => structures.find(s => s.id === id) || null;
    const armed = { body: [{ type: g.ATTACK, hits: 100 }, { type: g.RANGED_ATTACK, hits: 100 }, { type: g.WORK, hits: 100 }] };
    const invader = hostile(20, 20, { attack: 1, work: 1 }, Object.assign({ owner: { username: 'Invader' } }, armed));
    const player = Object.assign(hostile(30, 30, { attack: 1 }, armed), { id: 'p' });
    const find = room.find;
    let here = [invader];
    room.find = (type, o) => (type === g.FIND_HOSTILE_CREEPS ? here.filter(c => !o || typeof o.filter !== 'function' || o.filter(c)) : find(type, o));
    const at = (t, list) => { g.Game.time = t; here = list; return defense.processTowerRoom(tower); };

    for (let t = 101; t <= 130; t++) {
        assert.deepEqual(plain(at(t, [invader]).hostiles.map(c => c.id)), [invader.id], 'the towers still get it');
        assert.deepEqual(plain(g.Memory.roomsUnderAttack), [], 'tick ' + t);
    }
    assert.deepEqual(plain(g.Memory.roomsPrepSalvager), []);
    assert.equal(rampart.isPublic, false, 'closed beside it');
    at(131, []);
    assert.equal(rampart.isPublic, true, 'open again');

    at(140, [invader, player]);
    assert.deepEqual(plain(g.Memory.roomsUnderAttack), ['A'], 'a player beside it is an attack');
    for (let t = 141; t <= 165; t++) at(t, [invader]);
    assert.deepEqual(plain(g.Memory.roomsUnderAttack), [], 'the player gone: over, the invader still there or not');
    assert.equal(defense.attacker(invader), false);
    assert.equal(defense.attacker(hostile(5, 5, {}, Object.assign({ owner: { username: 'Source Keeper' } }, armed))), false);
    assert.equal(watch.isQuiet('A'), true);
});
