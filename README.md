# JVC · Bush · Vestel — UK Smart TV & Freeview Play remote (WiFi + Infrared)

A complete remote for the **"UK Smart TV & Freeview Play (JVC / Bush / Vestel · 47 keys RC5)"** family of TVs
— every Vestel-platform set sold in the UK as JVC, Bush, Toshiba, Hitachi, Polaroid, Finlux, Digihome, Luxor,
Techwood, Celcus, Logik, Sharp (UK), etc.

It works over **both** paths and switches between them automatically:

| Path | How | Range | Powers TV on from standby? |
|---|---|---|---|
| **WiFi** | Vestel *Smart Center* / DIAL virtual-remote protocol on the TV itself (no extra hardware) | whole house | only if the TV's *Network standby / Wake-on-WLAN* is on |
| **Infrared** | RC5 @ 36 kHz, address `0x01` — via a Flipper Zero, an ESP8266/ESP32 blaster (firmware included), any Tasmota-IR device, or LIRC | line of sight | always |

Everything derives from one file, [`remote-map.json`](remote-map.json) — 47 keys, each with its RC5 command and
its WiFi key code — so IR and WiFi can never disagree.

```
┌─────────────┐  HTTP   ┌────────────────────┐  WiFi: POST /apps/SmartCenter  <key code="1012"/>   ┌──────┐
│ phone / PC  │ ──────▶ │  bridge (Node.js)  │ ───────────────────────────────────────────────────▶ │  TV  │
│  web remote │         │  server.js :8765   │  IR:  ESP/Tasmota/LIRC blaster → RC5 0x01/0x0C ▶▶▶  │      │
└─────────────┘         └────────────────────┘                                                     └──────┘
```

## Quick start — it sets itself up

Run it on anything on your home network that stays on (a Raspberry Pi, NAS, old laptop, your PC, or even an
Android phone in Termux). Pick one:

| Where | Command |
|---|---|
| **Linux / Raspberry Pi / macOS** — installs as a service that starts on boot | `curl -fsSL https://raw.githubusercontent.com/DLinacre/JVC/main/install.sh \| bash` |
| **Any machine with Node 18+** — download & run in one go | `npx github:DLinacre/JVC` |
| **Windows** | download the ZIP from GitHub, unzip, double-click **`start.cmd`** |
| **Docker** | `docker build -t jvc-remote . && docker run -d --restart unless-stopped --network host -v jvc-remote:/app/data jvc-remote` |
| **Android (Termux)** | `pkg install nodejs git && termux-wake-lock && npx github:DLinacre/JVC` |
| From a clone | `npm start` |

Then open **`http://<that machine>:8765`** on your phone (the terminal prints the exact address, and on a desktop
it opens the browser for you). From there everything is automatic:

1. **The TV is found by itself.** With the TV switched on, the bridge runs SSDP/DIAL discovery on start, picks
   the Vestel-family TV it finds, saves it, and the status pill turns green — no IP typing, no settings sheet.
   If two TVs answer it asks which one; if none answer yet it keeps looking every 30 s.
2. **It follows the TV.** If the router later gives the TV a new IP, the bridge notices it is unreachable,
   re-discovers it by its UPnP identity and switches over.
3. **IR blaster auto-detected.** An ESP blaster flashed with the included firmware announces itself as
   `jvc-ir.local` and is picked up automatically (Tasmota at `tasmota-ir.local` too).
4. **One tap to install as an app.** On Android/Chrome/Edge the page shows an **Install** bar (iPhone: Share → *Add to
   Home Screen*). It opens full-screen from your home screen, works offline for the UI, and reconnects on its own.

Prefer manual control? Untick *Automatic setup* in ⚙ Settings or start with `AUTO_SETUP=0`.

### Just want the IR codes?

* **Flipper Zero:** copy [`ir/flipper/JVC_Bush_Vestel_UK_FreeviewPlay.ir`](ir/flipper/JVC_Bush_Vestel_UK_FreeviewPlay.ir) to `SD:/infrared/`.
* **LIRC:** [`ir/lirc/vestel_rc5.lircd.conf`](ir/lirc/vestel_rc5.lircd.conf) → `irsend SEND_ONCE vestel_rc5 KEY_POWER`.
* **Tasmota / Broadlink / Harmony / Global Caché:** [`ir/codes.csv`](ir/codes.csv) has the Tasmota `IRsend` command and Pronto HEX for every key.
* **Android phone with an IR blaster** (the app in your screenshot): protocol `RC5`, address `0x01`, 36 kHz, commands from the [key table](docs/key-table.md).

