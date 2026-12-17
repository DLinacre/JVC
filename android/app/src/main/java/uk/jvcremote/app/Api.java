package uk.jvcremote.app;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.TimeZone;
import java.util.regex.Pattern;

/**
 * The same HTTP API the Node bridge serves (lib/server.js), implemented in-process so the unchanged
 * web remote (public/app.js) works inside the app: GET/PUT /api/config, /api/status, POST /api/key ...
 *
 * WiFi goes straight from the phone to the TV; infrared uses the phone's own blaster.
 */
public final class Api {
  public static final class Response {
    public final int status;
    public final String body;
    Response(int status, String body) { this.status = status; this.body = body; }
  }

  static final class HttpError extends Exception {
    final int status;
    HttpError(int status, String message) { super(message); this.status = status; }
  }

  private static final Pattern VESTEL_BRANDS = Pattern.compile(
      "vestel|jvc|bush|toshiba|hitachi|polaroid|finlux|digihome|luxor|techwood|celcus|logik|sharp|telefunken|regal|seg|orion|medion|nabo|hyundai|salora|edenwood|continental|electriq|ferguson|alba|goodmans",
      Pattern.CASE_INSENSITIVE);

  private final SharedPreferences prefs;
  final RemoteMap map;
  final IrSender ir;
  private JSONObject cfg;
  private VestelTv tv;

  // auto-setup state, mirrors lib/autosetup.js toJSON()
  private String autoTv = "idle";
  private JSONArray autoCandidates = new JSONArray();
  private String autoLastRun = null;
  private String autoMessage = "";
  private Thread autoThread;
  private volatile boolean closed = false;

  public Api(Context ctx) throws IOException, JSONException {
    prefs = ctx.getSharedPreferences("jvc-remote", Context.MODE_PRIVATE);
    map = RemoteMap.load(ctx);
    ir = new IrSender(ctx);
    cfg = defaults();
    String saved = prefs.getString("config", null);
    if (saved != null) {
      try { cfg = deepMerge(cfg, new JSONObject(saved)); } catch (JSONException ignored) { }
    }
    tv = buildTv(cfg.getJSONObject("tv"));
  }

  // ---------- config ----------

  static JSONObject defaults() throws JSONException {
    JSONObject tv = new JSONObject();
    tv.put("host", ""); tv.put("dialPort", 56789); tv.put("appUrl", ""); tv.put("method", "auto");
    tv.put("mac", ""); tv.put("name", ""); tv.put("udn", "");
    JSONObject irc = new JSONObject();
    irc.put("driver", "phone"); irc.put("host", ""); irc.put("lircRemote", "vestel_rc5");
    JSONObject c = new JSONObject();
    c.put("transport", "auto");
    c.put("tv", tv);
    c.put("autoSetup", true);
    c.put("ir", irc);
    return c;
  }

  static JSONObject deepMerge(JSONObject base, JSONObject extra) throws JSONException {
    JSONObject out = new JSONObject(base.toString());
    Iterator<String> it = extra.keys();
    while (it.hasNext()) {
      String k = it.next();
      Object v = extra.get(k);
      if (v instanceof JSONObject && out.optJSONObject(k) != null) out.put(k, deepMerge(out.getJSONObject(k), (JSONObject) v));
      else out.put(k, v);
    }
    return out;
  }

  private VestelTv buildTv(JSONObject t) {
    String host = t.optString("host", "");
    String appUrl = t.optString("appUrl", "");
    if (host.isEmpty() && appUrl.isEmpty()) return null;
    if (host.isEmpty()) {
      try { host = new java.net.URL(appUrl).getHost(); } catch (Exception e) { return null; }
    }
    return new VestelTv(host, t.optInt("dialPort", 56789), appUrl, t.optString("method", "auto"), t.optString("mac", ""), 2500);
  }

