// The creeps at the terminal nodes (creep.nodeStriker) against guards sent after them: shardX E24N51, 2026-12-27. Kalgen's
// guards: 19 RANGED_ATTACK, 6 HEAL, 25 MOVE unboosted; they go for the nearest of ours in their room and keep 3 tiles off it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { harness } = require('./harness');

const TARGET = 'E23N51', HOME = 'E24N49', ROOM = 'E24N51';
const real = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'terrain-E24N51.json'), 'utf8')).terrain;
const xy = name => { const m = /^E(\d+)N(\d+)$/.exec(name); return [+m[1], -m[2]]; };
const nameOf = (x, y) => 'E' + x + 'N' + -y;
const DIRS = [[0, 0], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]];
const wall = (room, x, y) => {
    if (room === ROOM) return +real[y * 50 + x] & 1;
    // The rooms around: open ground, their borders with the real one as it has them.
    const [dx, dy] = [xy(room)[0] - xy(ROOM)[0], xy(room)[1] - xy(ROOM)[1]];
    if (dx === 0 && dy === -1 && y === 49) return +real[0 * 50 + x] & 1;
    if (dx === 0 && dy === 1 && y === 0) return +real[49 * 50 + x] & 1;
    if (dx === 1 && dy === 0 && x === 0) return +real[y * 50 + 49] & 1;
    if (dx === -1 && dy === 0 && x === 49) return +real[y * 50] & 1;
    return 0;
};
const swamp = (room, x, y) => (room === ROOM ? +real[y * 50 + x] & 2 : 0);
class Matrix {
    constructor() { this.data = new Uint8Array(2500); }
    get(x, y) { return this.data[x * 50 + y]; }
    set(x, y, v) { this.data[x * 50 + y] = v; }
    clone() { const m = new Matrix(); m.data.set(this.data); return m; }
}
class Pos {
    constructor(x, y, roomName) { Object.assign(this, { x, y, roomName }); }
    getRangeTo(o) { o = o.pos || o; return o.roomName === this.roomName ? Math.max(Math.abs(o.x - this.x), Math.abs(o.y - this.y)) : Infinity; }
    inRangeTo(o, r) { return this.getRangeTo(o) <= r; }
    isNearTo(o) { return this.getRangeTo(o) <= 1; }
    getDirectionTo(o, y) {
        const p = typeof o === 'number' ? { x: o, y } : o.pos || o;
        const [X, Y] = p.roomName ? xy(p.roomName) : xy(this.roomName), [A, B] = xy(this.roomName);
        return DIRS.findIndex(([a, b]) => a === Math.sign(p.x + X * 50 - this.x - A * 50) && b === Math.sign(p.y + Y * 50 - this.y - B * 50));
    }
}
// Over several rooms at once: every tile in one grid, the borders one step apart (an exit tile counts as on both sides).
function search(from, goals, o = {}) {
    goals = [].concat(goals).map(v => (v.pos ? v : { pos: v, range: 0 }));
    const X = p => xy(p.roomName)[0] * 50 + p.x, Y = p => xy(p.roomName)[1] * 50 + p.y;
    const at = goals.map(v => [X(v.pos), Y(v.pos), v.range]);
    const gap = (x, y, v) => Math.max(Math.abs(x - v[0]), Math.abs(y - v[1])) - v[2];
    const done = (x, y) => (o.flee ? at.every(v => gap(x, y, v) >= 0) : at.some(v => gap(x, y, v) <= 0));
    const rooms = new Map(), matrix = name => {
        if (!rooms.has(name)) rooms.set(name, o.roomCallback ? o.roomCallback(name) : undefined);
        return rooms.get(name);
    };
    const key = (x, y) => (x + 500) * 100000 + y + 50000, best = new Map(), prev = new Map(), buckets = [];
    const push = (x, y, c, p) => { const k = key(x, y); if (best.has(k) && best.get(k) <= c) return; best.set(k, c); prev.set(k, p); (buckets[c] || (buckets[c] = [])).push([x, y]); };
    const allowed = new Set([from.roomName]);
    push(X(from), Y(from), 0, null);
    let n = 0;
    for (let c = 0; c < buckets.length; c++) for (const [x, y] of buckets[c] || []) {
        if (best.get(key(x, y)) !== c) continue;
        if (done(x, y)) {
            const out = [];
            for (let p = [x, y]; p && prev.get(key(...p)); p = prev.get(key(...p))) out.unshift(new Pos(((p[0] % 50) + 50) % 50, ((p[1] % 50) + 50) % 50, nameOf(Math.floor(p[0] / 50), Math.floor(p[1] / 50))));
            return { path: out, cost: c, incomplete: false };
        }
        if (++n > 12000) break;
        for (const [dx, dy] of DIRS.slice(1)) {
            const nx = x + dx, ny = y + dy, rx = Math.floor(nx / 50), ry = Math.floor(ny / 50), name = nameOf(rx, ry), tx = nx - rx * 50, ty = ny - ry * 50;
            if (o.maxRooms === 1 && name !== from.roomName) continue;
            if (name === TARGET || Math.abs(rx - xy(ROOM)[0]) > 1 || Math.abs(ry - xy(ROOM)[1]) > 1) continue;
            allowed.add(name);
            const m = matrix(name);
            if (m === false) continue;
            const v = m ? m.get(tx, ty) : 0;
            if (v >= 255 || (!v && wall(name, tx, ty))) continue;
            push(nx, ny, c + (v || (swamp(name, tx, ty) ? 10 : 2)), [x, y]);
        }
    }
    return { path: [], cost: 0, incomplete: true };
}

