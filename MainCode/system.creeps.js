const { roles, fallback, tierOf } = require('creep.registry');
const governor = require('runtime.cpuGovernor');
const creep_baseOp = require('creep.baseOp');
const roomCpu = require('runtime.roomCpu');
const profile = require('runtime.profile');
const { depositBeforeDeath } = require('creep.logistics');

// Home logistics roles that can die carrying a full load (energy, minerals, power).
const BANK_BEFORE_DEATH = new Set(['mule', 'muleNearDeath', 'distributor', 'distributorNearDeath',
    'labWorker', 'labWorkerNearDeath', 'upSupplier', 'upSupplierNearDeath', 'supplier', 'supplierNearDeath',
    'scraper', 'scraperNearDeath', 'salvager', 'salvagerNearDeath']);

// One failing creep must not stop every creep after it. Log each error once per
// 100 ticks per role so a persistent bug cannot flood the console or burn CPU.
const lastReported = Object.create(null);
function report(kind, name, role, error) {
    const key = kind + ':' + role;
    if (lastReported[key] !== undefined && Game.time - lastReported[key] < 100) return;
    lastReported[key] = Game.time;
    console.log(`[${kind} ${name} (${role})] ${error && error.stack ? error.stack : error}`);
}

const shardX = require('system.shardX');
const HARASSER_KEY = '~harasser';
const HARASSER_ROLES = new Set(['harasser', 'harasserNearDeath']);

// On an exit tile a creep changes rooms every tick it stays there: thinned to one tick in four it was back where it came
// from on each of its turns and never got over (shard2, 2026-12-24). It runs every tick until it is off the border.
function onExit(creep) {
    const p = creep.pos;
    return !!p && (p.x === 0 || p.y === 0 || p.x === 49 || p.y === 49);
}

function handleCreepOperations() {
    const roomsAt5 = new Set(Memory.RoomsAt5 || []);
    // Each creep's CPU is charged to its home room (remote creeps count toward their base).
    const cpu = roomCpu.timer();
    const prof = profile.on();   // per-role CPU (runtime.profile), only while profiling
    // Nothing shed (shed 0): every creep runs, so no tier is worked out.
    const everyone = governor.thinsNothing();
    for (const name in Game.creeps) {
        const creep = Game.creeps[name];
        // Over budget, the governor thins optional (then economy) creeps on a staggered share of
        // ticks; essential creeps always run.
        // A tick on which even the lowest tier has a slot: it runs whatever its tier, so none is worked out.
        if (!creep.spawning && (everyone || onExit(creep) || governor.shouldRun(name, 'optional') || (prof ? profile.measure('creep.tier', () => governor.shouldRun(name, tierOf(creep))) : governor.shouldRun(name, tierOf(creep))))) {
            // Harassers are a bonus role that only uses free CPU: tracked apart from room costs
            // (system.expansion subtracts them when deciding whether a new room fits).
            const home = HARASSER_ROLES.has(creep.memory.priority) ? HARASSER_KEY : (creep.memory.homeRoom || creep.room.name);
            const run = roles[creep.memory.priority] || fallback;
            const start = prof ? Game.cpu.getUsed() : 0;
            try {
                // Bound for shardX: walk to the corner and through its portal first (system.shardX).
                if (creep.memory.guardSquad) {
                    require('creep.guardQuad').run(creep);
                } else if (creep.memory.attackSquad) {
                    require('creep.attackQuad').run(creep);
                } else if (shardX.portalStep(creep)) {
                    // handled
                } else if (require('defense.shelter').step(creep)) {
                    // its room attacked, and its work outside the walls: it stays in (or runs in)
                } else if (!(BANK_BEFORE_DEATH.has(creep.memory.priority) && depositBeforeDeath(creep))) {
                    run(creep, roomsAt5.has(creep.room.name));
                }
            } catch (error) {
                report('creep', name, creep.memory.priority, error);
            }
            if (prof) profile.role(creep.memory.guardSquad ? 'guardQuad' : creep.memory.attackSquad ? 'attackQuad' : creep.memory.priority, Game.cpu.getUsed() - start);
            cpu.lap(home);
        }
    }
    for (const name in Game.powerCreeps) {
        const creep = Game.powerCreeps[name];
        if (creep.shard !== Game.shard.name) continue;
        const home = creep.memory.homeRoom || (creep.room && creep.room.name);
        const start = prof ? Game.cpu.getUsed() : 0;
        try {
            if (creep.memory.priority === 'baseOp') creep_baseOp.run(creep);
            else creep.memory.priority = 'baseOp';
        } catch (error) {
            report('powerCreep', name, creep.memory.priority, error);
        }
        if (prof) profile.role('powerCreep:baseOp', Game.cpu.getUsed() - start);
        cpu.lap(home);
    }
}
module.exports = { handleCreepOperations };
