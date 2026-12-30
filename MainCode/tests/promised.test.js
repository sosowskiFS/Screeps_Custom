const test = require('node:test');
const assert = require('node:assert/strict');
const { harness, plain } = require('./harness');

const BEZOKA = ['E25N33', 'E26N33', 'E26N32', 'E21N34', 'E21N36', 'E22N38', 'E23N37', 'E27N36'];

function setup(shard = 'shardX') {
    const h = harness({ 'room.status': { open: () => true, accessible: () => true, noteBorderWalls() {} } }), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    g.Game.shard = { name: shard };
    g.Game.time = 1000;
    g.Game.gcl = { level: 50 };
    g.CREEP_CLAIM_LIFE_TIME = 600;
    g.BODYPART_COST = { move: 50, carry: 50, work: 100, attack: 80, ranged_attack: 150, heal: 250, claim: 600, tough: 10 };
    return { h, g, promised: h.load('system.promised') };
}
// A room of ours with these structures; destroyed ones are gone from the next look.
function own(g, name, types, busy) {
    const log = { unclaimed: 0, sites: 0 };
    const standing = [];
    for (const structureType of types) {
        const s = { structureType, destroy: () => { if (busy || structureType === 'terminalNode') return g.ERR_BUSY; standing.splice(standing.indexOf(s), 1); return g.OK; } };
        standing.push(s);
    }
    g.Game.rooms[name] = { name, standing, log, controller: { my: true, level: 3, unclaim: () => { log.unclaimed++; g.Game.rooms[name].controller.my = false; return g.OK; } },
        find: t => (t === g.FIND_STRUCTURES ? standing.slice() : t === g.FIND_MY_CONSTRUCTION_SITES ? [{ remove: () => log.sites++ }] : []) };
    return g.Game.rooms[name];
}

test('Bezoka\'s rooms are promised on shardX only', () => {
    const { g, promised } = setup();
    for (const name of BEZOKA) assert.equal(promised.promised(name), 'Bezoka');
    assert.equal(promised.promised('E26N31'), null);
    for (const shard of ['shard2', 'shard3', 'shardSeason']) {
        g.Game.shard = { name: shard };
        assert.equal(promised.promised('E26N32'), null, shard);
    }
});

test('a promised room of ours: torn down (its walls would shut them out), then unclaimed; its crew goes home', () => {
    const { h, g, promised } = setup();
    const room = own(g, 'E25N33', ['terminalNode', g.STRUCTURE_WALL, g.STRUCTURE_RAMPART, g.STRUCTURE_SPAWN, g.STRUCTURE_CONTAINER, g.STRUCTURE_ROAD, g.STRUCTURE_CONTROLLER]);
    const other = own(g, 'E26N31', [g.STRUCTURE_SPAWN]);
    let dead = 0;
    const suicide = () => { dead++; };
    g.Game.creeps = {
        miner: { memory: { priority: 'harvester', homeRoom: 'E25N33' }, suicide },
        helper: { memory: { priority: 'helper', homeRoom: 'E23N31', destination: 'E25N33' }, suicide },
        guard: { memory: { priority: 'roomGuard', homeRoom: 'E23N31', destination: 'E25N33' }, suicide },
        elsewhere: { memory: { priority: 'roomGuard', homeRoom: 'E28N31', destination: 'E26N31' }, suicide },
    };
    g.Memory.expansion = { t: 'E26N31', sp: 'E28N31', st: 'develop', since: 1, next: 1e9, bad: {}, more: [{ t: 'E25N33', sp: 'E23N31', st: 'develop', since: 1 }] };
    g.Memory.basePlan = { E25N33: {}, E26N31: {} };
    promised.run();
    assert.deepEqual(room.standing.map(s => s.structureType), ['terminalNode', g.STRUCTURE_CONTAINER, g.STRUCTURE_ROAD, g.STRUCTURE_CONTROLLER], 'the neutral terminal node is no obstacle');
    assert.equal(room.log.unclaimed, 0, 'what was destroyed goes at the end of the tick, while the room is still ours');
    h.load('system.expansion').run();
    assert.deepEqual(plain(h.load('system.expansion').jobs().map(j => j.t)), ['E26N31'], 'no longer built up');
    assert.equal(g.Game.creeps.helper.memory.destination, 'E23N31', 'helpers work at home');
    assert.equal(g.Game.creeps.guard.memory.guardRecall, 1);
    assert.equal(g.Game.creeps.elsewhere.memory.guardRecall, undefined);
    g.Game.time++;
    promised.run();
    g.Game.time++;
    promised.run();
    assert.equal(room.log.unclaimed, 1);
    assert.equal(dead, 1, 'only its own creeps go');
    assert.deepEqual(Object.keys(g.Memory.basePlan), ['E26N31']);
    assert.equal(other.log.unclaimed, 0);
    assert.equal(other.standing.length, 1);
    // The adoption check (every 100 ticks) doesn't take it up again, ours or not.
    room.controller.my = true;
    g.Game.time = 1100;
    h.load('system.expansion').run();
    assert.equal(h.load('system.expansion').job('E25N33'), undefined);
});

