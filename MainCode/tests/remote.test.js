const test = require('node:test');
const assert = require('node:assert/strict');
const { harness, plain } = require('./harness');

// Home E5N5 with storage; rooms around it described only by Memory.remoteIntel.
// PathFinder is mocked: round-trip cost grows with room distance (and per-source extras).
function world(extraCost = {}) {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    g.BODYPART_COST = { move: 50, carry: 50, attack: 80, work: 100 };
    g.CARRY_CAPACITY = 50;
    const coords = name => { const m = /^([WE])(\d+)([NS])(\d+)$/.exec(name); return [(m[1] === 'W' ? -1 : 1) * +m[2], (m[3] === 'N' ? -1 : 1) * +m[4]]; };
    const distance = (a, b) => { const [ax, ay] = coords(a), [bx, by] = coords(b); return Math.max(Math.abs(ax - bx), Math.abs(ay - by)); };
    g.Game.map = { getRoomStatus: () => ({ status: 'normal' }), getRoomLinearDistance: distance };
    g.PathFinder = { search: (origin, goal) => {
        const target = goal.pos;
        const cost = 25 * distance(origin.roomName, target.roomName) + (extraCost[target.roomName + ':' + target.x] || 0);
        return { cost, path: new Array(cost).fill(0), incomplete: false };
    } };
    g.Game.flags = {};
    g.RoomPosition = function (x, y, roomName) {
        this.x = x; this.y = y; this.roomName = roomName;
        this.createFlag = name => {
            // Like the real engine: flags can only be created in rooms with vision.
            if (!g.Game.rooms[roomName]) throw new Error('Could not access room ' + roomName);
            if (g.Game.flags[name]) return g.ERR_NAME_EXISTS;
            g.Game.flags[name] = { name, pos: { x, y, roomName }, remove() { delete g.Game.flags[name]; } };
            return name;
        };
    };
    const home = { name: 'E5N5', controller: { my: true }, storage: { pos: { x: 25, y: 25, roomName: 'E5N5' } }, energyCapacityAvailable: 5600 };
    const intel = (room, sources, extra = {}) => { g.Memory.remoteIntel = g.Memory.remoteIntel || {}; g.Memory.remoteIntel[room] = Object.assign({ t: 1, s: sources, c: 1 }, extra); };
    return { h, g, home, intel, remote: h.load('system.remoteMining') };
}

test('planner keeps sources that stay well net-positive after their creeps, nearest first', () => {
    const { g, home, intel, remote } = world({ 'E6N5:40': 40, 'E5N6:20': 2 });
    assert.equal(remote.muleCapacity(5600), 1250, '25 CARRY at full energy (no ATTACK part)');
    intel('E6N5', [['a', 10, 10], ['b', 40, 40]]);   // adjacent: round trips 56 and 136
    intel('E5N6', [['c', 20, 20]]);                  // adjacent: round trip 60
    intel('E7N5', [['far', 5, 5]]);                  // two rooms away: round trip 106
    intel('E5N3', [['x', 5, 5]], { r: 'rival' });    // reserved by a player
    intel('E4N4', [['sk', 5, 5]], { k: 1 });         // keeper room
    intel('E6N6', [['own', 5, 5]], { o: 'rival' });  // owned
    remote.planHome(home);
    const plan = plain(g.Memory.remotePlan.E5N5.list).map(e => e.id);
    assert.deepEqual(plan, ['a', 'c', 'far', 'b']);

    g.Memory.remotePlan = {};
    const small = Object.assign({}, home, { energyCapacityAvailable: 1300 }); // 13 pairs = 650 carry -> trip <= 76
    remote.planHome(small);
    // Smaller mules: the farther sources now get several mules each and still return well over half.
    assert.deepEqual(plain(g.Memory.remotePlan.E5N5.list).map(e => e.id), ['a', 'c', 'far', 'b']);
    assert.deepEqual(plain(remote.haul(1300, 136)), { mules: 3, pairs: 11 });
    assert.equal(remote.worthMining(1300, 200, 1), false, 'too far: more than 3 mules, or under half the output left');
});

test('a source another home already mines (plan or manual flag) is left alone', () => {
    const { g, home, intel, remote } = world();
    intel('E6N5', [['a', 10, 10], ['b', 30, 30]]);
    g.Memory.remotePlan = { E7N5: { t: 1, list: [{ r: 'E6N5', id: 'a', x: 10, y: 10, trip: 20 }] } };
    g.Game.flags.E7N4FarMining = { name: 'E7N4FarMining', pos: { x: 30, y: 30, roomName: 'E6N5' } };
    remote.planHome(home);
    assert.deepEqual(plain(g.Memory.remotePlan.E5N5.list), []);
});

