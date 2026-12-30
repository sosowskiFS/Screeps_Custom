// Under attack: energy lying about, and who makes way for whom (defense.loot, creep.salvager, creep.repair, creep.combat, traveler), on W1N9.
const test = require('node:test');
const assert = require('node:assert/strict');
const { world } = require('./siegeW1N9');
const at = c => c.pos.x + ',' + c.pos.y;
const DEFENDER = { ranged_attack: 33, move: 17 }, REPAIRER = { work: 16, carry: 17, move: 17 }, SALVAGER = { carry: 10, move: 10 };
const roles = w => ({ defender: w.h.load('creep.combat').run, repair: w.h.load('creep.repair').run, salvager: w.h.load('creep.salvager').run, baseOp: w.h.load('creep.baseOp').run });

test('a repairer out of energy changes places with the defender on the wall, takes what lies in front of it, steps back and repairs with it', () => {
    const w = world(), run = roles(w);
    w.room.storage.store.energy = 30000;
    for (const [x, y] of [[28, 12], [28, 11], [27, 12], [26, 12]]) w.add('def' + x + y, 'defender', x, y, DEFENDER);
    const r = w.add('rep', 'repair', 25, 12, REPAIRER, { memory: { hasBoosted: true } }), pile = w.drop(29, 11, 900);
    w.events.push({ event: 1, objectId: 'h0', data: { targetId: 'rampart28,12', damage: 4000 } });
    w.g.EVENT_ATTACK = 1;
    const trail = [];
    for (let i = 0; i < 40; i++) { w.tick(run); trail.push(at(r)); for (const c of w.ours) assert.equal(w.out(c), false, 'tick ' + i + ' ' + c.name + ' at ' + at(c)); }
    assert.equal(r.did.find(d => d[0] === 'pickup')[1], 850, trail.join(' '));
    assert.ok(!r.did.some(d => d[0] === 'withdraw'), 'nothing from the storage first');
    assert.ok(r.did.some(d => d[0] === 'repair'), 'repairs with it');
    assert.equal(pile.amount, 50);
    assert.ok(w.ours.some(c => c.memory.priority === 'defender' && at(c) === '28,11') || w.ours.some(c => c.memory.priority === 'defender' && at(c) === '28,12'), 'the defenders have the wall again: ' + w.ours.map(at));
});

test('the salvager fetches what it gets at behind the walls and on the far side of the room, never what lies among them, and stays on', () => {
    const w = world(), run = roles(w), s = w.add('sal', 'salvager', 16, 11, SALVAGER, { memory: { deathWarn: 0 } });
    const inside = w.drop(20, 13, 300), far = w.drop(7, 23, 400), among = w.drop(31, 16, 900), start = w.room.storage.store.energy;
    assert.equal(w.out({ pos: far.pos }), true);
    for (let i = 0; i < 220; i++) { w.tick(run); assert.ok(w.theirs.every(t => s.pos.getRangeTo(t) > 4), 'tick ' + i + ' at ' + at(s)); }
    assert.ok(!w.drops.includes(inside) && !w.drops.includes(far), JSON.stringify(s.did));
    assert.equal(among.amount, 900);
    assert.equal(w.room.storage.store.energy, start + 700);
    assert.ok(!s.did.some(d => d[0] === 'suicide'), 'there for the next one');
});

test('a defender is not moved out through the wall, whatever moves it; on a sortie it goes', () => {
    const w = world(), d = w.add('def', 'defender', 28, 11, DEFENDER), combat = w.h.load('creep.combat'), intel = w.h.load('combat.intel').roomIntel(w.room);
    combat.stayInside(d, w.room, intel);
    assert.notEqual(d.move(4), 0);                  // 29,12
    assert.equal(d.step, 0);
    assert.equal(d.move(5), 0, 'along the wall');
    d.fresh(); d._sortie = true;
    combat.stayInside(d, w.room, intel);
    assert.equal(d.move(4), 0);
    d.fresh(); w.theirs.length = 0; w.g.Game.time += 60; w.h.load('runtime.cache');
    combat.stayInside(d, w.room, { threats: [] });
    assert.equal(d.move(4), 0, 'nobody armed about');
});