// striker: { x, y, room, boosted, hits, ttl }; guards: [[x, y]] (their posts); node: { x, y, hits } or null; ruin: ticks until the
// next node; next: where; follow: the guards chase over the border too; camp: they stay where they lost it,
// as his did (else back to their posts).
// escort: { x, y, room, body: { tough, ranged, move, heal } }, or a list of them (one team): ours beside the striker
// (creep.nodeGuard); his guards then take damage, heal themselves and shoot the nearest of ours. boosts: his boosted 39
// RANGED_ATTACK, or its parts. kind: 'ranged' as above, 'melee' (20 ATTACK, 5 HEAL). mix: a kind and body for each guard
// instead, [[kind, [[part, n, boost]]]].
const LIGHT = { tough: 4, ranged: 10, move: 6, heal: 10 }, STRONG = { tough: 10, ranged: 18, move: 10, heal: 12 }, TWIN = { tough: 4, ranged: 20, move: 8, heal: 8 };
const HIS = [['tough', 4, 'XGHO2'], ['ranged_attack', 26, 'XKHO2'], ['move', 10, 'XZHO2'], ['heal', 10, 'XLHO2']];   // 2026-12-28
let stage = null;
Pos.prototype.findInRange = function (type, r, o) { return stage.make(this.roomName).find(type, o).filter(c => this.getRangeTo(c) <= r); };
Pos.prototype.lookFor = () => [];
Pos.prototype.findClosestByRange = function (list) { return list.slice().sort((a, b) => this.getRangeTo(a) - this.getRangeTo(b))[0] || null; };
function world({ striker, escort = null, kind = 'ranged', boosts = false, guards = [], node = null, ruin = 0, next = null, follow = false, camp = false, sight = [], mix = null }) {
    const h = harness(), g = h.context;
    Object.assign(g, { ATTACK_POWER: 30, RESOURCE_CATALYZED_UTRIUM_ACID: 'XUH2O', RoomPosition: Pos, PathFinder: { CostMatrix: Matrix, search }, TERRAIN_MASK_SWAMP: 2,
        RESOURCE_CATALYZED_GHODIUM_ALKALIDE: 'XGHO2', RESOURCE_CATALYZED_KEANIUM_ALKALIDE: 'XKHO2', RESOURCE_CATALYZED_ZYNTHIUM_ALKALIDE: 'XZHO2', RESOURCE_CATALYZED_LEMERGIUM_ALKALIDE: 'XLHO2',
        BOOSTS: { attack: { XUH2O: { attack: 4 } }, ranged_attack: { XKHO2: { rangedAttack: 4, rangedMassAttack: 4 } }, heal: { XLHO2: { heal: 4, rangedHeal: 4 } }, move: { XZHO2: { fatigue: 4 } }, tough: { XGHO2: { damage: 0.3 } } } });
    h.load('runtime.memory').ensureInitialized();
    g.Game.time = 5000;
    g.Game.shard = { name: 'shardX' };
    g.Memory.whiteList = [];
    const exits = name => { const [x, y] = xy(name), out = {}; for (const [d, a, b] of [[1, 0, -1], [3, 1, 0], [5, 0, 1], [7, -1, 0]]) if (Math.abs(x + a - xy(ROOM)[0]) <= 1 && Math.abs(y + b - xy(ROOM)[1]) <= 1) out[d] = nameOf(x + a, y + b); return out; };
    g.Game.map = { describeExits: exits, getRoomTerrain: name => ({ get: (x, y) => (wall(name, x, y) ? 1 : swamp(name, x, y) ? 2 : 0) }), getRoomStatus: () => ({ status: 'normal' }),
        getRoomLinearDistance: (a, b) => Math.max(Math.abs(xy(a)[0] - xy(b)[0]), Math.abs(xy(a)[1] - xy(b)[1])),
        findRoute: (a, b, o) => {
            const from = { [a]: null }, queue = [a];
            for (const n of queue) {
                if (n === b) { const out = []; for (let r = n; r !== a; r = from[r]) out.unshift({ room: r }); return out; }
                for (const next of Object.values(exits(n))) if (!(next in from) && o.routeCallback(next) !== Infinity) { from[next] = n; queue.push(next); }
            }
            return g.ERR_NO_PATH;
        } };
    g.Memory.badRooms = { [TARGET]: { o: 'Kalgen', t: 5000 } };
    const Traveler = h.load('traveler').Traveler;
    Traveler.getCreepMatrix = () => new Matrix();
    const body = (list) => [].concat(...list.map(([type, n, boost]) => Array.from({ length: n }, () => ({ type, hits: 100, boost }))));
    const settle = c => { let left = Math.max(0, c.hits); for (let i = c.body.length - 1; i >= 0; i--) { c.body[i].hits = Math.min(100, left); left -= c.body[i].hits; } };
    const base = (name, x, y, room, parts) => ({ id: name, name, pos: new Pos(x, y, room), body: parts, hits: 5000, hitsMax: 5000, fatigue: 0,
        getActiveBodyparts(t) { return this.body.filter(p => p.type === t && p.hits > 0).length; } });
    const me = Object.assign(base('an1', striker.x, striker.y, striker.room || ROOM, body([['attack', 25, striker.boosted ? 'XUH2O' : undefined], ['move', 25]])), {
        my: true, ticksToLive: striker.ttl || 1500, memory: { priority: 'attackNode', attackRole: 'nodeStriker', homeRoom: HOME, destination: TARGET, nodeRoom: ROOM },
        move(d) { this.step = d; return 0; },
        attack(t) { this.hit = t; return 0; },
        travelTo(t, o = {}) {
            const p = t.pos || t;
            const r = search(this.pos, [{ pos: p, range: o.range || 0 }], { maxRooms: o.maxRooms, roomCallback: name => { const m = new Matrix(); for (let x = 0; x < 50; x++) for (let y = 0; y < 50; y++) if (wall(name, x, y)) m.set(x, y, 255); else if (swamp(name, x, y)) m.set(x, y, 10);
                if (o.ignoreCreeps === false) for (const c of his.concat(ours)) if (c !== this && c.hits > 0 && c.pos.roomName === name) m.set(c.pos.x, c.pos.y, 255);
                return o.roomCallback ? o.roomCallback(name, m) || m : m; } });
            if (r.path[0]) this.step = this.pos.getDirectionTo(r.path[0]);
            return 0;
        } });
    if (striker.hits) { me.hits = striker.hits; settle(me); }
    const his = guards.map(([x, y], i) => Object.assign(base('g' + i, x, y, ROOM, body(mix ? mix[i][1] : Array.isArray(boosts) ? boosts : boosts ? [['ranged_attack', 39, 'XKHO2'], ['move', 10, 'XZHO2'], ['heal', 1, 'XLHO2']] : kind === 'melee' ? [['move', 25], ['attack', 20], ['heal', 5]] : [['move', 25], ['ranged_attack', 19], ['heal', 6]])), { owner: { username: 'Kalgen' }, post: [x, y], kind: mix ? mix[i][0] : kind }));
    const escs = [].concat(escort || []).map((e, i, all) => {
        const T3 = { tough: 'XGHO2', ranged_attack: 'XKHO2', move: 'XZHO2', heal: 'XLHO2' };
        // plain: an unboosted guard of a node of ours (creep.nodeDefender).
        const parts = e.plain ? h.load('combat.bodies').roomGuard(5600).map(type => ({ type, hits: 100 })) : h.load('system.attackDrain').escortBody(e.body || LIGHT).map(type => ({ type, hits: 100, boost: T3[type] }));
        return Object.assign(base('ag' + (i + 1), e.x, e.y, e.room || ROOM, parts), { my: true, ticksToLive: 1500, hits: 100 * parts.length, hitsMax: 100 * parts.length,
            memory: e.plain ? { priority: 'nodeDefender', homeRoom: HOME, nodeHome: HOME, nodeRoom: ROOM, kind: 'plain' } : Object.assign({ priority: 'attackNodeGuard', attackRole: 'nodeGuard', homeRoom: HOME, destination: TARGET, nodeRoom: ROOM, guardBoostDone: true }, all.length > 1 ? { team: 7, of: all.length } : {}), does: [],
            move(d) { this.step = d; return 0; }, travelTo: me.travelTo, heal(t) { this.does.push(['heal', t, 48]); return 0; }, rangedHeal(t) { this.does.push(['heal', t, 16]); return 0; },
            rangedAttack(t) { this.does.push(['shoot', t]); return 0; }, rangedMassAttack() { this.does.push(['mass']); return 0; } });
    }), esc = escs[0] || null, up = () => escs.filter(e => e.hits > 0);
    const ours = [me].concat(escs);
    let standing = node && { id: 'n1', structureType: 'STRUCTURE_TERMINAL_NODE', pos: new Pos(node.x, node.y, ROOM), hits: node.hits, isActive: () => false };
    let decay = ruin;
    const rooms = {};
    const make = name => rooms[name] || (rooms[name] = { name, controller: name === HOME ? { my: true, owner: { username: 'Me' } } : {}, getTerrain: () => g.Game.map.getRoomTerrain(name), find: (type, o) => {
        const list = type === 'FIND_HOSTILE_CREEPS' ? his.filter(c => c.hits > 0 && c.pos.roomName === name) : type === 'FIND_MY_CREEPS' ? ours.filter(c => c.hits > 0 && c.pos.roomName === name) :
            type === 'FIND_CREEPS' ? his.concat(ours).filter(c => c.hits > 0 && c.pos.roomName === name) : type === 'FIND_STRUCTURES' ? (standing && name === ROOM ? [standing] : []) :
                type === 'FIND_RUINS' ? (decay > 0 && name === ROOM ? [{ structure: { structureType: 'STRUCTURE_TERMINAL_NODE' }, ticksToDecay: decay }] : []) : [];
        const f = o && o.filter;
        return !f ? list.slice() : list.filter(typeof f === 'function' ? f : s => Object.keys(f).every(k => s[k] === f[k]));
    } });
    for (const name of [HOME]) make(name);
    const sees = () => { g.Game.rooms = { [HOME]: make(HOME), [me.pos.roomName]: make(me.pos.roomName) }; for (const e of up()) g.Game.rooms[e.pos.roomName] = make(e.pos.roomName); for (const n of sight) g.Game.rooms[n] = make(n); };
    stage = { make };
    const back = node ? g.Game.time - Math.floor(node.hits / 400) : g.Game.time + ruin;
    g.Memory.attackQuads = { serial: 1, orders: { [TARGET]: { target: TARGET, home: HOME, since: 1, phase: 'assault', intel: {}, squads: [],
        nodes: { [ROOM]: { t: g.Game.time, w: g.Game.time, d: 400, why: null, back, n: node ? { id: 'n1', x: node.x, y: node.y, a: 0 } : null } },
        strike: { since: 1, held: 1, lost: [], rooms: { [ROOM]: { back, on: 0, up: node ? 1 : 0 } } } } } };
    g.Game.creeps = Object.fromEntries(ours.map(c => [c.name, c]));
    sees();
    const run = h.load('creep.nodeStriker').run, plain = !!(escort && [].concat(escort)[0].plain), guardRun = esc && h.load(plain ? 'creep.nodeDefender' : 'creep.nodeGuard').run, staffing = h.load('defense.staffing');
    if (plain) g.Memory.nodeWatch = { [HOME]: { since: 1, seen: 5000, focus: ROOM, rooms: { [ROOM]: { t: 5000, n: { x: node ? node.x : next[0], y: node ? node.y : next[1], h: 0, a: 0 } } } } };
    const log = { taken: 0, killed: null, out: 0, least: node ? node.hits : Infinity, path: [] };
    const dist = (a, b) => a.getRangeTo(b);
    // The guard's step: onto range 3 of what it is after, by the shortest way (his keep off nearer than that).
    function guardStep(c, foe) {
        if (!foe && camp) return null;
        if (!foe) return c.pos.x === c.post[0] && c.pos.y === c.post[1] && c.pos.roomName === ROOM ? null : search(c.pos, [{ pos: new Pos(c.post[0], c.post[1], ROOM), range: 0 }], {}).path[0];
        const d = dist(c.pos, foe.pos);
        if (c.kind === 'melee') return d <= 1 ? null : search(c.pos, [{ pos: foe.pos, range: 1 }], follow ? {} : { maxRooms: 1 }).path[0];
        if (d === 3) return null;
        if (d < 3) return search(c.pos, [{ pos: foe.pos, range: 3 }], { flee: true, maxRooms: 1 }).path[0];
        return search(c.pos, [{ pos: foe.pos, range: 3 }], follow ? {} : { maxRooms: 1 }).path[0];
    }
    function cross(c) {
        const p = c.pos, [rx, ry] = xy(p.roomName);
        const to = p.x === 0 ? [rx - 1, ry, 49, p.y] : p.x === 49 ? [rx + 1, ry, 0, p.y] : p.y === 0 ? [rx, ry - 1, p.x, 49] : p.y === 49 ? [rx, ry + 1, p.x, 0] : null;
        if (to) c.pos = new Pos(to[2], to[3], nameOf(to[0], to[1]));
    }
    function tick() {
        stage = { make };
        g.Game.time++;
        me.ticksToLive--;
        if (!standing && --decay <= 0 && next) standing = { id: 'n' + g.Game.time, structureType: 'STRUCTURE_TERMINAL_NODE', pos: new Pos(next[0], next[1], ROOM), hits: 0, isActive: () => false };
        if (standing) standing.hits += 400;
        me.room = make(me.pos.roomName);
        for (const e of escs) { e.room = make(e.pos.roomName); e.step = 0; e.does = []; e.ticksToLive--; }
        for (const c of his) c.room = make(c.pos.roomName);
        sees();
        me.step = me.hit = 0;
        delete me.travelTo2;
        const own = me.travelTo;
        run(me);
        me.travelTo = own; delete me._routeAround; delete me._routeAhead;   // a new object every tick, in the game
        for (const e of up()) { guardRun(e); e.travelTo = own; delete e._routeAround; delete e._routeAhead; }
        const live = his.filter(c => c.hits > 0), mates = ours.filter(c => c.hits > 0);
        const aim = c => mates.filter(o => o.pos.roomName === c.pos.roomName || follow).sort((a, b) => dist(c.pos, a.pos) - dist(c.pos, b.pos))[0] || null;
        const steps = live.map(c => [c, guardStep(c, aim(c))]);
        const loads = new Map(mates.map(c => [c, 0]));
        for (const c of live) {
            const t = aim(c), d = t ? dist(c.pos, t.pos) : 99, n = p => c.body.reduce((s, q) => s + (q.type === p && q.hits > 0 ? (q.boost ? 4 : 1) : 0), 0);
            if (t) loads.set(t, loads.get(t) + (d <= 3 ? 10 * n('ranged_attack') : 0) + (d <= 1 ? 30 * n('attack') : 0));
        }
        const raw = loads.get(me) || 0, healed = new Map();
        const team = up(), hurt = new Map();
        for (const e of team) {
            const T = plain ? 0.25 : 1, shots = 40 * T * e.getActiveBodyparts('ranged_attack');
            for (const [what, t, n] of e.does) {
                if (what === 'heal' && dist(e.pos, t.pos) <= (n === 48 ? 1 : 3)) healed.set(t, (healed.get(t) || 0) + n * T * e.getActiveBodyparts('heal'));
                if (what === 'shoot' && t.structureType) {
                    if (t !== standing || dist(e.pos, t.pos) > 3) continue;
                    log.shot = (log.shot || 0) + shots;
                    standing.hits -= shots;
                    if (standing.hits <= 0) { standing = null; decay = 500; if (log.killed === null) log.killed = g.Game.time - 5000; }
                } else if (what === 'shoot' && dist(e.pos, t.pos) <= 3) hurt.set(t, (hurt.get(t) || 0) + shots);
                if (what !== 'heal' && !(t && t.structureType)) log.fired = (log.fired || 0) + 1;
                if (what === 'mass') for (const c of live) { const d = dist(e.pos, c.pos); if (d <= 3) hurt.set(c, (hurt.get(c) || 0) + shots * [1, 1, 0.4, 0.1][d]); }
            }
        }
        for (const e of team) {
            e.hits = Math.min(e.hitsMax, e.hits - staffing.effectiveDamage(e, loads.get(e) || 0) + (healed.get(e) || 0));
            settle(e);
            if (e.hits <= 0) { log.lostEscorts = (log.lostEscorts || 0) + 1; delete g.Game.creeps[e.name]; }
            log.escLeast = Math.min(log.escLeast === undefined ? Infinity : log.escLeast, e.hits / e.hitsMax);
        }
        if (team.length) for (const c of live) {
            c.hits = Math.min(c.hitsMax, c.hits - staffing.effectiveDamage(c, hurt.get(c) || 0) + 12 * c.body.reduce((n, p) => n + (p.type === 'heal' && p.hits > 0 ? (p.boost ? 4 : 1) : 0), 0));
            settle(c);
            if (c.hits <= 0) (log.kills || (log.kills = [])).push(g.Game.time - 5000);
        }
        if (me.hit && standing && dist(me.pos, standing.pos) <= 1) {
            standing.hits -= me.body.reduce((n, p) => n + (p.type === 'attack' && p.hits > 0 ? (p.boost ? 120 : 30) : 0), 0);
            log.least = Math.min(log.least, standing.hits);
            if (standing.hits <= 0) { standing = null; decay = 500; if (log.killed === null) log.killed = g.Game.time - 5000; }
        }
        me.hits = me.hits - raw <= 0 ? me.hits - raw : Math.min(me.hitsMax, me.hits - raw + (healed.get(me) || 0)); log.taken += raw; settle(me);
        const taken = new Set(his.filter(c => c.hits > 0).concat(up()).map(c => c.pos.roomName + c.pos.x + ',' + c.pos.y));
        const go = (c, p) => { if (p && !(p.x === undefined)) c.pos = p; };
        if (me.step) {
            const [dx, dy] = DIRS[me.step], x = me.pos.x + dx, y = me.pos.y + dy;
            if (x >= 0 && y >= 0 && x <= 49 && y <= 49 && !wall(me.pos.roomName, x, y) && !taken.has(me.pos.roomName + x + ',' + y) && !(me.fatigue > 0)) {
                me.pos = new Pos(x, y, me.pos.roomName);
                me.fatigue = (swamp(me.pos.roomName, x, y) ? 10 : 2) * 25;
            }
        }
        me.fatigue = Math.max(0, me.fatigue - 2 * me.getActiveBodyparts('move'));
        cross(me);
        for (const e of up()) {
            if (e.step && !(e.fatigue > 0)) {
                const [dx, dy] = DIRS[e.step], x = e.pos.x + dx, y = e.pos.y + dy;
                if (x >= 0 && y >= 0 && x <= 49 && y <= 49 && !wall(e.pos.roomName, x, y) && !his.concat(ours).some(c => c !== e && c.hits > 0 && c.pos.roomName === e.pos.roomName && c.pos.x === x && c.pos.y === y)) {
                    e.pos = new Pos(x, y, e.pos.roomName);
                    e.fatigue = (swamp(e.pos.roomName, x, y) ? 10 : 2) * e.body.filter(p => p.type !== 'move').length;
                }
            }
            e.fatigue = Math.max(0, e.fatigue - (plain ? 2 : 8) * e.getActiveBodyparts('move'));
            cross(e);
        }
        for (const [c, p] of steps) {
            if (p && !(c.fatigue > 0) && !his.some(o => o !== c && o.hits > 0 && dist(o.pos, p) === 0) && ours.every(o => o.hits <= 0 || dist(o.pos, p) > 0)) { go(c, p); c.fatigue = (swamp(p.roomName, p.x, p.y) ? 10 : 2) * 25; }
            c.fatigue = Math.max(0, c.fatigue - 50);
            if (follow || c.pos.roomName === ROOM) { const was = c.pos; cross(c); if (!follow) c.pos = was; }
        }
        if (me.pos.roomName !== ROOM) log.out++;
        log.path.push(me.pos.roomName + ' ' + me.pos.x + ',' + me.pos.y + ' ' + me.hits + ' g ' + his.map(c => (c.pos.roomName === ROOM ? '' : c.pos.roomName + ' ') + c.pos.x + ',' + c.pos.y).join(' ') + (standing ? ' n ' + standing.hits : '') + escs.map(e => ' E ' + (e.pos.roomName === ROOM ? '' : e.pos.roomName + ' ') + e.pos.x + ',' + e.pos.y + ' ' + Math.round(e.hits)).join(''));
        return me.hits > 0 && me.ticksToLive > 0;
    }
    const play = n => { for (let i = 0; i < n; i++) if (!tick()) { log.died = me.hits <= 0 ? i : undefined; break; } return log; };
    return { h, g, me, esc, escs, his, log, tick, play, node: () => standing };
}
module.exports = { world, ROOM };