test('mining nodes come from the plan, with no flags; old auto flags are retired and their creeps moved to the node', () => {
    const { g, home, intel, remote } = world();
    intel('E6N5', [['a', 10, 10], ['b', 40, 40]]);
    g.Game.rooms.E6N5 = { name: 'E6N5' };
    // A hand-placed flag on b: left to its own creeps, not planned again.
    g.Game.flags.E5N5FarMining = { name: 'E5N5FarMining', pos: { x: 40, y: 40, roomName: 'E6N5' } };
    // An old auto flag on a, with its miner.
    let removed = false;
    g.Game.flags.E5N5FarMining2 = { name: 'E5N5FarMining2', pos: { x: 10, y: 10, roomName: 'E6N5' }, remove: () => { removed = true; delete g.Game.flags.E5N5FarMining2; } };
    g.Memory.remoteAuto = { E5N5: { E5N5FarMining2: 'a' } };
    g.Game.creeps = { m: { memory: { priority: 'farMiner', homeRoom: 'E5N5', targetFlag: 'E5N5FarMining2' } } };
    remote.planHome(home);
    assert.deepEqual(plain(remote.nodes('E5N5')).map(n => n.id), ['a'], 'b is under a hand-placed flag');
    remote.applyPlan(home);
    assert.equal(removed, true, 'the auto flag is retired');
    assert.ok(g.Game.flags.E5N5FarMining, 'the hand-placed flag stays');
    const m = g.Game.creeps.m.memory;
    assert.equal(m.targetFlag, undefined);
    assert.deepEqual([m.node.id, m.node.r, m.node.x], ['a', 'E6N5', 10], 'its miner now works the node');
    // The resolver gives roles a flag-like target.
    const t = remote.target(g.Game.creeps.m);
    assert.deepEqual([t.pos.roomName, t.pos.x, t.pos.y], ['E6N5', 10, 10]);
    assert.equal(t.room, g.Game.rooms.E6N5);
    t.remove();
    assert.equal(remote.isDisabled('E6N5'), true, 'removing a node backs the room off');
});

test('an armed player raises a short alert, cleared once the room is seen clear after the hold; alerts in a row hold longer, never past MAX_HOLD', () => {
    const { g, remote } = world();
    g.Game.time = 1000;
    remote.noteIncident('E6N5', 'miner attacked by rival');
    g.Game.time = 1050;
    remote.noteIncident('E6N5', 'still here'); // same alert: the hold runs from the last sighting
    let st = g.Memory.remoteStatus.E6N5;
    assert.equal(st.strikes, 1);
    assert.equal(st.until, 1050 + remote.HOLD_BASE);
    assert.equal(remote.isDisabled('E6N5'), true);
    assert.equal(remote.needsProbe('E6N5'), true, 'out of sight: a scout or the observer looks');

    // In sight with no hostiles before the hold is over: still on alert.
    const room = { name: 'E6N5', controller: {}, find: () => [] };
    g.Game.rooms.E6N5 = room;
    g.Game.time = 1060;
    remote.inspectRoom(room);
    assert.equal(remote.isDisabled('E6N5'), true, 'clear, but only 10 ticks after their last sighting');
    assert.equal(remote.needsProbe('E6N5'), false, 'in sight: nothing more to send');
    g.Game.time = 1100;
    remote.inspectRoom(room);
    assert.equal(remote.isDisabled('E6N5'), false, 'seen clear after the hold: back to work');

    // Back soon after: a second alert in a row holds twice as long; then up to MAX_HOLD, no further.
    g.Game.time = 1500;
    remote.noteIncident('E6N5', 'again');
    st = g.Memory.remoteStatus.E6N5;
    assert.equal(st.strikes, 2);
    assert.equal(st.until, 1500 + 2 * remote.HOLD_BASE);
    for (let n = 0; n < 6; n++) {
        g.Game.time += 200;
        remote.noteIncident('E6N5', 'again');
    }
    assert.equal(st.until - g.Game.time, remote.MAX_HOLD);
    // A long quiet spell starts the count again.
    g.Game.time += remote.RECENT + 1;
    remote.noteIncident('E6N5', 'later');
    assert.equal(g.Memory.remoteStatus.E6N5.strikes, 1);
    // Never out of the plan for it.
    assert.equal(remote.hold(99), remote.MAX_HOLD);
});

test('a room claimed by another player is disabled on sight', () => {
    const { g, remote } = world();
    g.Game.time = 10;
    remote.inspectRoom({ name: 'E6N5', controller: { owner: { username: 'rival' } }, find: () => [] });
    assert.equal(remote.isDisabled('E6N5'), true);
    assert.match(g.Memory.remoteStatus.E6N5.reason, /claimed by rival/);
});

test('scouts are requested for unknown or due-for-check rooms, never for observer homes', () => {
    const { g, home, intel, remote } = world();
    g.Game.time = 100;
    g.Game.cpu.bucket = 9000;
    const targets = remote.scoutTargets('E5N5');
    assert.equal(targets.length, 24, 'nothing known yet: every room within 2');
    assert.ok(['E4N4', 'E5N4', 'E6N6'].every(r => targets.slice(0, 8).includes(r)), 'adjacent rooms first');
    assert.equal(remote.needsScout(home), true);

    for (const room of targets) intel(room, [], { t: 100 });
    assert.equal(remote.needsScout(home), false, 'fresh intel everywhere');

    remote.noteIncident('E6N5', 'test');
    g.Game.time = 102;
    assert.deepEqual(plain(remote.scoutTargets('E5N5')), ['E6N5'], 'a room on alert out of sight: watched at once');

    g.Memory.observerList = { E5N5: ['obs'] };
    assert.equal(remote.needsScout(home), false, 'observer homes check with the observer');
    assert.equal(remote.observeRequest('E5N5'), 'E6N5', 'every other tick');
});

