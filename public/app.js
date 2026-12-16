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
  async function api(path, { method = 'GET', body } = {}) {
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
    wifi.dataset.state = !s.wifi.configured ? 'unset' : s.wifi.reachable ? 'ok' : 'down';
    $('#wifiDetail').textContent = !s.wifi.configured ? 'tap to set up' : `${s.wifi.name || s.wifi.host}${s.wifi.reachable ? '' : ' · offline'}`;
    ir.dataset.state = !s.ir.configured ? 'unset' : s.ir.reachable ? 'ok' : 'down';
    $('#irDetail').textContent = !s.ir.configured ? 'Flipper .ir / add blaster' : `${s.ir.driver}${s.ir.host ? ` · ${s.ir.host}` : ''}${s.ir.reachable ? '' : ' · offline'}`;
  }
  async function refreshStatus() {
    try {
      state.status = await api('/api/status');
      renderStatus();
    } catch {
      /* bridge down; leave as is */
    }
  }
  $('#pillWifi').addEventListener('click', openSettings);
  $('#pillIr').addEventListener('click', openSettings);

  // ---------- settings ----------
  const dlg = $('#settings');
  function fillSettings() {
    const c = state.config;
    if (!c) return;
    $$('input[name="transport"]').forEach((r) => (r.checked = r.value === c.transport));
    $('#tvHost').value = c.tv.host || '';
    $('#tvMethod').value = c.tv.method || 'auto';
    $('#tvPort').value = c.tv.dialPort || 56789;
    $('#tvMac').value = c.tv.mac || '';
    $('#irDriver').value = c.ir.driver || '';
    $('#irHost').value = c.ir.host || '';
    $('#irHostRow').hidden = !c.ir.driver || c.ir.driver === 'lirc';
  }
  function openSettings() {
    fillSettings();
    if (!dlg.open) dlg.showModal();
  }
  $('#settingsBtn').addEventListener('click', openSettings);
  $('#closeSettings').addEventListener('click', () => dlg.close());
  $('#irDriver').addEventListener('change', (e) => ($('#irHostRow').hidden = !e.target.value || e.target.value === 'lirc'));

  function readSettings() {
    return {
      transport: $('input[name="transport"]:checked')?.value || 'auto',
      tv: {
        host: $('#tvHost').value.trim(),
        method: $('#tvMethod').value,
        dialPort: Number($('#tvPort').value) || 56789,
        mac: $('#tvMac').value.trim(),
        appUrl: state.config?.tv?.appUrl || '',
        name: state.config?.tv?.name || '',
      },
      ir: { driver: $('#irDriver').value, host: $('#irHost').value.trim(), lircRemote: state.config?.ir?.lircRemote || 'vestel_rc5' },
    };
  }

  async function saveSettings(extraTv = {}) {
    const body = readSettings();
    Object.assign(body.tv, extraTv);
    // If the host changed, forget any previously learnt appUrl/name.
    if (state.config && body.tv.host !== state.config.tv.host && !extraTv.appUrl) {
      body.tv.appUrl = '';
      body.tv.name = '';
    }
    const saved = await api('/api/config', { method: 'PUT', body });
    state.config = { transport: saved.transport, tv: saved.tv, ir: saved.ir };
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

  $('#discoverBtn').addEventListener('click', async () => {
    const btn = $('#discoverBtn');
    const list = $('#devices');
    btn.disabled = true;
    btn.textContent = 'Searching…';
    list.hidden = false;
    list.innerHTML = '<div class="hint">Looking for TVs on your network (about 3 s)…</div>';
    try {
      const { devices } = await api('/api/discover', { method: 'POST', body: { timeoutMs: 3500 } });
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
            await saveSettings({ appUrl: d.appUrl || '', name: name });
            toast(`Using ${name} (${d.host})`, 'ok');
            list.hidden = true;
          } catch (err) {
            toast(err.message, 'error');
          }
        });
        list.appendChild(b);
      }
    } catch (err) {
      list.innerHTML = '';
      toast(err.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Discover';
    }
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
      await refreshStatus();
      setInterval(refreshStatus, 10000);
      document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && refreshStatus());
      if (!config.tv.host && !config.ir.driver) {
        toast('Welcome! Set your TV IP (or tap Discover) in settings.', '');
        setTimeout(openSettings, 600);
      }
    } catch (e) {
      toast(`Cannot reach the bridge: ${e.message}`, 'error');
    }
    if ('serviceWorker' in navigator && location.protocol !== 'file:') {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    }
  }
  bindKeyButtons();
  boot();
})();
