package com.vexzha.app;

import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import java.io.InputStream;
import java.util.Iterator;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import org.json.JSONObject;

public class ShareActivity extends AppCompatActivity {
    private static final String DEFAULT_MOBILE_UA =
        "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Mobile Safari/537.36";

    private final ExecutorService executor = Executors.newCachedThreadPool();
    private final OkHttpClient http = new OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .followRedirects(true)
        .build();

    private String sharedText = "";
    private WebView webView;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        Intent intent = getIntent();
        if (intent != null && Intent.ACTION_SEND.equals(intent.getAction())) {
            String raw = intent.getStringExtra(Intent.EXTRA_TEXT);
            if (raw != null) sharedText = raw.trim();
        }

        webView = new WebView(this);
        WebSettings ws = webView.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        ws.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        ws.setAllowFileAccess(false);
        ws.setAllowUniversalAccessFromFileURLs(false);
        ws.setAllowFileAccessFromFileURLs(false);
        try {
            CookieManager.getInstance().setAcceptCookie(true);
            CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true);
        } catch (Exception ignored) {}

        webView.addJavascriptInterface(new ShareJsBridge(), "VexzhaShare");
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                String host = u.getHost() != null ? u.getHost() : "";
                return !("localhost".equalsIgnoreCase(host) || "127.0.0.1".equals(host));
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                String host = u.getHost() != null ? u.getHost() : "";
                if (!"localhost".equalsIgnoreCase(host) && !"127.0.0.1".equals(host)) {
                    return super.shouldInterceptRequest(view, req);
                }
                String path = u.getPath();
                if (path == null || path.isEmpty() || "/".equals(path)) path = "/share.html";
                if (path.contains("..")) return new WebResourceResponse("text/plain", "utf-8", null);
                String assetPath = "public" + (path.startsWith("/") ? path : "/" + path);
                try {
                    InputStream is = getAssets().open(assetPath);
                    return new WebResourceResponse(mimeForAsset(assetPath), "utf-8", is);
                } catch (Exception e) {
                    return new WebResourceResponse("text/plain", "utf-8", null);
                }
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                injectNativeShim(view);
            }
        });

        ViewCompat.setOnApplyWindowInsetsListener(webView, (v, windowInsets) -> {
            Insets sys = windowInsets.getInsets(WindowInsetsCompat.Type.systemBars());
            v.setPadding(sys.left, sys.top, sys.right, sys.bottom);
            return windowInsets;
        });

        setContentView(webView);
        injectNativeShim(webView);
        webView.loadUrl("https://localhost/share.html?url=" + Uri.encode(sharedText));
    }

    private void injectNativeShim(WebView view) {
        String shim = "(function(){"
            + "if(window.VexzhaNative)return;"
            + "var pending={};var seq=0;"
            + "window.__vxShareResolve=function(id,res,err){var p=pending[id];if(!p)return;delete pending[id];if(err)p.reject(new Error(err));else p.resolve(res);};"
            + "function call(method,opts){return new Promise(function(resolve,reject){var id='s_'+(++seq);pending[id]={resolve:resolve,reject:reject};window.VexzhaShare.nativeCall(id,method,JSON.stringify(opts||{}));});}"
            + "window.VexzhaNative={httpRequest:function(o){return call('httpRequest',o);},downloadFile:function(o){return call('downloadFile',o);}};"
            + "})();";
        view.evaluateJavascript(shim, null);
    }

    private static String mimeForAsset(String path) {
        String low = path.toLowerCase(Locale.US);
        if (low.endsWith(".html")) return "text/html";
        if (low.endsWith(".js") || low.endsWith(".mjs")) return "application/javascript";
        if (low.endsWith(".css")) return "text/css";
        if (low.endsWith(".svg")) return "image/svg+xml";
        if (low.endsWith(".json")) return "application/json";
        if (low.endsWith(".png")) return "image/png";
        return "application/octet-stream";
    }

    @Override
    protected void onDestroy() {
        executor.shutdownNow();
        if (webView != null) webView.destroy();
        super.onDestroy();
    }

    private final class ShareJsBridge {
        @JavascriptInterface
        public String getSharedUrl() {
            return sharedText;
        }

        @JavascriptInterface
        public void closeShare() {
            runOnUiThread(() -> finish());
        }

        @JavascriptInterface
        public void nativeCall(String reqId, String method, String argsJson) {
            executor.execute(() -> {
                try {
                    JSONObject args = new JSONObject(argsJson != null ? argsJson : "{}");
                    if ("httpRequest".equals(method)) {
                        String url = args.optString("url", "");
                        String httpMethod = args.optString("method", "GET").toUpperCase(Locale.US);
                        JSONObject headers = args.optJSONObject("headers");
                        String bodyStr = args.isNull("body") ? null : args.optString("body", "");
                        Request.Builder rb = new Request.Builder().url(url);
                        String ct = null;
                        boolean hasUa = false;
                        if (headers != null) {
                            Iterator<String> keys = headers.keys();
                            while (keys.hasNext()) {
                                String k = keys.next();
                                String v = headers.optString(k, "");
                                if (!v.isEmpty()) {
                                    rb.header(k, v);
                                    if ("content-type".equalsIgnoreCase(k)) ct = v;
                                    if ("user-agent".equalsIgnoreCase(k)) hasUa = true;
                                }
                            }
                        }
                        if (!hasUa) rb.header("User-Agent", DEFAULT_MOBILE_UA);
                        if ("POST".equals(httpMethod) || "PUT".equals(httpMethod)) {
                            rb.method(httpMethod, RequestBody.create(bodyStr == null ? "" : bodyStr, MediaType.parse(ct != null ? ct : "application/json; charset=utf-8")));
                        } else {
                            rb.method(httpMethod, null);
                        }
                        try (Response resp = http.newCall(rb.build()).execute()) {
                            JSONObject out = new JSONObject();
                            out.put("status", resp.code());
                            out.put("finalUrl", resp.request().url().toString());
                            out.put("body", resp.body() != null ? resp.body().string() : "");
                            resolveJs(reqId, out, null);
                        }
                    } else if ("downloadFile".equals(method)) {
                        String url = args.optString("url", "");
                        String filename = args.optString("filename", "vexzha_media.mp4");
                        String mime = args.optString("mime", "application/octet-stream");
                        JSONObject headers = args.optJSONObject("headers");
                        Request.Builder rb = new Request.Builder().url(url);
                        if (headers != null) {
                            Iterator<String> keys = headers.keys();
                            while (keys.hasNext()) {
                                String k = keys.next();
                                String v = headers.optString(k, "");
                                if (!v.isEmpty()) rb.header(k, v);
                            }
                        }
                        try (Response resp = http.newCall(rb.build()).execute()) {
                            if (!resp.isSuccessful() || resp.body() == null) {
                                resolveJs(reqId, null, "Download HTTP " + resp.code());
                                return;
                            }
                            String resolvedMime = MediaPaths.inferMime(filename, resp.header("Content-Type", mime));
                            MediaPaths.SavedResult saved = MediaPaths.copyStreamToDownloadsWithUri(ShareActivity.this, filename, resolvedMime, resp.body().byteStream());
                            JSONObject out = new JSONObject();
                            out.put("ok", true);
                            out.put("bytes", saved.bytes);
                            out.put("filename", saved.filename);
                            out.put("uri", saved.uri.toString());
                            out.put("path", saved.uri.toString());
                            resolveJs(reqId, out, null);
                        }
                    } else {
                        resolveJs(reqId, null, "Unsupported method: " + method);
                    }
                } catch (Exception e) {
                    resolveJs(reqId, null, e.getMessage() != null ? e.getMessage() : "Native share call failed");
                }
            });
        }

        private void resolveJs(String reqId, JSONObject res, String err) {
            String js = "window.__vxShareResolve("
                + JSONObject.quote(reqId) + ","
                + (res != null ? res.toString() : "null") + ","
                + (err != null ? JSONObject.quote(err) : "null")
                + ");";
            runOnUiThread(() -> {
                if (webView != null) webView.evaluateJavascript(js, null);
            });
        }
    }
}
