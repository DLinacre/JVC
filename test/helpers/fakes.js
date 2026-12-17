'use strict';
/**
 * Fakes for tests: a Vestel-like TV (DIAL HTTP + TCP 4660 style) and IR blasters (ESP + Tasmota).
 * All listen on random ports on 127.0.0.1.
 */
const http = require('node:http');
const net = require('node:net');
const { URL } = require('node:url');

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

/**
 * @param {object} opts
 * @param {boolean} [opts.smartcenter=true]  serve POST /apps/SmartCenter
 * @param {boolean} [opts.vr=true]           serve POST /apps/vr/remote
 * @param {boolean} [opts.tcp=true]          serve the TCP text port
 * @param {boolean} [opts.dd=true]           serve GET /dd.xml with Application-URL
 */
async function fakeTv({ smartcenter = true, vr = true, tcp = true, dd = true, friendlyName = 'JVC LT-43CF890', modelName = 'MB181' } = {}) {
  const received = []; // { via, code, body }
  let httpPort;
  const httpServer = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      if (req.method === 'GET' && url.pathname === '/dd.xml' && dd) {
        res.writeHead(200, { 'Content-Type': 'application/xml', 'Application-URL': `http://127.0.0.1:${httpPort}/apps/` });
        return res.end(`<?xml version="1.0"?><root><device><friendlyName>${friendlyName}</friendlyName><manufacturer>VESTEL</manufacturer><modelName>${modelName}</modelName></device></root>`);
      }
      if (req.method === 'GET' && url.pathname === '/apps/') {
        res.writeHead(200);
        return res.end('');
      }
      if (req.method === 'POST' && url.pathname === '/apps/SmartCenter' && smartcenter) {
        const m = /<key code=["']?(\d+)["']?\s*\/>/.exec(body);
        received.push({ via: 'smartcenter', code: m ? Number(m[1]) : null, body });
        res.writeHead(200);
        return res.end('');
      }
      if (req.method === 'POST' && url.pathname === '/apps/vr/remote' && vr) {
        const m = /<key code=["']?(\d+)["']?\s*\/>/.exec(body);
        received.push({ via: 'vr', code: m ? Number(m[1]) : null, body });
        res.writeHead(200);
        return res.end('');
      }
      if (req.method === 'POST' && /^\/apps\/(Netflix|YouTube)$/.test(url.pathname)) {
        received.push({ via: 'dial', app: url.pathname.split('/').pop() });
        res.writeHead(201, { Location: `http://127.0.0.1:${httpPort}${url.pathname}/run` });
        return res.end('');
      }
      res.writeHead(404);
      res.end('');
    });
  });
  httpPort = await listen(httpServer);

  let tcpServer = null;
  let tcpPort = null;
  if (tcp) {
    tcpServer = net.createServer((sock) => {
      let buf = '';
      sock.on('data', (d) => {
        buf += d;
        let idx;
        while ((idx = buf.indexOf('\n')) >= 0) {
          received.push({ via: 'tcp', code: Number(buf.slice(0, idx).trim()) });
          buf = buf.slice(idx + 1);
        }
      });
    });
    tcpPort = await listen(tcpServer);
  }

  return {
    host: '127.0.0.1',
    httpPort,
    tcpPort,
    appUrl: `http://127.0.0.1:${httpPort}/apps/`,
    received,
    async close() {
      await new Promise((r) => httpServer.close(r));
      if (tcpServer) await new Promise((r) => tcpServer.close(r));
    },
  };
}

/** Fake ESP blaster (firmware/esp-ir-blaster) and Tasmota device on the same server. */
async function fakeBlaster() {
  const received = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end('{"ok":true,"device":"esp-ir-blaster"}');
    }
    if (url.pathname === '/ir') {
      received.push({ via: 'esp', address: Number(url.searchParams.get('address')), command: Number(url.searchParams.get('command')), toggle: Number(url.searchParams.get('toggle')), repeat: url.searchParams.get('repeat') === '1' });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end('{"ok":true}');
    }
    if (url.pathname === '/cm') {
      const cmnd = url.searchParams.get('cmnd') || '';
      if (cmnd.startsWith('IRsend ')) {
        received.push({ via: 'tasmota', ...JSON.parse(cmnd.slice(7)) });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end('{"IRSend":"Done"}');
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end('{"Status":{}}');
    }
    res.writeHead(404);
    res.end();
  });
  const port = await listen(server);
  return { host: `127.0.0.1:${port}`, received, close: () => new Promise((r) => server.close(r)) };
}

module.exports = { fakeTv, fakeBlaster, listen };
