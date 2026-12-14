package com.vexzha.app;

import android.graphics.Bitmap;
import android.graphics.pdf.PdfRenderer;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.util.Iterator;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;

@CapacitorPlugin(name = "VexzhaNative")
public class VexzhaNativePlugin extends Plugin {
    private final ExecutorService executor = Executors.newCachedThreadPool();
    private final OkHttpClient http = new OkHttpClient.Builder()
        .connectTimeout(20, TimeUnit.SECONDS)
        .readTimeout(120, TimeUnit.SECONDS)
        .followRedirects(true)
        .build();

    @PluginMethod
    public void httpRequest(PluginCall call) {
        String url = call.getString("url", "");
        if (url.isEmpty()) {
            call.reject("url is required");
            return;
        }
        String method = call.getString("method", "GET").toUpperCase();
        JSObject headersObj = call.getObject("headers", new JSObject());
        String bodyStr = call.getString("body", null);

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

                try (Response resp = http.newCall(rb.build()).execute()) {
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
    public void renderPdfPages(PluginCall call) {
        String b64 = call.getString("base64", "");
        String fmt = call.getString("format", "jpg");
        executor.execute(() -> {
            File tmp = null;
            try {
                byte[] pdfBytes = Base64.decode(b64, Base64.DEFAULT);
                tmp = File.createTempFile("vx_pdf_", ".pdf", getContext().getCacheDir());
                try (FileOutputStream fos = new FileOutputStream(tmp)) {
                    fos.write(pdfBytes);
                }
                ParcelFileDescriptor pfd = ParcelFileDescriptor.open(tmp, ParcelFileDescriptor.MODE_READ_ONLY);
                PdfRenderer renderer = new PdfRenderer(pfd);
                int count = renderer.getPageCount();
                Bitmap.CompressFormat compressFmt = "png".equalsIgnoreCase(fmt)
                    ? Bitmap.CompressFormat.PNG
                    : Bitmap.CompressFormat.JPEG;
                String ext = "png".equalsIgnoreCase(fmt) ? "png" : "jpg";
                String mime = "png".equalsIgnoreCase(fmt) ? "image/png" : "image/jpeg";

                for (int i = 0; i < count; i++) {
                    PdfRenderer.Page page = renderer.openPage(i);
                    Bitmap bmp = Bitmap.createBitmap(page.getWidth() * 2, page.getHeight() * 2, Bitmap.Config.ARGB_8888);
                    page.render(bmp, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY);
                    page.close();

                    ByteArrayOutputStream baos = new ByteArrayOutputStream();
                    bmp.compress(compressFmt, 92, baos);
                    bmp.recycle();
                    MediaPaths.writeBytesToDownloads(getContext(), "vexzha_page_" + (i + 1) + "." + ext, mime, baos.toByteArray());
                }
                renderer.close();
                pfd.close();

                JSObject out = new JSObject();
                out.put("ok", true);
                out.put("pages", count);
                out.put("dir", "Download/Vexzha");
                call.resolve(out);
            } catch (Exception e) {
                call.reject("PdfRenderer failed: " + e.getMessage());
            } finally {
                if (tmp != null && tmp.exists()) tmp.delete();
            }
        });
    }
}