test('his guards come for the creep waiting by its ruin, or are there as it arrives: it keeps out of their reach and lives', () => {
    const cases = {
        waiting: { striker: { x: 42, y: 2 }, guards: [[37, 1]], ruin: 400 },
        'waiting, two': { striker: { x: 42, y: 2 }, guards: [[22, 40], [20, 40]], ruin: 400 },
        'between two': { striker: { x: 24, y: 20 }, guards: [[10, 20], [22, 40]], ruin: 400 },
        arriving: { striker: { x: 25, y: 20, room: 'E24N50' }, guards: [[19, 25], [18, 26]], node: { x: 43, y: 1, hits: 211040 } },
    };
    for (const name in cases) for (const camp of [false, true]) {
        const w = world(Object.assign({ camp }, cases[name])), log = w.play(130);
        assert.equal(log.died, undefined, name);
        assert.ok(log.taken <= 190, name + (camp ? ', camping' : '') + ': took ' + log.taken);
    }
});
test('driven out with nothing to hit in there yet, it waits outside; it goes back in when the next node is due, clear of where they stood', () => {
    const w = world({ striker: { x: 42, y: 2 }, guards: [[30, 8]], ruin: 130, camp: true });
    w.play(100);
    assert.equal(w.log.taken, 0);
    assert.ok(w.log.path.slice(75).every(p => !p.startsWith(ROOM)), 'stays out: ' + w.log.path.slice(75).filter(p => p.startsWith(ROOM))[0]);
    assert.ok(w.me.memory.saw.at.length === 1);
    w.his.length = 0;   // gone meanwhile
    w.play(80);
    assert.ok(w.log.path.slice(100).some(p => p.startsWith(ROOM)), 'and back in');
    assert.equal(w.me.memory.saw, undefined, 'seen clear');
});
test('a node it finishes with half its hits left it stays for, guards or not; any other it leaves, with a last hit on the way', () => {
    const near = { striker: { x: 42, y: 2 }, guards: [[36, 6]] };
    const small = world(Object.assign({ node: { x: 43, y: 1, hits: 1500 } }, near)), log = small.play(60);
    assert.ok(log.killed !== null && log.killed <= 6, 'killed at ' + log.killed);
    assert.ok(log.died === undefined && log.taken <= 1000, 'took ' + log.taken);
    const big = world(Object.assign({ node: { x: 43, y: 1, hits: 20000 } }, near));
    big.play(60);
    assert.equal(big.log.killed, null);
    assert.ok(big.log.died === undefined && big.log.taken <= 190, 'took ' + big.log.taken);
    assert.ok(big.log.least < 20000 + 400, 'hit it before it went');
});
test('nobody about: it hits the node until it is gone, as before', () => {
    const w = world({ striker: { x: 40, y: 5 }, node: { x: 43, y: 1, hits: 20000 } });
    w.play(80);
    assert.ok(w.log.killed !== null && w.log.killed < 70, 'killed at ' + w.log.killed);
    assert.equal(w.log.taken, 0);
});

