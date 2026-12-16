#!/usr/bin/env node
'use strict';
/**
 * Build a single-file executable (no Node.js needed on the target machine) using Node's
 * Single Executable Application support:
 *
 *   1. esbuild bundles server.js + lib/ into one CommonJS file
 *   2. public/* and remote-map.json are embedded as SEA assets
 *   3. the blob is injected into a copy of the running Node binary with postject
 *
 *   npm run build:exe            -> dist/JVC-Remote-<os>-<arch>[.exe]
 *   npm run build:exe -- --name JVC-Remote-Windows.exe
 *
 * Needs devDependencies (npm install) and Node >= 20.12 / 22. Cross-compiling is not possible:
 * run it on each OS (see .github/workflows/release.yml, which does exactly that).
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const BUILD = path.join(ROOT, 'build', 'sea');
const DIST = path.join(ROOT, 'dist');

function walk(dir, base = dir, out = {}) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, base, out);
    else out[path.relative(ROOT, full).split(path.sep).join('/')] = full;
  }
  return out;
}

function defaultName() {
  const os = { win32: 'Windows', darwin: 'macOS', linux: 'Linux' }[process.platform] || process.platform;
  const arch = { x64: 'x64', arm64: 'arm64' }[process.arch] || process.arch;
  return `JVC-Remote-${os}-${arch}${process.platform === 'win32' ? '.exe' : ''}`;
}

async function main() {
  const args = process.argv.slice(2);
  const nameIdx = args.indexOf('--name');
  const outName = nameIdx >= 0 ? args[nameIdx + 1] : defaultName();

  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 20 || (major === 20 && minor < 12)) throw new Error('Node 20.12+ or 22+ is required to build the executable');

  let esbuild;
  let postject;
  try {
    esbuild = require('esbuild');
    postject = require('postject');
  } catch {
    throw new Error('Build tools missing - run: npm install');
  }

  fs.rmSync(BUILD, { recursive: true, force: true });
  fs.mkdirSync(BUILD, { recursive: true });
  fs.mkdirSync(DIST, { recursive: true });

  // 1. bundle
  const bundle = path.join(BUILD, 'app.js');
  await esbuild.build({
    entryPoints: [path.join(ROOT, 'server.js')],
    outfile: bundle,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: `node${major}`,
    minify: false,
    sourcemap: false,
    logLevel: 'warning',
    define: { 'process.env.JVC_BUILD': JSON.stringify(new Date().toISOString()) },
  });

  // 2. assets
  const assets = { 'remote-map.json': path.join(ROOT, 'remote-map.json'), ...walk(path.join(ROOT, 'public')) };
  const seaConfig = {
    main: bundle,
    output: path.join(BUILD, 'app.blob'),
    disableExperimentalSEAWarning: true,
    useSnapshot: false,
    useCodeCache: false,
    assets,
  };
  const seaConfigPath = path.join(BUILD, 'sea-config.json');
  fs.writeFileSync(seaConfigPath, JSON.stringify(seaConfig, null, 2));
  execFileSync(process.execPath, ['--experimental-sea-config', seaConfigPath], { stdio: 'inherit' });

  // 3. copy node + inject
  const outFile = path.join(DIST, outName);
  fs.copyFileSync(process.execPath, outFile);
  fs.chmodSync(outFile, 0o755);
  if (process.platform === 'darwin') execFileSync('codesign', ['--remove-signature', outFile], { stdio: 'inherit' });
  const blob = fs.readFileSync(seaConfig.output);
  await postject.inject(outFile, 'NODE_SEA_BLOB', blob, {
    sentinelFuse: 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
    ...(process.platform === 'darwin' ? { machoSegmentName: 'NODE_SEA' } : {}),
  });
  if (process.platform === 'darwin') execFileSync('codesign', ['--sign', '-', outFile], { stdio: 'inherit' });

  const mb = (fs.statSync(outFile).size / 1024 / 1024).toFixed(1);
  console.log(`\nBuilt ${path.relative(ROOT, outFile)} (${mb} MB, ${Object.keys(assets).length} embedded files)`);
  return outFile;
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
module.exports = { main };
