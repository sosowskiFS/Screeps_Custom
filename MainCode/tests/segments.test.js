const test = require('node:test');
const assert = require('node:assert/strict');
const { harness, plain } = require('./harness');

// RawMemory as the game has it: segments loaded this tick, and the list requested for the next.
function setup(loadedSegments) {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    const raw = { segments: loadedSegments || {}, active: null, setActiveSegments(ids) { this.active = ids.slice(); } };
    g.RawMemory = raw;
    return { h, g, raw, seg: h.load('runtime.segments') };
}
// The next tick: Memory saved and parsed again; the requested segments loaded.
function nextTick(g, raw) {
    g.Memory = JSON.parse(JSON.stringify(g.Memory));
    g.Game.time++;
    const loaded = {};
    for (const id of raw.active || Object.keys(raw.segments).map(Number)) loaded[id] = raw.segments[id] !== undefined ? raw.segments[id] : '';
    raw.segments = loaded;
}

test('without RawMemory (tests, private servers without segments) nothing moves', () => {
    const h = harness(), g = h.context;
    const seg = h.load('runtime.segments');
    g.Memory.basePlan = { R: { v: 1 } };
    seg.attach();
    seg.detach();
    assert.deepEqual(plain(g.Memory.basePlan), { R: { v: 1 } });
    assert.equal(seg.ready('basePlan'), true);
});

test('a key moves out of Memory once its segment is loaded, and comes back the same object every tick', () => {
    const { g, raw, seg } = setup();
    g.Memory.basePlan = { R: { v: 1 } };
    g.Memory.xs = { mode: 'claim', tag: { A: { h: 'x', t: 5 } }, seen: { A: 1 } };
    seg.attach();
    assert.deepEqual(plain(raw.active), [80, 81, 82], 'segments requested');
    seg.detach();
    assert.deepEqual(plain(g.Memory.basePlan), { R: { v: 1 } }, 'kept in Memory until the segment is there');

    nextTick(g, raw);
    seg.attach();
    assert.equal(seg.ready('basePlan'), true);
    seg.detach();
    assert.equal(g.Memory.basePlan, undefined, 'out of Memory');
    assert.deepEqual(JSON.parse(raw.segments[80]), { R: { v: 1 } });
    assert.deepEqual(plain(g.Memory.xs), { mode: 'claim' }, 'the rest of xs stays');
    assert.deepEqual(JSON.parse(raw.segments[81]), { A: { h: 'x', t: 5 } });

    nextTick(g, raw);
    seg.attach();
    const plan = g.Memory.basePlan;
    assert.deepEqual(plain(plan), { R: { v: 1 } });
    assert.deepEqual(plain(g.Memory.xs.tag), { A: { h: 'x', t: 5 } });
    seg.detach();
    nextTick(g, raw);
    seg.attach();
    assert.equal(g.Memory.basePlan, plan, 'the heap object, not parsed again');
    assert.equal(g.Memory.xs.mode, 'claim');
});

test('changes are saved every SAVE_EVERY ticks, or on the same tick after touch()', () => {
    const { g, raw, seg } = setup({ 80: '', 81: '', 82: '' });
    g.Memory.basePlan = { R: { v: 1 } };
    seg.attach();
    seg.detach();
    let saves = 0;
    for (let i = 0; i < seg.SAVE_EVERY; i++) {
        nextTick(g, raw);
        seg.attach();
        g.Memory.basePlan.R.n = g.Game.time;
        const before = raw.segments[80];
        seg.detach();
        if (raw.segments[80] !== before) saves++;
    }
    assert.equal(saves, 1, 'one save in SAVE_EVERY ticks');
    nextTick(g, raw);
    seg.attach();
    g.Memory.basePlan.S = { v: 2 };
    seg.touch('basePlan');
    seg.detach();
    assert.ok(JSON.parse(raw.segments[80]).S, 'touched: saved at once');
});

test('after a global reset the key is read back from its segment', () => {
    const { g, raw, seg } = setup({ 80: JSON.stringify({ R: { v: 3 } }), 81: '', 82: '' });
    seg.attach();
    assert.deepEqual(plain(g.Memory.basePlan), { R: { v: 3 } });
    assert.equal(raw.active, null, 'nothing to request: all loaded');
    seg.detach();
    assert.equal(g.Memory.basePlan, undefined);
});

test('segment not loaded and nothing in heap or Memory: not ready, and what the tick made from nothing is dropped', () => {
    const { g, raw, seg } = setup();
    g.Memory.xs = { mode: 'claim' };
    seg.attach();
    assert.equal(seg.ready('basePlan'), false);
    assert.equal(seg.ready('xs.tag'), false);
    g.Memory.xs.tag = { NEW: { t: 1 } };   // a scout on this tick
    seg.detach();
    assert.equal(g.Memory.xs.tag, undefined, 'dropped: the segment still holds the real data');
    raw.segments = {};
    nextTick(g, raw);
    raw.segments[81] = JSON.stringify({ OLD: { t: 2 } });
    seg.attach();
    assert.equal(seg.ready('xs.tag'), true);
    assert.deepEqual(plain(g.Memory.xs.tag), { OLD: { t: 2 } });
});

test('a segment that never loads stops holding its readers back after a few ticks', () => {
    const { g, raw, seg } = setup();
    let waited = 0;
    for (let i = 0; i < 10; i++) {
        raw.segments = {};
        seg.attach();
        if (!seg.ready('basePlan')) waited++;
        seg.detach();
        g.Game.time++;
    }
    assert.equal(waited, 5);
});

test('a key grown past a segment stays in Memory', () => {
    const { g, raw, seg } = setup({ 80: '', 81: '', 82: '' });
    g.Memory.basePlan = { big: 'x'.repeat(seg.SEGMENT_MAX + 10) };
    seg.attach();
    seg.detach();
    assert.ok(g.Memory.basePlan, 'still in Memory');
    assert.equal(raw.segments[80], '');
});

test('other modules\' segment requests keep these segments in the list', () => {
    const { raw, seg } = setup({ 80: '', 81: '', 82: '' });
    seg.activate([99, 90]);
    assert.deepEqual(plain(raw.active), [80, 81, 82, 99, 90]);
    seg.activate([99]);
    assert.deepEqual(plain(raw.active), [80, 81, 82, 99]);
});

test('creeps\' travel data stays in heap: off Memory at the end of the tick, back on at the start', () => {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    const heapMemory = h.load('runtime.heapMemory');
    const trav = { path: '333', state: [1, 2, 0, 0, 5, 5, 'R'] };
    g.Memory.creeps = { a: { priority: 'mule', _trav: trav }, b: { priority: 'miner' } };
    g.Memory.powerCreeps = { op: { _trav: { path: '1' } } };
    heapMemory.attach();
    heapMemory.detach();
    assert.equal(g.Memory.creeps.a._trav, undefined, 'not saved with Memory');
    assert.equal(g.Memory.powerCreeps.op._trav, undefined);
    assert.equal(heapMemory.travOf('a'), trav);
    heapMemory.attach();
    assert.equal(g.Memory.creeps.a._trav, trav, 'back the next tick');
    assert.deepEqual(plain(g.Memory.powerCreeps.op._trav), { path: '1' });
    assert.equal(g.Memory.creeps.b._trav, undefined);
    delete g.Memory.creeps.a;   // died
    heapMemory.detach();
    g.Memory.creeps.a = { priority: 'mule' };   // a new creep with the same name
    heapMemory.attach();
    assert.equal(g.Memory.creeps.a._trav, undefined, 'a dead creep\'s path is gone');
});
