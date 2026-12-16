package com.vexzha.app;

import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.pdf.PdfDocument;
import android.graphics.pdf.PdfRenderer;
import android.media.MediaCodec;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.media.MediaMuxer;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.util.Base64;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.util.Arrays;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@CapacitorPlugin(name = "VexzhaMedia")
public class VexzhaMediaPlugin extends Plugin {
    private final ExecutorService executor = Executors.newCachedThreadPool();

    private static byte[] decodeBase64Payload(String raw) {
        String clean = raw == null ? "" : raw;
        int comma = clean.indexOf(',');
        if (clean.startsWith("data:") && comma > 0) {
            clean = clean.substring(comma + 1);
        }
        return Base64.decode(clean, Base64.DEFAULT);
    }

    private ParcelFileDescriptor openInputPfd(String srcPath, String base64, String ext, File[] tempOut) throws IOException {
        if (base64 != null && !base64.isEmpty()) {
            byte[] bytes = decodeBase64Payload(base64);
            File tmp = File.createTempFile("vx_in_", ext, getContext().getCacheDir());
            try (FileOutputStream fos = new FileOutputStream(tmp)) {
                fos.write(bytes);
            }
            tempOut[0] = tmp;
            return ParcelFileDescriptor.open(tmp, ParcelFileDescriptor.MODE_READ_ONLY);
        }
        if (srcPath != null && srcPath.startsWith("content://")) {
            ParcelFileDescriptor pfd = getContext().getContentResolver().openFileDescriptor(Uri.parse(srcPath), "r");
            if (pfd == null) throw new IOException("Cannot open content URI");
            return pfd;
        }
        String filePath = (srcPath != null && srcPath.startsWith("file://"))
            ? Uri.parse(srcPath).getPath()
            : srcPath;
        if (filePath == null || filePath.isEmpty()) {
            throw new IOException("path or base64 required");
        }
        return ParcelFileDescriptor.open(new File(filePath), ParcelFileDescriptor.MODE_READ_ONLY);
    }

    @PluginMethod
    public void extractAudio(PluginCall call) {
        String srcPath = call.getString("path", "");
        String b64 = call.getString("base64", "");
        if (srcPath.isEmpty() && b64.isEmpty()) {
            call.reject("path or base64 required");
            return;
        }
        executor.execute(() -> {
            MediaExtractor extractor = new MediaExtractor();
            MediaMuxer muxer = null;
            ParcelFileDescriptor pfd = null;
            File[] tempIn = new File[1];
            File outFile = null;
            try {
                pfd = openInputPfd(srcPath, b64, ".mp4", tempIn);
                extractor.setDataSource(pfd.getFileDescriptor());
                int audioTrack = -1;
                MediaFormat format = null;
                for (int i = 0; i < extractor.getTrackCount(); i++) {
                    MediaFormat f = extractor.getTrackFormat(i);
                    String mime = f.getString(MediaFormat.KEY_MIME);
                    if (mime != null && mime.startsWith("audio/")) {
                        audioTrack = i;
                        format = f;
                        break;
                    }
                }
                if (audioTrack < 0 || format == null) {
                    call.reject("No audio track found in video");
                    return;
                }
                extractor.selectTrack(audioTrack);
                outFile = new File(getContext().getCacheDir(), "vexzha_audio_" + System.currentTimeMillis() + ".m4a");
                muxer = new MediaMuxer(outFile.getAbsolutePath(), MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4);
                int muxTrack = muxer.addTrack(format);
                muxer.start();

                ByteBuffer buf = ByteBuffer.allocate(256 * 1024);
                MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
                boolean wroteSample = false;
                while (true) {
                    int size = extractor.readSampleData(buf, 0);
                    if (size < 0) break;
                    info.offset = 0;
                    info.size = size;
                    info.presentationTimeUs = extractor.getSampleTime();
                    info.flags = extractor.getSampleFlags();
                    muxer.writeSampleData(muxTrack, buf, info);
                    wroteSample = true;
                    extractor.advance();
                }
                if (wroteSample) muxer.stop();

                byte[] bytes = java.nio.file.Files.readAllBytes(outFile.toPath());
                String outName = "vexzha_audio_" + System.currentTimeMillis() + ".m4a";
                MediaPaths.SavedResult saved = MediaPaths.writeBytesWithResult(getContext(), outName, "audio/mp4", bytes, false);
                VexzhaNotifications.showComplete(getContext(), 6101, saved.filename, saved.displayPath, saved.uri, saved.mime);

                JSObject out = new JSObject();
                out.put("ok", true);
                out.put("filename", saved.filename);
                out.put("uri", saved.uri.toString());
                out.put("displayPath", saved.displayPath);
                out.put("mime", saved.mime);
                out.put("bytes", bytes.length);
                call.resolve(out);
            } catch (Exception e) {
                call.reject("Native audio extract failed: " + e.getMessage());
            } finally {
                try { if (muxer != null) muxer.release(); } catch (Exception ignored) {}
                extractor.release();
                try { if (pfd != null) pfd.close(); } catch (Exception ignored) {}
                if (outFile != null && outFile.exists()) outFile.delete();
                if (tempIn[0] != null && tempIn[0].exists()) tempIn[0].delete();
            }
        });
    }

