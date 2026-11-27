const test = require('node:test');
const assert = require('node:assert/strict');
const { harness } = require('./harness');

// shard2 E12N15's north exit: walls along row 0 but the exit at 43-44,0; a pocket of 43-45,1 outside the
// ring; ramparts across row 2 (42-46) close it off. A ranger-healer hops on 44,0, its partner over in
// E12N16 (room 'N' here).
const at = (x, y, roomName = 'R') => ({ x, y, roomName,
    inRangeTo: (o, r) => { const p = o.pos || o; return Math.max(Math.abs(p.x - x), Math.abs(p.y - y)) <= r; },
    getRangeTo: o => { const p = o.pos || o; return Math.max(Math.abs(p.x - x), Math.abs(p.y - y)); },
    isNearTo: o => { const p = o.pos || o; return Math.max(Math.abs(p.x - x), Math.abs(p.y - y)) <= 1; } });

function setup({ rampartHits = 10000000, hopperAt = [44, 0] } = {}) {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    g.TERRAIN_MASK_SWAMP = 2;
    g.HEAL_POWER = 12;
    const body = (n, type) => Array.from({ length: n }, () => ({ type, hits: 100 }));
    const hopper = { id: 'hop', name: 'Inmate', owner: { username: 'Inmate' }, pos: at(hopperAt[0], hopperAt[1]), hits: 5000, hitsMax: 5000,
        body: [...body(4, g.RANGED_ATTACK), ...body(25, g.MOVE), ...body(21, g.HEAL)] };
    hopper.getActiveBodyparts = t => hopper.body.filter(p => p.type === t && p.hits > 0).length;
    const structures = [];
    for (let x = 42; x <= 46; x++) structures.push({ id: 'r' + x, structureType: g.STRUCTURE_RAMPART, my: true, isPublic: false, pos: at(x, 2), hits: rampartHits, hitsMax: 300000000 });
    const towers = [[44, 9], [43, 9], [45, 10], [43, 10], [44, 11]].map(([x, y], i) =>
        ({ id: 't' + i, structureType: g.STRUCTURE_TOWER, my: true, pos: at(x, y), store: { [g.RESOURCE_ENERGY]: 900 } }));
    structures.push(...towers);
    const hostiles = [hopper];
    // Walls: row 0 but the exit (43-44), row 1 but the pocket (43-45), row 2 but the ramparts (42-46).
    const open = { 0: [43, 44], 1: [43, 45], 2: [42, 46] };
    const terrain = { get: (x, y) => (open[y] && (x < open[y][0] || x > open[y][1]) ? 1 : 0) };
    const room = { name: 'R', controller: { my: true, level: 8 }, getTerrain: () => terrain,
        find: type => (type === g.FIND_HOSTILE_CREEPS ? hostiles : type === g.FIND_STRUCTURES ? structures
            : type === g.FIND_MY_STRUCTURES ? structures.filter(s => s.my) : []) };
    const across = [];
    g.Game.rooms = { R: room };
    g.Game.map.describeExits = name => (name === 'R' ? { 1: 'N' } : {});
    g.Game.getObjectById = id => (id === 'hop' ? hopper : null);
    const showAcross = () => { g.Game.rooms.N = { name: 'N', find: type => (type === g.FIND_HOSTILE_CREEPS ? across : []) }; };
    const healer = (x, y) => across.push({ id: 'h' + x, owner: { username: 'Inmate' }, pos: at(x, y, 'N'), body: body(10, g.HEAL) });
    return { h, g, room, hopper, hostiles, structures, towers, across, showAcross, healer, tactics: h.load('combat.tactics') };
}

// A loaded repairer: 16 WORK, 17 CARRY (full), 17 MOVE: 2 ticks a plain step.
function repairer(s, x, y) {
    const b = [];
    for (let i = 0; i < 16; i++) b.push({ type: s.g.WORK, hits: 100 });
    for (let i = 0; i < 17; i++) b.push({ type: s.g.CARRY, hits: 100 });
    for (let i = 0; i < 17; i++) b.push({ type: s.g.MOVE, hits: 100 });
    return { name: 'rep' + x + '_' + y, room: s.room, pos: at(x, y), fatigue: 0, memory: {}, body: b, store: { getUsedCapacity: () => 850 } };
}

test('a border hopper boxed in outside the ring: our ramparts beside it are no danger, nor the ground it cannot reach (E12N15)', () => {
    const s = setup();
    const danger = s.tactics.workerDanger(repairer(s, 47, 10));
    const has = (x, y) => danger.has(x * 50 + y);
    assert.ok(has(44, 1) && has(41, 3), 'in its pocket, and in reach of it over the wall');
    assert.ok(!has(44, 2) && !has(45, 2), 'the ramparts in front of it: shelter');
    assert.ok(has(47, 3), 'open ground 3 from its pocket (45,1 + 2): in reach');
    assert.ok(!has(47, 5) && !has(44, 5), '4 from its pocket, and it cannot get out of it: clear (a square reach plus 2 stuck ticks made it danger)');
    assert.ok(!has(44, 6), 'the way out of the core behind the ramparts: clear');
});

test('a rampart its damage would break within 50 ticks is no shelter, and an open rampart lets it through', () => {
    const weak = setup({ rampartHits: 1000 });         // 40 a tick of ranged: 2,000 for 50 ticks
    assert.ok(weak.tactics.workerDanger(repairer(weak, 47, 10)).has(44 * 50 + 2), 'weak rampart: danger');
    const open = setup();
    open.structures.find(r => r.pos.x === 44).isPublic = true;
    const danger = open.tactics.workerDanger(repairer(open, 47, 10));
    assert.ok(danger.has(44 * 50 + 5), 'through the open rampart it can walk in: 44,5 is 3 steps and 0 more off');
});

