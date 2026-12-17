'use strict';
/**
 * WiFi / LAN control of Vestel-platform smart TVs (JVC, Bush, Toshiba, Hitachi, Polaroid, Finlux, ...).
 *
 * The TV runs a DIAL server (default port 56789) whose "virtual remote" accepts key codes:
 *
 *   POST http://<tv>:56789/apps/SmartCenter   <?xml version="1.0" ?><remote><key code="1012"/></remote>   (newer sets)
 *   POST http://<tv>:56789/apps/vr/remote     same body                                                  (~2015-2018 sets)
 *   TCP  <tv>:4660                             "1012\n"                                                   (older sets)
 *
 * Key code = 1000 + RC5 command of the same button on the IR remote.
 * The TV is discovered with an SSDP M-SEARCH for urn:dial-multiscreen-org:service:dial:1; the
 * LOCATION response points at dd.xml and the Application-URL header gives the /apps/ base.
 *
 * Nothing here needs third-party packages (Node >= 18: fetch, AbortSignal.timeout, dgram, net).
 */
const dgram = require('node:dgram');
const net = require('node:net');
const os = require('node:os');

const SSDP_ADDR = '239.255.255.250';
const SSDP_PORT = 1900;
const DIAL_ST = 'urn:dial-multiscreen-org:service:dial:1';
const DEFAULT_DIAL_PORT = 56789;
const DD_XML_PORTS = [56790, 56789, 56791, 8080];
const TCP_PORT = 4660;

const METHODS = ['smartcenter', 'vr', 'tcp4660'];

function keyXml(code) {
  return `<?xml version="1.0" ?><remote><key code="${code}"/></remote>`;
}

/** Parse the headers of an SSDP/HTTP response into a lower-cased object. */
function parseSsdpResponse(text) {
  const lines = String(text).split(/\r?\n/);
  const headers = {};
  for (const line of lines.slice(1)) {
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    headers[line.slice(0, idx).trim().toLowerCase()] = line.slice(idx + 1).trim();
  }
  return { statusLine: lines[0] || '', headers };
}

/** Pull a few useful fields out of a UPnP/DIAL device description (dd.xml). */
function parseDeviceDescription(xml) {
  const pick = (tag) => {
    const m = new RegExp(`<${tag}[^>]*>([^<]*)</${tag}>`, 'i').exec(xml || '');
    return m ? m[1].trim() : null;
  };
  return {
    friendlyName: pick('friendlyName'),
    manufacturer: pick('manufacturer'),
    modelName: pick('modelName'),
    modelNumber: pick('modelNumber'),
    serialNumber: pick('serialNumber'),
    udn: pick('UDN'),
  };
}

function hostOf(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

async function fetchWithTimeout(url, init = {}, timeoutMs = 2500) {
  return fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
}

/**
 * Fetch a DIAL device description and return { appUrl, host, ...dd fields }.
 * `location` is the URL from the SSDP LOCATION header (e.g. http://192.168.1.20:56790/dd.xml).
 */
async function describe(location, timeoutMs = 2500) {
  const res = await fetchWithTimeout(location, { headers: { Accept: 'application/xml' } }, timeoutMs);
  const body = await res.text();
  const appUrl = res.headers.get('application-url');
  return {
    location,
    host: hostOf(location),
    appUrl: appUrl ? (appUrl.endsWith('/') ? appUrl : `${appUrl}/`) : null,
    ...parseDeviceDescription(body),
  };
}

/** Local IPv4 interfaces (SSDP has to be sent from each so multicast reaches the right LAN). */
function localIPv4Interfaces() {
  const out = [];
  for (const [, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.family === 'IPv4' && !a.internal) out.push(a.address);
    }
  }
  return out.length ? out : ['0.0.0.0'];
}

/**
 * Discover Vestel TVs (and other DIAL devices) on the LAN.
 * Resolves with an array of { host, location, appUrl, friendlyName, manufacturer, modelName, ... }.
 */
