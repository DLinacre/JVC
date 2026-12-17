package uk.jvcremote.app;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

/**
 * Talks to a Vestel-platform TV over the LAN - port of lib/vestel.js VestelTV.
 * Methods, tried in order when "auto": POST /apps/SmartCenter, POST /apps/vr/remote, raw TCP 4660.
 */
public final class VestelTv {
  static final String[] METHODS = { "smartcenter", "vr", "tcp4660" };
  static final int TCP_PORT = 4660;

  public final String host;
  public final int dialPort;
  public String appUrl;
  public final String method;
  public String workingMethod;
  public final String mac;
  public final int timeoutMs;

  public VestelTv(String host, int dialPort, String appUrl, String method, String mac, int timeoutMs) {
    this.host = host;
    this.dialPort = dialPort > 0 ? dialPort : 56789;
    this.appUrl = appUrl != null && !appUrl.isEmpty() ? (appUrl.endsWith("/") ? appUrl : appUrl + "/") : "http://" + host + ":" + this.dialPort + "/apps/";
    this.method = method == null || method.isEmpty() ? "auto" : method;
    this.workingMethod = "auto".equals(this.method) ? null : this.method;
    this.mac = mac;
    this.timeoutMs = timeoutMs;
  }

  static String keyXml(int code) {
    return "<?xml version=\"1.0\" ?><remote><key code=\"" + code + "\"/></remote>";
  }

  List<String> candidateMethods() {
    List<String> out = new ArrayList<>();
    if (!"auto".equals(method)) { out.add(method); return out; }
    if (workingMethod != null) out.add(workingMethod);
    for (String m : METHODS) if (!m.equals(workingMethod)) out.add(m);
    return out;
  }

  private String post(String path, int code) throws IOException {
    URL url = new URL(appUrl + path);
    HttpURLConnection c = (HttpURLConnection) url.openConnection();
    try {
      c.setConnectTimeout(timeoutMs);
      c.setReadTimeout(timeoutMs);
      c.setRequestMethod("POST");
      c.setDoOutput(true);
      c.setRequestProperty("Content-Type", "text/plain; charset=ISO-8859-1");
      c.setRequestProperty("Connection", "close");
      byte[] body = keyXml(code).getBytes(StandardCharsets.ISO_8859_1);
      c.setFixedLengthStreamingMode(body.length);
      try (OutputStream os = c.getOutputStream()) { os.write(body); }
      int status = c.getResponseCode();
      if (status < 200 || status >= 300) throw new IOException("HTTP " + status + " from " + url);
      return url.toString();
    } finally {
      c.disconnect();
    }
  }

  private String tcp(int code) throws IOException {
    try (Socket s = new Socket()) {
      s.connect(new InetSocketAddress(host, TCP_PORT), timeoutMs);
      s.setSoTimeout(timeoutMs);
      s.getOutputStream().write((code + "\n").getBytes(StandardCharsets.US_ASCII));
      s.getOutputStream().flush();
    }
    return "tcp://" + host + ":" + TCP_PORT;
  }

  /** @return {method, code, url} */
  public JSONObject sendKey(int code) throws IOException, JSONException {
    List<String> errors = new ArrayList<>();
    for (String m : candidateMethods()) {
      try {
        String url;
        if ("smartcenter".equals(m)) url = post("SmartCenter", code);
        else if ("vr".equals(m)) url = post("vr/remote", code);
        else url = tcp(code);
        workingMethod = m;
        JSONObject r = new JSONObject();
        r.put("method", m);
        r.put("code", code);
        r.put("url", url);
        return r;
      } catch (IOException e) {
        errors.add(m + ": " + e.getMessage());
        if (!"auto".equals(method)) break;
      }
    }
    throw new IOException("TV at " + host + " did not accept key " + code + " (" + String.join("; ", errors) + ")");
  }

  /** DIAL application launch: POST {appUrl}{name}. Vestel answers 201 (or 200) when it knows the app. */
  public JSONObject launchApp(String name) throws IOException, JSONException {
    URL url = new URL(appUrl + URLEncoder.encode(name, "UTF-8"));
    HttpURLConnection c = (HttpURLConnection) url.openConnection();
    try {
      c.setConnectTimeout(timeoutMs);
      c.setReadTimeout(timeoutMs);
      c.setRequestMethod("POST");
      c.setDoOutput(true);
      c.setFixedLengthStreamingMode(0);
      c.getOutputStream().close();
      int status = c.getResponseCode();
      if (status < 200 || status >= 300) throw new IOException("HTTP " + status + " from " + url);
      JSONObject r = new JSONObject();
      r.put("app", name);
      r.put("status", status);
      r.put("url", url.toString());
      return r;
    } finally {
      c.disconnect();
    }
  }

  /** Cheap reachability probe: GET the DIAL base URL, else a TCP connect to 4660. */
  public boolean reachable() {
    try {
      HttpURLConnection c = (HttpURLConnection) new URL(appUrl).openConnection();
      try {
        c.setConnectTimeout(Math.min(timeoutMs, 1500));
        c.setReadTimeout(Math.min(timeoutMs, 1500));
        c.setRequestProperty("Connection", "close");
        return c.getResponseCode() < 500;
      } finally {
        c.disconnect();
      }
    } catch (IOException e) {
      if ("tcp4660".equals(method) || "auto".equals(method)) {
        try (Socket s = new Socket()) {
          s.connect(new InetSocketAddress(host, TCP_PORT), 800);
          return true;
        } catch (IOException ignored) {
          return false;
        }
      }
      return false;
    }
  }
}