test('a remote on alert sends its workers home to wait and gets no new creeps; seen clear, it is staffed again', () => {
    const { h, g, remote } = world();
    const tactics = h.load('combat.tactics');
    g.Game.time = 50;
    const moves = [];
    const creep = { room: { name: 'E5N6', find: () => [] }, pos: { x: 20, y: 20, roomName: 'E5N6' },
        memory: { homeRoom: 'E5N5' }, travelTo: target => moves.push(target.roomName || target.pos.roomName), move() {} };
    g.Game.rooms.E5N5 = { name: 'E5N5', storage: { pos: { x: 25, y: 25, roomName: 'E5N5' } } };
    g.Game.rooms.E5N6 = creep.room;
    assert.equal(tactics.avoidDanger(creep, 'E6N5'), false, 'no alert: it goes on to work');
    remote.noteIncident('E6N5', 'attacked by rival');
    assert.equal(remote.isDisabled('E6N5'), true);
    g.Game.time++;
    assert.equal(tactics.avoidDanger(creep, 'E6N5'), true, 'on alert: home');
    assert.deepEqual(moves, ['E5N5']);
    // A reserver taking a contested room goes all the same.
    moves.length = 0;
    creep.memory.contest = 1;
    assert.equal(tactics.avoidDanger(creep, 'E6N5'), false);
    delete creep.memory.contest;
    // Claimed, or reserved, by another player (last seen so): nothing to do there.
    for (const seen of [{ o: 'rival' }, { r: 'rival' }]) {
        g.Memory.remoteIntel = { E6N5: Object.assign({ t: 50, s: [], c: 1 }, seen) };
        assert.equal(remote.workable('E6N5'), false);
    }
    g.Memory.remoteIntel = { E6N5: { t: 50, s: [], c: 1, r: 'Invader' } };
    assert.equal(remote.workable('E6N5'), true, 'an Invader reservation is ours to break');
    g.Game.rooms.E6N5 = { name: 'E6N5', controller: { reservation: { username: 'rival' } }, find: () => [] };
    assert.equal(remote.workable('E6N5'), false);
    g.Game.rooms.E6N5.controller = { reservation: { username: 'Montblanc' } };
    assert.equal(remote.workable('E6N5'), true);
    delete g.Game.rooms.E6N5;
    // Its miner died there and a mule is short: nothing new for it while on alert.
    g.Memory.FarRoomsUnderAttack = []; g.Memory.FarClaimerNeeded = {};
    g.Memory.remotePlan = { E5N5: { t: 1, list: [{ r: 'E6N5', id: 'a', x: 10, y: 10, trip: 136 }] } };
    const far = h.load('spawn.BuildFarCreeps');
    const room = { name: 'E5N5', energyCapacityAvailable: 1300 };
    const out = [{ memory: { priority: 'farMule', homeRoom: 'E5N5', node: { id: 'a', r: 'E6N5' } } }];
    assert.equal(far.nodeJob(room, out, false, false), null, 'on alert: no miner, no more mules');
    g.Game.time = g.Memory.remoteStatus.E6N5.until;
    assert.equal(far.nodeJob(room, out, false, false), null, 'hold over, not yet seen clear');
    remote.inspectRoom({ name: 'E6N5', controller: { reservation: { username: 'Montblanc' } }, find: () => [] });
    assert.equal(far.nodeJob(room, out, false, false).role, 'farMiner', 'seen clear: staffed again');
    moves.length = 0;
    assert.equal(tactics.avoidDanger(creep, 'E6N5'), false, 'and its workers go back');
});

test('round trips are cached and a large first plan spreads its path searches over ticks', () => {
    const { g, home, intel, remote } = world();
    let searches = 0;
    const search = g.PathFinder.search;
    g.PathFinder.search = (...args) => { searches++; return search(...args); };
    const rooms = ['E6N5', 'E5N6', 'E4N5', 'E5N4', 'E6N6', 'E4N4'];
    rooms.forEach((room, i) => intel(room, [['s' + i, 10, 10], ['t' + i, 20, 20]]));
    g.Game.time = 10;
    remote.planHome(home);
    assert.equal(searches, 10, 'capped at 10 new searches per tick');
    assert.equal(g.Memory.remotePlan.E5N5.list.length, 9, 'partial plan already usable');
    assert.ok(g.Memory.remotePlan.E5N5.t < 10, 'marked for an early follow-up');
    remote.planHome(home);
    assert.equal(searches, 12, 'only the two remaining sources are searched');
    remote.planHome(home);
    assert.equal(searches, 12, 'fully cached');
});

test('scouting: every room within 2 at first; reserved and owned rooms only rarely again; observers ask for the nearest due room', () => {
    const { g, intel, remote } = world();
    g.Game.time = 100;
    const due = () => remote.scoutTargets('E5N5');
    assert.equal(due().length, 24, 'nothing known: all 24 rooms within 2');
    assert.equal(g.Game.map.getRoomLinearDistance('E5N5', due()[0]), 1, 'nearest first');
    for (const r of due()) intel(r, [['s' + r, 10, 10]], { t: 100 });
    intel('E6N5', [['x', 1, 1]], { t: 100, r: 'rival' });
    intel('E7N7', [['y', 1, 1]], { t: 100, o: 'rival' });
    assert.equal(due().length, 0, 'all fresh');
    g.Game.time = 100 + 20000;
    assert.ok(due().includes('E5N6') && !due().includes('E6N5') && !due().includes('E7N7'), 'free rooms first');
    g.Game.time = 100 + 30000;
    assert.ok(due().includes('E6N5') && !due().includes('E7N7'), 'reserved rooms after 30000');
    g.Game.time = 100 + 50000;
    assert.ok(due().includes('E7N7'), 'owned rooms after 50000');
    assert.equal(remote.observeRequest('E5N5'), due()[0], 'an observer home looks at the nearest due room');
});

