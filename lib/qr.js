'use strict';
/**
 * Minimal QR Code encoder (ISO/IEC 18004), byte mode, error-correction level M, versions 1-10
 * (up to 213 bytes - plenty for a LAN URL). No dependencies. Verified against reference encoders
 * in test/qr.test.js.
 *
 *   const { encode, toSvg, toTerminal } = require('./qr');
 *   const { size, get } = encode('http://192.168.1.23:8765');   // get(x, y) -> 1 (dark) / 0 (light)
 */

// ---- GF(256) arithmetic for Reed-Solomon (primitive polynomial 0x11D) ----
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
})();
const gfMul = (a, b) => (a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]]);

function rsGenerator(degree) {
  let g = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array(g.length + 1).fill(0);
    for (let j = 0; j < g.length; j++) {
      next[j] ^= g[j];
      next[j + 1] ^= gfMul(g[j], EXP[i]);
    }
    g = next;
  }
  return g;
}

function rsEncode(data, degree) {
  const gen = rsGenerator(degree);
  const res = new Array(degree).fill(0);
  for (const byte of data) {
    const factor = byte ^ res.shift();
    res.push(0);
    if (factor) for (let i = 0; i < degree; i++) res[i] ^= gfMul(gen[i + 1], factor);
  }
  return res;
}

// ---- Version tables, error-correction level M ----
// [ecCodewordsPerBlock, group1Blocks, group1DataCodewords, group2Blocks, group2DataCodewords]
const EC_M = {
  1: [10, 1, 16, 0, 0],
  2: [16, 1, 28, 0, 0],
  3: [26, 1, 44, 0, 0],
  4: [18, 2, 32, 0, 0],
  5: [24, 2, 43, 0, 0],
  6: [16, 4, 27, 0, 0],
  7: [18, 4, 31, 0, 0],
  8: [22, 2, 38, 2, 39],
  9: [22, 3, 36, 2, 37],
  10: [26, 4, 43, 1, 44],
};
const ALIGNMENT = { 1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30], 6: [6, 34], 7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50] };
const MAX_VERSION = 10;

function dataCapacity(version) {
  const [, g1, d1, g2, d2] = EC_M[version];
  return g1 * d1 + g2 * d2; // codewords
}

function chooseVersion(byteLength) {
  for (let v = 1; v <= MAX_VERSION; v++) {
    const countBits = v <= 9 ? 8 : 16;
    const bitsNeeded = 4 + countBits + byteLength * 8;
    if (bitsNeeded <= dataCapacity(v) * 8) return v;
  }
  throw new RangeError(`Text too long for QR version ${MAX_VERSION}-M (${byteLength} bytes)`);
}

// ---- Bit buffer ----
class Bits {
  constructor() {
    this.bits = [];
  }
  push(value, count) {
    for (let i = count - 1; i >= 0; i--) this.bits.push((value >>> i) & 1);
  }
  get length() {
    return this.bits.length;
  }
}

function buildCodewords(bytes, version) {
  const [ecPerBlock, g1, d1, g2, d2] = EC_M[version];
  const capacityBits = dataCapacity(version) * 8;
  const b = new Bits();
  b.push(0b0100, 4); // byte mode
  b.push(bytes.length, version <= 9 ? 8 : 16);
  for (const x of bytes) b.push(x, 8);
  b.push(0, Math.min(4, capacityBits - b.length)); // terminator
  while (b.length % 8) b.bits.push(0);
  const data = [];
  for (let i = 0; i < b.length; i += 8) data.push(parseInt(b.bits.slice(i, i + 8).join(''), 2));
  for (let pad = 0xec; data.length < dataCapacity(version); pad ^= 0xec ^ 0x11) data.push(pad);

  // Split into blocks, compute EC, interleave.
  const blocks = [];
  let offset = 0;
  for (let i = 0; i < g1 + g2; i++) {
    const len = i < g1 ? d1 : d2;
    const chunk = data.slice(offset, offset + len);
    offset += len;
    blocks.push({ data: chunk, ec: rsEncode(chunk, ecPerBlock) });
  }
  const out = [];
  const maxData = Math.max(d1, d2);
  for (let i = 0; i < maxData; i++) for (const blk of blocks) if (i < blk.data.length) out.push(blk.data[i]);
  for (let i = 0; i < ecPerBlock; i++) for (const blk of blocks) out.push(blk.ec[i]);
  return out;
}

