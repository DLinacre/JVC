'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadMap } = require('../lib/map');
const builder = require('../scripts/build-ir-files');

const map = loadMap();

test('universal map has exactly 47 keys, RC5 address 0x01, 36 kHz', () => {
  assert.equal(map.keys.length, 47);
  assert.equal(map.address, 1);
  assert.equal(map.ir.carrierHz, 36000);
  assert.equal(map.ir.protocol, 'RC5');
});

test('every key has a unique id, unique RC5 command (0..63) and the WiFi code follows 1000 + RC5', () => {
  const ids = new Set();
  const cmds = new Set();
  for (const k of map.all) {
    assert.ok(!ids.has(k.id), `duplicate id ${k.id}`);
    assert.ok(!cmds.has(k.rc5), `duplicate rc5 ${k.rc5}`);
    ids.add(k.id);
    cmds.add(k.rc5);
    assert.ok(k.rc5 >= 0 && k.rc5 <= 63);
    assert.equal(k.wifi, 1000 + k.rc5, `${k.id} wifi code`);
    assert.ok(k.flipper && k.lirc && k.name && k.group);
  }
});

/**
 * Oracle: Vestel Smart Center key codes as published independently of this project
 * (pyvesteltv, VestelSmartTVRemoteController, node-red-contrib-vestel-tv, hitachi-mb110-toolkit).
 * If the 1000+RC5 derivation ever disagrees with any of these, the test fails.
 */
const SMART_CENTER_ORACLE = {
  d0: 1000, d1: 1001, d2: 1002, d3: 1003, d4: 1004, d5: 1005, d6: 1006, d7: 1007, d8: 1008, d9: 1009,
  back: 1010, aspect: 1011, power: 1012, mute: 1013, language: 1015, vol_up: 1016, vol_down: 1017,
  info: 1018, down: 1019, up: 1020, left: 1021, right: 1022, stop: 1024, play: 1025, rewind: 1027,
  fast_forward: 1028, subtitle: 1031, ch_up: 1032, ch_down: 1033, last_channel: 1034, audio: 1035,
  exit: 1037, favourites: 1040, sleep: 1042, quick_menu: 1043, channel_list: 1045, browser: 1046,
  guide: 1047, menu: 1048, pause: 1049, yellow: 1050, record: 1051, blue: 1052, ok: 1053,
  green: 1054, red: 1055, source: 1056, media: 1057,
};

test('WiFi codes agree with the independently published Vestel Smart Center table', () => {
  for (const [id, code] of Object.entries(SMART_CENTER_ORACLE)) {
    const k = map.get(id);
    assert.ok(k, `oracle key ${id} missing from map`);
    assert.equal(k.wifi, code, `${id}: map says ${k.wifi}, Smart Center table says ${code}`);
  }
});

/** Oracle: the Flipper-IRDB capture of a Vestel UK Freeview Play set (Bush DLED32287HDCNTDFVP), 47 keys. */
const FLIPPER_IRDB_ORACLE = {
  Power: 0x0c, Vol_up: 0x10, Vol_dn: 0x11, Mute: 0x0d, Info: 0x12, Ch_next: 0x20, Ch_prev: 0x21, Up: 0x14, Down: 0x13, Left: 0x15,
  Right: 0x16, Back: 0x0a, Ok: 0x35, Exit: 0x25, Input: 0x38, Red: 0x37, Green: 0x36, Yellow: 0x32, Blue: 0x34, Play: 0x19, Pause: 0x31,
  Fast_fo: 0x1c, Fast_ba: 0x1b, Stop: 0x18, Quick_Menu: 0x2b, Language: 0x0f, Subtitle: 0x1f, 1: 1, 2: 2, 3: 3, 4: 4, 5: 5, 6: 6, 7: 7, 8: 8, 9: 9, 0: 0,
  Netflix: 0x27, Browser: 0x2e, Media: 0x39, Youtube: 0x3b, Freeview_Play: 0x1a, Aspect_Ratio: 0x0b, Guide: 0x2f, Text: 0x3c, TV: 0x26,
  // "No_Function" in the capture = 0x33, which Smart Center tables identify as Record:
  Record: 0x33,
};

test('IR commands agree with the Flipper-IRDB Vestel UK Freeview Play capture (all 47)', () => {
  assert.equal(Object.keys(FLIPPER_IRDB_ORACLE).length, 47);
  const byFlipper = new Map(map.keys.map((k) => [k.flipper, k]));
  for (const [name, cmd] of Object.entries(FLIPPER_IRDB_ORACLE)) {
    const k = byFlipper.get(String(name));
    assert.ok(k, `flipper key ${name} missing`);
    assert.equal(k.rc5, cmd, `${name}: map 0x${k.rc5.toString(16)} vs capture 0x${cmd.toString(16)}`);
  }
});

test('lookups', () => {
  assert.equal(map.get('power').rc5, 12);
  assert.equal(map.byRc5(53).id, 'ok');
  assert.equal(map.byWifi(1012).id, 'power');
  assert.equal(map.byWifi(1255).id, 'text', 'alt codes resolve too');
  assert.equal(map.get('nope'), null);
  const json = JSON.parse(JSON.stringify(map));
  assert.equal(json.keys.length, map.all.length);
});

test('generated IR files in ir/ are up to date with remote-map.json (run: npm run build:ir)', () => {
  const files = builder.build(map);
  for (const [rel, content] of Object.entries(files)) {
    const file = path.join(builder.OUT, rel);
    assert.ok(fs.existsSync(file), `${rel} missing`);
    assert.equal(fs.readFileSync(file, 'utf8'), content, `${rel} is stale`);
  }
});

test('flipper file: valid header, one parsed RC5 block per key, address 01', () => {
  const txt = builder.build(map)[`flipper/${builder.BASENAME}.ir`];
  assert.ok(txt.startsWith('Filetype: IR signals file\nVersion: 1\n'));
  const blocks = txt.split('\n#\n').slice(1);
  assert.equal(blocks.length, map.all.length);
  for (const b of blocks) {
    assert.match(b, /^name: .+\ntype: parsed\nprotocol: RC5\naddress: 01 00 00 00\ncommand: [0-9A-F]{2} 00 00 00\n?$/);
  }
});

test('lirc file: parsable codes section with KEY_POWER 0x104C', () => {
  const txt = builder.build(map)['lirc/vestel_rc5.lircd.conf'];
  assert.match(txt, /begin remote[\s\S]*name\s+vestel_rc5[\s\S]*bits\s+13[\s\S]*flags\s+RC5\|CONST_LENGTH[\s\S]*toggle_bit_mask 0x800/);
  assert.match(txt, /KEY_POWER\s+0x104C/);
  assert.match(txt, /KEY_OK\s+0x1075/); // 0x1000 | 1<<6 | 0x35
});