test('nodes are staffed without flags: a miner, the mules its trip needs, the reserver, guards when attacked', () => {
    const { h, g } = world();
    g.Memory.FarRoomsUnderAttack = []; g.Memory.FarClaimerNeeded = {};
    const far = h.load('spawn.BuildFarCreeps');
    g.Memory.remotePlan = { E5N5: { t: 1, list: [{ r: 'E6N5', id: 'a', x: 10, y: 10, trip: 136 }] } };
    const room = { name: 'E5N5', energyCapacityAvailable: 1300 };
    const creeps = [];
    const add = (priority, extra = {}) => creeps.push({ memory: Object.assign({ priority, homeRoom: 'E5N5', node: { id: 'a', r: 'E6N5' } }, extra) });
    const job = () => { const j = far.nodeJob(room, creeps, false, false); return j && j.role; };
    assert.equal(job(), 'farMiner');
    add('farMiner');
    assert.equal(job(), 'farMule');
    add('farMule'); add('farMule');
    assert.equal(job(), 'farMule', 'a 136-tick trip at 1300 energy needs 3 mules');
    add('farMule');
    assert.equal(job(), null, 'fully staffed; no reserver needed yet');
    g.Memory.FarClaimerNeeded.E6N5 = true;
    assert.equal(job(), 'farClaimer');
    g.Memory.FarRoomsUnderAttack.push('E6N5');
    const guard = far.nodeJob(room, creeps, false, false);
    assert.equal(guard.role, 'farGuard');
    assert.equal(guard.node.r, 'E6N5');
    assert.equal(far.nodeJob(room, creeps, false, true) && far.nodeJob(room, creeps, false, true).role, 'farGuard', 'the first two nodes survive a 50mCap');
});

test('a remote a whitelisted player reserves, owns or works is left to them: out of the plan, creeps recalled, nothing sent', () => {
    for (const how of ['reserves', 'owns', 'works']) {
        const { h, g, home, intel, remote } = world();
        g.Game.time = 5000;
        g.Memory.whiteList = ['Bezoka'];
        g.Memory.FarRoomsUnderAttack = ['E6N5']; g.Memory.FarClaimerNeeded = { E6N5: true };
        g.Memory.remoteLost = { E6N5: { h: 'E5N5', by: 'rival', t: 4990 } };
        intel('E6N5', [['a', 10, 10]]); intel('E5N6', [['c', 20, 20]]);
        remote.planHome(home);
        const rooms = () => plain(g.Memory.remotePlan.E5N5.list).map(e => e.r).sort().join();
        assert.equal(rooms(), 'E5N6,E6N5');
        const c = { pos: { x: 40, y: 40 } };
        if (how === 'reserves') c.reservation = { username: 'Bezoka', ticksToEnd: 3000 };
        if (how === 'owns') c.owner = { username: 'Bezoka' };
        const miner = { owner: { username: 'Bezoka' }, pos: { x: 11, y: 10 }, body: [{ type: g.WORK, hits: 100 }] };
        const room = g.Game.rooms.E6N5 = { name: 'E6N5', controller: c,
            find: t => (t === g.FIND_HOSTILE_CREEPS && how === 'works' ? [miner] : t === g.FIND_SOURCES ? [{ id: 'a', pos: { x: 10, y: 10 } }] : []) };
        const reserver = { name: 'r', memory: { priority: 'farClaimer', destination: 'E6N5', homeRoom: 'E5N5', node: { id: 'a', r: 'E6N5', x: 10, y: 10 } }, room,
            ticksToLive: 500, attackController: () => assert.fail('never worn down'), reserveController: () => assert.fail('never reserved'), suicide() {}, travelTo() {} };
        let recalled = 0;
        h.load('creep.recall').recall = () => { recalled++; };
        remote.inspectRoom(room);
        assert.equal(rooms(), 'E5N6', how);
        assert.equal(g.Memory.FarRoomsUnderAttack.length, 0, 'no guards');
        assert.equal(g.Memory.FarClaimerNeeded.E6N5, undefined, 'no reserver');
        assert.equal(g.Memory.remoteLost.E6N5, undefined, 'no harasser');
        assert.equal(remote.isDisabled('E6N5'), false);
        remote.planHome(home);
        assert.equal(rooms(), 'E5N6', 'nor planned again');
        assert.equal(remote.cutOff(reserver), true, 'its miners and haulers go home');
        h.load('creep.farMining').run(reserver);
        assert.equal(recalled, 2);
    }
    // One of theirs passing through a room we reserved, or an enemy's reservation: as before.
    const { g, remote } = world();
    g.Memory.whiteList = ['Bezoka'];
    g.Game.rooms.E6N5 = { name: 'E6N5', controller: { pos: { x: 40, y: 40 }, reservation: { username: 'Montblanc' } },
        find: () => [{ owner: { username: 'Bezoka' }, pos: { x: 11, y: 10 }, body: [{ type: g.WORK, hits: 100 }] }] };
    assert.equal(remote.ceded('E6N5'), false);
    g.Game.time++;
    g.Game.rooms.E6N5 = { name: 'E6N5', controller: { pos: { x: 40, y: 40 }, reservation: { username: 'rival' } }, find: () => [] };
    assert.equal(remote.ceded('E6N5'), false);
});

