'use strict';
/**
 * Philips RC5 encoder (the protocol used by Vestel-platform TVs: JVC, Bush, Toshiba, Hitachi ...)
 *
 * Frame (14 bits, MSB first, bi-phase / Manchester, 36 kHz carrier):
 *
 *   S1  S2  T  A4 A3 A2 A1 A0  C5 C4 C3 C2 C1 C0
 *
 *   S1 = 1 (start)                S2 = 1 (field bit; "0" would mean extended RC5x command >= 64)
 *   T  = toggle, flips on every NEW key press, constant while a key is held (auto-repeat)
 *   A  = 5-bit device address      C = 6-bit command
 *
 * Bit cell = 1778 µs (64 carrier cycles). Logic "1" = space then mark, logic "0" = mark then space.
 * Frames repeat every 114 ms (64 bit cells) while a key is held.
 */

const CARRIER_HZ = 36000;
const HALF_BIT_US = 889;            // 32 cycles @ 36 kHz = 888.9 µs
const BIT_US = HALF_BIT_US * 2;      // 1778 µs
const FRAME_BITS = 14;
const FRAME_PERIOD_US = 64 * BIT_US; // 113 792 µs

function assertRange(name, v, max) {
  if (!Number.isInteger(v) || v < 0 || v > max) {
    throw new RangeError(`${name} must be an integer 0..${max}, got ${v}`);
  }
}

/** The 14 frame bits as an array of 0/1, MSB first. */
function frameBits(address, command, toggle = 0) {
  assertRange('address', address, 31);
  assertRange('command', command, 63);
  const t = toggle ? 1 : 0;
  const bits = [1, 1, t];
  for (let i = 4; i >= 0; i--) bits.push((address >> i) & 1);
  for (let i = 5; i >= 0; i--) bits.push((command >> i) & 1);
  return bits;
}

/** 14-bit integer value of the frame (S1 S2 T A C). */
function frameValue(address, command, toggle = 0) {
  return frameBits(address, command, toggle).reduce((acc, b) => (acc << 1) | b, 0);
}

/**
 * Raw mark/space timings in microseconds, alternating and starting with a MARK.
 * (The very first half-bit of S1 is a space, which is silence before the frame, so it's dropped.)
 * Optionally appends the inter-frame gap so the sequence can be looped for repeats.
 */
function timings(address, command, toggle = 0, { withGap = false } = {}) {
  const levels = [];
  for (const bit of frameBits(address, command, toggle)) {
    // "1" = space,mark ; "0" = mark,space
    if (bit) levels.push(0, 1);
    else levels.push(1, 0);
  }
  // Collapse runs of equal level into durations.
  const out = [];
  let cur = levels[0];
  let run = 0;
  for (const lv of levels) {
    if (lv === cur) run += HALF_BIT_US;
    else {
      out.push(run);
      cur = lv;
      run = HALF_BIT_US;
    }
  }
  out.push(run);
  // Drop the leading silence (S1's first half is a space).
  if (levels[0] === 0) out.shift();
  if (withGap) {
    const used = out.reduce((a, b) => a + b, 0);
    const gap = FRAME_PERIOD_US - used - (levels[0] === 0 ? HALF_BIT_US : 0);
    if (out.length % 2 === 1) out.push(gap); // ends on mark -> add gap as trailing space
    else out[out.length - 1] += gap;        // ends on space -> extend it
  }
  return out;
}

/**
 * Pronto HEX (format 0000) — accepted by Broadlink tools, Logitech Harmony, Global Caché, iRule, etc.
 * One frame followed by the inter-frame gap, in carrier cycles.
 */
function pronto(address, command, toggle = 0) {
  const freqCode = Math.round(1000000 / (CARRIER_HZ * 0.241246)); // 0x0073 for 36 kHz
  const t = timings(address, command, toggle, { withGap: true });
  const cycles = t.map((us) => Math.max(1, Math.round((us * CARRIER_HZ) / 1e6)));
  const pairs = cycles.length / 2;
  const words = [0x0000, freqCode, 0x0000, pairs, ...cycles];
  return words.map((w) => w.toString(16).toUpperCase().padStart(4, '0')).join(' ');
}

/**
 * LIRC "RC5" code: 13 bits = field(1) toggle(0) address(5) command(6).
 * Pairs with: bits 13, flags RC5|CONST_LENGTH, toggle_bit_mask 0x800, one/zero 889 889, plead 889.
 */
function lircCode(address, command) {
  assertRange('address', address, 31);
  assertRange('command', command, 63);
  return 0x1000 | (address << 6) | command;
}

/**
 * IRremoteESP8266 / Tasmota value for `sendRC5(data, 12)` or
 * `IRsend {"Protocol":"RC5","Bits":12,"Data":<value>}`: toggle(bit 11) address(5) command(6).
 */
function irremoteEsp8266Data(address, command, toggle = 0) {
  assertRange('address', address, 31);
  assertRange('command', command, 63);
  return ((toggle ? 1 : 0) << 11) | (address << 6) | command;
}

/** Flipper Zero "parsed" signal block for an .ir file. Flipper manages the toggle bit itself. */
function flipperBlock(name, address, command) {
  assertRange('address', address, 31);
  assertRange('command', command, 63);
  const hex = (v) => `${v.toString(16).toUpperCase().padStart(2, '0')} 00 00 00`;
  return ['#', `name: ${name}`, 'type: parsed', 'protocol: RC5', `address: ${hex(address)}`, `command: ${hex(command)}`].join('\n');
}

/** Flipper Zero "raw" signal block (useful if a device only supports raw capture/replay). */
function flipperRawBlock(name, address, command, toggle = 0) {
  const data = timings(address, command, toggle, { withGap: false });
  return ['#', `name: ${name}`, 'type: raw', `frequency: ${CARRIER_HZ}`, 'duty_cycle: 0.33', `data: ${data.join(' ')}`].join('\n');
}

/**
 * Decode a 14-bit frame value or raw timings back to {address, command, toggle}.
 * Handy for tests and for verifying captures.
 */
function decodeFrameValue(value) {
  if (!Number.isInteger(value) || value < 0 || value >= 1 << FRAME_BITS) throw new RangeError('bad frame value');
  const s1 = (value >> 13) & 1;
  const s2 = (value >> 12) & 1;
  if (s1 !== 1) throw new Error('RC5 start bit S1 must be 1');
  const toggle = (value >> 11) & 1;
  const address = (value >> 6) & 0x1f;
  const command = (value & 0x3f) | (s2 ? 0 : 0x40); // RC5x: S2=0 means command bit 6 set
  return { address, command, toggle };
}

/** Tracks the RC5 toggle bit across presses, as a real remote does. */
class ToggleTracker {
  constructor() {
    this.toggle = 0;
    this.lastCommand = null;
  }
  /**
   * @param {number} command RC5 command about to be sent
   * @param {boolean} repeat true when this is an auto-repeat of a key that is still held
   * @returns {0|1} toggle bit to use for this frame
   */
  next(command, repeat = false) {
    if (!(repeat && this.lastCommand === command)) this.toggle ^= 1;
    this.lastCommand = command;
    return this.toggle;
  }
}

module.exports = {
  CARRIER_HZ,
  HALF_BIT_US,
  BIT_US,
  FRAME_BITS,
  FRAME_PERIOD_US,
  frameBits,
  frameValue,
  timings,
  pronto,
  lircCode,
  irremoteEsp8266Data,
  flipperBlock,
  flipperRawBlock,
  decodeFrameValue,
  ToggleTracker,
};
