'use strict';
/**
 * Zero-touch setup. Runs inside the bridge and keeps it working without the user opening settings:
 *
 *  - No TV configured      -> SSDP/DIAL discovery; if exactly one Vestel-family TV answers, use it and save.
 *  - TV configured but off -> every few minutes re-discover; if the same TV (UDN/name) shows up on a new IP, follow it.
 *  - No IR blaster         -> probe the ESP blaster's default mDNS name (jvc-ir.local) and well-known Tasmota names.
 *
 * It never guesses between several TVs: that case is surfaced to the UI as state "multiple" with the list.
 */

const VESTEL_BRANDS = /vestel|jvc|bush|toshiba|hitachi|polaroid|finlux|digihome|luxor|techwood|celcus|logik|sharp|telefunken|regal|seg|orion|panasonic\s*tx-?\d+[a-z]*s|medion|nabo|hyundai|salora|edenwood|continental|electriq|ferguson|alba|goodmans/i;

const DEFAULT_IR_CANDIDATES = [
  { driver: 'esp', host: 'jvc-ir.local' },
  { driver: 'esp', host: 'jvc-ir' },
  { driver: 'tasmota', host: 'tasmota-ir.local' },
];

function isVestelLike(d) {
  return VESTEL_BRANDS.test(`${d.manufacturer || ''} ${d.friendlyName || ''} ${d.modelName || ''}`) || /^MB\d{2,3}/i.test(d.modelName || '');
}

/** Choose which discovered device to use. Returns { device } or { multiple: [...] } or {}. */
function pickTv(devices) {
  const usable = devices.filter((d) => d.appUrl && d.host);
  if (!usable.length) return {};
  const vestel = usable.filter(isVestelLike);
  const pool = vestel.length ? vestel : usable;
  if (pool.length === 1) return { device: pool[0] };
  return { multiple: pool };
}

