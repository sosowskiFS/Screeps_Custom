const test = require('node:test');
const assert = require('node:assert/strict');
const { harness } = require('./harness');

test('creeps on the way or being chased run every tick, whatever their tier (shardX shed level 2)', () => {
    const h = harness(), g = h.context;
    h.load('runtime.memory').ensureInitialized();
    let threats = [];
    h.load('combat.tactics').threatsAround = () => threats;
    const { tierOf } = h.load('creep.registry');
    const room = name => ({ name, find: () => [] });
    // A harasser on its way (no hostile in the room): every tick; waiting where it was sent with nobody about: thinned.
    assert.equal(tierOf({ room: room('E19N44'), memory: { priority: 'harasser', destination: 'E18N43' } }), 'essential');
    assert.equal(tierOf({ room: room('E18N43'), memory: { priority: 'harasser', destination: 'E18N43' } }), 'optional');
    // A remote hauler: economy, unless an armed hostile is about (here or across a border), or it just fled.
    const mule = { room: room('R1'), memory: { priority: 'farMule' } };
    assert.equal(tierOf(mule), 'economy');
    g.Game.time++;
    threats = [{ t: {}, x: 20, y: 52 }];
    assert.equal(tierOf(mule), 'essential', 'chased');
    g.Game.time++;
    threats = [];
    mule.memory.fled = g.Game.time - 2;
    assert.equal(tierOf(mule), 'essential', 'just fled');
    mule.memory.fled = g.Game.time - 10;
    assert.equal(tierOf(mule), 'economy');
});
