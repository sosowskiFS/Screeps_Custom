const test = require('node:test');
const assert = require('node:assert/strict');
const { harness } = require('./harness');

const SIGN = '素早いウサギ 🐇';
function setup({ level = 7, sign } = {}) {
    const h = harness();
    const signed = [];
    const controller = { my: true, level, sign };
    const creep = { owner: { username: 'me' }, memory: {}, room: { controller },
        signController: (c, text) => { signed.push(text); return 0; } };
    return { creep, signed, fn: h.load('creep.salvager').signController };
}

test('an idle salvager beside the controller signs it when the sign is not ours, once a life', () => {
    let s = setup({ sign: { username: 'someone', text: 'hi' } });
    assert.equal(s.fn(s.creep), true);
    assert.deepEqual(s.signed, [SIGN]);
    assert.equal(s.fn(s.creep), false, 'checked once');
    s = setup({});
    s.fn(s.creep);
    assert.deepEqual(s.signed, [SIGN], 'no sign at all');
});

test('our own sign is kept below RCL8; at RCL8 a different one of ours is replaced, the same one left', () => {
    let s = setup({ sign: { username: 'me', text: 'old' } });
    s.fn(s.creep);
    assert.deepEqual(s.signed, []);
    s = setup({ level: 8, sign: { username: 'me', text: 'old' } });
    s.fn(s.creep);
    assert.deepEqual(s.signed, [SIGN]);
    s = setup({ level: 8, sign: { username: 'me', text: SIGN } });
    s.fn(s.creep);
    assert.deepEqual(s.signed, []);
});
