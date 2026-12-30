// Temporary boost-lab leases and mineral reservations for defensive squads.
const squads = require('system.guardSquads');
const runtimeCache = require('runtime.cache');
function state() { return Memory.guardBoosts || (Memory.guardBoosts = { rooms: {} }); }
function labs(room) {
    return ((Memory.labList && Memory.labList[room.name]) || []).map(id => Game.getObjectById(id)).filter(Boolean);
}
function stock(room, resource) {
    if (!room) return 0;
    return [room.storage, room.terminal].concat(labs(room)).reduce((n, s) => n + (s && s.store && s.store[resource] || 0), 0);
}
function requirements(parts) {
    const map = squads.BOOSTS_BY_PART(), result = {};
    for (const part of parts) {
        const type = typeof part === 'string' ? part : part.type;
        if (part.boost || part.hits === 0 || !map[type]) continue;
        result[map[type]] = (result[map[type]] || 0) + 30;
    }
    return result;
}
function add(into, values) { for (const r in values) into[r] = (into[r] || 0) + values[r]; }
// Guard quad and attack quad members (system.attackQuads) boost the same way.
function quadMember(c) { return !!(c && c.memory && (c.memory.guardSquad || c.memory.attackSquad)); }
function addSquad(need, room) {
    for (let slot = 0; slot < 4; slot++) add(need, requirements(squads.body(room.energyCapacityAvailable, slot)));
}
function prioritizeEnergy(name) {
    const room = Game.rooms[name];
    if (!room || !room.storage || !room.terminal) return;
    const list = Memory.energyNeedRooms || (Memory.energyNeedRooms = []);
    const i = list.indexOf(name);
    if (i !== -1) list.splice(i, 1);
    list.unshift(name);
}
// Labs are leased only for squads that can spawn soon: its shard's quads on (shardX quads are paused:
// guardSquads.xQuadsOn) and the spawn window within LEASE_EARLY of opening (safe mode ending within the
// lead time), or members already out. Otherwise the labs react. Leases on placeholder squads held four
// labs in each of ten shard2 rooms (E18N26's XGHO2, XKHO2, XZHO2 and an output with XLHO2) while
// the quads they were for could not spawn at all. A target not due yet still reserves its minerals
// (not sold, not used up); a paused one reserves nothing.
const LEASE_EARLY = 500;         // ticks before the spawn window: the lab worker loads four labs
function paused(t) {
    return t.shard === 'shardX' && !squads.xQuadsOn();
}
function spawnSoon(t) {
    const lead = t.lead || squads.leadTime(t);
    return squads.safeModeRemaining(t.shard, t.room) <= lead + squads.PREDEPLOY_MARGIN + LEASE_EARLY;
}
function membersOut(t) {
    return t.squads.some(q => !q.retired && q.slots.some(s => s.name && Game.creeps[s.name] && !Game.creeps[s.name].memory.guardBoostDone));
}
function prepare() {
    const next = {};
    const at = name => next[name] || (next[name] = { need: {}, assignments: {}, lease: false });
    for (const t of Object.values(squads.state().targets)) {
        if (t.stopped || !Game.rooms[t.home]) continue;
        const out = membersOut(t);
        if (paused(t) && !out) continue;
        const lease = out || spawnSoon(t);
        // Reserve both required formations before their just-in-time safe-mode departure, plus
        // one complete replacement, each at the home that would build it (sponsor or helper home,
        // squads.chooseHome). Existing pending squads are counted below, at their own home;
        // boosted posted squads no longer need minerals.
        const desired = t.desired || squads.DESIRED_SQUADS || 2;
        const live = t.squads.filter(q => !q.retired);
        const standby = Math.max(1, desired - live.length + 1);
        const planned = live.slice();
        const homes = new Set();
        for (let n = 0; n < standby; n++) {
            const home = squads.chooseHome(t, planned);
            planned.push({ home });
            if (Game.rooms[home]) { addSquad(at(home).need, Game.rooms[home]); homes.add(home); if (lease) at(home).lease = true; }
        }
        for (const q of live) {
            const home = squads.homeOf(t, q), room = Game.rooms[home];
            if (!room) continue;
            for (const slot of q.slots) {
                const creep = slot.name && Game.creeps[slot.name];
                if (slot.name && (!creep || creep.memory.guardBoostDone)) continue;
                add(at(home).need, requirements(creep ? creep.body : squads.body(room.energyCapacityAvailable, slot.slot)));
                homes.add(home);
                if (lease) at(home).lease = true;
            }
        }
        for (const home of homes) prioritizeEnergy(home);
    }
    // Attack quads (system.attackQuads) boost at the same leased labs, with the same four compounds. What
    // the guard quads need here is kept apart (guardNeed): attack squads only spawn on the stock above it.
    for (const name in next) next[name].guardNeed = Object.assign({}, next[name].need);
    // ...and the guards of terminal nodes (system.nodeDefense) that need T3.
    for (const a of require('system.attackQuads').boostNeeds().concat(require('system.nodeDefense').boostNeeds())) {
        if (!Game.rooms[a.home]) continue;
        add(at(a.home).need, a.need);
        if (a.lease) { at(a.home).lease = true; prioritizeEnergy(a.home); }
    }
    for (const name in next) {
        const r = next[name], room = Game.rooms[name], list = labs(room);
        if (!r.guardNeed) r.guardNeed = {};
        if (!Object.keys(r.need).length) { delete next[name]; continue; }
        const lease = r.lease;
        delete r.lease;
        if (!lease) continue;      // minerals reserved, labs left to react
        const old = state().rooms[name];
        const used = new Set();
        for (const resource of Object.keys(r.need)) {
            const previous = old && Object.keys(old.assignments).find(id => old.assignments[id] === resource);
            let lab = list.find(l => l.id === previous && !used.has(l.id));
            if (!lab) lab = list.find(l => l.mineralType === resource && !used.has(l.id));
            if (!lab) lab = list.find((l, i) => !used.has(l.id) && i !== 3 && i !== 4 && !l.mineralAmount);
            if (!lab) lab = list.find((l, i) => !used.has(l.id) && i >= 5);
            if (!lab) lab = list.find((l, i) => !used.has(l.id) && i < 3);
            if (lab) { used.add(lab.id); r.assignments[lab.id] = resource; }
        }
    }
    state().rooms = next;
}
function roomState(name) { return Memory.guardBoosts && Memory.guardBoosts.rooms[name]; }
function reserved(name, resource) { const r = roomState(name); return r && r.need[resource] || 0; }
function assignment(name, id) { const r = roomState(name); return r && r.assignments[id]; }
function empireNeed() {
    const out = {};
    for (const r of Object.values(Memory.guardBoosts && Memory.guardBoosts.rooms || {})) add(out, r.need);
    return out;
}
function shortages(name) {
    const r = roomState(name), room = Game.rooms[name], out = {};
    if (r) for (const mineral in r.need) out[mineral] = Math.max(0, r.need[mineral] - stock(room, mineral));
    return out;
}
// MOVE is the one boost a quad never leaves without (XZHO2: 4x fatigue removed). Unboosted, a quad
// of 10 MOVE to 40 other parts crawls at a quarter speed and the trip outlasts it.
const MOVE_BOOST = () => RESOURCE_CATALYZED_ZYNTHIUM_ALKALIDE;
function moveBoosted(creep) {
    return !(creep.body || []).some(p => p.type === MOVE && !p.boost && p.hits !== 0);
}
// Out of the way while waiting at home: at least PARK_RANGE from the labs, storage and terminal.
// A crowd of quad members waiting beside the labs kept the lab worker from reaching them (E1N16:
// sixteen members around the lab block, the XZHO2 lab empty with 4,000 in the storage).
const PARK_RANGE = 4;
function parkAway(creep) {
    const room = creep.room;
    if (!room || creep.fatigue || creep.room.name !== creep.memory.homeRoom || !creep.pos || !creep.pos.inRangeTo) return false;
    const busy = labs(room).concat([room.storage, room.terminal].filter(Boolean));
    if (!busy.some(s => creep.pos.inRangeTo(s, PARK_RANGE - 1))) return false;
    const path = PathFinder.search(creep.pos, busy.map(s => ({ pos: s.pos, range: PARK_RANGE })), {
        flee: true, maxRooms: 1, plainCost: 2, swampCost: 10,
        roomCallback: name => (name === room.name ? require('traveler').Traveler.getStructureMatrix(room) : false),
    });
    if (!path.path.length) return false;
    creep.move(creep.pos.getDirectionTo(path.path[0]));
    return true;
}
let usedTick, usedLabs = new Set();
// Boost a quad member at its home's leased labs. The other boosts get a bounded window (100 ticks,
// or the departure to relieve the posted squad) for compounds still on their way; MOVE is waited for
// however long it takes (squads.spawnOrder only spawns a member when its home has an XZHO2 lab and
// the stock for it). Past the window it no longer waits, but still takes every boost whose lab holds
// it now (a few ticks of lab visits). The departure used to end boosting outright: a replacement
// squad spawns member by member (~150 ticks each) and its departure had always passed before the
// first boost, so every replacement left with only MOVE boosted (E1N16, E26N32 against boosted
// Harabi quads, with all four compounds loaded in their labs).
// opts.forming: the rest of the squad is still spawning. The window doesn't start until it has
// (boosting goes on meanwhile as compounds become ready).
function boost(creep, opts = {}) {
    const m = creep.memory;
    // Finished with parts unboosted (the old departure cut, see above) but still assembling at home
    // with their compound in its lab: boosting reopens, once.
    if (m.guardBoostDone && !m.guardTopUp && m.guardPhase === 'assembling' && creep.room && creep.room.name === m.homeRoom) {
        const r = roomState(m.homeRoom), needed = requirements(creep.body || []);
        const ready = r && Object.keys(needed).some(resource => Object.keys(r.assignments).some(id => {
            const lab = r.assignments[id] === resource && Game.getObjectById(id);
            return lab && (lab.store[resource] || 0) >= 30 && (lab.store[RESOURCE_ENERGY] || 0) >= 20;
        }));
        if (ready) { m.guardTopUp = 1; delete m.guardBoostDone; m.guardSkipped = []; }
    }
    if (m.guardBoostDone) return false;
    if (creep.spawning) return true;
    if (m.guardBoostStart === undefined || opts.forming) m.guardBoostStart = Game.time;
    const deadline = Math.min(m.guardBoostStart + 100, m.guardDeparture === undefined ? Infinity : m.guardDeparture);
    const finish = () => { m.guardBoostDone = true; m.guardPhase = 'assembling'; delete m.guardBlocked; return false; };
    if (creep.room.name !== m.homeRoom) return finish();
    const late = Game.time >= deadline;
    // Not done until MOVE is boosted: wait at home, saying why.
    const waitForMove = reason => { m.guardPhase = 'boosting'; m.guardBlocked = reason; parkAway(creep); return true; };
    if (usedTick !== Game.time) { usedTick = Game.time; usedLabs = new Set(); }
    const needed = requirements(creep.body);
    const room = creep.room, r = roomState(room.name);
    if (!r) return moveBoosted(creep) ? finish() : waitForMove('no boost labs leased for XZHO2');
    m.guardSkipped = m.guardSkipped || [];
    // MOVE first; after the deadline, only what its lab can apply right now.
    const labOf = resource => {
        const labId = Object.keys(r.assignments).find(id => r.assignments[id] === resource);
        return labId && Game.getObjectById(labId);
    };
    const applicable = resource => {
        const lab = labOf(resource);
        return !!lab && (lab.store[resource] || 0) >= 30 && (lab.store[RESOURCE_ENERGY] || 0) >= 20;
    };
    const order = Object.keys(needed).sort((a, b) => (b === MOVE_BOOST()) - (a === MOVE_BOOST()))
        .filter(resource => !late || resource === MOVE_BOOST() || (!m.guardSkipped.includes(resource) && applicable(resource)));
    if (late && moveBoosted(creep) && !order.length) return finish();
    for (const resource of order) {
        const isMove = resource === MOVE_BOOST();
        if (!isMove && m.guardSkipped.includes(resource)) continue;
        const lab = labOf(resource);
        if (!lab || stock(room, resource) < 30) {
            if (isMove) return waitForMove(lab ? 'waiting for XZHO2 stock' : 'waiting for an XZHO2 lab');
            // Not in stock yet: it may still arrive (terminal sends) until the window is over.
            continue;
        }
        m.guardPhase = 'boosting';
        if (usedLabs.has(lab.id)) return true;
        const count = Math.min(needed[resource] / 30, Math.floor((lab.store[resource] || 0) / 30),
            Math.floor((lab.store[RESOURCE_ENERGY] || 0) / 20));
        if (!count) {
            // In stock but not in the lab yet: the lab worker is bringing it. Wait out of its way.
            m.guardBlocked = 'waiting for ' + resource + ' in its lab';
            parkAway(creep);
            return true;
        }
        delete m.guardBlocked;
        if (!creep.pos.isNearTo(lab)) { creep.travelTo(lab, { range: 1, maxRooms: 1 }); return true; }
        const result = lab.boostCreep(creep, count);
        if (result === OK) usedLabs.add(lab.id);
        else if (result !== ERR_NOT_ENOUGH_RESOURCES && result !== ERR_TIRED) m.guardSkipped.push(resource);
        return true;
    }
    // Parts left unboosted while the squad is still spawning or the window is open: keep waiting.
    if ((opts.forming || !late) && Object.keys(needed).length) { m.guardPhase = 'boosting'; parkAway(creep); return true; }
    return moveBoosted(creep) ? finish() : waitForMove('XZHO2 not applied yet');
}
// Can this home boost every MOVE part of a member with this body? An XZHO2 lab leased here, and
// enough XZHO2 for it on top of what members already waiting at home will still take.
function moveReady(homeName, parts) {
    const room = Game.rooms[homeName], r = roomState(homeName), resource = MOVE_BOOST();
    const need = requirements(parts)[resource] || 0;
    if (!need) return true;
    if (!room || !r) return false;
    const labId = Object.keys(r.assignments).find(id => r.assignments[id] === resource);
    if (!labId || !Game.getObjectById(labId)) return false;
    let pending = 0;
    for (const c of runtimeCache.squadCreeps()) {
        if (!quadMember(c) || c.memory.guardBoostDone || c.memory.homeRoom !== homeName) continue;
        pending += requirements((c.body || []).filter(p => p.type === MOVE))[resource] || 0;
    }
    return stock(room, resource) - pending >= need;
}
// Is every compound a member with this body takes already in its leased lab here, with the energy to apply
// it, on top of what members already waiting at home will still take? The resource missing, or null.
// Attack members spawn only then (system.attackQuads.spawnOrder): spawned while the lab worker was still
// fetching compounds, they spent their life waiting at home.
function labsReady(homeName, parts) {
    const r = roomState(homeName);
    const need = requirements(parts);
    const pending = {};
    for (const c of runtimeCache.squadCreeps()) {
        if (!quadMember(c) || c.memory.guardBoostDone || c.memory.homeRoom !== homeName) continue;
        add(pending, requirements(c.body || []));
    }
    let energy = 0;
    for (const resource in need) {
        const labId = r && Object.keys(r.assignments).find(id => r.assignments[id] === resource);
        const lab = labId && Game.getObjectById(labId);
        if (!lab) return resource;
        const want = need[resource] + (pending[resource] || 0);
        if ((lab.store[resource] || 0) < want) return resource;
        if ((lab.store[RESOURCE_ENERGY] || 0) < want / 30 * 20) return 'energy for ' + resource;
        energy += want;
    }
    return null;
}
module.exports = { prepare, stock, requirements, reserved, assignment, empireNeed, shortages, roomState, boost, moveBoosted, moveReady, labsReady,
    labNeedingEnergy, mineralsUrgent, energyHaulers, labEnergyWant, parkAway };
