package uk.jvcremote.app;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** SSDP / DIAL discovery of TVs on the local network - port of lib/vestel.js discover()/describe(). */
public final class Ssdp {
  static final String SSDP_ADDR = "239.255.255.250";
  static final int SSDP_PORT = 1900;
  static final String DIAL_ST = "urn:dial-multiscreen-org:service:dial:1";

  private Ssdp() {}

  public static List<JSONObject> discover(int timeoutMs) {
    Map<String, String> locations = new LinkedHashMap<>(); // location -> ip
    String msearch = "M-SEARCH * HTTP/1.1\r\nHOST: " + SSDP_ADDR + ":" + SSDP_PORT + "\r\nMAN: \"ssdp:discover\"\r\nMX: 2\r\nST: " + DIAL_ST + "\r\n\r\n";
    byte[] payload = msearch.getBytes(StandardCharsets.US_ASCII);
    try (DatagramSocket sock = new DatagramSocket()) {
      sock.setBroadcast(true);
      sock.setSoTimeout(300);
      InetAddress group = InetAddress.getByName(SSDP_ADDR);
      sock.send(new DatagramPacket(payload, payload.length, group, SSDP_PORT));
      long deadline = System.currentTimeMillis() + timeoutMs;
      boolean resent = false;
      byte[] buf = new byte[4096];
      while (System.currentTimeMillis() < deadline) {
        if (!resent && System.currentTimeMillis() > deadline - timeoutMs + 300) {
          resent = true;
          try { sock.send(new DatagramPacket(payload, payload.length, group, SSDP_PORT)); } catch (IOException ignored) { }
        }
        DatagramPacket p = new DatagramPacket(buf, buf.length);
        try {
          sock.receive(p);
        } catch (SocketTimeoutException e) {
          continue;
        }
        String text = new String(p.getData(), 0, p.getLength(), StandardCharsets.ISO_8859_1);
        String location = header(text, "location");
        String st = header(text, "st");
        if (location != null && (st == null || st.equalsIgnoreCase(DIAL_ST))) {
          locations.put(location, p.getAddress().getHostAddress());
        }
      }
    } catch (IOException e) {
      /* no network - return what we have (nothing) */
    }

    List<JSONObject> results = new ArrayList<>();
    for (Map.Entry<String, String> e : locations.entrySet()) {
      JSONObject d;
      try {
        d = describe(e.getKey(), 2500);
        if (!d.has("host") || d.optString("host").isEmpty()) d.put("host", e.getValue());
      } catch (Exception ex) {
        d = new JSONObject();
        try {
          d.put("location", e.getKey());
          d.put("host", e.getValue());
          d.put("appUrl", JSONObject.NULL);
        } catch (JSONException ignored) { }
      }
      results.add(d);
    }
    // De-duplicate by host, preferring entries with an Application-URL.
    Map<String, JSONObject> byHost = new LinkedHashMap<>();
    for (JSONObject r : results) {
      String h = r.optString("host");
      JSONObject prev = byHost.get(h);
      boolean hasApp = r.opt("appUrl") != null && !JSONObject.NULL.equals(r.opt("appUrl")) && !r.optString("appUrl").isEmpty();
      boolean prevHas = prev != null && prev.opt("appUrl") != null && !JSONObject.NULL.equals(prev.opt("appUrl")) && !prev.optString("appUrl").isEmpty();
      if (prev == null || (!prevHas && hasApp)) byHost.put(h, r);
    }
    return new ArrayList<>(byHost.values());
  }

  static String header(String response, String name) {
    for (String line : response.split("\r?\n")) {
      int i = line.indexOf(':');
      if (i > 0 && line.substring(0, i).trim().equalsIgnoreCase(name)) return line.substring(i + 1).trim();
    }
    return null;
  }

  /** Fetch a DIAL device description: Application-URL header + friendlyName/manufacturer/modelName/UDN. */
  public static JSONObject describe(String location, int timeoutMs) throws IOException, JSONException {
    URL url = new URL(location);
    HttpURLConnection c = (HttpURLConnection) url.openConnection();
    JSONObject d = new JSONObject();
    try {
      c.setConnectTimeout(timeoutMs);
      c.setReadTimeout(timeoutMs);
      c.setRequestProperty("Connection", "close");
      int status = c.getResponseCode();
      if (status < 200 || status >= 300) throw new IOException("HTTP " + status + " from " + location);
      String appUrl = c.getHeaderField("Application-URL");
      String xml;
      try (InputStream in = c.getInputStream()) {
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        byte[] b = new byte[8192];
        int n;
        while ((n = in.read(b)) > 0 && buf.size() < 262144) buf.write(b, 0, n);
        xml = buf.toString(StandardCharsets.UTF_8.name());
      }
      d.put("location", location);
      d.put("host", url.getHost());
      d.put("appUrl", appUrl != null ? (appUrl.endsWith("/") ? appUrl : appUrl + "/") : JSONObject.NULL);
      d.put("friendlyName", tag(xml, "friendlyName"));
      d.put("manufacturer", tag(xml, "manufacturer"));
      d.put("modelName", tag(xml, "modelName"));
      d.put("modelNumber", tag(xml, "modelNumber"));
      d.put("udn", tag(xml, "UDN"));
      return d;
    } finally {
      c.disconnect();
    }
  }

  static Object tag(String xml, String name) {
    Matcher m = Pattern.compile("<" + name + ">\\s*([^<]*?)\\s*</" + name + ">", Pattern.CASE_INSENSITIVE).matcher(xml);
    if (!m.find()) return JSONObject.NULL;
    return m.group(1).replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&apos;", "'");
  }
}
