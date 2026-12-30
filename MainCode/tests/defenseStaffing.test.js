const test = require('node:test');
const assert = require('node:assert/strict');
const { harness } = require('./harness');

// shardX W1N9: a 2x2 ranged quad, 40 XLHO2 HEAL parts (1,920 healing a tick on any member), three
// towers 7-8 tiles away.
function setup({ towersEnergy = 864, invader = false } = {}) {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    g.RESOURCE_ENERGY = 'energy';
    g.BOOSTS = { heal: { XLHO2: { heal: 4, rangedHeal: 4 } }, tough: {} };
    const pos = (x, y) => ({ x, y, roomName: 'W1N9', getRangeTo: o => Math.max(Math.abs((o.pos || o).x - x), Math.abs((o.pos || o).y - y)) });
    const member = (id, x, y, ranged, heal) => ({ id, owner: { username: invader ? 'Invader' : 'Harabi' }, pos: pos(x, y),
        body: [].concat(Array(ranged).fill({ type: g.RANGED_ATTACK, hits: 100 }), Array(25).fill({ type: g.MOVE, hits: 100 }),
            Array(heal).fill({ type: g.HEAL, hits: 100, boost: 'XLHO2' })) });
    const hostiles = [member('a', 24, 4, 23, 2), member('b', 24, 3, 23, 2), member('c', 25, 4, 7, 18), member('d', 25, 3, 7, 18)];
    const towers = [[16, 8], [17, 7], [17, 9]].map(([x, y], n) => ({ id: 't' + n, structureType: g.STRUCTURE_TOWER, pos: pos(x, y), store: { energy: towersEnergy } }));
    const room = { name: 'W1N9', controller: { my: true, level: 7 },
        find: (type, opts) => {
            let list = type === g.FIND_HOSTILE_CREEPS ? hostiles : type === g.FIND_MY_STRUCTURES ? towers : [];
            const f = opts && opts.filter;
            if (typeof f === 'function') list = list.filter(f);
            else if (f) list = list.filter(o => Object.entries(f).every(([k, v]) => o[k] === v));
            return list;
        } };
    g.Game.rooms.W1N9 = room;
    return { h, g, room, staffing: h.load('defense.staffing') };
}

test('W1N9: enough defenders to beat a 1,920-heal quad with the towers, not 2', () => {
    const { room, staffing } = setup();
    // 1,920 x 1.3 = 2,496 to deal; towers at 7-8 tiles ~1,590; a 20-ranged defender 200: 5.
    assert.equal(staffing.needed(room, 200), 5);
    assert.equal(staffing.needed(room, 320), 3, 'bigger defenders, fewer of them');
});

test('towers out of energy leave it all to defenders, capped at 8; nothing hostile, none', () => {
    let { room, staffing } = setup({ towersEnergy: 0 });
    assert.equal(staffing.needed(room, 200), 8);
    ({ room, staffing } = setup());
    room.find = () => [];
    assert.equal(staffing.needed(room, 200), 0);
});

test('tower damage falls off from 600 at 5 tiles to 150 at 20', () => {
    const { staffing } = setup();
    assert.equal(staffing.towerDamage(3), 600);
    assert.equal(staffing.towerDamage(20), 150);
    assert.equal(staffing.towerDamage(8), 510);
});

test('RCL5+ defenders move at full speed unboosted: a MOVE for every RANGED_ATTACK (W1N9: 20 ranged, 5 move crawled)', () => {
    const { h } = setup();
    const s5 = h.load('spawn.BuildCreeps5');
    for (const cap of [800, 3300, 5600, 12900]) {
        const body = s5.buildOptimalDefender(cap);
        const ranged = body.filter(p => p === 'ranged_attack').length, move = body.filter(p => p === 'move').length;
        assert.equal(ranged, move, cap + ': ' + ranged + ' ranged, ' + move + ' move');
        assert.ok(body.length <= 50 && ranged * 200 <= cap);
    }
    assert.equal(s5.buildOptimalDefender(12900).length, 50);
});

