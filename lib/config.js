'use strict';
/**
 * Bridge configuration: defaults <- config.json <- environment variables.
 * The web UI edits config.json through PUT /api/config.
 */
const fs = require('node:fs');
const path = require('node:path');
const paths = require('./paths');

const DEFAULT_CONFIG_PATH = paths.configPath();

const DEFAULTS = Object.freeze({
  port: 8765,
  host: '0.0.0.0',
  transport: 'auto', // auto | wifi | ir
  tv: {
    host: '', // TV IP address, e.g. 192.168.1.20
    dialPort: 56789,
    appUrl: '', // optional, learnt from discovery (http://ip:port/apps/)
    method: 'auto', // auto | smartcenter | vr | tcp4660
    mac: '', // optional, for Wake-on-LAN
    name: '',
    udn: '', // UPnP unique device name, learnt from discovery; lets auto-setup follow the TV if its IP changes
  },
  autoSetup: true, // find the TV / IR blaster automatically and keep following them
  ir: {
    driver: '', // '' (disabled) | esp | tasmota | lirc
    host: '', // blaster IP for esp / tasmota
    lircRemote: 'vestel_rc5',
  },
});

function deepMerge(base, extra) {
  const out = { ...base };
  for (const [k, v] of Object.entries(extra || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object') out[k] = deepMerge(base[k], v);
    else if (v !== undefined) out[k] = v;
  }
  return out;
}

function fromEnv(env = process.env) {
  const cfg = {};
  if (env.PORT) cfg.port = Number(env.PORT);
  if (env.HOST) cfg.host = env.HOST;
  if (env.TRANSPORT) cfg.transport = env.TRANSPORT;
  if (env.AUTO_SETUP) cfg.autoSetup = !/^(0|false|no|off)$/i.test(env.AUTO_SETUP);
  const tv = {};
  if (env.TV_HOST) tv.host = env.TV_HOST;
  if (env.TV_DIAL_PORT) tv.dialPort = Number(env.TV_DIAL_PORT);
  if (env.TV_APP_URL) tv.appUrl = env.TV_APP_URL;
  if (env.TV_METHOD) tv.method = env.TV_METHOD;
  if (env.TV_MAC) tv.mac = env.TV_MAC;
  if (Object.keys(tv).length) cfg.tv = tv;
  const ir = {};
  if (env.IR_DRIVER) ir.driver = env.IR_DRIVER;
  if (env.IR_HOST) ir.host = env.IR_HOST;
  if (env.LIRC_REMOTE) ir.lircRemote = env.LIRC_REMOTE;
  if (Object.keys(ir).length) cfg.ir = ir;
  return cfg;
}

function validate(cfg) {
  const errors = [];
  if (!['auto', 'wifi', 'ir'].includes(cfg.transport)) errors.push(`transport must be auto|wifi|ir`);
  if (!['auto', 'smartcenter', 'vr', 'tcp4660'].includes(cfg.tv.method)) errors.push(`tv.method must be auto|smartcenter|vr|tcp4660`);
  if (cfg.ir.driver && !['esp', 'tasmota', 'lirc'].includes(cfg.ir.driver)) errors.push(`ir.driver must be esp|tasmota|lirc or empty`);
  if (cfg.tv.host && !/^[a-z0-9.:\-_]+$/i.test(cfg.tv.host)) errors.push('tv.host looks invalid');
  if (cfg.ir.host && !/^[a-z0-9.:\-_/]+$/i.test(cfg.ir.host.replace(/^https?:\/\//i, ''))) errors.push('ir.host looks invalid');
  if (cfg.tv.mac && !/^([0-9a-f]{2}[:\-]?){5}[0-9a-f]{2}$/i.test(cfg.tv.mac)) errors.push('tv.mac must look like AA:BB:CC:DD:EE:FF');
  if (!Number.isInteger(Number(cfg.tv.dialPort)) || cfg.tv.dialPort < 1 || cfg.tv.dialPort > 65535) errors.push('tv.dialPort must be 1..65535');
  return errors;
}

function load({ configPath = DEFAULT_CONFIG_PATH, env = process.env } = {}) {
  let fileCfg = {};
  if (fs.existsSync(configPath)) {
    try {
      fileCfg = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    } catch (e) {
      throw new Error(`Could not parse ${configPath}: ${e.message}`);
    }
  }
  const cfg = deepMerge(deepMerge(DEFAULTS, fileCfg), fromEnv(env));
  const errors = validate(cfg);
  if (errors.length) throw new Error(`Invalid configuration: ${errors.join('; ')}`);
  return cfg;
}

function save(cfg, configPath = DEFAULT_CONFIG_PATH) {
  // Only persist the user-editable parts (not port/host which come from the CLI/env).
  const persisted = { transport: cfg.transport, tv: cfg.tv, ir: cfg.ir, autoSetup: cfg.autoSetup };
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, `${JSON.stringify(persisted, null, 2)}\n`);
}

module.exports = { DEFAULTS, DEFAULT_CONFIG_PATH, load, save, validate, deepMerge, fromEnv };
