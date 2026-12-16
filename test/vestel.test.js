'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { VestelTV, keyXml, parseSsdpResponse, parseDeviceDescription, describe } = require('../lib/vestel');
const { fakeTv } = require('./helpers/fakes');

test('keyXml matches the Vestel Smart Center body format', () => {
  assert.equal(keyXml(1012), '<?xml version="1.0" ?><remote><key code="1012"/></remote>');
});

test('parseSsdpResponse / parseDeviceDescription', () => {
  const r = parseSsdpResponse('HTTP/1.1 200 OK\r\nLOCATION: http://192.168.1.20:56790/dd.xml\r\nST: urn:dial-multiscreen-org:service:dial:1\r\nUSN: uuid:abc\r\n\r\n');
  assert.equal(r.headers.location, 'http://192.168.1.20:56790/dd.xml');
  assert.equal(r.headers.st, 'urn:dial-multiscreen-org:service:dial:1');
  const d = parseDeviceDescription('<root><device><friendlyName>Bush TV</friendlyName><manufacturer>VESTEL</manufacturer><modelName>MB130</modelName></device></root>');
  assert.deepEqual([d.friendlyName, d.manufacturer, d.modelName], ['Bush TV', 'VESTEL', 'MB130']);
});

test('auto method: uses SmartCenter when available and remembers it', async () => {
  const tv = await fakeTv();
  try {
    const t = new VestelTV({ host: tv.host, dialPort: tv.httpPort, tcpPort: tv.tcpPort });
    const r = await t.sendKey(1012);
    assert.equal(r.method, 'smartcenter');
    assert.equal(t.workingMethod, 'smartcenter');
    assert.deepEqual(tv.received.map((x) => [x.via, x.code]), [['smartcenter', 1012]]);
    assert.equal(tv.received[0].body, keyXml(1012));
  } finally {
    await tv.close();
  }
});

test('auto method: falls back to vr/remote when SmartCenter is 404', async () => {
  const tv = await fakeTv({ smartcenter: false });
  try {
    const t = new VestelTV({ host: tv.host, dialPort: tv.httpPort, tcpPort: tv.tcpPort });
    const r = await t.sendKey(1016);
    assert.equal(r.method, 'vr');
    assert.deepEqual(tv.received.map((x) => [x.via, x.code]), [['vr', 1016]]);
    // Second key goes straight to vr (no SmartCenter attempt): still only vr entries recorded.
    await t.sendKey(1017);
    assert.deepEqual(tv.received.map((x) => x.via), ['vr', 'vr']);
  } finally {
    await tv.close();
  }
});

test('auto method: falls back to TCP 4660-style port when HTTP endpoints are missing', async () => {
  const tv = await fakeTv({ smartcenter: false, vr: false });
  try {
    const t = new VestelTV({ host: tv.host, dialPort: tv.httpPort, tcpPort: tv.tcpPort });
    const r = await t.sendKey(1013);
    assert.equal(r.method, 'tcp4660');
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(tv.received, [{ via: 'tcp', code: 1013 }]);
  } finally {
    await tv.close();
  }
});

test('explicit method is honoured and not retried with others', async () => {
  const tv = await fakeTv({ smartcenter: false });
  try {
    const t = new VestelTV({ host: tv.host, dialPort: tv.httpPort, tcpPort: tv.tcpPort, method: 'smartcenter' });
    await assert.rejects(() => t.sendKey(1012), /did not accept key 1012/);
    assert.equal(tv.received.length, 0);
    const t2 = new VestelTV({ host: tv.host, dialPort: tv.httpPort, tcpPort: tv.tcpPort, method: 'vr' });
    assert.equal((await t2.sendKey(1012)).method, 'vr');
  } finally {
    await tv.close();
  }
});

test('unreachable TV rejects with TV_UNREACHABLE quickly', async () => {
  const t = new VestelTV({ host: '127.0.0.1', dialPort: 1, tcpPort: 1, timeoutMs: 500 });
  const started = Date.now();
  await assert.rejects(() => t.sendKey(1012), (e) => e.code === 'TV_UNREACHABLE' && e.attempts.length === 3);
  assert.ok(Date.now() - started < 3000);
  assert.equal(await t.reachable(), false);
});

test('info() reads dd.xml and learns the Application-URL; describe() works directly', async () => {
  const tv = await fakeTv();
  try {
    const t = new VestelTV({ host: tv.host, dialPort: tv.httpPort });
    const info = await t.info();
    assert.equal(info.friendlyName, 'JVC LT-43CF890');
    assert.equal(info.manufacturer, 'VESTEL');
    assert.equal(info.appUrl, tv.appUrl);
    assert.equal(t.appUrl, tv.appUrl);
    assert.equal(await t.reachable(), true);
    const d = await describe(`http://${tv.host}:${tv.httpPort}/dd.xml`);
    assert.equal(d.host, '127.0.0.1');
  } finally {
    await tv.close();
  }
});

test('launchApp posts to the DIAL app endpoint', async () => {
  const tv = await fakeTv();
  try {
    const t = new VestelTV({ host: tv.host, dialPort: tv.httpPort });
    const r = await t.launchApp('Netflix');
    assert.equal(r.status, 201);
    assert.deepEqual(tv.received, [{ via: 'dial', app: 'Netflix' }]);
  } finally {
    await tv.close();
  }
});

test('invalid key codes are rejected before touching the network', async () => {
  const t = new VestelTV({ host: '127.0.0.1' });
  await assert.rejects(() => t.sendKey('abc'), /Invalid key code/);
  await assert.rejects(() => t.sendKey(-1), /Invalid key code/);
  assert.throws(() => new VestelTV({ host: 'x', method: 'bogus' }), /Unknown method/);
  assert.throws(() => new VestelTV({}), /needs a host/);
});
