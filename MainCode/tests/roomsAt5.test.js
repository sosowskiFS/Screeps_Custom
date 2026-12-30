// Memory.RoomsAt5 (system.state): rooms run by the RCL5+ code, on links.
const test = require('node:test');
const assert = require('node:assert/strict');
const { harness, plain } = require('./harness');

function setup(rooms) {
    const h = harness({ 'system.flags': { checkTimedOutFlags() {} }, 'system.visuals': { displayGeneralPieGraphs() {} }, 'system.labs': { stockCached: () => ({}) } }), g = h.context;
    const add = (name, r) => { g.Game.rooms[name] = { name, controller: { my: true, level: r.level }, storage: r.storage === false ? undefined : {}, terminal: r.terminal ? {} : undefined, links: r.links,
        find() { return Array.from({ length: this.links }, (_, i) => ({ id: name + i, structureType: g.STRUCTURE_LINK })); } }; };
    for (const name in rooms) add(name, rooms[name]);
    const state = h.load('system.state');
    return { g, state, update: () => { g.Game.time++; state.updateRoomsAt5List(); return plain(g.Memory.RoomsAt5); } };
}
test('a room starts on links with two; losing one in a siege (W1N6, 9790000) does not send it back to the young rooms\' code', () => {
    const s = setup({ A: { level: 5, links: 1 } });
    assert.deepEqual(s.update(), [], 'one link, never on them before');
    s.g.Game.rooms.A.links = 2;
    assert.deepEqual(s.update(), ['A']);
    s.g.Game.rooms.A.links = 1;
    assert.deepEqual(s.update(), ['A']);
    s.g.Game.rooms.A.links = 0;
    assert.deepEqual(s.update(), [], 'none left: harvesters and containers again');
});
test('one dropped already comes back with one link where it has a terminal, on the first tick after a deploy', () => {
    const s = setup({ W1N6: { level: 7, links: 1, terminal: true }, B: { level: 7, links: 1, terminal: true, storage: false } });
    s.g.Memory.RoomsAt5 = [];
    s.g.Game.time = 1234;
    s.state.initializeGameState();
    assert.deepEqual(plain(s.g.Memory.RoomsAt5), ['W1N6']);
});
