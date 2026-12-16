#!/usr/bin/env node
'use strict';
/**
 * Start the JVC / Bush / Vestel remote bridge.
 *
 *   node server.js                       # http://<this-machine>:8765
 *   PORT=8080 TV_HOST=192.168.1.20 node server.js
 *   IR_DRIVER=esp IR_HOST=jvc-ir.local node server.js
 *
 * Open the URL on your phone (same WiFi) and tap "Add to Home Screen" for an app-like remote.
 */
const os = require('node:os');
const { createBridge } = require('./lib/server');
const configLib = require('./lib/config');

async function main() {
  const config = configLib.load();
  const bridge = createBridge({ config });
  const addr = await bridge.listen();
  const port = addr.port;

  const urls = [];
  for (const addrs of Object.values(os.networkInterfaces())) {
    for (const a of addrs || []) if (a.family === 'IPv4' && !a.internal) urls.push(`http://${a.address}:${port}`);
  }
  console.log(`\n  ${bridge.map.name}\n`);
  console.log(`  Remote UI : http://localhost:${port}`);
  for (const u of urls) console.log(`              ${u}   <- open this on your phone`);
  console.log(`  WiFi      : ${config.tv.host ? `${config.tv.host} (method: ${config.tv.method})` : 'not configured yet - use Discover in the UI'}`);
  console.log(`  Infrared  : ${config.ir.driver ? `${config.ir.driver} @ ${config.ir.host || 'local'}` : 'no blaster configured (Flipper .ir file in ir/flipper/)'}`);
  console.log(`  Transport : ${config.transport}\n`);

  const shutdown = () => {
    bridge.close().then(() => process.exit(0));
    setTimeout(() => process.exit(0), 1000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