test('with its escort: the guards are run down and killed, crippled ones too, and the node falls; the striker is hardly touched', () => {
    const cases = { one: { guards: [[19, 25]] }, three: { guards: [[15, 23], [16, 22], [17, 22]] }, 'over the border': { follow: true, guards: [[15, 23], [16, 22]] },
        melee: { kind: 'melee', guards: [[19, 25], [18, 26]] }, 'a boosted one': { boosts: true, guards: [[19, 25]], body: STRONG } };
    for (const name in cases) {
        const { body = LIGHT, ...rest } = cases[name];
        const w = world(Object.assign({ striker: { x: 25, y: 30, room: 'E24N50', boosted: true }, escort: { x: 25, y: 12, room: 'E24N50', body }, node: { x: 43, y: 1, hits: 60000 } }, rest));
        w.play(150);
        assert.equal((w.log.kills || []).length, rest.guards.length, name + ': dead at ' + w.log.kills);
        assert.ok(w.log.killed !== null, name + ': the node, ' + (w.node() && w.node().hits) + ' left');
        assert.ok(w.me.hits > 0 && w.log.taken <= 400 && w.esc.hits > 0 && w.log.escLeast > 0.5, name + ': took ' + w.log.taken + ', escort least ' + w.log.escLeast);
    }
});
test('one it does not beat: the escort keeps out of its reach like the striker', () => {
    const w = world({ striker: { x: 25, y: 30, room: 'E24N50', boosted: true }, escort: { x: 25, y: 12, room: 'E24N50', body: LIGHT }, node: { x: 43, y: 1, hits: 60000 }, boosts: true, guards: [[19, 25]] });
    w.play(100);
    assert.ok(w.me.hits > 0 && w.esc.hits > 0 && !w.log.kills);
});
test('nobody armed about: the escort heals the hurt striker, at the node too, and keeps off the tiles beside the node otherwise', () => {
    const w = world({ striker: { x: 30, y: 12, hits: 1500 }, escort: { x: 20, y: 20 }, node: { x: 43, y: 1, hits: 400 * 900 } });
    w.play(45);
    assert.equal(w.me.hits, 5000);
    assert.deepEqual([w.me.pos.x, w.me.pos.y], [42, 2], 'at the node');
    w.play(10);
    const d = Math.max(Math.abs(w.esc.pos.x - 43), Math.abs(w.esc.pos.y - 1));
    assert.ok(d >= 2 && w.esc.pos.getRangeTo(w.me) <= 3, 'escort at ' + w.esc.pos.x + ',' + w.esc.pos.y);
});
test('with nobody armed about the escort shoots the node, beside the striker or alone there, healing beside it as it does; with a guard to fight, the guard', () => {
    const start = { striker: { x: 40, y: 5, boosted: true }, escort: { x: 38, y: 6 }, node: { x: 43, y: 1, hits: 200000 } };
    const both = world(start), alone = world(Object.assign({}, start, { escort: null }));
    both.play(100); alone.play(100);
    assert.ok(both.log.killed !== null && both.log.killed + 8 < alone.log.killed, 'down at ' + both.log.killed + ', without it ' + alone.log.killed);
    // Nobody at the node but the escort.
    const lone = world(Object.assign({}, start, { striker: { x: 25, y: 30, room: 'E24N50', hits: 5000 } }));
    lone.me.memory.attackRecall = 1; lone.h.load('creep.recall').recall = () => {};
    lone.play(40);
    assert.ok(lone.log.shot > 400 * 25, 'shot ' + lone.log.shot);
    assert.ok(lone.esc.pos.getRangeTo({ x: 43, y: 1, roomName: ROOM }) >= 2);
    // A hurt striker beside it: healed and the node shot in one tick.
    const hurt = world(Object.assign({}, start, { striker: { x: 42, y: 2, hits: 2000 } }));
    let same = 0;
    for (let i = 0; i < 30; i++) { hurt.tick(); if (hurt.esc.does.some(d => d[0] === 'heal' && d[2] === 48) && hurt.esc.does.some(d => d[0] === 'shoot')) same++; assert.ok(!(hurt.esc.does.some(d => d[2] === 16) && hurt.esc.does.some(d => d[0] === 'shoot')), 'one or the other from range'); }
    assert.ok(same > 0 && hurt.me.hits === 5000);
    const fight = world(Object.assign({}, start, { guards: [[36, 9]] }));
    fight.tick();
    assert.ok(fight.esc.does.every(d => d[0] === 'heal' || d[1] === fight.his[0]), 'the guard first');
});

