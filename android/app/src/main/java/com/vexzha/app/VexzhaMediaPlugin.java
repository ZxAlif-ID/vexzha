package com.vexzha.app;

import android.content.ContentResolver;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.pdf.PdfDocument;
import android.graphics.pdf.PdfRenderer;
import android.media.MediaCodec;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.media.MediaMetadataRetriever;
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
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Iterator;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import okhttp3.Call;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;

@CapacitorPlugin(name = "VexzhaMedia")
public class VexzhaMediaPlugin extends Plugin {
    public static final class MuxIncompatibleException extends IOException {
        public MuxIncompatibleException(String message) {
            super(message);
        }
    }

    private static final ConcurrentHashMap<String, Call> INFLIGHT_CALLS = new ConcurrentHashMap<>();
    private static final ConcurrentHashMap<String, String> CANCEL_REASONS = new ConcurrentHashMap<>();

    private final ExecutorService executor = Executors.newCachedThreadPool();

    @Override
    protected void handleOnDestroy() {
        executor.shutdownNow();
        super.handleOnDestroy();
    }

    public static boolean cancelTaskInternal(Context ctx, String taskId, String reason) {
        if (taskId == null || taskId.trim().isEmpty()) return false;
        String id = taskId.trim();
        String eff = (reason != null && !reason.isEmpty()) ? reason : JobRegistry.REASON_USER_CANCEL;
        boolean wasActive = DownloadForegroundService.isTaskActive("media", id) || INFLIGHT_CALLS.containsKey(id);
        CANCEL_REASONS.put(id, eff);
        Call c = INFLIGHT_CALLS.remove(id);
        if (c != null) {
            c.cancel();
            wasActive = true;
        }
        if (FfmpegRunner.cancel(id)) {
            wasActive = true;
        }
        if (ctx != null) {
            Publisher.deleteTempFilesForTask(ctx, id);
            DownloadForegroundService.release(ctx, "media", id);
            JobRegistry reg = JobRegistry.getInstance(ctx);
            JobRegistry.JobRecord rec = reg.getJob(id);
            if (rec != null && JobRegistry.isActiveState(rec.state)) {
                JobRegistry.JobRecord updated = reg.markCanceled(id, eff);
                DownloadForegroundService.notifyObservers(JobRegistry.buildStatePayload(updated));
                wasActive = true;
            }
        }
        return wasActive;
    }

    @PluginMethod
    public void cancelMux(PluginCall call) {
        cancelMediaTask(call);
    }

    @PluginMethod
    public void cancelMediaTask(PluginCall call) {
        String taskId = call.getString("taskId", "").trim();
        boolean cancelled = cancelTaskInternal(getContext(), taskId, JobRegistry.REASON_USER_CANCEL);
        JSObject out = new JSObject();
        out.put("ok", true);
        out.put("cancelled", cancelled);
        call.resolve(out);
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
        prog.put("engine", engine != null ? engine : "ffmpeg");
        notifyListeners("downloadProgress", prog);
    }

    private static byte[] decodeBase64Payload(String raw) {
        String clean = raw == null ? "" : raw;
        int comma = clean.indexOf(',');
        if (clean.startsWith("data:") && comma > 0) {
            clean = clean.substring(comma + 1);
        }
        return Base64.decode(clean, Base64.DEFAULT);
    }

    private static ParcelFileDescriptor openInputPfd(Context ctx, String srcUriOrPath, String base64, String ext, File[] tempOut) throws IOException {
        if (srcUriOrPath != null && srcUriOrPath.startsWith("content://")) {
            ParcelFileDescriptor pfd = ctx.getContentResolver().openFileDescriptor(Uri.parse(srcUriOrPath), "r");
            if (pfd == null) throw new IOException("Cannot open content URI: " + srcUriOrPath);
            return pfd;
        }
        if (srcUriOrPath != null && !srcUriOrPath.trim().isEmpty()) {
            String filePath = srcUriOrPath.startsWith("file://")
                ? Uri.parse(srcUriOrPath).getPath()
                : srcUriOrPath.trim();
            if (filePath != null && !filePath.isEmpty()) {
                return ParcelFileDescriptor.open(new File(filePath), ParcelFileDescriptor.MODE_READ_ONLY);
            }
        }
        if (base64 != null && !base64.isEmpty()) {
            byte[] bytes = decodeBase64Payload(base64);
            File tmp = File.createTempFile("vx_in_", ext, ctx.getCacheDir());
            try (FileOutputStream fos = new FileOutputStream(tmp)) {
                fos.write(bytes);
            }
            tempOut[0] = tmp;
            return ParcelFileDescriptor.open(tmp, ParcelFileDescriptor.MODE_READ_ONLY);
        }
        throw new IOException("uri, path, or base64 required");
    }

    private static File materializeToTempFile(Context ctx, String srcUriOrPath, String ext, List<File> cleanup) throws IOException {
        if (srcUriOrPath == null || srcUriOrPath.trim().isEmpty()) {
            throw new IOException("Empty input URI/path");
        }
        String clean = srcUriOrPath.trim();
        if (!clean.startsWith("content://")) {
            String path = clean.startsWith("file://") ? Uri.parse(clean).getPath() : clean;
            if (path != null && !path.isEmpty()) {
                File f = new File(path);
                if (f.exists()) return f;
            }
        }
        File tmp = File.createTempFile("vx_stage_", ext, ctx.getCacheDir());
        cleanup.add(tmp);
        Uri uri = Uri.parse(clean);
        byte[] buf = new byte[65536];
        try (InputStream is = ctx.getContentResolver().openInputStream(uri);
             FileOutputStream fos = new FileOutputStream(tmp)) {
            if (is == null) throw new IOException("Cannot open stream for " + clean);
            int n;
            while ((n = is.read(buf)) != -1) {
                fos.write(buf, 0, n);
            }
        }
        return tmp;
    }

    private static Publisher.SavedResult publishTempFile(
        Context ctx,
        File srcFile,
        String filename,
        String mime,
        String subdir,
        String storageTreeUri,
        boolean saveToPhotos
    ) throws IOException {
        String resolvedMime = MediaPaths.inferMime(filename, mime);
        Publisher.PublishRequest req = new Publisher.PublishRequest(
            filename, resolvedMime, resolvedMime, subdir, storageTreeUri, saveToPhotos
        );
        return Publisher.publishStagedFile(ctx, srcFile, req);
    }

    private static JSObject buildSavedResponse(Publisher.SavedResult saved, String engineUsed) {
        JSObject out = new JSObject();
        out.put("ok", true);
        out.put("filename", saved.filename);
        out.put("uri", saved.uri.toString());
        out.put("path", saved.uri.toString());
        out.put("displayPath", saved.displayPath);
        out.put("mime", saved.mime);
        out.put("bytes", saved.bytes);
        if (engineUsed != null) out.put("engine", engineUsed);
        return out;
    }

    private static String firstNonEmpty(String a, String b) {
        if (a != null && !a.trim().isEmpty()) return a.trim();
        if (b != null && !b.trim().isEmpty()) return b.trim();
        return "";
    }