test('the hopper is noted with its crossing; out of sight across, the observer is asked to look there', () => {
    const s = setup();
    const hopper = s.h.load('defense.hopper');
    hopper.update(s.room, [s.hopper]);
    assert.deepEqual(s.h.plain(hopper.crossing('R', 44, 0)), { room: 'N', x: 44, y: 49 });
    assert.equal(hopper.statusAt('R', 44, 0), null, 'not seen across yet');
    assert.equal(hopper.observeRequest('R'), 'N');
    assert.equal(hopper.clear(s.room, s.hopper), false, 'unknown: the drain rules stand');
});

test('seen across with no healer by the crossing: a clear hopper; a healer there: not', () => {
    const s = setup();
    const hopper = s.h.load('defense.hopper');
    s.showAcross();
    s.healer(44, 40);                                   // 9 from its crossing (44,49): too far to matter
    hopper.update(s.room, [s.hopper]);
    assert.equal(hopper.statusAt('R', 44, 0), 'clear');
    assert.equal(hopper.clear(s.room, s.hopper), true);
    assert.equal(hopper.observeRequest('R'), null, 'already in sight');
    // The hopper itself over there heals only itself: still clear.
    s.g.Game.time++;
    s.across.push({ id: 'hop', owner: { username: 'Inmate' }, pos: at(44, 49, 'N'), body: s.hopper.body });
    hopper.update(s.room, []);
    assert.equal(hopper.statusAt('R', 44, 0), 'clear');
    s.g.Game.time++;
    s.healer(45, 47);                                   // waiting 2 from its crossing
    hopper.update(s.room, [s.hopper]);
    assert.equal(hopper.statusAt('R', 44, 0), 'healer');
    s.across.splice(0);
    s.g.Game.time += 5;
    hopper.update(s.room, [s.hopper]);
    assert.equal(hopper.statusAt('R', 44, 0), 'healer', 'a healer seen counts a while after it steps away');
    s.g.Game.time += 30;
    hopper.update(s.room, [s.hopper]);
    assert.equal(hopper.statusAt('R', 44, 0), 'clear');
    s.g.Game.time += 21;
    hopper.update(s.room, []);
    assert.equal(hopper.hops('R').length, 0, 'gone 20 ticks: forgotten');
});

test('towers: a clear hopper is no drain bait while a visit costs it more than a tick out heals', () => {
    const s = setup();
    const hopper = s.h.load('defense.hopper');
    const tower = s.h.load('tower.Operate');
    s.g.Memory.defenseWatch = {};
    assert.equal(tower.isDrainBait(s.hopper, 2100, s.room), true, 'not seen across: bait, as before');
    s.showAcross();
    hopper.update(s.room, [s.hopper]);
    assert.equal(tower.isDrainBait(s.hopper, 2100, s.room), false, 'nothing heals it over there: shoot');
    assert.equal(tower.isDrainBait(s.hopper, 200, s.room), true, 'under its 252 a tick: it heals it back outside');
    s.healer(44, 48);
    s.g.Game.time++;
    hopper.update(s.room, [s.hopper]);
    assert.equal(tower.isDrainBait(s.hopper, 2100, s.room), true, 'a healer waits across: bait');
});

test('defenders for a clear hopper: enough for a kill in two visits, within the posts in range', () => {
    const s = setup();
    const hopper = s.h.load('defense.hopper');
    hopper.update(s.room, [s.hopper]);
    assert.equal(hopper.defendersWanted(s.room, 330), 0, 'not seen across: none');
    s.showAcross();
    s.g.Game.time++;
    hopper.update(s.room, [s.hopper]);
    // Towers ~2,330 at 44,0 less its 252: 2,078 a visit. 2 x 330 more makes 2,738, a kill in two.
    assert.equal(hopper.defendersWanted(s.room, 330), 2);
    assert.equal(hopper.holdBoosts(s.room), true, 'no boosts against it');
    assert.equal(hopper.postsNear(s.room, [{ x: 44, y: 0 }]).length, 5, 'the five ramparts on row 2');
    // No rampart within 3 of it: none.
    s.structures.splice(0, 5);
    assert.equal(hopper.defendersWanted(s.room, 330), 0);
});

test('a hopper killed (nowhere in sight, across in sight) is forgotten at once: no defenders for it', () => {
    const s = setup();
    const hopper = s.h.load('defense.hopper');
    s.showAcross();
    hopper.update(s.room, [s.hopper]);
    s.g.Game.time++;
    hopper.update(s.room, []);
    assert.equal(hopper.hops('R').length, 1, 'alive across the border (found by id): kept');
    s.g.Game.getObjectById = () => null;
    s.g.Game.time++;
    hopper.update(s.room, []);
    assert.equal(hopper.hops('R').length, 0);
    assert.equal(hopper.defendersWanted(s.room, 330), 0);
    // Out of sight across: it may be over there healing, so it is kept.
    const t = setup();
    const h2 = t.h.load('defense.hopper');
    h2.update(t.room, [t.hopper]);
    t.g.Game.getObjectById = () => null;
    t.g.Game.time++;
    h2.update(t.room, []);
    assert.equal(h2.hops('R').length, 1);
});

test('defenders for a hopper with a healer across: none', () => {
    const s = setup();
    const hopper = s.h.load('defense.hopper');
    s.showAcross();
    s.healer(43, 48);
    hopper.update(s.room, [s.hopper]);
    assert.equal(hopper.defendersWanted(s.room, 330), 0);
    assert.equal(hopper.holdBoosts(s.room), false);
});
