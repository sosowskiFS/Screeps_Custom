// runtime.segments — rarely read Memory keys kept in RawMemory segments instead of Memory.
//
// Memory is parsed every tick (and saved at its end), so its size costs CPU on every tick. These
// keys are big and read only now and then: the base plans (base.builder) and shardX's scouting
// records (system.shardX: xs.tag, xs.seen). Each has its own segment.
//
//   attach (tick start)  the key goes back on Memory: the same heap object as last tick, so all code
//                        keeps using Memory.basePlan etc. After a global reset it is parsed once from
//                        its segment.
//   detach (tick end)    the key is taken off Memory. Its segment is rewritten when it changed, checked
//                        every SAVE_EVERY ticks (staggered), or at once after touch(name).
//
// A global reset loses at most SAVE_EVERY ticks of changes that weren't touched (scouting records).
// A key stays in Memory, as before, while its segment isn't loaded yet (the first tick after this
// is deployed, or a segment request still pending) or when it outgrows a segment.
//
// ready(name) is false only on a tick where the key is neither in heap nor in Memory and its segment
// isn't loaded: its readers (base.builder.run, system.shardX.run) wait a tick instead of taking it
// for empty. Anything written to such a key on that tick is dropped.
//
// RawMemory.setActiveSegments replaces the whole list: other modules ask through activate(ids), which keeps these
// segments in it. (system.allies only writes its segment, 90, which takes no request.)
const KEYS = [
    { name: 'basePlan', path: ['basePlan'], id: 80 },
    { name: 'xs.tag', path: ['xs', 'tag'], id: 81 },
    { name: 'xs.seen', path: ['xs', 'seen'], id: 82 },
];
const OWN_IDS = KEYS.map(k => k.id);
const SEGMENT_MAX = 100 * 1024;   // the game's limit per segment (characters)
const SAVE_EVERY = 10;
const MAX_ACTIVE = 10;            // the game's limit of active segments
const MAX_WAIT = 5;               // ticks a reader waits for a segment before going on without it

const heap = Object.create(null);   // name -> { value, written, dirty, notReady, fallback }
let others = [];                    // segment ids other modules asked for (activate)

function enabled() {
    return typeof RawMemory !== 'undefined' && !!RawMemory && !!RawMemory.segments && typeof RawMemory.setActiveSegments === 'function';
}
function slot(name) {
    return heap[name] || (heap[name] = { value: undefined, written: undefined, dirty: false, notReady: false, fallback: false });
}
function parentOf(key, create) {
    let o = Memory;
    for (let i = 0; i < key.path.length - 1; i++) {
        const p = key.path[i];
        if (!o[p] || typeof o[p] !== 'object') {
            if (!create) return undefined;
            o[p] = {};
        }
        o = o[p];
    }
    return o;
}
const leaf = key => key.path[key.path.length - 1];
function loaded(id) {
    return RawMemory.segments[id] !== undefined;
}

function request(extra = []) {
    const ids = [];
    for (const id of OWN_IDS.concat(others, extra)) if (!ids.includes(id)) ids.push(id);
    RawMemory.setActiveSegments(ids.slice(0, MAX_ACTIVE));
}

// Other modules' segment requests: theirs plus ours.
function activate(ids) {
    others = (ids || []).filter(id => !OWN_IDS.includes(id));
    if (enabled()) request();
    else if (typeof RawMemory !== 'undefined' && RawMemory && typeof RawMemory.setActiveSegments === 'function') RawMemory.setActiveSegments(others);
}

function attach() {
    if (!enabled()) return;
    let missing = false;
    for (const key of KEYS) {
        const h = slot(key.name);
        h.notReady = false;
        const parent = parentOf(key, false);
        const inMemory = parent ? parent[leaf(key)] : undefined;
        if (inMemory !== undefined) {
            h.value = inMemory;   // not moved yet (or kept back last tick): Memory's copy is the newest
        } else if (h.value !== undefined) {
            parentOf(key, true)[leaf(key)] = h.value;
        } else if (loaded(key.id)) {
            const raw = RawMemory.segments[key.id];
            h.written = raw;
            if (raw) {
                try {
                    h.value = JSON.parse(raw);
                    parentOf(key, true)[leaf(key)] = h.value;
                } catch (e) {
                    console.log('[segments] ' + key.name + ': segment ' + key.id + ' unreadable, starting empty');
                    h.written = undefined;
                }
            }
        } else if ((h.waits = (h.waits || 0) + 1) <= MAX_WAIT) {
            h.notReady = true;
        } else if (h.waits === MAX_WAIT + 1) {
            console.log('[segments] segment ' + key.id + ' (' + key.name + ') never loaded: going on without it');
        }
        if (loaded(key.id)) h.waits = 0;
        else missing = true;
    }
    // Keep whatever else is loaded now (another module's segments) in the list.
    if (missing) request(Object.keys(RawMemory.segments).map(Number).filter(id => !isNaN(id)));
}

function detach() {
    if (!enabled()) return;
    KEYS.forEach((key, index) => {
        const h = slot(key.name);
        const parent = parentOf(key, false);
        const value = parent ? parent[leaf(key)] : undefined;
        if (h.notReady) {
            // Its data is still in the segment: drop what this tick made from nothing.
            if (parent) delete parent[leaf(key)];
            h.value = undefined;
            return;
        }
        h.value = value;
        if (!loaded(key.id)) return;   // can't write it yet: it stays in Memory
        const due = h.dirty || h.written === undefined || (Game.time + index * 3) % SAVE_EVERY === 0;
        if (value === undefined) {
            if (h.written !== '') RawMemory.segments[key.id] = h.written = '';
            h.dirty = false;
            return;
        }
        if (h.fallback && !due) return;
        if (due) {
            const text = JSON.stringify(value);
            h.dirty = false;
            if (text.length > SEGMENT_MAX) {
                if (!h.fallback) console.log('[segments] ' + key.name + ' is ' + text.length + ' characters, over a segment: kept in Memory');
                h.fallback = true;
                return;
            }
            h.fallback = false;
            if (text !== h.written) RawMemory.segments[key.id] = h.written = text;
        }
        delete parent[leaf(key)];
    });
}

// Rewrite the key's segment at the end of this tick (a change that must survive a global reset).
function touch(name) {
    slot(name).dirty = true;
}

function ready(name) {
    return !heap[name] || !heap[name].notReady;
}

// Read a key from outside the tick loop (console commands, tests).
function get(name) {
    const key = KEYS.find(k => k.name === name);
    if (!key) return undefined;
    const parent = parentOf(key, false);
    const value = parent ? parent[leaf(key)] : undefined;
    return value !== undefined ? value : heap[name] && heap[name].value;
}

module.exports = { attach, detach, activate, touch, ready, get, KEYS, SAVE_EVERY, SEGMENT_MAX };