test('the MOVE-light defender (1 MOVE per 4 ranged) only with enough XZHO2 ready in a lab to boost its MOVE', () => {
    const { h, g } = setup();
    Object.assign(g, { LAB_BOOST_MINERAL: 30, LAB_BOOST_ENERGY: 20 });
    g.Memory.settings.boostDefenders = 'always';     // when to boost is defense.boostGate's (boostGate.test.js)
    const s5 = h.load('spawn.BuildCreeps5');
    const lab = { id: 'lab', structureType: g.STRUCTURE_LAB, mineralType: 'RESOURCE_CATALYZED_ZYNTHIUM_ALKALIDE', mineralAmount: 100, store: { energy: 2000 } };
    const room = { name: 'W1N9', find: type => (type === g.FIND_MY_STRUCTURES ? [lab] : []) };
    const moves = b => b.filter(p => p === 'move').length;
    let body = s5.buildOptimalDefender(5600, room);
    assert.equal(moves(body) * 2, body.length, '100 XZHO2 cannot boost 8 MOVE: pairs');
    lab.mineralAmount = 3000;
    g.Game.time++;
    body = s5.buildOptimalDefender(5600, room);
    assert.deepEqual([moves(body), body.length - moves(body)], [8, 32], 'boostable: 8 MOVE carry 32 ranged');
    // Before the attack proves serious (defense.boostGate closed): pairs, whatever the lab holds.
    delete g.Memory.settings.boostDefenders;
    g.Game.time++;
    body = s5.buildOptimalDefender(5600, room);
    assert.equal(moves(body) * 2, body.length, 'gate closed: pairs');
});

// shardX E23N31: whole bodies boosted against any boosted attacker, though it ran when outgunned.
test('ranged boosts: none while defenders and towers already beat the healing; just enough parts when they do not', () => {
    const { g, room, staffing, h } = setup();
    g.Memory.settings.boostDefenders = 'always';     // when to boost is defense.boostGate's (boostGate.test.js)
    g.BOOSTS.ranged_attack = { XKHO2: { rangedAttack: 4 } };
    g.BOOSTS[g.RANGED_ATTACK] = { XKHO2: { rangedAttack: 4 } };
    g.RESOURCE_CATALYZED_KEANIUM_ALKALIDE = 'XKHO2';
    const defender = (id, ranged, boosted = 0) => ({ id, my: true, memory: { priority: 'defender' },
        body: [].concat(Array(boosted).fill({ type: g.RANGED_ATTACK, hits: 100, boost: 'XKHO2' }), Array(ranged - boosted).fill({ type: g.RANGED_ATTACK, hits: 100 })) });
    const find = room.find;
    let ours = [];
    room.find = (type, opts) => (type === g.FIND_MY_CREEPS ? ours : find(type, opts));
    const short = () => { g.Game.time++; return staffing.boostShortfall(room); };
    ours = [];
    const none = short();
    assert.ok(none > 0, 'no defenders: the quad out-heals the towers');
    // Easiest target heals about 1,920 x 1.3 = 2,496; three towers do some of it.
    ours = Array.from({ length: 12 }, (_, n) => defender('d' + n, 25));   // 3,000 unboosted
    assert.equal(short(), 0, 'already out-damaging: no boost');
    ours = [defender('da', 25), defender('db', 25)];                        // 500
    const parts = short();
    assert.ok(parts > 0 && parts < 50, 'some of their 50 parts, not all: ' + parts);
    ours = [defender('da', 25, parts > 25 ? 25 : parts), defender('db', 25, Math.max(0, parts - 25))];
    assert.equal(short(), 0, 'once those parts are boosted: no more');
});

test('the ring standing with roads on its swamp tiles: defenders built for roads, 2 ranged a MOVE', () => {
    const { h } = setup();
    const s5 = h.load('spawn.BuildCreeps5');
    const room = { name: 'R', controller: { my: true, level: 8 }, find: () => [] };
    let ready = true;
    s5.ringRoadsReady = () => ready;
    const count = b => [b.filter(p => p === 'ranged_attack').length, b.filter(p => p === 'move').length];
    assert.deepEqual(count(s5.buildOptimalDefender(12900, room)), [33, 17], 'RCL8: 50 parts, full speed on roads');
    assert.deepEqual(count(s5.buildOptimalDefender(5600, room)), [32, 16], 'RCL7: 5,600 energy');
    ready = false;
    assert.deepEqual(count(s5.buildOptimalDefender(12900, room)), [25, 25], 'no ring roads: full speed anywhere');
});

