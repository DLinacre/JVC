'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const rc5 = require('../lib/rc5');

test('frame bits: address 1, command 12 (Power), toggle 0', () => {
  //            S1 S2 T  A4 A3 A2 A1 A0  C5 C4 C3 C2 C1 C0
  assert.deepEqual(rc5.frameBits(1, 12, 0), [1, 1, 0, 0, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0]);
  assert.equal(rc5.frameValue(1, 12, 0), 0b11000001001100);
  assert.equal(rc5.frameValue(1, 12, 1), 0b11100001001100);
});

test('frame value round-trips through decodeFrameValue for every address/command/toggle', () => {
  for (let a = 0; a < 32; a += 7) {
    for (let c = 0; c < 64; c++) {
      for (const t of [0, 1]) {
        assert.deepEqual(rc5.decodeFrameValue(rc5.frameValue(a, c, t)), { address: a, command: c, toggle: t });
      }
    }
  }
});

test('timings: Manchester encoding of Power, starts with a mark, 889/1778 µs only', () => {
  const t = rc5.timings(1, 12, 0);
  // Hand-derived from the bit pattern 1 1 0 00001 001100 ("1" = space,mark / "0" = mark,space), leading space dropped.
  assert.deepEqual(t, [889, 889, 1778, 889, 889, 889, 889, 889, 889, 889, 889, 1778, 1778, 889, 889, 1778, 889, 889, 1778, 889, 889, 889]);
  assert.ok(t.every((d) => d === 889 || d === 1778));
  // Whole frame is 14 bit-cells minus the silent first half-bit.
  assert.equal(t.reduce((a, b) => a + b, 0), 14 * 1778 - 889);
});

test('timings with gap pad the frame to the 114 ms RC5 repeat period', () => {
  const t = rc5.timings(1, 12, 0, { withGap: true });
  assert.equal(t.length % 2, 0, 'must end on a space');
  assert.equal(t.reduce((a, b) => a + b, 0) + 889, rc5.FRAME_PERIOD_US);
});

test('pronto hex: 36 kHz frequency word and burst-pair count', () => {
  const p = rc5.pronto(1, 12, 0).split(' ');
  assert.equal(p[0], '0000');
  assert.equal(p[1], '0073'); // 36 kHz
  assert.equal(p[2], '0000');
  const pairs = parseInt(p[3], 16);
  assert.equal(p.length, 4 + pairs * 2);
  assert.equal(p[4], '0020'); // first mark = 32 cycles = 889 µs
  assert.equal(p[6], '0040'); // 1778 µs = 64 cycles
});

test('LIRC 13-bit code = field(1) toggle(0) address(5) command(6)', () => {
  assert.equal(rc5.lircCode(1, 12), 0x104c);
  assert.equal(rc5.lircCode(0, 0), 0x1000);
  assert.equal(rc5.lircCode(31, 63), 0x17ff); // toggle bit 11 is always 0 in the conf; LIRC flips it via toggle_bit_mask
});

test('IRremoteESP8266 / Tasmota 12-bit data with toggle at bit 11', () => {
  assert.equal(rc5.irremoteEsp8266Data(1, 12, 0), 0x04c);
  assert.equal(rc5.irremoteEsp8266Data(1, 12, 1), 0x84c);
  assert.equal(rc5.irremoteEsp8266Data(1, 56, 0), 120); // Source, matches generated codes
});

test('flipper parsed block format', () => {
  assert.equal(rc5.flipperBlock('Power', 1, 12), ['#', 'name: Power', 'type: parsed', 'protocol: RC5', 'address: 01 00 00 00', 'command: 0C 00 00 00'].join('\n'));
});

test('ToggleTracker flips on new presses and holds during auto-repeat', () => {
  const tr = new rc5.ToggleTracker();
  const a = tr.next(16);
  assert.equal(tr.next(16, true), a, 'held key keeps toggle');
  assert.equal(tr.next(16, true), a);
  assert.equal(tr.next(16), a ^ 1, 'new press of the same key flips');
  const b = tr.next(17, true);
  assert.notEqual(b, a ^ 1, 'repeat flag for a *different* key still counts as a new press');
});

test('range checks', () => {
  assert.throws(() => rc5.frameBits(32, 0));
  assert.throws(() => rc5.frameBits(0, 64));
  assert.throws(() => rc5.frameBits(-1, 0));
  assert.throws(() => rc5.frameBits(1.5, 0));
});