## WiFi setup

1. TV must be **on** (not standby) and on the same network the first time.
2. In the remote: **⚙ → Discover**. The bridge sends an SSDP search for `urn:dial-multiscreen-org:service:dial:1`,
   reads the TV's `dd.xml` and learns its *Application-URL* (normally `http://<tv>:56789/apps/`). Pick the TV.
3. Leave **Protocol** on *Auto-detect*. The bridge tries, in order, and then remembers what worked:
   * `POST /apps/SmartCenter` — 2018+ sets
   * `POST /apps/vr/remote` — ~2015–2018 sets
   * raw `1012\n` to **TCP 4660** — older Vestel/Toshiba sets
4. Tap **Test WiFi (Mute ×2)** — the TV should mute and un-mute.

If Discover finds nothing, type the IP from the TV's *Settings → Network → Network status* and Save.
Some older firmwares put the DIAL server on **56791**; change *DIAL port* if `Test WiFi` fails.

**Power-on over WiFi** only works if the TV keeps its network up in standby:
*Settings → System → More → Network standby mode = On* (naming varies). If you also enter the TV's MAC,
the bridge sends a Wake-on-LAN packet (`POST /api/wake`). Otherwise just use IR for power — in **Auto**
mode the bridge does this by itself: WiFi first, IR fallback when the TV doesn't answer.

## Infrared setup

Pick one of these for the bridge (or use the Flipper file standalone):

### ESP8266 / ESP32 blaster (≈ £3) — `firmware/esp-ir-blaster/`
* Wire a 940 nm IR LED through an NPN transistor (2N2222 / S8050) on **GPIO4** (D2 on NodeMCU / D1 mini), 33–100 Ω series resistor.
* Arduino IDE: install **IRremoteESP8266** (Library Manager), set `WIFI_SSID` / `WIFI_PASS` in the sketch, upload.
* It appears as `http://jvc-ir.local/`. In the remote: *Blaster type = ESP8266/ESP32*, host `jvc-ir.local`, **Test IR**.
* API: `GET /ir?address=1&command=12&toggle=0&repeat=0`, `GET /key?code=1012`, `GET /raw?f=36000&d=889,889,…`

### Tasmota-IR (e.g. any "Tasmota IR blaster" / Sonoff RF-IR flashed with `tasmota-ir.bin`)
*Blaster type = Tasmota*, host = its IP. The bridge sends `IRsend {"Protocol":"RC5","Bits":12,"Data":N}` and tracks the toggle bit.

### LIRC (Raspberry Pi with an IR LED on the GPIO)
`sudo cp ir/lirc/vestel_rc5.lircd.conf /etc/lirc/lircd.conf.d/ && sudo systemctl restart lircd`, then *Blaster type = LIRC*.

### Flipper Zero
`ir/flipper/JVC_Bush_Vestel_UK_FreeviewPlay.ir` (parsed RC5 — Flipper handles the toggle bit) and a `_raw.ir`
variant with explicit timings for devices that only replay raw captures.

## The remote

* Phone-shaped layout: Power / Source / TV / Mute, digits with Text + Subtitles, VOL and P rockers, D-pad + OK,
  Back / Guide / Info / Exit, Quick Menu / Home / Language / Aspect, colour keys, transport controls incl. Record,
  app keys (Netflix, YouTube, Freeview Play, Internet, Media Browser) and a *More keys* drawer.
* **Hold** VOL / P / arrows / ◀◀ ▶▶ to auto-repeat (correct RC5 toggle handling: the bit flips per press, stays constant while held).
* **Auto / WiFi / Infrared** switch at the top; status pills show whether the TV and blaster are reachable.
* Keyboard on desktop: arrows, Enter = OK, Backspace = Back, Esc = Exit, `+`/`-` volume, PgUp/PgDn programme,
  `m` mute, `i` info, `g` guide, `h` home, digits, `n` Netflix, `y` YouTube, `f` Freeview Play.
* Haptic feedback on phones; installable PWA with offline shell.

## HTTP API (for Home Assistant, scripts, Stream Deck…)

