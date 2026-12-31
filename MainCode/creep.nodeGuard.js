// creep.nodeGuard — the escort of a creep at a terminal node (creep.nodeStriker, system.attackDrain): T3-boosted
// RANGED_ATTACK + HEAL, made for the guards the target's owner has in a node room (memory.nodeRoom): one creep, or a team
// where one alone can't win (memory.team, memory.of: how many).
//   - Boosted at home first, every part (creep.attackQuad.attackBoost); a team sets out together and walks as one, the one
//     in the node room or out longest leading (together): replacements come to those at the node. Then to its room by the striker's route.
//   - A fight is weighed with the teammates within CLOSE of it. Apart, it keeps away and goes to them. The first in reach
//     lets the others come up before it goes on.
//   - Armed creeps there: it goes for them as long as it wins the fight played out with who is there (wins:
//     combat.skirmish.outlook), the nearest to the striker first unless one is in reach, up to them when none has ATTACK,
//     from range 3 and stepping off when one does (combat.tactics.fight). On its way it fights only what is near.
//   - It would not win: it keeps out of their reach like the striker (combat.tactics.avoidDanger), shooting those that come after it.
//   - Nobody armed about: beside the striker, healing it if it is hurt, and off the tiles beside the node, which the striker
//     needs, shooting the node from there. No striker there: by the node, shooting it all the same.
const attack = require('system.attackQuads');
const drain = require('system.attackDrain');
const combat = require('combat.tactics');
const intel = require('combat.intel');
const skirmish = require('combat.skirmish');

const NEAR = 6;               // on its way: fights what is this close
const SIDE = 2;               // tiles from the striker with nothing to do
const CLOSE = 5;              // teammates this near fight along
const GAP = 3;                // the leader waits for one further behind
const FAR = 50;               // ...unless it is this far (a replacement on its way): both go on to meet
const GATHER = 600;           // ticks a team is waited for at home

// Built to fight, whatever is left of it: with its weapons shot off it heals them back, so it is finished off.
function fighter(t) { return (t.body || []).some(p => p.type === ATTACK || p.type === RANGED_ATTACK || p.type === HEAL); }
function range(a, b) { return a.pos.getRangeTo(b.pos || b); }
// Would they beat all of them? One begun goes on unless it is losing (memory.fighting), with the team still whole.
function wins(creep, foes, near = [creep]) {
    const r = skirmish.outlook(near, foes, 0, true);
    return creep.memory.fighting && near.length >= (creep.memory.of || 1) ? r.verdict !== 'lose' : r.verdict === 'win' && r.ticks < drain.FIGHT_TICKS;
}
// Its team, itself included, those still in the spawn too.
function mates(creep) {
    const m = creep.memory;
    if (!(m.of > 1)) return [creep];
    return attack.members(m.destination).filter(c => c === creep || (!c.pending && c.pos && c.memory.attackRole === 'nodeGuard' && c.memory.team === m.team && c.memory.nodeRoom === m.nodeRoom && !c.memory.attackRecall));
}
function apart(a, b) { return combat.worldRange(a.pos, b.pos); }
// Who leads: one in the node room already, then the one out longest. (By name alone, shard X E23N52, 2026-12-28: a pair at the
// node went home to meet its replacement, just spawned, and their striker was killed.)
function ahead(nodeRoom) {
    const there = c => (c.room.name === nodeRoom ? 0 : 1), life = c => c.ticksToLive || 1500;
    return (a, b) => there(a) - there(b) || life(a) - life(b) || (a.name < b.name ? -1 : 1);
}
// Walking as one, on the way and to find each other again. True: it handled its move.
function together(creep, team) {
    const m = creep.memory, others = team.filter(c => c !== creep && !c.spawning);
    const home = c => c.spawning || c.room.name === m.homeRoom;
    if (m.of > 1 && home(creep) && team.every(home) && Game.time - (m.gather || (m.gather = Game.time)) < GATHER && (team.length < m.of || team.some(c => c.spawning || !c.memory.guardBoostDone))) {
        combat.parkAtHome(creep);
        return true;
    }
    if (!others.length) return false;
    const lead = others.concat(creep).sort(ahead(m.nodeRoom))[0];
    if (lead !== creep) {
        if (apart(creep, lead) <= 1 && creep.room.name === lead.room.name) return creep.room.name !== m.nodeRoom;
        if (creep.room.name === m.nodeRoom && lead.room.name === m.nodeRoom && apart(creep, lead) <= CLOSE - 1) return false;
        creep.travelTo(lead, { range: 1, movingTarget: true, routeCallback: drain.routeCallback(m.homeRoom, m.destination) });
        return true;
    }
    // It waits off the border: the other comes over it. (Not outside for one in there already.)
    if (creep.room.name !== m.nodeRoom && others.some(c => c.room.name === m.nodeRoom)) return false;
    if (others.some(c => apart(creep, c) > GAP && apart(creep, c) < FAR)) { clearNode(creep, null); return creep.room.name !== m.nodeRoom || others.some(c => c.room.name !== m.nodeRoom); }
    return false;
}
function striker(creep) {
    let best = null;
    for (const c of attack.members(creep.memory.destination)) {
        const m = c.memory;
        if (c.pending || c.spawning || !c.pos || m.attackRole !== 'nodeStriker' || m.nodeRoom !== creep.memory.nodeRoom || m.attackRecall) continue;
        if (!best || c.room.name === creep.room.name) best = c;
    }
    return best;
}
// True if it healed from range, which leaves it no shot this tick (a heal beside it does).
function mend(creep, friend) {
    if (!creep.getActiveBodyparts(HEAL)) return false;
    if (creep.hits < creep.hitsMax && !(friend && friend.hits / friend.hitsMax < creep.hits / creep.hitsMax)) { creep.heal(creep); return false; }
    if (!friend || friend.hits >= friend.hitsMax || friend.room.name !== creep.room.name) return false;
    const d = range(creep, friend);
    if (d <= 1) creep.heal(friend); else if (d <= 3) { creep.rangedHeal(friend); return true; }
    return false;
}
// The one to go for: of those in reach the one it finishes soonest, else the nearest to the striker (to itself without).
function pick(creep, foes, friend, team) {
    const near = skirmish.focus(team, foes, creep.memory.foe);
    if (near) return near;
    const from = friend && friend.room.name === creep.room.name ? friend : creep;
    return foes.slice().sort((a, b) => range(from, a) - range(from, b) || range(creep, a) - range(creep, b))[0];
}
// Off the tiles beside the node (often there is only one), and off the border.
function clearNode(creep, node) {
    const { x, y } = creep.pos, edge = (a, b) => a < 1 || b < 1 || a > 48 || b > 48;
    if (!(node && range(creep, node) <= 1) && !edge(x, y)) return false;
    const terrain = Game.map.getRoomTerrain(creep.room.name);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        if ((!dx && !dy) || edge(x + dx, y + dy) || terrain.get(x + dx, y + dy) & TERRAIN_MASK_WALL) continue;
        const to = new RoomPosition(x + dx, y + dy, creep.room.name);
        if (node && node.pos.getRangeTo(to) <= 1) continue;
        creep.move(creep.pos.getDirectionTo(to));
        return true;
    }
    return false;
}