// Lease hauling runs before legacy instructions. It also releases any stale legacy lab task.
// Energy a leased lab needs for the boosts planned in it: 20 per boosted part (a part takes 30 of
// the compound), at most a full lab. It used to be filled to 2000 regardless.
const BOOST_ENERGY_PER_PART = 20, MINERAL_PER_PART = 30;
function labEnergyWant(r, mineral) {
    return Math.min(2000, Math.ceil((r.need[mineral] || 0) / MINERAL_PER_PART) * BOOST_ENERGY_PER_PART);
}
function mineralWant(r, mineral) {
    return Math.min(3000, r.need[mineral] || 0);
}
// A leased lab short of energy for its boosts (closest to the creep), or null. Distributors and
// mules fill these (creep.distributor) once the spawns and extensions are full.
function labNeedingEnergy(creep) {
    const room = creep.room, r = roomState(room.name);
    if (!r) return null;
    const labs = Object.keys(r.assignments).map(id => Game.getObjectById(id)).filter(lab => lab &&
        (lab.store[RESOURCE_ENERGY] || 0) < labEnergyWant(r, r.assignments[lab.id]) && lab.store.getFreeCapacity(RESOURCE_ENERGY) > 0);
    return labs.length ? creep.pos.findClosestByRange(labs) : null;
}
// Boost work that needs the lab worker on minerals right now: a leased lab short of its compound
// (with stock to bring), or a quad member at home still waiting to be boosted. While true the lab
// worker does not turn distributor, and one that has comes back.
function mineralsUrgent(room) {
    const r = room && roomState(room.name);
    if (!r) return false;
    for (const id of Object.keys(r.assignments)) {
        const lab = Game.getObjectById(id), mineral = r.assignments[id];
        if (!lab) continue;
        if (lab.mineralType && lab.mineralType !== mineral && lab.mineralAmount > 0) return true;
        if ((lab.store[mineral] || 0) < mineralWant(r, mineral) && stock(room, mineral) - (lab.store[mineral] || 0) > 0) return true;
    }
    return runtimeCache.squadCreeps().some(c => quadMember(c) && !c.memory.guardBoostDone &&
        c.memory.homeRoom === room.name);
}
// Creeps that fill lab energy here (other than lab workers on loan as distributors).
function energyHaulers(room) {
    return Object.values(Game.creeps).filter(c => c.memory && c.room && c.room.name === room.name && !c.spawning &&
        c.memory.homeRoom === room.name && c.memory.previousPriority !== 'labWorker' &&
        ['distributor', 'distributorNearDeath', 'mule', 'muleNearDeath'].includes(c.memory.priority)).length > 0;
}

