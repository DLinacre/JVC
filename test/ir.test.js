'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { IrBlaster } = require('../lib/ir');
const { loadMap } = require('../lib/map');
const { fakeBlaster } = require('./helpers/fakes');

const map = loadMap();

test('esp driver: sends address/command and manages the toggle bit across presses and holds', async () => {
  const b = await fakeBlaster();
  try {
    const ir = new IrBlaster({ driver: 'esp', host: b.host, address: 1 });
    await ir.send(16); // vol+ press
    await ir.send(16, { repeat: true }); // held
    await ir.send(16, { repeat: true });
    await ir.send(16); // released and pressed again
    await ir.send(12); // power
    const r = b.received;
    assert.equal(r.length, 5);
    assert.ok(r.every((x) => x.via === 'esp' && x.address === 1));
    assert.deepEqual(r.map((x) => x.command), [16, 16, 16, 16, 12]);
    assert.equal(r[0].toggle, r[1].toggle);
    assert.equal(r[1].toggle, r[2].toggle);
    assert.notEqual(r[2].toggle, r[3].toggle, 'a new press flips the toggle bit');
    assert.notEqual(r[3].toggle, r[4].toggle);
    assert.deepEqual(r.map((x) => x.repeat), [false, true, true, false, false]);
    assert.equal(await ir.reachable(), true);
  } finally {
    await b.close();
  }
});

test('tasmota driver: IRsend RC5 12-bit data = toggle<<11 | address<<6 | command', async () => {
  const b = await fakeBlaster();
  try {
    const ir = new IrBlaster({ driver: 'tasmota', host: `http://${b.host}/`, address: 1 });
    const r1 = await ir.send(12);
    const r2 = await ir.send(12);
    assert.equal(b.received.length, 2);
    assert.equal(b.received[0].Protocol, 'RC5');
    assert.equal(b.received[0].Bits, 12);
    assert.equal(b.received[0].Data & 0x7ff, 0x04c);
    assert.notEqual(b.received[0].Data >> 11, b.received[1].Data >> 11, 'toggle flipped between presses');
    assert.equal(r1.data ^ r2.data, 0x800);
    assert.equal(await ir.reachable(), true);
  } finally {
    await b.close();
  }
});

test('lirc driver: resolves KEY_ names from the map and shells out to irsend', async () => {
  const calls = [];
  const fakeExec = (bin, args, opts, cb) => {
    calls.push([bin, args]);
    cb(null, '', '');
  };
  const ir = new IrBlaster({ driver: 'lirc', map, execFileImpl: fakeExec });
  const r = await ir.send(12);
  assert.deepEqual(calls[0], ['irsend', ['SEND_ONCE', 'vestel_rc5', 'KEY_POWER']]);
  assert.equal(r.key, 'KEY_POWER');
  await ir.send(63, { lircKey: 'KEY_CUSTOM' });
  assert.deepEqual(calls[1][1], ['SEND_ONCE', 'vestel_rc5', 'KEY_CUSTOM']);
  await assert.rejects(() => ir.send(62), /No LIRC key name/);
  const failing = new IrBlaster({ driver: 'lirc', map, execFileImpl: (b, a, o, cb) => cb(new Error('boom'), '', 'no daemon') });
  await assert.rejects(() => failing.send(12), /irsend failed: no daemon/);
});

test('bad configuration and ranges', async () => {
  assert.throws(() => new IrBlaster({ driver: 'broadlink' }), /Unknown IR driver/);
  const ir = new IrBlaster({ driver: 'esp', host: '' });
  await assert.rejects(() => ir.send(12), /not configured/);
  await assert.rejects(() => ir.send(64), RangeError);
  const down = new IrBlaster({ driver: 'esp', host: '127.0.0.1:1', timeoutMs: 400 });
  await assert.rejects(() => down.send(12));
  assert.equal(await down.reachable(), false);
});