  private synchronized void applyConfig(JSONObject next) throws HttpError, JSONException {
    JSONObject merged = deepMerge(cfg, next);
    String transport = merged.optString("transport", "auto");
    if (!transport.equals("auto") && !transport.equals("wifi") && !transport.equals("ir")) throw new HttpError(400, "transport must be auto|wifi|ir");
    JSONObject t = merged.getJSONObject("tv");
    String method = t.optString("method", "auto");
    if (!method.equals("auto") && !method.equals("smartcenter") && !method.equals("vr") && !method.equals("tcp4660")) throw new HttpError(400, "tv.method must be auto|smartcenter|vr|tcp4660");
    int port = t.optInt("dialPort", 56789);
    if (port < 1 || port > 65535) throw new HttpError(400, "tv.dialPort must be 1..65535");
    String host = t.optString("host", "").trim();
    if (!host.isEmpty() && !host.matches("^[A-Za-z0-9.\\-]+$")) throw new HttpError(400, "tv.host must be an IP address or hostname");
    t.put("host", host);
    // The phone's blaster is the only IR option in the app.
    merged.getJSONObject("ir").put("driver", "phone");
    merged.getJSONObject("ir").put("host", "");
    cfg = merged;
    tv = buildTv(t);
    prefs.edit().putString("config", cfg.toString()).apply();
  }

  private JSONObject configJson() throws JSONException {
    JSONObject o = new JSONObject();
    o.put("transport", cfg.optString("transport", "auto"));
    o.put("tv", cfg.getJSONObject("tv"));
    o.put("ir", cfg.getJSONObject("ir"));
    o.put("autoSetup", cfg.optBoolean("autoSetup", true));
    return o;
  }

  // ---------- keys ----------

  private static final class Target {
    JSONObject key; Integer rc5; int wifi;
  }

  private Target resolve(JSONObject body) throws HttpError {
    Target t = new Target();
    if (body.has("key") && !body.isNull("key")) {
      String id = body.optString("key");
      JSONObject k = map.get(id);
      if (k == null) throw new HttpError(404, "Unknown key \"" + id + "\"");
      t.key = k; t.rc5 = k.optInt("rc5"); t.wifi = k.optInt("wifi");
      return t;
    }
    if (body.has("rc5")) {
      int rc5 = body.optInt("rc5", -1);
      if (rc5 < 0 || rc5 > 63) throw new HttpError(400, "rc5 must be 0..63");
      JSONObject k = map.byRc5(rc5);
      t.key = k; t.rc5 = rc5; t.wifi = k != null ? k.optInt("wifi") : 1000 + rc5;
      return t;
    }
    if (body.has("code")) {
      int code = body.optInt("code", -1);
      if (code < 1000 || code > 1999) throw new HttpError(400, "code must be a Vestel key code 1000..1999");
      JSONObject k = map.byWifi(code);
      t.key = k; t.wifi = code;
      t.rc5 = k != null ? Integer.valueOf(k.optInt("rc5")) : (code - 1000 <= 63 ? Integer.valueOf(code - 1000) : null);
      return t;
    }
    throw new HttpError(400, "Provide one of: key, rc5, code");
  }

  private JSONObject viaWifi(Target t) throws HttpError, JSONException {
    VestelTv cur = tv;
    if (cur == null) throw new HttpError(409, "WiFi is not configured: the TV has not been found yet");
    try {
      JSONObject r = cur.sendKey(t.wifi);
      r.put("transport", "wifi");
      return r;
    } catch (IOException e) {
      throw new HttpError(502, e.getMessage());
    }
  }

  private JSONObject viaIr(Target t, boolean repeat) throws HttpError, JSONException {
    if (!ir.available()) throw new HttpError(409, "This phone has no infrared blaster - use WiFi");
    if (t.rc5 == null) throw new HttpError(400, "Code " + t.wifi + " has no RC5 equivalent, so it cannot be sent over infrared");
    int toggle;
    try {
      toggle = ir.send(map.address, t.rc5, repeat);
    } catch (RuntimeException e) {
      throw new HttpError(502, "Infrared send failed: " + e.getMessage());
    }
    JSONObject r = new JSONObject();
    r.put("transport", "ir");
    r.put("driver", "phone");
    r.put("rc5", t.rc5.intValue());
    r.put("toggle", toggle);
    return r;
  }