    @PluginMethod
    public void transcodeVideo(PluginCall call) {
        String srcPath = call.getString("path", "");
        String b64 = call.getString("base64", "");
        if (srcPath.isEmpty() && b64.isEmpty()) {
            call.reject("path or base64 required");
            return;
        }
        executor.execute(() -> {
            MediaExtractor extractor = new MediaExtractor();
            MediaMuxer muxer = null;
            ParcelFileDescriptor pfd = null;
            File[] tempIn = new File[1];
            File outFile = null;
            try {
                pfd = openInputPfd(srcPath, b64, ".mp4", tempIn);
                extractor.setDataSource(pfd.getFileDescriptor());
                outFile = new File(getContext().getCacheDir(), "vexzha_remux_" + System.currentTimeMillis() + ".mp4");
                muxer = new MediaMuxer(outFile.getAbsolutePath(), MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4);

                int count = extractor.getTrackCount();
                int[] trackMap = new int[count];
                Arrays.fill(trackMap, -1);
                int addedTracks = 0;
                for (int i = 0; i < count; i++) {
                    MediaFormat f = extractor.getTrackFormat(i);
                    String mime = f.getString(MediaFormat.KEY_MIME);
                    if (mime != null && (mime.startsWith("video/") || mime.startsWith("audio/"))) {
                        try {
                            trackMap[i] = muxer.addTrack(f);
                            extractor.selectTrack(i);
                            addedTracks++;
                        } catch (Exception ignored) {
                            trackMap[i] = -1;
                        }
                    }
                }
                if (addedTracks == 0) {
                    call.reject("No compatible video/audio tracks found");
                    return;
                }

                muxer.start();
                ByteBuffer buf = ByteBuffer.allocate(512 * 1024);
                MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
                boolean wroteSample = false;
                while (true) {
                    int idx = extractor.getSampleTrackIndex();
                    if (idx < 0) break;
                    if (idx >= trackMap.length || trackMap[idx] < 0) {
                        extractor.advance();
                        continue;
                    }
                    int size = extractor.readSampleData(buf, 0);
                    if (size < 0) break;
                    info.offset = 0;
                    info.size = size;
                    info.presentationTimeUs = extractor.getSampleTime();
                    info.flags = extractor.getSampleFlags();
                    muxer.writeSampleData(trackMap[idx], buf, info);
                    wroteSample = true;
                    extractor.advance();
                }
                if (wroteSample) muxer.stop();

                byte[] bytes = java.nio.file.Files.readAllBytes(outFile.toPath());
                String outName = "vexzha_video_" + System.currentTimeMillis() + ".mp4";
                MediaPaths.SavedResult saved = MediaPaths.writeBytesWithResult(getContext(), outName, "video/mp4", bytes, true);
                VexzhaNotifications.showComplete(getContext(), 6102, saved.filename, saved.displayPath, saved.uri, saved.mime);

                JSObject out = new JSObject();
                out.put("ok", true);
                out.put("filename", saved.filename);
                out.put("uri", saved.uri.toString());
                out.put("displayPath", saved.displayPath);
                out.put("mime", saved.mime);
                out.put("bytes", bytes.length);
                call.resolve(out);
            } catch (Exception e) {
                call.reject("Native video remux failed: " + e.getMessage());
            } finally {
                try { if (muxer != null) muxer.release(); } catch (Exception ignored) {}
                extractor.release();
                try { if (pfd != null) pfd.close(); } catch (Exception ignored) {}
                if (outFile != null && outFile.exists()) outFile.delete();
                if (tempIn[0] != null && tempIn[0].exists()) tempIn[0].delete();
            }
        });
    }