    @PluginMethod
    public void generateVideoThumbnail(PluginCall call) {
        String target = firstNonEmpty(call.getString("uri", ""), call.getString("path", ""));
        if (target.isEmpty()) {
            call.reject("uri or path required");
            return;
        }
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
                File outThumb = new File(dir, Math.abs(target.hashCode()) + ".jpg");
                if (!outThumb.exists()) {
                    if (target.startsWith("content://")) {
                        pfd = ctx.getContentResolver().openFileDescriptor(Uri.parse(target), "r");
                        if (pfd != null) mmr.setDataSource(pfd.getFileDescriptor());
                    } else if (target.startsWith("file://")) {
                        mmr.setDataSource(Uri.parse(target).getPath());
                    } else {
                        mmr.setDataSource(target);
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
    public void muxVideoAudio(PluginCall call) {
        String videoInput = firstNonEmpty(call.getString("videoUri", ""), call.getString("videoPath", ""));
        String audioInput = firstNonEmpty(call.getString("audioUri", ""), call.getString("audioPath", ""));
        String videoUrl = call.getString("videoUrl", "").trim();
        String audioUrl = call.getString("audioUrl", "").trim();
        String audioMimeHint = call.getString("audioMime", "");
        String audioExtHint = call.getString("audioExt", "");
        JSObject headersObj = call.getObject("headers", new JSObject());
        String reqFilename = call.getString("filename", "");
        String taskId = call.getString("taskId", "mux_" + System.nanoTime());
        String subdir = call.getString("subdir", "");
        String storageTreeUri = call.getString("storageTreeUri", "");
        boolean saveToPhotos = call.getBoolean("saveToPhotos", true);
        if ((videoInput.isEmpty() && videoUrl.isEmpty()) || (audioInput.isEmpty() && audioUrl.isEmpty())) {
            call.reject("videoUri/videoUrl and audioUri/audioUrl are required");
            return;
        }

        executor.execute(() -> {
            Context ctx = getContext();
            if (ctx == null) {
                call.reject("Context unavailable");
                return;
            }
            JobRegistry reg = null;
            CANCEL_REASONS.remove(taskId);
            FfmpegRunner.clearCancelFlag(taskId);
            List<File> cleanup = new ArrayList<>();
            File outFile = null;
            String rawOutName = !reqFilename.trim().isEmpty()
                ? Sanitizer.sanitizeFilename(reqFilename.trim(), "vexzha_mux.mp4")
                : ("vexzha_mux_" + System.currentTimeMillis() + ".mp4");
            if (!rawOutName.toLowerCase(Locale.US).endsWith(".mp4")) {
                int dot = rawOutName.lastIndexOf('.');
                rawOutName = (dot > 0 ? rawOutName.substring(0, dot) : rawOutName) + ".mp4";
            }
            final String outName = rawOutName;
            boolean serviceAcquired = false;

            try {
                reg = JobRegistry.getInstance(ctx);
                final JobRegistry activeReg = reg;
                emitState(reg.startJob(taskId, "media", "ffmpeg", outName, "video/mp4"));
                emitProgress(taskId, "fetching", 0L, 0L, 0, 0L, -1L, "http");
                DownloadForegroundService.acquire(
                    ctx,
                    "media",
                    taskId,
                    "Preparing " + outName,
                    "Downloading streams...",
                    0,
                    reason -> {
                        CANCEL_REASONS.put(taskId, reason);
                        Call active = INFLIGHT_CALLS.remove(taskId);
                        if (active != null) active.cancel();
                        FfmpegRunner.cancel(taskId);
                    }
                );
                serviceAcquired = true;

                String effVideo = videoInput;
                String effAudio = audioInput;
                if (effVideo.isEmpty() && !videoUrl.isEmpty()) {
                    File dlV = File.createTempFile("vx_mux_v_", ".mp4", ctx.getCacheDir());
                    cleanup.add(dlV);
                    downloadUrlToFile(taskId, videoUrl, headersObj, dlV, "video/mp4", (loaded, total) -> {
                        int pct = total > 0 ? (int) Math.min(45L, Math.round((loaded * 45.0) / total)) : 20;
                        activeReg.updateProgressInMemory(taskId, "downloading", loaded, total, pct);
                        emitProgress(taskId, "downloading", loaded, total, pct, 0L, -1L, "http");
                        DownloadForegroundService.updateProgress(ctx, "media", taskId, "Downloading " + outName, "Video " + pct + "%", pct);
                    });
                    effVideo = dlV.getAbsolutePath();
                }
                if (CANCEL_REASONS.containsKey(taskId)) {
                    throw new Publisher.CanceledException("Download cancelled");
                }
                if (effAudio.isEmpty() && !audioUrl.isEmpty()) {
                    String aExt = (audioExtHint != null && !audioExtHint.isEmpty())
                        ? ("." + audioExtHint.replace(".", ""))
                        : (audioUrl.toLowerCase(Locale.US).contains(".webm") ? ".webm" : ".m4a");
                    File dlA = File.createTempFile("vx_mux_a_", aExt, ctx.getCacheDir());
                    cleanup.add(dlA);
                    String expAudioMime = !audioMimeHint.isEmpty() ? audioMimeHint : MediaPaths.inferMime("audio" + aExt, null);
                    downloadUrlToFile(taskId, audioUrl, headersObj, dlA, expAudioMime, (loaded, total) -> {
                        int pct = total > 0 ? 45 + (int) Math.min(35L, Math.round((loaded * 35.0) / total)) : 60;
                        activeReg.updateProgressInMemory(taskId, "downloading", loaded, total, pct);
                        emitProgress(taskId, "downloading", loaded, total, pct, 0L, -1L, "http");
                        DownloadForegroundService.updateProgress(ctx, "media", taskId, "Downloading " + outName, "Audio " + pct + "%", pct);
                    });
                    effAudio = dlA.getAbsolutePath();
                }
                if (CANCEL_REASONS.containsKey(taskId)) {
                    throw new Publisher.CanceledException("Download cancelled");
                }

                outFile = new File(ctx.getCacheDir(), "vx_mux_" + System.currentTimeMillis() + ".mp4");
                cleanup.add(outFile);

                emitState(reg.transitionState(taskId, JobRegistry.STATE_MERGING, JobRegistry.REASON_NONE, null));
                emitProgress(taskId, "merging", 0L, 0L, 82, 0L, -1L, "ffmpeg");
                DownloadForegroundService.updateProgress(ctx, "media", taskId, "Merging " + outName, "Muxing video + audio...", 85);

                boolean muxed = false;
                String engine = "mediamuxer";
                String detectedAudioMime = probeFirstTrackMime(ctx, effAudio, "audio/");
                boolean needsAac = RouteDecider.needsAacTranscodeForMp4(
                    !detectedAudioMime.isEmpty() ? detectedAudioMime : (audioMimeHint + " " + audioExtHint + " " + effAudio),
                    "mp4"
                );

                if (FfmpegRunner.isAvailable(ctx)) {
                    File vFile = materializeToTempFile(ctx, effVideo, ".mp4", cleanup);
                    File aFile = materializeToTempFile(ctx, effAudio, ".m4a", cleanup);

                    List<String> args = FfmpegRunner.buildMuxCommand(
                        vFile.getAbsolutePath(), aFile.getAbsolutePath(), outFile.getAbsolutePath(), needsAac
                    );
                    FfmpegRunner.Result ffRes = FfmpegRunner.run(ctx, taskId, args, (outTimeMs, line) -> {
                        emitProgress(taskId, "merging", outTimeMs, 0L, 88, 0L, -1L, "ffmpeg");
                    });
                    if (ffRes.canceled || CANCEL_REASONS.containsKey(taskId)) {
                        throw new Publisher.CanceledException("Download cancelled");
                    }
                    if (!ffRes.ok && !needsAac) {
                        // Retry with explicit AAC transcode when stream copy fails due to codec mismatch
                        if (outFile.exists()) outFile.delete();
                        List<String> aacArgs = FfmpegRunner.buildMuxCommand(
                            vFile.getAbsolutePath(), aFile.getAbsolutePath(), outFile.getAbsolutePath(), true
                        );
                        ffRes = FfmpegRunner.run(ctx, taskId, aacArgs, null);
                        if (ffRes.canceled || CANCEL_REASONS.containsKey(taskId)) {
                            throw new Publisher.CanceledException("Download cancelled");
                        }
                    }
                    if (ffRes.ok && outFile.exists() && outFile.length() > 0) {
                        muxed = true;
                        engine = "ffmpeg";
                    }
                }

                if (!muxed) {
                    if (CANCEL_REASONS.containsKey(taskId)) {
                        throw new Publisher.CanceledException("Download cancelled");
                    }
                    if (needsAac) {
                        throw new MuxIncompatibleException(
                            "Audio codec (" + (!detectedAudioMime.isEmpty() ? detectedAudioMime : "opus/webm")
                            + ") requires FFmpeg transcoding to AAC for MP4"
                        );
                    }
                    muxWithMediaMuxer(ctx, effVideo, effAudio, outFile);
                    engine = "mediamuxer";
                }

                emitState(reg.transitionState(taskId, JobRegistry.STATE_VERIFYING, JobRegistry.REASON_NONE, null));
                emitProgress(taskId, "verifying", outFile.length(), outFile.length(), 96, 0L, 0L, engine);
                emitState(reg.transitionState(taskId, JobRegistry.STATE_PUBLISHING, JobRegistry.REASON_NONE, null));
                emitProgress(taskId, "publishing", outFile.length(), outFile.length(), 98, 0L, 0L, engine);

                Publisher.SavedResult saved = publishTempFile(ctx, outFile, outName, "video/mp4", subdir, storageTreeUri, saveToPhotos);
                emitState(reg.markCompleted(taskId, saved.uri.toString(), saved.displayPath, saved.filename, saved.mime, saved.bytes));
                VexzhaNotifications.showComplete(ctx, taskId, saved.filename, saved.displayPath, saved.uri, saved.mime);
                call.resolve(buildSavedResponse(saved, engine));
            } catch (MuxIncompatibleException mie) {
                String diag = Sanitizer.redactThrowable(mie);
                if (reg != null) emitState(reg.markError(taskId, JobRegistry.REASON_MUX_INCOMPATIBLE, diag));
                VexzhaNotifications.showFailed(ctx, taskId, outName, diag);
                call.reject("mux_incompatible: " + diag);
            } catch (Publisher.IntegrityException ie) {
                String diag = Sanitizer.redactThrowable(ie);
                if (reg != null) emitState(reg.markError(taskId, ie.reasonCode, diag));
                VexzhaNotifications.showFailed(ctx, taskId, outName, diag);
                call.reject("Integrity check failed: " + diag);
            } catch (Throwable e) {
                boolean cancelled = (e instanceof Publisher.CanceledException) || CANCEL_REASONS.containsKey(taskId);
                if (cancelled) {
                    String reason = CANCEL_REASONS.getOrDefault(taskId, JobRegistry.REASON_USER_CANCEL);
                    if (reg != null) emitState(reg.markCanceled(taskId, reason));
                    call.reject("Download cancelled");
                } else {
                    String diag = Sanitizer.redactThrowable(e);
                    String reason = diag.contains("HTTP 403") ? JobRegistry.REASON_HTTP_403
                        : (diag.contains("HTTP 4") ? JobRegistry.REASON_HTTP_4XX : JobRegistry.REASON_NONE);
                    if (reg != null) emitState(reg.markError(taskId, reason, diag));
                    VexzhaNotifications.showFailed(ctx, taskId, outName, diag);
                    call.reject("Mux video/audio failed: " + diag);
                }
            } finally {
                INFLIGHT_CALLS.remove(taskId);
                CANCEL_REASONS.remove(taskId);
                FfmpegRunner.clearCancelFlag(taskId);
                if (serviceAcquired) {
                    DownloadForegroundService.release(ctx, "media", taskId);
                }
                for (File f : cleanup) {
                    if (f != null && f.exists()) f.delete();
                }
            }
        });
    }

    private static String probeFirstTrackMime(Context ctx, String srcUriOrPath, String prefix) {
        MediaExtractor ext = new MediaExtractor();
        ParcelFileDescriptor pfd = null;
        File[] tmp = new File[1];
        try {
            pfd = openInputPfd(ctx, srcUriOrPath, "", ".bin", tmp);
            ext.setDataSource(pfd.getFileDescriptor());
            for (int i = 0; i < ext.getTrackCount(); i++) {
                MediaFormat f = ext.getTrackFormat(i);
                String m = f.getString(MediaFormat.KEY_MIME);
                if (m != null && m.startsWith(prefix)) {
                    return m;
                }
            }
        } catch (Exception ignored) {
        } finally {
            try { ext.release(); } catch (Exception ignored) {}
            try { if (pfd != null) pfd.close(); } catch (Exception ignored) {}
            if (tmp[0] != null && tmp[0].exists()) tmp[0].delete();
        }
        return "";
    }

    private static void downloadUrlToFile(
        String taskId,
        String url,
        JSObject headersObj,
        File dest,
        String expectedMime,
        Publisher.ProgressListener listener
    ) throws IOException {
        OkHttpClient client = new OkHttpClient.Builder()
            .connectTimeout(20, java.util.concurrent.TimeUnit.SECONDS)
            .readTimeout(120, java.util.concurrent.TimeUnit.SECONDS)
            .followRedirects(true)
            .build();
        Request.Builder rb = new Request.Builder().url(url);
        boolean hasUa = false;
        if (headersObj != null) {
            Iterator<String> keys = headersObj.keys();
            while (keys.hasNext()) {
                String k = keys.next();
                String v = headersObj.optString(k, "");
                if (!v.isEmpty()) {
                    rb.header(k, v);
                    if ("user-agent".equalsIgnoreCase(k)) hasUa = true;
                }
            }
        }
        if (!hasUa) rb.header("User-Agent", VxImageProxy.MOBILE_UA);
        Call call = client.newCall(rb.build());
        if (taskId != null && !taskId.isEmpty()) {
            INFLIGHT_CALLS.put(taskId, call);
        }
        try (Response resp = call.execute()) {
            if (!resp.isSuccessful() || resp.body() == null) {
                throw new IOException("Mux stream HTTP " + resp.code());
            }
            String respCt = resp.header("Content-Type", expectedMime);
            long contentLen = resp.body().contentLength();
            final long[] lastTick = {0L};
            Publisher.streamToStaging(
                resp.body().byteStream(),
                dest,
                contentLen,
                respCt,
                expectedMime,
                dest.getName(),
                (loaded, total) -> {
                    if (listener == null) return;
                    long now = System.currentTimeMillis();
                    if (now - lastTick[0] < 200L) return;
                    lastTick[0] = now;
                    listener.onProgress(loaded, total);
                },
                () -> call.isCanceled() || (taskId != null && CANCEL_REASONS.containsKey(taskId))
            );
        } finally {
            if (taskId != null && !taskId.isEmpty()) {
                INFLIGHT_CALLS.remove(taskId);
            }
        }
    }

    private static void muxWithMediaMuxer(Context ctx, String videoInput, String audioInput, File outFile) throws IOException {
        MediaExtractor vExt = new MediaExtractor();
        MediaExtractor aExt = new MediaExtractor();
        MediaMuxer muxer = null;
        ParcelFileDescriptor vPfd = null;
        ParcelFileDescriptor aPfd = null;
        File[] tmpV = new File[1];
        File[] tmpA = new File[1];
        try {
            vPfd = openInputPfd(ctx, videoInput, "", ".mp4", tmpV);
            aPfd = openInputPfd(ctx, audioInput, "", ".m4a", tmpA);
            vExt.setDataSource(vPfd.getFileDescriptor());
            aExt.setDataSource(aPfd.getFileDescriptor());

            int vTrackIdx = -1;
            MediaFormat vFmt = null;
            for (int i = 0; i < vExt.getTrackCount(); i++) {
                MediaFormat f = vExt.getTrackFormat(i);
                String m = f.getString(MediaFormat.KEY_MIME);
                if (m != null && m.startsWith("video/")) {
                    vTrackIdx = i;
                    vFmt = f;
                    break;
                }
            }

            int aTrackIdx = -1;
            MediaFormat aFmt = null;
            for (int i = 0; i < aExt.getTrackCount(); i++) {
                MediaFormat f = aExt.getTrackFormat(i);
                String m = f.getString(MediaFormat.KEY_MIME);
                if (m != null && m.startsWith("audio/")) {
                    aTrackIdx = i;
                    aFmt = f;
                    break;
                }
            }

            if (vTrackIdx < 0 || vFmt == null) throw new IOException("No video track found");
            muxer = new MediaMuxer(outFile.getAbsolutePath(), MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4);
            vExt.selectTrack(vTrackIdx);
            int muxVideoTrack;
            try {
                muxVideoTrack = muxer.addTrack(vFmt);
            } catch (Exception e) {
                throw new MuxIncompatibleException("Video codec incompatible with MP4 MediaMuxer: " + e.getMessage());
            }

            int muxAudioTrack = -1;
            if (aTrackIdx >= 0 && aFmt != null) {
                aExt.selectTrack(aTrackIdx);
                String aMime = aFmt.getString(MediaFormat.KEY_MIME);
                try {
                    muxAudioTrack = muxer.addTrack(aFmt);
                } catch (Exception e) {
                    throw new MuxIncompatibleException("Audio codec (" + aMime + ") incompatible with MP4 MediaMuxer");
                }
            }

            muxer.start();
            ByteBuffer buf = ByteBuffer.allocate(512 * 1024);
            MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
            boolean wrote = false;

            while (true) {
                int sz = vExt.readSampleData(buf, 0);
                if (sz < 0) break;
                info.offset = 0;
                info.size = sz;
                info.presentationTimeUs = vExt.getSampleTime();
                info.flags = vExt.getSampleFlags();
                muxer.writeSampleData(muxVideoTrack, buf, info);
                wrote = true;
                vExt.advance();
            }

            if (muxAudioTrack >= 0) {
                while (true) {
                    int sz = aExt.readSampleData(buf, 0);
                    if (sz < 0) break;
                    info.offset = 0;
                    info.size = sz;
                    info.presentationTimeUs = aExt.getSampleTime();
                    info.flags = aExt.getSampleFlags();
                    muxer.writeSampleData(muxAudioTrack, buf, info);
                    wrote = true;
                    aExt.advance();
                }
            }

            if (wrote) muxer.stop();
        } finally {
            try { if (muxer != null) muxer.release(); } catch (Exception ignored) {}
            vExt.release();
            aExt.release();
            try { if (vPfd != null) vPfd.close(); } catch (Exception ignored) {}
            try { if (aPfd != null) aPfd.close(); } catch (Exception ignored) {}
            if (tmpV[0] != null && tmpV[0].exists()) tmpV[0].delete();
            if (tmpA[0] != null && tmpA[0].exists()) tmpA[0].delete();
        }
    }

    @PluginMethod
    public void extractAudio(PluginCall call) {
        String srcInput = firstNonEmpty(call.getString("uri", ""), call.getString("path", ""));
        String b64 = call.getString("base64", "");
        String format = call.getString("format", "m4a").toLowerCase(Locale.US);
        String reqName = call.getString("filename", "");
        String subdir = call.getString("subdir", "");
        String storageTreeUri = call.getString("storageTreeUri", "");
        String taskId = call.getString("taskId", "aud_" + System.nanoTime());
        if (srcInput.isEmpty() && b64.isEmpty()) {
            call.reject("uri, path, or base64 required");
            return;
        }
        executor.execute(() -> {
            Context ctx = getContext();
            if (ctx == null) {
                call.reject("Context unavailable");
                return;
            }
            CANCEL_REASONS.remove(taskId);
            FfmpegRunner.clearCancelFlag(taskId);
            List<File> cleanup = new ArrayList<>();
            MediaExtractor extractor = new MediaExtractor();
            MediaMuxer muxer = null;
            ParcelFileDescriptor pfd = null;
            File[] tempIn = new File[1];
            File outFile = null;
            try {
                String outExt = ("mp3".equals(format) || "flac".equals(format) || "wav".equals(format)) ? format : "m4a";
                String outMime = "mp3".equals(outExt) ? "audio/mpeg"
                    : ("flac".equals(outExt) ? "audio/flac"
                    : ("wav".equals(outExt) ? "audio/wav" : "audio/mp4"));

                outFile = new File(ctx.getCacheDir(), "vexzha_audio_" + System.currentTimeMillis() + "." + outExt);
                cleanup.add(outFile);

                boolean usedFfmpeg = false;
                if (FfmpegRunner.isAvailable(ctx)) {
                    File inFile;
                    if (!srcInput.isEmpty()) {
                        inFile = materializeToTempFile(ctx, srcInput, ".mp4", cleanup);
                    } else {
                        byte[] decoded = decodeBase64Payload(b64);
                        inFile = File.createTempFile("vx_in_", ".mp4", ctx.getCacheDir());
                        cleanup.add(inFile);
                        try (FileOutputStream fos = new FileOutputStream(inFile)) {
                            fos.write(decoded);
                        }
                    }
                    List<String> args = FfmpegRunner.buildExtractAudioCommand(
                        inFile.getAbsolutePath(), outFile.getAbsolutePath(), outExt
                    );
                    FfmpegRunner.Result ffRes = FfmpegRunner.run(ctx, taskId, args, null);
                    if (ffRes.canceled || CANCEL_REASONS.containsKey(taskId)) {
                        throw new Publisher.CanceledException("Download cancelled");
                    }
                    if (ffRes.ok && outFile.exists() && outFile.length() > 0) {
                        usedFfmpeg = true;
                    }
                }

                if (!usedFfmpeg) {
                    outExt = "m4a";
                    outMime = "audio/mp4";
                    outFile = new File(ctx.getCacheDir(), "vexzha_audio_" + System.currentTimeMillis() + ".m4a");
                    cleanup.add(outFile);

                    pfd = openInputPfd(ctx, srcInput, b64, ".mp4", tempIn);
                    extractor.setDataSource(pfd.getFileDescriptor());
                    int audioTrack = -1;
                    MediaFormat mediaFormat = null;
                    for (int i = 0; i < extractor.getTrackCount(); i++) {
                        MediaFormat f = extractor.getTrackFormat(i);
                        String mime = f.getString(MediaFormat.KEY_MIME);
                        if (mime != null && mime.startsWith("audio/")) {
                            audioTrack = i;
                            mediaFormat = f;
                            break;
                        }
                    }
                    if (audioTrack < 0 || mediaFormat == null) {
                        call.reject("No audio track found in video");
                        return;
                    }
                    extractor.selectTrack(audioTrack);
                    muxer = new MediaMuxer(outFile.getAbsolutePath(), MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4);
                    int muxTrack;
                    try {
                        muxTrack = muxer.addTrack(mediaFormat);
                    } catch (Exception e) {
                        throw new MuxIncompatibleException(
                            "Audio codec (" + mediaFormat.getString(MediaFormat.KEY_MIME)
                            + ") incompatible with M4A MediaMuxer and FFmpeg unavailable"
                        );
                    }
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
                }

                String outName = !reqName.trim().isEmpty()
                    ? Sanitizer.sanitizeFilename(reqName.trim(), "vexzha_audio." + outExt)
                    : ("vexzha_audio_" + System.currentTimeMillis() + "." + outExt);
                Publisher.SavedResult saved = publishTempFile(ctx, outFile, outName, outMime, subdir, storageTreeUri, false);
                VexzhaNotifications.showComplete(ctx, taskId, saved.filename, saved.displayPath, saved.uri, saved.mime);
                call.resolve(buildSavedResponse(saved, usedFfmpeg ? "ffmpeg" : "mediamuxer"));
            } catch (Publisher.CanceledException ce) {
                call.reject("Download cancelled");
            } catch (MuxIncompatibleException mie) {
                call.reject("mux_incompatible: " + Sanitizer.redactThrowable(mie));
            } catch (Throwable e) {
                if (CANCEL_REASONS.containsKey(taskId)) {
                    call.reject("Download cancelled");
                } else {
                    call.reject("Native audio extract failed: " + Sanitizer.redactThrowable(e));
                }
            } finally {
                CANCEL_REASONS.remove(taskId);
                FfmpegRunner.clearCancelFlag(taskId);
                try { if (muxer != null) muxer.release(); } catch (Exception ignored) {}
                extractor.release();
                try { if (pfd != null) pfd.close(); } catch (Exception ignored) {}
                if (tempIn[0] != null && tempIn[0].exists()) tempIn[0].delete();
                for (File f : cleanup) {
                    if (f != null && f.exists()) f.delete();
                }
            }
        });
    }

    @PluginMethod
    public void compressVideo(PluginCall call) {
        runVideoProcess(call, false);
    }

    @PluginMethod
    public void transcodeVideo(PluginCall call) {
        runVideoProcess(call, true);
    }

    private void runVideoProcess(PluginCall call, boolean preferRemux) {
        String srcInput = firstNonEmpty(call.getString("uri", ""), call.getString("path", ""));
        String b64 = call.getString("base64", "");
        int maxWidth = call.getInt("maxWidth", 0);
        int fps = call.getInt("fps", 0);
        int bitrateBps = call.getInt("bitrateBps", 2_000_000);
        String codec = call.getString("codec", "h264").toLowerCase(Locale.US);
        boolean remuxOnly = call.getBoolean("remuxOnly", preferRemux);
        String subdir = call.getString("subdir", "");
        String storageTreeUri = call.getString("storageTreeUri", "");
        String taskId = call.getString("taskId", "vid_" + System.nanoTime());
        if (srcInput.isEmpty() && b64.isEmpty()) {
            call.reject("uri, path, or base64 required");
            return;
        }

        executor.execute(() -> {
            Context ctx = getContext();
            if (ctx == null) {
                call.reject("Context unavailable");
                return;
            }
            CANCEL_REASONS.remove(taskId);
            FfmpegRunner.clearCancelFlag(taskId);
            List<File> cleanup = new ArrayList<>();
            MediaExtractor extractor = new MediaExtractor();
            MediaMuxer muxer = null;
            ParcelFileDescriptor pfd = null;
            File[] tempIn = new File[1];
            File outFile = null;
            try {
                outFile = new File(ctx.getCacheDir(), "vexzha_vid_" + System.currentTimeMillis() + ".mp4");
                cleanup.add(outFile);

                boolean usedFfmpeg = false;
                if (!remuxOnly && !srcInput.isEmpty() && FfmpegRunner.isAvailable(ctx)) {
                    File inFile = materializeToTempFile(ctx, srcInput, ".mp4", cleanup);
                    List<String> args = FfmpegRunner.buildVideoProcessCommand(
                        inFile.getAbsolutePath(), outFile.getAbsolutePath(), maxWidth, fps, codec, bitrateBps
                    );
                    FfmpegRunner.Result ffRes = FfmpegRunner.run(ctx, taskId, args, null);
                    if (ffRes.canceled || CANCEL_REASONS.containsKey(taskId)) {
                        throw new Publisher.CanceledException("Download cancelled");
                    }
                    if (ffRes.ok && outFile.exists() && outFile.length() > 0) {
                        usedFfmpeg = true;
                    }
                }

                if (!usedFfmpeg) {
                    pfd = openInputPfd(ctx, srcInput, b64, ".mp4", tempIn);
                    extractor.setDataSource(pfd.getFileDescriptor());
                    muxer = new MediaMuxer(outFile.getAbsolutePath(), MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4);

                    int count = extractor.getTrackCount();
                    int[] trackMap = new int[count];
                    Arrays.fill(trackMap, -1);
                    int addedTracks = 0;
                    boolean incompatibleTrackFound = false;
                    String incompatibleMime = "";
                    for (int i = 0; i < count; i++) {
                        MediaFormat f = extractor.getTrackFormat(i);
                        String mime = f.getString(MediaFormat.KEY_MIME);
                        if (mime != null && (mime.startsWith("video/") || mime.startsWith("audio/"))) {
                            try {
                                trackMap[i] = muxer.addTrack(f);
                                extractor.selectTrack(i);
                                addedTracks++;
                            } catch (Exception e) {
                                incompatibleTrackFound = true;
                                incompatibleMime = mime;
                                break;
                            }
                        }
                    }

                    if (incompatibleTrackFound) {
                        try { muxer.release(); } catch (Exception ignored) {}
                        muxer = null;
                        if (outFile.exists()) outFile.delete();

                        if (!srcInput.isEmpty() && FfmpegRunner.isAvailable(ctx)) {
                            File inFile = materializeToTempFile(ctx, srcInput, ".mp4", cleanup);
                            List<String> ffArgs = Arrays.asList(
                                "-i", inFile.getAbsolutePath(),
                                "-c:v", "copy",
                                "-c:a", "aac",
                                "-b:a", "192k",
                                "-movflags", "+faststart",
                                outFile.getAbsolutePath()
                            );
                            FfmpegRunner.Result ffRes = FfmpegRunner.run(ctx, taskId, ffArgs, null);
                            if (ffRes.canceled || CANCEL_REASONS.containsKey(taskId)) {
                                throw new Publisher.CanceledException("Download cancelled");
                            }
                            if (ffRes.ok && outFile.exists() && outFile.length() > 0) {
                                usedFfmpeg = true;
                            } else {
                                throw new MuxIncompatibleException(
                                    "Track (" + incompatibleMime + ") incompatible with MP4 and FFmpeg fallback failed"
                                );
                            }
                        } else {
                            throw new MuxIncompatibleException(
                                "Track (" + incompatibleMime + ") incompatible with MP4 MediaMuxer and FFmpeg unavailable"
                            );
                        }
                    } else {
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
                    }
                }

                String outName = "vexzha_video_" + System.currentTimeMillis() + ".mp4";
                Publisher.SavedResult saved = publishTempFile(ctx, outFile, outName, "video/mp4", subdir, storageTreeUri, true);
                VexzhaNotifications.showComplete(ctx, taskId, saved.filename, saved.displayPath, saved.uri, saved.mime);
                call.resolve(buildSavedResponse(saved, usedFfmpeg ? "ffmpeg" : "mediamuxer"));
            } catch (Publisher.CanceledException ce) {
                call.reject("Download cancelled");
            } catch (MuxIncompatibleException mie) {
                call.reject("mux_incompatible: " + Sanitizer.redactThrowable(mie));
            } catch (Throwable e) {
                if (CANCEL_REASONS.containsKey(taskId)) {
                    call.reject("Download cancelled");
                } else {
                    call.reject("Native video process failed: " + Sanitizer.redactThrowable(e));
                }
            } finally {
                CANCEL_REASONS.remove(taskId);
                FfmpegRunner.clearCancelFlag(taskId);
                try { if (muxer != null) muxer.release(); } catch (Exception ignored) {}
                extractor.release();
                try { if (pfd != null) pfd.close(); } catch (Exception ignored) {}
                if (tempIn[0] != null && tempIn[0].exists()) tempIn[0].delete();
                for (File f : cleanup) {
                    if (f != null && f.exists()) f.delete();
                }
            }
        });
    }

    @PluginMethod
    public void pdfToImages(PluginCall call) {
        renderPdfPages(call);
    }

    @PluginMethod
    public void renderPdfPages(PluginCall call) {
        String srcInput = firstNonEmpty(call.getString("uri", ""), call.getString("path", ""));
        String b64 = call.getString("base64", "");
        double scale = Math.max(0.5, Math.min(4.0, call.getDouble("scale", 2.0)));
        int startPage = Math.max(1, call.getInt("startPage", 1));
        int endPageOpt = call.getInt("endPage", 0);
        String subdir = call.getString("subdir", "");
        String storageTreeUri = call.getString("storageTreeUri", "");
        if (b64.isEmpty() && srcInput.isEmpty()) {
            call.reject("uri, path, or base64 required");
            return;
        }
        executor.execute(() -> {
            Context ctx = getContext();
            if (ctx == null) {
                call.reject("Context unavailable");
                return;
            }
            File[] tempIn = new File[1];
            ParcelFileDescriptor pfd = null;
            PdfRenderer renderer = null;
            try {
                pfd = openInputPfd(ctx, srcInput, b64, ".pdf", tempIn);
                renderer = new PdfRenderer(pfd);
                int totalCount = renderer.getPageCount();
                int fromIdx = Math.min(totalCount, startPage) - 1;
                int toIdx = (endPageOpt > 0) ? Math.min(totalCount, endPageOpt) - 1 : (totalCount - 1);
                if (fromIdx > toIdx) {
                    fromIdx = 0;
                    toIdx = totalCount - 1;
                }

                JSArray pagesArr = new JSArray();
                JSArray urisArr = new JSArray();
                Publisher.SavedResult firstSaved = null;
                int renderedCount = 0;

                for (int i = fromIdx; i <= toIdx; i++) {
                    PdfRenderer.Page page = renderer.openPage(i);
                    Bitmap bmp;
                    try {
                        int w = Math.max(1, Math.min(4096, (int) Math.round(page.getWidth() * scale)));
                        int h = Math.max(1, Math.min(4096, (int) Math.round(page.getHeight() * scale)));
                        bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
                        bmp.eraseColor(Color.WHITE);
                        page.render(bmp, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY);
                    } finally {
                        page.close();
                    }

                    File tmpPng = File.createTempFile("vx_pg_", ".png", ctx.getCacheDir());
                    try (FileOutputStream fos = new FileOutputStream(tmpPng)) {
                        bmp.compress(Bitmap.CompressFormat.PNG, 95, fos);
                    }
                    bmp.recycle();

                    Publisher.SavedResult saved = publishTempFile(
                        ctx,
                        tmpPng,
                        "vexzha_page_" + (i + 1) + ".png",
                        "image/png",
                        subdir,
                        storageTreeUri,
                        true
                    );
                    if (renderedCount < 8) {
                        byte[] thumbBytes = readSmallFile(tmpPng, 512 * 1024);
                        if (thumbBytes != null) {
                            pagesArr.put(Base64.encodeToString(thumbBytes, Base64.NO_WRAP));
                        }
                    }
                    tmpPng.delete();
                    if (firstSaved == null) firstSaved = saved;
                    urisArr.put(saved.uri.toString());
                    renderedCount++;
                }

                if (firstSaved != null) {
                    VexzhaNotifications.showComplete(ctx, "pdfrender_" + firstSaved.filename, renderedCount + " rendered page(s)", "Pictures/Vexzha/", firstSaved.uri, firstSaved.mime);
                }

                JSObject out = new JSObject();
                out.put("ok", true);
                out.put("count", renderedCount);
                out.put("totalPages", totalCount);
                out.put("uris", urisArr);
                out.put("pages", pagesArr);
                out.put("displayPath", "Pictures/Vexzha/");
                out.put("uri", firstSaved != null ? firstSaved.uri.toString() : "");
                out.put("mime", "image/png");
                call.resolve(out);
            } catch (Throwable e) {
                call.reject("PdfRenderer failed: " + Sanitizer.redactThrowable(e));
            } finally {
                try { if (renderer != null) renderer.close(); } catch (Exception ignored) {}
                try { if (pfd != null) pfd.close(); } catch (Exception ignored) {}
                if (tempIn[0] != null && tempIn[0].exists()) tempIn[0].delete();
            }
        });
    }

    private static byte[] readSmallFile(File f, int maxBytes) {
        if (!f.exists() || f.length() > maxBytes) return null;
        try (FileInputStream fis = new FileInputStream(f);
             ByteArrayOutputStream baos = new ByteArrayOutputStream()) {
            byte[] buf = new byte[16384];
            int n;
            while ((n = fis.read(buf)) != -1) {
                baos.write(buf, 0, n);
            }
            return baos.toByteArray();
        } catch (Exception e) {
            return null;
        }
    }

    @PluginMethod
    public void pdfMerge(PluginCall call) {
        JSArray inputs = call.getArray("uris", call.getArray("paths", new JSArray()));
        String reqName = call.getString("filename", "");
        String subdir = call.getString("subdir", "");
        String storageTreeUri = call.getString("storageTreeUri", "");
        if (inputs == null || inputs.length() == 0) {
            call.reject("uris array is required");
            return;
        }
        executor.execute(() -> {
            Context ctx = getContext();
            if (ctx == null) {
                call.reject("Context unavailable");
                return;
            }
            PdfDocument outDoc = new PdfDocument();
            File outFile = null;
            int pageNum = 0;
            try {
                outFile = new File(ctx.getCacheDir(), "vexzha_merged_" + System.currentTimeMillis() + ".pdf");
                for (int idx = 0; idx < inputs.length(); idx++) {
                    String src = inputs.getString(idx);
                    if (src == null || src.trim().isEmpty()) continue;
                    File[] tempIn = new File[1];
                    ParcelFileDescriptor pfd = null;
                    PdfRenderer renderer = null;
                    try {
                        pfd = openInputPfd(ctx, src.trim(), "", ".pdf", tempIn);
                        renderer = new PdfRenderer(pfd);
                        int count = renderer.getPageCount();
                        for (int i = 0; i < count; i++) {
                            PdfRenderer.Page page = renderer.openPage(i);
                            int pageW;
                            int pageH;
                            Bitmap bmp;
                            try {
                                pageW = Math.max(1, page.getWidth());
                                pageH = Math.max(1, page.getHeight());
                                int w = Math.max(1, Math.min(2400, pageW * 2));
                                int h = Math.max(1, Math.min(2400, pageH * 2));
                                bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
                                bmp.eraseColor(Color.WHITE);
                                page.render(bmp, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY);
                            } finally {
                                page.close();
                            }

                            pageNum++;
                            PdfDocument.PageInfo info = new PdfDocument.PageInfo.Builder(pageW, pageH, pageNum).create();
                            PdfDocument.Page outPage = outDoc.startPage(info);
                            try {
                                Canvas c = outPage.getCanvas();
                                c.drawBitmap(bmp, null, new android.graphics.Rect(0, 0, pageW, pageH), null);
                            } finally {
                                outDoc.finishPage(outPage);
                                bmp.recycle();
                            }
                        }
                    } finally {
                        try { if (renderer != null) renderer.close(); } catch (Exception ignored) {}
                        try { if (pfd != null) pfd.close(); } catch (Exception ignored) {}
                        if (tempIn[0] != null && tempIn[0].exists()) tempIn[0].delete();
                    }
                }
                if (pageNum == 0) {
                    call.reject("No PDF pages found to merge");
                    return;
                }
                try (FileOutputStream fos = new FileOutputStream(outFile)) {
                    outDoc.writeTo(fos);
                }
                String outName = !reqName.trim().isEmpty()
                    ? Sanitizer.sanitizeFilename(reqName.trim(), "vexzha_merged.pdf")
                    : ("vexzha_merged_" + pageNum + "p_" + System.currentTimeMillis() + ".pdf");
                Publisher.SavedResult saved = publishTempFile(ctx, outFile, outName, "application/pdf", subdir, storageTreeUri, false);
                VexzhaNotifications.showComplete(ctx, "pdfmerge_" + outName, saved.filename, saved.displayPath, saved.uri, saved.mime);
                JSObject out = buildSavedResponse(saved, "pdfdocument");
                out.put("pages", pageNum);
                call.resolve(out);
            } catch (Throwable e) {
                call.reject("PDF merge failed: " + Sanitizer.redactThrowable(e));
            } finally {
                try { outDoc.close(); } catch (Exception ignored) {}
                if (outFile != null && outFile.exists()) outFile.delete();
            }
        });
    }

    private static List<Integer> parsePageSpec(String pagesSpec, int total, int startPage, int endPageOpt) {
        Set<Integer> indices = new LinkedHashSet<>();
        if (pagesSpec != null && !pagesSpec.trim().isEmpty()) {
            for (String token : pagesSpec.split(",")) {
                String t = token.trim();
                if (t.isEmpty()) continue;
                int dash = t.indexOf('-');
                if (dash > 0) {
                    try {
                        int a = Integer.parseInt(t.substring(0, dash).trim());
                        int b = Integer.parseInt(t.substring(dash + 1).trim());
                        int lo = Math.max(1, Math.min(a, b));
                        int hi = Math.min(total, Math.max(a, b));
                        for (int p = lo; p <= hi; p++) indices.add(p - 1);
                    } catch (NumberFormatException ignored) {}
                } else {
                    try {
                        int p = Integer.parseInt(t);
                        if (p >= 1 && p <= total) indices.add(p - 1);
                    } catch (NumberFormatException ignored) {}
                }
            }
        }
        if (indices.isEmpty()) {
            int fromIdx = Math.min(total, Math.max(1, startPage)) - 1;
            int toIdx = endPageOpt > 0 ? Math.min(total, endPageOpt) - 1 : fromIdx;
            if (fromIdx > toIdx) {
                int tmp = fromIdx;
                fromIdx = toIdx;
                toIdx = tmp;
            }
            for (int i = fromIdx; i <= toIdx; i++) indices.add(i);
        }
        return new ArrayList<>(indices);
    }

    @PluginMethod
    public void pdfSplit(PluginCall call) {
        String srcInput = firstNonEmpty(call.getString("uri", ""), call.getString("path", ""));
        String pagesSpec = call.getString("pages", "");
        int startPage = Math.max(1, call.getInt("startPage", 1));
        int endPageOpt = call.getInt("endPage", 0);
        String reqName = call.getString("filename", "");
        String subdir = call.getString("subdir", "");
        String storageTreeUri = call.getString("storageTreeUri", "");
        if (srcInput.isEmpty()) {
            call.reject("uri or path required");
            return;
        }
        executor.execute(() -> {
            Context ctx = getContext();
            if (ctx == null) {
                call.reject("Context unavailable");
                return;
            }
            File[] tempIn = new File[1];
            ParcelFileDescriptor pfd = null;
            PdfRenderer renderer = null;
            PdfDocument outDoc = new PdfDocument();
            File outFile = null;
            try {
                pfd = openInputPfd(ctx, srcInput, "", ".pdf", tempIn);
                renderer = new PdfRenderer(pfd);
                int total = renderer.getPageCount();
                List<Integer> selected = parsePageSpec(pagesSpec, total, startPage, endPageOpt);

                int outNum = 0;
                for (int i : selected) {
                    PdfRenderer.Page page = renderer.openPage(i);
                    int pageW;
                    int pageH;
                    Bitmap bmp;
                    try {
                        pageW = Math.max(1, page.getWidth());
                        pageH = Math.max(1, page.getHeight());
                        int w = Math.max(1, Math.min(2400, pageW * 2));
                        int h = Math.max(1, Math.min(2400, pageH * 2));
                        bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
                        bmp.eraseColor(Color.WHITE);
                        page.render(bmp, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY);
                    } finally {
                        page.close();
                    }

                    outNum++;
                    PdfDocument.PageInfo info = new PdfDocument.PageInfo.Builder(pageW, pageH, outNum).create();
                    PdfDocument.Page outPage = outDoc.startPage(info);
                    try {
                        outPage.getCanvas().drawBitmap(bmp, null, new android.graphics.Rect(0, 0, pageW, pageH), null);
                    } finally {
                        outDoc.finishPage(outPage);
                        bmp.recycle();
                    }
                }

                outFile = new File(ctx.getCacheDir(), "vexzha_split_" + System.currentTimeMillis() + ".pdf");
                try (FileOutputStream fos = new FileOutputStream(outFile)) {
                    outDoc.writeTo(fos);
                }
                int firstP = selected.isEmpty() ? 1 : (selected.get(0) + 1);
                int lastP = selected.isEmpty() ? 1 : (selected.get(selected.size() - 1) + 1);
                String outName = !reqName.trim().isEmpty()
                    ? Sanitizer.sanitizeFilename(reqName.trim(), "vexzha_split.pdf")
                    : ("vexzha_split_p" + firstP + "-" + lastP + ".pdf");
                Publisher.SavedResult saved = publishTempFile(ctx, outFile, outName, "application/pdf", subdir, storageTreeUri, false);
                VexzhaNotifications.showComplete(ctx, "pdfsplit_" + outName, saved.filename, saved.displayPath, saved.uri, saved.mime);
                JSObject out = buildSavedResponse(saved, "pdfdocument");
                out.put("pages", outNum);
                call.resolve(out);
            } catch (Throwable e) {
                call.reject("PDF split failed: " + Sanitizer.redactThrowable(e));
            } finally {
                try { outDoc.close(); } catch (Exception ignored) {}
                try { if (renderer != null) renderer.close(); } catch (Exception ignored) {}
                try { if (pfd != null) pfd.close(); } catch (Exception ignored) {}
                if (tempIn[0] != null && tempIn[0].exists()) tempIn[0].delete();
                if (outFile != null && outFile.exists()) outFile.delete();
            }
        });
    }

    @PluginMethod
    public void imagesToPdf(PluginCall call) {
        JSArray inputs = call.getArray("uris", call.getArray("paths", new JSArray()));
        String preset = call.getString("preset", "fit").toLowerCase(Locale.US);
        String reqName = call.getString("filename", "");
        String subdir = call.getString("subdir", "");
        String storageTreeUri = call.getString("storageTreeUri", "");
        if (inputs == null || inputs.length() == 0) {
            call.reject("uris array is required");
            return;
        }
        executor.execute(() -> {
            Context ctx = getContext();
            if (ctx == null) {
                call.reject("Context unavailable");
                return;
            }
            PdfDocument outDoc = new PdfDocument();
            File outFile = null;
            int pageNum = 0;
            try {
                ContentResolver cr = ctx.getContentResolver();
                for (int idx = 0; idx < inputs.length(); idx++) {
                    String src = inputs.getString(idx);
                    if (src == null || src.trim().isEmpty()) continue;
                    Bitmap bmp = decodeBoundedBitmap(cr, src.trim(), 2400);
                    if (bmp == null) continue;

                    int pageW = bmp.getWidth();
                    int pageH = bmp.getHeight();
                    if ("a4".equals(preset)) {
                        pageW = 595;
                        pageH = 842;
                    } else if ("letter".equals(preset)) {
                        pageW = 612;
                        pageH = 792;
                    }

                    pageNum++;
                    PdfDocument.PageInfo info = new PdfDocument.PageInfo.Builder(pageW, pageH, pageNum).create();
                    PdfDocument.Page page = outDoc.startPage(info);
                    Canvas canvas = page.getCanvas();
                    canvas.drawColor(Color.WHITE);

                    if ("fit".equals(preset)) {
                        canvas.drawBitmap(bmp, 0f, 0f, null);
                    } else {
                        float scale = Math.min((float) pageW / bmp.getWidth(), (float) pageH / bmp.getHeight());
                        int dw = Math.round(bmp.getWidth() * scale);
                        int dh = Math.round(bmp.getHeight() * scale);
                        int left = (pageW - dw) / 2;
                        int top = (pageH - dh) / 2;
                        canvas.drawBitmap(bmp, null, new android.graphics.Rect(left, top, left + dw, top + dh), null);
                    }
                    outDoc.finishPage(page);
                    bmp.recycle();
                }

                if (pageNum == 0) {
                    call.reject("No valid images decoded");
                    return;
                }
                outFile = new File(ctx.getCacheDir(), "vexzha_pack_" + System.currentTimeMillis() + ".pdf");
                try (FileOutputStream fos = new FileOutputStream(outFile)) {
                    outDoc.writeTo(fos);
                }
                String outName = !reqName.trim().isEmpty()
                    ? Sanitizer.sanitizeFilename(reqName.trim(), "vexzha_pack.pdf")
                    : ("vexzha_pack_" + pageNum + "p_" + System.currentTimeMillis() + ".pdf");
                Publisher.SavedResult saved = publishTempFile(ctx, outFile, outName, "application/pdf", subdir, storageTreeUri, false);
                VexzhaNotifications.showComplete(ctx, "img2pdf_" + outName, saved.filename, saved.displayPath, saved.uri, saved.mime);
                JSObject out = buildSavedResponse(saved, "pdfdocument");
                out.put("pages", pageNum);
                call.resolve(out);
            } catch (Throwable e) {
                call.reject("Images to PDF failed: " + Sanitizer.redactThrowable(e));
            } finally {
                try { outDoc.close(); } catch (Exception ignored) {}
                if (outFile != null && outFile.exists()) outFile.delete();
            }
        });
    }

    private static Bitmap decodeBoundedBitmap(ContentResolver cr, String src, int maxDim) {
        try {
            BitmapFactory.Options bounds = new BitmapFactory.Options();
            bounds.inJustDecodeBounds = true;
            if (src.startsWith("content://")) {
                try (InputStream is = cr.openInputStream(Uri.parse(src))) {
                    if (is != null) BitmapFactory.decodeStream(is, null, bounds);
                }
            } else {
                String path = src.startsWith("file://") ? Uri.parse(src).getPath() : src;
                if (path != null) BitmapFactory.decodeFile(path, bounds);
            }
            int sample = 1;
            int longest = Math.max(bounds.outWidth, bounds.outHeight);
            while (longest / sample > maxDim) {
                sample *= 2;
            }
            BitmapFactory.Options opts = new BitmapFactory.Options();
            opts.inSampleSize = sample;
            if (src.startsWith("content://")) {
                try (InputStream is = cr.openInputStream(Uri.parse(src))) {
                    return is != null ? BitmapFactory.decodeStream(is, null, opts) : null;
                }
            } else {
                String path = src.startsWith("file://") ? Uri.parse(src).getPath() : src;
                return path != null ? BitmapFactory.decodeFile(path, opts) : null;
            }
        } catch (Exception e) {
            return null;
        }
    }

    @PluginMethod
    public void compressPdf(PluginCall call) {
        String srcInput = firstNonEmpty(call.getString("uri", ""), call.getString("path", ""));
        String b64 = call.getString("base64", "");
        int quality = Math.max(30, Math.min(95, call.getInt("quality", 60)));
        String subdir = call.getString("subdir", "");
        String storageTreeUri = call.getString("storageTreeUri", "");
        if (srcInput.isEmpty() && b64.isEmpty()) {
            call.reject("uri, path, or base64 required");
            return;
        }
        executor.execute(() -> {
            Context ctx = getContext();
            if (ctx == null) {
                call.reject("Context unavailable");
                return;
            }
            File[] tempIn = new File[1];
            ParcelFileDescriptor pfd = null;
            PdfRenderer renderer = null;
            PdfDocument outDoc = null;
            File outFile = null;
            try {
                pfd = openInputPfd(ctx, srcInput, b64, ".pdf", tempIn);
                renderer = new PdfRenderer(pfd);
                outDoc = new PdfDocument();
                int count = renderer.getPageCount();
                for (int i = 0; i < count; i++) {
                    PdfRenderer.Page page = renderer.openPage(i);
                    Bitmap bmp;
                    try {
                        int w = Math.max(1, Math.min(2400, page.getWidth()));
                        int h = Math.max(1, Math.min(2400, page.getHeight()));
                        bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
                        bmp.eraseColor(Color.WHITE);
                        page.render(bmp, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY);
                    } finally {
                        page.close();
                    }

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

                outFile = new File(ctx.getCacheDir(), "vexzha_compressed_" + System.currentTimeMillis() + ".pdf");
                try (FileOutputStream fos = new FileOutputStream(outFile)) {
                    outDoc.writeTo(fos);
                }
                String outName = "vexzha_compressed_" + System.currentTimeMillis() + ".pdf";
                Publisher.SavedResult saved = publishTempFile(ctx, outFile, outName, "application/pdf", subdir, storageTreeUri, false);
                VexzhaNotifications.showComplete(ctx, "pdfcomp_" + outName, saved.filename, saved.displayPath, saved.uri, saved.mime);
                call.resolve(buildSavedResponse(saved, "pdfrenderer"));
            } catch (Throwable e) {
                call.reject("PDF compression failed: " + Sanitizer.redactThrowable(e));
            } finally {
                try { if (outDoc != null) outDoc.close(); } catch (Exception ignored) {}
                try { if (renderer != null) renderer.close(); } catch (Exception ignored) {}
                try { if (pfd != null) pfd.close(); } catch (Exception ignored) {}
                if (tempIn[0] != null && tempIn[0].exists()) tempIn[0].delete();
                if (outFile != null && outFile.exists()) outFile.delete();
            }
        });
    }
}