```bash
curl -X POST localhost:8765/api/key -H 'content-type: application/json' -d '{"key":"power"}'
curl -X POST localhost:8765/api/key -d '{"key":"vol_up","repeat":true,"transport":"ir"}'   # held key, force IR
curl -X POST localhost:8765/api/key -d '{"code":1053}'      # raw Vestel key code (OK)
curl -X POST localhost:8765/api/key -d '{"rc5":12}'         # raw RC5 command (Power)
curl -X POST localhost:8765/api/app -d '{"name":"Netflix"}' # DIAL launch
curl -X POST localhost:8765/api/discover
curl localhost:8765/api/status ; curl localhost:8765/api/keys ; curl localhost:8765/api/tv/info
```

Configuration is `config.json` (created by the UI, git-ignored) or environment variables:
`PORT`, `TV_HOST`, `TV_DIAL_PORT`, `TV_METHOD`, `TV_MAC`, `IR_DRIVER` (`esp|tasmota|lirc`), `IR_HOST`, `TRANSPORT` (`auto|wifi|ir`), `AUTO_SETUP` (`1|0`), `NO_OPEN=1` (don't open a browser).
`POST /api/autosetup/run` forces a discovery pass; `/api/status` includes the auto-setup state.

## How the codes were verified

* **IR:** the 47 commands match, one-for-one, the Flipper-IRDB capture of a Vestel UK Freeview Play set
  (`TVs/Bush/BUSH_TV_DLED32287HDCNTDFVP.ir`, RC5 address `0x01`); Power/Mute/Vol/Ch/arrows/OK/Back/Menu were also
  cross-checked against `JVC_4KTV.ir` and `Bush43QT24SB.ir`. The capture's one `No_Function` key (`0x33`) is Record.
* **WiFi:** three independent Vestel Smart Center implementations (pyvesteltv, VestelSmartTVRemoteController,
  node-red-contrib-vestel-tv) publish the same key-code table, and every entry equals **1000 + the RC5 command**
  of the same button (1012 Power = 0x0C, 1053 OK = 0x35, 1047 Guide = 0x2F, …). That rule is pinned by
  `test/map.test.js` against the published table, so the map can't silently drift.
* Where a vendor table publishes a second code for the same function it is kept as `wifiAlt`
  (Text 1255, Netflix 1064, YouTube 1062) and accepted by the API.

The full table is in [`docs/key-table.md`](docs/key-table.md).

## Project layout

```
remote-map.json         single source of truth: 47 keys (+6 extras), RC5 cmd, WiFi code, names
server.js               start the bridge          lib/server.js   HTTP API + static UI
lib/rc5.js              RC5 encoder: bits, timings, Pronto, LIRC, IRremoteESP8266/Tasmota, toggle tracker
lib/vestel.js           WiFi: SSDP/DIAL discovery, SmartCenter / vr/remote / TCP 4660, WoL
lib/ir.js               IR drivers: esp, tasmota, lirc
lib/autosetup.js        zero-touch: find the TV / blaster, follow IP changes
install.sh / start.cmd  one-line installer (systemd / launchd service) and Windows launcher
public/                 the PWA remote (vanilla JS, no build step)
firmware/esp-ir-blaster ESP8266/ESP32 Arduino sketch
ir/                     generated: Flipper .ir, LIRC conf, codes.csv / codes.json   (npm run build:ir)
test/                   node --test suite with a fake TV and fake blasters
```

## Troubleshooting

| Symptom | Fix |
|---|---|
| "Finding your TV…" never finishes | TV must be fully on (not standby) the first time; phone/bridge on the same WiFi as the TV (not a guest network); some routers block multicast — open ⚙ and type the IP once, it's remembered |
| `Test WiFi` fails but TV is on | try DIAL port 56791 / Protocol *vr* or *TCP 4660*; check the TV didn't get a new IP |
| WiFi works, Power doesn't wake it | enable *Network standby* on the TV, or let Auto mode use IR; add MAC for WoL |
| IR does nothing | LED must face the TV's IR window (bottom bezel); carrier must be **36 kHz** (RC5), not the 38 kHz most NEC blasters default to |
| Two quick presses of the same key register once | the toggle bit isn't flipping — use the bridge (it tracks it) rather than replaying raw frames |
| YouTube/Netflix key does nothing | some firmwares want 1062/1064 — send `{"code":1064}` or launch via `POST /api/app` |

## Security note

The bridge has no authentication: anyone on your LAN can press keys. Don't expose port 8765 to the internet.
(Vestel TVs also have an undocumented root shell on TCP 1986 — this project deliberately never touches it.)

## Licence

MIT