test('ring roads are ready only when the ring holds, every swamp tile on it has its road, and 90% of its plain ones', () => {
    const { h, g } = setup();
    const s5 = h.load('spawn.BuildCreeps5');
    const builder = h.load('base.builder');
    const road = (x, y) => ({ structureType: g.STRUCTURE_ROAD, pos: { x, y } });
    const structures = [road(10, 10)];
    const room = { name: 'R', controller: { my: true, level: 8 }, find: type => (type === g.FIND_STRUCTURES ? structures : []) };
    builder.planOf = () => ({});
    let holds = true;
    builder.ringHolds = () => holds;
    builder.ringSwampRoads = () => [10 * 50 + 10, 11 * 50 + 10];
    // Two swamp tiles, ten plain ones on y=20 (x 0-9), one of them under an old extension.
    builder.ringRoads = () => [10 * 50 + 10, 11 * 50 + 10].concat(Array.from({ length: 10 }, (_, x) => x * 50 + 20));
    structures.push({ structureType: g.STRUCTURE_EXTENSION, pos: { x: 9, y: 20 } });
    for (let x = 0; x < 9; x++) structures.push(road(x, 20));
    const ready = () => { g.Game.time++; return s5.ringRoadsReady(room); };
    assert.equal(ready(), false, 'a swamp tile without its road');
    structures.push(road(11, 10));
    assert.equal(ready(), true, 'all 9 plain tiles a road can go on');
    structures.splice(structures.findIndex(s => s.pos.x === 0 && s.pos.y === 20), 1);
    assert.equal(ready(), false, '8 of 9 plain: under 90%, half speed on too much of it');
    structures.push(road(0, 20));
    holds = false;
    assert.equal(ready(), false, 'the ring not standing');
});

test('ringRoads: every ring tile a road can go on (no terrain wall, nothing planned there); the swamp ones a subset', () => {
    const { h, g } = setup();
    const builder = h.load('base.builder');
    g.TERRAIN_MASK_SWAMP = 2;
    g.Game.map.getRoomTerrain = () => ({ get: (x, y) => (x === 3 ? 1 : x === 4 ? 2 : 0) });
    const room = { name: 'R', controller: { my: true, level: 6 } };
    const plan = { structures: { [g.STRUCTURE_EXTENSION]: [5 * 50 + 10], [g.STRUCTURE_CONTAINER]: [6 * 50 + 10] } };
    const ring = { r: [2 * 50 + 10, 3 * 50 + 10, 4 * 50 + 10, 5 * 50 + 10, 6 * 50 + 10], d: [] };
    assert.deepEqual([...builder.ringRoads(room, plan, ring)], [2 * 50 + 10, 4 * 50 + 10, 6 * 50 + 10], 'not the wall, not the extension; a container is fine');
    assert.deepEqual([...builder.ringSwampRoads(room, plan, ring)], [4 * 50 + 10]);
    room.controller.level = 5;
    assert.equal(builder.ringRoads(room, plan, ring).length, 0, 'below the ring level');
});

// Boosted TOUGH as the engine applies it: front to back, each part soaking hits / ratio, the rest in full.
function toughMember(g, toughHits = 100) {
    g.BOOSTS.tough = { XGHO2: { damage: 0.3 } };
    return { id: 'm', hits: 5000, body: [].concat(
        Array(10).fill(null).map((_, i) => ({ type: g.TOUGH, hits: i === 9 ? toughHits : 100, boost: 'XGHO2' })),
        Array(40).fill({ type: g.RANGED_ATTACK, hits: 100 })) };
}

test('T3 TOUGH is a layer: 10 parts soak 3,333 raw at 0.3, everything past it lands in full', () => {
    const { g, staffing } = setup();
    const m = toughMember(g);
    assert.equal(staffing.effectiveDamage(m, 1000), 300, 'inside the layer: 30%');
    assert.equal(staffing.effectiveDamage(m, 3333), 1000);
    assert.equal(staffing.effectiveDamage(m, 5333), 3000, 'the layer (1,000) and 2,000 past it');
    assert.equal(staffing.effectiveDamage({ body: [{ type: g.RANGED_ATTACK, hits: 100 }] }, 800), 800, 'no TOUGH: all of it');
    assert.equal(staffing.effectiveDamage({}, 800), 800, 'no body (power creep): all of it');
});

test('a broken layer soaks only what is left of it (healing refills the front last)', () => {
    const { g, staffing } = setup();
    const m = toughMember(g);
    m.body = m.body.map((p, i) => (i < 9 ? Object.assign({}, p, { hits: 0 }) : p));   // one TOUGH left at 100
    assert.equal(staffing.effectiveDamage(m, 2000), 1767, 'the last part soaks 333 raw (100 of it lands), the rest 1,667 in full');
});

test('rawNeeded inverts it: healing + 2,333 per 10 T3 TOUGH, not healing / 0.3', () => {
    const { g, staffing } = setup();
    const m = toughMember(g);
    assert.equal(Math.round(staffing.rawNeeded(m, 1536)), 3869);
    assert.equal(Math.round(staffing.rawNeeded(m, 600)), 2000, 'inside the layer');
    for (const raw of [500, 3000, 4000, 9000]) assert.ok(Math.abs(staffing.effectiveDamage(m, staffing.rawNeeded(m, staffing.effectiveDamage(m, raw))) - staffing.effectiveDamage(m, raw)) <= 1);
    assert.equal(staffing.rawNeeded({ body: [{ type: g.MOVE, hits: 100 }] }, 700), 700);
});

