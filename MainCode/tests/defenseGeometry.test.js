const test = require('node:test');
const assert = require('node:assert/strict');
const { harness, plain } = require('./harness');

// A square rampart ring on open plain, three towers and a spawn at its centre, a hostile group outside it.
// Boosts allowed (defense.boostGate) unless gate: false: these tests are about how many, not when.
function setup({ ring = [15, 15, 35, 35], towersAt = [[25, 24], [24, 25], [26, 25]], hostiles = [], defenders = [], stock = 0, gate = true } = {}) {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    if (gate) g.Memory.settings.boostDefenders = 'always';
    g.RESOURCE_ENERGY = 'energy';
    g.LAB_BOOST_MINERAL = 30;
    g.BOOSTS = { heal: { XLHO2: { heal: 4, rangedHeal: 4 } }, tough: { XGHO2: { damage: 0.3 } }, ranged_attack: {} };
    const pos = (x, y) => ({ x, y, roomName: 'R', getRangeTo: o => Math.max(Math.abs((o.pos || o).x - x), Math.abs((o.pos || o).y - y)) });
    const [x0, y0, x1, y1] = ring;
    const structures = [];
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
        if (x === x0 || x === x1 || y === y0 || y === y1) structures.push({ structureType: g.STRUCTURE_RAMPART, my: true, pos: pos(x, y) });
    }
    const towers = towersAt.map(([x, y], n) => ({ id: 't' + n, structureType: g.STRUCTURE_TOWER, my: true, pos: pos(x, y), store: { energy: 1000 } }));
    const spawn = { id: 's', structureType: g.STRUCTURE_SPAWN, my: true, pos: pos(25, 26) };
    structures.push(...towers, spawn);
    const creeps = hostiles.map(c => Object.assign({ owner: { username: 'Harabi' }, hits: 5000 }, c, { pos: pos(c.x, c.y) }));
    const room = { name: 'R', controller: { my: true, level: 7 }, storage: { store: { [g.RESOURCE_CATALYZED_KEANIUM_ALKALIDE]: stock } },
        getTerrain: () => ({ get: () => 0 }),
        find: type => type === g.FIND_STRUCTURES ? structures : type === g.FIND_MY_STRUCTURES ? towers.concat([spawn]) :
            type === g.FIND_HOSTILE_CREEPS ? creeps : type === g.FIND_MY_CREEPS ? defenders : [] };
    g.Game.rooms.R = room;
    return { h, g, room, pos, staffing: h.load('defense.staffing') };
}
const part = (type, n, boost) => Array.from({ length: n }, () => (boost ? { type, hits: 100, boost } : { type, hits: 100 }));
function members(g, at, { healerHeal = 20, rangerHeal = 5 } = {}) {
    // A ranger with its own healing and two boosted healers beside it: 2,160 healing on any of them.
    const [[rx, ry], [ax, ay], [bx, by]] = at;
    return [
        { id: 'r', x: rx, y: ry, body: [].concat(part(g.RANGED_ATTACK, 30), part(g.MOVE, 10), part(g.HEAL, rangerHeal, 'XLHO2')) },
        { id: 'h1', x: ax, y: ay, body: [].concat(part(g.MOVE, 10), part(g.HEAL, healerHeal, 'XLHO2')) },
        { id: 'h2', x: bx, y: by, body: [].concat(part(g.MOVE, 10), part(g.HEAL, healerHeal, 'XLHO2')) },
    ];
}
const ranger = (g, id, n, boosted = 0) => ({ id, my: true, memory: { priority: 'defender' },
    body: [].concat(part(g.RANGED_ATTACK, boosted, 'XKHO2'), part(g.RANGED_ATTACK, n - boosted), part(g.MOVE, Math.ceil(n / 2))) });

test('every spot it can step to beaten unboosted (a long straight wall): deny, defenders for its hardest spot, no boosts', () => {
    const { g } = setup();
    // One boosted healer, one unboosted: 960 + 240 + 240 healing on the ranger at most; the far towers 450.
    const quad = members(g, [[2, 24], [2, 25], [3, 25]], { rangerHeal: 10 });
    quad[2].body = [].concat(part(g.MOVE, 10), part(g.HEAL, 20));
    const { room, staffing } = setup({ ring: [5, 5, 44, 44], towersAt: [[24, 24], [25, 24], [26, 24]], hostiles: quad });
    const p = staffing.plan(room, 320);
    assert.equal(p.mode, 'deny');
    assert.ok(p.defenders >= 3 && p.defenders <= 7, 'what the hardest spot within reach needs: ' + p.defenders);
    assert.equal(p.parts, 0);
    assert.equal(staffing.needed(room, 320), p.defenders);
});

