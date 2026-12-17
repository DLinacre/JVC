package uk.jvcremote.app;

import android.content.Context;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/** remote-map.json as the bridge exposes it on /api/keys (see lib/map.js). */
public final class RemoteMap {
  public final String name;
  public final String description;
  public final int address;
  public final JSONObject irInfo;
  public final JSONObject wifiInfo;
  public final List<JSONObject> keys = new ArrayList<>();
  private final Map<String, JSONObject> byId = new HashMap<>();
  private final Map<Integer, JSONObject> byRc5 = new HashMap<>();
  private final Map<Integer, JSONObject> byWifi = new HashMap<>();

  public static RemoteMap load(Context ctx) throws IOException, JSONException {
    try (InputStream in = ctx.getAssets().open("remote-map.json")) {
      ByteArrayOutputStream buf = new ByteArrayOutputStream();
      byte[] b = new byte[8192];
      int n;
      while ((n = in.read(b)) > 0) buf.write(b, 0, n);
      return new RemoteMap(new JSONObject(buf.toString(StandardCharsets.UTF_8.name())));
    }
  }

  RemoteMap(JSONObject raw) throws JSONException {
    name = raw.optString("name", "TV remote");
    description = raw.optString("description", "");
    irInfo = raw.optJSONObject("ir") != null ? raw.getJSONObject("ir") : new JSONObject();
    wifiInfo = raw.optJSONObject("wifi") != null ? raw.getJSONObject("wifi") : new JSONObject();
    address = irInfo.optInt("address", 1);
    addAll(raw.optJSONArray("keys"), false);
    addAll(raw.optJSONArray("extraKeys"), true);
  }

  private void addAll(JSONArray arr, boolean extra) throws JSONException {
    if (arr == null) return;
    for (int i = 0; i < arr.length(); i++) {
      JSONObject k = arr.getJSONObject(i);
      JSONObject n = new JSONObject();
      String id = k.getString("id");
      int rc5 = k.getInt("rc5");
      n.put("id", id);
      n.put("name", k.optString("name", id));
      n.put("group", k.optString("group", ""));
      n.put("rc5", rc5);
      int wifi = k.has("wifi") ? k.getInt("wifi") : 1000 + rc5;
      n.put("wifi", wifi);
      JSONArray alt = k.optJSONArray("wifiAlt");
      n.put("wifiAlt", alt != null ? alt : new JSONArray());
      n.put("flipper", k.optString("flipper", n.getString("name")));
      n.put("lirc", k.optString("lirc", "KEY_" + id.toUpperCase()));
      n.put("repeatable", k.optBoolean("repeatable", false));
      n.put("extra", extra);
      n.put("note", k.has("note") ? k.get("note") : JSONObject.NULL);
      keys.add(n);
      byId.put(id, n);
      byRc5.put(rc5, n);
      if (!byWifi.containsKey(wifi)) byWifi.put(wifi, n);
      if (alt != null) for (int j = 0; j < alt.length(); j++) if (!byWifi.containsKey(alt.getInt(j))) byWifi.put(alt.getInt(j), n);
    }
  }

  public JSONObject get(String id) { return byId.get(id); }
  public JSONObject byRc5(int cmd) { return byRc5.get(cmd); }
  public JSONObject byWifi(int code) { return byWifi.get(code); }

  public JSONObject toJSON() throws JSONException {
    JSONObject o = new JSONObject();
    o.put("name", name);
    o.put("description", description);
    o.put("ir", irInfo);
    o.put("wifi", wifiInfo);
    o.put("keys", new JSONArray(keys));
    return o;
  }
}
