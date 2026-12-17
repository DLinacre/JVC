/* JVC · Bush · Vestel web remote — talks to the bridge at /api/* (same origin). */
(() => {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

  const state = {
    keys: new Map(), // id -> key record from /api/keys
    transport: localStorage.getItem('transport') || null, // null = use server default
    config: null,
    status: null,
    holdTimer: null,
    holdInterval: null,
    holdKey: null,
  };

  const HOLD_DELAY_MS = 420;
  const HOLD_REPEAT_MS = 170;

  // ---------- helpers ----------
  // Inside the Android app there is no HTTP bridge: window.JVCNative answers the same API in-process.
  const native = window.JVCNative || null;
  const nativePending = new Map();
  let nativeSeq = 0;
  window.__nativeReply = (id, status, text) => {
    const p = nativePending.get(id);
    if (!p) return;
    nativePending.delete(id);
    let data = null;
    try {
      data = JSON.parse(text);
    } catch {
      /* no body */
    }
    if (status >= 400 || (data && data.ok === false)) {
      const err = new Error((data && data.error) || `HTTP ${status}`);
      err.data = data;
      p.reject(err);
    } else p.resolve(data);
  };
  function nativeApi(path, method, body) {
    return new Promise((resolve, reject) => {
      const id = ++nativeSeq;
      nativePending.set(id, { resolve, reject });
      try {
        native.request(id, method, path, body ? JSON.stringify(body) : '');
      } catch (e) {
        nativePending.delete(id);
        reject(e);
      }
    });
  }

  async function api(path, { method = 'GET', body } = {}) {
    if (native) return nativeApi(path, method, body);
    const res = await fetch(path, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    let data = null;
    try {
      data = await res.json();
    } catch {
      /* no body */
    }
    if (!res.ok || (data && data.ok === false)) {
      const err = new Error((data && data.error) || `HTTP ${res.status}`);
      err.data = data;
      throw err;
    }
    return data;
  }

  let toastTimer = null;
  function toast(msg, kind = '') {
    const el = $('#toast');
    el.textContent = msg;
    el.className = `toast show ${kind}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), kind === 'error' ? 3500 : 1600);
  }

  function haptic(ms = 12) {
    try {
      navigator.vibrate?.(ms);
    } catch {
      /* ignore */
    }
  }

  function currentTransport() {
    return state.transport || state.config?.transport || 'auto';
  }

  // ---------- key sending ----------
  async function sendKey(id, { repeat = false, transport = currentTransport(), el = null } = {}) {
    const btn = el || $(`[data-key="${id}"]`);
    if (!repeat) haptic();
    try {
      const r = await api('/api/key', { method: 'POST', body: { key: id, transport, repeat } });
      if (btn && !repeat) {
        btn.classList.remove('failed');
        btn.classList.add('sent');
        setTimeout(() => btn.classList.remove('sent'), 220);
      }
      if (r.fallbackFrom && !repeat) toast(`${r.name}: WiFi unreachable → sent over IR`, '');
      return r;
    } catch (e) {
      if (btn) {
        btn.classList.add('failed');
        setTimeout(() => btn.classList.remove('failed'), 600);
      }
      if (!repeat) {
        haptic([30, 40, 30]);
        toast(e.message, 'error');
        if (/not configured/i.test(e.message)) openSettings();
      }
      stopHold();
      throw e;
    }
  }

  function stopHold() {
    clearTimeout(state.holdTimer);
    clearInterval(state.holdInterval);
    state.holdTimer = state.holdInterval = null;
    if (state.holdKey) state.holdKey.classList.remove('pressed');
    state.holdKey = null;
  }

  function bindKeyButtons(root = document) {
    for (const btn of $$('[data-key]', root)) {
      if (btn.dataset.bound) continue;
      btn.dataset.bound = '1';
      const id = btn.dataset.key;
      const key = state.keys.get(id);
      if (key) {
        btn.title = `${key.name} · RC5 0x${key.rc5.toString(16).toUpperCase().padStart(2, '0')} · WiFi ${key.wifi}`;
        if (!btn.getAttribute('aria-label')) btn.setAttribute('aria-label', key.name);
      }
      btn.addEventListener('contextmenu', (e) => e.preventDefault());
      btn.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 && e.pointerType === 'mouse') return;
        btn.setPointerCapture?.(e.pointerId);
        btn.classList.add('pressed');
        stopHold();
        state.holdKey = btn;
        sendKey(id, { el: btn }).catch(() => {});
        if (key?.repeatable) {
          state.holdTimer = setTimeout(() => {
            state.holdInterval = setInterval(() => sendKey(id, { repeat: true, el: btn }).catch(() => {}), HOLD_REPEAT_MS);
          }, HOLD_DELAY_MS);
        }
      });
      const release = () => {
        btn.classList.remove('pressed');
        if (state.holdKey === btn) stopHold();
      };
      btn.addEventListener('pointerup', release);
      btn.addEventListener('pointercancel', release);
      btn.addEventListener('pointerleave', release);
      // Keyboard activation (Enter/Space) of a focused button.
      btn.addEventListener('keydown', (e) => {
        if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) {
          e.preventDefault();
          sendKey(id, { el: btn }).catch(() => {});
        }
      });
    }
  }

  // Keys that exist in the map but have no fixed place on the remote go into "More keys".
  function renderMoreKeys() {
    const placed = new Set($$('[data-key]').map((b) => b.dataset.key));
    const container = $('#moreKeys');
    container.innerHTML = '';
    for (const key of state.keys.values()) {
      if (placed.has(key.id)) continue;
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'key';
      b.dataset.key = key.id;
      b.textContent = key.name;
      container.appendChild(b);
    }
    if (!container.children.length) $('.more').hidden = true;
    // Hide placed buttons that this map doesn't know (e.g. "menu" if extras were removed).
    for (const b of $$('[data-key]')) if (!state.keys.has(b.dataset.key)) b.hidden = true;
    bindKeyButtons();
  }

  // ---------- transport switch ----------
  function renderTransport() {
    const t = currentTransport();
    for (const b of $$('.seg')) b.setAttribute('aria-checked', String(b.dataset.transport === t));
  }
  for (const b of $$('.seg')) {
    b.addEventListener('click', () => {
      state.transport = b.dataset.transport;
      localStorage.setItem('transport', state.transport);
      renderTransport();
      toast(`Sending over ${b.textContent}`);
    });
  }

  // ---------- status ----------
  function renderStatus() {
    const s = state.status;
    const wifi = $('#pillWifi');
    const ir = $('#pillIr');
    if (!s) return;
    const a = s.autoSetup || {};
    if (!s.wifi.configured) {
      wifi.dataset.state = a.tv === 'searching' ? 'searching' : 'unset';
      $('#wifiDetail').textContent = a.tv === 'searching' ? 'finding your TV…' : a.tv === 'multiple' ? `${a.candidates.length} TVs found · tap to choose` : a.tv === 'not-found' ? 'no TV found yet · tap' : 'tap to set up';
    } else {
      wifi.dataset.state = s.wifi.reachable ? 'ok' : 'down';
      $('#wifiDetail').textContent = `${s.wifi.name || s.wifi.host}${s.wifi.reachable ? '' : ' · offline'}`;
    }
    if (!s.ir.configured) {
      ir.dataset.state = a.ir === 'searching' ? 'searching' : 'unset';
      $('#irDetail').textContent = a.ir === 'searching' ? 'looking for blaster…' : native ? 'not on this phone' : 'none (optional)';
    } else {
      ir.dataset.state = s.ir.reachable ? 'ok' : 'down';
      $('#irDetail').textContent = s.ir.driver === 'phone' ? 'this phone' : `${s.ir.driver}${s.ir.host ? ` · ${s.ir.host}` : ''}${s.ir.reachable ? '' : ' · offline'}`;
    }
    const friendly = {
      configured: s.wifi.configured ? `Connected to ${s.wifi.name || s.wifi.host} over WiFi.` : '',
      searching: 'Looking for your TV… switch it on if it is off.',
      idle: 'Looking for your TV…',
      multiple: 'More than one TV answered - pick yours below.',
      'not-found': 'No TV found yet. Switch it on (not standby) and make sure it is on the same WiFi. It is checked again every minute.',
      off: 'Automatic finding is switched off. Enter the TV address under Advanced.',
    };
    const irNote = s.ir.configured ? ` Infrared blaster: ${s.ir.driver === 'phone' ? 'this phone' : s.ir.host || s.ir.driver}.` : '';
    $('#autoSetupState').textContent = (friendly[a.tv] || a.message || '') + irNote;
  }

  let statusTimer = null;
  let announcedTv = null;
  let promptedMultiple = false;
  function scheduleStatus() {
    clearTimeout(statusTimer);
    const s = state.status;
    const busy = s && (!s.wifi.configured || !s.ir.configured) && s.autoSetup && (s.autoSetup.tv === 'searching' || s.autoSetup.tv === 'idle' || s.autoSetup.ir === 'searching');
    statusTimer = setTimeout(refreshStatus, busy ? 2000 : 10000);
  }
  async function refreshStatus() {
    try {
      const prev = state.status;
      state.status = await api('/api/status');
      renderStatus();
      const s = state.status;
      // Auto-setup just configured a TV: tell the user and refresh the config in memory.
      if (s.wifi.configured && (!prev || !prev.wifi.configured || prev.wifi.host !== s.wifi.host) && announcedTv !== s.wifi.host) {
        announcedTv = s.wifi.host;
        state.config = await api('/api/config');
        if (prev) toast(`Connected to ${s.wifi.name || s.wifi.host}`, 'ok');
        if (dlg.open) fillSettings();
      }
      if (!s.wifi.configured && s.autoSetup?.tv === 'multiple' && !promptedMultiple) {
        promptedMultiple = true;
        openSettings();
        showDevices(s.autoSetup.candidates);
      }
    } catch {
      /* bridge down; leave as is */
    }
    scheduleStatus();
  }
  $('#pillWifi').addEventListener('click', openSettings);
  $('#pillIr').addEventListener('click', openSettings);

  // ---------- settings ----------
  const dlg = $('#settings');
  function fillSettings() {
    const c = state.config;
    if (!c) return;
    if (native) {
      const fs = $('#irFieldset');
      if (native.hasIr()) {
        fs.innerHTML = '<legend>Infrared</legend><p class="hint">This phone has an infrared blaster: it is used automatically when the TV does not answer over WiFi (and for power-on from standby). Point the top edge of the phone at the TV.</p><button type="button" class="btn ghost" id="testIr">Test infrared (mutes twice)</button>';
        fs.querySelector('#testIr').addEventListener('click', () => testTransport('ir'));
      } else {
        fs.innerHTML = '<legend>Infrared</legend><p class="hint">This phone has no infrared blaster, so only WiFi control is available.</p>';
      }
    }
    $$('input[name="transport"]').forEach((r) => (r.checked = r.value === c.transport));
    $('#autoSetup').checked = c.autoSetup !== false;
    $('#tvHost').value = c.tv.host || '';
    $('#tvMethod').value = c.tv.method || 'auto';
    $('#tvPort').value = c.tv.dialPort || 56789;
    $('#tvMac').value = c.tv.mac || '';
    if (!native) {
      $('#irDriver').value = c.ir.driver || '';
      $('#irHost').value = c.ir.host || '';
      $('#irHostRow').hidden = !c.ir.driver || c.ir.driver === 'lirc';
    }
  }
  function openSettings(advanced = false) {
    fillSettings();
    fillQr();
    if (advanced) $('#advanced').open = true;
    if (!dlg.open) dlg.showModal();
  }
  $('#settingsBtn').addEventListener('click', openSettings);
  $('#closeSettings').addEventListener('click', () => dlg.close());
  $('#rescanBtn').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = 'Looking…';
    try {
      await api('/api/autosetup/run', { method: 'POST' });
      await refreshStatus();
      const a = state.status?.autoSetup;
      if (state.status?.wifi.configured) toast(`Found ${state.status.wifi.name || state.status.wifi.host}`, 'ok');
      else if (a?.tv === 'multiple') showDevices(a.candidates);
      else toast('No TV answered. Is it switched on and on the same WiFi?', 'error');
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Find my TV again';
    }
  });

  // "Use on another phone" QR: ask the bridge for its LAN address (the phone may be on a different one).
  let qrLoaded = false;
  async function fillQr() {
    if (qrLoaded) return;
    if (native) {
      // Nothing to scan: each phone runs its own copy. Point people at the download page instead.
      $('#connectFieldset').querySelector('legend').textContent = 'Share this app';
      $('#connectFieldset').querySelector('.qr-row').innerHTML =
        '<p class="hint">Other phones can get it from <a href="https://jvc-tv-remote-six.vercel.app" target="_blank" rel="noopener">jvc-tv-remote-six.vercel.app</a> (Android app, or the computer version for iPhones).</p>';
      qrLoaded = true;
      return;
    }
    try {
      const info = await api('/api/info');
      const pageUrl = `${location.protocol}//${location.host}`;
      const url = /^(localhost|127\.)/.test(location.hostname) ? info.urls[0] || pageUrl : pageUrl;
      $('#qrUrl').textContent = url;
      const img = $('#qrImg');
      img.src = `/qr.svg?u=${encodeURIComponent(url)}`;
      img.hidden = false;
      qrLoaded = true;
    } catch {
      $('#qrUrl').textContent = `${location.protocol}//${location.host}`;
    }
  }
  $('#irDriver').addEventListener('change', (e) => ($('#irHostRow').hidden = !e.target.value || e.target.value === 'lirc'));

  function readSettings() {
    return {
      transport: $('input[name="transport"]:checked')?.value || 'auto',
      autoSetup: $('#autoSetup').checked,
      tv: {
        host: $('#tvHost').value.trim(),
        method: $('#tvMethod').value,
        dialPort: Number($('#tvPort').value) || 56789,
        mac: $('#tvMac').value.trim(),
        appUrl: state.config?.tv?.appUrl || '',
        name: state.config?.tv?.name || '',
        udn: state.config?.tv?.udn || '',
      },
      ir: native
        ? { driver: 'phone', host: '', lircRemote: 'vestel_rc5' }
        : { driver: $('#irDriver').value, host: $('#irHost').value.trim(), lircRemote: state.config?.ir?.lircRemote || 'vestel_rc5' },
    };
  }

  async function saveSettings(extraTv = {}) {
    const body = readSettings();
    Object.assign(body.tv, extraTv);
    // If the host changed, forget any previously learnt appUrl/name.
    if (state.config && body.tv.host !== state.config.tv.host && !extraTv.appUrl) {
      body.tv.appUrl = '';
      body.tv.name = '';
      body.tv.udn = '';
    }
    const saved = await api('/api/config', { method: 'PUT', body });
    state.config = { transport: saved.transport, tv: saved.tv, ir: saved.ir, autoSetup: saved.autoSetup };
    renderTransport();
    await refreshStatus();
    return saved;
  }

  $('#settingsForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('#saveSettings');
    btn.disabled = true;
    try {
      await saveSettings();
      toast('Settings saved', 'ok');
      dlg.close();
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      btn.disabled = false;
    }
  });

  function showDevices(devices) {
    const list = $('#devices');
    list.hidden = false;
    list.innerHTML = '';
    if (!devices.length) {
      list.innerHTML = '<div class="hint">No DIAL/Smart Center TVs answered. Make sure the TV is on (not standby), on the same WiFi, and type its IP from Settings → Network on the TV.</div>';
      return;
    }
    for (const d of devices) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'device';
      const name = d.friendlyName || d.modelName || 'DIAL device';
      b.innerHTML = `<b></b><small></small>`;
      b.querySelector('b').textContent = name;
      b.querySelector('small').textContent = `${[d.manufacturer, d.modelName].filter(Boolean).join(' · ')}${d.appUrl ? ` · ${d.appUrl}` : ''} · ${d.host}`;
      b.addEventListener('click', async () => {
        $('#tvHost').value = d.host;
        if (d.appUrl) {
          try {
            $('#tvPort').value = new URL(d.appUrl).port || 56789;
          } catch {
            /* keep */
          }
        }
        try {
          await saveSettings({ appUrl: d.appUrl || '', name, udn: d.udn || '' });
          toast(`Using ${name} (${d.host})`, 'ok');
          list.hidden = true;
        } catch (err) {
          toast(err.message, 'error');
        }
      });
      list.appendChild(b);
    }
  }

  $('#discoverBtn').addEventListener('click', async () => {
    const btn = $('#discoverBtn');
    const list = $('#devices');
    btn.disabled = true;
    btn.textContent = 'Searching…';
    list.hidden = false;
    list.innerHTML = '<div class="hint">Looking for TVs on your network (about 3 s)…</div>';
    try {
      const { devices } = await api('/api/discover', { method: 'POST', body: { timeoutMs: 3500 } });
      showDevices(devices);
    } catch (err) {
      list.innerHTML = '';
      toast(err.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Discover';
    }
  });

  // ---------- install as an app ----------
  let deferredInstall = null;
  const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent) && !window.MSStream;
  function showInstallBar() {
    if (native || isStandalone() || localStorage.getItem('installDismissed')) return;
    const bar = $('#installBar');
    if (deferredInstall) {
      $('#installText').textContent = 'Install this remote as an app on your home screen.';
      $('#installBtn').hidden = false;
    } else if (isIos()) {
      $('#installText').textContent = 'Add to Home Screen: tap Share (the box with an arrow) → "Add to Home Screen".';
      $('#installBtn').hidden = true;
    } else return;
    bar.hidden = false;
  }
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstall = e;
    showInstallBar();
  });
  window.addEventListener('appinstalled', () => {
    $('#installBar').hidden = true;
    toast('Installed - open it from your home screen', 'ok');
  });
  $('#installBtn').addEventListener('click', async () => {
    if (!deferredInstall) return;
    deferredInstall.prompt();
    const { outcome } = await deferredInstall.userChoice.catch(() => ({ outcome: 'dismissed' }));
    deferredInstall = null;
    if (outcome !== 'accepted') $('#installBar').hidden = true;
  });
  $('#installDismiss').addEventListener('click', () => {
    localStorage.setItem('installDismissed', '1');
    $('#installBar').hidden = true;
  });

  async function testTransport(transport) {
    const btn = transport === 'wifi' ? $('#testWifi') : $('#testIr');
    btn.disabled = true;
    try {
      await saveSettings();
      // Mute twice = audible/visible but leaves the TV as it was.
      const r1 = await api('/api/key', { method: 'POST', body: { key: 'mute', transport } });
      await new Promise((r) => setTimeout(r, 700));
      await api('/api/key', { method: 'POST', body: { key: 'mute', transport } });
      toast(transport === 'wifi' ? `WiFi OK via ${r1.method} (${r1.ms} ms)` : `IR OK via ${r1.driver}`, 'ok');
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      btn.disabled = false;
    }
  }
  $('#testWifi').addEventListener('click', () => testTransport('wifi'));
  $('#testIr').addEventListener('click', () => testTransport('ir'));

  // ---------- keyboard shortcuts (desktop) ----------
  const KEYMAP = {
    ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', Enter: 'ok',
    Backspace: 'back', Escape: 'exit', '+': 'vol_up', '=': 'vol_up', '-': 'vol_down', '_': 'vol_down',
    PageUp: 'ch_up', PageDown: 'ch_down', m: 'mute', M: 'mute', i: 'info', g: 'guide', h: 'menu', q: 'quick_menu',
    ' ': 'play', p: 'pause', s: 'stop', n: 'netflix', y: 'youtube', f: 'freeview_play', t: 'text',
    0: 'd0', 1: 'd1', 2: 'd2', 3: 'd3', 4: 'd4', 5: 'd5', 6: 'd6', 7: 'd7', 8: 'd8', 9: 'd9',
  };
  document.addEventListener('keydown', (e) => {
    if (dlg.open || e.target.matches('input, select, textarea') || e.metaKey || e.ctrlKey || e.altKey) return;
    const id = KEYMAP[e.key];
    if (!id || !state.keys.has(id)) return;
    e.preventDefault();
    const key = state.keys.get(id);
    if (e.repeat && !key.repeatable) return;
    const btn = $(`[data-key="${id}"]`);
    btn?.classList.add('pressed');
    setTimeout(() => btn?.classList.remove('pressed'), 120);
    sendKey(id, { repeat: e.repeat, el: btn }).catch(() => {});
  });

  // ---------- boot ----------
  async function boot() {
    try {
      const [keys, config] = await Promise.all([api('/api/keys'), api('/api/config')]);
      for (const k of keys.keys) state.keys.set(k.id, k);
      state.config = config;
      renderMoreKeys();
      renderTransport();
      if (config.tv.host) announcedTv = config.tv.host;
      await refreshStatus();
      document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && refreshStatus());
      if (!config.tv.host && !config.ir.driver) {
        if (config.autoSetup === false) {
          setTimeout(openSettings, 600);
        } else {
          toast('Finding your TV… make sure it is switched on.', '');
          // Give auto-setup a fair chance; only then fall back to the settings sheet.
          setTimeout(() => {
            const s = state.status;
            if (s && !s.wifi.configured && !s.ir.configured && s.autoSetup?.tv !== 'searching' && !dlg.open) {
              toast('Could not find the TV yet. Is it switched on and on the same WiFi?', 'error');
              openSettings();
            }
          }, 20000);
        }
      }
      setTimeout(showInstallBar, 1500);
    } catch (e) {
      toast(`Cannot reach the bridge: ${e.message}`, 'error');
    }
    if (!native && 'serviceWorker' in navigator && location.protocol !== 'file:') {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    }
  }
  bindKeyButtons();
  boot();
})();