function run(creep) {
    if (creep.spawning) return;
    const m = creep.memory, o = attack.order(m.destination);
    const job = o && o.strike && o.strike.rooms[m.nodeRoom], over = m.attackRecall || !job;
    m.contest = 1;   // it goes whatever the alert on a room (avoidDanger)
    if (!over && require('creep.attackQuad').attackBoost(creep)) return;
    const there = creep.room.name === m.nodeRoom, friend = striker(creep);
    const foes = intel.roomIntel(creep.room).hostiles.filter(t => fighter(t) && ((there && !over) || range(creep, t) <= NEAR));
    const team = mates(creep), near = team.filter(c => c === creep || (!c.spawning && apart(creep, c) <= CLOSE));
    if (foes.length) {
        if (wins(creep, foes, near)) {
            m.fighting = 1;
            const focus = pick(creep, foes, friend, near);
            m.foe = focus.id;
            // The one in front stands and shoots until the others are up: chasing one that backs off, it alone was ever in
            // reach of it.
            const d = range(creep, focus);
            if (d <= 3 && near.some(c => c !== creep && (c.room.name !== creep.room.name || range(c, focus) > 3)) && !intel.assess(focus).melee) {
                combat.act(creep, creep.room, focus);
                clearNode(creep, null);
            } else combat.fight(creep, { focus, commit: true });
            return;
        }
        delete m.fighting;
        if (combat.avoidDanger(creep, over ? null : m.nodeRoom)) { combat.act(creep, creep.room, skirmish.focus([creep], foes, m.foe)); return; }
    } else { delete m.fighting; delete m.foe; }
    const used = mend(creep, friend);
    if (over) { require('creep.recall').recall(creep); return; }
    if (together(creep, team)) return;
    const node = o.nodes && o.nodes[m.nodeRoom] && o.nodes[m.nodeRoom].n;
    if (!there) {
        creep.travelTo(new RoomPosition(node ? node.x : 25, node ? node.y : 25, m.nodeRoom), { range: node ? 3 : 20, routeCallback: drain.routeCallback(m.homeRoom, m.destination) });
        return;
    }
    const standing = drain.nodeIn(creep.room);
    if (standing && !used && range(creep, standing) <= 3 && creep.getActiveBodyparts(RANGED_ATTACK)) creep.rangedAttack(standing);
    if (friend && friend.room.name === m.nodeRoom) {
        const hurt = friend.hits < friend.hitsMax;
        if (range(creep, friend) > (hurt ? 1 : SIDE)) creep.travelTo(friend, { range: hurt ? 1 : SIDE, maxRooms: 1, movingTarget: true });
        // Beside the node it stays only to heal a striker that is at it already.
        else if (!hurt || !standing || range(friend, standing) > 1) clearNode(creep, standing);
        return;
    }
    if (standing && range(creep, standing) > 3) creep.travelTo(standing, { range: 3, maxRooms: 1 });
    else clearNode(creep, standing);
}

module.exports = { run, wins, mates };
