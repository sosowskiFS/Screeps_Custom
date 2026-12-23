const test = require('node:test');
const assert = require('node:assert/strict');
const { harness } = require('./harness');

// shardX E19N44: a second storage miner stood at 32,34, the one corridor through the base.
function minerCase({ occupant, at = { x: 32, y: 34 } }) {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    let recalled = 0, travelled = 0;
    h.load('creep.recall').recall = () => { recalled++; };
    const flag = { pos: { x: 33, y: 35, roomName: 'R', lookFor: () => (occupant ? [occupant] : []) } };
    g.Game.flags = { RstorageMiner: flag };
    g.Game.getObjectById = () => null;
    const creep = { name: 'm', my: true, room: { name: 'R' }, pos: Object.assign({ roomName: 'R' }, at), ticksToLive: 600,
        memory: { priority: 'miner', jobSpecific: 'storageMiner', deathWarn: 44, ignoreTravel: true }, travelTo: () => { travelled++; }, harvest: () => g.OK,
        store: { getFreeCapacity: () => 100 } };
    return { creep, miner: h.load('creep.miner'), recalled: () => recalled, travelled: () => travelled };
}
const healthy = { my: true, memory: { priority: 'miner', jobSpecific: 'storageMiner', atSpot: true } };

test('a second miner for a tile with a healthy miner on it goes home to recycle, and stays recalled', () => {
    const c = minerCase({ occupant: healthy });
    c.miner.run(c.creep);
    assert.equal(c.recalled(), 1);
    assert.equal(c.travelled(), 0);
    assert.equal(c.creep.memory.surplus, 1);
    c.miner.run(c.creep);
    assert.equal(c.recalled(), 2);
});

test('a replacement walks to a tile held by a miner near death, or free: it is no spare', () => {
    let c = minerCase({ occupant: { my: true, memory: { priority: 'minerNearDeath', jobSpecific: 'storageMinerNearDeath', atSpot: true }, suicide: () => 0 } });
    c.miner.run(c.creep);
    assert.equal(c.recalled(), 0);
    assert.equal(c.travelled(), 1);
    c = minerCase({ occupant: null });
    c.miner.run(c.creep);
    assert.equal(c.recalled(), 0);
    assert.equal(c.travelled(), 1);
});

test('another job on the tile is not a duplicate', () => {
    const c = minerCase({ occupant: { my: true, memory: { priority: 'miner', jobSpecific: 'upgradeMiner', atSpot: true } } });
    c.miner.run(c.creep);
    assert.equal(c.recalled(), 0);
});

function pushCase(memory) {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    let moved = 0;
    const blocker = { my: true, memory, fatigue: 0, name: 'b', pos: { getDirectionTo: () => 1 }, move: () => { moved++; return g.OK; } };
    const { Traveler } = h.load('traveler');
    const next = { lookFor: () => [blocker] };
    Traveler.positionAtDirection = () => next;
    const creep = { pos: {} };
    return { pushed: Traveler.pushBlocker(creep, 1), moved: () => moved };
}

test('a miner walking to its flag can be swapped with; one at work, or a parked supplier, cannot', () => {
    assert.equal(pushCase({ priority: 'miner', ignoreTravel: true }).pushed, true, 'on its way');
    assert.equal(pushCase({ priority: 'miner', ignoreTravel: true, atSpot: true }).pushed, false, 'at work');
    assert.equal(pushCase({ priority: 'supplier', atSpot: true }).pushed, false);
    assert.equal(pushCase({ priority: 'farMiner' }).pushed, false, 'a far miner by its source is left alone');
});

function reachCase(under) {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    g.RoomPosition = function (x, y, roomName) {
        this.x = x; this.y = y; this.roomName = roomName;
        this.lookFor = type => (type === g.LOOK_CREEPS && x === 31 && y === 37 ? under : []);
    };
    g.Game.rooms.R = { name: 'R', getTerrain: () => ({ get: () => 0 }) };
    return h.load('room.reach');
}

test('a pile under a parked supplier is its own; under another parked creep it is still reachable from beside it', () => {
    const target = { pos: { x: 31, y: 37, roomName: 'R' } };
    const asker = { pos: { roomName: 'R', inRangeTo: () => false } };
    assert.equal(reachCase([{ my: true, memory: { priority: 'supplier', atSpot: true } }]).reachable(target, asker), false);
    assert.equal(reachCase([{ my: true, memory: { priority: 'miner', atSpot: true } }]).reachable(target, asker), true);
    assert.equal(reachCase([]).reachable(target, asker), true);
    const beside = { pos: { roomName: 'R', inRangeTo: () => true } };
    assert.equal(reachCase([{ my: true, memory: { priority: 'supplier', atSpot: true } }]).reachable(target, beside), true, 'already beside it');
});

