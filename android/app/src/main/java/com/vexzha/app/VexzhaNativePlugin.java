package com.vexzha.app;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.media.MediaMetadataRetriever;
import android.net.Uri;
import android.os.Build;
import android.os.ParcelFileDescriptor;
import android.util.Base64;
import android.view.WindowManager;
import android.webkit.CookieManager;
import androidx.activity.result.ActivityResult;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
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
import okhttp3.MultipartBody;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;

@CapacitorPlugin(name = "VexzhaNative")
public class VexzhaNativePlugin extends Plugin {
    private static final String DEFAULT_MOBILE_UA =
        "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Mobile Safari/537.36";
    private static final int MAX_IMAGE_PROXY_BYTES = 8 * 1024 * 1024;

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

    private OkHttpClient clientFor(boolean followRedirects, int timeoutMs) {
        if (followRedirects && timeoutMs <= 0) return http;
        OkHttpClient.Builder b = http.newBuilder();
        if (!followRedirects) {
            b.followRedirects(false).followSslRedirects(false);
        }
        if (timeoutMs > 0) {
            long ms = Math.max(2000L, Math.min(180_000L, timeoutMs));
            b.connectTimeout(Math.min(ms, 25_000L), TimeUnit.MILLISECONDS);
            b.readTimeout(ms, TimeUnit.MILLISECONDS);
            b.writeTimeout(ms, TimeUnit.MILLISECONDS);
        }
        return b.build();
    }

    private static String sniffImageMime(byte[] bytes, String contentType) {
        if (contentType != null) {
            String clean = contentType.split(";", 2)[0].trim().toLowerCase(Locale.US);
            if (clean.startsWith("image/")) return clean;
        }
        if (bytes.length >= 12) {
            if ((bytes[0] & 0xFF) == 0x89 && bytes[1] == 0x50 && bytes[2] == 0x4E && bytes[3] == 0x47) return "image/png";
            if ((bytes[0] & 0xFF) == 0xFF && (bytes[1] & 0xFF) == 0xD8 && (bytes[2] & 0xFF) == 0xFF) return "image/jpeg";
            if (bytes[0] == 0x47 && bytes[1] == 0x49 && bytes[2] == 0x46 && bytes[3] == 0x38) return "image/gif";
            if (bytes[0] == 0x52 && bytes[1] == 0x49 && bytes[2] == 0x46 && bytes[3] == 0x46
                && bytes[8] == 0x57 && bytes[9] == 0x45 && bytes[10] == 0x42 && bytes[11] == 0x50) return "image/webp";
        }
        if (bytes.length >= 5) {
            String head = new String(bytes, 0, Math.min(64, bytes.length), StandardCharsets.UTF_8).trim().toLowerCase(Locale.US);
            if (head.startsWith("<svg") || head.contains("<svg")) return "image/svg+xml";
        }
        return "image/jpeg";
    }

    @PluginMethod
    public void getSafeAreaInsets(PluginCall call) {
        JSObject out = new JSObject();
        out.put("top", MainActivity.safeTopDp);
        out.put("bottom", MainActivity.safeBottomDp);
        out.put("left", MainActivity.safeLeftDp);
        out.put("right", MainActivity.safeRightDp);
        call.resolve(out);
    }

    @PluginMethod
    public void readClipboard(PluginCall call) {
        Activity act = getActivity();
        if (act == null) {
            JSObject out = new JSObject();
            out.put("text", "");
            call.resolve(out);
            return;
        }
        act.runOnUiThread(() -> {
            String text = "";
            try {
                ClipboardManager cm = (ClipboardManager) act.getSystemService(Context.CLIPBOARD_SERVICE);
                if (cm != null && cm.hasPrimaryClip()) {
                    ClipData clip = cm.getPrimaryClip();
                    if (clip != null && clip.getItemCount() > 0) {
                        CharSequence seq = clip.getItemAt(0).coerceToText(act);
                        if (seq != null) text = seq.toString();
                    }
                }
            } catch (Exception ignored) {}
            JSObject out = new JSObject();
            out.put("text", text);
            call.resolve(out);
        });
    }

