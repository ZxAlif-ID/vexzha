package com.vexzha.app;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Bitmap;
import android.media.MediaMetadataRetriever;
import android.net.Uri;
import android.os.Build;
import android.util.Base64;
import android.view.WindowManager;
import android.webkit.CookieManager;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import okhttp3.Call;
import okhttp3.Cookie;
import okhttp3.CookieJar;
import okhttp3.Dns;
import okhttp3.HttpUrl;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;

@CapacitorPlugin(name = "VexzhaNative")
public class VexzhaNativePlugin extends Plugin {
    private final ExecutorService executor = Executors.newCachedThreadPool();
    private final ConcurrentHashMap<String, List<Cookie>> cookieStore = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, Call> inflightCalls = new ConcurrentHashMap<>();
    private volatile boolean ipv4Only = false;

    private final CookieJar hybridCookieJar = new CookieJar() {
        @Override
        public void saveFromResponse(HttpUrl url, List<Cookie> cookies) {
            cookieStore.put(url.host(), new ArrayList<>(cookies));
        }

        @Override
        public List<Cookie> loadForRequest(HttpUrl url) {
            List<Cookie> out = new ArrayList<>();
            List<Cookie> mem = cookieStore.get(url.host());
            if (mem != null) out.addAll(mem);
            try {
                String wv = CookieManager.getInstance().getCookie(url.toString());
                if (wv != null && !wv.isEmpty()) {
                    for (String pair : wv.split(";")) {
                        String[] kv = pair.trim().split("=", 2);
                        if (kv.length == 2) {
                            Cookie c = Cookie.parse(url, kv[0] + "=" + kv[1]);
                            if (c != null) out.add(c);
                        }
                    }
                }
            } catch (Exception ignored) {}
            return out;
        }
    };

    private final OkHttpClient http = new OkHttpClient.Builder()
        .cookieJar(hybridCookieJar)
        .dns(hostname -> {
            List<InetAddress> list = Dns.SYSTEM.lookup(hostname);
            if (!ipv4Only) return list;
            List<InetAddress> v4 = new ArrayList<>();
            for (InetAddress addr : list) {
                if (addr instanceof Inet4Address) v4.add(addr);
            }
            return v4.isEmpty() ? list : v4;
        })
        .connectTimeout(20, TimeUnit.SECONDS)
        .readTimeout(120, TimeUnit.SECONDS)
        .followRedirects(true)
        .build();

    @PluginMethod
    public void setNetworkOptions(PluginCall call) {
        this.ipv4Only = call.getBoolean("ipv4Only", false);
        JSObject out = new JSObject();
        out.put("ok", true);
        out.put("ipv4Only", this.ipv4Only);
        call.resolve(out);
    }

    @PluginMethod
    public void cancelHttpRequest(PluginCall call) {
        String reqId = call.getString("reqId", "");
        Call c = inflightCalls.remove(reqId);
        if (c != null) c.cancel();
        JSObject out = new JSObject();
        out.put("ok", true);
        out.put("cancelled", c != null);
        call.resolve(out);
    }

