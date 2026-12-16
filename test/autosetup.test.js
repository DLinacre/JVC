'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createBridge } = require('../lib/server');
const { DEFAULTS, deepMerge } = require('../lib/config');
const { VestelTV } = require('../lib/vestel');
const { AutoSetup, pickTv, isVestelLike } = require('../lib/autosetup');
const { fakeTv, fakeBlaster } = require('./helpers/fakes');

const quiet = { log() {}, warn() {}, error() {}, debug() {} };
const dev = (host, extra = {}) => ({ host, appUrl: `http://${host}:56789/apps/`, friendlyName: 'TV', manufacturer: 'VESTEL', modelName: 'MB181', udn: `uuid:${host}`, ...extra });

async function bridgeWith({ devices = () => [], probeIr = async () => false, config = {}, autoSetup = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jvc-auto-'));
  const bridge = createBridge({
    config: deepMerge(DEFAULTS, config),
    configPath: path.join(dir, 'config.json'),
    logger: quiet,
    createTv: (t) => (t.host ? new VestelTV({ host: t.host, dialPort: t.dialPort, appUrl: t.appUrl || null, method: t.method, tcpPort: 1, timeoutMs: 500 }) : null),
    discover: async () => devices(),
    autoSetup: { probeIr, intervalMs: 60000, rediscoverEveryMs: 0, discoverTimeoutMs: 10, ...autoSetup },
  });
  const addr = await bridge.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${addr.port}`;
  const call = async (p, init) => {
    const r = await fetch(base + p, init);
    return { status: r.status, json: await r.json() };
  };
  return { bridge, call, configPath: path.join(dir, 'config.json'), close: () => bridge.close() };
}

test('pickTv: prefers Vestel-family devices, never guesses between several', () => {
  assert.deepEqual(pickTv([]), {});
  assert.equal(pickTv([dev('10.0.0.2')]).device.host, '10.0.0.2');
  const sonos = dev('10.0.0.3', { manufacturer: 'Sonos', friendlyName: 'Kitchen', modelName: 'One' });
  assert.equal(pickTv([sonos, dev('10.0.0.2', { friendlyName: 'Bush Smart TV', manufacturer: '' })]).device.host, '10.0.0.2');
  assert.equal(pickTv([dev('10.0.0.2'), dev('10.0.0.4')]).multiple.length, 2);
  assert.equal(pickTv([sonos]).device.host, '10.0.0.3', 'a single non-Vestel DIAL device is still offered');
  assert.deepEqual(pickTv([{ host: '10.0.0.9', appUrl: null }]), {}, 'devices without an Application-URL are ignored');
  assert.ok(isVestelLike({ friendlyName: 'JVC LT-43CF890', manufacturer: '', modelName: '' }));
  assert.ok(isVestelLike({ friendlyName: 'TV', manufacturer: '', modelName: 'MB130' }));
  assert.ok(!isVestelLike({ friendlyName: 'Living room', manufacturer: 'Samsung', modelName: 'UE55' }));
});

test('on start with nothing configured: finds the single Vestel TV, saves it, and keys work without touching settings', async () => {
  const tv = await fakeTv({ friendlyName: 'JVC LT-50CF890' });
  const b = await bridgeWith({ devices: () => [{ host: tv.host, appUrl: tv.appUrl, friendlyName: 'JVC LT-50CF890', manufacturer: 'VESTEL', modelName: 'MB181', udn: 'uuid:1' }] });
  try {
    await b.bridge.autoSetup.tick();
    const st = await b.call('/api/status');
    assert.equal(st.json.wifi.configured, true);
    assert.equal(st.json.wifi.name, 'JVC LT-50CF890');
    assert.equal(st.json.autoSetup.tv, 'configured');
    assert.match(st.json.autoSetup.message, /Found JVC LT-50CF890/);
    const persisted = JSON.parse(fs.readFileSync(b.configPath, 'utf8'));
    assert.equal(persisted.tv.host, tv.host);
    assert.equal(persisted.tv.dialPort, tv.httpPort);
    assert.equal(persisted.tv.udn, 'uuid:1');
    const r = await b.call('/api/key', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: 'power' }) });
    assert.equal(r.status, 200);
    assert.deepEqual(tv.received.map((x) => x.code), [1012]);
  } finally {
    await b.close();
    await tv.close();
  }
});

test('several TVs: does not guess; exposes candidates so the UI can ask', async () => {
  const b = await bridgeWith({ devices: () => [dev('10.0.0.2'), dev('10.0.0.3')] });
  try {
    await b.bridge.autoSetup.tick();
    const st = await b.call('/api/status');
    assert.equal(st.json.wifi.configured, false);
    assert.equal(st.json.autoSetup.tv, 'multiple');
    assert.equal(st.json.autoSetup.candidates.length, 2);
    assert.equal(st.json.autoSetup.candidates[0].host, '10.0.0.2');
  } finally {
    await b.close();
  }
});

test('no TV answering: reports not-found and keeps trying; POST /api/autosetup/run triggers a pass', async () => {
  let list = [];
  const b = await bridgeWith({ devices: () => list });
  try {
    await b.bridge.autoSetup.tick();
    assert.equal((await b.call('/api/status')).json.autoSetup.tv, 'not-found');
    list = [dev('10.0.0.5', { friendlyName: 'Bush TV' })];
    const run = await b.call('/api/autosetup/run', { method: 'POST' });
    assert.equal(run.json.autoSetup.tv, 'configured');
    assert.equal(b.bridge.config.tv.host, '10.0.0.5');
  } finally {
    await b.close();
  }
});

test('follows the TV to a new IP when it stops answering (matched by UDN)', async () => {
  const tv = await fakeTv();
  const b = await bridgeWith({
    config: { tv: { host: '127.0.0.1', dialPort: 1, name: 'JVC LT-43CF890', udn: 'uuid:same' } }, // stale port = unreachable
    devices: () => [{ host: tv.host, appUrl: tv.appUrl, friendlyName: 'JVC LT-43CF890', manufacturer: 'VESTEL', modelName: 'MB181', udn: 'uuid:same' }],
  });
  try {
    await b.bridge.autoSetup.tick();
    assert.equal(b.bridge.config.tv.dialPort, tv.httpPort);
    assert.equal(b.bridge.config.tv.appUrl, tv.appUrl);
    assert.match(b.bridge.autoSetup.state.message, /changed IP/);
    assert.equal((await b.call('/api/status')).json.wifi.reachable, true);
  } finally {
    await b.close();
    await tv.close();
  }
});

test('does not replace a configured TV that is simply switched off', async () => {
  const b = await bridgeWith({
    config: { tv: { host: '127.0.0.1', dialPort: 1, name: 'My JVC', udn: 'uuid:mine' } },
    devices: () => [dev('10.0.0.8', { friendlyName: 'Neighbour', udn: 'uuid:other' })],
  });
  try {
    await b.bridge.autoSetup.tick();
    assert.equal(b.bridge.config.tv.host, '127.0.0.1');
    assert.equal(b.bridge.autoSetup.state.tv, 'configured');
  } finally {
    await b.close();
  }
});

test('finds an ESP blaster at its default name and configures IR', async () => {
  const blaster = await fakeBlaster();
  const probes = [];
  const b = await bridgeWith({
    probeIr: async (c) => {
      probes.push(c.host);
      return c.host === blaster.host;
    },
    autoSetup: { irCandidates: [{ driver: 'esp', host: 'jvc-ir.local' }, { driver: 'esp', host: blaster.host }] },
  });
  try {
    await b.bridge.autoSetup.tick();
    assert.deepEqual(probes, ['jvc-ir.local', blaster.host]);
    const st = await b.call('/api/status');
    assert.equal(st.json.ir.configured, true);
    assert.equal(st.json.ir.driver, 'esp');
    assert.equal(st.json.ir.reachable, true);
    const r = await b.call('/api/key', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: 'mute', transport: 'ir' }) });
    assert.equal(r.status, 200);
    assert.equal(blaster.received[0].command, 13);
  } finally {
    await b.close();
    await blaster.close();
  }
});

test('autoSetup:false in config disables it entirely', async () => {
  const b = await bridgeWith({ config: { autoSetup: false }, devices: () => [dev('10.0.0.2')] });
  try {
    assert.equal(b.bridge.autoSetup, null);
    assert.equal((await b.call('/api/status')).json.autoSetup.tv, 'off');
    assert.equal(b.bridge.config.tv.host, '');
  } finally {
    await b.close();
  }
});

test('AutoSetup ticks are serialised and the constructor validates', async () => {
  assert.throws(() => new AutoSetup({}), /needs a bridge/);
  let calls = 0;
  const b = await bridgeWith({ devices: () => (calls++, []) });
  try {
    await Promise.all([b.bridge.autoSetup.tick(), b.bridge.autoSetup.tick(), b.bridge.autoSetup.tick()]);
    assert.ok(calls <= 2, `expected the overlapping ticks to share one discovery, got ${calls}`);
  } finally {
    await b.close();
  }
});