test('the operator gets through a line of defenders and repairers on the walls, each changing places with it, and none is left outside', () => {
    const w = world(), run = roles(w);
    Object.assign(w.g, { RESOURCE_OPS: 'ops', RESOURCE_POWER: 'power', POWER_INFO: { PWR_OPERATE_TOWER: { ops: 10 }, PWR_OPERATE_EXTENSION: { ops: 2 }, PWR_GENERATE_OPS: {} } });
    const line = [[28, 11], [28, 12], [27, 12], [26, 12], [25, 12], [24, 12], [23, 12]];
    const crowd = line.map(([x, y], i) => w.add('c' + i, i % 3 === 2 ? 'repair' : 'defender', x, y, i % 3 === 2 ? REPAIRER : DEFENDER, { energy: i % 3 === 2 ? 800 : 0, memory: { atSpot: true } }));
    // (They stand where they are and go back there when displaced.)
    const combat = w.h.load('creep.combat'), intel = w.h.load('combat.intel');
    const stay = c => { combat.stayInside(c, w.room, intel.roomIntel(w.room)); const [x, y] = line[crowd.indexOf(c)]; if (c.pos.x !== x || c.pos.y !== y) c.travelTo(new w.Pos(x, y), { range: 0, maxRooms: 1 }); };
    const op = w.add('op', 'baseOp', 28, 10, { carry: 50 }, { memory: { initialSetup: true } });
    op.ticksToLive = 200;
    op.powers = { PWR_GENERATE_OPS: { cooldown: 9 }, PWR_OPERATE_EXTENSION: { cooldown: 9, level: 5 }, PWR_OPERATE_TOWER: { cooldown: 9, level: 3 } };
    op.body = [];
    const power = w.one('powerSpawn');
    let renewed = 0;
    for (let i = 0; i < 60 && !renewed; i++) {
        w.tick(Object.assign({}, run, { defender: stay, repair: stay, baseOp: c => { c.renew = t => { if (!c.pos.isNearTo(t)) return w.g.ERR_NOT_IN_RANGE; renewed = i; return 0; }; c.usePower = () => 0; run.baseOp(c); } }));
        for (const c of w.ours) assert.equal(w.out(c), false, 'tick ' + i + ' ' + c.name + ' at ' + at(c));
    }
    assert.ok(renewed, 'at ' + at(op) + ', the power spawn at ' + power.pos.x + ',' + power.pos.y);
});

test('short of energy, repairers leave high walls nobody is near and keep up the ones under fire', () => {
    const w = world(), repair = w.h.load('creep.repair'), high = w.structures.find(s => s.id === 'rampart10,8');
    w.g.EVENT_ATTACK = 1;
    w.g.Memory.repairTarget.W1N9 = high.id;
    high.hits = 6.5e6;
    w.room.storage.store.energy = 30000;
    assert.equal(repair.saving(w.room), true);
    assert.equal(repair.anyDue(w.room), false);
    const r = w.add('rep', 'repair', 13, 11, REPAIRER, { energy: 800, memory: { hasBoosted: true } });
    for (let i = 0; i < 10; i++) w.tick(roles(w));
    assert.ok(!r.did.some(d => d[0] === 'repair'));
    w.room.storage.store.energy = 400000;
    for (let i = 0; i < 20; i++) w.tick(roles(w));
    assert.ok(r.did.some(d => d[0] === 'repair'), 'with energy to spare, all of them');
});

test('W1N9 at 9838612: 80 energy stored, 5,478 cracked in the factory, no batteries in it: a repairer keeps the factory going', () => {
    const w = world(), run = roles(w), g = w.g, factory = w.one('factory'), storage = w.room.storage;
    Object.assign(g, { RESOURCE_BATTERY: 'battery' });
    storage.store.energy = 80; storage.store.battery = 32000; w.room.terminal.store.energy = 0;
    factory.store.energy = 5478; factory.store.battery = 0;
    g.Memory.factoryList = { W1N9: [factory.id] };
    g.Memory.batteries = { W1N9: 'crack' };
    const crew = ['ra', 'rb'].map((n, i) => w.add(n, 'repair', 19 + i, 9 + i, REPAIRER, { memory: { hasBoosted: true } }));
    factory.produce = () => { factory.store.battery -= 50; factory.store.energy += 500; return 0; };
    let cracked = 0;
    const batteries = w.h.load('system.batteries');
    for (let i = 0; i < 200; i++) { w.tick(run); if (i % 10 === 0 && batteries.runFactory(w.room) === 0) cracked++; }
    assert.ok(cracked >= 15, 'cracked ' + cracked + ' times of 20');
    assert.ok(storage.store.energy + crew.reduce((n, c) => n + c.did.filter(d => d[0] === 'repair').length * 16, 0) > 8000, 'stored ' + storage.store.energy);
    assert.ok(!crew.every(c => c.memory.haul), 'one of them, not both');
    for (const c of crew) assert.ok(!(c.store.battery > 0 && !c.memory.haul));
});