test('boosts only when they beat every spot in reach, and only the parts its hardest spot needs', () => {
    // West face of a 21x21 ring: within 10 tiles it can step to 12,14 by the north-west corner, which
    // 3 ramparts reach. 2,160 healing x 1.3 = 2,808; the towers there 1,080; 3 x 320 unboosted is not
    // enough there, 3 boosted is (26 parts of XKHO2). Spots 6+ ramparts reach need 6 unboosted.
    const { g } = setup();
    const s = setup({ stock: 3000, hostiles: members(g, [[12, 24], [11, 24], [12, 25]]) });
    const p = s.staffing.plan(s.room, 320);
    assert.deepEqual(plain(p), { mode: 'boost', defenders: 6, parts: 26, groups: 1 });
    // None out yet: sized for what the spawner last asked for.
    s.staffing.needed(s.room, 320);
    assert.equal(s.staffing.boostShortfall(s.room), 26);
});

test('the same quad before the attack proves serious (defense.boostGate closed): hold, no boosts', () => {
    const { g } = setup();
    const s = setup({ stock: 3000, gate: false, hostiles: members(g, [[12, 24], [11, 24], [12, 25]]) });
    s.g.Memory.roomsUnderAttack = ['R'];
    s.room.getEventLog = () => [];
    const p = s.staffing.plan(s.room, 320);
    assert.equal(p.mode, 'hold');
    assert.equal(p.parts, 0);
    s.staffing.needed(s.room, 320);
    assert.equal(s.staffing.boostShortfall(s.room), 0);
    // A long attack opens it: the boost plan as before.
    s.g.Memory.defenseWatch = { R: { first: s.g.Game.time - 1500, last: s.g.Game.time } };
    s.g.Game.time++;
    assert.equal(s.staffing.plan(s.room, 320).mode, 'boost');
    assert.equal(s.staffing.boostShortfall(s.room), 26);
});

test('not enough boost in stock to beat the corner spot: hold, no boosts, two defenders', () => {
    const { g } = setup();
    const s = setup({ stock: 300, hostiles: members(g, [[12, 24], [11, 24], [12, 25]]) });
    const p = s.staffing.plan(s.room, 320);
    assert.equal(p.mode, 'hold');
    assert.equal(p.parts, 0);
    assert.equal(p.defenders, s.staffing.HOLD_DEFENDERS, 'four would not beat it where it stands either (1,728 short)');
    assert.equal(s.staffing.needed(s.room, 320), 2);
    assert.equal(s.staffing.boostShortfall(s.room), 0);
});

test('Harabi-level healing by a corner it can step round: hold (the old rule ordered all 8 and boosts)', () => {
    const { g } = setup();
    // 2 x 32 XLHO2 healers and the ranger's own 5: 3,312 + ... a kill needs ~4,300; the corner diagonal
    // (12,12) is 6 away and one rampart reaches it: not beaten even boosted, so it can always go there.
    const quad = members(g, [[12, 18], [11, 18], [12, 19]], { healerHeal: 32 });
    const s = setup({ stock: 3000, hostiles: quad });
    const p = s.staffing.plan(s.room, 320);
    assert.equal(p.mode, 'hold');
    assert.equal(p.defenders, s.staffing.HOLD_MAX, 'four ramparts reach where it stands');
    assert.equal(p.parts, 65, 'boosted, those four beat it there: pushed off, not left on the wall');
    // Short of that stock: no boosts, as before.
    const short = setup({ stock: 1000, hostiles: quad });
    const q = short.staffing.plan(short.room, 320);
    assert.equal(q.mode, 'hold');
    assert.equal(q.parts, 0);
    assert.ok(q.defenders >= 2 && q.defenders <= short.staffing.HOLD_MAX);
    // The same room without a closed ring (no geometry): every defender on the easiest target, the cap.
    const open = setup({ stock: 3000, hostiles: quad });
    delete open.room.getTerrain;
    assert.equal(open.staffing.plan(open.room, 320), null);
    assert.equal(open.staffing.needed(open.room, 320), 8);
});