test('his boosted guard (26 RANGED_ATTACK, 10 HEAL): two made for it kill it together, also set apart or with it chasing; one of them alone keeps clear of it', () => {
    const base = { striker: { x: 25, y: 30, room: 'E24N50', boosted: true }, node: { x: 43, y: 1, hits: 60000 }, boosts: HIS };
    const pair = (a, b) => [a, b].map(([x, y]) => ({ x, y, room: 'E24N50', body: TWIN }));
    const cases = { together: { guards: [[41, 45]], escort: pair([25, 12], [26, 12]) }, apart: { guards: [[41, 45]], escort: pair([25, 12], [10, 40]) }, chasing: { follow: true, guards: [[19, 25]], escort: pair([25, 12], [26, 12]) } };
    for (const name in cases) {
        const w = world(Object.assign({}, base, cases[name]));
        w.play(130);
        assert.equal((w.log.kills || []).length, 1, name);
        assert.ok(!w.log.lostEscorts && w.log.escLeast > 0.8 && w.me.hits > 0 && w.log.killed !== null, name + ': least ' + w.log.escLeast + ', node ' + (w.node() && w.node().hits));
    }
    const one = world(Object.assign({}, base, { guards: [[19, 25]], escort: { x: 25, y: 12, room: 'E24N50', body: TWIN } }));
    one.play(80);
    assert.ok(!one.log.kills && one.esc.hits > 0 && one.me.hits > 0);
});
// Shard X E23N52, 2026-12-28: the replacement's name came first, so it led: both at the node went home to meet it.
test('a pair at the node stays there when its replacement leaves home, whatever the names; the replacement comes to them', () => {
    const at = (x, y, room = ROOM) => ({ x, y, room, body: TWIN });
    const w = world({ striker: { x: 42, y: 2 }, node: { x: 43, y: 1, hits: 1500000 }, boosts: HIS, escort: [at(25, 30, 'E24N50'), at(40, 3), at(41, 4)] });
    for (const e of w.escs) e.memory.of = 2;
    w.escs[1].ticksToLive = 700; w.escs[2].ticksToLive = 740;
    for (let i = 0; i < 150; i++) {
        w.tick();
        for (const e of w.escs.slice(1)) assert.ok(e.pos.roomName === ROOM && e.pos.getRangeTo(w.me) <= 5, 'tick ' + i + ': ' + e.name + ' at ' + e.pos.roomName + ' ' + e.pos.x + ',' + e.pos.y);
    }
    assert.equal(w.escs[0].pos.roomName, ROOM, 'the replacement is there');
});