test('a controller walled in all round: the reserver comes with an ATTACK part, and one without goes at once', () => {
    const { h, g } = world();
    g.OBSTACLE_TYPES = ['constructedWall', 'spawn', 'extension'];
    g.TERRAIN_MASK_WALL = 1;
    const far = h.load('spawn.BuildFarCreeps');
    const at = (x, y, type) => ({ structureType: type, pos: { x, y }, hits: 2100 });
    // Terrain walls but for 21,20 and 21,21.
    const structures = [at(21, 20, g.STRUCTURE_WALL)];
    const c = { pos: { x: 20, y: 20 } };
    const room = g.Game.rooms.E6N5 = { name: 'E6N5', controller: c, getTerrain: () => ({ get: (x, y) => (x === 21 && y >= 20 ? 0 : 1) }),
        find: t => (t === g.FIND_STRUCTURES ? structures.slice() : []) };
    assert.equal(far.controllerWalled('E6N5'), false, 'a way in at 21,21');
    g.Game.time++;
    structures.push(at(21, 21, g.STRUCTURE_WALL));
    assert.equal(far.controllerWalled('E6N5'), true);
    assert.equal(far.controllerWalled('E9N9'), false, 'not in sight, nothing noted');
    // One already there with nothing to break it.
    g.Memory.whiteList = [];
    h.load('combat.tactics').avoidDanger = () => false;
    h.load('creep.breach').breach = creep => { creep.memory.breachId = 'w'; return false; };
    const calls = [];
    const creep = { name: 'r', room, memory: { priority: 'farClaimer', destination: 'E6N5', homeRoom: 'E5N5' }, ticksToLive: 400, pos: { x: 30, y: 30 }, saying: undefined,
        reserveController: () => g.ERR_NOT_IN_RANGE, suicide: () => calls.push('suicide'), travelTo: () => calls.push('travel') };
    h.load('traveler').Traveler.talkers = () => [];
    h.load('creep.farMining').run(creep);
    assert.equal(calls.join(), 'suicide');
    assert.equal(g.Memory.remoteIntel.E6N5.cw, g.Game.time);
});

test('alerts are forgotten 3,000 quiet ticks on, seen or not; old long back-offs are cut to MAX_HOLD', () => {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    const remote = h.load('system.remoteMining');
    g.Game.time = 100000;
    g.Memory.remoteStatus = {
        OLD: { strikes: 99, last: 90000, until: 90200 },        // quiet 10,000: forgotten
        LEGACY: { strikes: 12, last: 99500, until: 149500 },    // a 50,000-tick back-off from before
        RECENT: { strikes: 3, last: 98000, until: 98400 },      // only 2,000 quiet
    };
    remote.expireStrikes();
    assert.equal(Object.keys(g.Memory.remoteStatus).sort().join(), 'LEGACY,RECENT');
    assert.equal(g.Memory.remoteStatus.LEGACY.until, 99500 + remote.MAX_HOLD);
    assert.equal(remote.isDisabled('LEGACY'), true, 'still needs seeing clear once');
    g.Game.time = 99500 + remote.MAX_HOLD;
    remote.inspectRoom({ name: 'LEGACY', controller: {}, find: () => [] });
    assert.equal(remote.isDisabled('LEGACY'), false);
});

test('a node in a room of ours (a shardX decoy mined as a remote) is mined but gets no reserver', () => {
    const { h, g } = world();
    g.Memory.FarRoomsUnderAttack = []; g.Memory.FarClaimerNeeded = { E6N5: true };
    const far = h.load('spawn.BuildFarCreeps');
    g.Memory.remotePlan = { E5N5: { t: 1, list: [{ r: 'E6N5', id: 'a', x: 10, y: 10, trip: 136 }] } };
    const room = { name: 'E5N5', energyCapacityAvailable: 1300 };
    const creeps = [];
    const add = priority => creeps.push({ memory: { priority, homeRoom: 'E5N5', node: { id: 'a', r: 'E6N5' } } });
    add('farMiner'); add('farMule'); add('farMule'); add('farMule');
    const job = () => { const j = far.nodeJob(room, creeps, false, false); return j && j.role; };
    assert.equal(job(), 'farClaimer', 'a neutral remote: reserved');
    g.Game.rooms.E6N5 = { name: 'E6N5', controller: { my: true } };
    assert.equal(job(), null, 'ours: no reserver');
});

// shardX W1N9: every room round it was its own decoys or another player's, so it mined no remote.
test('a shardX bait room of ours is recorded and planned as a remote; other rooms of ours are not', () => {
    const { g, home, remote } = world();
    g.Game.shard = { name: 'shardX' };
    g.Memory.bait = { rooms: { E6N5: { t: 'E5N5' } } };
    g.FIND_SOURCES = 'FIND_SOURCES';
    const room = (name, extra) => Object.assign({ name, controller: { my: true, owner: { username: 'Montblanc' } },
        find: type => (type === g.FIND_SOURCES ? [{ id: name + 's', pos: { x: 10, y: 10 } }] : []) }, extra);
    g.Memory.remoteIntel = {};
    remote.recordIntel(room('E6N5'));
    remote.recordIntel(room('E4N5'));
    assert.equal(g.Memory.remoteIntel.E4N5, undefined, 'an ordinary room of ours is a home');
    assert.equal(g.Memory.remoteIntel.E6N5.o, undefined, 'the bait room: no owner to rule it out');
    remote.planHome(home);
    assert.deepEqual(plain(g.Memory.remotePlan.E5N5.list).map(e => e.id), ['E6N5s']);
    g.Game.shard = { name: 'shard2' };
    g.Memory.remoteIntel = {};
    remote.recordIntel(room('E6N5'));
    assert.equal(g.Memory.remoteIntel.E6N5, undefined, 'bait rooms exist on shardX only');
});