// Leased labs in the order the lab worker fills them: first those short of what members waiting at
// home right now still need (MOVE first: they can't leave without it), then the top-ups for squads
// still to come. Filling in lease order kept E26N32's lab worker topping up XGHO2 and XKHO2 for
// future squads while a member waited at home on an empty XZHO2 lab.
function leaseOrder(room, r, leaseIds) {
    const waiting = {};
    for (const c of runtimeCache.squadCreeps()) {
        if (quadMember(c) && !c.memory.guardBoostDone && c.memory.homeRoom === room.name) add(waiting, requirements(c.body || []));
    }
    const rank = id => {
        const lab = Game.getObjectById(id), mineral = r.assignments[id];
        if (!lab) return 3;
        if ((lab.store[mineral] || 0) >= (waiting[mineral] || 0)) return 2;
        return mineral === MOVE_BOOST() ? 0 : 1;
    };
    return leaseIds.slice().sort((a, b) => rank(a) - rank(b));
}

function workLabs(creep) {
    const room = creep.room, r = roomState(room.name);
    const leaseIds = r ? Object.keys(r.assignments) : [];
    const old = creep.memory.guardLabTask;
    if (!leaseIds.length && !old) return false;
    const carried = creep.store || creep.carry || {};
    const cargo = Object.keys(carried).find(resource => carried[resource] > 0);
    const act = (method, target, resource, amount) => {
        const result = creep[method](target, resource, amount);
        if (result === ERR_NOT_IN_RANGE) creep.travelTo(target, { range: 1, maxRooms: 1 });
        return result;
    };
    if (old) {
        const lab = Game.getObjectById(old.lab);
        if (cargo) {
            const accepted = lab && assignment(room.name, lab.id) &&
                (cargo === RESOURCE_ENERGY || assignment(room.name, lab.id) === cargo) &&
                (!lab.mineralType || lab.mineralType === cargo || cargo === RESOURCE_ENERGY);
            const target = accepted && lab.store.getFreeCapacity(cargo) > 0 ? lab :
                [room.terminal, room.storage].find(s => s && s.store.getFreeCapacity(cargo) > 0);
            if (target) act('transfer', target, cargo);
            else delete creep.memory.guardLabTask;
            return !!target;
        }
        delete creep.memory.guardLabTask;
    }
    if (cargo) return false;
    const capacity = creep.store && creep.store.getFreeCapacity ? creep.store.getFreeCapacity() : creep.carryCapacity;
    let hauled;     // (every creep of the shard is asked: once, and only if a lab gets that far)
    for (const id of leaseOrder(room, r, leaseIds)) {
        const lab = Game.getObjectById(id), mineral = r.assignments[id];
        if (!lab) continue;
        if (lab.mineralType && lab.mineralType !== mineral && lab.mineralAmount > 0) {
            const result = act('withdraw', lab, lab.mineralType);
            if (result === OK || result === ERR_NOT_IN_RANGE) {
                creep.memory.guardLabTask = { lab: id, flush: true };
                delete creep.memory.structureTarget; delete creep.memory.direction;
                return true;
            }
        }
        // The compound only: lab energy is the distributors' job (labNeedingEnergy). Only a room
        // with no distributor or mule leaves the energy to the lab worker too, after the compounds.
        if (hauled === undefined) hauled = energyHaulers(room);
        const resources = hauled ? [mineral] : [mineral, RESOURCE_ENERGY];
        for (const resource of resources) {
            const want = resource === RESOURCE_ENERGY ? labEnergyWant(r, mineral) : mineralWant(r, mineral);
            const missing = want - (lab.store[resource] || 0);
            if (missing <= 0) continue;
            const source = [room.terminal, room.storage].find(s => s && s.store[resource] > 0);
            if (!source) continue;
            const amount = Math.min(capacity, missing, source.store[resource]);
            if (amount <= 0) continue;
            const result = act('withdraw', source, resource, amount);
            if (result === OK || result === ERR_NOT_IN_RANGE) {
                creep.memory.guardLabTask = { lab: id };
                delete creep.memory.structureTarget; delete creep.memory.direction;
                delete creep.memory.idleUntil;
                return true;
            }
        }
    }
    // Do not execute an instruction that was issued before the lab became leased.
    if (creep.memory.structureTarget && leaseIds.includes(creep.memory.structureTarget)) {
        delete creep.memory.structureTarget; delete creep.memory.direction;
    }
    return false;
}
module.exports.workLabs = workLabs;
module.exports.leaseOrder = leaseOrder;