test('others\' creeps in the room: nothing can be destroyed, unclaimed all the same in the end', () => {
    const { h, g, promised } = setup();
    const room = own(g, 'E25N33', [g.STRUCTURE_WALL], true);
    promised.run();
    g.Game.time += h.load('system.bait').LEAVE_MAX - 1;
    promised.run();
    assert.equal(room.log.unclaimed, 0);
    g.Game.time++;
    promised.run();
    assert.equal(room.log.unclaimed, 1);
});

test('our RCL8 E26N32 on shard2 is not touched', () => {
    const { g, promised } = setup('shard2');
    const room = own(g, 'E26N32', [g.STRUCTURE_SPAWN]);
    promised.run();
    assert.equal(room.standing.length, 1);
    assert.equal(room.log.unclaimed, 0);
});

test('never claimed: no expansion candidate, no decoy, no remote; free or not', () => {
    const { h, g } = setup();
    const expansion = h.load('system.expansion'), bait = h.load('system.bait'), remote = h.load('system.remoteMining');
    const entry = { t: 1000, n: 2, c: [12, 26], s: [[6, 6], [31, 7]], m: [43, 38], p: 1 };
    const ctx = { mine: [], me: 'Montblanc', bad: {}, unseen: true };
    g.Memory.expandIntel = {};
    for (const name of BEZOKA) {
        assert.equal(expansion.invalidReason(name, entry, ctx), 'left to Bezoka');
        assert.equal(remote.ceded(name), true, 'no reservation of ours in their way');
    }
    assert.equal(expansion.invalidReason('E28N34', entry, ctx), null);
    // Decoys beside E26N31: E26N32 is not among them.
    g.Memory.expandIntel = { E26N32: { n: 2, t: 1 }, E25N31: { n: 2, t: 1 } };
    assert.deepEqual(plain(bait.report([{ r: 'E26N31', h: 'shard2:E32N33', e: 'E30N30', t: 100 }]).map(b => b.r)), ['E25N31']);
    // On another shard they are rooms like any other.
    g.Game.shard = { name: 'shard3' };
    assert.equal(expansion.invalidReason('E26N32', entry, ctx), null);
    assert.equal(remote.ceded('E26N32'), false);
});

test('a claimer sent there by a flag takes the flag down and goes; a decoy claimer gives the room up', () => {
    const { h, g } = setup();
    let claims = 0, dead = 0, removed = 0;
    const creep = memory => ({ memory, room: { name: 'E26N33', controller: {} }, owner: { username: 'Montblanc' }, pos: { isNearTo: () => true, x: 20, y: 20 }, ticksToLive: 500,
        getActiveBodyparts: () => 1, claimController: () => { claims++; return g.OK; }, suicide: () => { dead++; }, travelTo() {} });
    g.Game.flags.E23N31ClaimThis = { pos: { roomName: 'E26N33' }, remove: () => { removed++; } };
    h.load('creep.claimer').run(creep({ priority: 'claimer', homeRoom: 'E23N31', destination: 'E26N33' }));
    assert.deepEqual([claims, dead, removed], [0, 1, 1]);
    g.FIND_HOSTILE_CREEPS = 'FIND_HOSTILE_CREEPS';
    const xb = creep({ priority: 'xBait', homeRoom: 'E28N31', destination: 'E26N33', claim: 1, loaded: 1 });
    xb.room.find = () => [];
    h.load('creep.xBait').run(xb);
    assert.deepEqual([claims, dead], [0, 2]);
    assert.ok(g.Memory.bait.block.E26N33 > 1000);
});
