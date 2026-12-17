/*
 * ESP8266 / ESP32 infrared blaster for Vestel-platform TVs (JVC, Bush, Toshiba, Hitachi ...)
 * Sends Philips RC5 @ 36 kHz and exposes a tiny HTTP API used by the bridge (lib/ir.js, driver "esp").
 *
 *   GET /                                   -> JSON info / health
 *   GET /ir?address=1&command=12&toggle=0   -> send one RC5 frame (toggle optional, auto-managed if omitted)
 *       &repeat=1                            -> this is an auto-repeat of a held key (toggle is kept)
 *   GET /key?code=1012                      -> Vestel key code (1000 + RC5 command), address 1
 *   GET /raw?f=36000&d=889,889,1778,...     -> raw mark/space µs list (any protocol)
 *
 * Hardware: IR LED (940 nm) + NPN transistor (e.g. 2N2222 / S8050) on IR_PIN, 33–100 Ω series
 * resistor from 3V3/5V. Point it at the TV's IR window (bottom bezel, usually right of centre).
 *
 * Arduino IDE / arduino-cli:
 *   - Board: "NodeMCU 1.0 (ESP-12E)" / "LOLIN(WEMOS) D1 mini" or any ESP32 dev module
 *   - Library Manager: install "IRremoteESP8266" (by crankyoldgit, 2.8+)
 *   - Fill in WIFI_SSID / WIFI_PASS below, upload, then open http://jvc-ir.local/
 */

#if defined(ESP8266)
  #include <ESP8266WiFi.h>
  #include <ESP8266WebServer.h>
  #include <ESP8266mDNS.h>
  typedef ESP8266WebServer WebServerT;
  const uint16_t IR_PIN = 4;   // D2 on NodeMCU / D1 mini
#elif defined(ESP32)
  #include <WiFi.h>
  #include <WebServer.h>
  #include <ESPmDNS.h>
  typedef WebServer WebServerT;
  const uint16_t IR_PIN = 4;   // GPIO4
#else
  #error "This sketch targets ESP8266 or ESP32"
#endif

#include <IRremoteESP8266.h>
#include <IRsend.h>

// ---------------- configuration ----------------
const char* WIFI_SSID = "YOUR_WIFI_NAME";
const char* WIFI_PASS = "YOUR_WIFI_PASSWORD";
const char* HOSTNAME  = "jvc-ir";            // reachable as http://jvc-ir.local
const uint8_t DEFAULT_ADDRESS = 1;            // RC5 address of Vestel TVs
// ------------------------------------------------

IRsend irsend(IR_PIN);
WebServerT server(80);

// RC5 toggle bit, managed like a real remote: flips on every new press, constant while held.
static bool     g_toggle = false;
static int16_t  g_lastCommand = -1;
static uint32_t g_sent = 0;

static void sendRc5(uint8_t address, uint8_t command, int toggleParam, bool repeat) {
  bool toggle;
  if (toggleParam == 0 || toggleParam == 1) {
    toggle = toggleParam;                       // caller (the bridge) tracks the toggle bit
  } else {
    if (!(repeat && g_lastCommand == command)) g_toggle = !g_toggle;
    toggle = g_toggle;
  }
  g_lastCommand = command;
  // 12 data bits: toggle(1) address(5) command(6). IRremoteESP8266 adds the two start bits.
  uint64_t data = irsend.encodeRC5(address & 0x1F, command & 0x3F, toggle);
  irsend.sendRC5(data, kRC5Bits, repeat ? 1 : 0);
  g_sent++;
}

static void sendJson(int status, const String& body) {
  server.sendHeader("Access-Control-Allow-Origin", "*");
  server.sendHeader("Cache-Control", "no-store");
  server.send(status, "application/json", body);
}

static void handleRoot() {
  String s = "{\"ok\":true,\"device\":\"esp-ir-blaster\",\"protocol\":\"RC5\",\"carrierHz\":36000,\"defaultAddress\":";
  s += DEFAULT_ADDRESS;
  s += ",\"sent\":"; s += g_sent;
  s += ",\"rssi\":"; s += WiFi.RSSI();
  s += ",\"ip\":\""; s += WiFi.localIP().toString(); s += "\"";
  s += ",\"uptimeMs\":"; s += (uint32_t)millis();
  s += "}";
  sendJson(200, s);
}

