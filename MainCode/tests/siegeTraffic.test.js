// shardX W1N9 under Atanner's attack (tests/siegeW1N9): repairers and defenders getting to their places and staying there.
const test = require('node:test');
const assert = require('node:assert/strict');
const { world, cheb } = require('./siegeW1N9');

const REPAIRER = { work: 16, carry: 17, move: 17 }, DEFENDER = { ranged_attack: 33, move: 17 };
const roles = w => ({ defender: w.h.load('creep.combat').run, repair: w.h.load('creep.repair').run });
const at = c => c.pos.x + ',' + c.pos.y;
// Runs it; per creep: its tiles, and the steps that took it straight back to where it was two ticks before.
function watch(w, ticks, each) {
    const run = roles(w), trail = {}, back = {};
    for (const c of w.ours) { trail[c.name] = [at(c)]; back[c.name] = 0; }
    for (let i = 0; i < ticks; i++) {
        if (each) each(i);
        w.tick(run);
        for (const c of w.ours) {
            const t = trail[c.name];
            t.push(at(c));
            const n = t.length;
            if (n > 2 && t[n - 1] !== t[n - 2] && t[n - 1] === t[n - 3]) back[c.name]++;
            assert.equal(w.out(c), false, 'tick ' + i + ': ' + c.name + ' outside at ' + at(c));
        }
    }
    return { trail, back };
}
function underFire(w) {
    w.g.EVENT_ATTACK = 1;
    w.events.push({ event: 1, objectId: 'h0', data: { targetId: 'rampart28,12', damage: 1200 } });
}

test('more repairers than tiles by the wall under fire: whoever is there stays and works, nobody is put out of its place', () => {
    const w = world();
    underFire(w);
    const four = [[25, 12], [25, 11], [24, 11], [24, 12]].map(([x, y], i) => w.add('rep' + i, 'repair', x, y, REPAIRER, { energy: 850, memory: { hasBoosted: true } }));
    const { trail, back } = watch(w, 30);
    for (const c of four) assert.ok(back[c.name] <= 1, c.name + ' went to and fro: ' + trail[c.name].join(' '));
    const work = four.map(c => c.did.filter(d => d[0] === 'repair').length);
    assert.ok(work.filter(n => n >= 28).length >= 2, 'those in range repair every tick: ' + work);
    assert.ok(four.some(c => c.did.filter(d => d[1] === 'rampart28,12').length >= 28), 'the wall under fire first');
});

test('a repairer keeps off the tiles the defenders are to have, and one in the way changes places at once', () => {
    const w = world();
    underFire(w);
    const reps = [[27, 12], [26, 12]].map(([x, y], i) => w.add('rep' + i, 'repair', x, y, REPAIRER, { energy: 850, memory: { hasBoosted: true } }));
    const defs = [[25, 12], [25, 11], [24, 11]].map(([x, y], i) => w.add('def' + i, 'defender', x, y, DEFENDER));
    const { trail, back } = watch(w, 25);
    assert.ok(defs.every(d => d.memory.atSpot), 'on their posts: ' + defs.map(at));
    assert.ok(defs.filter(d => w.theirs.some(t => cheb(t.pos, d.pos) <= 4)).length >= 2, 'by the enemy: ' + defs.map(at));
    const posts = new Set(defs.map(at));
    for (const r of reps) {
        assert.ok(!posts.has(at(r)));
        assert.ok(back[r.name] <= 1, trail[r.name].join(' '));
        assert.ok(r.did.filter(d => d[0] === 'repair').length >= 15, r.name + ' works all the same: ' + r.did.length + ' ' + trail[r.name].join(' '));
    }
    // (One more as they pass each other on the way in.)
    for (const d of defs) {
        assert.ok(back[d.name] <= 2, d.name + ' ' + trail[d.name].join(' '));
        assert.equal(new Set(trail[d.name].slice(8)).size, 1, 'there to stay: ' + trail[d.name].join(' '));
    }
});

