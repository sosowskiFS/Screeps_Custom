// shardX W1N9 under Atanner's attack (fixtures/siege-W1N9.json) with creeps of ours put where a test wants them: the real
// Traveler, and moves settled as the game does (a tile left free, or two changing places).
const fs = require('node:fs');
const path = require('node:path');
const { harness } = require('./harness');
const D = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'siege-W1N9.json'), 'utf8'));
const STEPS = [null, [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]];
class Matrix {
    constructor() { this.data = new Uint8Array(2500); }
    get(x, y) { return this.data[x * 50 + y]; }
    set(x, y, v) { this.data[x * 50 + y] = v; }
    clone() { const m = new Matrix(); m.data.set(this.data); return m; }
}
const cheb = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
const wall = (x, y) => +D.terrain[y * 50 + x] & 1;
function search(from, goals, o) {
    goals = [].concat(goals).map(g => (g.pos ? g : { pos: g, range: 0 }));
    const m = (o.roomCallback && o.roomCallback('W1N9')) || new Matrix(), cost = new Map([[from.x * 50 + from.y, 0]]), prev = new Map(), buckets = [[[from.x, from.y]]];
    const gap = (x, y, g) => (g.pos.roomName === 'W1N9' ? cheb(g.pos, { x, y }) - (g.range || 0) : 99);
    for (let c = 0; c < buckets.length; c++) for (const [x, y] of buckets[c] || []) {
        if (cost.get(x * 50 + y) !== c) continue;
        if (o.flee ? goals.every(g => gap(x, y, g) >= 0) : goals.some(g => gap(x, y, g) <= 0)) {
            const out = [];
            for (let k = x * 50 + y; prev.has(k); k = prev.get(k)) out.unshift(new Pos(Math.floor(k / 50), k % 50));
            return { path: out, cost: c, incomplete: false };
        }
        for (const [dx, dy] of STEPS.slice(1)) {
            const nx = x + dx, ny = y + dy;
            if (nx < 0 || ny < 0 || nx > 49 || ny > 49) continue;
            const v = m.get(nx, ny) || (wall(nx, ny) ? 255 : +D.terrain[ny * 50 + nx] & 2 ? 10 : 2), k = nx * 50 + ny;
            if (v >= 255 || !(c + v < (cost.has(k) ? cost.get(k) : Infinity))) continue;
            cost.set(k, c + v); prev.set(k, x * 50 + y);
            (buckets[c + v] || (buckets[c + v] = [])).push([nx, ny]);
        }
    }
    return { path: [], cost: 0, incomplete: true };
}
let everyone = [];
class Pos {
    constructor(x, y, roomName = 'W1N9') { Object.assign(this, { x, y, roomName }); }
    getRangeTo(o) { return cheb(this, o.pos || o); }
    inRangeTo(o, r) { return this.getRangeTo(o) <= r; }
    isNearTo(o) { return this.getRangeTo(o) <= 1; }
    getDirectionTo(o) { o = o.pos || o; return STEPS.findIndex(s => s && s[0] === Math.sign(o.x - this.x) && s[1] === Math.sign(o.y - this.y)); }
    findInRange() { return []; }
    findClosestByRange(list, o) { if (!Array.isArray(list)) list = this.room.find(list, o); return list.slice().sort((a, b) => this.getRangeTo(a) - this.getRangeTo(b))[0] || null; }
    lookFor() { return everyone.filter(c => c.pos.x === this.x && c.pos.y === this.y); }
}
const store = (contents, cap) => {
    const used = () => Object.values(contents).reduce((a, b) => a + b, 0);
    Object.defineProperties(contents, { getCapacity: { value: () => cap }, getUsedCapacity: { value: r => (r ? contents[r] || 0 : used()) }, getFreeCapacity: { value: () => cap - used() } });
    return contents;
};
function world(now = 9835200) {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    Object.assign(g, { RoomPosition: Pos, PathFinder: { CostMatrix: Matrix, search }, TERRAIN_MASK_SWAMP: 2, ERR_NO_PATH: -2, ERR_NOT_IN_RANGE: -9, ERR_FULL: -8, RESOURCE_ENERGY: 'energy' });
    g._.round = Math.round;
    g._.defaults = (o, ...d) => { for (const s of d) for (const k in s) if (o[k] === undefined) o[k] = s[k]; return o; };
    const typeOf = { container: 'CONTAINER', constructedWall: 'WALL', powerSpawn: 'POWER_SPAWN' };
    const kind = { rampart: g.StructureRampart, road: g.StructureRoad, container: g.StructureContainer };
    const structures = D.structures.map(s => Object.assign(kind[s.t] ? new kind[s.t]() : {}, { id: s.t + s.x + ',' + s.y, structureType: g['STRUCTURE_' + (typeOf[s.t] || s.t.toUpperCase())],
        my: !['road', 'container', 'constructedWall'].includes(s.t), pos: new Pos(s.x, s.y), hits: s.h || 1000, hitsMax: 3e8, store: store({ energy: 900 }, 1e6) }));
    const one = t => structures.find(s => s.id.startsWith(t));
    const theirs = D[now].theirs.map((c, i) => ({ id: 'h' + i, name: 'h' + i, owner: { username: 'Atanner' }, pos: new Pos(c.x, c.y), hits: 5000, hitsMax: 5000, body: [].concat(...c.b.map(([type, boost, n]) => Array.from({ length: n }, () => ({ type, boost: boost || undefined, hits: 100 })))) }));
    const ours = [], drops = [], tombs = [], events = [];
    everyone = ours;
    const room = { name: 'W1N9', energyAvailable: 12900, energyCapacityAvailable: 12900, controller: Object.assign(one('controller'), { my: true, level: 8, isPowerEnabled: true }), storage: one('storage'), terminal: one('terminal'),
        getTerrain: () => ({ get: (a, b) => +D.terrain[b * 50 + a] }), getEventLog: () => events, createFlag() {},
        find: (t, o) => {
            const list = t === g.FIND_STRUCTURES ? structures : t === g.FIND_MY_STRUCTURES ? structures.filter(s => s.my) : t === g.FIND_HOSTILE_CREEPS ? theirs : t === g.FIND_MY_CREEPS ? ours : t === g.FIND_CREEPS ? theirs.concat(ours) :
                t === g.FIND_DROPPED_RESOURCES ? drops : t === g.FIND_TOMBSTONES ? tombs : [];
            const f = o && o.filter;
            return !f ? list.slice() : list.filter(typeof f === 'function' ? f : s => Object.keys(f).every(k => s[k] === f[k]));
        } };
    Pos.prototype.room = room;
    g.Game.map = { getRoomTerrain: room.getTerrain, describeExits: () => ({}), getRoomLinearDistance: () => 0 };
    g.Game.rooms.W1N9 = room;
    g.Game.time = 1000;
    g.Game.getObjectById = id => structures.concat(theirs, ours, drops, tombs).find(s => s.id === id) || null;
    Object.assign(g.Memory, { roomsUnderAttack: ['W1N9'], roomsPrepSalvager: [], whiteList: [], repairTarget: {}, labList: { W1N9: [] }, sourceList: { W1N9: [] }, towerPickedTarget: {}, powerSpawnList: { W1N9: [one('powerSpawn').id] }, creepInQue: [] });
    const Traveler = h.load('traveler').Traveler, outside = h.load('creep.combat').insideRing(room);
    // body: { work: 4, ... }; cap: what it carries at most.
    function add(name, priority, x, y, body, o = {}) {
        const cap = 50 * (body.carry || 0), c = Object.assign({ id: name, name, my: true, room, pos: new Pos(x, y), fatigue: 0, ticksToLive: 1200, memory: Object.assign({ priority, homeRoom: 'W1N9' }, o.memory), hits: 0,
            body: [].concat(...Object.entries(body).map(([type, n]) => Array.from({ length: n }, () => ({ type, hits: 100 })))), store: store({ energy: o.energy || 0 }, cap), carryCapacity: cap, did: [] });
        c.hits = c.hitsMax = c.body.length * 100;
        c.getActiveBodyparts = t => c.body.filter(p => p.type === t && p.hits > 0).length;
        Object.defineProperty(c, 'carry', { get: () => c.store });
        const near = t => c.pos.isNearTo(t);
        // (A new object every tick in the game: what wraps these is gone by the next.)
        c.fresh = () => Object.assign(c, { step: 0, _sortie: undefined, _guardRepairs: undefined, _routeAround: undefined, _looting: undefined, move(d) { c.step = d; return 0; }, travelTo(t, q) { return Traveler.travelTo(this, t, q); }, say() {}, cancelOrder() { c.step = 0; },
            heal() { return 0; }, rangedAttack: t => { c.did.push(['shoot', t.id]); return 0; }, rangedMassAttack() { return 0; }, suicide() { c.did.push(['suicide']); },
            pickup: t => { if (!near(t)) return g.ERR_NOT_IN_RANGE; const n = Math.min(t.amount, c.store.getFreeCapacity()); c.store.energy += n; t.amount -= n; if (!t.amount) drops.splice(drops.indexOf(t), 1); c.did.push(['pickup', n]); return 0; },
            withdraw: (t, r) => { if (!near(t)) return g.ERR_NOT_IN_RANGE; const n = Math.min(t.store[r] || 0, c.store.getFreeCapacity()); c.store[r] = (c.store[r] || 0) + n; t.store[r] -= n; c.did.push(['withdraw', t.id, n]); return 0; },
            transfer: (t, r) => { if (!near(t)) return g.ERR_NOT_IN_RANGE; const n = c.store[r]; t.store[r] = (t.store[r] || 0) + n; c.store[r] = 0; c.did.push(['transfer', t.id, n]); return 0; },
            repair: t => { if (c.pos.getRangeTo(t) > 3) return g.ERR_NOT_IN_RANGE; c.store.energy = Math.max(0, c.store.energy - c.getActiveBodyparts('work')); c.did.push(['repair', t.id]); return 0; } });
        c.fresh();
        ours.push(c);
        return c;
    }
    const drop = (x, y, amount) => { const d = { id: 'd' + drops.length, resourceType: 'energy', amount, pos: new Pos(x, y) }; drops.push(d); return d; };
    const solid = new Set(structures.filter(s => !['STRUCTURE_ROAD', 'STRUCTURE_CONTAINER', 'STRUCTURE_RAMPART'].includes(s.structureType)).map(s => s.pos.x * 50 + s.pos.y));
    const out = c => !!outside[c.pos.x * 50 + c.pos.y];
    // run: { priority: fn(creep) }, in the order the creeps were added (the operator last, as the game's loop has it).
    function tick(run) {
        g.Game.time++;
        g.Game.creeps = Object.fromEntries(ours.map(c => [c.name, c]));
        for (const c of ours) { c.fresh(); c.ticksToLive--; }
        for (const c of ours) run[c.memory.priority](c);
        const to = new Map(ours.map(c => { const s = c.step && STEPS[c.step], p = s ? new Pos(c.pos.x + s[0], c.pos.y + s[1]) : c.pos; return [c, s && !wall(p.x, p.y) && !solid.has(p.x * 50 + p.y) && !theirs.some(t => cheb(t.pos, p) === 0) ? p : c.pos]; }));
        // Of two for a tile, the one changing places with whoever leaves it (the game's own order), else the first.
        const swaps = c => ours.some(o => o !== c && cheb(o.pos, to.get(c)) === 0 && cheb(to.get(o), c.pos) === 0);
        for (let again = true; again;) {
            again = false;
            for (const c of ours) for (const o of ours) {
                if (c === o || to.get(c) === c.pos || cheb(to.get(c), to.get(o)) !== 0) continue;
                if (to.get(o) === o.pos || (swaps(o) && !swaps(c)) || (swaps(o) === swaps(c) && ours.indexOf(o) < ours.indexOf(c))) { to.set(c, c.pos); again = true; break; }
            }
        }
        for (const c of ours) c.pos = to.get(c);
    }
    return { h, g, room, structures, theirs, ours, drops, tombs, events, add, drop, tick, out, one, Pos };
}
module.exports = { world, cheb };