test('Harabi with his speech trusted: his committed squad only, sized for what moves it past its healing', () => {
    const trusted = quad => {
        const s = setup({ stock: 3000, hostiles: quad });
        const harabi = s.h.load('combat.harabi');
        const intel = s.h.load('combat.intel').roomIntel(s.room);
        harabi.observe = () => ({ trusted: true, speakers: [], his: intel.threats });
        harabi.commitSquad = () => ({ members: intel.threats });
        return s;
    };
    const { g } = setup();
    // No healing: the towers alone land ~1,035+ on any spot by these walls, the floor of 1.
    let s = trusted(members(g, [[12, 18], [11, 18], [12, 19]], { healerHeal: 0, rangerHeal: 0 }));
    let p = s.staffing.plan(s.room, 320);
    assert.equal(p.mode, 'deny');
    assert.equal(p.parts, 0);
    assert.equal(s.staffing.needed(s.room, 320), 1);
    // 3,312 healing on each member: a push past it is out of reach by the corner, a hold; boosted, the four
    // ramparts by where it stands beat it there. It used to ask for the 1,000 raw alone and fire the towers
    // into healing that cancelled them.
    s = trusted(members(g, [[12, 18], [11, 18], [12, 19]], { healerHeal: 32 }));
    p = s.staffing.plan(s.room, 320);
    assert.equal(p.mode, 'hold');
    assert.equal(p.defenders, s.staffing.HOLD_MAX);
    assert.equal(p.parts, 47);
});

// shardX E28N31 (2026-12-04): his quad (two 40-RANGED T3 members, two hybrids of 20 RANGED and 20 XLHO2
// HEAL; no TOUGH) parked by a corner one rampart reaches and wore it down. Sized for a 1,000 burst past
// its 1,920 healing, that corner (and 17 like it) was out of reach: hold, nothing boosted.
test('Harabi by a corner one rampart reaches: sized for a push, one boosted defender there beats it', () => {
    const { g } = setup();
    const hybrid = (id, x, y) => ({ id, x, y, body: [].concat(part(g.RANGED_ATTACK, 20, 'XKHO2'), part(g.MOVE, 10), part(g.HEAL, 20, 'XLHO2')) });
    const shooter = (id, x, y) => ({ id, x, y, body: [].concat(part(g.RANGED_ATTACK, 40, 'XKHO2'), part(g.MOVE, 10)) });
    // Diagonal off the ring's north-west corner (15,15): only the corner rampart is within 3 of 12,12.
    const quad = [shooter('a', 12, 12), shooter('b', 12, 11), hybrid('c', 11, 12), hybrid('d', 11, 11)];
    const s = setup({ stock: 3000, towersAt: [[22, 22], [23, 22], [22, 23]], hostiles: quad });
    const harabi = s.h.load('combat.harabi');
    const intel = s.h.load('combat.intel').roomIntel(s.room);
    harabi.observe = () => ({ trusted: true, speakers: [], his: intel.threats });
    harabi.commitSquad = () => ({ members: intel.threats });
    assert.equal(harabi.moveNeed(intel.threats.find(t => t.id === 'a')), 434, 'a full 5,000-hit member: under 3,700 in 3 ticks');
    const p = s.staffing.plan(s.room, 320);
    assert.equal(p.mode, 'boost', 'every spot beaten, boosted');
    assert.ok(p.parts > 0 && p.parts <= 32, 'one defender at the corner, boosted: ' + p.parts);
    s.staffing.needed(s.room, 320);
    assert.equal(s.staffing.boostShortfall(s.room), p.parts);
});

test('an enemy inside the ring: the old rule (every defender on it)', () => {
    const { g } = setup();
    const s = setup({ stock: 3000, hostiles: members(g, [[20, 24], [21, 24], [20, 25]]) });
    assert.equal(s.staffing.plan(s.room, 320), null);
    assert.ok(s.staffing.needed(s.room, 320) >= 1);
});

test('boostShortfall counts the boosted parts the defenders already carry', () => {
    const { g } = setup();
    const quad = members(g, [[12, 24], [11, 24], [12, 25]]);
    const defs = [ranger(g, 'd1', 32, 20), ranger(g, 'd2', 32)];
    const s = setup({ stock: 3000, hostiles: quad, defenders: defs });
    assert.equal(s.staffing.boostShortfall(s.room), 6, '26 wanted, 20 on already');
});
