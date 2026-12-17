package com.vexzha.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;
import android.webkit.CookieManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import okhttp3.Cache;
import okhttp3.Dispatcher;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okio.BufferedSource;

public final class VxImageProxy {
    public static final String MOBILE_UA =
        "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Mobile Safari/537.36";
    // minSdk 26: omit image/avif so WebView/Skia never receives unrenderable AVIF frames
    public static final String SAFE_ACCEPT =
        "image/webp,image/apng,image/png,image/jpeg,image/*,*/*;q=0.8";

    private static volatile OkHttpClient sharedClient;

    private VxImageProxy() {}

    public static OkHttpClient getClient(Context ctx) {
        if (sharedClient == null) {
            synchronized (VxImageProxy.class) {
                if (sharedClient == null) {
                    File cacheDir = new File(ctx.getApplicationContext().getCacheDir(), "vximg_cache");
                    if (!cacheDir.exists()) cacheDir.mkdirs();
                    Dispatcher dispatcher = new Dispatcher(Executors.newFixedThreadPool(4));
                    dispatcher.setMaxRequests(4);
                    dispatcher.setMaxRequestsPerHost(4);

                    sharedClient = new OkHttpClient.Builder()
                        .cache(new Cache(cacheDir, 40L * 1024L * 1024L))
                        .dispatcher(dispatcher)
                        .connectTimeout(15, TimeUnit.SECONDS)
                        .readTimeout(25, TimeUnit.SECONDS)
                        .followRedirects(true)
                        .addNetworkInterceptor(chain -> {
                            Response resp = chain.proceed(chain.request());
                            String ct = resp.header("Content-Type", "");
                            String cleanCt = ct != null ? ct.split(";", 2)[0].trim().toLowerCase(Locale.US) : "";
                            if (resp.isSuccessful()
                                    && !cleanCt.startsWith("image/")
                                    && !"application/octet-stream".equals(cleanCt)
                                    && !"binary/octet-stream".equals(cleanCt)
                                    && !cleanCt.isEmpty()) {
                                return resp.newBuilder()
                                    .header("Cache-Control", "no-store")
                                    .removeHeader("Pragma")
                                    .removeHeader("Expires")
                                    .build();
                            }
                            return resp;
                        })
                        .build();
                }
            }
        }
        return sharedClient;
    }

    private static boolean hostMatches(String host, String suffix) {
        return host.equals(suffix) || host.endsWith("." + suffix);
    }

    public static String resolveCookieForUrl(Context ctx, String targetUrl) {
        StringBuilder sb = new StringBuilder();
        try {
            String wv = CookieManager.getInstance().getCookie(targetUrl);
            if (wv != null && !wv.trim().isEmpty()) {
                sb.append(wv.trim());
            }
        } catch (Exception ignored) {}
        try {
            Uri u = Uri.parse(targetUrl);
            String host = u.getHost() != null ? u.getHost().toLowerCase(Locale.US) : "";
            if (!host.isEmpty()) {
                SharedPreferences prefs = ctx.getApplicationContext()
                    .getSharedPreferences("vexzha_cookies", Context.MODE_PRIVATE);
                String saved = prefs.getString(host, "");
                if ((saved == null || saved.isEmpty()) && host.startsWith("www.")) {
                    saved = prefs.getString(host.substring(4), "");
                }
                if ((saved == null || saved.isEmpty())) {
                    int dot = host.indexOf('.');
                    while (dot > 0) {
                        String parent = host.substring(dot + 1);
                        if (!parent.contains(".")) break;
                        saved = prefs.getString(parent, "");
                        if (saved != null && !saved.isEmpty()) break;
                        dot = host.indexOf('.', dot + 1);
                    }
                }
                if (saved != null && !saved.trim().isEmpty()) {
                    if (sb.length() > 0) sb.append("; ");
                    sb.append(saved.trim());
                }
            }
        } catch (Exception ignored) {}
        return sb.toString();
    }

    public static Request buildImageRequest(Context ctx, String targetUrl, String referer, String userAgent) {
        Uri parsed = Uri.parse(targetUrl);
        String host = parsed.getHost() != null ? parsed.getHost().toLowerCase(Locale.US) : "";
        String ua = (userAgent != null && !userAgent.trim().isEmpty()) ? userAgent.trim() : MOBILE_UA;

        Request.Builder rb = new Request.Builder()
            .url(targetUrl)
            .header("User-Agent", ua)
            .header("Accept", SAFE_ACCEPT);

        boolean isGoogleCdn = hostMatches(host, "ggpht.com")
            || hostMatches(host, "ytimg.com")
            || hostMatches(host, "googleusercontent.com");
        boolean isPixivCdn = hostMatches(host, "pximg.net");
        boolean isSocialCdn = hostMatches(host, "fbcdn.net")
            || hostMatches(host, "cdninstagram.com")
            || hostMatches(host, "tiktokcdn.com")
            || hostMatches(host, "tiktokcdn-us.com")
            || hostMatches(host, "tiktokcdn-eu.com");

        if (isGoogleCdn) {
            // Google CDNs reject or degrade with mismatched Referer/Origin
            rb.removeHeader("Referer");
            rb.removeHeader("Origin");
        } else if (isPixivCdn) {
            rb.header("Referer", "https://www.pixiv.net/");
            rb.removeHeader("Origin");
        } else if (isSocialCdn) {
            rb.header("User-Agent", MOBILE_UA);
            rb.removeHeader("Origin");
        } else if (referer != null && (referer.startsWith("http://") || referer.startsWith("https://"))) {
            rb.header("Referer", referer);
            rb.removeHeader("Origin");
        }

        String cookie = resolveCookieForUrl(ctx, targetUrl);
        if (!cookie.isEmpty() && !isGoogleCdn) {
            rb.header("Cookie", cookie);
        }
        return rb.build();
    }

