'use strict';
/**
 * Infrared transport. The bridge itself has no IR LED, so it drives one of:
 *
 *   esp      – the ESP8266/ESP32 blaster in firmware/esp-ir-blaster (HTTP GET /ir?address=&command=&toggle=)
 *   tasmota  – any Tasmota-IR device: GET /cm?cmnd=IRsend {"Protocol":"RC5","Bits":12,"Data":N}
 *   lirc     – a local LIRC daemon via `irsend SEND_ONCE <remote> <KEY>` using ir/lirc/vestel_rc5.lircd.conf
 *
 * The RC5 toggle bit is tracked here (one tracker per driver) so that a held key auto-repeats
 * correctly and two separate presses of the same key are not swallowed by the TV.
 */
const { execFile } = require('node:child_process');
const rc5 = require('./rc5');

const DRIVERS = ['esp', 'tasmota', 'lirc'];

async function fetchWithTimeout(url, init = {}, timeoutMs = 2500) {
  return fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
}

function normaliseBase(host) {
  if (!host) throw new Error('IR blaster host is not configured');
  const withScheme = /^https?:\/\//i.test(host) ? host : `http://${host}`;
  return withScheme.replace(/\/+$/, '');
}

class IrBlaster {
  /**
   * @param {object} opts
   * @param {'esp'|'tasmota'|'lirc'} opts.driver
   * @param {string} [opts.host]        IP/hostname (esp, tasmota). May include a port.
   * @param {string} [opts.lircRemote]  LIRC remote name (default vestel_rc5)
   * @param {string} [opts.irsendPath]  Path to irsend binary (default "irsend")
   * @param {number} [opts.address]     RC5 address (default 1 = TV)
   * @param {number} [opts.timeoutMs]
   * @param {object} [opts.map]         loaded remote map (needed by the lirc driver to resolve KEY_ names)
   */
  constructor({ driver, host = null, lircRemote = 'vestel_rc5', irsendPath = 'irsend', address = 1, timeoutMs = 2500, map = null, execFileImpl = execFile } = {}) {
    if (!DRIVERS.includes(driver)) throw new Error(`Unknown IR driver "${driver}" (expected ${DRIVERS.join(', ')})`);
    this.driver = driver;
    this.host = host;
    this.lircRemote = lircRemote;
    this.irsendPath = irsendPath;
    this.address = address;
    this.timeoutMs = timeoutMs;
    this.map = map;
    this.execFile = execFileImpl;
    this.toggles = new rc5.ToggleTracker();
  }

  /**
   * Transmit one RC5 command.
   * @param {number} command   6-bit RC5 command
   * @param {object} [opts]
   * @param {boolean} [opts.repeat]  true while the same key is being held (keeps the toggle bit)
   * @param {string}  [opts.lircKey] KEY_ name for the lirc driver (resolved from the map when omitted)
   */
  async send(command, { repeat = false, lircKey = null } = {}) {
    if (!Number.isInteger(command) || command < 0 || command > 63) throw new RangeError(`Invalid RC5 command ${command}`);
    const toggle = this.toggles.next(command, repeat);
    if (this.driver === 'esp') return this._esp(command, toggle, repeat);
    if (this.driver === 'tasmota') return this._tasmota(command, toggle, repeat);
    return this._lirc(command, lircKey);
  }

  async _esp(command, toggle, repeat) {
    const url = `${normaliseBase(this.host)}/ir?address=${this.address}&command=${command}&toggle=${toggle}&repeat=${repeat ? 1 : 0}`;
    const res = await fetchWithTimeout(url, { method: 'GET' }, this.timeoutMs);
    if (!res.ok) throw new Error(`IR blaster answered HTTP ${res.status}`);
    return { driver: 'esp', url, toggle, command };
  }

  async _tasmota(command, toggle, repeat) {
    const data = rc5.irremoteEsp8266Data(this.address, command, toggle);
    // Tasmota: Repeat = number of extra frames. One extra frame for auto-repeat feels like a real remote.
    const cmnd = `IRsend {"Protocol":"RC5","Bits":12,"Data":${data},"Repeat":${repeat ? 1 : 0}}`;
    const url = `${normaliseBase(this.host)}/cm?cmnd=${encodeURIComponent(cmnd)}`;
    const res = await fetchWithTimeout(url, { method: 'GET' }, this.timeoutMs);
    if (!res.ok) throw new Error(`Tasmota answered HTTP ${res.status}`);
    let body = null;
    try {
      body = await res.json();
    } catch {
      /* Tasmota normally returns JSON, but don't fail on a non-JSON 200 */
    }
    if (body && body.IRSend && body.IRSend !== 'Done') throw new Error(`Tasmota IRSend: ${body.IRSend}`);
    return { driver: 'tasmota', url, toggle, command, data };
  }

  _lirc(command, lircKey) {
    const key = lircKey || this.map?.byRc5(command)?.lirc;
    if (!key) throw new Error(`No LIRC key name known for RC5 command ${command}`);
    return new Promise((resolve, reject) => {
      this.execFile(this.irsendPath, ['SEND_ONCE', this.lircRemote, key], { timeout: this.timeoutMs }, (err, stdout, stderr) => {
        if (err) return reject(new Error(`irsend failed: ${stderr || err.message}`));
        resolve({ driver: 'lirc', remote: this.lircRemote, key, command });
      });
    });
  }

  /** Best-effort reachability check for the status bar. */
  async reachable() {
    try {
      if (this.driver === 'esp') {
        const res = await fetchWithTimeout(`${normaliseBase(this.host)}/`, {}, 1500);
        return res.ok;
      }
      if (this.driver === 'tasmota') {
        const res = await fetchWithTimeout(`${normaliseBase(this.host)}/cm?cmnd=Status`, {}, 1500);
        return res.ok;
      }
      return new Promise((resolve) => {
        this.execFile(this.irsendPath, ['LIST', this.lircRemote, ''], { timeout: 1500 }, (err) => resolve(!err));
      });
    } catch {
      return false;
    }
  }
}

module.exports = { IrBlaster, DRIVERS };
