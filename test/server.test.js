'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createBridge } = require('../lib/server');
const { DEFAULTS, deepMerge, load, validate } = require('../lib/config');
const { VestelTV } = require('../lib/vestel');
const { IrBlaster } = require('../lib/ir');
const { fakeTv, fakeBlaster } = require('./helpers/fakes');

const quiet = { log() {}, warn() {}, error() {}, debug() {} };

async function startBridge({ tv, blaster, transport = 'auto', tvOpts = {}, irDriver = 'esp', discoverable = tv } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jvc-bridge-'));
  const configPath = path.join(dir, 'config.json');
  const config = deepMerge(DEFAULTS, {
    transport,
    tv: tv ? { host: tv.host, dialPort: tv.httpPort, method: 'auto', ...tvOpts } : {},
    ir: blaster ? { driver: irDriver, host: blaster.host } : {},
  });
  const bridge = createBridge({
    config,
    configPath,
    logger: quiet,
    createTv: (t) => (t.host ? new VestelTV({ host: t.host, dialPort: t.dialPort, appUrl: t.appUrl || null, method: t.method, tcpPort: tv?.tcpPort || 1, timeoutMs: 600 }) : null),
    createIr: (i, m) => (i.driver ? new IrBlaster({ driver: i.driver, host: i.host, address: m.address, map: m, timeoutMs: 600 }) : null),
    discover: async () => (discoverable ? [{ host: discoverable.host, appUrl: discoverable.appUrl, friendlyName: 'Fake JVC', manufacturer: 'VESTEL', modelName: 'MB181' }] : []),
    autoSetup: false, // exercised separately in autosetup.test.js
  });
  const addr = await bridge.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${addr.port}`;
  const call = async (p, init) => {
    const res = await fetch(base + p, init);
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* static */
    }
    return { status: res.status, json, text, headers: res.headers };
  };
  const post = (p, body) => call(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { bridge, base, call, post, configPath, close: () => bridge.close() };
}

test('serves the web remote and the key map', async () => {
  const b = await startBridge();
  try {
    const home = await b.call('/');
    assert.equal(home.status, 200);
    assert.match(home.headers.get('content-type'), /text\/html/);
    assert.match(home.text, /data-key="power"/);
    for (const f of ['/app.js', '/style.css', '/manifest.webmanifest', '/sw.js', '/icon.svg']) assert.equal((await b.call(f)).status, 200, f);
    assert.equal((await b.call('/../package.json')).status, 404);
    assert.equal((await b.call('/nope.txt')).status, 404);
    const keys = await b.call('/api/keys');
    assert.equal(keys.status, 200);
    assert.equal(keys.json.keys.filter((k) => !k.extra).length, 47);
    assert.equal(keys.json.keys.find((k) => k.id === 'power').wifi, 1012);
    const health = await b.call('/api/health');
    assert.equal(health.json.ok, true);
  } finally {
    await b.close();
  }
});

test('every button in index.html refers to a key that exists in the map', async () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  const { loadMap } = require('../lib/map');
  const map = loadMap();
  const ids = [...html.matchAll(/data-key="([a-z0-9_]+)"/g)].map((m) => m[1]);
  assert.ok(ids.length >= 47, 'remote should expose at least the 47 universal keys');
  for (const id of ids) assert.ok(map.get(id), `index.html references unknown key "${id}"`);
  // All 47 universal keys are placed directly on the remote (extras may live under "More keys").
  for (const k of map.keys) assert.ok(ids.includes(k.id), `universal key ${k.id} has no button`);
});

test('nothing configured -> 409 with a helpful message', async () => {
  const b = await startBridge();
  try {
    const r = await b.post('/api/key', { key: 'power' });
    assert.equal(r.status, 409);
    assert.match(r.json.error, /Nothing is configured/);
    assert.equal((await b.call('/api/status')).json.wifi.configured, false);
  } finally {
    await b.close();
  }
});

test('WiFi: key by id / rc5 / code all reach the TV with the right Smart Center code', async () => {
  const tv = await fakeTv();
  const b = await startBridge({ tv });
  try {
    const r1 = await b.post('/api/key', { key: 'power' });
    assert.equal(r1.status, 200);
    assert.equal(r1.json.transport, 'wifi');
    assert.equal(r1.json.method, 'smartcenter');
    const r2 = await b.post('/api/key', { rc5: 53 });
    assert.equal(r2.json.key, 'ok');
    const r3 = await b.post('/api/key', { code: 1016, transport: 'wifi' });
    assert.equal(r3.json.key, 'vol_up');
    assert.deepEqual(tv.received.map((x) => x.code), [1012, 1053, 1016]);

    assert.equal((await b.post('/api/key', { key: 'bogus' })).status, 404);
    assert.equal((await b.post('/api/key', { rc5: 99 })).status, 400);
    assert.equal((await b.post('/api/key', { code: 5 })).status, 400);
    assert.equal((await b.post('/api/key', {})).status, 400);
    assert.equal((await b.post('/api/key', { key: 'power', transport: 'carrier-pigeon' })).status, 400);
    assert.equal((await b.post('/api/key', { key: 'power', transport: 'ir' })).status, 409, 'IR not configured');

    const st = await b.call('/api/status');
    assert.equal(st.json.wifi.reachable, true);
    assert.equal(st.json.autoSetup.tv, 'off');
    assert.equal((await b.post('/api/autosetup/run', {})).status, 409);
    assert.equal(st.json.wifi.method, 'smartcenter');
    const info = await b.call('/api/tv/info');
    assert.equal(info.json.friendlyName, 'JVC LT-43CF890');
    const app = await b.post('/api/app', { name: 'YouTube' });
    assert.equal(app.status, 200);
    assert.equal((await b.post('/api/app', { name: '../x' })).status, 400);
  } finally {
    await b.close();
    await tv.close();
  }
});

test('IR: key presses reach the blaster as RC5 address 1 with toggle handling', async () => {
  const blaster = await fakeBlaster();
  const b = await startBridge({ blaster, transport: 'ir' });
  try {
    const r = await b.post('/api/key', { key: 'vol_up' });
    assert.equal(r.json.transport, 'ir');
    assert.equal(r.json.rc5, 16);
    await b.post('/api/key', { key: 'vol_up', repeat: true });
    await b.post('/api/key', { key: 'vol_up' });
    const got = blaster.received;
    assert.deepEqual(got.map((x) => [x.address, x.command, x.repeat]), [[1, 16, false], [1, 16, true], [1, 16, false]]);
    assert.equal(got[0].toggle, got[1].toggle);
    assert.notEqual(got[1].toggle, got[2].toggle);
    // WiFi code 1255 (alt Text code) maps back to RC5 0x3C for IR.
    const t = await b.post('/api/key', { code: 1255 });
    assert.equal(t.json.rc5, 60);
    assert.equal((await b.post('/api/key', { key: 'power', transport: 'wifi' })).status, 409);
  } finally {
    await b.close();
    await blaster.close();
  }
});

test('auto: prefers WiFi, falls back to IR when the TV is unreachable (e.g. standby)', async () => {
  const tv = await fakeTv();
  const blaster = await fakeBlaster();
  const b = await startBridge({ tv, blaster });
  try {
    const r1 = await b.post('/api/key', { key: 'mute' });
    assert.equal(r1.json.transport, 'wifi');
    assert.equal(blaster.received.length, 0);

    await tv.close(); // TV goes away
    const r2 = await b.post('/api/key', { key: 'power' });
    assert.equal(r2.status, 200);
    assert.equal(r2.json.transport, 'ir');
    assert.equal(r2.json.fallbackFrom, 'wifi');
    assert.deepEqual(blaster.received.map((x) => x.command), [12]);
  } finally {
    await b.close();
    await blaster.close().catch(() => {});
  }
});

test('config: GET/PUT persists, validates and rebuilds transports; discover lists TVs', async () => {
  const tv = await fakeTv();
  const b = await startBridge({ discoverable: tv });
  try {
    assert.equal((await b.call('/api/config')).json.tv.host, '');
    const bad = await b.call('/api/config', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ transport: 'teleport' }) });
    assert.equal(bad.status, 400);

    const disc = await b.post('/api/discover', {});
    assert.equal(disc.json.devices[0].friendlyName, 'Fake JVC');

    const ok = await b.call('/api/config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ transport: 'wifi', tv: { host: tv.host, dialPort: tv.httpPort, appUrl: tv.appUrl, name: 'Fake JVC' } }),
    });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.tv.host, tv.host);
    const persisted = JSON.parse(fs.readFileSync(b.configPath, 'utf8'));
    assert.equal(persisted.tv.host, tv.host);
    assert.equal(persisted.transport, 'wifi');

    const r = await b.post('/api/key', { key: 'ok' });
    assert.equal(r.status, 200);
    assert.deepEqual(tv.received.map((x) => x.code), [1053]);

    // Reload from disk round-trips.
    const reloaded = load({ configPath: b.configPath, env: {} });
    assert.equal(reloaded.tv.host, tv.host);
    assert.equal(reloaded.port, DEFAULTS.port);
    assert.equal((await b.call('/api/config', { method: 'PUT', body: '{nope' })).status, 400);
  } finally {
    await b.close();
    await tv.close();
  }
});

test('config validation + env overrides', () => {
  assert.deepEqual(validate(DEFAULTS), []);
  assert.ok(validate(deepMerge(DEFAULTS, { tv: { mac: 'nope' } })).length);
  assert.ok(validate(deepMerge(DEFAULTS, { ir: { driver: 'broadlink' } })).length);
  const cfg = load({ configPath: '/nonexistent/config.json', env: { TV_HOST: '10.0.0.5', IR_DRIVER: 'tasmota', IR_HOST: '10.0.0.6', PORT: '9000' } });
  assert.equal(cfg.tv.host, '10.0.0.5');
  assert.equal(cfg.ir.driver, 'tasmota');
  assert.equal(cfg.port, 9000);
});

test('connect helpers: /api/info lists LAN URLs, /qr.svg is a real QR of that URL, help page is served', async () => {
  const b = await startBridge({});
  try {
    const info = await b.call('/api/info');
    assert.equal(info.status, 200);
    assert.ok(Array.isArray(info.json.urls));
    for (const u of info.json.urls) assert.match(u, /^http:\/\/\d+\.\d+\.\d+\.\d+:\d+$/);
    assert.equal(info.json.port, Number(new URL(b.base).port));

    const svg = await b.call('/qr.svg?u=http://192.168.1.23:8765');
    assert.equal(svg.status, 200);
    assert.match(svg.headers.get('content-type'), /image\/svg\+xml/);
    const { encode } = require('../lib/qr');
    const expected = encode('http://192.168.1.23:8765');
    assert.match(svg.text, new RegExp(`viewBox="0 0 ${(expected.size + 6) * 8} ${(expected.size + 6) * 8}"`));
    assert.equal((svg.text.match(/M\d+ \d+h8v8h-8z/g) || []).length, Array.from(expected.modules).filter(Boolean).length, "one path square per dark module");

    assert.equal((await b.call('/qr.svg?u=javascript:alert(1)')).status, 400);
    assert.equal((await b.call('/qr.svg?u=http://' + 'a'.repeat(300))).status, 400);

    const help = await b.call('/help.html');
    assert.equal(help.status, 200);
    assert.match(help.text, /Find my TV again/);
    const html = (await b.call('/')).text;
    assert.match(html, /help\.html/);
    assert.match(html, /id="qrImg"/);
  } finally {
    await b.close();
  }
});