    public static String verifyImageMime(byte[] head, String contentType) {
        String cleanCt = contentType != null
            ? contentType.split(";", 2)[0].trim().toLowerCase(Locale.US)
            : "";
        if (cleanCt.startsWith("image/")) {
            return cleanCt;
        }
        boolean allowMagicSniff = cleanCt.isEmpty()
            || "application/octet-stream".equals(cleanCt)
            || "binary/octet-stream".equals(cleanCt);
        if (!allowMagicSniff || head == null) {
            return null;
        }
        if (head.length >= 12) {
            if ((head[0] & 0xFF) == 0x89 && head[1] == 0x50 && head[2] == 0x4E && head[3] == 0x47) return "image/png";
            if ((head[0] & 0xFF) == 0xFF && (head[1] & 0xFF) == 0xD8 && (head[2] & 0xFF) == 0xFF) return "image/jpeg";
            if (head[0] == 0x47 && head[1] == 0x49 && head[2] == 0x46 && head[3] == 0x38) return "image/gif";
            if (head[0] == 0x52 && head[1] == 0x49 && head[2] == 0x46 && head[3] == 0x46
                    && head[8] == 0x57 && head[9] == 0x45 && head[10] == 0x42 && head[11] == 0x50) {
                return "image/webp";
            }
        }
        if (head.length >= 4) {
            String prefix = new String(head, 0, Math.min(32, head.length), StandardCharsets.UTF_8)
                .trim().toLowerCase(Locale.US);
            if (prefix.startsWith("<svg") || prefix.contains("<svg")) return "image/svg+xml";
        }
        return null;
    }

    public static boolean isProxyRequest(WebResourceRequest request) {
        if (request == null || request.getUrl() == null) return false;
        Uri uri = request.getUrl();
        String host = uri.getHost() != null ? uri.getHost().toLowerCase(Locale.US) : "";
        String path = uri.getPath() != null ? uri.getPath() : "";
        return ("localhost".equals(host) || "127.0.0.1".equals(host)) && "/_vximg".equals(path);
    }

    public static WebResourceResponse intercept(Context ctx, WebResourceRequest request) {
        Uri uri = request.getUrl();
        String targetUrl = uri.getQueryParameter("u");
        if (targetUrl == null || targetUrl.trim().isEmpty()) {
            return errorResponse(400, "Missing u parameter");
        }
        targetUrl = targetUrl.trim();
        if (!targetUrl.startsWith("http://") && !targetUrl.startsWith("https://")) {
            return errorResponse(400, "Unsupported scheme");
        }
        String referer = uri.getQueryParameter("r");
        if (referer == null || referer.isEmpty()) {
            referer = uri.getQueryParameter("referer");
        }

        Response resp = null;
        try {
            Request okReq = buildImageRequest(ctx, targetUrl, referer, null);
            resp = getClient(ctx).newCall(okReq).execute();
            if (!resp.isSuccessful() || resp.body() == null) {
                int code = resp.code();
                resp.close();
                return errorResponse(502, "Upstream HTTP " + code);
            }

            BufferedSource source = resp.body().source();
            source.request(32);
            int peekLen = (int) Math.min(32L, source.getBuffer().size());
            byte[] head = source.getBuffer().clone().readByteArray(peekLen);
            String verifiedMime = verifyImageMime(head, resp.header("Content-Type"));
            if (verifiedMime == null) {
                resp.close();
                return errorResponse(502, "Rejected non-image payload");
            }

            final Response closeableResp = resp;
            InputStream stream = new FilterInputStream(source.inputStream()) {
                @Override
                public void close() throws IOException {
                    try {
                        super.close();
                    } finally {
                        closeableResp.close();
                    }
                }
            };

            Map<String, String> headers = new HashMap<>();
            headers.put("Access-Control-Allow-Origin", "*");
            headers.put("Cache-Control", "public, max-age=86400");
            return new WebResourceResponse(verifiedMime, null, 200, "OK", headers, stream);
        } catch (Exception e) {
            if (resp != null) {
                try { resp.close(); } catch (Exception ignored) {}
            }
            return errorResponse(502, "Proxy error");
        }
    }

    private static WebResourceResponse errorResponse(int statusCode, String message) {
        byte[] body = (message != null ? message : "Bad Gateway").getBytes(StandardCharsets.UTF_8);
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-store");
        return new WebResourceResponse(
            "text/plain",
            "utf-8",
            statusCode,
            statusCode == 400 ? "Bad Request" : "Bad Gateway",
            headers,
            new ByteArrayInputStream(body)
        );
    }
}