test('staffing against a T3-TOUGH member counts the layer once, not healing / 0.3', () => {
    const { g, room, staffing } = setup({ towersEnergy: 0 });
    g.BOOSTS.tough = { XGHO2: { damage: 0.3 } };
    const lone = { id: 'x', owner: { username: 'Harabi' }, pos: { x: 24, y: 4, roomName: 'W1N9', getRangeTo: () => 0 },
        body: [].concat(Array(10).fill({ type: g.TOUGH, hits: 100, boost: 'XGHO2' }), Array(30).fill({ type: g.RANGED_ATTACK, hits: 100 }),
            Array(10).fill({ type: g.HEAL, hits: 100, boost: 'XLHO2' })) };
    const find = room.find;
    room.find = (type, opts) => (type === g.FIND_HOSTILE_CREEPS ? [lone] : find(type, opts));
    g.Game.time++;
    // 480 healing x 1.3 = 624 through 1,000 of TOUGH: 2,080 raw, 7 defenders of 320 (it was 624 / 0.3 = 2,080 too: inside the layer).
    assert.equal(staffing.needed(room, 320), 7);
    lone.body = lone.body.concat([]);
    for (let i = 0; i < 10; i++) lone.body[40 + i] = { type: g.HEAL, hits: 100, boost: 'XLHO2' };
    // Twice the healing: 1,248 effective = the whole layer (3,333 raw) + 248 past it = 3,581; healing / 0.3 said 4,160.
    room.find = (type, opts) => (type === g.FIND_HOSTILE_CREEPS ? [lone, Object.assign({}, lone, { id: 'y', pos: lone.pos })] : find(type, opts));
    g.Game.time++;
    const n = staffing.needed(room, 320);
    assert.ok(n < Math.ceil(4160 * 1.3 / 320), 'fewer than the flat model: ' + n);
});

// An operator's OPERATE_TOWER (+10% to +50%) or an enemy's DISRUPT_TOWER on a tower counts in every estimate of its damage.
function powered(g, towers, effect, level) {
    g.PWR_OPERATE_TOWER = 3; g.PWR_DISRUPT_TOWER = 15;
    g.POWER_INFO = { 3: { effect: [1.1, 1.2, 1.3, 1.4, 1.5] }, 15: { effect: [0.9, 0.8, 0.7, 0.6, 0.5] } };
    for (const t of towers) t.effects = [{ effect, power: effect, level, ticksRemaining: 50 }];
}

test('tower boosts count: range first, then the effects, rounded down as the engine does it', () => {
    const { g, room, staffing } = setup();
    const tower = room.find(g.FIND_MY_STRUCTURES)[0], at = { x: 24, y: 8 };   // 8 tiles
    assert.equal(staffing.towerHit(tower, at), 510);
    powered(g, [tower], 3, 3);
    assert.equal(staffing.towerHit(tower, at), 663);
    powered(g, [tower], 15, 5);
    assert.equal(staffing.towerHit(tower, at), 255);
    tower.effects = [{ effect: 99, level: 1 }];
    assert.equal(staffing.towerHit(tower, at), 510, 'other effects do nothing to it');
});

test('tower boosts count in how many defenders a room needs', () => {
    const plain = setup().staffing;
    const wants = (effect, level) => { const s = setup(); if (effect) powered(s.g, s.room.find(s.g.FIND_MY_STRUCTURES), effect, level); return s.staffing.needed(s.room, 200); };
    assert.ok(plain);
    assert.equal(wants(), 5);
    assert.ok(wants(3, 3) < 5, 'boosted towers do more of it');
    assert.ok(wants(15, 5) > 5, 'disrupted ones less');
});

test('no module works out tower damage without the effects', () => {
    const fs = require('fs'), path = require('path'), root = path.join(__dirname, '..');
    // towerDamage(range) is the plain figure: only the shared towerHit and the two that multiply by the tower's power use it.
    const allowed = ['defense.staffing.js', 'combat.siege.js', 'special.linkRaid.js'];
    for (const f of fs.readdirSync(root).filter(n => n.endsWith('.js') && !allowed.includes(n))) {
        const code = fs.readFileSync(path.join(root, f), 'utf8');
        assert.ok(!/towerDamage\(|TOWER_POWER_ATTACK/.test(code), f + ': use defense.staffing.towerHit');
    }
});