test('defenders with no way to a better post past those on theirs stay where they are', () => {
    const w = world();
    underFire(w);
    // 9846600: three on the wall, and three behind them in single file, for posts beyond.
    const defs = [[28, 11], [28, 12], [27, 12], [26, 12], [25, 11], [25, 12]].map(([x, y], i) => w.add('def' + i, 'defender', x, y, DEFENDER));
    const { trail, back } = watch(w, 60);
    for (const d of defs) assert.ok(back[d.name] <= 1, d.name + ' ' + trail[d.name].join(' '));
    const steps = defs.reduce((n, d) => n + trail[d.name].filter((t, i, all) => i && t !== all[i - 1]).length, 0);
    assert.ok(steps <= 20, steps + ' steps in 60 ticks');
});

test('the posts follow another group only once it stays the target: at once with nobody by the last one, later with a fight on', () => {
    const w = world(), combat = w.h.load('creep.combat');
    const [a, b] = [w.theirs[0], w.theirs[1]];
    Object.assign(a.pos, { x: 31, y: 13 }); Object.assign(b.pos, { x: 5, y: 15 });
    for (const t of w.theirs.slice(2)) Object.assign(t.pos, { x: 32, y: 13 });
    const focus = f => { w.g.Game.time++; w.h.load('runtime.cache').current(); return combat.postFocus(w.room, f).id; };
    w.add('def', 'defender', 28, 12, DEFENDER);
    assert.equal(focus(a), a.id);
    for (let i = 0; i < 10; i++) assert.equal(focus(i % 2 ? a : b), a.id, 'one stepping in and out turns nobody round');
    let n = 0;
    while (focus(b) !== b.id) assert.ok(++n < 40);
    assert.ok(n >= 10 && n <= 16, n + ' ticks with the fight on');
    assert.equal(focus(b), b.id);
    n = 0;
    while (focus(a) !== a.id) assert.ok(++n < 40);
    assert.ok(n <= 3, n + ' ticks with nobody by the last group');
});

test('a spare defender out of range stays put as the attackers trade places', () => {
    const w = world(), combat = w.h.load('creep.combat'), d = w.add('def', 'defender', 10, 10, DEFENDER);
    const posts = [{ x: 10, y: 10, hits: 7e6 }, { x: 11, y: 14, hits: 7e6 }];
    const intel = w.h.load('combat.intel').roomIntel(w.room);
    for (const [x, y] of [[6, 16], [5, 15], [6, 16], [5, 16]]) {
        w.g.Game.time++;
        const plan = combat.planPosts(w.room, posts, Object.assign({}, intel, { threats: [] }), { id: 'f', pos: new w.Pos(x, y) });
        assert.equal(plan.get(d.id).x + ',' + plan.get(d.id).y, '10,10', 'attacker at ' + x + ',' + y);
    }
});

test('spare defenders leave the repairers the tiles they need by the wall under fire', () => {
    const w = world();
    underFire(w);
    // 9848279: six defenders and two repairers for 28,12, which is repaired inside the ring only from 25,11 and 25,12.
    const defs = [[28, 11], [28, 12], [27, 12], [26, 12], [25, 11], [25, 12]].map(([x, y], i) => w.add('def' + i, 'defender', x, y, DEFENDER));
    const reps = [[23, 11], [22, 11]].map(([x, y], i) => w.add('rep' + i, 'repair', x, y, REPAIRER, { energy: 850, memory: { hasBoosted: true } }));
    watch(w, 30);
    const done = reps.map(r => r.did.filter(d => d[1] === 'rampart28,12').length);
    assert.ok(done.every(n => n >= 15), 'both on it: ' + done + ' at ' + reps.map(at) + ' defenders ' + defs.map(at));
    assert.ok(defs.filter(d => d.memory.atSpot && w.theirs.some(t => cheb(t.pos, d.pos) <= 4)).length >= 3, defs.map(at).join(' '));
});