test('a reserver for a remote whose controller was found walled off carries an ATTACK part', () => {
    const { h, g } = world();
    g.BODYPART_COST = { claim: 600, move: 50, attack: 80, CLAIM: 600, MOVE: 50, ATTACK: 80 };
    const far = h.load('spawn.BuildFarCreeps');
    const plain = far.getClaimerBuild(1300);
    const walled = far.getClaimerBuild(1300, true);
    assert.ok(!plain.includes(g.ATTACK));
    assert.ok(walled.includes(g.ATTACK) && walled.includes(g.CLAIM), JSON.stringify(walled));
    assert.ok(walled.filter(p => p === g.MOVE).length >= walled.filter(p => p !== g.MOVE).length, 'a MOVE per part');
});

// Shard2 at E49N33 (home H): west of it a respawn zone. N: walled north but open to H.
function zoneWorld() {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    const exits = {
        H: { 1: 'N', 7: 'Z', 3: 'E' }, N: { 5: 'H', 7: 'ZN', 1: 'NN' }, Z: { 3: 'H', 1: 'ZN' }, ZN: { 3: 'N', 5: 'Z' }, E: { 7: 'H', 3: 'FE' }, FE: { 7: 'E' }, NN: { 5: 'N' },
    };
    const zone = new Set(['Z', 'ZN', 'NN']);
    g.Game.map = { describeExits: r => exits[r], getRoomLinearDistance: () => 1,
        getRoomStatus: r => ({ status: zone.has(r) ? 'respawn' : 'normal' }) };
    return { h, g, zone, status: h.load('room.status'), remote: h.load('system.remoteMining') };
}
const wallRoom = (g, name, tiles) => ({ name, find: () => tiles.map(([x, y]) => ({ pos: { x, y } })) });

test('a respawn zone is out of reach by its status, with or without walls of its own; a room walled on another side is fine', () => {
    const { g, status, remote } = zoneWorld();
    status.noteBorderWalls(wallRoom(g, 'N', [[20, 0], [21, 0]]));
    status.noteBorderWalls(wallRoom(g, 'H', [[0, 5], [0, 6]]));
    assert.equal(g.Memory.borderWalls.N.s, 'N');
    assert.equal(g.Memory.borderWalls.H.s, 'W');
    assert.equal(remote.reachable('H', 'Z'), false, 'the zone itself');
    assert.equal(remote.reachable('H', 'ZN'), false, 'no walls of its own there: the status tells');
    assert.equal(remote.reachable('H', 'N'), true, 'walled on its far side only');
    assert.equal(remote.reachable('H', 'E'), true);
});

test('border walls alone cut a way the status cache has not caught up with, and their end opens it again', () => {
    const { g, zone, status, remote } = zoneWorld();
    zone.clear();
    g.Game.time = 100;
    assert.equal(remote.reachable('H', 'FE'), true);
    const walls = wallRoom(g, 'E', [[49, 10]]);
    status.noteBorderWalls(walls);
    assert.equal(remote.reachable('H', 'FE'), false, 'E is walled on its east: nothing past it');
    assert.equal(remote.reachable('H', 'E'), true);
    status.noteBorderWalls(wallRoom(g, 'E', []));
    assert.equal(g.Memory.borderWalls.E, undefined);
    assert.equal(remote.reachable('H', 'FE'), true, 'the zone is over');
    // Never seen again: forgotten, in case the zone ended unseen.
    status.noteBorderWalls(walls);
    g.Game.time += 40000;
    assert.equal(remote.reachable('H', 'FE'), true);
});

test('walls inside the room do not count', () => {
    const { g, status } = zoneWorld();
    status.noteBorderWalls(wallRoom(g, 'E', [[1, 1], [48, 48], [20, 20]]));
    assert.equal(g.Memory.borderWalls, undefined);
});

test('a far creep cut off from its work goes home to recycle; one that can reach it, or is in the room, carries on', () => {
    const { h, g, remote } = zoneWorld();
    let recalled = 0;
    h.load('creep.recall').recall = () => { recalled++; };
    g.RoomPosition = function (x, y, roomName) { this.x = x; this.y = y; this.roomName = roomName; };
    const creep = (dest, at) => ({ name: 'c', room: { name: at }, memory: { homeRoom: 'H', node: { id: 's', r: dest, x: 5, y: 5 } } });
    assert.equal(remote.cutOff(creep('Z', 'H')), true);
    assert.equal(recalled, 1);
    assert.equal(remote.cutOff(creep('N', 'H')), false);
    assert.equal(remote.cutOff(creep('Z', 'Z')), false, 'already inside');
    assert.equal(recalled, 1);
});

