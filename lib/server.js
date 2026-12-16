'use strict';
/**
 * The bridge: serves the web remote (public/) and a small JSON API that forwards
 * key presses to the TV over WiFi (Vestel Smart Center) and/or infrared (IR blaster).
 *
 *   GET  /api/keys           key map incl. RC5 + WiFi codes
 *   GET  /api/config         current configuration
 *   PUT  /api/config         update + persist configuration
 *   GET  /api/status         reachability of TV (WiFi) and IR blaster
 *   POST /api/discover       SSDP discovery of Vestel/DIAL TVs on the LAN
 *   POST /api/key            { key: "power" | code: 1012 | rc5: 12, transport?: auto|wifi|ir, repeat?: bool }
 *   POST /api/app            { name: "Netflix" | "YouTube" }  (DIAL launch over WiFi)
 *   POST /api/wake           Wake-on-LAN using the configured MAC
 *   POST /api/autosetup/run  run the zero-touch TV / blaster search now (it also runs by itself)
 */
const http = require('node:http');
const path = require('node:path');
const { URL } = require('node:url');

const os = require('node:os');
const { loadMap } = require('./map');
const assets = require('./assets');
const qr = require('./qr');
const { VestelTV, discover: ssdpDiscover } = require('./vestel');
const { IrBlaster } = require('./ir');
const { AutoSetup } = require('./autosetup');
const configLib = require('./config');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

function readJson(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new HttpError(413, 'Body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new HttpError(400, 'Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(data),
    'Cache-Control': 'no-store',
  });
  res.end(data);
}

/**
 * Build the bridge. Dependencies can be injected for tests.
 * @param {object} opts
 * @param {object} [opts.config]       configuration object (see lib/config.js)
 * @param {string} [opts.configPath]   where PUT /api/config persists to
 * @param {object} [opts.map]          loaded key map
 * @param {function} [opts.createTv]   (tvConfig) => VestelTV-like
 * @param {function} [opts.createIr]   (irConfig, map) => IrBlaster-like
 * @param {function} [opts.discover]   () => Promise<devices[]>
 * @param {object} [opts.autoSetup]    options for AutoSetup (probeIr, intervalMs, ...) or false to disable
 * @param {object} [opts.logger]
 */