static void handleIr() {
  if (!server.hasArg("command")) return sendJson(400, "{\"ok\":false,\"error\":\"command is required\"}");
  int command = server.arg("command").toInt();
  int address = server.hasArg("address") ? server.arg("address").toInt() : DEFAULT_ADDRESS;
  int toggle  = server.hasArg("toggle") ? server.arg("toggle").toInt() : -1;
  bool repeat = server.hasArg("repeat") && server.arg("repeat").toInt() == 1;
  if (command < 0 || command > 63 || address < 0 || address > 31)
    return sendJson(400, "{\"ok\":false,\"error\":\"address 0..31, command 0..63\"}");
  sendRc5(address, command, toggle, repeat);
  String s = "{\"ok\":true,\"address\":"; s += address; s += ",\"command\":"; s += command;
  s += ",\"toggle\":"; s += (int)g_toggle; s += ",\"repeat\":"; s += repeat ? "true" : "false"; s += "}";
  sendJson(200, s);
}

static void handleKey() {
  if (!server.hasArg("code")) return sendJson(400, "{\"ok\":false,\"error\":\"code is required (e.g. 1012)\"}");
  int code = server.arg("code").toInt();
  if (code < 1000 || code > 1063) return sendJson(400, "{\"ok\":false,\"error\":\"code must be 1000..1063 (1000 + RC5 command)\"}");
  bool repeat = server.hasArg("repeat") && server.arg("repeat").toInt() == 1;
  sendRc5(DEFAULT_ADDRESS, code - 1000, -1, repeat);
  String s = "{\"ok\":true,\"code\":"; s += code; s += "}";
  sendJson(200, s);
}

static void handleRaw() {
  if (!server.hasArg("d")) return sendJson(400, "{\"ok\":false,\"error\":\"d=comma,separated,microseconds required\"}");
  uint16_t freq = server.hasArg("f") ? server.arg("f").toInt() : 36000;
  String d = server.arg("d");
  static uint16_t buf[256];
  uint16_t n = 0;
  int start = 0;
  while (start < (int)d.length() && n < 256) {
    int comma = d.indexOf(',', start);
    if (comma < 0) comma = d.length();
    buf[n++] = d.substring(start, comma).toInt();
    start = comma + 1;
  }
  if (!n) return sendJson(400, "{\"ok\":false,\"error\":\"no timings\"}");
  irsend.sendRaw(buf, n, freq / 1000);
  g_sent++;
  String s = "{\"ok\":true,\"count\":"; s += n; s += "}";
  sendJson(200, s);
}

static void handleNotFound() {
  sendJson(404, "{\"ok\":false,\"error\":\"use /, /ir, /key or /raw\"}");
}

void setup() {
  Serial.begin(115200);
  irsend.begin();

  WiFi.mode(WIFI_STA);
#if defined(ESP8266)
  WiFi.hostname(HOSTNAME);
#else
  WiFi.setHostname(HOSTNAME);
#endif
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  Serial.printf("\nConnecting to %s", WIFI_SSID);
  while (WiFi.status() != WL_CONNECTED) {
    delay(300);
    Serial.print('.');
  }
  Serial.printf("\nIP: %s\n", WiFi.localIP().toString().c_str());
  if (MDNS.begin(HOSTNAME)) {
    MDNS.addService("http", "tcp", 80);
    Serial.printf("mDNS: http://%s.local/\n", HOSTNAME);
  }

  server.on("/", handleRoot);
  server.on("/ir", handleIr);
  server.on("/key", handleKey);
  server.on("/raw", handleRaw);
  server.onNotFound(handleNotFound);
  server.begin();
}

void loop() {
  server.handleClient();
#if defined(ESP8266)
  MDNS.update();
#endif
  if (WiFi.status() != WL_CONNECTED) {
    static uint32_t lastTry = 0;
    if (millis() - lastTry > 10000) {
      lastTry = millis();
      WiFi.reconnect();
    }
  }
}