// shardX E22N31: declaimed, reclaimed, and still out of the plan 39,000 ticks after its last attack.
function decoyCase(strikes = 6) {
    const w = world();
    const { g } = w;
    g.Game.shard = { name: 'shardX' };
    g.Memory.bait = { rooms: { E6N5: { t: 'E5N5' } } };
    g.Game.time = 100000;
    g.Memory.remoteStatus = { E6N5: { strikes, last: 99000, until: 148000, reason: 'attacked by rival' } };
    g.Memory.remotePlan = { E5N5: { t: 99990, list: [] }, E9N9: { t: 99990, list: [] } };
    const room = { name: 'E6N5', controller: { my: true }, find: () => [] };
    g.Game.rooms.E6N5 = room;
    return Object.assign(w, { room });
}

test('a decoy of ours quiet for 500 ticks is mined again, whatever its strikes, and homes in range replan at once', () => {
    const { g, room, remote, intel, home } = decoyCase(141);
    assert.equal(remote.isDisabled('E6N5'), true);
    remote.inspectRoom(room);
    assert.equal(remote.isDisabled('E6N5'), false);
    assert.equal(g.Memory.remoteStatus.E6N5, undefined);
    assert.ok(g.Game.time - g.Memory.remotePlan.E5N5.t >= 2000, 'its neighbour replans on its next turn');
    assert.equal(g.Memory.remotePlan.E9N9.t, 99990, 'a home out of range does not');
    intel('E6N5', [['a', 10, 10]], { b: 1 });
    remote.planHome(home);
    assert.deepEqual(plain(g.Memory.remotePlan.E5N5.list).map(e => e.id), ['a']);
});

test('not while the attack is recent, and not for a room that is not a decoy of ours', () => {
    let c = decoyCase();
    c.g.Memory.remoteStatus.E6N5.last = c.g.Game.time - 100;
    c.remote.inspectRoom(c.room);
    assert.ok(c.g.Memory.remoteStatus.E6N5, 'attacked 100 ticks ago');
    c = decoyCase();
    c.g.Memory.bait = { rooms: {} };
    c.room.controller = {};
    c.remote.inspectRoom(c.room);
    assert.ok(c.g.Memory.remoteStatus.E6N5, 'a neutral remote keeps its back-off');
    c = decoyCase();
    c.room.controller = { owner: { username: 'rival' } };
    c.remote.inspectRoom(c.room);
    assert.ok(c.g.Memory.remoteStatus.E6N5, 'declaimed and taken: not ours');
});

test('a decoy is not charged for a reserver in the worth-mining sum', () => {
    const { remote } = world();
    assert.ok(remote.netGain(2300, 150, 1, true) > remote.netGain(2300, 150, 1, false));
});

test('a room in sight with no hostile leaves the under-attack list; one with hostiles, or out of sight, stays', () => {
    const { g, remote } = world();
    g.Game.time = 500;
    g.Memory.FarRoomsUnderAttack = ['QUIET', 'HOT', 'UNSEEN'];
    g.Game.rooms.QUIET = { name: 'QUIET', find: () => [] };
    g.Game.rooms.HOT = { name: 'HOT', find: () => [{ owner: { username: 'rival' } }] };
    assert.equal(remote.clearQuietAttacks(), 1);
    assert.deepEqual(plain(g.Memory.FarRoomsUnderAttack), ['HOT', 'UNSEEN']);
});


// shardX E32N45: E32N46 is one room north and 7 rooms round by road (no shared open edge).
test('scouting skips a nearby room that is far round by road, or has no way at all', () => {
    const { harness } = require('./harness');
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    g.Memory.remoteIntel = {};
    g.Game.map.getRoomLinearDistance = () => 1;
    g.Game.map.findRoute = (from, to) => (to === 'E32N46' ? new Array(7).fill({ room: 'x' }) : to === 'E31N46' ? -2 : [{ room: to }]);
    const remote = h.load('system.remoteMining');
    const targets = remote.scoutTargets('E32N45');
    assert.ok(!targets.includes('E32N46'), '7 rooms round');
    assert.ok(!targets.includes('E31N46'), 'no route at all');
    assert.ok(targets.includes('E32N44'));
});

test('a far scout skips a target with no way there, and one it cannot reach in its time', () => {
    const { harness } = require('./harness');
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    g.RoomPosition = function (x, y, roomName) { return { x, y, roomName }; };
    const remote = h.load('system.remoteMining');
    let rooms = { A: Infinity, B: 2 };
    remote.routeLength = (from, to) => rooms[to];
    remote.recordIntel = () => {};
    h.load('system.badRooms').record = () => {};
    const moves = [];
    const creep = { name: 's', room: { name: 'H' }, memory: { priority: 'farScout', homeRoom: 'H', targets: ['A', 'B'] },
        travelTo: p => { moves.push(p.roomName); return g.OK; }, suicide: () => {} };
    g.Memory.remoteIntel = { H: { t: g.Game.time } };
    const scout = h.load('creep.farScout');
    scout.run(creep);
    assert.deepEqual(creep.memory.targets.slice(), ['B'], 'no way to A: skipped');
    scout.run(creep);
    assert.deepEqual(moves, ['B']);
    g.Game.time += 1000;   // well past 75 a room
    scout.run(creep);
    assert.deepEqual(creep.memory.targets.slice(), [], 'out of time for B: skipped');
});

