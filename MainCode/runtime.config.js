// A profile taken without the console: on from the first tick to the last, per shard, then off by itself. Its
// results (Memory.profile, Memory.phaseCPU) are dropped 5,000 ticks later (runtime.profile.endTick).
const PROFILE_WINDOW = { shardX: [9839400, 9839520] };
const shard = () => Game.shard && Game.shard.name;
function inWindow() {
    const w = PROFILE_WINDOW[shard()];
    return !!w && Game.time >= w[0] && Game.time < w[1];
}

// Defaults preserve existing behavior unless noted. Change Memory.settings in the console.
module.exports = {
    visualsEnabled: () => !Memory.settings || Memory.settings.visuals !== false,
    profilingEnabled: () => !!(Memory.settings && Memory.settings.profile) || inWindow(),
    // Ticks past the shard's window (below), undefined without one.
    profileWindowOver: () => (PROFILE_WINDOW[shard()] ? Game.time - PROFILE_WINDOW[shard()][1] : undefined),
    PROFILE_WINDOW,
    // Per shard (Memory is): false stops all remote mining there, the automatic nodes and the
    // hand-placed FarMining flags alike. Creeps already out work until they die. Set on shard3
    // (12 CPU, over its limit at the top shed level) on 2026-12-01.
    remoteMiningEnabled: () => !Memory.settings || Memory.settings.remoteMining !== false,
    // Off by default: every successful creep.say() is billed like an action (~0.2 CPU).
    creepSpeechEnabled: () => !!(Memory.settings && Memory.settings.creepSpeech),
    // Off by default: path lines and stuck/fatigue circles are drawn for every travelTo.
    travelerVisualsEnabled: () => !!(Memory.settings && Memory.settings.travelerVisuals),
};