  private JSONObject sendKey(JSONObject body) throws HttpError, JSONException {
    Target t = resolve(body);
    boolean repeat = body.optBoolean("repeat", false);
    String transport = body.has("transport") && !body.isNull("transport") ? body.optString("transport") : cfg.optString("transport", "auto");
    if (!transport.equals("auto") && !transport.equals("wifi") && !transport.equals("ir")) throw new HttpError(400, "transport must be auto|wifi|ir");
    long started = System.currentTimeMillis();
    JSONObject r;
    if (transport.equals("wifi")) r = viaWifi(t);
    else if (transport.equals("ir")) r = viaIr(t, repeat);
    else if (tv != null && ir.available()) {
      try {
        r = viaWifi(t);
      } catch (HttpError e) {
        r = viaIr(t, repeat);
        r.put("fallbackFrom", "wifi");
        r.put("wifiError", e.getMessage());
      }
    } else if (tv != null) r = viaWifi(t);
    else if (ir.available()) r = viaIr(t, repeat);
    else throw new HttpError(409, "Nothing is configured yet: switch the TV on so it can be found, or enter its IP address under Advanced");
    r.put("ok", true);
    r.put("key", t.key != null ? t.key.optString("id") : JSONObject.NULL);
    r.put("name", t.key != null ? t.key.optString("name") : JSONObject.NULL);
    r.put("repeat", repeat);
    r.put("ms", System.currentTimeMillis() - started);
    return r;
  }

  // ---------- status / auto-setup ----------

  private JSONObject autoJson() throws JSONException {
    JSONObject a = new JSONObject();
    a.put("tv", cfg.optBoolean("autoSetup", true) ? autoTv : "off");
    a.put("ir", ir.available() ? "configured" : "not-found");
    a.put("candidates", autoCandidates);
    a.put("lastRun", autoLastRun != null ? autoLastRun : JSONObject.NULL);
    a.put("message", autoMessage);
    return a;
  }

  private JSONObject status() throws JSONException {
    VestelTv cur = tv;
    boolean reach = cur != null && cur.reachable();
    JSONObject wifi = new JSONObject();
    wifi.put("configured", cur != null);
    wifi.put("host", cur != null ? cur.host : JSONObject.NULL);
    wifi.put("appUrl", cur != null ? cur.appUrl : JSONObject.NULL);
    wifi.put("method", cur != null && cur.workingMethod != null ? cur.workingMethod : cfg.getJSONObject("tv").optString("method", "auto"));
    wifi.put("reachable", reach);
    String name = cfg.getJSONObject("tv").optString("name", "");
    wifi.put("name", name.isEmpty() ? JSONObject.NULL : name);
    JSONObject irs = new JSONObject();
    irs.put("configured", ir.available());
    irs.put("driver", ir.available() ? "phone" : JSONObject.NULL);
    irs.put("host", JSONObject.NULL);
    irs.put("reachable", ir.available());
    JSONObject s = new JSONObject();
    s.put("transport", cfg.optString("transport", "auto"));
    s.put("wifi", wifi);
    s.put("ir", irs);
    s.put("autoSetup", autoJson());
    return s;
  }

  static boolean isVestelLike(JSONObject d) {
    String blob = d.optString("manufacturer", "") + " " + d.optString("friendlyName", "") + " " + d.optString("modelName", "");
    return VESTEL_BRANDS.matcher(blob).find() || d.optString("modelName", "").matches("(?i)^MB\\d{2,3}.*");
  }