test('a worker is never swapped onto a tile in a hostile\'s reach; a defender is', () => {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    let moved = 0;
    const blocker = { my: true, memory: { priority: 'repair' }, fatigue: 0, name: 'b', room: { name: 'R' }, pos: { getDirectionTo: () => 1 }, move: () => { moved++; return g.OK; } };
    const { Traveler } = h.load('traveler');
    Traveler.positionAtDirection = () => ({ lookFor: () => [blocker] });
    const tactics = h.load('combat.tactics');
    let unsafe = true;
    tactics.unsafeFor = () => unsafe;
    const creep = { pos: { x: 10, y: 10 } };
    assert.equal(Traveler.pushBlocker(creep, 1), false, 'the pusher stands in reach: the repairer stays put');
    unsafe = false;
    g.Game.time++;
    assert.equal(Traveler.pushBlocker(creep, 1), true);
    unsafe = true;
    blocker.memory = { priority: 'defender' };
    g.Game.time++;
    assert.equal(Traveler.pushBlocker(creep, 1), true, 'fighters see to themselves');
});


test('a far miner counts as parked only at its remote: at home it can be pushed off (the supplier on its tile)', () => {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    let moved = 0;
    const blocker = { my: true, memory: { priority: 'farMiner', destination: 'E32N38', homeRoom: 'E32N39' }, fatigue: 0, name: 'b',
        room: { name: 'E32N39' }, pos: { getDirectionTo: () => 1 }, move: () => { moved++; return g.OK; } };
    const { Traveler } = h.load('traveler');
    Traveler.positionAtDirection = () => ({ lookFor: () => [blocker] });
    h.load('combat.tactics').unsafeFor = () => false;
    assert.equal(Traveler.pushBlocker({ pos: {} }, 1), true, 'home room: swapped');
    blocker.room = { name: 'E32N38' };
    g.Game.time++;
    assert.equal(Traveler.pushBlocker({ pos: {} }, 1), false, 'at its remote source: parked');
});

// shardX E19N44: the new storage miner, a step from its tile (33,35), walked into the repairer working from it every
// tick for 100+ ticks: one step short, Traveler moved straight on and never swapped anyone.
function stepShort(onTile) {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    const { Traveler } = h.load('traveler');
    const said = [], moves = [];
    g.RoomPosition = function (x, y, roomName) { this.x = x; this.y = y; this.roomName = roomName; };
    const dest = new g.RoomPosition(33, 35, 'R');
    dest.lookFor = type => (type === g.LOOK_CREEPS ? onTile.filter(c => !c.power) : onTile.filter(c => c.power));
    Traveler.positionAtDirection = () => dest;
    const creep = { name: 'm', my: true, fatigue: 0, memory: {}, pos: { x: 32, y: 34, roomName: 'R', getRangeTo: () => 1, getDirectionTo: () => 4 },
        move: d => { moves.push(d); return g.OK; }, say: t => said.push(t) };
    return { result: Traveler.travelTo(creep, dest, {}), said, moves };
}

test('one step short of its tile it swaps our creep off it, or asks the operator to move', () => {
    let blockerMoved = 0;
    const repairer = { name: 'r', my: true, fatigue: 0, memory: { priority: 'repair' }, pos: { getDirectionTo: () => 8 }, move: () => { blockerMoved++; return 0; } };
    let c = stepShort([repairer]);
    assert.equal(blockerMoved, 1, 'the repairer is swapped off');
    assert.deepEqual(c.moves, [4]);
    assert.deepEqual(c.said, []);
    c = stepShort([{ power: true, my: true }]);
    assert.deepEqual(c.said, ['33;35'], 'the operator hears it (creep.baseOp: "x;y" said beside it)');
    // A parked worker on it (a supplier at its spot) is not pushed.
    blockerMoved = 0;
    stepShort([{ name: 's', my: true, fatigue: 0, memory: { priority: 'supplier', atSpot: true }, room: {}, pos: { getDirectionTo: () => 8 }, move: () => { blockerMoved++; return 0; } }]);
    assert.equal(blockerMoved, 0);
});

// shardX E19N44: the replacement stood in the base's one lane until the old miner died, 40-50 ticks at every change.
test('a miner near death goes once its replacement is beside its tile, not before, and not for another job', () => {
    const run = ({ x = 32, priority = 'minerNearDeath', job = 'storageMinerNearDeath', mine = 'miner' } = {}) => {
        const h = harness(), g = h.context;
        h.load('runtime.memory').ensureInitialized();
        let gone = 0;
        const old = { name: 'old', my: true, memory: { priority, jobSpecific: job, atSpot: true }, suicide: () => { gone++; return g.OK; } };
        g.Game.flags = { RstorageMiner: { pos: { x: 33, y: 35, lookFor: () => [old] } } };
        g.Game.getObjectById = () => null;
        const creep = { name: 'new', my: true, room: { name: 'R' }, ticksToLive: 1400, store: { getFreeCapacity: () => 50 }, travelTo: () => g.OK,
            pos: { x, y: 34, isNearTo: p => Math.max(Math.abs(p.x - x), Math.abs(p.y - 34)) <= 1 },
            memory: { priority: mine, jobSpecific: 'storageMiner', deathWarn: 60 } };
        h.load('creep.recall').recall = () => {};
        h.load('creep.miner').run(creep);
        return gone;
    };
    assert.equal(run(), 1, 'beside it: the old one goes');
    assert.equal(run({ x: 30 }), 0, 'still on its way: it works on');
    assert.equal(run({ priority: 'miner', job: 'storageMiner' }), 0, 'healthy: the new one is the spare');
    assert.equal(run({ job: 'upgradeMinerNearDeath' }), 0);
    assert.equal(run({ mine: 'minerNearDeath' }), 0, 'near death itself: no replacement');
});
