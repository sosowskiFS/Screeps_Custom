const test = require('node:test');
const assert = require('node:assert/strict');
const { harness, plain } = require('./harness');

// A home with one remote under attack; what guard does the spawner order?
function spawnGuard({ threat, energyCap = 12900 } = {}) {
    const h = harness(), g = h.context;
    const orders = [];
    g.StructureSpawn = class { spawnCreep(body, name, opts) { orders.push({ body: plain(body), memory: opts.memory }); return g.OK; } };
    h.load('runtime.memory').ensureInitialized();
    h.load('spawn.state');
    g.BODYPART_COST = { move: 50, carry: 50, work: 100, attack: 80, ranged_attack: 150, heal: 250, claim: 600, tough: 10 };
    g.CARRY_CAPACITY = 50;
    g.isSpawnBusy = () => false;
    g.setSpawnBusy = () => {};
    g.RESOURCE_ENERGY = 'energy';
    const room = { name: 'H', energyCapacityAvailable: energyCap, controller: { my: true, level: 8 },
        storage: { id: 'storage', store: { energy: 200000 } }, find: () => [] };
    g.Game.rooms.H = room;
    const spawn = Object.assign(new g.StructureSpawn(), { name: 'S1', id: 'S1', room, spawning: null, pos: { x: 25, y: 25, roomName: 'H', isNearTo: () => false } });
    g.Memory.CurrentRoomEnergy = [1000000];
    g.Game.flags.HFarGuard = { name: 'HFarGuard', pos: { x: 25, y: 25, roomName: 'R1' } };
    g.Memory.FarRoomsUnderAttack = ['R1'];
    if (threat) g.Memory.remoteThreat = { R1: Object.assign({ t: g.Game.time }, threat) };
    h.load('spawn.BuildFarCreeps').run(spawn, room, 0);
    return { h, g, orders: orders.filter(o => o.memory.priority === 'farGuard'), verdictFor: h.load('combat.intel').verdictFor };
}
const count = (body, part) => body.filter(p => p === part).length;

test('war mode is gone: no empire switch, no ToggleWar flag, the old flag value is cleared', () => {
    const h = harness();
    h.context.Memory.warMode = true;
    h.load('runtime.memory').ensureInitialized();
    assert.equal(h.context.Memory.warMode, undefined);
});

test('guards for invaders are sized to beat the recorded force, like guards for players', () => {
    const { h, g, orders } = spawnGuard({ threat: { d: 200, h: 50, e: 3000, p: 0 } });
    assert.equal(orders.length, 1);
    const body = orders[0].body;
    // Played out (combat.intel.simulate): its front RANGED_ATTACK going as it is hit, out at 35% of its hits.
    const intel = h.load('combat.intel');
    const plan = h.load('spawn.BuildFarCreeps').guardPlanFor({ d: 200, h: 50, e: 3000, p: 0 }, 12900);
    assert.equal(plan.body.join(), body.join(), 'the planned body');
    const sim = intel.simulate(Array(plan.count).fill(intel.simFighter({ body })), [intel.simFighter({ dps: 200, heal: 50, ehp: 3000 })], { floor: 0.35 });
    assert.ok(sim.win && sim.ticks <= 50, 'wins, within 50 ticks');
    assert.equal(count(body, g.TOUGH) + count(body, g.ATTACK), 0, 'a kiter, not the fixed default body');
});

test('a force nothing affordable can beat gets no guard (not fed); no recorded force gets the default', () => {
    assert.equal(spawnGuard({ threat: { d: 2000, h: 600, e: 40000, p: 0 } }).orders.length, 0);
    const { g, orders } = spawnGuard();
    assert.equal(orders.length, 1);
    assert.ok(count(orders[0].body, g.HEAL) === 1 && orders[0].body.length <= 26, 'small default guard, not a war-size one');
});

test('fights are played out with front parts lost as hits go (shardX E18N44: Kalgen\'s two guardians)', () => {
    const { h, g } = spawnGuard();
    const intel = h.load('combat.intel');
    const far = h.load('spawn.BuildFarCreeps');
    const fill = (n, t) => Array(n).fill(t);
    const guardian = hits => intel.simFighter({ body: [].concat(fill(10, g.MOVE), fill(5, g.RANGED_ATTACK), fill(5, g.HEAL)), hits });
    const ours = hits => intel.simFighter({ body: [].concat(fill(22, g.RANGED_ATTACK), fill(23, g.MOVE), [g.HEAL]), hits });
    // On the totals a win (220 damage against 120 healing); played out, its damage fades below their healing.
    assert.equal(intel.simulate([ours(4600)], [guardian(2000), guardian(2000)], { floor: 0.35, goal: 'focus' }).win, false,
        'both guardians full and together: not taken on');
    // Replay tick 8769022: one guardian at 610 hits, the other off shooting at it (it healed only itself). It used to
    // back off here, on the room's totals; played out (the harasser's commit: margin 1, out at 35%) it finishes it.
    const commit = { floor: 0.35, goal: 'focus', margin: 1, arrive: [0, 8], near: [0, 6] };
    const sim = intel.simulate([ours(3946)], [guardian(610), guardian(2000)], commit);
    assert.ok(sim.win && sim.ticks < 10, 'finishes the 610-hit guardian');
    // The other one beside it, healing it in full: not a fight this guard wins.
    assert.equal(intel.simulate([ours(3946)], [guardian(610), guardian(2000)], Object.assign({}, commit, { arrive: [0, 0], near: [0, 0] })).win, false);
    // Sized for both: a pair of guards that wins inside 50 ticks.
    const plan = far.guardPlanFor({ d: 100, h: 120, e: 4000 }, 12900);
    assert.equal(plan.count, 2);
    const one = intel.simFighter({ body: plan.body });
    const won = intel.simulate([one, one], [guardian(2000), guardian(2000)], { floor: 0.35 });
    assert.ok(won.win && won.ticks <= 50, 'the pair beats both guardians, played out');
});
