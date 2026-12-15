package com.vexzha.app;

import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.pdf.PdfDocument;
import android.graphics.pdf.PdfRenderer;
import android.media.MediaCodec;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.media.MediaMuxer;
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
import java.nio.ByteBuffer;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@CapacitorPlugin(name = "VexzhaMedia")
public class VexzhaMediaPlugin extends Plugin {
    private final ExecutorService executor = Executors.newCachedThreadPool();

    @PluginMethod
    public void extractAudio(PluginCall call) {
        String srcPath = call.getString("path", "");
        if (srcPath.isEmpty()) {
            call.reject("path required");
            return;
        }
        executor.execute(() -> {
            MediaExtractor extractor = new MediaExtractor();
            MediaMuxer muxer = null;
            try {
                extractor.setDataSource(srcPath);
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
                File outFile = new File(getContext().getCacheDir(), "vexzha_audio_" + System.currentTimeMillis() + ".m4a");
                muxer = new MediaMuxer(outFile.getAbsolutePath(), MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4);
                int muxTrack = muxer.addTrack(format);
                muxer.start();

                ByteBuffer buf = ByteBuffer.allocate(256 * 1024);
                MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
                while (true) {
                    int size = extractor.readSampleData(buf, 0);
                    if (size < 0) break;
                    info.offset = 0;
                    info.size = size;
                    info.presentationTimeUs = extractor.getSampleTime();
                    info.flags = extractor.getSampleFlags();
                    muxer.writeSampleData(muxTrack, buf, info);
                    extractor.advance();
                }
                muxer.stop();
                byte[] bytes = java.nio.file.Files.readAllBytes(outFile.toPath());
                String outName = "vexzha_audio_" + System.currentTimeMillis() + ".m4a";
                MediaPaths.writeBytesToDownloads(getContext(), outName, "audio/mp4", bytes);
                outFile.delete();

                JSObject out = new JSObject();
                out.put("ok", true);
                out.put("filename", outName);
                out.put("bytes", bytes.length);
                call.resolve(out);
            } catch (Exception e) {
                call.reject("Native audio extract failed: " + e.getMessage());
            } finally {
                try { if (muxer != null) muxer.release(); } catch (Exception ignored) {}
                extractor.release();
            }
        });
    }

    @PluginMethod
    public void transcodeVideo(PluginCall call) {
        String srcPath = call.getString("path", "");
        if (srcPath.isEmpty()) {
            call.reject("path required");
            return;
        }
        executor.execute(() -> {
            MediaExtractor extractor = new MediaExtractor();
            MediaMuxer muxer = null;
            try {
                extractor.setDataSource(srcPath);
                File outFile = new File(getContext().getCacheDir(), "vexzha_remux_" + System.currentTimeMillis() + ".mp4");
                muxer = new MediaMuxer(outFile.getAbsolutePath(), MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4);
                int count = extractor.getTrackCount();
                int[] trackMap = new int[count];
                for (int i = 0; i < count; i++) {
                    extractor.selectTrack(i);
                    trackMap[i] = muxer.addTrack(extractor.getTrackFormat(i));
                }
                muxer.start();
                ByteBuffer buf = ByteBuffer.allocate(512 * 1024);
                MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
                while (true) {
                    int idx = extractor.getSampleTrackIndex();
                    if (idx < 0) break;
                    int size = extractor.readSampleData(buf, 0);
                    if (size < 0) break;
                    info.offset = 0;
                    info.size = size;
                    info.presentationTimeUs = extractor.getSampleTime();
                    info.flags = extractor.getSampleFlags();
                    muxer.writeSampleData(trackMap[idx], buf, info);
                    extractor.advance();
                }
                muxer.stop();
                byte[] bytes = java.nio.file.Files.readAllBytes(outFile.toPath());
                String outName = "vexzha_video_" + System.currentTimeMillis() + ".mp4";
                MediaPaths.writeBytesToDownloads(getContext(), outName, "video/mp4", bytes);
                outFile.delete();

                JSObject out = new JSObject();
                out.put("ok", true);
                out.put("filename", outName);
                out.put("bytes", bytes.length);
                call.resolve(out);
            } catch (Exception e) {
                call.reject("Native video remux failed: " + e.getMessage());
            } finally {
                try { if (muxer != null) muxer.release(); } catch (Exception ignored) {}
                extractor.release();
            }
        });
    }