    @PluginMethod
    public void writeClipboard(PluginCall call) {
        String text = call.getString("text", "");
        Activity act = getActivity();
        if (act == null) {
            call.reject("Activity unavailable");
            return;
        }
        act.runOnUiThread(() -> {
            try {
                ClipboardManager cm = (ClipboardManager) act.getSystemService(Context.CLIPBOARD_SERVICE);
                if (cm != null) {
                    cm.setPrimaryClip(ClipData.newPlainText("Vexzha", text));
                }
                JSObject out = new JSObject();
                out.put("ok", true);
                call.resolve(out);
            } catch (Exception e) {
                call.reject("Clipboard write failed: " + e.getMessage());
            }
        });
    }

    private Uri resolveShareableUri(String rawUri) {
        if (rawUri == null || rawUri.trim().isEmpty()) return null;
        String clean = rawUri.trim();
        if (clean.startsWith("content://")) {
            return Uri.parse(clean);
        }
        String path = clean.startsWith("file://") ? Uri.parse(clean).getPath() : clean;
        if (path == null || path.isEmpty()) return null;
        File f = new File(path);
        return FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", f);
    }

    @PluginMethod
    public void openFile(PluginCall call) {
        String uriStr = call.getString("uri", "");
        String mime = call.getString("mime", "*/*");
        try {
            Uri uri = resolveShareableUri(uriStr);
            if (uri == null) {
                call.reject("Invalid file uri");
                return;
            }
            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.setDataAndType(uri, (mime == null || mime.isEmpty()) ? "*/*" : mime);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            JSObject out = new JSObject();
            out.put("ok", true);
            call.resolve(out);
        } catch (Exception e) {
            call.reject("Cannot open file: " + e.getMessage());
        }
    }

    @PluginMethod
    public void shareFile(PluginCall call) {
        String uriStr = call.getString("uri", "");
        String mime = call.getString("mime", "*/*");
        String title = call.getString("title", "Share Media");
        try {
            Uri uri = resolveShareableUri(uriStr);
            if (uri == null) {
                call.reject("Invalid file uri");
                return;
            }
            Intent share = new Intent(Intent.ACTION_SEND);
            share.setType((mime == null || mime.isEmpty()) ? "*/*" : mime);
            share.putExtra(Intent.EXTRA_STREAM, uri);
            share.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            Intent chooser = Intent.createChooser(share, title);
            chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(chooser);
            JSObject out = new JSObject();
            out.put("ok", true);
            call.resolve(out);
        } catch (Exception e) {
            call.reject("Cannot share file: " + e.getMessage());
        }
    }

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
        String method = call.getString("method", "GET").toUpperCase(Locale.US);
        JSObject headersObj = call.getObject("headers", new JSObject());
        String bodyStr = call.getString("body", null);
        boolean followRedirects = call.getBoolean("followRedirects", true);
        int timeoutMs = call.getInt("timeoutMs", 0);

