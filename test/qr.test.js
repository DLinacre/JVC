'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const qr = require('../lib/qr');

// Reference matrices produced by an independent encoder (npm "qrcode", byte mode, level M) for the
// same version + mask our encoder chooses. See test/fixtures/qr-reference.json.
const REF = require('./fixtures/qr-reference.json');

test('matches an independent reference encoder module-for-module (versions 2..10)', () => {
  for (const [text, ref] of Object.entries(REF)) {
    const m = qr.encode(text);
    assert.equal(m.version, ref.version, `${text.slice(0, 20)}: version`);
    assert.equal(m.mask, ref.mask, `${text.slice(0, 20)}: mask`);
    assert.equal(m.size, ref.rows.length);
    for (let y = 0; y < m.size; y++) {
      let row = '';
      for (let x = 0; x < m.size; x++) row += m.get(x, y);
      assert.equal(row, ref.rows[y], `${text.slice(0, 20)}: row ${y}`);
    }
  }
});

test('structure: finder patterns, timing, dark module, format bits decode to the chosen mask', () => {
  const m = qr.encode('http://192.168.1.23:8765');
  const finderOk = (ox, oy) => {
    for (let dy = 0; dy < 7; dy++) for (let dx = 0; dx < 7; dx++) {
      const d = Math.max(Math.abs(dx - 3), Math.abs(dy - 3));
      const expect = d <= 1 || d === 3 ? 1 : 0;
      if (m.get(ox + dx, oy + dy) !== expect) return false;
    }
    return true;
  };
  assert.ok(finderOk(0, 0) && finderOk(m.size - 7, 0) && finderOk(0, m.size - 7));
  for (let i = 8; i < m.size - 8; i++) {
    assert.equal(m.get(i, 6), i % 2 === 0 ? 1 : 0);
    assert.equal(m.get(6, i), i % 2 === 0 ? 1 : 0);
  }
  assert.equal(m.get(8, m.size - 8), 1, 'dark module');
  // Read the 15 format bits back from the top-left copy and verify the BCH + mask id.
  let format = 0;
  for (let i = 0; i < 15; i++) {
    let bit;
    if (i < 6) bit = m.get(8, i);
    else if (i < 8) bit = m.get(8, i + 1);
    else if (i < 9) bit = m.get(7, 8);
    else bit = m.get(14 - i, 8);
    format |= bit << i;
  }
  const unmasked = format ^ 0x5412;
  assert.equal(qr._internal.bch(unmasked >> 10, 0x537, 15), unmasked, 'format BCH valid');
  assert.equal((unmasked >> 10) & 7, m.mask, 'mask id in format info');
  assert.equal((unmasked >> 13) & 3, 0, 'ECC level M');
});

test('version selection and limits', () => {
  assert.equal(qr.encode('A').version, 1);
  assert.equal(qr.encode('x'.repeat(14)).version, 1); // 14 bytes fits v1-M (16 codewords: 4+8 bits header + 14*8 = 124 <= 128)
  assert.equal(qr.encode('x'.repeat(15)).version, 2);
  assert.equal(qr.encode('x'.repeat(213)).version, 10);
  assert.throws(() => qr.encode('x'.repeat(214)), RangeError);
  assert.equal(qr.encode('').size, 21);
});

test('reed-solomon known vector (ISO 18004 Annex example, 10 EC codewords)', () => {
  const data = [0x10, 0x20, 0x0c, 0x56, 0x61, 0x80, 0xec, 0x11, 0xec, 0x11, 0xec, 0x11, 0xec, 0x11, 0xec, 0x11];
  assert.deepEqual(qr._internal.rsEncode(data, 10), [0xa5, 0x24, 0xd4, 0xc1, 0xed, 0x36, 0xc7, 0x87, 0x2c, 0x55]);
});

test('toSvg and toTerminal render', () => {
  const svg = qr.toSvg('http://192.168.1.23:8765', { scale: 4, margin: 2 });
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.match(svg, /<path d="M/);
  const term = qr.toTerminal('hi');
  const lines = term.split('\n');
  assert.equal(lines.length, Math.ceil((21 + 4) / 2));
  assert.ok(lines.every((l) => [...l].length === 25));
});