    @PluginMethod
    public void httpRequest(PluginCall call) {
        String url = call.getString("url", "");
        if (url.isEmpty()) {
            call.reject("url is required");
            return;
        }
        String reqId = call.getString("reqId", String.valueOf(System.nanoTime()));
        String method = call.getString("method", "GET").toUpperCase();
        JSObject headersObj = call.getObject("headers", new JSObject());
        String bodyStr = call.getString("body", null);
        boolean followRedirects = call.getBoolean("followRedirects", true);

        executor.execute(() -> {
            try {
                Request.Builder rb = new Request.Builder().url(url);
                Iterator<String> keys = headersObj.keys();
                while (keys.hasNext()) {
                    String k = keys.next();
                    String v = headersObj.getString(k);
                    if (v != null) rb.header(k, v);
                }
                if ("POST".equals(method) || "PUT".equals(method)) {
                    RequestBody reqBody = RequestBody.create(
                        bodyStr == null ? "" : bodyStr,
                        MediaType.parse("application/json; charset=utf-8")
                    );
                    rb.method(method, reqBody);
                } else {
                    rb.method(method, null);
                }

                OkHttpClient client = followRedirects
                    ? http
                    : http.newBuilder().followRedirects(false).followSslRedirects(false).build();
                Call okCall = client.newCall(rb.build());
                inflightCalls.put(reqId, okCall);
                try (Response resp = okCall.execute()) {
                    JSObject out = new JSObject();
                    out.put("status", resp.code());
                    out.put("finalUrl", resp.request().url().toString());
                    out.put("body", resp.body() != null ? resp.body().string() : "");
                    JSObject respHeaders = new JSObject();
                    for (String name : resp.headers().names()) {
                        respHeaders.put(name.toLowerCase(), resp.header(name));
                    }
                    out.put("headers", respHeaders);
                    call.resolve(out);
                } finally {
                    inflightCalls.remove(reqId);
                }
            } catch (Exception e) {
                call.reject("HTTP request failed: " + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void downloadFile(PluginCall call) {
        String url = call.getString("url", "");
        String filename = call.getString("filename", "vexzha_media.mp4");
        String mime = call.getString("mime", "application/octet-stream");
        JSObject headersObj = call.getObject("headers", new JSObject());
        if (url.isEmpty()) {
            call.reject("url is required");
            return;
        }

        executor.execute(() -> {
            try {
                Request.Builder rb = new Request.Builder().url(url);
                Iterator<String> keys = headersObj.keys();
                while (keys.hasNext()) {
                    String k = keys.next();
                    String v = headersObj.getString(k);
                    if (v != null) rb.header(k, v);
                }
                try (Response resp = http.newCall(rb.build()).execute()) {
                    if (!resp.isSuccessful() || resp.body() == null) {
                        call.reject("Download HTTP " + resp.code());
                        return;
                    }
                    long bytes = MediaPaths.copyStreamToDownloads(getContext(), filename, mime, resp.body().byteStream());
                    JSObject out = new JSObject();
                    out.put("ok", true);
                    out.put("bytes", bytes);
                    out.put("filename", MediaPaths.sanitizeFilename(filename, "vexzha_media"));
                    call.resolve(out);
                }
            } catch (Exception e) {
                call.reject("Download failed: " + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void saveFileBytes(PluginCall call) {
        String filename = call.getString("filename", "vexzha_file.bin");
        String mime = call.getString("mime", "application/octet-stream");
        String b64 = call.getString("base64", "");
        executor.execute(() -> {
            try {
                byte[] data = Base64.decode(b64, Base64.DEFAULT);
                Uri uri = MediaPaths.writeBytesToDownloads(getContext(), filename, mime, data);
                JSObject out = new JSObject();
                out.put("ok", true);
                out.put("uri", uri.toString());
                out.put("bytes", data.length);
                call.resolve(out);
            } catch (Exception e) {
                call.reject("Save bytes failed: " + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void openLiveSniffer(PluginCall call) {
        String targetUrl = call.getString("url", "https://");
        Intent intent = new Intent(getContext(), VexzhaSnifferActivity.class);
        intent.putExtra("url", targetUrl);
        startActivityForResult(call, intent, "onSnifferResult");
    }

    @ActivityCallback
    private void onSnifferResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        JSObject out = new JSObject();
        if (result.getResultCode() == Activity.RESULT_OK && result.getData() != null) {
            String streamUrl = result.getData().getStringExtra("streamUrl");
            out.put("ok", true);
            out.put("streamUrl", streamUrl != null ? streamUrl : "");
        } else {
            out.put("ok", false);
        }
        call.resolve(out);
    }

    @PluginMethod
    public void pickSaveDirectory(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
        startActivityForResult(call, intent, "onPickDirResult");
    }

    @ActivityCallback
    private void onPickDirResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        JSObject out = new JSObject();
        if (result.getResultCode() == Activity.RESULT_OK && result.getData() != null && result.getData().getData() != null) {
            Uri treeUri = result.getData().getData();
            try {
                getContext().getContentResolver().takePersistableUriPermission(
                    treeUri, Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                );
            } catch (Exception ignored) {}
            out.put("ok", true);
            out.put("uri", treeUri.toString());
        } else {
            out.put("ok", false);
        }
        call.resolve(out);
    }

    @PluginMethod
    public void setRecentsHidden(PluginCall call) {
        boolean hidden = call.getBoolean("hidden", true);
        Activity act = getActivity();
        if (act != null) {
            act.runOnUiThread(() -> {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    act.setRecentsScreenshotEnabled(!hidden);
                } else if (hidden) {
                    act.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
                } else {
                    act.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
                }
            });
        }
        JSObject out = new JSObject();
        out.put("ok", true);
        call.resolve(out);
    }

    @PluginMethod
    public void generateVideoThumbnail(PluginCall call) {
        String path = call.getString("path", "");
        if (path.isEmpty()) {
            call.reject("path required");
            return;
        }
        executor.execute(() -> {
            MediaMetadataRetriever mmr = new MediaMetadataRetriever();
            try {
                File dir = new File(getContext().getCacheDir(), "vexzha_thumbs");
                if (!dir.exists()) dir.mkdirs();
                File outThumb = new File(dir, Math.abs(path.hashCode()) + ".jpg");
                if (!outThumb.exists()) {
                    mmr.setDataSource(path);
                    Bitmap frame = mmr.getFrameAtTime(1_000_000L, MediaMetadataRetriever.OPTION_CLOSEST_SYNC);
                    if (frame != null) {
                        try (FileOutputStream fos = new FileOutputStream(outThumb)) {
                            frame.compress(Bitmap.CompressFormat.JPEG, 78, fos);
                        }
                        frame.recycle();
                    }
                }
                JSObject out = new JSObject();
                out.put("ok", outThumb.exists());
                out.put("thumbPath", outThumb.getAbsolutePath());
                call.resolve(out);
            } catch (Exception e) {
                call.reject("Thumbnail failed: " + e.getMessage());
            } finally {
                try { mmr.release(); } catch (Exception ignored) {}
            }
        });
    }

    @PluginMethod
    public void dumpDiagnosticLog(PluginCall call) {
        executor.execute(() -> {
            try {
                StringBuilder sb = new StringBuilder();
                sb.append("Vexzha Diagnostic Report\n");
                sb.append("Device: ").append(Build.MANUFACTURER).append(" ").append(Build.MODEL).append("\n");
                sb.append("Android SDK: ").append(Build.VERSION.SDK_INT).append(" (").append(Build.VERSION.RELEASE).append(")\n");
                sb.append("Max Heap MB: ").append(Runtime.getRuntime().maxMemory() / (1024 * 1024)).append("\n");

                File lastCrash = new File(new File(getContext().getFilesDir(), "logs"), "last_crash.txt");
                if (lastCrash.exists()) {
                    sb.append("\n--- Last Crash ---\n");
                    sb.append(new String(java.nio.file.Files.readAllBytes(lastCrash.toPath()), StandardCharsets.UTF_8));
                }

                String name = "vexzha-diag-" + System.currentTimeMillis() + ".txt";
                Uri uri = MediaPaths.writeBytesToDownloads(getContext(), name, "text/plain", sb.toString().getBytes(StandardCharsets.UTF_8));
                JSObject out = new JSObject();
                out.put("ok", true);
                out.put("path", uri.toString());
                call.resolve(out);
            } catch (Exception e) {
                call.reject("Diagnostic dump failed: " + e.getMessage());
            }
        });
    }
}