// ---------------------------------------------------------------- the other way round: guarding a node of ours (creep.nodeDefender)
const away = { x: 25, y: 25, room: HOME };   // (no striker of ours in it)
test('defending: three plain guards kill two unboosted melee creeps at our node, chasing them over the border or not, and lose nobody', () => {
    for (const [follow, n] of [[false, 3], [true, 3]]) {
        const w = world({ striker: away, escort: [[24, 40], [26, 40], [25, 42]].slice(0, n).map(([x, y]) => ({ x, y, plain: 1 })), kind: 'melee', guards: [[24, 25], [25, 25]], node: { x: 21, y: 22, hits: 5e5 }, follow });
        w.play(200);
        assert.equal((w.log.kills || []).length, 2, 'killed (follow ' + follow + '): ' + w.log.path.slice(-3).join(' | '));
        assert.ok(!w.log.lostEscorts, 'none lost');
        assert.ok(w.node(), 'the node stands');
        assert.ok(!w.log.shot, 'and was never shot at by ours');
    }
});
test('defending: one that would lose keeps clear of them and lives', () => {
    const w = world({ striker: away, escort: { x: 24, y: 40, plain: 1 }, boosts: HIS, guards: [[24, 25]], node: { x: 21, y: 22, hits: 5e5 } });
    w.play(200);
    assert.ok(!w.log.lostEscorts, w.log.path.slice(-3).join(' | '));
});
// shardX W1N10, 2026-12-30: three melee creeps and a ranged one led about by our guards, who never fired.
const W1N10 = { melee: ['melee', [['attack', 25], ['move', 25]]], ranged: ['ranged', [['move', 25], ['ranged_attack', 17], ['heal', 8]]] };
function chased(ours, theirs, ticks) {
    const w = world({ striker: away, escort: [[24, 40], [26, 40]].slice(0, ours).map(([x, y]) => ({ x, y, plain: 1 })), mix: theirs.map(k => W1N10[k]),
        guards: [[24, 25], [25, 25], [24, 26], [25, 26]].slice(0, theirs.length), node: { x: 21, y: 22, hits: 5e5 }, follow: true });
    w.play(ticks);
    return Object.assign(w.log, { kills: w.log.kills || [], fired: w.log.fired || 0 });
}
test('defending: a guard that would not win alone shoots those that chase it as it backs off, and lives', () => {
    const log = chased(1, ['melee', 'melee'], 100);
    assert.ok(!log.lostEscorts);
    assert.ok(log.fired >= 40, 'fired ' + log.fired);
    assert.equal(log.kills.length, 2);
    const more = chased(1, ['melee', 'melee', 'melee', 'ranged'], 60);
    assert.ok(!more.lostEscorts && more.fired > 5, 'fired ' + more.fired);
});
test('defending: two guards keep off three melee creeps and shoot them and their ranged one down', () => {
    const log = chased(2, ['melee', 'melee', 'melee', 'ranged'], 110);
    assert.ok(!log.lostEscorts);
    assert.ok(log.kills.length >= 2, 'killed ' + log.kills.length + ', fired ' + log.fired);
});