async function discover({ timeoutMs = 3000, host = null, logger = null } = {}) {
  const msearch = [
    'M-SEARCH * HTTP/1.1',
    `HOST: ${SSDP_ADDR}:${SSDP_PORT}`,
    'MAN: "ssdp:discover"',
    'MX: 2',
    `ST: ${DIAL_ST}`,
    '',
    '',
  ].join('\r\n');

  const locations = new Map(); // location -> remote ip
  const sockets = [];

  await Promise.all(
    localIPv4Interfaces().map(
      (iface) =>
        new Promise((resolve) => {
          const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
          sockets.push(sock);
          sock.on('error', (e) => {
            logger?.warn?.(`SSDP socket error on ${iface}: ${e.message}`);
            resolve();
          });
          sock.on('message', (msg, rinfo) => {
            if (host && rinfo.address !== host) return;
            const { headers } = parseSsdpResponse(msg.toString());
            if (headers.location && (!headers.st || headers.st === DIAL_ST)) {
              locations.set(headers.location, rinfo.address);
            }
          });
          sock.bind({ address: iface === '0.0.0.0' ? undefined : iface, port: 0 }, () => {
            try {
              sock.setBroadcast(true);
              if (iface !== '0.0.0.0') sock.setMulticastInterface(iface);
              sock.setMulticastTTL(2);
            } catch {
              /* best effort */
            }
            const buf = Buffer.from(msearch, 'ascii');
            // Send a couple of times; SSDP is UDP and TVs can be sleepy.
            sock.send(buf, 0, buf.length, SSDP_PORT, SSDP_ADDR);
            setTimeout(() => sock.send(buf, 0, buf.length, SSDP_PORT, SSDP_ADDR, () => {}), 300);
            if (host) sock.send(buf, 0, buf.length, SSDP_PORT, host, () => {});
            resolve();
          });
        })
    )
  );

  await new Promise((r) => setTimeout(r, timeoutMs));
  for (const s of sockets) {
    try {
      s.close();
    } catch {
      /* ignore */
    }
  }

  const results = [];
  for (const [location, ip] of locations) {
    try {
      const d = await describe(location);
      results.push({ ...d, host: d.host || ip });
    } catch (e) {
      logger?.warn?.(`Could not describe ${location}: ${e.message}`);
      results.push({ location, host: ip, appUrl: null });
    }
  }
  // De-duplicate by host, preferring entries with an Application-URL.
  const byHost = new Map();
  for (const r of results) {
    const prev = byHost.get(r.host);
    if (!prev || (!prev.appUrl && r.appUrl)) byHost.set(r.host, r);
  }
  return [...byHost.values()];
}

/** Send a Wake-on-LAN magic packet (TVs with "Wake on LAN/WLAN" enabled can be powered on this way). */
function wakeOnLan(mac, { broadcast = '255.255.255.255', port = 9 } = {}) {
  const clean = String(mac).replace(/[^0-9a-f]/gi, '');
  if (clean.length !== 12) return Promise.reject(new Error(`Invalid MAC address: ${mac}`));
  const macBuf = Buffer.from(clean, 'hex');
  const pkt = Buffer.concat([Buffer.alloc(6, 0xff), ...Array(16).fill(macBuf)]);
  return new Promise((resolve, reject) => {
    const sock = dgram.createSocket('udp4');
    sock.once('error', (e) => {
      sock.close();
      reject(e);
    });
    sock.bind(() => {
      sock.setBroadcast(true);
      sock.send(pkt, 0, pkt.length, port, broadcast, (err) => {
        sock.close();
        err ? reject(err) : resolve();
      });
    });
  });
}

class VestelTV {
  /**
   * @param {object} opts
   * @param {string} opts.host           TV IP address or hostname
   * @param {number} [opts.dialPort]     DIAL port (default 56789)
   * @param {string} [opts.appUrl]       Full Application-URL (e.g. http://192.168.1.20:56789/apps/); overrides host/dialPort
   * @param {'auto'|'smartcenter'|'vr'|'tcp4660'} [opts.method]
   * @param {number} [opts.tcpPort]
   * @param {number} [opts.timeoutMs]
   * @param {string} [opts.mac]          Optional MAC for Wake-on-LAN
   */
  constructor({ host, dialPort = DEFAULT_DIAL_PORT, appUrl = null, method = 'auto', tcpPort = TCP_PORT, timeoutMs = 2500, mac = null, logger = null } = {}) {
    if (!host && !appUrl) throw new Error('VestelTV needs a host or appUrl');
    this.host = host || hostOf(appUrl);
    this.dialPort = Number(dialPort) || DEFAULT_DIAL_PORT;
    this.appUrl = appUrl ? (appUrl.endsWith('/') ? appUrl : `${appUrl}/`) : `http://${this.host}:${this.dialPort}/apps/`;
    if (method !== 'auto' && !METHODS.includes(method)) throw new Error(`Unknown method "${method}"`);
    this.method = method;
    this.tcpPort = Number(tcpPort) || TCP_PORT;
    this.timeoutMs = timeoutMs;
    this.mac = mac;
    this.logger = logger;
    this.workingMethod = method === 'auto' ? null : method;
  }

  /** Methods to try, in order, for the current configuration. */
  candidateMethods() {
    if (this.method !== 'auto') return [this.method];
    if (this.workingMethod) return [this.workingMethod, ...METHODS.filter((m) => m !== this.workingMethod)];
    return [...METHODS];
  }