function createBridge({
  config = configLib.load(),
  configPath = configLib.DEFAULT_CONFIG_PATH,
  map = loadMap(),
  createTv = (tv, logger) =>
    tv.host || tv.appUrl
      ? new VestelTV({ host: tv.host, dialPort: tv.dialPort, appUrl: tv.appUrl || null, method: tv.method, mac: tv.mac || null, logger })
      : null,
  createIr = (ir, m) => (ir.driver ? new IrBlaster({ driver: ir.driver, host: ir.host, lircRemote: ir.lircRemote, address: m.address, map: m }) : null),
  discover = ssdpDiscover,
  autoSetup = {},
  logger = console,
} = {}) {
  let cfg = config;
  let tv = createTv(cfg.tv, logger);
  let ir = createIr(cfg.ir, map);
  let auto = null; // AutoSetup instance, created in listen()

  function applyConfig(next) {
    const merged = configLib.deepMerge(cfg, next);
    const errors = configLib.validate(merged);
    if (errors.length) throw new HttpError(400, errors.join('; '), { errors });
    cfg = merged;
    tv = createTv(cfg.tv, logger);
    ir = createIr(cfg.ir, map);
    try {
      configLib.save(cfg, configPath);
    } catch (e) {
      logger.warn(`Could not persist config to ${configPath}: ${e.message}`);
    }
    return cfg;
  }

  function resolveKey(body) {
    if (body.key) {
      const k = map.get(String(body.key));
      if (!k) throw new HttpError(404, `Unknown key "${body.key}"`);
      return { key: k, rc5: k.rc5, wifi: k.wifi, lircKey: k.lirc };
    }
    if (body.rc5 !== undefined) {
      const rc5 = Number(body.rc5);
      if (!Number.isInteger(rc5) || rc5 < 0 || rc5 > 63) throw new HttpError(400, 'rc5 must be 0..63');
      const k = map.byRc5(rc5);
      return { key: k, rc5, wifi: k ? k.wifi : 1000 + rc5, lircKey: k?.lirc || null };
    }
    if (body.code !== undefined) {
      const code = Number(body.code);
      if (!Number.isInteger(code) || code < 1000 || code > 1999) throw new HttpError(400, 'code must be a Vestel key code 1000..1999');
      const k = map.byWifi(code);
      // A raw WiFi code can only be sent over IR when it follows the 1000+RC5 rule.
      const rc5 = k ? k.rc5 : code - 1000 <= 63 ? code - 1000 : null;
      return { key: k, rc5, wifi: code, lircKey: k?.lirc || null };
    }
    throw new HttpError(400, 'Provide one of: key, rc5, code');
  }

  async function sendViaWifi(target) {
    if (!tv) throw new HttpError(409, 'WiFi is not configured: set the TV IP address in settings (or use Discover)');
    const r = await tv.sendKey(target.wifi);
    return { transport: 'wifi', method: r.method, code: r.code, url: r.url };
  }

  async function sendViaIr(target, repeat) {
    if (!ir) throw new HttpError(409, 'IR is not configured: choose an IR blaster driver in settings');
    if (target.rc5 === null) throw new HttpError(400, `Code ${target.wifi} has no RC5 equivalent, so it cannot be sent over IR`);
    const r = await ir.send(target.rc5, { repeat, lircKey: target.lircKey });
    return { transport: 'ir', driver: r.driver, rc5: target.rc5, toggle: r.toggle ?? null, url: r.url || null };
  }

  async function sendKey(body) {
    const target = resolveKey(body);
    const repeat = Boolean(body.repeat);
    const transport = body.transport || cfg.transport || 'auto';
    if (!['auto', 'wifi', 'ir'].includes(transport)) throw new HttpError(400, 'transport must be auto|wifi|ir');

    const started = Date.now();
    const finish = (r) => ({ ok: true, key: target.key?.id || null, name: target.key?.name || null, repeat, ms: Date.now() - started, ...r });

    if (transport === 'wifi') return finish(await sendViaWifi(target));
    if (transport === 'ir') return finish(await sendViaIr(target, repeat));

    // auto: WiFi first (no line-of-sight needed), fall back to IR when the TV is unreachable
    // (e.g. in standby with networking off). Power from standby is the classic case.
    if (tv && ir) {
      try {
        return finish(await sendViaWifi(target));
      } catch (e) {
        logger.debug?.(`WiFi failed (${e.message}); falling back to IR`);
        const r = await sendViaIr(target, repeat);
        return finish({ ...r, fallbackFrom: 'wifi', wifiError: e.message });
      }
    }
    if (tv) return finish(await sendViaWifi(target));
    if (ir) return finish(await sendViaIr(target, repeat));
    throw new HttpError(409, 'Nothing is configured yet: open settings and set the TV IP (WiFi) and/or an IR blaster');
  }

  async function status() {
    const [tvReach, irReach] = await Promise.all([tv ? tv.reachable() : Promise.resolve(false), ir ? ir.reachable() : Promise.resolve(false)]);
    return {
      transport: cfg.transport,
      wifi: { configured: Boolean(tv), host: tv?.host || null, appUrl: tv?.appUrl || null, method: tv?.workingMethod || cfg.tv.method, reachable: tvReach, name: cfg.tv.name || null },
      ir: { configured: Boolean(ir), driver: ir?.driver || null, host: ir?.host || null, reachable: irReach },
      autoSetup: auto ? auto.toJSON() : { tv: 'off', ir: 'off', candidates: [], lastRun: null, message: '' },
    };
  }

  async function serveStatic(req, res, pathname) {
    let rel = decodeURIComponent(pathname);
    if (rel === '/') rel = '/index.html';
    if (rel.includes('..') || rel.includes('\\')) throw new HttpError(403, 'Forbidden');
    const key = `public${rel}`;
    const body = assets.read(key);
    if (body === null) throw new HttpError(404, 'Not found');
    const ext = path.extname(rel).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': body.length,
      'Cache-Control': ext === '.html' || rel.endsWith('sw.js') ? 'no-cache' : 'public, max-age=3600',
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  }

  /** LAN addresses this bridge can be reached on (for the "scan with your phone" QR code). */
  function lanUrls(port) {
    const urls = [];
    for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
      for (const a of addrs || []) {
        if (a.family !== 'IPv4' || a.internal) continue;
        if (/^(docker|br-|veth|virbr|vmnet|vboxnet|zt|tailscale|utun)/i.test(name)) continue;
        if (a.address.startsWith('169.254.')) continue; // link-local: not useful to a phone
        urls.push(`http://${a.address}:${port}`);
      }
    }
    if (!urls.length) for (const addrs of Object.values(os.networkInterfaces())) for (const a of addrs || []) if (a.family === 'IPv4' && !a.internal) urls.push(`http://${a.address}:${port}`);
    return urls;
  }

  async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;

    if (p === '/qr.svg' && req.method === 'GET') {
      const text = url.searchParams.get('u') || lanUrls(server.address()?.port || cfg.port)[0] || `http://localhost:${cfg.port}`;
      if (text.length > 200 || !/^https?:\/\/[A-Za-z0-9.\-:_/?=&%]+$/.test(text)) throw new HttpError(400, 'u must be a short http(s) URL');
      const svg = qr.toSvg(text, { scale: 8, margin: 3 });
      res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Content-Length': Buffer.byteLength(svg), 'Cache-Control': 'no-store' });
      return res.end(svg);
    }
    if (!p.startsWith('/api/')) {
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed');
      return serveStatic(req, res, p);
    }

    if (p === '/api/health') return sendJson(res, 200, { ok: true, name: map.name, app: 'jvc-remote' });
    if (p === '/api/info' && req.method === 'GET') {
      const port = server.address()?.port || cfg.port;
      return sendJson(res, 200, { ok: true, hostname: os.hostname(), port, urls: lanUrls(port), name: map.name });
    }
    if (p === '/api/keys' && req.method === 'GET') return sendJson(res, 200, map.toJSON());
    if (p === '/api/config') {
      if (req.method === 'GET') return sendJson(res, 200, { transport: cfg.transport, tv: cfg.tv, ir: cfg.ir, autoSetup: cfg.autoSetup });
      if (req.method === 'PUT' || req.method === 'POST') {
        const body = await readJson(req);
        const next = applyConfig({ transport: body.transport, tv: body.tv, ir: body.ir, autoSetup: body.autoSetup });
        return sendJson(res, 200, { ok: true, transport: next.transport, tv: next.tv, ir: next.ir, autoSetup: next.autoSetup });
      }
    }
    if (p === '/api/status' && req.method === 'GET') return sendJson(res, 200, await status());
    if (p === '/api/discover' && req.method === 'POST') {
      const body = await readJson(req);
      const devices = await discover({ timeoutMs: Math.min(Number(body.timeoutMs) || 3000, 10000), logger });
      return sendJson(res, 200, { ok: true, devices });
    }
    if (p === '/api/tv/info' && req.method === 'GET') {
      if (!tv) throw new HttpError(409, 'WiFi is not configured');
      const info = await tv.info();
      if (!info) throw new HttpError(504, `TV at ${tv.host} did not answer`);
      return sendJson(res, 200, { ok: true, ...info });
    }
    if (p === '/api/key' && req.method === 'POST') {
      const body = await readJson(req);
      return sendJson(res, 200, await sendKey(body));
    }
    if (p === '/api/app' && req.method === 'POST') {
      if (!tv) throw new HttpError(409, 'WiFi is not configured');
      const body = await readJson(req);
      if (!/^[A-Za-z0-9_.-]{1,40}$/.test(String(body.name || ''))) throw new HttpError(400, 'name must be a DIAL app name, e.g. Netflix or YouTube');
      return sendJson(res, 200, { ok: true, ...(await tv.launchApp(body.name)) });
    }
    if (p === '/api/autosetup/run' && req.method === 'POST') {
      if (!auto) throw new HttpError(409, 'Auto-setup is disabled');
      await auto.tick();
      return sendJson(res, 200, { ok: true, autoSetup: auto.toJSON() });
    }
    if (p === '/api/wake' && req.method === 'POST') {
      if (!tv) throw new HttpError(409, 'WiFi is not configured');
      await tv.wake();
      return sendJson(res, 200, { ok: true });
    }
    throw new HttpError(404, `No route ${req.method} ${p}`);
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      const status = e.status || (e.code === 'TV_UNREACHABLE' ? 504 : 500);
      if (status >= 500) logger.error?.(`${req.method} ${req.url} -> ${status}: ${e.message}`);
      if (!res.headersSent) sendJson(res, status, { ok: false, error: e.message, ...(e.extra || {}), ...(e.attempts ? { attempts: e.attempts } : {}) });
      else res.end();
    });
  });

  const bridge = {
    server,
    map,
    lanUrls,
    get config() {
      return cfg;
    },
    get autoSetup() {
      return auto;
    },
    get tv() {
      return tv;
    },
    get ir() {
      return ir;
    },
    sendKey,
    status,
    applyConfig,
    listen(port = cfg.port, host = cfg.host) {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          if (autoSetup !== false && cfg.autoSetup !== false) {
            auto = new AutoSetup({ bridge, discover, logger, ...autoSetup }).start();
          }
          resolve(server.address());
        });
      });
    },
    close() {
      auto?.stop();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
  return bridge;
}

module.exports = { createBridge, HttpError };