    @PluginMethod
    public void renderPdfPages(PluginCall call) {
        String b64 = call.getString("base64", "");
        double scale = call.getDouble("scale", 2.0);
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
                JSArray pagesArr = new JSArray();

                for (int i = 0; i < count; i++) {
                    PdfRenderer.Page page = renderer.openPage(i);
                    int w = Math.max(1, (int) Math.round(page.getWidth() * scale));
                    int h = Math.max(1, (int) Math.round(page.getHeight() * scale));
                    Bitmap bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
                    bmp.eraseColor(android.graphics.Color.WHITE);
                    page.render(bmp, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY);
                    page.close();

                    ByteArrayOutputStream baos = new ByteArrayOutputStream();
                    bmp.compress(Bitmap.CompressFormat.PNG, 95, baos);
                    bmp.recycle();
                    byte[] png = baos.toByteArray();
                    MediaPaths.writeBytesToDownloads(getContext(), "vexzha_page_" + (i + 1) + ".png", "image/png", png);
                    if (i < 12) pagesArr.put(Base64.encodeToString(png, Base64.NO_WRAP));
                }
                renderer.close();
                pfd.close();

                JSObject out = new JSObject();
                out.put("ok", true);
                out.put("count", count);
                out.put("pages", pagesArr);
                call.resolve(out);
            } catch (Exception e) {
                call.reject("PdfRenderer failed: " + e.getMessage());
            } finally {
                if (tmp != null && tmp.exists()) tmp.delete();
            }
        });
    }

    @PluginMethod
    public void compressPdf(PluginCall call) {
        String srcPath = call.getString("path", "");
        int quality = Math.max(30, Math.min(95, call.getInt("quality", 60)));
        if (srcPath.isEmpty()) {
            call.reject("path required");
            return;
        }
        executor.execute(() -> {
            try {
                ParcelFileDescriptor pfd = ParcelFileDescriptor.open(new File(srcPath), ParcelFileDescriptor.MODE_READ_ONLY);
                PdfRenderer renderer = new PdfRenderer(pfd);
                PdfDocument outDoc = new PdfDocument();
                int count = renderer.getPageCount();
                for (int i = 0; i < count; i++) {
                    PdfRenderer.Page page = renderer.openPage(i);
                    Bitmap bmp = Bitmap.createBitmap(page.getWidth(), page.getHeight(), Bitmap.Config.ARGB_8888);
                    bmp.eraseColor(android.graphics.Color.WHITE);
                    page.render(bmp, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY);
                    page.close();

                    ByteArrayOutputStream jpegStream = new ByteArrayOutputStream();
                    bmp.compress(Bitmap.CompressFormat.JPEG, quality, jpegStream);
                    bmp.recycle();
                    Bitmap compact = BitmapFactory.decodeByteArray(jpegStream.toByteArray(), 0, jpegStream.size());

                    PdfDocument.PageInfo info = new PdfDocument.PageInfo.Builder(compact.getWidth(), compact.getHeight(), i + 1).create();
                    PdfDocument.Page outPage = outDoc.startPage(info);
                    outPage.getCanvas().drawBitmap(compact, 0f, 0f, null);
                    outDoc.finishPage(outPage);
                    compact.recycle();
                }
                renderer.close();
                pfd.close();

                ByteArrayOutputStream pdfBytes = new ByteArrayOutputStream();
                outDoc.writeTo(pdfBytes);
                outDoc.close();
                String outName = "vexzha_compressed_" + System.currentTimeMillis() + ".pdf";
                MediaPaths.writeBytesToDownloads(getContext(), outName, "application/pdf", pdfBytes.toByteArray());

                JSObject out = new JSObject();
                out.put("ok", true);
                out.put("filename", outName);
                out.put("bytes", pdfBytes.size());
                call.resolve(out);
            } catch (Exception e) {
                call.reject("PDF compression failed: " + e.getMessage());
            }
        });
    }
}