// The next job on a room's leased boost labs, for the operator (creep.baseOp, BOOST_LABS), in the lab
// worker's order (leaseOrder: what members waiting at home need first): a wrong mineral to take out, the
// compound to bring up to its want (mineralWant), or the energy for its boosts (labEnergyWant).
// { kind: 'flush' | 'fill', lab, resource, amount, from } or null.
function labTask(room) {
    const r = room && roomState(room.name);
    if (!r) return null;
    const stores = [room.terminal, room.storage].filter(Boolean);
    for (const id of leaseOrder(room, r, Object.keys(r.assignments))) {
        const lab = Game.getObjectById(id), mineral = r.assignments[id];
        if (!lab) continue;
        if (lab.mineralType && lab.mineralType !== mineral && lab.mineralAmount > 0) {
            return { kind: 'flush', lab, resource: lab.mineralType, amount: lab.mineralAmount };
        }
        const want = mineralWant(r, mineral) - (lab.store[mineral] || 0);
        const from = stores.find(s => (s.store[mineral] || 0) > 0);
        if (want > 0 && from) return { kind: 'fill', lab, resource: mineral, amount: Math.min(want, from.store[mineral]), from };
        const energy = labEnergyWant(r, mineral) - (lab.store[RESOURCE_ENERGY] || 0);
        const source = stores.slice().reverse().find(s => (s.store[RESOURCE_ENERGY] || 0) >= energy);
        if (energy > 0 && source) return { kind: 'fill', lab, resource: RESOURCE_ENERGY, amount: energy, from: source };
    }
    return null;
}
module.exports.labTask = labTask;