// ---- Matrix ----
function makeMatrix(version) {
  const size = version * 4 + 17;
  const modules = new Uint8Array(size * size); // 0/1
  const reserved = new Uint8Array(size * size); // function patterns
  const set = (x, y, v) => {
    modules[y * size + x] = v;
    reserved[y * size + x] = 1;
  };

  const finder = (cx, cy) => {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const x = cx + dx;
        const y = cy + dy;
        if (x < 0 || y < 0 || x >= size || y >= size) continue;
        const d = Math.max(Math.abs(dx), Math.abs(dy));
        set(x, y, d <= 1 || d === 3 ? 1 : 0);
      }
    }
  };
  finder(3, 3);
  finder(size - 4, 3);
  finder(3, size - 4);

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    set(i, 6, i % 2 === 0 ? 1 : 0);
    set(6, i, i % 2 === 0 ? 1 : 0);
  }

  // Alignment patterns
  const pos = ALIGNMENT[version];
  for (const cy of pos) {
    for (const cx of pos) {
      const nearFinder = (cx <= 8 && cy <= 8) || (cx <= 8 && cy >= size - 9) || (cx >= size - 9 && cy <= 8);
      if (nearFinder) continue; // the three corners next to finder patterns have no alignment pattern
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1 ? 1 : 0);
    }
  }

  // Reserve format info areas (+ dark module)
  for (let i = 0; i < 9; i++) {
    if (i !== 6) {
      set(i, 8, 0);
      set(8, i, 0);
    }
  }
  for (let i = 0; i < 8; i++) {
    set(size - 1 - i, 8, 0);
    set(8, size - 1 - i, 0);
  }
  set(8, size - 8, 1); // dark module

  // Reserve version info areas (v >= 7)
  if (version >= 7) {
    for (let i = 0; i < 6; i++) {
      for (let j = 0; j < 3; j++) {
        set(i, size - 11 + j, 0);
        set(size - 11 + j, i, 0);
      }
    }
  }
  return { size, modules, reserved };
}

function placeData(m, codewords) {
  const { size, modules, reserved } = m;
  const bits = [];
  for (const cw of codewords) for (let i = 7; i >= 0; i--) bits.push((cw >> i) & 1);
  let idx = 0;
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5; // skip the vertical timing column
    for (let k = 0; k < size; k++) {
      const y = upward ? size - 1 - k : k;
      for (const x of [right, right - 1]) {
        if (reserved[y * size + x]) continue;
        modules[y * size + x] = idx < bits.length ? bits[idx] : 0;
        idx++;
      }
    }
    upward = !upward;
  }
}

