package com.vexzha.app;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ClipDescription;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.media.MediaMetadataRetriever;
import android.net.Uri;
import android.os.Build;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.util.LruCache;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.CookieManager;
import androidx.activity.result.ActivityResult;
import androidx.core.content.FileProvider;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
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
    private static final String DEFAULT_MOBILE_UA = VxImageProxy.MOBILE_UA;
    private static final int MAX_IMAGE_DATA_URL_BYTES = (int) (1.5 * 1024 * 1024); // 1.5 MB strict cap
    private static final int IMAGE_CACHE_MAX_BYTES = 12 * 1024 * 1024; // 12 MB LRU byte cap

    private final ExecutorService executor = Executors.newCachedThreadPool();
    private final ExecutorService imageExecutor = Executors.newFixedThreadPool(4);
    private final ConcurrentHashMap<String, List<Cookie>> cookieStore = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, Call> inflightCalls = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, String> cancelReasons = new ConcurrentHashMap<>();

    private final LruCache<String, String> imageDataCache = new LruCache<String, String>(IMAGE_CACHE_MAX_BYTES) {
        @Override
        protected int sizeOf(String key, String value) {
            return value != null ? value.length() : 0;
        }
    };

    private static final AtomicBoolean BOOT_SWEPT = new AtomicBoolean(false);
    private volatile boolean ipv4Only = false;
    private volatile long lastClipTimestamp = -1L;
    private volatile String lastClipText = "";

    private final DownloadForegroundService.StateObserver stateObserver = payload -> {
        try {
            notifyListeners("downloadState", JSObject.fromJSONObject(payload));
        } catch (Exception ignored) {}
    };

    @Override
    public void load() {
        super.load();
        DownloadForegroundService.addStateObserver(stateObserver);
        executor.execute(() -> {
            try {
                Context ctx = getContext();
                if (ctx == null) return;
                if (DownloadForegroundService.getActiveCount() == 0 && BOOT_SWEPT.compareAndSet(false, true)) {
                    JobRegistry.getInstance(ctx).reconcileOnBoot();
                    Publisher.bootSweep(ctx);
                }
            } catch (Throwable ignored) {}
        });
    }

    @Override
    protected void handleOnDestroy() {
        DownloadForegroundService.removeStateObserver(stateObserver);
        executor.shutdownNow();
        imageExecutor.shutdownNow();
        super.handleOnDestroy();
    }

    private void emitState(JobRegistry.JobRecord rec) {
        if (rec == null) return;
        try {
            notifyListeners("downloadState", JSObject.fromJSONObject(JobRegistry.buildStatePayload(rec)));
        } catch (Exception ignored) {}
    }

    private void emitProgress(String taskId, String phase, long bytes, long total, int percent, long speedBps, long etaSec, String engine) {
        JSObject prog = new JSObject();
        prog.put("taskId", taskId);
        prog.put("phase", phase);
        prog.put("bytes", Math.max(0L, bytes));
        prog.put("total", Math.max(0L, total));
        prog.put("percent", Math.max(0, Math.min(100, percent)));
        prog.put("speed", Math.max(0L, speedBps));
        prog.put("eta", etaSec);
        prog.put("engine", engine != null ? engine : "http");
        notifyListeners("downloadProgress", prog);
    }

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
                String combined = VxImageProxy.resolveCookieForUrl(getContext(), url.toString());
                if (!combined.isEmpty()) {
                    for (String pair : combined.split(";")) {
                        String[] kv = pair.trim().split("=", 2);
                        if (kv.length == 2) {
                            Cookie c = Cookie.parse(url, kv[0].trim() + "=" + kv[1].trim());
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

    @PluginMethod
    public void getSafeAreaInsets(PluginCall call) {
        JSObject out = new JSObject();
        out.put("top", MainActivity.safeTopDp);
        out.put("bottom", MainActivity.safeBottomDp);
        out.put("left", MainActivity.safeLeftDp);
        out.put("right", MainActivity.safeRightDp);
        out.put("kbHeight", MainActivity.kbHeightDp);
        out.put("kbOpen", MainActivity.kbOpen);
        call.resolve(out);
    }

    @PluginMethod
    public void setSystemBarAppearance(PluginCall call) {
        boolean isDark = call.getBoolean("isDark", false);
        String canvasHex = call.getString("canvasHex", "");
        Activity act = getActivity();
        if (act == null) {
            call.reject("Activity unavailable");
            return;
        }
        act.runOnUiThread(() -> {
            try {
                Window window = act.getWindow();
                WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(window, window.getDecorView());
                if (controller != null) {
                    boolean lightBars = !isDark;
                    controller.setAppearanceLightStatusBars(lightBars);
                    controller.setAppearanceLightNavigationBars(lightBars);
                }
                if (canvasHex != null && !canvasHex.trim().isEmpty()) {
                    try {
                        int color = Color.parseColor(canvasHex.trim());
                        window.getDecorView().setBackgroundColor(color);
                    } catch (IllegalArgumentException ignored) {}
                }
                JSObject out = new JSObject();
                out.put("ok", true);
                out.put("isDark", isDark);
                call.resolve(out);
            } catch (Throwable e) {
                call.reject("Failed to update system bars: " + Sanitizer.redactThrowable(e));
            }
        });
    }

    @PluginMethod
    public void readClipboard(PluginCall call) {
        Activity act = getActivity();
        if (act == null) {
            JSObject out = new JSObject();
            out.put("text", "");
            out.put("changed", false);
            out.put("timestamp", 0L);
            call.resolve(out);
            return;
        }
        act.runOnUiThread(() -> {
            String text = "";
            boolean changed = false;
            long ts = 0L;
            try {
                ClipboardManager cm = (ClipboardManager) act.getSystemService(Context.CLIPBOARD_SERVICE);
                if (cm != null && cm.hasPrimaryClip()) {
                    ClipDescription desc = cm.getPrimaryClipDescription();
                    if (desc != null) {
                        ts = desc.getTimestamp();
                    }
                    if (ts > 0L && ts == lastClipTimestamp) {
                        text = lastClipText;
                        changed = false;
                    } else {
                        ClipData clip = cm.getPrimaryClip();
                        if (clip != null && clip.getItemCount() > 0) {
                            CharSequence seq = clip.getItemAt(0).coerceToText(act);
                            if (seq != null) text = seq.toString();
                        }
                        changed = !text.equals(lastClipText) || (ts > 0L && ts != lastClipTimestamp);
                        if (ts > 0L) lastClipTimestamp = ts;
                        lastClipText = text;
                    }
                }
            } catch (Exception ignored) {}
            JSObject out = new JSObject();
            out.put("text", text);
            out.put("changed", changed);
            out.put("timestamp", ts);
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
                    lastClipText = text != null ? text : "";
                    ClipDescription desc = cm.getPrimaryClipDescription();
                    if (desc != null && desc.getTimestamp() > 0L) {
                        lastClipTimestamp = desc.getTimestamp();
                    }
                }
                JSObject out = new JSObject();
                out.put("ok", true);
                call.resolve(out);
            } catch (Throwable e) {
                call.reject("Clipboard write failed: " + Sanitizer.redactThrowable(e));
            }
        });
    }

    @PluginMethod
    public void pickFile(PluginCall call) {
        String accept = call.getString("accept", "*/*");
        boolean multiple = call.getBoolean("multiple", false);
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
        if (multiple) {
            intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        }

        List<String> mimes = new ArrayList<>();
        if (accept != null && !accept.trim().isEmpty()) {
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
        }
        if (mimes.isEmpty()) {
            intent.setType("*/*");
        } else if (mimes.size() == 1) {
            intent.setType(mimes.get(0));
        } else {
            intent.setType("*/*");
            intent.putExtra(Intent.EXTRA_MIME_TYPES, mimes.toArray(new String[0]));
        }

        try {
            startActivityForResult(call, intent, "onPickFileResult");
        } catch (ActivityNotFoundException | SecurityException e) {
            call.reject("No file picker available: " + Sanitizer.redactThrowable(e));
        } catch (Throwable e) {
            call.reject("Cannot launch file picker: " + Sanitizer.redactThrowable(e));
        }
    }

    @ActivityCallback
    private void onPickFileResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        JSObject out = new JSObject();
        Intent data = result.getData();
        List<Uri> uris = new ArrayList<>();
        if (result.getResultCode() == Activity.RESULT_OK && data != null) {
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
            out.put("files", new JSArray());
            call.resolve(out);
            return;
        }

        JSArray filesArr = new JSArray();
        String firstUri = "";
        String firstName = "selected_file";
        long firstSize = 0L;
        String firstMime = "application/octet-stream";

        for (int i = 0; i < uris.size(); i++) {
            Uri uri = uris.get(i);
            try {
                getContext().getContentResolver().takePersistableUriPermission(
                    uri, Intent.FLAG_GRANT_READ_URI_PERMISSION
                );
            } catch (Exception ignored) {}

            String name = "selected_file";
            long size = 0L;
            String mime = getContext().getContentResolver().getType(uri);
            if (mime == null || mime.isEmpty()) mime = "application/octet-stream";

            try (Cursor cursor = getContext().getContentResolver().query(
                    uri,
                    new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE},
                    null, null, null
            )) {
                if (cursor != null && cursor.moveToFirst()) {
                    int nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                    int sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE);
                    if (nameIdx >= 0 && !cursor.isNull(nameIdx)) {
                        name = cursor.getString(nameIdx);
                    }
                    if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) {
                        size = cursor.getLong(sizeIdx);
                    }
                }
            } catch (Exception ignored) {}

            JSObject fileObj = new JSObject();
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
        call.resolve(out);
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
        } catch (Throwable e) {
            call.reject("Cannot open file: " + Sanitizer.redactThrowable(e));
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
        } catch (Throwable e) {
            call.reject("Cannot share file: " + Sanitizer.redactThrowable(e));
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
    public void cancelDownload(PluginCall call) {
        String taskId = call.getString("taskId", "").trim();
        boolean cancelled = false;
        if (!taskId.isEmpty()) {
            cancelReasons.put(taskId, JobRegistry.REASON_USER_CANCEL);
            Call c = inflightCalls.remove(taskId);
            if (c != null) {
                c.cancel();
                cancelled = true;
            }
            if (VexzhaEnginePlugin.cancelTaskInternal(getContext(), taskId, JobRegistry.REASON_USER_CANCEL)) {
                cancelled = true;
            }
            if (VexzhaMediaPlugin.cancelTaskInternal(getContext(), taskId, JobRegistry.REASON_USER_CANCEL)) {
                cancelled = true;
            }
            DownloadForegroundService.release(getContext(), "native", taskId);
            JobRegistry reg = JobRegistry.getInstance(getContext());
            JobRegistry.JobRecord existing = reg.getJob(taskId);
            if (existing != null && JobRegistry.isActiveState(existing.state)) {
                emitState(reg.markCanceled(taskId, JobRegistry.REASON_USER_CANCEL));
                cancelled = true;
            }
        }
        JSObject out = new JSObject();
        out.put("ok", true);
        out.put("cancelled", cancelled);
        call.resolve(out);
    }

    @PluginMethod
    public void listJobs(PluginCall call) {
        executor.execute(() -> {
            Context ctx = getContext();
            if (ctx == null) {
                call.reject("Context unavailable");
                return;
            }
            try {
                JobRegistry reg = JobRegistry.getInstance(ctx);
                reg.reconcileOnBoot();
                org.json.JSONObject root = new org.json.JSONObject();
                root.put("ok", true);
                root.put("jobs", reg.listJobsJson());
                call.resolve(JSObject.fromJSONObject(root));
            } catch (Throwable e) {
                call.reject("listJobs failed: " + Sanitizer.redactThrowable(e));
            }
        });
    }

    @PluginMethod
    public void fileExists(PluginCall call) {
        String target = call.getString("uri", call.getString("path", ""));
        executor.execute(() -> {
            Context ctx = getContext();
            if (ctx == null) {
                call.reject("Context unavailable");
                return;
            }
            try {
                boolean exists = Publisher.fileExists(ctx, target);
                JSObject out = new JSObject();
                out.put("ok", true);
                out.put("exists", exists);
                call.resolve(out);
            } catch (Throwable e) {
                call.reject("fileExists failed: " + Sanitizer.redactThrowable(e));
            }
        });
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
            } catch (Throwable e) {
                inflightCalls.remove(reqId);
                call.reject("HTTP request failed: " + Sanitizer.redactThrowable(e));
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
        String userAgent = call.getString("userAgent", DEFAULT_MOBILE_UA);
        int maxBytes = Math.min(MAX_IMAGE_DATA_URL_BYTES, Math.max(65536, call.getInt("maxBytes", MAX_IMAGE_DATA_URL_BYTES)));
        String cacheKey = url + "|" + (referer != null ? referer : "");

        String cached = imageDataCache.get(cacheKey);
        if (cached != null && !cached.isEmpty()) {
            JSObject out = new JSObject();
            out.put("ok", true);
            out.put("dataUrl", cached);
            out.put("mime", "");
            out.put("bytes", cached.length());
            out.put("finalUrl", url);
            out.put("cached", true);
            call.resolve(out);
            return;
        }

        imageExecutor.execute(() -> {
            Context ctx = getContext();
            if (ctx == null) {
                call.reject("Context unavailable");
                return;
            }
            try {
                Request req = VxImageProxy.buildImageRequest(ctx, url, referer, userAgent);
                OkHttpClient client = VxImageProxy.getClient(ctx);
                try (Response resp = client.newCall(req).execute()) {
                    if (!resp.isSuccessful() || resp.body() == null) {
                        call.reject("Image HTTP " + resp.code());
                        return;
                    }
                    long declaredLen = resp.body().contentLength();
                    if (declaredLen > maxBytes) {
                        call.reject("Image exceeds 1.5 MB dataUrl cap (" + declaredLen + ")");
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
                    String mime = VxImageProxy.verifyImageMime(data, resp.header("Content-Type"));
                    if (mime == null) {
                        call.reject("Non-image response rejected");
                        return;
                    }
                    String dataUrl = "data:" + mime + ";base64," + Base64.encodeToString(data, Base64.NO_WRAP);
                    imageDataCache.put(cacheKey, dataUrl);

                    JSObject out = new JSObject();
                    out.put("ok", true);
                    out.put("dataUrl", dataUrl);
                    out.put("mime", mime);
                    out.put("bytes", data.length);
                    out.put("finalUrl", resp.request().url().toString());
                    call.resolve(out);
                }
            } catch (Throwable e) {
                call.reject("fetchImageDataUrl failed: " + Sanitizer.redactThrowable(e));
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
            } catch (Throwable e) {
                call.reject("Multipart upload failed: " + Sanitizer.redactThrowable(e));
            }
        });
    }

    @PluginMethod
    public void downloadFile(PluginCall call) {
        String url = call.getString("url", "");
        String filename = call.getString("filename", "vexzha_media.mp4");
        String mime = call.getString("mime", "application/octet-stream");
        String taskId = call.getString("taskId", "dl_" + System.nanoTime());
        boolean saveToPhotos = call.getBoolean("saveToPhotos", true);
        String subdir = call.getString("subdir", "");
        String storageTreeUri = call.getString("storageTreeUri", "");
        JSObject headersObj = call.getObject("headers", new JSObject());
        if (url.isEmpty()) {
            call.reject("url is required");
            return;
        }

        executor.execute(() -> {
            Context ctx = getContext();
            if (ctx == null) {
                call.reject("Context unavailable");
                return;
            }
            JobRegistry reg = null;
            Call okCall = null;
            File staged = null;
            boolean serviceAcquired = false;
            try {
                reg = JobRegistry.getInstance(ctx);
                final JobRegistry activeReg = reg;
                cancelReasons.remove(taskId);
                emitState(reg.startJob(taskId, "native", "http", filename, mime));
                emitProgress(taskId, "fetching", 0L, 0L, 0, 0L, -1L, "http");

                DownloadForegroundService.acquire(
                    ctx,
                    "native",
                    taskId,
                    "Downloading " + filename,
                    "Connecting...",
                    0,
                    reason -> {
                        cancelReasons.put(taskId, reason);
                        Call active = inflightCalls.get(taskId);
                        if (active != null) active.cancel();
                    }
                );
                serviceAcquired = true;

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

                okCall = http.newCall(rb.build());
                inflightCalls.put(taskId, okCall);

                try (Response resp = okCall.execute()) {
                    if (!resp.isSuccessful() || resp.body() == null) {
                        int code = resp.code();
                        String reason = JobRegistry.mapHttpStatusToReason(code);
                        String errMsg = "Download HTTP " + code;
                        emitState(reg.markError(taskId, reason, errMsg));
                        VexzhaNotifications.showFailed(ctx, taskId, filename, errMsg);
                        call.reject(errMsg);
                        return;
                    }

                    String respCt = resp.header("Content-Type", mime);
                    String resolvedMime = MediaPaths.inferMime(filename, respCt);
                    long totalBytes = resp.body().contentLength();
                    final long startMs = System.currentTimeMillis();
                    final long[] lastEmitMs = {0L};
                    final Call activeCall = okCall;

                    staged = Publisher.createStagingFile(ctx, taskId, filename);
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
                            if (now - lastEmitMs[0] < 200L) return;
                            lastEmitMs[0] = now;
                            int pct = total > 0 ? (int) Math.min(99L, Math.round((loaded * 100.0) / total)) : 35;
                            double sec = Math.max(0.1, (now - startMs) / 1000.0);
                            long speedBps = Math.round(loaded / sec);
                            long etaSec = (total > 0 && speedBps > 0) ? Math.max(0L, (total - loaded) / speedBps) : -1L;
                            activeReg.updateProgressInMemory(taskId, "downloading", loaded, Math.max(0L, total), pct);
                            emitProgress(taskId, "downloading", loaded, total, pct, speedBps, etaSec, "http");
                            String detail = total > 0 ? (pct + "%") : ((loaded / 1024) + " KB");
                            DownloadForegroundService.updateProgress(ctx, "native", taskId, "Downloading " + filename, detail, pct);
                        },
                        () -> activeCall.isCanceled() || cancelReasons.containsKey(taskId)
                    );

                    emitState(reg.transitionState(taskId, JobRegistry.STATE_VERIFYING, JobRegistry.REASON_NONE, null));
                    emitProgress(taskId, "verifying", staged.length(), staged.length(), 99, 0L, 0L, "http");

                    emitState(reg.transitionState(taskId, JobRegistry.STATE_PUBLISHING, JobRegistry.REASON_NONE, null));
                    emitProgress(taskId, "publishing", staged.length(), staged.length(), 99, 0L, 0L, "http");

                    Publisher.PublishRequest pubReq = new Publisher.PublishRequest(
                        filename, resolvedMime, respCt, subdir, storageTreeUri, saveToPhotos
                    );
                    Publisher.SavedResult saved = Publisher.publishStagedFile(ctx, staged, pubReq);

                    emitState(reg.markCompleted(
                        taskId, saved.uri.toString(), saved.displayPath, saved.filename, saved.mime, saved.bytes
                    ));
                    VexzhaNotifications.showComplete(ctx, taskId, saved.filename, saved.displayPath, saved.uri, saved.mime);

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
            } catch (Publisher.IntegrityException ie) {
                String diag = Sanitizer.redactThrowable(ie);
                if (reg != null) emitState(reg.markError(taskId, ie.reasonCode, diag));
                VexzhaNotifications.showFailed(ctx, taskId, filename, diag);
                call.reject("Integrity check failed: " + diag);
            } catch (Throwable e) {
                boolean cancelled = (okCall != null && okCall.isCanceled())
                    || (e instanceof Publisher.CanceledException)
                    || cancelReasons.containsKey(taskId);
                if (cancelled) {
                    String reason = cancelReasons.getOrDefault(taskId, JobRegistry.REASON_USER_CANCEL);
                    if (reg != null) emitState(reg.markCanceled(taskId, reason));
                    call.reject("Download cancelled");
                } else {
                    String diag = Sanitizer.redactThrowable(e);
                    if (reg != null) emitState(reg.markError(taskId, JobRegistry.REASON_NONE, diag));
                    VexzhaNotifications.showFailed(ctx, taskId, filename, diag);
                    call.reject("Download failed: " + diag);
                }
            } finally {
                inflightCalls.remove(taskId);
                cancelReasons.remove(taskId);
                Publisher.deleteTempFilesForTask(ctx, taskId);
                if (staged != null && staged.exists()) staged.delete();
                if (serviceAcquired) {
                    DownloadForegroundService.release(ctx, "native", taskId);
                }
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
        String subdir = call.getString("subdir", "");
        String storageTreeUri = call.getString("storageTreeUri", "");
        executor.execute(() -> {
            Context ctx = getContext();
            if (ctx == null) {
                call.reject("Context unavailable");
                return;
            }
            try {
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
                Publisher.SavedResult saved = Publisher.publishBytes(ctx, "bytes_" + System.nanoTime(), data, req);
                if (notify) {
                    VexzhaNotifications.showComplete(
                        ctx, "bytes_" + saved.filename, saved.filename, saved.displayPath, saved.uri, saved.mime
                    );
                }
                JSObject out = new JSObject();
                out.put("ok", true);
                out.put("uri", saved.uri.toString());
                out.put("path", saved.uri.toString());
                out.put("displayPath", saved.displayPath);
                out.put("filename", saved.filename);
                out.put("mime", saved.mime);
                out.put("bytes", saved.bytes);
                call.resolve(out);
            } catch (Throwable e) {
                call.reject("Save bytes failed: " + Sanitizer.redactThrowable(e));
            }
        });
    }

    @PluginMethod
    public void openSniffer(PluginCall call) {
        openLiveSniffer(call);
    }

    @PluginMethod
    public void openLiveSniffer(PluginCall call) {
        String targetUrl = call.getString("url", "https://");
        boolean autoGrab = call.getBoolean("autoGrab", false);
        if (targetUrl == null || targetUrl.trim().isEmpty()) {
            targetUrl = "https://";
        }
        Intent intent = new Intent(getContext(), VexzhaSnifferActivity.class);
        intent.putExtra("url", targetUrl);
        intent.putExtra("autoGrab", autoGrab);
        try {
            startActivityForResult(call, intent, "onSnifferResult");
        } catch (Throwable e) {
            call.reject("Cannot open live sniffer: " + Sanitizer.redactThrowable(e));
        }
    }

    @ActivityCallback
    private void onSnifferResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        JSObject out = new JSObject();
        if (result.getResultCode() == Activity.RESULT_OK && result.getData() != null) {
            Intent data = result.getData();
            String streamUrl = data.getStringExtra("streamUrl");
            String cookies = data.getStringExtra("cookies");
            String referer = data.getStringExtra("referer");
            String userAgent = data.getStringExtra("userAgent");
            String domain = data.getStringExtra("domain");
            out.put("ok", true);
            out.put("streamUrl", streamUrl != null ? streamUrl : "");
            out.put("cookies", cookies != null ? cookies : "");
            out.put("domain", domain != null ? domain : "");
            JSObject headers = new JSObject();
            if (referer != null && !referer.isEmpty()) headers.put("Referer", referer);
            if (userAgent != null && !userAgent.isEmpty()) headers.put("User-Agent", userAgent);
            if (cookies != null && !cookies.isEmpty()) headers.put("Cookie", cookies);
            out.put("headers", headers);
        } else {
            out.put("ok", false);
        }
        call.resolve(out);
    }

    @PluginMethod
    public void openCookieLogin(PluginCall call) {
        String domain = call.getString("domain", "");
        String url = call.getString("url", "");
        Intent intent = new Intent(getContext(), VexzhaCookieActivity.class);
        intent.putExtra("domain", domain != null ? domain : "");
        intent.putExtra("url", url != null ? url : "");
        try {
            startActivityForResult(call, intent, "onCookieLoginResult");
        } catch (Throwable e) {
            call.reject("Cannot open cookie login: " + Sanitizer.redactThrowable(e));
        }
    }

    @ActivityCallback
    private void onCookieLoginResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        JSObject out = new JSObject();
        if (result.getResultCode() == Activity.RESULT_OK && result.getData() != null) {
            Intent data = result.getData();
            out.put("ok", true);
            out.put("domain", data.getStringExtra("domain"));
            out.put("cookies", data.getStringExtra("cookies"));
            out.put("cookieCount", data.getIntExtra("cookieCount", 0));
            out.put("hasCookies", data.getBooleanExtra("hasCookies", false));
        } else {
            out.put("ok", false);
            out.put("hasCookies", false);
        }
        call.resolve(out);
    }

    @PluginMethod
    public void getSavedCookies(PluginCall call) {
        String domainRaw = call.getString("domain", call.getString("url", ""));
        String domain = VexzhaCookieActivity.normalizeDomain(domainRaw);
        SharedPreferences prefs = getContext().getSharedPreferences(VexzhaCookieActivity.PREFS_NAME, Context.MODE_PRIVATE);
        String cookieHeader = !domain.isEmpty() ? prefs.getString(domain, "") : "";
        if ((cookieHeader == null || cookieHeader.isEmpty()) && domain.contains(".")) {
            int dot = domain.indexOf('.');
            while (dot > 0) {
                String parent = domain.substring(dot + 1);
                if (!parent.contains(".")) break;
                cookieHeader = prefs.getString(parent, "");
                if (cookieHeader != null && !cookieHeader.isEmpty()) break;
                dot = domain.indexOf('.', dot + 1);
            }
        }
        if (cookieHeader == null) cookieHeader = "";
        int count = VexzhaCookieActivity.countCookies(cookieHeader);
        JSObject out = new JSObject();
        out.put("ok", true);
        out.put("domain", domain);
        out.put("cookies", cookieHeader);
        out.put("cookieHeader", cookieHeader);
        out.put("cookieCount", count);
        out.put("hasCookies", count > 0);
        call.resolve(out);
    }

    @PluginMethod
    public void listCookieDomains(PluginCall call) {
        SharedPreferences prefs = getContext().getSharedPreferences(VexzhaCookieActivity.PREFS_NAME, Context.MODE_PRIVATE);
        SharedPreferences meta = getContext().getSharedPreferences(VexzhaCookieActivity.META_PREFS_NAME, Context.MODE_PRIVATE);
        JSArray arr = new JSArray();
        JSArray details = new JSArray();
        for (Map.Entry<String, ?> entry : prefs.getAll().entrySet()) {
            String domain = entry.getKey();
            String val = entry.getValue() != null ? entry.getValue().toString() : "";
            int count = VexzhaCookieActivity.countCookies(val);
            if (count <= 0) continue;
            arr.put(domain);
            JSObject row = new JSObject();
            row.put("domain", domain);
            row.put("cookieCount", count);
            row.put("updatedAt", meta.getLong(domain, 0L));
            details.put(row);
        }
        JSObject out = new JSObject();
        out.put("ok", true);
        out.put("domains", arr);
        out.put("domainDetails", details);
        call.resolve(out);
    }

    @PluginMethod
    public void clearSavedCookies(PluginCall call) {
        String rawDomain = call.getString("domain", "");
        SharedPreferences prefs = getContext().getSharedPreferences(VexzhaCookieActivity.PREFS_NAME, Context.MODE_PRIVATE);
        SharedPreferences meta = getContext().getSharedPreferences(VexzhaCookieActivity.META_PREFS_NAME, Context.MODE_PRIVATE);
        if (rawDomain == null || rawDomain.trim().isEmpty() || "*".equals(rawDomain.trim())) {
            prefs.edit().clear().apply();
            meta.edit().clear().apply();
            try {
                CookieManager cm = CookieManager.getInstance();
                cm.removeAllCookies(null);
                cm.flush();
            } catch (Throwable ignored) {}
        } else {
            String norm = VexzhaCookieActivity.normalizeDomain(rawDomain);
            prefs.edit().remove(norm).apply();
            meta.edit().remove(norm).apply();
        }
        JSObject out = new JSObject();
        out.put("ok", true);
        out.put("cleared", true);
        call.resolve(out);
    }

    @PluginMethod
    public void pickSaveDirectory(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
        try {
            startActivityForResult(call, intent, "onPickDirResult");
        } catch (ActivityNotFoundException | SecurityException e) {
            call.reject("No directory picker available: " + Sanitizer.redactThrowable(e));
        } catch (Throwable e) {
            call.reject("Cannot launch directory picker: " + Sanitizer.redactThrowable(e));
        }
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
        if (act != null && !act.isFinishing() && !act.isDestroyed()) {
            act.runOnUiThread(() -> {
                if (act.isFinishing() || act.isDestroyed()) return;
                try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                        act.setRecentsScreenshotEnabled(!hidden);
                    } else if (act.getWindow() != null) {
                        if (hidden) {
                            act.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
                        } else {
                            act.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
                        }
                    }
                } catch (Throwable ignored) {}
            });
        }
        JSObject out = new JSObject();
        out.put("ok", true);
        call.resolve(out);
    }

    @PluginMethod
    public void generateVideoThumbnail(PluginCall call) {
        String target = call.getString("uri", call.getString("path", ""));
        if (target == null || target.trim().isEmpty()) {
            call.reject("uri or path required");
            return;
        }
        final String cleanTarget = target.trim();
        executor.execute(() -> {
            Context ctx = getContext();
            if (ctx == null) {
                call.reject("Context unavailable");
                return;
            }
            MediaMetadataRetriever mmr = new MediaMetadataRetriever();
            ParcelFileDescriptor pfd = null;
            try {
                File dir = new File(ctx.getCacheDir(), "thumbs");
                if (!dir.exists()) dir.mkdirs();
                File outThumb = new File(dir, Math.abs(cleanTarget.hashCode()) + ".jpg");
                if (!outThumb.exists()) {
                    if (cleanTarget.startsWith("content://")) {
                        pfd = ctx.getContentResolver().openFileDescriptor(Uri.parse(cleanTarget), "r");
                        if (pfd != null) mmr.setDataSource(pfd.getFileDescriptor());
                    } else if (cleanTarget.startsWith("file://")) {
                        mmr.setDataSource(Uri.parse(cleanTarget).getPath());
                    } else {
                        mmr.setDataSource(cleanTarget);
                    }
                    Bitmap frame = mmr.getFrameAtTime(1_000_000L, MediaMetadataRetriever.OPTION_CLOSEST_SYNC);
                    if (frame != null) {
                        try (FileOutputStream fos = new FileOutputStream(outThumb)) {
                            frame.compress(Bitmap.CompressFormat.JPEG, 80, fos);
                        }
                        frame.recycle();
                    }
                }
                JSObject out = new JSObject();
                out.put("ok", outThumb.exists());
                out.put("thumbUri", outThumb.exists() ? Uri.fromFile(outThumb).toString() : "");
                out.put("thumbPath", outThumb.getAbsolutePath());
                call.resolve(out);
            } catch (Throwable e) {
                call.reject("Thumbnail failed: " + Sanitizer.redactThrowable(e));
            } finally {
                try { mmr.release(); } catch (Exception ignored) {}
                try { if (pfd != null) pfd.close(); } catch (Exception ignored) {}
            }
        });
    }

    @PluginMethod
    public void dumpDiagnosticLog(PluginCall call) {
        executor.execute(() -> {
            Context ctx = getContext();
            if (ctx == null) {
                call.reject("Context unavailable");
                return;
            }
            try {
                StringBuilder sb = new StringBuilder();
                sb.append("Vexzha Diagnostic Report\n");
                sb.append("Device: ").append(Build.MANUFACTURER).append(" ").append(Build.MODEL).append("\n");
                sb.append("Android SDK: ").append(Build.VERSION.SDK_INT).append(" (").append(Build.VERSION.RELEASE).append(")\n");
                sb.append("Max Heap MB: ").append(Runtime.getRuntime().maxMemory() / (1024 * 1024)).append("\n");
                sb.append("Engine Ready: ").append(VexzhaEnginePlugin.isReady()).append("\n");
                String engErr = VexzhaEnginePlugin.getInitError();
                if (engErr != null && !engErr.isEmpty()) {
                    sb.append("Engine Init Error: ").append(engErr).append("\n");
                }

                File lastCrash = new File(new File(ctx.getFilesDir(), "logs"), "last_crash.txt");
                if (lastCrash.exists()) {
                    sb.append("\n--- Last Crash ---\n");
                    sb.append(new String(java.nio.file.Files.readAllBytes(lastCrash.toPath()), StandardCharsets.UTF_8));
                }

                String redacted = Sanitizer.redactDiagnostic(sb.toString());
                String name = "vexzha-diag-" + System.currentTimeMillis() + ".txt";
                Publisher.PublishRequest req = new Publisher.PublishRequest(
                    name, "text/plain", "text/plain", Sanitizer.BUCKET_DOCUMENTS, "", false
                );
                Publisher.SavedResult saved = Publisher.publishBytes(
                    ctx, "diag_" + System.nanoTime(), redacted.getBytes(StandardCharsets.UTF_8), req
                );
                JSObject out = new JSObject();
                out.put("ok", true);
                out.put("path", saved.uri.toString());
                out.put("uri", saved.uri.toString());
                out.put("displayPath", saved.displayPath);
                call.resolve(out);
            } catch (Throwable e) {
                call.reject("Diagnostic dump failed: " + Sanitizer.redactThrowable(e));
            }
        });
    }
}