test('a room worth mining that a player off the whitelist reserves is contested (harassed), not planned, on alert or not; whitelisted ones are left alone', () => {
    const { g, home, intel, remote } = world();
    g.Memory.whiteList = ['friend'];
    intel('E6N5', [['a', 10, 10]]);                                  // free
    intel('E5N6', [['k', 20, 20], ['k2', 30, 30]], { r: 'rival', t: 7 });  // reserved by a rival
    intel('E4N5', [['f', 20, 20]], { r: 'friend' });                 // reserved by a whitelisted player
    intel('E4N4', [['inv', 20, 20]], { r: 'Invader' });              // Invader reservation: planned as before
    remote.planHome(home);
    assert.deepEqual(plain(g.Memory.remotePlan.E5N5.list).map(e => e.id).sort(), ['a', 'inv']);
    assert.deepEqual(Object.keys(g.Memory.remoteLost), ['E5N6']);
    assert.deepEqual(plain(g.Memory.remoteLost.E5N6), { h: 'E5N5', n: 0, c: 1, p: g.Game.time, by: 'rival', res: 1, t: 7 });
    // On alert, however many in a row: still contested, and a free room stays in the plan (only its spawning waits).
    g.Memory.remoteLost = {};
    g.Memory.remoteStatus = { E5N6: { strikes: 9, last: g.Game.time, until: g.Game.time + 400 },
        E6N5: { strikes: 9, last: g.Game.time, until: g.Game.time + 400 } };
    remote.planHome(home);
    assert.deepEqual(Object.keys(g.Memory.remoteLost), ['E5N6']);
    assert.deepEqual(plain(g.Memory.remotePlan.E5N5.list).map(e => e.id).sort(), ['a', 'inv']);
});

test('hands-off rooms (shardSeason E14S21 and E13S21, left to QzarSTB) are never planned; only on that shard', () => {
    const { g, home, intel, remote } = world();
    home.name = 'E15S21';
    home.storage.pos.roomName = 'E15S21';
    intel('E14S21', [['q', 22, 40]]);
    intel('E13S21', [['q2', 25, 25]]);
    intel('E16S21', [['p', 20, 20]]);
    g.Game.shard = { name: 'shardSeason' };
    remote.planHome(home);
    const rooms = g.Memory.remotePlan.E15S21.list.map(e => e.r);
    assert.ok(rooms.includes('E16S21'), JSON.stringify(rooms));
    assert.ok(!rooms.includes('E14S21') && !rooms.includes('E13S21'), 'E14S21 and E13S21 left alone on shardSeason');
    g.Game.shard = { name: 'shard2' };
    g.Memory.remoteTrips = {};
    remote.planHome(home);
    assert.ok(g.Memory.remotePlan.E15S21.list.some(e => e.r === 'E14S21'), 'other shards unaffected');
    assert.ok(g.Memory.remotePlan.E15S21.list.some(e => e.r === 'E13S21'), 'E13S21 too');
});

test('only armed player creeps raise an alert: not a healer alone, not Invaders', () => {
    const { h, g, remote } = world();
    const intel = h.load('combat.intel');
    const room = { name: 'E6N5', controller: {}, find: () => [] };
    const healer = { owner: { username: 'rival' } }, ranger = { owner: { username: 'rival' } }, invader = { owner: { username: 'Invader' } };
    intel.assess = c => ({ dps: c === healer ? 0 : 10 });
    const view = threats => () => ({ threats, players: threats.some(c => c.owner.username !== 'Invader'), verdict: 'lose' });
    intel.roomIntel = view([healer]);
    remote.inspectRoom(room);
    assert.equal(remote.isDisabled('E6N5'), false, 'a healer alone');
    intel.roomIntel = view([invader]);
    remote.inspectRoom(room);
    assert.equal(remote.isDisabled('E6N5'), false, 'Invaders: the guards');
    intel.roomIntel = () => ({ threats: [ranger], players: true, verdict: 'win' });
    remote.inspectRoom(room);
    assert.equal(remote.isDisabled('E6N5'), false, 'our guards there win');
    intel.roomIntel = view([healer, ranger]);
    remote.inspectRoom(room);
    assert.equal(remote.isDisabled('E6N5'), true);
    assert.match(g.Memory.remoteStatus.E6N5.reason, /attacked by rival/);
});

test('a scout sent to a remote on alert stays in it, kiting, until the all-clear, then goes on', () => {
    const { h, g, remote } = world();
    const tactics = h.load('combat.tactics');
    let threatened = false;
    tactics.escape = () => threatened;
    h.load('system.badRooms').record = () => {};
    const scout = h.load('creep.farScout');
    g.Game.time = 500;
    remote.noteIncident('E6N5', 'attacked by rival');
    const moves = [];
    const creep = { name: 's', room: { name: 'E6N5' }, pos: { x: 2, y: 20 }, memory: { homeRoom: 'E5N5', targets: ['E6N5', 'E7N5'] },
        travelTo: target => moves.push([target.roomName, target.x]), suicide() {} };
    remote.recordIntel = () => {};
    scout.run(creep);
    assert.deepEqual(plain(creep.memory.targets), ['E6N5', 'E7N5'], 'stays on it');
    assert.deepEqual(moves, [['E6N5', 25]], 'in from the edge');
    moves.length = 0;
    creep.pos = { x: 20, y: 20 };
    scout.run(creep);
    assert.deepEqual(moves, [], 'in place: waits');
    threatened = true;
    scout.run(creep);
    assert.deepEqual(moves, [], 'kited (escape) instead');
    // All clear: on to the next room.
    threatened = false;
    g.Game.time = g.Memory.remoteStatus.E6N5.until;
    g.Memory.remoteStatus.E6N5.clear = g.Game.time;
    scout.run(creep);
    assert.deepEqual(plain(creep.memory.targets), ['E7N5']);
});
