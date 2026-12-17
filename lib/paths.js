'use strict';
/**
 * Where things live. When packaged as a single executable (or run via npx from a cache) the program
 * folder isn't a sensible place for settings, so config.json goes to the per-user data directory:
 *   Windows  %APPDATA%\JVC Remote\config.json
 *   macOS    ~/Library/Application Support/JVC Remote/config.json
 *   Linux    $XDG_CONFIG_HOME/jvc-remote/config.json  (default ~/.config/jvc-remote/config.json)
 * A config.json next to the source (developer checkout) or JVC_CONFIG=<path> takes precedence.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

let seaModule = null;
try {
  const sea = require('node:sea');
  if (sea.isSea()) seaModule = sea;
} catch {
  /* not a single executable / old Node */
}

const isSea = () => Boolean(seaModule);
const ROOT = path.join(__dirname, '..');

function userDataDir(platform = process.platform, env = process.env) {
  if (platform === 'win32') return path.join(env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'JVC Remote');
  if (platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'JVC Remote');
  return path.join(env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'jvc-remote');
}

function configPath(env = process.env) {
  if (env.JVC_CONFIG) return env.JVC_CONFIG;
  const local = path.join(ROOT, 'config.json');
  if (!isSea() && fs.existsSync(local)) return local;
  return path.join(userDataDir(process.platform, env), 'config.json');
}

module.exports = { ROOT, isSea, seaModule: () => seaModule, userDataDir, configPath };
