package com.vexzha.app;

import android.app.Activity;
import android.content.ClipData;
import android.content.Intent;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.view.Window;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import okhttp3.Call;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import org.json.JSONArray;
import org.json.JSONObject;

public class ShareActivity extends AppCompatActivity {
    private static final String DEFAULT_MOBILE_UA = VxImageProxy.MOBILE_UA;
    private static final long PROGRESS_THROTTLE_MS = 250L;

    private final ExecutorService executor = Executors.newCachedThreadPool();
    private final ConcurrentHashMap<String, Call> inflightCalls = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, String> cancelReasons = new ConcurrentHashMap<>();
    private final OkHttpClient http = new OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(90, TimeUnit.SECONDS)
        .followRedirects(true)
        .build();

    private String sharedText = "";
    private WebView webView;
    private ActivityResultLauncher<Intent> subActivityLauncher;
    private volatile String pendingSubReqId = null;
    private volatile String pendingSubKind = null;

    private final DownloadForegroundService.StateObserver stateObserver = payload -> {
        emitShareEvent("downloadState", payload);
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        DownloadForegroundService.addStateObserver(stateObserver);

        subActivityLauncher = registerForActivityResult(
            new ActivityResultContracts.StartActivityForResult(),
            result -> {
                String reqId = pendingSubReqId;
                String kind = pendingSubKind;
                pendingSubReqId = null;
                pendingSubKind = null;
                if (reqId == null) return;
                try {
                    if ("pick".equals(kind)) {
                        handlePickFileResult(reqId, result.getResultCode(), result.getData());
                        return;
                    }
                    JSONObject out = new JSONObject();
                    if (result.getResultCode() == Activity.RESULT_OK && result.getData() != null) {
                        Intent d = result.getData();
                        out.put("ok", true);
                        if ("cookie".equals(kind)) {
                            out.put("domain", d.getStringExtra("domain"));
                            out.put("cookies", d.getStringExtra("cookies"));
                            out.put("cookieCount", d.getIntExtra("cookieCount", 0));
                            out.put("hasCookies", d.getBooleanExtra("hasCookies", false));
                        } else {
                            out.put("streamUrl", d.getStringExtra("streamUrl"));
                            out.put("cookies", d.getStringExtra("cookies"));
                            out.put("domain", d.getStringExtra("domain"));
                        }
                    } else {
                        out.put("ok", false);
                    }
                    resolveShareCall(reqId, out, null);
                } catch (Throwable e) {
                    resolveShareCall(reqId, null, Sanitizer.redactThrowable(e));
                }
            }
        );

        captureSharedText(getIntent());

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
        } catch (Throwable ignored) {}

