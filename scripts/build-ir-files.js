#!/usr/bin/env node
'use strict';
/**
 * Generate every infrared artefact from remote-map.json:
 *
 *   ir/flipper/JVC_Bush_Vestel_UK_FreeviewPlay.ir      Flipper Zero (parsed RC5 signals)
 *   ir/flipper/JVC_Bush_Vestel_UK_FreeviewPlay_raw.ir  Flipper Zero (raw timings, for devices that only replay raw)
 *   ir/lirc/vestel_rc5.lircd.conf                      LIRC
 *   ir/codes.csv                                       Pronto HEX + LIRC + Tasmota/IRremoteESP8266 values per key
 *   ir/codes.json                                      Same, machine readable
 *   docs/key-table.md                                  Human-readable key table for the README
 *
 * Run: npm run build:ir   (also checked by the test-suite so the files can't go stale)
 */
const fs = require('node:fs');
const path = require('node:path');
const { loadMap } = require('../lib/map');
const rc5 = require('../lib/rc5');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'ir');
const BASENAME = 'JVC_Bush_Vestel_UK_FreeviewPlay';

function flipperFile(map, { raw = false } = {}) {
  const head = [
    'Filetype: IR signals file',
    'Version: 1',
    `# ${map.name}`,
    `# Protocol: RC5, carrier ${map.ir.carrierHz} Hz, address 0x${map.address.toString(16).padStart(2, '0').toUpperCase()}`,
    `# ${map.keys.length} keys from the universal map${map.extraKeys.length ? ` + ${map.extraKeys.length} extra keys at the end` : ''}`,
    '# Generated from remote-map.json by scripts/build-ir-files.js - do not edit by hand',
  ];
  const blocks = map.all.map((k) => (raw ? rc5.flipperRawBlock(k.flipper, map.address, k.rc5, 0) : rc5.flipperBlock(k.flipper, map.address, k.rc5)));
  return `${[...head, ...blocks].join('\n')}\n`;
}

function lircFile(map) {
  const codes = map.all.map((k) => `          ${k.lirc.padEnd(20)} 0x${rc5.lircCode(map.address, k.rc5).toString(16).toUpperCase().padStart(4, '0')}`);
  return `${[
    `# ${map.name}`,
    '# RC5 @ 36 kHz, address 0x01. Generated from remote-map.json by scripts/build-ir-files.js',
    '#   irsend SEND_ONCE vestel_rc5 KEY_POWER',
    '',
    'begin remote',
    '  name            vestel_rc5',
    '  bits            13',
    '  flags           RC5|CONST_LENGTH',
    '  eps             30',
    '  aeps            100',
    '',
    `  one             ${rc5.HALF_BIT_US}   ${rc5.HALF_BIT_US}`,
    `  zero            ${rc5.HALF_BIT_US}   ${rc5.HALF_BIT_US}`,
    `  plead           ${rc5.HALF_BIT_US}`,
    `  gap             ${rc5.FRAME_PERIOD_US}`,
    '  toggle_bit_mask 0x800',
    `  frequency       ${rc5.CARRIER_HZ}`,
    '  duty_cycle      33',
    '',
    '      begin codes',
    ...codes,
    '      end codes',
    '',
    'end remote',
  ].join('\n')}\n`;
}

function codesTable(map) {
  return map.all.map((k) => ({
    id: k.id,
    name: k.name,
    extra: k.extra,
    rc5Address: map.address,
    rc5Command: k.rc5,
    rc5CommandHex: `0x${k.rc5.toString(16).toUpperCase().padStart(2, '0')}`,
    wifiCode: k.wifi,
    wifiAlt: k.wifiAlt,
    lircKey: k.lirc,
    lircCode: `0x${rc5.lircCode(map.address, k.rc5).toString(16).toUpperCase().padStart(4, '0')}`,
    tasmota: `IRsend {"Protocol":"RC5","Bits":12,"Data":${rc5.irremoteEsp8266Data(map.address, k.rc5, 0)}}`,
    prontoToggle0: rc5.pronto(map.address, k.rc5, 0),
    prontoToggle1: rc5.pronto(map.address, k.rc5, 1),
  }));
}

function csv(rows) {
  const cols = ['id', 'name', 'extra', 'rc5Address', 'rc5Command', 'rc5CommandHex', 'wifiCode', 'lircKey', 'lircCode', 'tasmota', 'prontoToggle0'];
  const esc = (v) => {
    const s = String(v ?? '');
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return `${[cols.join(','), ...rows.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\n')}\n`;
}

function keyTable(map) {
  const h = (n) => `0x${n.toString(16).toUpperCase().padStart(2, '0')}`;
  const header = '| Key | RC5 cmd | WiFi code | Flipper name | LIRC |\n|---|---|---|---|---|\n';
  let out = `# Key table\n\nRC5 address **${h(map.address)}**, carrier **${map.ir.carrierHz / 1000} kHz**. WiFi code = Vestel Smart Center key code (1000 + RC5 command).\n\n${header}`;
  for (const k of map.keys) out += `| ${k.name} | ${h(k.rc5)} | ${k.wifi}${k.wifiAlt.length ? ` (alt ${k.wifiAlt.join('/')})` : ''} | ${k.flipper} | ${k.lirc} |\n`;
  out += `\n**Extra keys** (not in the ${map.keys.length}-key universal map, confirmed from other Vestel RC5 captures / Smart Center tables):\n\n${header}`;
  for (const k of map.extraKeys) out += `| ${k.name} | ${h(k.rc5)} | ${k.wifi} | ${k.flipper} | ${k.lirc} |\n`;
  return out;
}

function build(map = loadMap()) {
  return {
    [`flipper/${BASENAME}.ir`]: flipperFile(map),
    [`flipper/${BASENAME}_raw.ir`]: flipperFile(map, { raw: true }),
    'lirc/vestel_rc5.lircd.conf': lircFile(map),
    'codes.csv': csv(codesTable(map)),
    'codes.json': `${JSON.stringify({ name: map.name, ir: map.ir, keys: codesTable(map) }, null, 2)}\n`,
    '../docs/key-table.md': keyTable(map),
  };
}

function write(files = build()) {
  for (const [rel, content] of Object.entries(files)) {
    const file = path.join(OUT, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
    console.log(`wrote ${path.relative(ROOT, file)} (${content.length} bytes)`);
  }
}

if (require.main === module) write();

module.exports = { build, write, flipperFile, lircFile, codesTable, keyTable, OUT, BASENAME };
