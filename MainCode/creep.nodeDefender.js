"use strict";
// creep.nodeDefender — guards a terminal node beside one of our rooms under attack (system.nodeDefense): kills what comes
// to break it, and stands by it until the watch ends.
//   - T3 ones are boosted at home first, BOOST_WAIT ticks at most.
//   - At the node it goes for the attackers near it as long as it and its teammates within CLOSE win the fight played out,
//     keeping range 3 of melee (combat.tactics.fight). It would not win: it keeps out of their reach (fallBack) near by,
//     shooting those that come after it, and with teammates coming up it does.
//   - On its way it fights only what is near and beaten, and gets away from the rest.
//   - Nobody there: within 3 of the node, off the tiles beside it.
const combat = require('combat.tactics');
const intel = require('combat.intel');
const skirmish = require('combat.skirmish');
const defense = require('system.nodeDefense');

const NEAR = 6;
const POST = 10;                  // tiles from the node an attacker is gone for
const CLOSE = 8;
const BOOST_WAIT = 300;

function fighter(t) { return (t.body || []).some(p => p.type === ATTACK || p.type === RANGED_ATTACK || p.type === HEAL || p.type === WORK); }
function wins(creep, foes, near) {
    // Begun against melee alone it is seen through: kiting pulls them apart, and one that broke off for that was run down.
    if (creep.memory.fighting && !foes.some(t => intel.assess(t).ranged > 0)) return true;
    const r = defense.outlook(near, foes);
    if (r.verdict === 'win' || (creep.memory.fighting && r.verdict !== 'lose')) return true;
    // With ranged ones among them several of ours, as fast as they are, keep off the melee and shoot (combat.tactics.fight): then
    // only their fire counts. Melee alone: fallBack keeps them at range 3 and shoots, and loses fewer.
    if (near.length < 2 || !foes.some(t => intel.assess(t).ranged > 0) || defense.slower(near, foes)) return false;
    const kited = skirmish.outlook(near, foes, 0, false).verdict;
    return creep.memory.fighting ? kited !== 'lose' : kited === 'win';
}
// Off the tiles beside the node: its walls leave few, and a new guard or the way past needs them.
function stand(creep, node) {
    const at = { pos: new RoomPosition(node.x, node.y, creep.room.name) }, d = creep.pos.getRangeTo(at.pos);
    if (d > 3) creep.travelTo(at.pos, { range: 3 });
    else if (d <= 1) combat.flee(creep, [Object.assign({ body: [] }, at)]);
}

function run(creep) {
    if (creep.spawning) return;
    const m = creep.memory, job = defense.jobOf(creep);
    if (!job) m.nodeOver = 1;
    else { delete m.nodeOver; m.nodeRoom = job.room; }
    m.contest = 1;                // it goes whatever the alert on a room (avoidDanger)
    if (job && m.nodeBoost && !m.guardBoostDone) {
        if (m.boostAt === undefined) m.boostAt = Game.time;
        if (creep.room.name === m.homeRoom && Game.time - m.boostAt < BOOST_WAIT) { if (require('creep.attackQuad').attackBoost(creep)) return; }
        m.guardBoostDone = true;
    }
    const there = !!job && creep.room.name === job.room, node = job && job.node;
    const foes = intel.roomIntel(creep.room).hostiles.filter(t => fighter(t) && (creep.pos.getRangeTo(t) <= NEAR ||
        (there && node && Math.max(Math.abs(t.pos.x - node.x), Math.abs(t.pos.y - node.y)) <= POST)));
    const team = defense.members(m.nodeHome).filter(c => c === creep || (!c.spawning && combat.worldRange(creep.pos, c.pos) <= CLOSE));
    // In its own room under attack the walls and the defenders do the fighting.
    const passing = !there && creep.room.controller && creep.room.controller.my && (Memory.roomsUnderAttack || []).includes(creep.room.name);
    if (foes.length && !passing && wins(creep, foes, team)) {
        m.fighting = 1;
        const focus = skirmish.focus(team, foes, m.foe) || foes.slice().sort((a, b) => creep.pos.getRangeTo(a) - creep.pos.getRangeTo(b))[0];
        m.foe = focus.id;
        combat.fight(creep, { focus, commit: true });
        return;
    }
    delete m.fighting;
    // Backing off or passing, it shoots whatever is in reach.
    const target = skirmish.focus([creep], foes, m.foe);
    if (target) m.foe = target.id; else delete m.foe;
    if (combat.fallBack(creep, job ? job.room : null, target)) return;
    if (!job) { require('creep.recall').recall(creep); return; }
    if (there && node) stand(creep, node);
    else creep.travelTo(new RoomPosition(node ? node.x : 25, node ? node.y : 25, job.room), { range: node ? 3 : 20 });
}

module.exports = { run, wins };