        executor.execute(() -> {
            try {
                Request.Builder rb = new Request.Builder().url(url);
                String contentTypeHeader = null;
                boolean hasUa = false;
                Iterator<String> keys = headersObj.keys();
                while (keys.hasNext()) {
                    String k = keys.next();
                    String v = headersObj.getString(k);
                    if (v != null) {
                        rb.header(k, v);
                        if ("content-type".equalsIgnoreCase(k)) contentTypeHeader = v;
                        if ("user-agent".equalsIgnoreCase(k)) hasUa = true;
                    }
                }
                if (!hasUa) rb.header("User-Agent", DEFAULT_MOBILE_UA);

                if ("POST".equals(method) || "PUT".equals(method) || "PATCH".equals(method)) {
                    MediaType mt = MediaType.parse(contentTypeHeader != null ? contentTypeHeader : "application/json; charset=utf-8");
                    RequestBody reqBody = RequestBody.create(bodyStr == null ? "" : bodyStr, mt);
                    rb.method(method, reqBody);
                } else if ("DELETE".equals(method) && bodyStr != null) {
                    MediaType mt = MediaType.parse(contentTypeHeader != null ? contentTypeHeader : "application/json; charset=utf-8");
                    rb.method(method, RequestBody.create(bodyStr, mt));
                } else {
                    rb.method(method, null);
                }

                OkHttpClient client = clientFor(followRedirects, timeoutMs);
                Call okCall = client.newCall(rb.build());
                inflightCalls.put(reqId, okCall);
                try (Response resp = okCall.execute()) {
                    JSObject out = new JSObject();
                    out.put("status", resp.code());
                    out.put("finalUrl", resp.request().url().toString());
                    out.put("body", resp.body() != null ? resp.body().string() : "");
                    JSObject respHeaders = new JSObject();
                    for (String name : resp.headers().names()) {
                        respHeaders.put(name.toLowerCase(Locale.US), resp.header(name));
                    }
                    out.put("headers", respHeaders);
                    call.resolve(out);
                } finally {
                    inflightCalls.remove(reqId);
                }
            } catch (Exception e) {
                inflightCalls.remove(reqId);
                call.reject("HTTP request failed: " + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void fetchImageDataUrl(PluginCall call) {
        String url = call.getString("url", "").trim();
        if (!url.startsWith("http://") && !url.startsWith("https://")) {
            call.reject("Valid http(s) url is required");
            return;
        }
        String referer = call.getString("referer", "");
        String origin = call.getString("origin", "");
        String userAgent = call.getString("userAgent", DEFAULT_MOBILE_UA);
        int maxBytes = Math.min(MAX_IMAGE_PROXY_BYTES, Math.max(65536, call.getInt("maxBytes", MAX_IMAGE_PROXY_BYTES)));

        executor.execute(() -> {
            try {
                Request.Builder rb = new Request.Builder()
                    .url(url)
                    .header("User-Agent", (userAgent == null || userAgent.isEmpty()) ? DEFAULT_MOBILE_UA : userAgent)
                    .header("Accept", "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8");
                if (referer != null && !referer.isEmpty()) {
                    rb.header("Referer", referer);
                }
                if (origin != null && !origin.isEmpty()) {
                    rb.header("Origin", origin);
                }

                OkHttpClient client = clientFor(true, 20_000);
                try (Response resp = client.newCall(rb.build()).execute()) {
                    if (!resp.isSuccessful() || resp.body() == null) {
                        call.reject("Image HTTP " + resp.code());
                        return;
                    }
                    long declaredLen = resp.body().contentLength();
                    if (declaredLen > maxBytes) {
                        call.reject("Image exceeds maxBytes cap (" + declaredLen + ")");
                        return;
                    }
                    ByteArrayOutputStream baos = new ByteArrayOutputStream();
                    byte[] buf = new byte[16384];
                    int total = 0;
                    try (InputStream is = resp.body().byteStream()) {
                        int n;
                        while ((n = is.read(buf)) != -1) {
                            total += n;
                            if (total > maxBytes) {
                                call.reject("Image stream exceeded " + maxBytes + " bytes");
                                return;
                            }
                            baos.write(buf, 0, n);
                        }
                    }
                    byte[] data = baos.toByteArray();
                    String mime = sniffImageMime(data, resp.header("Content-Type"));
                    String dataUrl = "data:" + mime + ";base64," + Base64.encodeToString(data, Base64.NO_WRAP);

                    JSObject out = new JSObject();
                    out.put("ok", true);
                    out.put("dataUrl", dataUrl);
                    out.put("mime", mime);
                    out.put("bytes", data.length);
                    out.put("finalUrl", resp.request().url().toString());
                    call.resolve(out);
                }
            } catch (Exception e) {
                call.reject("fetchImageDataUrl failed: " + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void httpMultipartUpload(PluginCall call) {
        String endpoint = call.getString("endpoint", call.getString("url", "")).trim();
        if (!endpoint.startsWith("http://") && !endpoint.startsWith("https://")) {
            call.reject("Valid http(s) endpoint is required");
            return;
        }
        String fieldName = call.getString("fieldName", "file");
        String b64Raw = call.getString("base64Data", call.getString("base64", ""));
        if (b64Raw == null || b64Raw.isEmpty()) {
            call.reject("base64Data is required");
            return;
        }
        String filename = call.getString("filename", "upload.bin");
        String mimeType = call.getString("mimeType", call.getString("mime", "application/octet-stream"));
        JSObject extraFields = call.getObject("extraFields", new JSObject());
        JSObject headersObj = call.getObject("headers", new JSObject());
        int timeoutMs = call.getInt("timeoutMs", 30_000);

        executor.execute(() -> {
            try {
                String cleanB64 = b64Raw;
                int commaIdx = cleanB64.indexOf(',');
                if (cleanB64.startsWith("data:") && commaIdx > 0) {
                    cleanB64 = cleanB64.substring(commaIdx + 1);
                }
                byte[] fileBytes = Base64.decode(cleanB64, Base64.DEFAULT);

                MultipartBody.Builder mb = new MultipartBody.Builder().setType(MultipartBody.FORM);
                Iterator<String> fieldKeys = extraFields.keys();
                while (fieldKeys.hasNext()) {
                    String k = fieldKeys.next();
                    String v = extraFields.getString(k);
                    if (v != null) mb.addFormDataPart(k, v);
                }
                MediaType mt = MediaType.parse(mimeType);
                if (mt == null) mt = MediaType.parse("application/octet-stream");
                mb.addFormDataPart(fieldName, filename, RequestBody.create(fileBytes, mt));

                Request.Builder rb = new Request.Builder().url(endpoint).post(mb.build());
                boolean hasUa = false;
                Iterator<String> hKeys = headersObj.keys();
                while (hKeys.hasNext()) {
                    String k = hKeys.next();
                    String v = headersObj.getString(k);
                    if (v != null && !"content-type".equalsIgnoreCase(k)) {
                        rb.header(k, v);
                        if ("user-agent".equalsIgnoreCase(k)) hasUa = true;
                    }
                }
                if (!hasUa) rb.header("User-Agent", DEFAULT_MOBILE_UA);

                OkHttpClient client = clientFor(true, timeoutMs);
                try (Response resp = client.newCall(rb.build()).execute()) {
                    JSObject out = new JSObject();
                    out.put("ok", resp.isSuccessful());
                    out.put("status", resp.code());
                    out.put("finalUrl", resp.request().url().toString());
                    out.put("body", resp.body() != null ? resp.body().string() : "");
                    JSObject respHeaders = new JSObject();
                    for (String name : resp.headers().names()) {
                        respHeaders.put(name.toLowerCase(Locale.US), resp.header(name));
                    }
                    out.put("headers", respHeaders);
                    call.resolve(out);
                }
            } catch (Exception e) {
                call.reject("Multipart upload failed: " + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void downloadFile(PluginCall call) {
        String url = call.getString("url", "");
        String filename = call.getString("filename", "vexzha_media.mp4");
        String mime = call.getString("mime", "application/octet-stream");
        String taskId = call.getString("taskId", String.valueOf(System.nanoTime()));
        boolean saveToPhotos = call.getBoolean("saveToPhotos", true);
        JSObject headersObj = call.getObject("headers", new JSObject());
        if (url.isEmpty()) {
            call.reject("url is required");
            return;
        }
        int notifId = 5000 + Math.abs(taskId.hashCode() % 4000);

        executor.execute(() -> {
            try {
                Request.Builder rb = new Request.Builder().url(url);
                boolean hasUa = false;
                Iterator<String> keys = headersObj.keys();
                while (keys.hasNext()) {
                    String k = keys.next();
                    String v = headersObj.getString(k);
                    if (v != null && !v.isEmpty()) {
                        rb.header(k, v);
                        if ("user-agent".equalsIgnoreCase(k)) hasUa = true;
                    }
                }
                if (!hasUa) rb.header("User-Agent", DEFAULT_MOBILE_UA);

                VexzhaNotifications.showProgress(getContext(), notifId, "Downloading " + filename, "Connecting...", 0);

                try (Response resp = http.newCall(rb.build()).execute()) {
                    if (!resp.isSuccessful() || resp.body() == null) {
                        VexzhaNotifications.cancel(getContext(), notifId);
                        VexzhaNotifications.showFailed(getContext(), notifId, filename, "HTTP " + resp.code());
                        call.reject("Download HTTP " + resp.code());
                        return;
                    }
                    String resolvedMime = MediaPaths.inferMime(filename, resp.header("Content-Type", mime));
                    long totalBytes = resp.body().contentLength();
                    final long startMs = System.currentTimeMillis();
                    final long[] lastEmitMs = {0L};

                    MediaPaths.SavedResult saved = MediaPaths.copyStreamWithProgress(
                        getContext(),
                        filename,
                        resolvedMime,
                        resp.body().byteStream(),
                        totalBytes,
                        saveToPhotos,
                        (loaded, total) -> {
                            long now = System.currentTimeMillis();
                            if (now - lastEmitMs[0] < 200L) return;
                            lastEmitMs[0] = now;
                            int pct = total > 0 ? (int) Math.min(99L, Math.round((loaded * 100.0) / total)) : 35;
                            double sec = Math.max(0.1, (now - startMs) / 1000.0);
                            double speedBps = loaded / sec;
                            JSObject prog = new JSObject();
                            prog.put("taskId", taskId);
                            prog.put("loaded", loaded);
                            prog.put("total", Math.max(0L, total));
                            prog.put("percent", pct);
                            prog.put("speedBps", Math.round(speedBps));
                            notifyListeners("downloadProgress", prog);
                            VexzhaNotifications.showProgress(
                                getContext(),
                                notifId,
                                "Downloading " + filename,
                                (total > 0 ? pct + "%" : (loaded / 1024) + " KB"),
                                pct
                            );
                        }
                    );

                    VexzhaNotifications.cancel(getContext(), notifId);
                    VexzhaNotifications.showComplete(getContext(), notifId, saved.filename, saved.displayPath, saved.uri, saved.mime);

                    JSObject out = new JSObject();
                    out.put("ok", true);
                    out.put("bytes", saved.bytes);
                    out.put("filename", saved.filename);
                    out.put("uri", saved.uri.toString());
                    out.put("path", saved.uri.toString());
                    out.put("displayPath", saved.displayPath);
                    out.put("mime", saved.mime);
                    call.resolve(out);
                }
            } catch (Exception e) {
                VexzhaNotifications.cancel(getContext(), notifId);
                VexzhaNotifications.showFailed(getContext(), notifId, filename, e.getMessage());
                call.reject("Download failed: " + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void saveFileBytes(PluginCall call) {
        String filename = call.getString("filename", "vexzha_file.bin");
        String mime = call.getString("mime", "application/octet-stream");
        String b64 = call.getString("base64", "");
        boolean saveToPhotos = call.getBoolean("saveToPhotos", true);
        boolean notify = call.getBoolean("notify", true);
        executor.execute(() -> {
            try {
                String cleanB64 = b64;
                int commaIdx = cleanB64.indexOf(',');
                if (cleanB64.startsWith("data:") && commaIdx > 0) {
                    cleanB64 = cleanB64.substring(commaIdx + 1);
                }
                byte[] data = Base64.decode(cleanB64, Base64.DEFAULT);
                MediaPaths.SavedResult saved = MediaPaths.writeBytesWithResult(getContext(), filename, mime, data, saveToPhotos);
                if (notify) {
                    int notifId = 6000 + Math.abs(saved.filename.hashCode() % 3000);
                    VexzhaNotifications.showComplete(getContext(), notifId, saved.filename, saved.displayPath, saved.uri, saved.mime);
                }
                JSObject out = new JSObject();
                out.put("ok", true);
                out.put("uri", saved.uri.toString());
                out.put("path", saved.uri.toString());
                out.put("displayPath", saved.displayPath);
                out.put("filename", saved.filename);
                out.put("mime", saved.mime);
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
        if (targetUrl == null || targetUrl.trim().isEmpty()) {
            targetUrl = "https://";
        }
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
            ParcelFileDescriptor pfd = null;
            try {
                File dir = new File(getContext().getCacheDir(), "vexzha_thumbs");
                if (!dir.exists()) dir.mkdirs();
                File outThumb = new File(dir, Math.abs(path.hashCode()) + ".jpg");
                if (!outThumb.exists()) {
                    if (path.startsWith("content://")) {
                        pfd = getContext().getContentResolver().openFileDescriptor(Uri.parse(path), "r");
                        if (pfd != null) mmr.setDataSource(pfd.getFileDescriptor());
                    } else if (path.startsWith("file://")) {
                        mmr.setDataSource(Uri.parse(path).getPath());
                    } else {
                        mmr.setDataSource(path);
                    }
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
                try { if (pfd != null) pfd.close(); } catch (Exception ignored) {}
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