const MASKS = [
  (x, y) => (x + y) % 2 === 0,
  (x, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

function applyMask(m, maskId, target = m.modules.slice()) {
  const { size, reserved } = m;
  const fn = MASKS[maskId];
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (!reserved[y * size + x] && fn(x, y)) target[y * size + x] ^= 1;
  return target;
}

function bch(value, poly, bits) {
  // Returns value with BCH remainder appended (poly degree = bits - dataBits).
  const degree = 31 - Math.clz32(poly);
  let rem = value << degree;
  for (let i = bits - 1; i >= degree; i--) if (rem & (1 << i)) rem ^= poly << (i - degree);
  return (value << degree) | rem;
}

function writeFormat(m, maskId, target) {
  const { size } = m;
  const data = (0b00 << 3) | maskId; // ECC level M = 00
  const format = bch(data, 0x537, 15) ^ 0x5412;
  const at = (row, col, v) => (target[row * size + col] = v);
  for (let i = 0; i < 15; i++) {
    const b = (format >> i) & 1;
    // copy 1: column 8 (top-left finder, then bottom-left finder)
    if (i < 6) at(i, 8, b);
    else if (i < 8) at(i + 1, 8, b);
    else at(size - 15 + i, 8, b);
    // copy 2: row 8 (top-right finder, then top-left finder)
    if (i < 8) at(8, size - 1 - i, b);
    else if (i < 9) at(8, 7, b);
    else at(8, 14 - i, b);
  }
}

function writeVersion(m, version, target) {
  if (version < 7) return;
  const { size } = m;
  const v = bch(version, 0x1f25, 18);
  for (let i = 0; i < 18; i++) {
    const b = (v >> i) & 1;
    const a = Math.floor(i / 3);
    const c = size - 11 + (i % 3);
    target[c * size + a] = b; // bottom-left block (x = a, y = c)
    target[a * size + c] = b; // top-right block (x = c, y = a)
  }
}

function penalty(size, mod) {
  const at = (x, y) => mod[y * size + x];
  let score = 0;
  // N1: runs of 5+ same colour in rows/cols
  for (let y = 0; y < size; y++) {
    let runColor = at(0, y);
    let run = 1;
    for (let x = 1; x < size; x++) {
      if (at(x, y) === runColor) {
        run++;
        if (run === 5) score += 3;
        else if (run > 5) score += 1;
      } else {
        runColor = at(x, y);
        run = 1;
      }
    }
  }
  for (let x = 0; x < size; x++) {
    let runColor = at(x, 0);
    let run = 1;
    for (let y = 1; y < size; y++) {
      if (at(x, y) === runColor) {
        run++;
        if (run === 5) score += 3;
        else if (run > 5) score += 1;
      } else {
        runColor = at(x, y);
        run = 1;
      }
    }
  }
  // N2: 2x2 blocks
  for (let y = 0; y < size - 1; y++) for (let x = 0; x < size - 1; x++) {
    const c = at(x, y);
    if (c === at(x + 1, y) && c === at(x, y + 1) && c === at(x + 1, y + 1)) score += 3;
  }
  // N3: finder-like patterns 1011101 with 0000 on either side
  const P1 = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
  const P2 = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
  const matches = (get) => {
    let m1 = true;
    let m2 = true;
    for (let i = 0; i < 11; i++) {
      const v = get(i);
      if (v !== P1[i]) m1 = false;
      if (v !== P2[i]) m2 = false;
      if (!m1 && !m2) return false;
    }
    return true;
  };
  for (let y = 0; y < size; y++) for (let x = 0; x <= size - 11; x++) if (matches((i) => at(x + i, y))) score += 40;
  for (let x = 0; x < size; x++) for (let y = 0; y <= size - 11; y++) if (matches((i) => at(x, y + i))) score += 40;
  // N4: dark proportion
  let dark = 0;
  for (let i = 0; i < mod.length; i++) dark += mod[i];
  const pct = (dark * 100) / mod.length;
  const prev5 = Math.floor(pct / 5) * 5;
  score += (Math.min(Math.abs(prev5 - 50), Math.abs(prev5 + 5 - 50)) / 5) * 10;
  return score;
}

/**
 * Encode text (UTF-8) into a QR symbol.
 * @returns {{ size:number, version:number, mask:number, modules:Uint8Array, get:(x:number,y:number)=>number }}
 */
function encode(text, { mask = null } = {}) {
  const bytes = Buffer.from(String(text), 'utf8');
  const version = chooseVersion(bytes.length);
  const codewords = buildCodewords(bytes, version);
  const m = makeMatrix(version);
  placeData(m, codewords);

  let best = null;
  const candidates = mask === null ? [0, 1, 2, 3, 4, 5, 6, 7] : [mask];
  for (const id of candidates) {
    const masked = applyMask(m, id);
    writeFormat(m, id, masked);
    writeVersion(m, version, masked);
    const score = mask === null ? penalty(m.size, masked) : 0;
    if (!best || score < best.score) best = { id, masked, score };
  }
  const { size } = m;
  return { size, version, mask: best.id, modules: best.masked, get: (x, y) => best.masked[y * size + x] };
}

/** SVG string with a quiet zone, crisp at any scale. */
function toSvg(text, { scale = 6, margin = 4, dark = '#000', light = '#fff' } = {}) {
  const q = encode(text);
  const dim = (q.size + margin * 2) * scale;
  let path = '';
  for (let y = 0; y < q.size; y++) {
    for (let x = 0; x < q.size; x++) {
      if (q.get(x, y)) path += `M${(x + margin) * scale} ${(y + margin) * scale}h${scale}v${scale}h-${scale}z`;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dim} ${dim}" width="${dim}" height="${dim}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="${light}"/><path d="${path}" fill="${dark}"/></svg>`;
}

/** Compact terminal rendering using half-block characters (two rows per line). */
function toTerminal(text, { margin = 2 } = {}) {
  const q = encode(text);
  const size = q.size + margin * 2;
  const at = (x, y) => {
    const qx = x - margin;
    const qy = y - margin;
    if (qx < 0 || qy < 0 || qx >= q.size || qy >= q.size) return 0;
    return q.get(qx, qy);
  };
  const lines = [];
  for (let y = 0; y < size; y += 2) {
    let line = '';
    for (let x = 0; x < size; x++) {
      const top = at(x, y);
      const bottom = y + 1 < size ? at(x, y + 1) : 0;
      // Terminals are usually dark-on-light inverted; draw LIGHT modules as blocks so the code is light-on-dark-safe.
      line += top && bottom ? ' ' : top ? '▄' : bottom ? '▀' : '█';
    }
    lines.push(line);
  }
  return lines.join('\n');
}

module.exports = { encode, toSvg, toTerminal, MAX_VERSION, _internal: { rsEncode, bch, penalty, chooseVersion } };
