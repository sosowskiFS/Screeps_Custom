// runtime.ism — shared access to InterShardMemory.
//
// Each shard has one InterShardMemory string. Several systems keep their own key in it
// (system.powerCreeps: 'pc', system.shardX: 'xs'). Each used to read the string, change its key and
// write it back; when two did so on the same tick, the later one wrote back a copy without the
// other's key (shardX's 'xs' was lost on every 100th tick, so shard2 never saw any candidates).
// Here the local data is parsed once and kept in heap: every set() changes that one object and
// writes it out whole, so no key is ever dropped. Remote shards are read at most once per tick.
// Without InterShardMemory (private servers, tests without a stub) or other shards (the Seasonal
// World, runtime.world) everything is a no-op.
let local = null;
const remote = { tick: -1, data: Object.create(null) };
// Each shard's string as last read, and what it parsed to: they publish every 10 ticks or so, and were parsed every tick
// (shard3, with nothing to guard: 0.4 CPU). What get() returns is shared between ticks: read only.
const parsed = Object.create(null);

function available() {
    return typeof InterShardMemory !== 'undefined' && require('runtime.world').multiShard();
}

function parse(raw) {
    try {
        const data = raw ? JSON.parse(raw) : {};
        return data && typeof data === 'object' ? data : {};
    } catch (e) {
        return {};
    }
}

function localData() {
    if (!local) local = parse(InterShardMemory.getLocal());
    return local;
}

// This shard's value under `key`.
function getLocal(key) {
    if (!available()) return undefined;
    return localData()[key];
}

// Set (or with undefined/null, remove) this shard's `key`, keeping every other key.
function setLocal(key, value) {
    if (!available()) return;
    const data = localData();
    if (value === undefined || value === null) delete data[key];
    else data[key] = value;
    InterShardMemory.setLocal(JSON.stringify(data));
}

// Another shard's value under `key` (this shard: the local value).
function get(shard, key) {
    if (!available()) return undefined;
    if (shard === Game.shard.name) return getLocal(key);
    if (remote.tick !== Game.time) {
        remote.tick = Game.time;
        remote.data = Object.create(null);
    }
    if (!(shard in remote.data)) {
        let raw = null;
        try {
            raw = InterShardMemory.getRemote(shard);
        } catch (e) {
            raw = null;
        }
        const last = parsed[shard];
        remote.data[shard] = last && last.raw === raw ? last.data : (parsed[shard] = { raw, data: parse(raw) }).data;
    }
    return remote.data[shard][key];
}

// Tests: forget the heap copies.
function reset() {
    local = null;
    remote.tick = -1;
    for (const shard in parsed) delete parsed[shard];
}

module.exports = { available, get, getLocal, setLocal, reset };
