package uk.jvcremote.app;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.util.Log;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.TextView;

import androidx.webkit.WebViewAssetLoader;

import org.json.JSONObject;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Hosts the very same web remote as the PWA / bridge. Instead of fetch('/api/...') the page calls the
 * JVCNative bridge; the reply comes back through window.__nativeReply(id, status, json).
 */
public class MainActivity extends Activity {
  static final String ORIGIN = "https://appassets.androidplatform.net";
  private WebView web;
  private Api api;
  private final ExecutorService pool = Executors.newFixedThreadPool(4);

  @SuppressLint({ "SetJavaScriptEnabled", "AddJavascriptInterface" })
  @Override
  protected void onCreate(Bundle savedInstanceState) {
    super.onCreate(savedInstanceState);
    try {
      api = new Api(this);
    } catch (Exception e) {
      TextView t = new TextView(this);
      t.setText("The remote could not start: " + e.getMessage());
      t.setPadding(40, 80, 40, 40);
      setContentView(t);
      return;
    }
    api.start();

    web = new WebView(this);
    web.setBackgroundColor(0xFF0B0D12);
    WebSettings s = web.getSettings();
    s.setJavaScriptEnabled(true);
    s.setDomStorageEnabled(true);
    s.setAllowFileAccess(false);
    s.setAllowContentAccess(false);
    s.setMediaPlaybackRequiresUserGesture(false);
    s.setUserAgentString(s.getUserAgentString() + " JVCRemoteApp/" + BuildConfig.VERSION_NAME);

    final WebViewAssetLoader loader = new WebViewAssetLoader.Builder()
        .addPathHandler("/", new WebViewAssetLoader.AssetsPathHandler(this))
        .build();
    web.setWebViewClient(new WebViewClient() {
      @Override
      public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
        return loader.shouldInterceptRequest(request.getUrl());
      }

      @Override
      public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
        Uri u = request.getUrl();
        if (u.toString().startsWith(ORIGIN)) return false;
        try {
          startActivity(new Intent(Intent.ACTION_VIEW, u));
        } catch (Exception ignored) { }
        return true;
      }
    });
    web.addJavascriptInterface(new Bridge(), "JVCNative");
    Log.i("JVCRemote", "starting v" + BuildConfig.VERSION_NAME + " ir=" + api.ir.available());
    web.loadUrl(ORIGIN + "/index.html");
    setContentView(web);
  }

  /** Called from app.js. Runs the request off the UI thread, then posts the reply back into the page. */
  final class Bridge {
    @JavascriptInterface
    public boolean hasIr() {
      return api.ir.available();
    }

    @JavascriptInterface
    public String version() {
      return BuildConfig.VERSION_NAME;
    }

    @JavascriptInterface
    public void request(final int id, final String method, final String path, final String body) {
      pool.execute(() -> {
        Api.Response r = api.handle(method, path, body);
        Log.i("JVCRemote", method + " " + path + " -> " + r.status);
        final String js = "window.__nativeReply && window.__nativeReply(" + id + "," + r.status + "," + JSONObject.quote(r.body) + ")";
        if (web != null) web.post(() -> web.evaluateJavascript(js, null));
      });
    }
  }

  @Override
  public void onBackPressed() {
    if (web != null && web.canGoBack()) web.goBack();
    else super.onBackPressed();
  }

  @Override
  protected void onDestroy() {
    if (api != null) api.close();
    pool.shutdownNow();
    if (web != null) {
      web.setVisibility(View.GONE);
      web.destroy();
    }
    super.onDestroy();
  }
}