  private static String now() {
    SimpleDateFormat f = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US);
    f.setTimeZone(TimeZone.getTimeZone("UTC"));
    return f.format(new Date());
  }

  private void adopt(JSONObject d, String how) throws JSONException, HttpError {
    JSONObject t = new JSONObject();
    String name = d.optString("friendlyName", "");
    if (name.isEmpty() || "null".equals(name)) name = d.optString("modelName", "");
    if (name.isEmpty() || "null".equals(name)) name = "TV";
    t.put("host", d.optString("host"));
    t.put("appUrl", d.isNull("appUrl") ? "" : d.optString("appUrl"));
    t.put("name", name);
    t.put("udn", d.isNull("udn") ? "" : d.optString("udn"));
    try {
      String p = new java.net.URL(t.getString("appUrl")).getPort() > 0 ? String.valueOf(new java.net.URL(t.getString("appUrl")).getPort()) : "56789";
      t.put("dialPort", Integer.parseInt(p));
    } catch (Exception ignored) { }
    JSONObject next = new JSONObject();
    next.put("tv", t);
    applyConfig(next);
    autoTv = "configured";
    autoCandidates = new JSONArray();
    autoMessage = "moved".equals(how) ? name + " changed IP - now using " + d.optString("host") : "Found " + name + " at " + d.optString("host");
  }

  /** One discovery pass (blocking, ~3 s). Mirrors AutoSetup.findTv / followTv. */
  public synchronized JSONObject runAutoSetup() throws JSONException {
    autoLastRun = now();
    if (!cfg.optBoolean("autoSetup", true)) return autoJson();
    String knownUdn = cfg.getJSONObject("tv").optString("udn", "");
    boolean configured = tv != null;
    if (!configured) autoTv = "searching";
    List<JSONObject> devices = Ssdp.discover(3000);
    try {
      if (configured) {
        // Follow the TV by its UPnP identity if the router handed it a new address.
        if (!knownUdn.isEmpty()) {
          for (JSONObject d : devices) {
            if (knownUdn.equals(d.optString("udn")) && !d.isNull("appUrl") && !d.optString("host").equals(tv.host)) {
              adopt(d, "moved");
              return autoJson();
            }
          }
        }
        autoTv = "configured";
        return autoJson();
      }
      JSONArray usable = new JSONArray();
      JSONArray vestel = new JSONArray();
      for (JSONObject d : devices) {
        if (d.isNull("appUrl") || d.optString("appUrl").isEmpty() || d.optString("host").isEmpty()) continue;
        usable.put(d);
        if (isVestelLike(d)) vestel.put(d);
      }
      JSONArray pool = vestel.length() > 0 ? vestel : usable;
      if (pool.length() == 1) {
        adopt(pool.getJSONObject(0), "found");
      } else if (pool.length() > 1) {
        autoTv = "multiple";
        autoCandidates = pool;
        autoMessage = pool.length() + " TVs answered - choose one in settings";
      } else {
        autoTv = "not-found";
        autoCandidates = new JSONArray();
        autoMessage = "No TV answered yet (is it switched on?)";
      }
    } catch (HttpError e) {
      autoTv = "not-found";
      autoMessage = e.getMessage();
    }
    return autoJson();
  }

  /** Background loop: look every 30 s until a TV is found; afterwards re-check every 3 min if it is offline. */
  public void start() {
    if (autoThread != null) return;
    autoThread = new Thread(() -> {
      long lastFollow = 0;
      while (!closed) {
        try {
          if (cfg.optBoolean("autoSetup", true)) {
            if (tv == null) runAutoSetup();
            else if (System.currentTimeMillis() - lastFollow > 180000 && !tv.reachable()) {
              lastFollow = System.currentTimeMillis();
              runAutoSetup();
            }
          }
        } catch (Exception ignored) { }
        try { Thread.sleep(tv == null ? 30000 : 60000); } catch (InterruptedException e) { return; }
      }
    }, "auto-setup");
    autoThread.setDaemon(true);
    autoThread.start();
  }

  public void close() {
    closed = true;
    if (autoThread != null) autoThread.interrupt();
  }

  private static void wake(String mac) throws IOException {
    String hex = mac.replaceAll("[^0-9A-Fa-f]", "");
    if (hex.length() != 12) throw new IOException("MAC address must look like AA:BB:CC:DD:EE:FF");
    byte[] m = new byte[6];
    for (int i = 0; i < 6; i++) m[i] = (byte) Integer.parseInt(hex.substring(i * 2, i * 2 + 2), 16);
    byte[] pkt = new byte[6 + 16 * 6];
    for (int i = 0; i < 6; i++) pkt[i] = (byte) 0xFF;
    for (int i = 0; i < 16; i++) System.arraycopy(m, 0, pkt, 6 + i * 6, 6);
    try (DatagramSocket s = new DatagramSocket()) {
      s.setBroadcast(true);
      s.send(new DatagramPacket(pkt, pkt.length, InetAddress.getByName("255.255.255.255"), 9));
    }
  }

  // ---------- router ----------

  public Response handle(String method, String path, String bodyText) {
    try {
      String p = path;
      int q = p.indexOf('?');
      if (q >= 0) p = p.substring(0, q);
      JSONObject body = new JSONObject();
      if (bodyText != null && !bodyText.trim().isEmpty()) {
        try { body = new JSONObject(bodyText); } catch (JSONException e) { throw new HttpError(400, "Body must be JSON"); }
      }
      return new Response(200, route(method, p, body).toString());
    } catch (HttpError e) {
      return new Response(e.status, errorJson(e.getMessage()));
    } catch (Exception e) {
      return new Response(500, errorJson(e.getClass().getSimpleName() + ": " + e.getMessage()));
    }
  }

  private static String errorJson(String msg) {
    try {
      JSONObject o = new JSONObject();
      o.put("ok", false);
      o.put("error", msg == null ? "error" : msg);
      return o.toString();
    } catch (JSONException e) {
      return "{\"ok\":false,\"error\":\"error\"}";
    }
  }

  private JSONObject route(String method, String p, JSONObject body) throws HttpError, JSONException {
    boolean get = "GET".equalsIgnoreCase(method);
    boolean post = "POST".equalsIgnoreCase(method);
    boolean put = "PUT".equalsIgnoreCase(method);
    if (p.equals("/api/health") && get) return new JSONObject().put("ok", true).put("name", map.name).put("app", "jvc-remote-android");
    if (p.equals("/api/info") && get) return new JSONObject().put("ok", true).put("hostname", "phone").put("port", 0).put("urls", new JSONArray()).put("name", map.name);
    if (p.equals("/api/keys") && get) return map.toJSON();
    if (p.equals("/api/config") && get) return configJson();
    if (p.equals("/api/config") && put) {
      applyConfig(body);
      JSONObject r = configJson();
      r.put("ok", true);
      return r;
    }
    if (p.equals("/api/status") && get) return status();
    if (p.equals("/api/discover") && post) {
      List<JSONObject> devices = Ssdp.discover(3000);
      return new JSONObject().put("ok", true).put("devices", new JSONArray(devices));
    }
    if (p.equals("/api/key") && post) return sendKey(body);
    if (p.equals("/api/app") && post) {
      VestelTv cur = tv;
      if (cur == null) throw new HttpError(409, "WiFi is not configured");
      String name = body.optString("name", "");
      if (!name.matches("^[A-Za-z0-9_.-]{1,40}$")) throw new HttpError(400, "name must be a DIAL app name, e.g. Netflix or YouTube");
      try {
        return cur.launchApp(name).put("ok", true);
      } catch (IOException e) {
        throw new HttpError(502, e.getMessage());
      }
    }
    if (p.equals("/api/autosetup/run") && post) {
      if (!cfg.optBoolean("autoSetup", true)) throw new HttpError(409, "Auto-setup is disabled");
      return new JSONObject().put("ok", true).put("autoSetup", runAutoSetup());
    }
    if (p.equals("/api/wake") && post) {
      String mac = cfg.getJSONObject("tv").optString("mac", "");
      if (mac.isEmpty()) throw new HttpError(409, "Enter the TV's MAC address first");
      try { wake(mac); } catch (IOException e) { throw new HttpError(502, e.getMessage()); }
      return new JSONObject().put("ok", true);
    }
    throw new HttpError(404, "No route " + method + " " + p);
  }
}