async function defaultProbeIr(candidate, timeoutMs = 1500) {
  const base = `http://${candidate.host}`;
  try {
    if (candidate.driver === 'esp') {
      const res = await fetch(`${base}/`, { signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) return false;
      const j = await res.json().catch(() => null);
      return Boolean(j && j.device === 'esp-ir-blaster');
    }
    const res = await fetch(`${base}/cm?cmnd=Status`, { signal: AbortSignal.timeout(timeoutMs) });
    return res.ok;
  } catch {
    return false;
  }
}

class AutoSetup {
  /**
   * @param {object} opts
   * @param {object}   opts.bridge          object from createBridge (needs .config, .tv, .applyConfig)
   * @param {function} [opts.discover]      () => Promise<devices[]>
   * @param {function} [opts.probeIr]       (candidate) => Promise<boolean>
   * @param {object[]} [opts.irCandidates]
   * @param {number}   [opts.intervalMs]    how often to tick while something is missing (default 30 s)
   * @param {number}   [opts.rediscoverEveryMs]  how often to re-discover a configured-but-offline TV (default 3 min)
   * @param {number}   [opts.discoverTimeoutMs]
   */
  constructor({ bridge, discover, probeIr = defaultProbeIr, irCandidates = DEFAULT_IR_CANDIDATES, intervalMs = 30000, rediscoverEveryMs = 180000, discoverTimeoutMs = 3000, logger = console } = {}) {
    if (!bridge) throw new Error('AutoSetup needs a bridge');
    this.bridge = bridge;
    this.discover = discover;
    this.probeIr = probeIr;
    this.irCandidates = irCandidates;
    this.intervalMs = intervalMs;
    this.rediscoverEveryMs = rediscoverEveryMs;
    this.discoverTimeoutMs = discoverTimeoutMs;
    this.logger = logger;
    this.timer = null;
    this.running = null;
    this.lastRediscover = 0;
    this.state = {
      tv: 'idle', // idle | searching | configured | multiple | not-found
      ir: 'idle', // idle | searching | configured | not-found
      candidates: [],
      lastRun: null,
      message: '',
    };
  }

  start() {
    if (this.timer) return this;
    this.tick();
    this.timer = setInterval(() => this.tick(), this.intervalMs);
    this.timer.unref?.();
    return this;
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
  }

  /** Run one pass (serialised). */
  tick() {
    if (!this.running) this.running = this._tick().catch((e) => this.logger.warn?.(`auto-setup: ${e.message}`)).finally(() => (this.running = null));
    return this.running;
  }

  async _tick() {
    const cfg = this.bridge.config;
    if (!cfg.tv.host) await this._findTv();
    else await this._followTv();
    if (!cfg.ir.driver) await this._findIr();
    this.state.lastRun = new Date().toISOString();
  }

  async _findTv() {
    this.state.tv = 'searching';
    const devices = await this.discover({ timeoutMs: this.discoverTimeoutMs, logger: this.logger });
    const pick = pickTv(devices);
    if (pick.device) return this._useTv(pick.device, 'found');
    if (pick.multiple) {
      this.state.tv = 'multiple';
      this.state.candidates = pick.multiple;
      this.state.message = `${pick.multiple.length} TVs answered - choose one in settings`;
      return;
    }
    this.state.tv = 'not-found';
    this.state.candidates = [];
    this.state.message = 'No TV answered yet (is it switched on?)';
  }

  async _followTv() {
    const tv = this.bridge.tv;
    this.state.tv = 'configured';
    if (!tv) return;
    if (await tv.reachable()) return;
    if (Date.now() - this.lastRediscover < this.rediscoverEveryMs) return;
    this.lastRediscover = Date.now();
    const cfg = this.bridge.config;
    const devices = await this.discover({ timeoutMs: this.discoverTimeoutMs, logger: this.logger });
    const same = devices.find((d) => d.appUrl && ((cfg.tv.udn && d.udn === cfg.tv.udn) || (cfg.tv.name && d.friendlyName === cfg.tv.name)));
    if (same && (same.host !== cfg.tv.host || same.appUrl !== cfg.tv.appUrl)) {
      this.logger.log?.(`auto-setup: ${same.friendlyName || same.host} moved ${cfg.tv.appUrl || cfg.tv.host} -> ${same.appUrl}`);
      this._useTv(same, 'moved');
    } else if (!same && devices.length) {
      const pick = pickTv(devices);
      if (pick.device && !cfg.tv.name) this._useTv(pick.device, 'found');
    }
  }

  _useTv(d, how) {
    const name = d.friendlyName || d.modelName || d.host;
    let dialPort = 56789;
    try {
      dialPort = Number(new URL(d.appUrl).port) || 56789;
    } catch {
      /* keep default */
    }
    this.bridge.applyConfig({ tv: { host: d.host, appUrl: d.appUrl, dialPort, name, udn: d.udn || '' } });
    this.state.tv = 'configured';
    this.state.candidates = [];
    this.state.message = how === 'moved' ? `${name} changed IP - now using ${d.host}` : `Found ${name} at ${d.host}`;
    this.logger.log?.(`auto-setup: ${this.state.message}`);
  }

  async _findIr() {
    this.state.ir = 'searching';
    for (const c of this.irCandidates) {
      if (await this.probeIr(c)) {
        this.bridge.applyConfig({ ir: { driver: c.driver, host: c.host } });
        this.state.ir = 'configured';
        this.logger.log?.(`auto-setup: IR blaster found - ${c.driver} at ${c.host}`);
        return;
      }
    }
    this.state.ir = 'not-found';
  }

  toJSON() {
    return { ...this.state, candidates: this.state.candidates.map((d) => ({ host: d.host, appUrl: d.appUrl, friendlyName: d.friendlyName, manufacturer: d.manufacturer, modelName: d.modelName, udn: d.udn })) };
  }
}

module.exports = { AutoSetup, pickTv, isVestelLike, DEFAULT_IR_CANDIDATES, defaultProbeIr };
