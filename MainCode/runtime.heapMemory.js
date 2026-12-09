// runtime.heapMemory — Memory keys kept in heap (global) only.
//
// Memory is serialized at the end of every tick and parsed at the start of the next. These keys
// are rebuilt from the game every few ticks anyway (structure id lists, cached room configs,
// tower and remote-mining caches, per-room CPU averages), so carrying them through Memory only
// costs CPU. Each tick the main loop attaches them to Memory (same object every tick, so all
// code keeps using Memory.labList etc. unchanged) and detaches them before Memory is saved.
//
// After a global reset the heap is empty: these keys start out missing, exactly as on a fresh
// Memory, and are rebuilt by their owners on first use (room scans run before creeps act).
const HEAP_KEYS = ['labList', 'linkList', 'sourceList', 'mineralList', 'extractorList', 'powerSpawnList',
    'factoryList', 'nukerList', 'observerList', 'roomConfigs', 'structureScanTick', 'repairTarget',
    'towerTargetTick', 'towerPickedTarget', 'towerNeedEnergy', 'mineralTotals', 'remotePlan', 'roomCPU', 'linkRoles',
    'isSpawning', 'labFlex'];

const heap = Object.create(null);

// Each creep's Traveler data (creep.memory._trav: its path and travel state) lives in heap too: it
// changes on every move and was ~10% of Memory. After a global reset a moving creep plans its path
// once more. Readers keep using creep.memory._trav.
let trav = Object.create(null);   // 'c:name' (creep) / 'p:name' (power creep) -> its _trav
const TRAV_LISTS = { c: 'creeps', p: 'powerCreeps' };

// Start of tick (after memory initialization): put the heap copies on Memory.
function attach() {
    for (const key of HEAP_KEYS) {
        if (heap[key] === undefined && Memory[key] !== undefined) heap[key] = Memory[key];   // first tick
        if (heap[key] !== undefined) Memory[key] = heap[key];
    }
    for (const id in trav) {
        const list = Memory[TRAV_LISTS[id[0]]];
        const m = list && list[id.slice(2)];
        if (m && m._trav === undefined) m._trav = trav[id];
    }
}

// End of tick: keep whatever object the key holds now (some code replaces it), then take it
// out of Memory so it is not serialized.
function detach() {
    for (const key of HEAP_KEYS) {
        if (Memory[key] !== undefined) heap[key] = Memory[key];
        delete Memory[key];
    }
    const next = Object.create(null);
    for (const prefix in TRAV_LISTS) {
        const list = Memory[TRAV_LISTS[prefix]];
        for (const name in list) {
            const m = list[name];
            if (m && m._trav !== undefined) {
                next[prefix + ':' + name] = m._trav;
                delete m._trav;
            }
        }
    }
    trav = next;
}

// Read a heap-only key from outside the tick loop (console commands, tests).
function get(key) {
    return Memory[key] !== undefined ? Memory[key] : heap[key];
}

// A creep's heap-only travel data from outside the tick loop (console, tests).
function travOf(name, power = false) {
    const list = Memory[power ? 'powerCreeps' : 'creeps'];
    const m = list && list[name];
    return m && m._trav !== undefined ? m._trav : trav[(power ? 'p:' : 'c:') + name];
}

module.exports = { attach, detach, get, travOf, HEAP_KEYS };
