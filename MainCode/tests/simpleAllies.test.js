const test = require('node:test');
const assert = require('node:assert/strict');
const { harness, plain } = require('./harness');

function setup(foreign) {
    const h = harness(), g = h.context;
    const raw = { segments: {}, foreignSegment: foreign, set: [], pub: null,
        setActiveForeignSegment(user, id) { this.set.push([user, id]); },
        setPublicSegments(ids) { this.pub = ids; } };
    g.RawMemory = raw;
    return { g, raw, allies: h.load('system.simpleAllies') };
}

test('reads the ally whose turn it is, asks for the next one, and publishes our requests on segment 90', () => {
    const { g, raw, allies } = setup({ username: 'Bezoka', id: 90, data: JSON.stringify({ requests: { resource: [{ roomName: 'W1N1' }] } }) });
    assert.deepEqual(plain(allies.allies), ['0xDEADFEED', 'Bezoka', 'kirk', 'Digital', 'Ambroza']);
    g.Game.time = 1;   // turn of allies[1]
    allies.read();
    assert.equal(allies.simpleAllies.currentAlly, 'Bezoka');
    assert.equal(allies.simpleAllies.allySegmentData.requests.resource[0].roomName, 'W1N1');
    assert.deepEqual(plain(raw.set), [['kirk', 90]], 'next tick: the next ally');
    allies.simpleAllies.requestResource({ priority: 1, roomName: 'E1N1', resourceType: 'energy', amount: 1 });
    allies.write();
    assert.equal(JSON.parse(raw.segments[90]).requests.resource.length, 1);
    assert.deepEqual(plain(raw.pub), [90]);
});

test('another ally\'s data, or none, is not taken as this ally\'s; errors never escape', () => {
    const { g, raw, allies } = setup({ username: 'kirk', id: 90, data: '{}' });
    g.Game.time = 1;
    allies.read();
    assert.equal(allies.simpleAllies.allySegmentData, undefined);
    raw.foreignSegment = { username: 'kirk', id: 90, data: 'not json' };
    g.Game.time = 2;
    allies.read();   // logs, does not throw
    for (let i = 0; i < 10; i++) raw.segments[i] = '';
    allies.write();  // too many open: logs, does not throw
    assert.equal(raw.segments[90], undefined);
});

// A shard of rooms for system.allyShare: { name: { level, energy (storage), term (terminal energy), min: { res: n }, mineral, progress } }.
function shard(spec) {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    Object.assign(g, { RESOURCE_ENERGY: 'energy', FIND_MINERALS: 'minerals' });
    g.Memory.energyNeedRooms = [];
    g.Memory.mineralNeed = {};
    g.Memory.roomsUnderAttack = [];
    g.Game.market = { credits: 1234.5 };
    for (const name in spec) {
        const s = spec[name];
        const store = (e, extra) => ({ store: Object.assign({ energy: e || 0 }, extra || {}) });
        g.Game.rooms[name] = { name, controller: { my: true, level: s.level, progress: s.progress || 0, progressTotal: s.total || 0 },
            storage: store(s.energy, s.min), terminal: store(s.term),
            find: () => (s.mineral ? [{ mineralType: s.mineral }] : []) };
    }
    h.load('system.bait').isBait = () => false;
    h.load('system.energyAid').emergency = room => !!(spec[room.name] && spec[room.name].emergency);
    return { g, share: h.load('system.allyShare') };
}

test('spare energy: storage + terminal above each room\'s reserve, none from a room under attack (worked out, never published)', () => {
    const { g, share } = shard({ A: { level: 8, energy: 400000, term: 50000 }, B: { level: 6, energy: 60000 }, C: { level: 8, energy: 900000 } });
    g.Memory.roomsUnderAttack = ['C'];
    assert.equal(share.spareEnergy(Object.values(g.Game.rooms)), 200000 + 10000);
});

test('energy: asked of allies only when our own spare can\'t cover the queue; never for a room under attack; one priority', () => {
    const { g, share } = shard({ A: { level: 8, energy: 50000 }, B: { level: 7, energy: 200000 }, C: { level: 8, energy: 10000 } });
    g.Memory.energyNeedRooms = ['B', 'A', 'C'];
    g.Memory.roomsUnderAttack = ['C'];
    const rooms = Object.values(g.Game.rooms);
    assert.deepEqual(plain(share.energyRequests(rooms, 1e6)), []);
    const short = share.energyRequests(rooms, 100000);
    assert.deepEqual(plain(short).map(r => [r.roomName, r.priority, r.amount]), [['B', 0.5, 50000], ['A', 0.5, 200000]]);
});

test('minerals: only what the shard\'s other rooms can\'t cover beyond their own lab stock; none for a room under attack', () => {
    const { g, share } = shard({ A: { level: 8, min: { X: 1000 } }, B: { level: 8, min: { X: 6000 } }, C: { level: 8 }, D: { level: 8 } });
    g.Memory.mineralNeed = { X: ['A', 'C', 'D'] };
    g.Memory.roomsUnderAttack = ['D'];
    // A wants 4,000, C 5,000; B spares 1,000: A part-covered (3,000 asked), C all; D not at all.
    const out = plain(share.mineralRequests(Object.values(g.Game.rooms)));
    assert.deepEqual(out.map(r => [r.roomName, r.resourceType, r.amount, r.priority]), [['A', 'X', 3000, 0.5], ['C', 'X', 5000, 0.5]]);
});

test('only resource and funnel requests reach the public segment, whatever else is requested', () => {
    const { raw, allies } = setup(undefined);
    allies.read();
    allies.simpleAllies.requestEcon({ credits: 1, sharableEnergy: 2 });
    allies.simpleAllies.requestRoom({ roomName: 'X' });
    allies.simpleAllies.requestDefense({ roomName: 'Y', priority: 1 });
    allies.simpleAllies.requestFunnel({ maxAmount: 5, goalType: 1 });
    allies.write();
    const out = JSON.parse(raw.segments[90]).requests;
    assert.deepEqual(Object.keys(out).sort(), ['funnel', 'resource']);
    assert.equal(out.funnel.length, 1);
});

test('funnel: the RCL6-7 room with a terminal nearest its next level', () => {
    const { g, share } = shard({ A: { level: 6, progress: 1000000, total: 3645000 }, B: { level: 7, progress: 10000000, total: 10935000 }, C: { level: 8 } });
    assert.deepEqual(plain(share.funnelRequests(Object.values(g.Game.rooms))), [{ maxAmount: 935000, goalType: 2, roomName: 'B' }]);
});

test('each ally\'s segment is digested into Memory.allySeen; unreadable ones are marked missed', () => {
    const { g, raw, allies } = setup({ username: 'kirk', id: 90, data: JSON.stringify({ requests: { resource: [{ roomName: 'W1N1' }, {}], econ: { credits: 5 } } }) });
    g.Game.time = 2;   // kirk's turn
    allies.read();
    assert.deepEqual(plain(g.Memory.allySeen.kirk.c), { resource: 2, econ: 1 });
    assert.equal(g.Memory.allySeen.kirk.d.econ.credits, 5);
    raw.foreignSegment = undefined;
    g.Game.time = 3;
    allies.read();
    assert.equal(g.Memory.allySeen.Digital.miss, 3);
});