  async _postKey(path, code) {
    const url = new URL(path, this.appUrl).toString();
    const res = await fetchWithTimeout(
      url,
      {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain; charset=ISO-8859-1', Connection: 'close' },
        body: keyXml(code),
      },
      this.timeoutMs
    );
    // Vestel firmwares answer 200 (sometimes 201/204). 404/405 mean "this endpoint doesn't exist here".
    if (!res.ok) {
      const err = new Error(`HTTP ${res.status} from ${url}`);
      err.status = res.status;
      err.unsupported = res.status === 404 || res.status === 405 || res.status === 501;
      throw err;
    }
    return { url, status: res.status };
  }

  _tcpKey(code) {
    return new Promise((resolve, reject) => {
      const sock = net.connect({ host: this.host, port: this.tcpPort });
      const fail = (e) => {
        sock.destroy();
        reject(e);
      };
      sock.setTimeout(this.timeoutMs, () => fail(new Error(`TCP ${this.host}:${this.tcpPort} timed out`)));
      sock.once('error', fail);
      sock.once('connect', () => {
        sock.end(`${code}\n`, 'ascii', () => resolve({ url: `tcp://${this.host}:${this.tcpPort}` }));
      });
    });
  }

  /**
   * Send a Vestel key code (e.g. 1012). Tries the configured method, or in "auto" mode
   * SmartCenter → vr/remote → TCP 4660, remembering whichever works.
   * @returns {Promise<{method:string, code:number, url:string}>}
   */
  async sendKey(code) {
    code = Number(code);
    if (!Number.isInteger(code) || code < 0) throw new Error(`Invalid key code ${code}`);
    const errors = [];
    for (const method of this.candidateMethods()) {
      try {
        let r;
        if (method === 'smartcenter') r = await this._postKey('SmartCenter', code);
        else if (method === 'vr') r = await this._postKey('vr/remote', code);
        else r = await this._tcpKey(code);
        this.workingMethod = method;
        return { method, code, ...r };
      } catch (e) {
        errors.push(`${method}: ${e.message}`);
        this.logger?.debug?.(`sendKey ${code} via ${method} failed: ${e.message}`);
        if (this.method !== 'auto') break;
      }
    }
    const err = new Error(`TV at ${this.host} did not accept key ${code} (${errors.join('; ')})`);
    err.code = 'TV_UNREACHABLE';
    err.attempts = errors;
    throw err;
  }

  /** Launch a DIAL app (Netflix, YouTube) by name. */
  async launchApp(name) {
    const url = new URL(encodeURIComponent(name), this.appUrl).toString();
    const res = await fetchWithTimeout(url, { method: 'POST', headers: { Connection: 'close' } }, this.timeoutMs);
    if (!res.ok && res.status !== 201) throw new Error(`HTTP ${res.status} launching ${name}`);
    return { url, status: res.status };
  }

  /** Device info from dd.xml (model, name). Tries the common ports. Resolves null when not reachable. */
  async info() {
    const ports = [...new Set([this.dialPort, ...DD_XML_PORTS])];
    for (const port of ports) {
      try {
        const d = await describe(`http://${this.host}:${port}/dd.xml`, Math.min(this.timeoutMs, 1500));
        if (d.appUrl) this.appUrl = d.appUrl;
        return d;
      } catch {
        /* try next port */
      }
    }
    return null;
  }

  /** Cheap reachability probe of the DIAL base URL. */
  async reachable() {
    try {
      const res = await fetchWithTimeout(this.appUrl, { method: 'GET', headers: { Connection: 'close' } }, Math.min(this.timeoutMs, 1500));
      return res.status < 500;
    } catch {
      if (this.method === 'tcp4660' || this.method === 'auto') {
        return new Promise((resolve) => {
          const s = net.connect({ host: this.host, port: this.tcpPort });
          s.setTimeout(800, () => {
            s.destroy();
            resolve(false);
          });
          s.once('connect', () => {
            s.destroy();
            resolve(true);
          });
          s.once('error', () => resolve(false));
        });
      }
      return false;
    }
  }

  async wake() {
    if (!this.mac) throw new Error('No MAC address configured for Wake-on-LAN');
    await wakeOnLan(this.mac);
  }
}

module.exports = {
  VestelTV,
  discover,
  describe,
  wakeOnLan,
  keyXml,
  parseSsdpResponse,
  parseDeviceDescription,
  METHODS,
  DEFAULT_DIAL_PORT,
  TCP_PORT,
  DIAL_ST,
};