        webView.addJavascriptInterface(new ShareJsBridge(), "VexzhaShare");
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                if (isFinishing() || isDestroyed() || req == null) return true;
                Uri u = req.getUrl();
                String host = u != null && u.getHost() != null ? u.getHost() : "";
                return !("localhost".equalsIgnoreCase(host) || "127.0.0.1".equalsIgnoreCase(host));
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
                if (VxImageProxy.isProxyRequest(req)) {
                    return VxImageProxy.intercept(ShareActivity.this, req);
                }
                Uri u = req.getUrl();
                String host = u != null && u.getHost() != null ? u.getHost() : "";
                if (!"localhost".equalsIgnoreCase(host) && !"127.0.0.1".equalsIgnoreCase(host)) {
                    return super.shouldInterceptRequest(view, req);
                }
                String path = u.getPath();
                if (path == null || path.isEmpty() || "/".equals(path)) path = "/share.html";
                if (path.contains("..")) return new WebResourceResponse("text/plain", "utf-8", new ByteArrayInputStream(new byte[0]));
                String assetPath = "public" + (path.startsWith("/") ? path : "/" + path);
                try {
                    InputStream is = getAssets().open(assetPath);
                    if ("public/share.html".equals(assetPath)) {
                        byte[] raw = readAllBytes(is);
                        is.close();
                        String html = new String(raw, StandardCharsets.UTF_8);
                        String patched = injectShimIntoHead(html);
                        return new WebResourceResponse(
                            "text/html",
                            "utf-8",
                            new ByteArrayInputStream(patched.getBytes(StandardCharsets.UTF_8))
                        );
                    }
                    return new WebResourceResponse(mimeForAsset(assetPath), "utf-8", is);
                } catch (Exception e) {
                    return new WebResourceResponse("text/plain", "utf-8", new ByteArrayInputStream(new byte[0]));
                }
            }

            @Override
            public void onPageStarted(WebView view, String url, Bitmap favicon) {
                super.onPageStarted(view, url, favicon);
                if (isFinishing() || isDestroyed()) return;
                injectNativeShim(view);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                if (isFinishing() || isDestroyed()) return;
                injectNativeShim(view);
            }
        });

        ViewCompat.setOnApplyWindowInsetsListener(webView, (v, windowInsets) -> {
            Insets sys = windowInsets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            v.setPadding(sys.left, sys.top, sys.right, sys.bottom);
            return windowInsets;
        });

        setContentView(webView);
        webView.loadUrl("https://localhost/share.html?url=" + Uri.encode(sharedText));
    }

    private void handlePickFileResult(String reqId, int resultCode, Intent data) throws Exception {
        JSONObject out = new JSONObject();
        List<Uri> uris = new ArrayList<>();
        if (resultCode == Activity.RESULT_OK && data != null) {
            ClipData clip = data.getClipData();
            if (clip != null && clip.getItemCount() > 0) {
                for (int i = 0; i < clip.getItemCount(); i++) {
                    Uri u = clip.getItemAt(i).getUri();
                    if (u != null) uris.add(u);
                }
            } else if (data.getData() != null) {
                uris.add(data.getData());
            }
        }
        if (uris.isEmpty()) {
            out.put("ok", false);
            out.put("cancelled", true);
            out.put("files", new JSONArray());
            resolveShareCall(reqId, out, null);
            return;
        }
        JSONArray filesArr = new JSONArray();
        String firstUri = "";
        String firstName = "selected_file";
        long firstSize = 0L;
        String firstMime = "application/octet-stream";

        for (int i = 0; i < uris.size(); i++) {
            Uri uri = uris.get(i);
            try {
                getContentResolver().takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
            } catch (Exception ignored) {}
            String name = "selected_file";
            long size = 0L;
            String mime = getContentResolver().getType(uri);
            if (mime == null || mime.isEmpty()) mime = "application/octet-stream";
            try (Cursor cursor = getContentResolver().query(
                    uri, new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE}, null, null, null
            )) {
                if (cursor != null && cursor.moveToFirst()) {
                    int nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                    int sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE);
                    if (nameIdx >= 0 && !cursor.isNull(nameIdx)) name = cursor.getString(nameIdx);
                    if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) size = cursor.getLong(sizeIdx);
                }
            } catch (Exception ignored) {}

            JSONObject fileObj = new JSONObject();
            fileObj.put("uri", uri.toString());
            fileObj.put("path", uri.toString());
            fileObj.put("name", name);
            fileObj.put("size", size);
            fileObj.put("mime", mime);
            filesArr.put(fileObj);
            if (i == 0) {
                firstUri = uri.toString();
                firstName = name;
                firstSize = size;
                firstMime = mime;
            }
        }
        out.put("ok", true);
        out.put("uri", firstUri);
        out.put("name", firstName);
        out.put("size", firstSize);
        out.put("mime", firstMime);
        out.put("files", filesArr);
        resolveShareCall(reqId, out, null);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        captureSharedText(intent);
        if (webView != null) {
            webView.loadUrl("https://localhost/share.html?url=" + Uri.encode(sharedText));
        }
    }

    private void captureSharedText(Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();
        if (Intent.ACTION_SEND.equals(action)) {
            String raw = intent.getStringExtra(Intent.EXTRA_TEXT);
            if (raw == null || raw.trim().isEmpty()) {
                raw = intent.getStringExtra(Intent.EXTRA_SUBJECT);
            }
            if (raw != null) sharedText = raw.trim();
        } else if (Intent.ACTION_VIEW.equals(action) && intent.getDataString() != null) {
            sharedText = intent.getDataString().trim();
        }
    }

    private static final String SHIM_JS = "(function(){"
        + "if(window.__vxShareShimInstalled)return;window.__vxShareShimInstalled=true;"
        + "var pending={};var seq=0;var listeners={};"
        + "window.__vxShareResolve=function(id,res,err){var p=pending[id];if(!p)return;delete pending[id];if(err)p.reject(new Error(err));else p.resolve(res);};"
        + "window.__vxShareEmit=function(evName,payload){var ls=listeners[evName]||[];for(var i=0;i<ls.length;i++){try{ls[i](payload);}catch(e){}}};"
        + "function call(ns,method,opts){return new Promise(function(resolve,reject){var id='s_'+(++seq);pending[id]={resolve:resolve,reject:reject};window.VexzhaShare.nativeCall(id,ns+':'+method,JSON.stringify(opts||{}));});}"
        + "function addListener(ev,fn){listeners[ev]=listeners[ev]||[];listeners[ev].push(fn);return {remove:function(){listeners[ev]=(listeners[ev]||[]).filter(function(f){return f!==fn;});}};}"
        + "window.VexzhaNative={"
        + "  httpRequest:function(o){return call('native','httpRequest',o);},"
        + "  downloadFile:function(o){return call('native','downloadFile',o);},"
        + "  cancelDownload:function(o){return call('native','cancelDownload',o);},"
        + "  saveFileBytes:function(o){return call('native','saveFileBytes',o);},"
        + "  pickFile:function(o){return call('native','pickFile',o);},"
        + "  setSystemBarAppearance:function(o){return call('native','setSystemBarAppearance',o);},"
        + "  listJobs:function(o){return call('native','listJobs',o);},"
        + "  fileExists:function(o){return call('native','fileExists',o);},"
        + "  fetchImageDataUrl:function(o){return call('native','fetchImageDataUrl',o);},"
        + "  getSavedCookies:function(o){return call('native','getSavedCookies',o);},"
        + "  openCookieLogin:function(o){return call('native','openCookieLogin',o);},"
        + "  openSniffer:function(o){return call('native','openLiveSniffer',o);},"
        + "  openLiveSniffer:function(o){return call('native','openLiveSniffer',o);},"
        + "  addListener:addListener"
        + "};"
        + "window.VexzhaMedia={"
        + "  muxVideoAudio:function(o){return call('media','muxVideoAudio',o);},"
        + "  extractAudio:function(o){return call('media','extractAudio',o);},"
        + "  cancelMediaTask:function(o){return call('media','cancelMediaTask',o);},"
        + "  addListener:addListener"
        + "};"
        + "window.VexzhaEngine={"
        + "  getEngineStatus:function(o){return call('engine','getEngineStatus',o);},"
        + "  extractWithYtDlp:function(o){return call('engine','extractWithYtDlp',o);},"
        + "  downloadWithYtDlp:function(o){return call('engine','downloadWithYtDlp',o);},"
        + "  cancelTask:function(o){return call('engine','cancelEngineDownload',o);},"
        + "  cancelEngineDownload:function(o){return call('engine','cancelEngineDownload',o);},"
        + "  addListener:addListener"
        + "};"
        + "window.Capacitor=window.Capacitor||{isNativePlatform:function(){return true;},getPlatform:function(){return 'android';},Plugins:{}};"
        + "window.Capacitor.Plugins.VexzhaNative=window.VexzhaNative;"
        + "window.Capacitor.Plugins.VexzhaMedia=window.VexzhaMedia;"
        + "window.Capacitor.Plugins.VexzhaEngine=window.VexzhaEngine;"
        + "})();";

    private static byte[] readAllBytes(InputStream is) throws Exception {
        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        byte[] buf = new byte[16384];
        int n;
        while ((n = is.read(buf)) != -1) {
            baos.write(buf, 0, n);
        }
        return baos.toByteArray();
    }

    private static String injectShimIntoHead(String html) {
        String tag = "<script>" + SHIM_JS + "</script>";
        Matcher m = Pattern.compile("<head[^>]*>", Pattern.CASE_INSENSITIVE).matcher(html);
        if (m.find()) {
            int pos = m.end();
            return html.substring(0, pos) + tag + html.substring(pos);
        }
        return tag + html;
    }

    private void injectNativeShim(WebView view) {
        if (view != null) {
            view.evaluateJavascript(SHIM_JS, null);
        }
    }

    private void resolveShareCall(String reqId, JSONObject res, String err) {
        String js = "window.__vxShareResolve("
            + JSONObject.quote(reqId) + ","
            + (res != null ? res.toString() : "null") + ","
            + (err != null ? JSONObject.quote(err) : "null")
            + ");";
        runOnUiThread(() -> {
            if (!isFinishing() && !isDestroyed() && webView != null) {
                webView.evaluateJavascript(js, null);
            }
        });
    }

    private void emitShareEvent(String eventName, JSONObject payload) {
        String js = "window.__vxShareEmit("
            + JSONObject.quote(eventName) + ","
            + (payload != null ? payload.toString() : "{}")
            + ");";
        runOnUiThread(() -> {
            if (!isFinishing() && !isDestroyed() && webView != null) {
                webView.evaluateJavascript(js, null);
            }
        });
    }

    private void emitShareProgress(String taskId, String phase, long bytes, long total, int percent, long speedBps, long etaSec, String engine) {
        try {
            JSONObject ev = new JSONObject();
            ev.put("taskId", taskId);
            ev.put("phase", phase);
            ev.put("bytes", Math.max(0L, bytes));
            ev.put("total", Math.max(0L, total));
            ev.put("percent", Math.max(0, Math.min(100, percent)));
            ev.put("speed", Math.max(0L, speedBps));
            ev.put("eta", etaSec);
            ev.put("engine", engine != null ? engine : "http");
            emitShareEvent("downloadProgress", ev);
        } catch (Exception ignored) {}
    }

    private static String mimeForAsset(String path) {
        String low = path.toLowerCase(Locale.US);
        if (low.endsWith(".html")) return "text/html";
        if (low.endsWith(".js") || low.endsWith(".mjs")) return "application/javascript";
        if (low.endsWith(".css")) return "text/css";
        if (low.endsWith(".svg")) return "image/svg+xml";
        if (low.endsWith(".json")) return "application/json";
        if (low.endsWith(".png")) return "image/png";
        if (low.endsWith(".webp")) return "image/webp";
        if (low.endsWith(".woff2")) return "font/woff2";
        return "application/octet-stream";
    }

    @Override
    protected void onDestroy() {
        DownloadForegroundService.removeStateObserver(stateObserver);
        executor.shutdownNow();
        if (webView != null) {
            try { webView.stopLoading(); } catch (Throwable ignored) {}
            webView.destroy();
            webView = null;
        }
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
        public void nativeCall(String reqId, String qualifiedMethod, String argsJson) {
            if (isFinishing() || isDestroyed() || executor.isShutdown()) {
                resolveShareCall(reqId, null, "Share activity closed");
                return;
            }
            try {
                executor.execute(() -> {
                    try {
                    JSONObject args = new JSONObject(argsJson != null ? argsJson : "{}");
                    String method = qualifiedMethod != null && qualifiedMethod.contains(":")
                        ? qualifiedMethod.substring(qualifiedMethod.indexOf(':') + 1)
                        : qualifiedMethod;

                    if ("httpRequest".equals(method)) {
                        handleHttpRequest(reqId, args);
                    } else if ("downloadFile".equals(method)) {
                        handleDownloadFile(reqId, args);
                    } else if ("cancelDownload".equals(method) || "cancelMediaTask".equals(method)) {
                        String taskId = args.optString("taskId", "");
                        boolean cancelled = cancelShareTask(taskId, JobRegistry.REASON_USER_CANCEL);
                        if (VexzhaEnginePlugin.cancelTaskInternal(ShareActivity.this, taskId, JobRegistry.REASON_USER_CANCEL)) {
                            cancelled = true;
                        }
                        if (VexzhaMediaPlugin.cancelTaskInternal(ShareActivity.this, taskId, JobRegistry.REASON_USER_CANCEL)) {
                            cancelled = true;
                        }
                        JSONObject out = new JSONObject();
                        out.put("ok", true);
                        out.put("cancelled", cancelled);
                        resolveShareCall(reqId, out, null);
                    } else if ("saveFileBytes".equals(method)) {
                        handleSaveFileBytes(reqId, args);
                    } else if ("pickFile".equals(method)) {
                        handlePickFile(reqId, args);
                    } else if ("setSystemBarAppearance".equals(method)) {
                        handleSetSystemBarAppearance(reqId, args);
                    } else if ("listJobs".equals(method)) {
                        JobRegistry reg = JobRegistry.getInstance(ShareActivity.this);
                        reg.reconcileOnBoot();
                        JSONObject out = new JSONObject();
                        out.put("ok", true);
                        out.put("jobs", reg.listJobsJson());
                        resolveShareCall(reqId, out, null);
                    } else if ("fileExists".equals(method)) {
                        String target = args.optString("uri", args.optString("path", ""));
                        JSONObject out = new JSONObject();
                        out.put("ok", true);
                        out.put("exists", Publisher.fileExists(ShareActivity.this, target));
                        resolveShareCall(reqId, out, null);
                    } else if ("fetchImageDataUrl".equals(method)) {
                        handleFetchImageDataUrl(reqId, args);
                    } else if ("getSavedCookies".equals(method)) {
                        String domain = VexzhaCookieActivity.normalizeDomain(args.optString("domain", args.optString("url", "")));
                        SharedPreferences prefs = getSharedPreferences(VexzhaCookieActivity.PREFS_NAME, MODE_PRIVATE);
                        String ck = !domain.isEmpty() ? prefs.getString(domain, "") : "";
                        JSONObject out = new JSONObject();
                        out.put("ok", true);
                        out.put("domain", domain);
                        out.put("cookies", ck);
                        out.put("cookieHeader", ck);
                        out.put("cookieCount", VexzhaCookieActivity.countCookies(ck));
                        out.put("hasCookies", VexzhaCookieActivity.countCookies(ck) > 0);
                        resolveShareCall(reqId, out, null);
                    } else if ("openCookieLogin".equals(method)) {
                        pendingSubReqId = reqId;
                        pendingSubKind = "cookie";
                        Intent intent = new Intent(ShareActivity.this, VexzhaCookieActivity.class);
                        intent.putExtra("domain", args.optString("domain", ""));
                        intent.putExtra("url", args.optString("url", ""));
                        runOnUiThread(() -> {
                            if (isFinishing() || isDestroyed()) {
                                pendingSubReqId = null;
                                pendingSubKind = null;
                                return;
                            }
                            try {
                                subActivityLauncher.launch(intent);
                            } catch (Throwable e) {
                                pendingSubReqId = null;
                                pendingSubKind = null;
                                resolveShareCall(reqId, null, Sanitizer.redactThrowable(e));
                            }
                        });
                    } else if ("openLiveSniffer".equals(method)) {
                        pendingSubReqId = reqId;
                        pendingSubKind = "sniffer";
                        Intent intent = new Intent(ShareActivity.this, VexzhaSnifferActivity.class);
                        intent.putExtra("url", args.optString("url", "https://"));
                        intent.putExtra("autoGrab", args.optBoolean("autoGrab", false));
                        runOnUiThread(() -> {
                            if (isFinishing() || isDestroyed()) {
                                pendingSubReqId = null;
                                pendingSubKind = null;
                                return;
                            }
                            try {
                                subActivityLauncher.launch(intent);
                            } catch (Throwable e) {
                                pendingSubReqId = null;
                                pendingSubKind = null;
                                resolveShareCall(reqId, null, Sanitizer.redactThrowable(e));
                            }
                        });
                    } else if ("getEngineStatus".equals(method)) {
                        resolveShareCall(reqId, VexzhaEnginePlugin.getEngineStatusJson(ShareActivity.this), null);
                    } else if ("extractWithYtDlp".equals(method)) {
                        JSONObject res = VexzhaEnginePlugin.extractWithYtDlpSync(
                            ShareActivity.this,
                            args.optString("url", ""),
                            args.optString("cookieHeader", ""),
                            args.optString("playlistItems", ""),
                            args.optString("processId", args.optString("taskId", "sh_ext_" + System.nanoTime()))
                        );
                        resolveShareCall(reqId, res, null);
                    } else if ("downloadWithYtDlp".equals(method)) {
                        String taskId = args.optString("taskId", "sh_" + System.nanoTime());
                        final long[] lastEmit = {0L};
                        JSONObject res = VexzhaEnginePlugin.downloadWithYtDlpSync(
                            ShareActivity.this,
                            taskId,
                            args.optString("url", ""),
                            args.optString("formatId", ""),
                            args.optBoolean("audioOnly", false),
                            args.optString("cookieHeader", ""),
                            args.optString("filename", ""),
                            args.optBoolean("useAria2c", true),
                            args.optBoolean("isPlaylist", false),
                            args.optString("subdir", ""),
                            args.optString("storageTreeUri", ""),
                            args.optBoolean("saveToPhotos", true),
                            args.optString("mergeFormat", "mp4"),
                            args.optBoolean("embedSubs", false),
                            args.optBoolean("embedThumb", false),
                            null,
                            (phase, bytes, total, percent, speedBps, etaSeconds, engine) -> {
                                long now = System.currentTimeMillis();
                                if (now - lastEmit[0] < PROGRESS_THROTTLE_MS && percent < 99 && "downloading".equals(phase)) return;
                                lastEmit[0] = now;
                                emitShareProgress(taskId, phase, bytes, total, percent, speedBps, etaSeconds, engine);
                            },
                            payload -> emitShareEvent("downloadState", payload)
                        );
                        resolveShareCall(reqId, res, null);
                    } else if ("cancelEngineDownload".equals(method)) {
                        String taskId = args.optString("taskId", "");
                        boolean cancelled = VexzhaEnginePlugin.cancelTaskInternal(ShareActivity.this, taskId, JobRegistry.REASON_USER_CANCEL);
                        JSONObject out = new JSONObject();
                        out.put("ok", true);
                        out.put("cancelled", cancelled);
                        resolveShareCall(reqId, out, null);
                    } else if ("muxVideoAudio".equals(method)) {
                        handleShareMux(reqId, args);
                    } else if ("extractAudio".equals(method)) {
                        handleShareExtractAudio(reqId, args);
                    } else {
                        resolveShareCall(reqId, null, "Unsupported method: " + qualifiedMethod);
                    }
                } catch (Throwable e) {
                    resolveShareCall(reqId, null, Sanitizer.redactThrowable(e));
                }
            });
            } catch (java.util.concurrent.RejectedExecutionException rex) {
                resolveShareCall(reqId, null, "Share activity closed");
            }
        }

        private boolean cancelShareTask(String taskId, String reason) {
            if (taskId == null || taskId.trim().isEmpty()) return false;
            String id = taskId.trim();
            boolean cancelled = false;
            cancelReasons.put(id, reason);
            Call c = inflightCalls.remove(id);
            if (c != null) {
                c.cancel();
                cancelled = true;
            }
            if (FfmpegRunner.cancel(id)) {
                cancelled = true;
            }
            DownloadForegroundService.release(ShareActivity.this, "share", id);
            JobRegistry reg = JobRegistry.getInstance(ShareActivity.this);
            JobRegistry.JobRecord rec = reg.getJob(id);
            if (rec != null && JobRegistry.isActiveState(rec.state)) {
                emitShareEvent("downloadState", JobRegistry.buildStatePayload(reg.markCanceled(id, reason)));
                cancelled = true;
            }
            return cancelled;
        }

        private void handleSaveFileBytes(String reqId, JSONObject args) throws Exception {
            String filename = args.optString("filename", "vexzha_file.bin");
            String mime = args.optString("mime", "application/octet-stream");
            String b64 = args.optString("base64", "");
            boolean saveToPhotos = args.optBoolean("saveToPhotos", true);
            boolean notify = args.optBoolean("notify", true);
            String subdir = args.optString("subdir", "");
            String storageTreeUri = args.optString("storageTreeUri", "");

            String cleanB64 = b64;
            int commaIdx = cleanB64.indexOf(',');
            if (cleanB64.startsWith("data:") && commaIdx > 0) {
                cleanB64 = cleanB64.substring(commaIdx + 1);
            }
            byte[] data = Base64.decode(cleanB64, Base64.DEFAULT);
            String resolvedMime = MediaPaths.inferMime(filename, mime);
            Publisher.PublishRequest req = new Publisher.PublishRequest(
                filename, resolvedMime, mime, subdir, storageTreeUri, saveToPhotos
            );
            Publisher.SavedResult saved = Publisher.publishBytes(ShareActivity.this, "sh_bytes_" + System.nanoTime(), data, req);
            if (notify) {
                VexzhaNotifications.showComplete(
                    ShareActivity.this, "sh_bytes_" + saved.filename, saved.filename, saved.displayPath, saved.uri, saved.mime
                );
            }
            JSONObject out = new JSONObject();
            out.put("ok", true);
            out.put("uri", saved.uri.toString());
            out.put("path", saved.uri.toString());
            out.put("displayPath", saved.displayPath);
            out.put("filename", saved.filename);
            out.put("mime", saved.mime);
            out.put("bytes", saved.bytes);
            resolveShareCall(reqId, out, null);
        }

        private void handlePickFile(String reqId, JSONObject args) {
            String accept = args.optString("accept", "*/*");
            boolean multiple = args.optBoolean("multiple", false);
            Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
            if (multiple) intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);

            List<String> mimes = new ArrayList<>();
            for (String part : accept.split(",")) {
                String p = part.trim().toLowerCase(Locale.US);
                if (p.isEmpty()) continue;
                if (".pdf".equals(p)) mimes.add("application/pdf");
                else if (".mp4".equals(p)) mimes.add("video/mp4");
                else if (".mp3".equals(p)) mimes.add("audio/mpeg");
                else if (".m4a".equals(p)) mimes.add("audio/mp4");
                else if (".jpg".equals(p) || ".jpeg".equals(p)) mimes.add("image/jpeg");
                else if (".png".equals(p)) mimes.add("image/png");
                else if (".webp".equals(p)) mimes.add("image/webp");
                else if (p.contains("/")) mimes.add(p);
            }
            if (mimes.isEmpty()) {
                intent.setType("*/*");
            } else if (mimes.size() == 1) {
                intent.setType(mimes.get(0));
            } else {
                intent.setType("*/*");
                intent.putExtra(Intent.EXTRA_MIME_TYPES, mimes.toArray(new String[0]));
            }
            pendingSubReqId = reqId;
            pendingSubKind = "pick";
            runOnUiThread(() -> {
                if (isFinishing() || isDestroyed()) {
                    pendingSubReqId = null;
                    pendingSubKind = null;
                    return;
                }
                try {
                    subActivityLauncher.launch(intent);
                } catch (Throwable e) {
                    pendingSubReqId = null;
                    pendingSubKind = null;
                    resolveShareCall(reqId, null, "No file picker available: " + Sanitizer.redactThrowable(e));
                }
            });
        }

        private void handleSetSystemBarAppearance(String reqId, JSONObject args) {
            boolean isDark = args.optBoolean("isDark", false);
            String canvasHex = args.optString("canvasHex", "");
            runOnUiThread(() -> {
                if (isFinishing() || isDestroyed()) return;
                try {
                    Window window = getWindow();
                    if (window == null) return;
                    WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(window, window.getDecorView());
                    if (controller != null) {
                        boolean lightBars = !isDark;
                        controller.setAppearanceLightStatusBars(lightBars);
                        controller.setAppearanceLightNavigationBars(lightBars);
                    }
                    if (!canvasHex.trim().isEmpty()) {
                        try {
                            window.getDecorView().setBackgroundColor(Color.parseColor(canvasHex.trim()));
                        } catch (IllegalArgumentException ignored) {}
                    }
                    JSONObject out = new JSONObject();
                    out.put("ok", true);
                    out.put("isDark", isDark);
                    resolveShareCall(reqId, out, null);
                } catch (Throwable e) {
                    resolveShareCall(reqId, null, Sanitizer.redactThrowable(e));
                }
            });
        }

        private void handleHttpRequest(String reqId, JSONObject args) throws Exception {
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
                resolveShareCall(reqId, out, null);
            }
        }

        private void handleDownloadFile(String reqId, JSONObject args) throws Exception {
            String url = args.optString("url", "");
            String filename = args.optString("filename", "vexzha_media.mp4");
            String mime = args.optString("mime", "application/octet-stream");
            String taskId = args.optString("taskId", "sh_" + System.nanoTime());
            boolean saveToPhotos = args.optBoolean("saveToPhotos", true);
            String subdir = args.optString("subdir", "");
            String storageTreeUri = args.optString("storageTreeUri", "");
            JSONObject headers = args.optJSONObject("headers");

            JobRegistry reg = null;
            Call okCall = null;
            File staged = null;
            boolean serviceAcquired = false;
            try {
                Request.Builder rb = new Request.Builder().url(url);
                boolean hasUa = false;
                if (headers != null) {
                    Iterator<String> keys = headers.keys();
                    while (keys.hasNext()) {
                        String k = keys.next();
                        String v = headers.optString(k, "");
                        if (!v.isEmpty()) {
                            rb.header(k, v);
                            if ("user-agent".equalsIgnoreCase(k)) hasUa = true;
                        }
                    }
                }
                if (!hasUa) rb.header("User-Agent", DEFAULT_MOBILE_UA);

                reg = JobRegistry.getInstance(ShareActivity.this);
                final JobRegistry activeReg = reg;
                cancelReasons.remove(taskId);
                emitShareEvent("downloadState", JobRegistry.buildStatePayload(reg.startJob(taskId, "share", "http", filename, mime)));
                emitShareProgress(taskId, "fetching", 0L, 0L, 0, 0L, -1L, "http");

                DownloadForegroundService.acquire(
                    ShareActivity.this,
                    "share",
                    taskId,
                    "Downloading " + filename,
                    "Connecting...",
                    0,
                    reason -> {
                        cancelReasons.put(taskId, reason);
                        Call c = inflightCalls.get(taskId);
                        if (c != null) c.cancel();
                    }
                );
                serviceAcquired = true;

                okCall = http.newCall(rb.build());
                inflightCalls.put(taskId, okCall);
                final Call activeCall = okCall;
                try (Response resp = okCall.execute()) {
                    if (!resp.isSuccessful() || resp.body() == null) {
                        int code = resp.code();
                        String reason = JobRegistry.mapHttpStatusToReason(code);
                        String errMsg = "Download HTTP " + code;
                        emitShareEvent("downloadState", JobRegistry.buildStatePayload(reg.markError(taskId, reason, errMsg)));
                        VexzhaNotifications.showFailed(ShareActivity.this, taskId, filename, errMsg);
                        resolveShareCall(reqId, null, errMsg);
                        return;
                    }
                    String respCt = resp.header("Content-Type", mime);
                    String resolvedMime = MediaPaths.inferMime(filename, respCt);
                    long totalBytes = resp.body().contentLength();
                    final long startMs = System.currentTimeMillis();
                    final long[] lastEmit = {0L};

                    staged = Publisher.createStagingFile(ShareActivity.this, taskId, filename);
                    Publisher.streamToStaging(
                        resp.body().byteStream(),
                        staged,
                        totalBytes,
                        respCt,
                        resolvedMime,
                        filename,
                        (loaded, total) -> {
                            if (activeCall.isCanceled() || cancelReasons.containsKey(taskId)) return;
                            long now = System.currentTimeMillis();
                            if (now - lastEmit[0] < PROGRESS_THROTTLE_MS) return;
                            lastEmit[0] = now;
                            int pct = total > 0 ? (int) Math.min(99L, Math.round((loaded * 100.0) / total)) : 35;
                            double sec = Math.max(0.1, (now - startMs) / 1000.0);
                            long speedBps = Math.round(loaded / sec);
                            long etaSec = (total > 0 && speedBps > 0) ? Math.max(0L, (total - loaded) / speedBps) : -1L;
                            activeReg.updateProgressInMemory(taskId, "downloading", loaded, Math.max(0L, total), pct);
                            emitShareProgress(taskId, "downloading", loaded, total, pct, speedBps, etaSec, "http");
                            DownloadForegroundService.updateProgress(
                                ShareActivity.this, "share", taskId, "Downloading " + filename,
                                total > 0 ? (pct + "%") : ((loaded / 1024) + " KB"), pct
                            );
                        },
                        () -> activeCall.isCanceled() || cancelReasons.containsKey(taskId)
                    );

                    emitShareEvent("downloadState", JobRegistry.buildStatePayload(reg.transitionState(taskId, JobRegistry.STATE_VERIFYING, JobRegistry.REASON_NONE, null)));
                    emitShareEvent("downloadState", JobRegistry.buildStatePayload(reg.transitionState(taskId, JobRegistry.STATE_PUBLISHING, JobRegistry.REASON_NONE, null)));

                    Publisher.PublishRequest pubReq = new Publisher.PublishRequest(
                        filename, resolvedMime, respCt, subdir, storageTreeUri, saveToPhotos
                    );
                    Publisher.SavedResult saved = Publisher.publishStagedFile(ShareActivity.this, staged, pubReq);

                    emitShareEvent("downloadState", JobRegistry.buildStatePayload(
                        reg.markCompleted(taskId, saved.uri.toString(), saved.displayPath, saved.filename, saved.mime, saved.bytes)
                    ));
                    VexzhaNotifications.showComplete(ShareActivity.this, taskId, saved.filename, saved.displayPath, saved.uri, saved.mime);

                    JSONObject out = new JSONObject();
                    out.put("ok", true);
                    out.put("bytes", saved.bytes);
                    out.put("filename", saved.filename);
                    out.put("uri", saved.uri.toString());
                    out.put("path", saved.uri.toString());
                    out.put("displayPath", saved.displayPath);
                    out.put("mime", saved.mime);
                    resolveShareCall(reqId, out, null);
                }
            } catch (Publisher.IntegrityException ie) {
                String diag = Sanitizer.redactThrowable(ie);
                if (reg != null) emitShareEvent("downloadState", JobRegistry.buildStatePayload(reg.markError(taskId, ie.reasonCode, diag)));
                VexzhaNotifications.showFailed(ShareActivity.this, taskId, filename, diag);
                resolveShareCall(reqId, null, "Integrity check failed: " + diag);
            } catch (Throwable e) {
                if ((okCall != null && okCall.isCanceled()) || (e instanceof Publisher.CanceledException) || cancelReasons.containsKey(taskId)) {
                    String reason = cancelReasons.getOrDefault(taskId, JobRegistry.REASON_USER_CANCEL);
                    if (reg != null) emitShareEvent("downloadState", JobRegistry.buildStatePayload(reg.markCanceled(taskId, reason)));
                    resolveShareCall(reqId, null, "Download cancelled");
                } else {
                    String diag = Sanitizer.redactThrowable(e);
                    if (reg != null) emitShareEvent("downloadState", JobRegistry.buildStatePayload(reg.markError(taskId, JobRegistry.REASON_NONE, diag)));
                    VexzhaNotifications.showFailed(ShareActivity.this, taskId, filename, diag);
                    resolveShareCall(reqId, null, diag);
                }
            } finally {
                inflightCalls.remove(taskId);
                cancelReasons.remove(taskId);
                Publisher.deleteTempFilesForTask(ShareActivity.this, taskId);
                if (staged != null && staged.exists()) staged.delete();
                if (serviceAcquired) {
                    DownloadForegroundService.release(ShareActivity.this, "share", taskId);
                }
            }
        }

        private void handleFetchImageDataUrl(String reqId, JSONObject args) throws Exception {
            String url = args.optString("url", "").trim();
            String referer = args.optString("referer", "");
            Request req = VxImageProxy.buildImageRequest(ShareActivity.this, url, referer, DEFAULT_MOBILE_UA);
            try (Response resp = VxImageProxy.getClient(ShareActivity.this).newCall(req).execute()) {
                if (!resp.isSuccessful() || resp.body() == null) {
                    resolveShareCall(reqId, null, "Image HTTP " + resp.code());
                    return;
                }
                ByteArrayOutputStream baos = new ByteArrayOutputStream();
                byte[] buf = new byte[16384];
                int total = 0;
                int cap = (int) (1.5 * 1024 * 1024);
                try (InputStream is = resp.body().byteStream()) {
                    int n;
                    while ((n = is.read(buf)) != -1) {
                        total += n;
                        if (total > cap) {
                            resolveShareCall(reqId, null, "Image exceeds 1.5 MB cap");
                            return;
                        }
                        baos.write(buf, 0, n);
                    }
                }
                byte[] data = baos.toByteArray();
                String mime = VxImageProxy.verifyImageMime(data, resp.header("Content-Type"));
                if (mime == null) {
                    resolveShareCall(reqId, null, "Non-image response rejected");
                    return;
                }
                JSONObject out = new JSONObject();
                out.put("ok", true);
                out.put("dataUrl", "data:" + mime + ";base64," + Base64.encodeToString(data, Base64.NO_WRAP));
                out.put("mime", mime);
                out.put("bytes", data.length);
                resolveShareCall(reqId, out, null);
            }
        }

        private void handleShareMux(String reqId, JSONObject args) throws Exception {
            String vUrl = args.optString("videoUrl", "");
            String aUrl = args.optString("audioUrl", "");
            String filename = args.optString("filename", "vexzha_hd_" + System.currentTimeMillis() + ".mp4");
            String taskId = args.optString("taskId", "sh_mux_" + System.nanoTime());
            String subdir = args.optString("subdir", "");
            String storageTreeUri = args.optString("storageTreeUri", "");
            boolean saveToPhotos = args.optBoolean("saveToPhotos", true);
            String audioExtHint = args.optString("audioExt", "");
            String audioMimeHint = args.optString("audioMime", "");
            JSONObject headers = args.optJSONObject("headers");
            if (vUrl.isEmpty() || aUrl.isEmpty()) {
                resolveShareCall(reqId, null, "videoUrl and audioUrl required");
                return;
            }

            JobRegistry reg = null;
            boolean serviceAcquired = false;
            File tmpV = null;
            File tmpA = null;
            File tmpOut = null;
            try {
                reg = JobRegistry.getInstance(ShareActivity.this);
                cancelReasons.remove(taskId);
                FfmpegRunner.clearCancelFlag(taskId);
                emitShareEvent("downloadState", JobRegistry.buildStatePayload(reg.startJob(taskId, "share", "ffmpeg", filename, "video/mp4")));
                emitShareProgress(taskId, "fetching", 0L, 0L, 0, 0L, -1L, "http");

                DownloadForegroundService.acquire(
                    ShareActivity.this,
                    "share",
                    taskId,
                    "Preparing " + filename,
                    "Downloading streams...",
                    0,
                    reason -> {
                        cancelReasons.put(taskId, reason);
                        Call active = inflightCalls.remove(taskId);
                        if (active != null) active.cancel();
                        FfmpegRunner.cancel(taskId);
                    }
                );
                serviceAcquired = true;

                tmpV = File.createTempFile("sh_v_", ".mp4", getCacheDir());
                String aSuffix = !audioExtHint.isEmpty() ? ("." + audioExtHint.replace(".", "")) : ".m4a";
                tmpA = File.createTempFile("sh_a_", aSuffix, getCacheDir());
                tmpOut = File.createTempFile("sh_out_", ".mp4", getCacheDir());
                downloadToFile(taskId, vUrl, headers, tmpV, "video/mp4");
                downloadToFile(taskId, aUrl, headers, tmpA, !audioMimeHint.isEmpty() ? audioMimeHint : "audio/mp4");

                emitShareEvent("downloadState", JobRegistry.buildStatePayload(reg.transitionState(taskId, JobRegistry.STATE_MERGING, JobRegistry.REASON_NONE, null)));
                emitShareProgress(taskId, "merging", 0L, 0L, 80, 0L, -1L, "ffmpeg");
                DownloadForegroundService.updateProgress(ShareActivity.this, "share", taskId, "Merging " + filename, "Muxing video + audio...", 85);

                if (!FfmpegRunner.isAvailable(ShareActivity.this)) {
                    String err = "FFmpeg unavailable for mux";
                    emitShareEvent("downloadState", JobRegistry.buildStatePayload(reg.markError(taskId, JobRegistry.REASON_MUX_INCOMPATIBLE, err)));
                    resolveShareCall(reqId, null, "mux_incompatible: " + err);
                    return;
                }

                boolean needsAac = RouteDecider.needsAacTranscodeForMp4(audioMimeHint + " " + audioExtHint + " " + aUrl, "mp4");
                FfmpegRunner.Result ffRes = FfmpegRunner.run(
                    ShareActivity.this,
                    taskId,
                    FfmpegRunner.buildMuxCommand(tmpV.getAbsolutePath(), tmpA.getAbsolutePath(), tmpOut.getAbsolutePath(), needsAac),
                    null
                );
                if (!ffRes.ok && !ffRes.canceled && !needsAac) {
                    if (tmpOut.exists()) tmpOut.delete();
                    ffRes = FfmpegRunner.run(
                        ShareActivity.this,
                        taskId,
                        FfmpegRunner.buildMuxCommand(tmpV.getAbsolutePath(), tmpA.getAbsolutePath(), tmpOut.getAbsolutePath(), true),
                        null
                    );
                }
                if (ffRes.canceled || cancelReasons.containsKey(taskId)) {
                    String reason = cancelReasons.getOrDefault(taskId, JobRegistry.REASON_USER_CANCEL);
                    emitShareEvent("downloadState", JobRegistry.buildStatePayload(reg.markCanceled(taskId, reason)));
                    resolveShareCall(reqId, null, "Download cancelled");
                    return;
                }
                if (!ffRes.ok || !tmpOut.exists() || tmpOut.length() <= 0) {
                    emitShareEvent("downloadState", JobRegistry.buildStatePayload(reg.markError(taskId, JobRegistry.REASON_MUX_INCOMPATIBLE, ffRes.redactedLog)));
                    resolveShareCall(reqId, null, "mux_incompatible: FFmpeg mux failed");
                    return;
                }

                emitShareEvent("downloadState", JobRegistry.buildStatePayload(reg.transitionState(taskId, JobRegistry.STATE_PUBLISHING, JobRegistry.REASON_NONE, null)));
                Publisher.PublishRequest pubReq = new Publisher.PublishRequest(
                    filename, "video/mp4", "video/mp4", subdir, storageTreeUri, saveToPhotos
                );
                Publisher.SavedResult saved = Publisher.publishStagedFile(ShareActivity.this, tmpOut, pubReq);
                emitShareEvent("downloadState", JobRegistry.buildStatePayload(
                    reg.markCompleted(taskId, saved.uri.toString(), saved.displayPath, saved.filename, saved.mime, saved.bytes)
                ));
                VexzhaNotifications.showComplete(ShareActivity.this, taskId, saved.filename, saved.displayPath, saved.uri, saved.mime);

                JSONObject out = new JSONObject();
                out.put("ok", true);
                out.put("filename", saved.filename);
                out.put("uri", saved.uri.toString());
                out.put("path", saved.uri.toString());
                out.put("displayPath", saved.displayPath);
                out.put("mime", saved.mime);
                out.put("bytes", saved.bytes);
                resolveShareCall(reqId, out, null);
            } catch (Throwable e) {
                if ((e instanceof Publisher.CanceledException) || cancelReasons.containsKey(taskId)) {
                    String reason = cancelReasons.getOrDefault(taskId, JobRegistry.REASON_USER_CANCEL);
                    if (reg != null) emitShareEvent("downloadState", JobRegistry.buildStatePayload(reg.markCanceled(taskId, reason)));
                    resolveShareCall(reqId, null, "Download cancelled");
                } else {
                    String diag = Sanitizer.redactThrowable(e);
                    if (reg != null) emitShareEvent("downloadState", JobRegistry.buildStatePayload(reg.markError(taskId, JobRegistry.REASON_NONE, diag)));
                    resolveShareCall(reqId, null, diag);
                }
            } finally {
                inflightCalls.remove(taskId);
                cancelReasons.remove(taskId);
                FfmpegRunner.clearCancelFlag(taskId);
                if (serviceAcquired) {
                    DownloadForegroundService.release(ShareActivity.this, "share", taskId);
                }
                if (tmpV != null && tmpV.exists()) tmpV.delete();
                if (tmpA != null && tmpA.exists()) tmpA.delete();
                if (tmpOut != null && tmpOut.exists()) tmpOut.delete();
            }
        }

        private void handleShareExtractAudio(String reqId, JSONObject args) throws Exception {
            String url = args.optString("url", "");
            String filename = args.optString("filename", "vexzha_audio_" + System.currentTimeMillis() + ".m4a");
            String taskId = args.optString("taskId", "sh_aud_" + System.nanoTime());
            if (url.isEmpty()) {
                resolveShareCall(reqId, null, "url required");
                return;
            }
            JSONObject res = VexzhaEnginePlugin.downloadWithYtDlpSync(
                ShareActivity.this,
                taskId,
                url,
                "",
                true,
                args.optString("cookieHeader", ""),
                filename,
                false,
                false,
                args.optString("subdir", ""),
                args.optString("storageTreeUri", ""),
                false,
                "m4a",
                null,
                (phase, bytes, total, percent, speedBps, etaSeconds, engine) ->
                    emitShareProgress(taskId, phase, bytes, total, percent, speedBps, etaSeconds, engine),
                payload -> emitShareEvent("downloadState", payload)
            );
            resolveShareCall(reqId, res, null);
        }

        private void downloadToFile(String taskId, String url, JSONObject headers, File dest, String expectedMime) throws Exception {
            Request.Builder rb = new Request.Builder().url(url);
            boolean hasUa = false;
            if (headers != null) {
                Iterator<String> keys = headers.keys();
                while (keys.hasNext()) {
                    String k = keys.next();
                    String v = headers.optString(k, "");
                    if (!v.isEmpty()) {
                        rb.header(k, v);
                        if ("user-agent".equalsIgnoreCase(k)) hasUa = true;
                    }
                }
            }
            if (!hasUa) rb.header("User-Agent", DEFAULT_MOBILE_UA);
            Call call = http.newCall(rb.build());
            inflightCalls.put(taskId, call);
            try (Response resp = call.execute()) {
                if (!resp.isSuccessful() || resp.body() == null) {
                    throw new IllegalStateException("HTTP " + resp.code());
                }
                final long[] lastEmit = {0L};
                Publisher.streamToStaging(
                    resp.body().byteStream(),
                    dest,
                    resp.body().contentLength(),
                    resp.header("Content-Type", expectedMime),
                    expectedMime,
                    dest.getName(),
                    (loaded, total) -> {
                        long now = System.currentTimeMillis();
                        if (now - lastEmit[0] < PROGRESS_THROTTLE_MS) return;
                        lastEmit[0] = now;
                        int pct = total > 0 ? (int) Math.min(75L, Math.round((loaded * 75.0) / total)) : 30;
                        emitShareProgress(taskId, "downloading", loaded, total, pct, 0L, -1L, "http");
                    },
                    () -> call.isCanceled() || cancelReasons.containsKey(taskId)
                );
            } finally {
                inflightCalls.remove(taskId);
            }
        }
    }
}
