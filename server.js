#!/usr/bin/env node
'use strict';
/**
 * Start the JVC / Bush / Vestel TV remote.
 *
 *   node server.js                       # http://<this-machine>:8765
 *   PORT=8080 TV_HOST=192.168.1.20 node server.js
 *   IR_DRIVER=esp IR_HOST=jvc-ir.local node server.js
 *
 * Also the entry point of the single-file executables built by scripts/build-exe.js: those are meant
 * to be double-clicked by someone with no technical background, so the output below is written for them.
 */
const { spawn } = require('node:child_process');
const { createBridge } = require('./lib/server');
const configLib = require('./lib/config');
const paths = require('./lib/paths');
const qr = require('./lib/qr');

const isWin = process.platform === 'win32';
const packaged = paths.isSea();

/** Open the remote in the default browser on desktop machines (skipped for services/containers/--no-open). */
function openBrowser(url) {
  if (process.argv.includes('--no-open') || process.env.NO_OPEN || process.env.SSH_CONNECTION || process.env.INVOCATION_ID) return;
  if (!packaged && !process.stdout.isTTY) return;
  const cmd = process.platform === 'darwin' ? ['open', [url]] : isWin ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
  try {
    const child = spawn(cmd[0], cmd[1], { detached: true, stdio: 'ignore' });
    child.on('error', () => {});
    child.unref();
  } catch {
    /* no desktop - fine */
  }
}

/** Keep a double-clicked console window open so the message can be read. */
function holdWindow(code) {
  if (packaged && isWin && process.stdin.isTTY) {
    console.log('\n  Press Enter to close this window.');
    process.stdin.resume();
    process.stdin.once('data', () => process.exit(code));
    return;
  }
  process.exit(code);
}

async function alreadyRunning(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(800) });
    const j = await res.json();
    return j && j.app === 'jvc-remote';
  } catch {
    return false;
  }
}

async function main() {
  const config = configLib.load();
  const bridge = createBridge({ config });

  let addr;
  try {
    addr = await bridge.listen();
  } catch (e) {
    if (e.code === 'EADDRINUSE' && (await alreadyRunning(config.port))) {
      console.log(`\n  The TV remote is already running. Opening it in your browser...\n`);
      openBrowser(`http://localhost:${config.port}`);
      return holdWindow(0);
    }
    throw e;
  }
  const port = addr.port;
  const urls = bridge.lanUrls(port);
  const phoneUrl = urls[0] || `http://localhost:${port}`;

  console.log(`\n  ${bridge.map.name}`);
  console.log(`  ${'='.repeat(bridge.map.name.length)}\n`);
  console.log(`  1. Switch the TV on. This program finds it by itself.`);
  console.log(`  2. On your phone, point the camera at this code (same WiFi):\n`);
  for (const line of qr.toTerminal(phoneUrl, { margin: 2 }).split('\n')) console.log(`     ${line}`);
  console.log(`\n     ...or type this in the phone's browser:  ${phoneUrl}`);
  if (urls.length > 1) console.log(`     (other addresses: ${urls.slice(1).join(', ')})`);
  console.log(`\n  3. Tap "Install" on the page to add the remote to your home screen.\n`);
  console.log(`  Keep this window open while you use the remote.${isWin ? ' If Windows asks about the firewall, click "Allow".' : ''}`);
  console.log(`  Settings are saved in ${configLib.DEFAULT_CONFIG_PATH}`);
  console.log(`  On this computer: http://localhost:${port}\n`);
  if (process.env.DEBUG) {
    console.log(`  WiFi      : ${config.tv.host ? `${config.tv.host} (method: ${config.tv.method})` : 'auto'}`);
    console.log(`  Infrared  : ${config.ir.driver ? `${config.ir.driver} @ ${config.ir.host || 'local'}` : 'auto'}`);
    console.log(`  Transport : ${config.transport}\n`);
  }
  openBrowser(`http://localhost:${port}`);

  const shutdown = () => {
    bridge.close().then(() => process.exit(0));
    setTimeout(() => process.exit(0), 1000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((e) => {
  console.error(`\n  Something went wrong: ${e.message}`);
  if (e.code === 'EADDRINUSE') console.error(`  Another program is using port ${configLib.load().port}. Close it, or start with PORT=8766.`);
  holdWindow(1);
});
