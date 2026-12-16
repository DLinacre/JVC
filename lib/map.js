'use strict';
/**
 * Loads remote-map.json and derives everything else from it:
 *  - WiFi (Vestel Smart Center) key code  = 1000 + RC5 command (unless overridden)
 *  - lookups by id / name / RC5 command / WiFi code
 *
 * This is the ONLY place that knows the key-code rule, so IR files, the HTTP API
 * and the web UI can never drift apart.
 */
const fs = require('node:fs');
const path = require('node:path');
const assets = require('./assets');

const MAP_PATH = path.join(__dirname, '..', 'remote-map.json');

const WIFI_BASE = 1000;
const RC5_COMMAND_MAX = 63; // 6-bit command
const RC5_ADDRESS_MAX = 31; // 5-bit address

function wifiCodeFor(rc5Command) {
  return WIFI_BASE + rc5Command;
}

function normaliseKey(raw, { extra = false } = {}) {
  if (!Number.isInteger(raw.rc5) || raw.rc5 < 0 || raw.rc5 > RC5_COMMAND_MAX) {
    throw new Error(`Key "${raw.id}" has invalid RC5 command ${raw.rc5}`);
  }
  return Object.freeze({
    id: raw.id,
    name: raw.name,
    group: raw.group,
    rc5: raw.rc5,
    wifi: Number.isInteger(raw.wifi) ? raw.wifi : wifiCodeFor(raw.rc5),
    wifiAlt: Object.freeze(Array.isArray(raw.wifiAlt) ? [...raw.wifiAlt] : []),
    flipper: raw.flipper || raw.name,
    lirc: raw.lirc || `KEY_${raw.id.toUpperCase()}`,
    repeatable: Boolean(raw.repeatable),
    extra,
    note: raw.note || null,
  });
}

function loadMap(mapPath = MAP_PATH) {
  const text = mapPath === MAP_PATH ? assets.readText('remote-map.json') : fs.readFileSync(mapPath, 'utf8');
  if (text === null) throw new Error('remote-map.json is missing from the bundle');
  const raw = JSON.parse(text);
  const address = raw.ir?.address;
  if (!Number.isInteger(address) || address < 0 || address > RC5_ADDRESS_MAX) {
    throw new Error(`remote-map.json: ir.address must be 0..${RC5_ADDRESS_MAX}`);
  }

  const keys = raw.keys.map((k) => normaliseKey(k));
  const extraKeys = (raw.extraKeys || []).map((k) => normaliseKey(k, { extra: true }));
  const all = [...keys, ...extraKeys];

  // Integrity: ids and RC5 commands must be unique across the whole table.
  const seenId = new Set();
  const seenRc5 = new Map();
  for (const k of all) {
    if (seenId.has(k.id)) throw new Error(`Duplicate key id "${k.id}"`);
    seenId.add(k.id);
    if (seenRc5.has(k.rc5)) {
      throw new Error(`RC5 command 0x${k.rc5.toString(16)} used by both "${seenRc5.get(k.rc5)}" and "${k.id}"`);
    }
    seenRc5.set(k.rc5, k.id);
  }

  const byId = new Map(all.map((k) => [k.id, k]));
  const byRc5 = new Map(all.map((k) => [k.rc5, k]));
  const byWifi = new Map();
  for (const k of all) {
    byWifi.set(k.wifi, k);
    for (const alt of k.wifiAlt) if (!byWifi.has(alt)) byWifi.set(alt, k);
  }

  return Object.freeze({
    name: raw.name,
    description: raw.description,
    ir: Object.freeze({ ...raw.ir }),
    wifi: Object.freeze({ ...raw.wifi }),
    keys: Object.freeze(keys),
    extraKeys: Object.freeze(extraKeys),
    all: Object.freeze(all),
    address,
    get(id) {
      return byId.get(id) || null;
    },
    byRc5(cmd) {
      return byRc5.get(cmd) || null;
    },
    byWifi(code) {
      return byWifi.get(code) || null;
    },
    /** Serialisable view for the HTTP API / web UI. */
    toJSON() {
      return {
        name: raw.name,
        description: raw.description,
        ir: raw.ir,
        wifi: raw.wifi,
        keys: all.map((k) => ({ ...k, wifiAlt: [...k.wifiAlt] })),
      };
    },
  });
}

module.exports = { loadMap, wifiCodeFor, MAP_PATH, WIFI_BASE, RC5_COMMAND_MAX, RC5_ADDRESS_MAX };
