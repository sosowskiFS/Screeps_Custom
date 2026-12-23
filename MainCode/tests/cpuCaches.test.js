const test = require('node:test');
const assert = require('node:assert/strict');
const { harness } = require('./harness');

// The per-tick lookups the CPU audit added (runtime.cache) give what a fresh look would.
function setup() {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    return { h, g, cache: h.load('runtime.cache') };
}

test('squadCreeps: the squads\' creeps, looked for again when one is adopted and on the next tick', () => {
    const { g, cache } = setup();
    const creep = (name, memory) => ({ name, memory });
    g.Game.creeps = { a: creep('a', { guardSquad: 's' }), b: creep('b', { attackSquad: 't' }), c: creep('c', {}) };
    const names = () => Array.from(cache.squadCreeps(), c => c.name).sort().join();
    assert.equal(names(), 'a,b');
    g.Game.creeps.c.memory.guardSquad = 's';
    cache.squadsChanged();
    assert.equal(names(), 'a,b,c', 'adopted this tick');
    delete g.Game.creeps.a.memory.guardSquad;
    g.Game.time++;
    assert.equal(names(), 'b,c');
});

test('active: isActive() is asked only where a structure could be inactive', () => {
    const { g, cache } = setup();
    let asked = 0;
    const s = (level, my = true) => ({ my, room: { name: 'R' + level + my, controller: { my, level } }, isActive: () => { asked++; return false; } });
    assert.equal(cache.active(s(8)), true, 'RCL8 of ours: everything is active');
    assert.equal(asked, 0);
    assert.equal(cache.active(s(6)), false);
    assert.equal(asked, 1);
});

test('exitsOf: the map is asked once per room', () => {
    const { g, cache } = setup();
    let asked = 0;
    g.Game.map.describeExits = r => { asked++; return r === 'E1N1' ? { 1: 'E1N2' } : null; };
    assert.equal(cache.exitsOf('E1N1')[1], 'E1N2');
    g.Game.time += 100;
    assert.equal(cache.exitsOf('E1N1')[1], 'E1N2');
    assert.equal(asked, 1);
    assert.equal(Object.keys(cache.exitsOf('E9N9')).length, 0, 'none known');
});

// Reactions while every lab cools down: the check is skipped, never past the tick the first one is ready.
test('labs react on the first tick they can, looked at or not in between', () => {
    const { h, g } = setup();
    g.Memory.labList = { R: ['a', 'b', 'c', 'i1', 'i2', 'o1', 'o2'] };
    let job = { a: 'H', b: 'O', p: 'OH' }, looks = 0;
    h.load('system.labs').jobFor = () => job;
    h.load('system.guardBoosts').assignment = () => null;
    const ran = [];
    const lab = (id, mineral, ready) => ({ id, mineralType: mineral, mineralAmount: 1000, mineralCapacity: 3000, ready,
        get cooldown() { return Math.max(0, this.ready - g.Game.time); },
        runReaction() { ran.push(id + '@' + (g.Game.time - start)); this.ready = g.Game.time + 30; } });
    const start = g.Game.time;
    const labs = { a: lab('a'), b: lab('b'), c: lab('c'), i1: lab('i1', 'H'), i2: lab('i2', 'O'), o1: lab('o1', 'OH', start + 7), o2: lab('o2', 'OH', start + 25) };
    h.load('system.labLayout').reactionLabs = () => { looks++; return [labs.o1, labs.o2]; };
    g.Game.getObjectById = id => labs[id] || null;
    const industry = h.load('system.industry');
    for (let t = 0; t <= 60; t++) { g.Game.time = start + t; industry.manageLabOperations({ name: 'R' }); }
    assert.deepEqual(ran, ['o1@7', 'o2@25', 'o1@37', 'o2@55']);
    assert.ok(looks < 20, 'most ticks skipped: ' + looks);
});