    @PluginMethod
    public void renderPdfPages(PluginCall call) {
        String b64 = call.getString("base64", "");
        String srcPath = call.getString("path", "");
        double scale = Math.max(0.5, Math.min(4.0, call.getDouble("scale", 2.0)));
        if (b64.isEmpty() && srcPath.isEmpty()) {
            call.reject("base64 or path required");
            return;
        }
        executor.execute(() -> {
            File[] tempIn = new File[1];
            ParcelFileDescriptor pfd = null;
            PdfRenderer renderer = null;
            try {
                pfd = openInputPfd(srcPath, b64, ".pdf", tempIn);
                renderer = new PdfRenderer(pfd);
                int count = renderer.getPageCount();
                JSArray pagesArr = new JSArray();
                MediaPaths.SavedResult firstSaved = null;

                for (int i = 0; i < count; i++) {
                    PdfRenderer.Page page = renderer.openPage(i);
                    int w = Math.max(1, Math.min(4096, (int) Math.round(page.getWidth() * scale)));
                    int h = Math.max(1, Math.min(4096, (int) Math.round(page.getHeight() * scale)));
                    Bitmap bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
                    bmp.eraseColor(android.graphics.Color.WHITE);
                    page.render(bmp, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY);
                    page.close();

                    ByteArrayOutputStream baos = new ByteArrayOutputStream();
                    bmp.compress(Bitmap.CompressFormat.PNG, 95, baos);
                    bmp.recycle();
                    byte[] png = baos.toByteArray();
                    MediaPaths.SavedResult saved = MediaPaths.writeBytesWithResult(getContext(), "vexzha_page_" + (i + 1) + ".png", "image/png", png, true);
                    if (firstSaved == null) firstSaved = saved;
                    if (i < 12) pagesArr.put(Base64.encodeToString(png, Base64.NO_WRAP));
                }

                if (firstSaved != null) {
                    VexzhaNotifications.showComplete(getContext(), 6103, count + " rendered page(s)", "Pictures/Vexzha/", firstSaved.uri, firstSaved.mime);
                }

                JSObject out = new JSObject();
                out.put("ok", true);
                out.put("count", count);
                out.put("pages", pagesArr);
                out.put("displayPath", "Pictures/Vexzha/");
                out.put("uri", firstSaved != null ? firstSaved.uri.toString() : "");
                out.put("mime", "image/png");
                call.resolve(out);
            } catch (Exception e) {
                call.reject("PdfRenderer failed: " + e.getMessage());
            } finally {
                try { if (renderer != null) renderer.close(); } catch (Exception ignored) {}
                try { if (pfd != null) pfd.close(); } catch (Exception ignored) {}
                if (tempIn[0] != null && tempIn[0].exists()) tempIn[0].delete();
            }
        });
    }

    @PluginMethod
    public void compressPdf(PluginCall call) {
        String srcPath = call.getString("path", "");
        String b64 = call.getString("base64", "");
        int quality = Math.max(30, Math.min(95, call.getInt("quality", 60)));
        if (srcPath.isEmpty() && b64.isEmpty()) {
            call.reject("path or base64 required");
            return;
        }
        executor.execute(() -> {
            File[] tempIn = new File[1];
            ParcelFileDescriptor pfd = null;
            PdfRenderer renderer = null;
            PdfDocument outDoc = null;
            try {
                pfd = openInputPfd(srcPath, b64, ".pdf", tempIn);
                renderer = new PdfRenderer(pfd);
                outDoc = new PdfDocument();
                int count = renderer.getPageCount();
                for (int i = 0; i < count; i++) {
                    PdfRenderer.Page page = renderer.openPage(i);
                    int w = Math.max(1, Math.min(2400, page.getWidth()));
                    int h = Math.max(1, Math.min(2400, page.getHeight()));
                    Bitmap bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
                    bmp.eraseColor(android.graphics.Color.WHITE);
                    page.render(bmp, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY);
                    page.close();

                    ByteArrayOutputStream jpegStream = new ByteArrayOutputStream();
                    bmp.compress(Bitmap.CompressFormat.JPEG, quality, jpegStream);
                    bmp.recycle();
                    byte[] jpgBytes = jpegStream.toByteArray();
                    Bitmap compact = BitmapFactory.decodeByteArray(jpgBytes, 0, jpgBytes.length);
                    if (compact != null) {
                        PdfDocument.PageInfo info = new PdfDocument.PageInfo.Builder(compact.getWidth(), compact.getHeight(), i + 1).create();
                        PdfDocument.Page outPage = outDoc.startPage(info);
                        outPage.getCanvas().drawBitmap(compact, 0f, 0f, null);
                        outDoc.finishPage(outPage);
                        compact.recycle();
                    }
                }

                ByteArrayOutputStream pdfBytes = new ByteArrayOutputStream();
                outDoc.writeTo(pdfBytes);
                String outName = "vexzha_compressed_" + System.currentTimeMillis() + ".pdf";
                byte[] finalBytes = pdfBytes.toByteArray();
                MediaPaths.SavedResult saved = MediaPaths.writeBytesWithResult(getContext(), outName, "application/pdf", finalBytes, false);
                VexzhaNotifications.showComplete(getContext(), 6104, saved.filename, saved.displayPath, saved.uri, saved.mime);

                JSObject out = new JSObject();
                out.put("ok", true);
                out.put("filename", saved.filename);
                out.put("uri", saved.uri.toString());
                out.put("displayPath", saved.displayPath);
                out.put("mime", saved.mime);
                out.put("bytes", finalBytes.length);
                call.resolve(out);
            } catch (Exception e) {
                call.reject("PDF compression failed: " + e.getMessage());
            } finally {
                try { if (outDoc != null) outDoc.close(); } catch (Exception ignored) {}
                try { if (renderer != null) renderer.close(); } catch (Exception ignored) {}
                try { if (pfd != null) pfd.close(); } catch (Exception ignored) {}
                if (tempIn[0] != null && tempIn[0].exists()) tempIn[0].delete();
            }
        });
    }
}
