package com.vexzha.app;

import android.content.Context;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.yausername.aria2c.Aria2c;
import com.yausername.ffmpeg.FFmpeg;
import com.yausername.youtubedl_android.YoutubeDL;
import com.yausername.youtubedl_android.YoutubeDLRequest;
import com.yausername.youtubedl_android.YoutubeDLResponse;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.lang.reflect.Field;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Enumeration;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;
import kotlin.Unit;
import kotlin.jvm.functions.Function3;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import org.json.JSONException;
import org.json.JSONObject;

@CapacitorPlugin(name = "VexzhaEngine")
public class VexzhaEnginePlugin extends Plugin {
    public interface ProgressRelay {
        void onProgress(float percent, long etaSeconds, String line);
    }

    public interface UnifiedProgressRelay {
        void onProgress(String phase, long bytes, long total, int percent, long speedBps, long etaSeconds, String engine);
    }

    private static final Object INIT_LOCK = new Object();
    private static volatile boolean initialized = false;
    private static volatile boolean ytdlpReady = false;
    private static volatile boolean ffmpegAvailable = false;
    private static volatile boolean aria2cAvailable = false;
    private static volatile String ytdlpVersion = "";
    private static volatile String initError = "";

    private static final ConcurrentHashMap<String, String> CANCEL_REASONS = new ConcurrentHashMap<>();
    private static final Set<String> ACTIVE_EXTRACTS = ConcurrentHashMap.newKeySet();

    private final ExecutorService executor = Executors.newCachedThreadPool();

    @Override
    protected void handleOnDestroy() {
        executor.shutdownNow();
        super.handleOnDestroy();
    }

    public static boolean isReady() {
        return ytdlpReady;
    }

    public static boolean isFfmpegAvailable() {
        return ffmpegAvailable;
    }

    public static boolean isAria2cAvailable() {
        return aria2cAvailable;
    }

    public static String getInitError() {
        return initError;
    }

    private static String describeThrowable(Throwable t) {
        if (t == null) return "Unknown error";
        String msg = t.getMessage();
        if ((msg == null || msg.trim().isEmpty()) && t.getCause() != null) {
            Throwable c = t.getCause();
            msg = c.getClass().getSimpleName() + ": " + c.getMessage();
        }
        return Sanitizer.redactDiagnostic(t.getClass().getSimpleName() + ": " + (msg != null ? msg : "null"));
    }

    public static boolean ensureInitialized(Context ctx) {
        if (ctx == null) return false;
        if (initialized && ytdlpReady) return true;
        synchronized (INIT_LOCK) {
            if (initialized && ytdlpReady) return true;
            Context appCtx = ctx.getApplicationContext();
            if (appCtx == null) appCtx = ctx;
            StringBuilder errSb = new StringBuilder();
            try {
                YoutubeDL.getInstance().init(appCtx);
                ytdlpReady = true;
                try {
                    String ver = YoutubeDL.getInstance().version(appCtx);
                    ytdlpVersion = ver != null ? ver.trim() : "";
                } catch (Throwable ignored) {}
            } catch (Throwable t) {
                ytdlpReady = false;
                errSb.append("yt-dlp: ").append(describeThrowable(t));
            }
            try {
                FFmpeg.getInstance().init(appCtx);
                ffmpegAvailable = FfmpegRunner.resolveFfmpegBinary(appCtx) != null;
            } catch (Throwable t) {
                ffmpegAvailable = false;
                if (errSb.length() > 0) errSb.append(" | ");
                errSb.append("ffmpeg: ").append(describeThrowable(t));
            }
            try {
                Aria2c.getInstance().init(appCtx);
                aria2cAvailable = true;
            } catch (Throwable t) {
                aria2cAvailable = false;
                if (errSb.length() > 0) errSb.append(" | ");
                errSb.append("aria2c: ").append(describeThrowable(t));
            }
            initError = errSb.toString();
            initialized = true;
            return ytdlpReady;
        }
    }

    public static File resolveFfmpegBinary(Context ctx) {
        return FfmpegRunner.resolveFfmpegBinary(ctx);
    }

    public static boolean runFfmpeg(Context ctx, List<String> args, StringBuilder logOut) {
        if (ctx == null || args == null || args.isEmpty()) return false;
        ensureInitialized(ctx);
        FfmpegRunner.Result res = FfmpegRunner.run(ctx, null, args, null);
        if (logOut != null && !res.redactedLog.isEmpty()) {
            logOut.append(res.redactedLog);
        }
        return res.ok;
    }

    private static boolean hasPythonModule(Context ctx, String modulePrefix) {
        String prefixLow = modulePrefix.toLowerCase(Locale.US);
        File pyPkg = new File(ctx.getNoBackupFilesDir(), "youtubedl-android/packages/python");
        if (pyPkg.exists()) {
            File[] matches = findMatchingDirs(pyPkg, prefixLow, 4);
            if (matches.length > 0) return true;
        }
        File extDir = new File(ctx.getFilesDir(), "extractors");
        if (extDir.exists()) {
            File[] files = extDir.listFiles();
            if (files != null) {
                for (File f : files) {
                    String n = f.getName().toLowerCase(Locale.US);
                    if (n.contains(prefixLow)) return true;
                    if (n.endsWith(".pyz") && f.isFile()) {
                        if (pyzContainsModule(f, prefixLow)) return true;
                    }
                }
            }
        }
        return false;
    }

    private static boolean pyzContainsModule(File pyzFile, String modulePrefix) {
        try (ZipFile zf = new ZipFile(pyzFile)) {
            Enumeration<? extends ZipEntry> entries = zf.entries();
            String dirPrefix = modulePrefix + "/";
            String filePrefix = modulePrefix + ".";
            while (entries.hasMoreElements()) {
                ZipEntry e = entries.nextElement();
                String name = e.getName().toLowerCase(Locale.US);
                if (name.equals(modulePrefix) || name.startsWith(dirPrefix) || name.startsWith(filePrefix)
                        || name.contains("/" + dirPrefix)) {
                    return true;
                }
            }
        } catch (Exception ignored) {}
        return false;
    }

    private static File[] findMatchingDirs(File root, String prefix, int depth) {
        java.util.List<File> found = new java.util.ArrayList<>();
        if (depth < 0 || root == null || !root.isDirectory()) return new File[0];
        File[] children = root.listFiles();
        if (children == null) return new File[0];
        for (File c : children) {
            String n = c.getName().toLowerCase(Locale.US);
            if (n.startsWith(prefix)) {
                found.add(c);
            } else if (c.isDirectory() && depth > 0) {
                for (File sub : findMatchingDirs(c, prefix, depth - 1)) {
                    found.add(sub);
                }
            }
        }
        return found.toArray(new File[0]);
    }

    public static JSONObject getEngineStatusJson(Context ctx) throws JSONException {
        ensureInitialized(ctx);
        boolean gdl = ytdlpReady && hasPythonModule(ctx, "gallery_dl");
        boolean cffi = ytdlpReady && hasPythonModule(ctx, "curl_cffi");
        JSONObject engines = new JSONObject();
        engines.put("vexzhaJs", true);
        engines.put("ytDlp", ytdlpReady);
        engines.put("galleryDl", gdl);
        engines.put("ffmpeg", ffmpegAvailable);
        engines.put("aria2c", aria2cAvailable);
        engines.put("curlCffi", cffi);

        JSONObject out = new JSONObject();
        out.put("ok", true);
        out.put("ready", ytdlpReady);
        out.put("platform", "android-overpower");
        out.put("ytdlpVersion", ytdlpVersion);
        out.put("ffmpegAvailable", ffmpegAvailable);
        out.put("aria2cAvailable", aria2cAvailable);
        out.put("galleryDlAvailable", gdl);
        out.put("curlCffiAvailable", cffi);
        if (!initError.isEmpty()) {
            out.put("initError", initError);
        }
        out.put("engines", engines);
        return out;
    }

    private static File writeTempCookiesFile(Context ctx, String cookieHeader, String targetUrl) {
        if (cookieHeader == null || cookieHeader.trim().isEmpty()) return null;
        String trimmed = cookieHeader.trim();
        try {
            File privateDir = new File(ctx.getApplicationContext().getFilesDir(), "private_ck");
            if (!privateDir.exists()) {
                privateDir.mkdirs();
            }
            privateDir.setReadable(false, false);
            privateDir.setReadable(true, true);
            privateDir.setWritable(false, false);
            privateDir.setWritable(true, true);

            File tmp = File.createTempFile("vx_ck_", ".txt", privateDir);
            tmp.setReadable(false, false);
            tmp.setReadable(true, true);
            tmp.setWritable(false, false);
            tmp.setWritable(true, true);

            try (FileOutputStream fos = new FileOutputStream(tmp)) {
                if (trimmed.contains("# Netscape") || trimmed.contains("\t")) {
                    fos.write(trimmed.getBytes(StandardCharsets.UTF_8));
                } else {
                    String host = android.net.Uri.parse(targetUrl).getHost();
                    if (host == null || host.isEmpty()) host = ".example.com";
                    String domain = host.startsWith(".") ? host : "." + host;
                    long exp = (System.currentTimeMillis() / 1000L) + 86400L * 30L;
                    StringBuilder sb = new StringBuilder("# Netscape HTTP Cookie File\n");
                    for (String part : trimmed.split(";")) {
                        String p = part.trim();
                        int eq = p.indexOf('=');
                        if (eq > 0) {
                            String name = p.substring(0, eq).trim();
                            String val = p.substring(eq + 1).trim();
                            sb.append(domain).append("\tTRUE\t/\tTRUE\t").append(exp).append('\t')
                              .append(name).append('\t').append(val).append('\n');
                        }
                    }
                    fos.write(sb.toString().getBytes(StandardCharsets.UTF_8));
                }
            }
            return tmp;
        } catch (Exception e) {
            return null;
        }
    }

    public static JSONObject extractWithYtDlpSync(Context ctx, String url, String cookieHeader, String playlistItems) throws Exception {
        return extractWithYtDlpSync(ctx, url, cookieHeader, playlistItems, "extract_" + System.nanoTime());
    }

    public static JSONObject extractWithYtDlpSync(
        Context ctx,
        String url,
        String cookieHeader,
        String playlistItems,
        String processId
    ) throws Exception {
        if (!ensureInitialized(ctx)) {
            throw new IllegalStateException("YoutubeDL engine failed to initialize" + (!initError.isEmpty() ? (": " + initError) : ""));
        }
        String effectiveCookie = (cookieHeader != null && !cookieHeader.trim().isEmpty())
            ? cookieHeader.trim()
            : VxImageProxy.resolveCookieForUrl(ctx, url);

        String pid = (processId != null && !processId.trim().isEmpty()) ? processId.trim() : ("extract_" + System.nanoTime());
        CANCEL_REASONS.remove(pid);
        ACTIVE_EXTRACTS.add(pid);

        File cookieFile = null;
        try {
            YoutubeDLRequest request = new YoutubeDLRequest(url);
            request.addOption("--dump-single-json");
            request.addOption("--no-warnings");
            request.addOption("--ignore-errors");
            if (playlistItems != null && !playlistItems.trim().isEmpty()) {
                request.addOption("--playlist-items", playlistItems.trim());
            } else {
                request.addOption("--no-playlist");
            }

            if (!effectiveCookie.isEmpty()) {
                cookieFile = writeTempCookiesFile(ctx, effectiveCookie, url);
                if (cookieFile != null) {
                    request.addOption("--cookies", cookieFile.getAbsolutePath());
                } else {
                    request.addOption("--add-header", "Cookie:" + effectiveCookie);
                }
            }

            YoutubeDLResponse response = YoutubeDL.getInstance().execute(request, pid, null);
            if (CANCEL_REASONS.containsKey(pid)) {
                throw new Publisher.CanceledException("Download cancelled");
            }
            String rawOut = response.getOut() != null ? response.getOut().trim() : "";
            if (rawOut.isEmpty()) {
                throw new IllegalStateException(response.getErr() != null && !response.getErr().isEmpty()
                    ? Sanitizer.redactDiagnostic(response.getErr())
                    : "Empty yt-dlp metadata response");
            }
            int jsonStart = rawOut.indexOf('{');
            if (jsonStart > 0) rawOut = rawOut.substring(jsonStart);
            JSONObject data = new JSONObject(rawOut);
            JSONObject out = new JSONObject();
            out.put("ok", true);
            out.put("data", data);
            return out;
        } catch (Throwable e) {
            if (CANCEL_REASONS.containsKey(pid) || isCanceledException(e)) {
                throw new Publisher.CanceledException("Download cancelled");
            }
            throw new IllegalStateException(describeThrowable(e), e);
        } finally {
            ACTIVE_EXTRACTS.remove(pid);
            CANCEL_REASONS.remove(pid);
            if (cookieFile != null && cookieFile.exists()) {
                cookieFile.delete();
            }
        }
    }

    public static JSONObject downloadWithYtDlpSync(
        Context ctx,
        String taskId,
        String url,
        String formatId,
        boolean audioOnly,
        String cookieHeader,
        String filename,
        boolean useAria2c,
        ProgressRelay relay
    ) throws Exception {
        return downloadWithYtDlpSync(
            ctx, taskId, url, formatId, audioOnly, cookieHeader, filename,
            useAria2c, false, "", "", true, "mp4", false, false, relay, null, null
        );
    }

    public static JSONObject downloadWithYtDlpSync(
        Context ctx,
        String taskId,
        String url,
        String formatId,
        boolean audioOnly,
        String cookieHeader,
        String filename,
        boolean useAria2c,
        boolean isPlaylist,
        String subdir,
        String storageTreeUri,
        boolean saveToPhotos,
        String mergeFormat,
        ProgressRelay legacyRelay,
        UnifiedProgressRelay progressRelay,
        DownloadForegroundService.StateObserver stateEmitter
    ) throws Exception {
        return downloadWithYtDlpSync(
            ctx, taskId, url, formatId, audioOnly, cookieHeader, filename,
            useAria2c, isPlaylist, subdir, storageTreeUri, saveToPhotos, mergeFormat,
            false, false, legacyRelay, progressRelay, stateEmitter
        );
    }

    public static JSONObject downloadWithYtDlpSync(
        Context ctx,
        String taskId,
        String url,
        String formatId,
        boolean audioOnly,
        String cookieHeader,
        String filename,
        boolean useAria2c,
        boolean isPlaylist,
        String subdir,
        String storageTreeUri,
        boolean saveToPhotos,
        String mergeFormat,
        boolean embedSubs,
        boolean embedThumb,
        ProgressRelay legacyRelay,
        UnifiedProgressRelay progressRelay,
        DownloadForegroundService.StateObserver stateEmitter
    ) throws Exception {
        if (!ensureInitialized(ctx)) {
            throw new IllegalStateException("YoutubeDL engine failed to initialize" + (!initError.isEmpty() ? (": " + initError) : ""));
        }
        String effectiveCookie = (cookieHeader != null && !cookieHeader.trim().isEmpty())
            ? cookieHeader.trim()
            : VxImageProxy.resolveCookieForUrl(ctx, url);

        File stageDir = new File(new File(ctx.getCacheDir(), "ytdlp_stage"), Sanitizer.sanitizeFilename(taskId, "task"));
        File cookieFile = null;
        String labelName = (filename != null && !filename.trim().isEmpty()) ? filename.trim() : "media";
        String initialEngine = (useAria2c && aria2cAvailable) ? "aria2c" : "yt-dlp";
        JobRegistry reg = null;
        boolean serviceAcquired = false;

        try {
            if (!stageDir.exists()) stageDir.mkdirs();
            reg = JobRegistry.getInstance(ctx);
            final JobRegistry activeReg = reg;
            CANCEL_REASONS.remove(taskId);

            JobRegistry.JobRecord startRec = reg.startJob(
                taskId, "engine", initialEngine, labelName, audioOnly ? "audio/mp4" : "video/mp4"
            );
            if (stateEmitter != null && startRec != null) {
                stateEmitter.onStateChanged(JobRegistry.buildStatePayload(startRec));
            }
            if (progressRelay != null) {
                progressRelay.onProgress("fetching", 0L, 0L, 0, 0L, -1L, initialEngine);
            }

            DownloadForegroundService.acquire(
                ctx,
                "engine",
                taskId,
                "Downloading " + labelName,
                "Starting engine...",
                0,
                reason -> {
                    CANCEL_REASONS.put(taskId, reason);
                    DownloadForegroundService.killTaskProcessTree(taskId);
                    Publisher.deleteRecursively(stageDir);
                }
            );
            serviceAcquired = true;
            YoutubeDLRequest request = new YoutubeDLRequest(url);
            request.addOption("--no-mtime");
            request.addOption("--newline");
            request.addOption("--no-warnings");
            if (!isPlaylist) {
                request.addOption("--no-playlist");
            }

            String stem = "";
            if (filename != null && !filename.trim().isEmpty()) {
                String clean = Sanitizer.sanitizeFilename(filename.trim(), "vexzha_media");
                int dot = clean.lastIndexOf('.');
                stem = dot > 0 ? clean.substring(0, dot) : clean;
            }
            String outTmpl = stageDir.getAbsolutePath() + "/" + (stem.isEmpty() ? "%(title).80s" : stem) + ".%(ext)s";
            request.addOption("-o", outTmpl);

            String effMerge = (mergeFormat != null && !mergeFormat.trim().isEmpty())
                ? mergeFormat.trim().toLowerCase(Locale.US)
                : "mp4";

            if (audioOnly) {
                request.addOption("-x");
                request.addOption("--audio-format", "m4a");
                request.addOption("--audio-quality", "0");
            } else {
                if (formatId != null && !formatId.trim().isEmpty()) {
                    request.addOption("-f", formatId.trim());
                } else {
                    request.addOption("-f", "bestvideo[ext=mp4]+bestaudio[ext=m4a]/bestvideo+bestaudio/best");
                }
                request.addOption("--merge-output-format", effMerge);
            }

            String lowUrl = url != null ? url.toLowerCase(Locale.US) : "";
            boolean isManifestUrl = lowUrl.contains(".m3u8") || lowUrl.contains(".mpd");
            if (useAria2c && aria2cAvailable && !isManifestUrl) {
                request.addOption("--downloader", "aria2c");
                request.addOption("--downloader-args", "aria2c:-x 8 -k 1M");
            }
            if (embedSubs) {
                request.addOption("--write-subs");
                request.addOption("--write-auto-subs");
                request.addOption("--embed-subs");
            }
            if (embedThumb) {
                request.addOption("--embed-thumbnail");
            }

            if (!effectiveCookie.isEmpty()) {
                cookieFile = writeTempCookiesFile(ctx, effectiveCookie, url);
                if (cookieFile != null) {
                    request.addOption("--cookies", cookieFile.getAbsolutePath());
                } else {
                    request.addOption("--add-header", "Cookie:" + effectiveCookie);
                }
            }

            final boolean[] enteredMerge = {false};
            Function3<Float, Long, String, Unit> cb = (progress, etaInSeconds, line) -> {
                if (CANCEL_REASONS.containsKey(taskId)) {
                    return Unit.INSTANCE;
                }
                float p = progress != null ? progress : 0f;
                long eta = etaInSeconds != null ? etaInSeconds : -1L;
                String msg = line != null ? line : "";
                String lowMsg = msg.toLowerCase(Locale.US);
                boolean isMergingLine = lowMsg.contains("[merger]")
                    || lowMsg.contains("[ffmpeg]")
                    || lowMsg.contains("merging formats")
                    || lowMsg.contains("[extractaudio]");
                String phase = isMergingLine ? "merging" : "downloading";
                String activeEngine = isMergingLine ? "ffmpeg" : initialEngine;

                if (isMergingLine && !enteredMerge[0]) {
                    enteredMerge[0] = true;
                    JobRegistry.JobRecord mRec = activeReg.transitionState(taskId, JobRegistry.STATE_MERGING, JobRegistry.REASON_NONE, null);
                    if (stateEmitter != null && mRec != null) {
                        stateEmitter.onStateChanged(JobRegistry.buildStatePayload(mRec));
                    }
                }

                int pct = Math.max(0, Math.min(99, Math.round(p)));
                activeReg.updateProgressInMemory(taskId, phase, 0L, 0L, pct);

                if (legacyRelay != null) {
                    legacyRelay.onProgress(p, eta, msg);
                }
                if (progressRelay != null) {
                    progressRelay.onProgress(phase, 0L, 0L, pct, 0L, eta, activeEngine);
                }
                DownloadForegroundService.updateProgress(
                    ctx, "engine", taskId, "Downloading " + labelName,
                    isMergingLine ? "Merging media..." : (pct + "%"), pct
                );
                return Unit.INSTANCE;
            };

            YoutubeDL.getInstance().execute(request, taskId, cb);

            if (CANCEL_REASONS.containsKey(taskId)) {
                throw new Publisher.CanceledException("Download cancelled");
            }

            File produced = pickProducedFile(stageDir);
            if (produced == null || !produced.exists() || produced.length() <= 0) {
                throw new IllegalStateException("Engine finished but produced no output file");
            }

            String finalName = (filename != null && !filename.trim().isEmpty())
                ? preserveOrApplyExt(filename.trim(), produced.getName())
                : produced.getName();
            String mime = MediaPaths.inferMime(finalName, null);
            boolean effSaveToPhotos = saveToPhotos && (mime.startsWith("image/") || mime.startsWith("video/"));

            JobRegistry.JobRecord verRec = reg.transitionState(taskId, JobRegistry.STATE_VERIFYING, JobRegistry.REASON_NONE, null);
            if (stateEmitter != null && verRec != null) stateEmitter.onStateChanged(JobRegistry.buildStatePayload(verRec));
            if (progressRelay != null) progressRelay.onProgress("verifying", produced.length(), produced.length(), 99, 0L, 0L, initialEngine);

            JobRegistry.JobRecord pubRec = reg.transitionState(taskId, JobRegistry.STATE_PUBLISHING, JobRegistry.REASON_NONE, null);
            if (stateEmitter != null && pubRec != null) stateEmitter.onStateChanged(JobRegistry.buildStatePayload(pubRec));
            if (progressRelay != null) progressRelay.onProgress("publishing", produced.length(), produced.length(), 99, 0L, 0L, initialEngine);

            Publisher.PublishRequest pubReq = new Publisher.PublishRequest(
                finalName, mime, mime, subdir, storageTreeUri, effSaveToPhotos
            );
            Publisher.SavedResult saved = Publisher.publishStagedFile(ctx, produced, pubReq);

            JobRegistry.JobRecord doneRec = reg.markCompleted(
                taskId, saved.uri.toString(), saved.displayPath, saved.filename, saved.mime, saved.bytes
            );
            if (stateEmitter != null && doneRec != null) {
                stateEmitter.onStateChanged(JobRegistry.buildStatePayload(doneRec));
            }
            VexzhaNotifications.showComplete(ctx, taskId, saved.filename, saved.displayPath, saved.uri, saved.mime);

            JSONObject out = new JSONObject();
            out.put("ok", true);
            out.put("filename", saved.filename);
            out.put("uri", saved.uri.toString());
            out.put("path", saved.uri.toString());
            out.put("displayPath", saved.displayPath);
            out.put("mime", saved.mime);
            out.put("bytes", saved.bytes);
            return out;
        } catch (Publisher.IntegrityException ie) {
            String diag = describeThrowable(ie);
            if (reg != null) {
                JobRegistry.JobRecord errRec = reg.markError(taskId, ie.reasonCode, diag);
                if (stateEmitter != null && errRec != null) stateEmitter.onStateChanged(JobRegistry.buildStatePayload(errRec));
            }
            VexzhaNotifications.showFailed(ctx, taskId, labelName, diag);
            throw new IllegalStateException("Integrity check failed: " + diag, ie);
        } catch (Throwable e) {
            boolean cancelled = CANCEL_REASONS.containsKey(taskId)
                || (e instanceof Publisher.CanceledException)
                || isCanceledException(e);
            if (cancelled) {
                String reason = CANCEL_REASONS.getOrDefault(taskId, JobRegistry.REASON_USER_CANCEL);
                if (reg != null) {
                    JobRegistry.JobRecord cancelRec = reg.markCanceled(taskId, reason);
                    if (stateEmitter != null && cancelRec != null) {
                        stateEmitter.onStateChanged(JobRegistry.buildStatePayload(cancelRec));
                    }
                }
                throw new Publisher.CanceledException("Download cancelled");
            }
            String diag = describeThrowable(e);
            String reason = inferErrorReasonFromMessage(diag);
            if (reg != null) {
                JobRegistry.JobRecord errRec = reg.markError(taskId, reason, diag);
                if (stateEmitter != null && errRec != null) {
                    stateEmitter.onStateChanged(JobRegistry.buildStatePayload(errRec));
                }
            }
            VexzhaNotifications.showFailed(ctx, taskId, labelName, diag);
            throw new IllegalStateException(diag, e);
        } finally {
            CANCEL_REASONS.remove(taskId);
            if (serviceAcquired) {
                DownloadForegroundService.release(ctx, "engine", taskId);
            }
            if (cookieFile != null && cookieFile.exists()) {
                cookieFile.delete();
            }
            Publisher.deleteRecursively(stageDir);
        }
    }

    private static boolean isCanceledException(Throwable t) {
        if (t == null) return false;
        String cls = t.getClass().getSimpleName().toLowerCase(Locale.US);
        if (cls.contains("canceled")) return true;
        String msg = t.getMessage() != null ? t.getMessage().toLowerCase(Locale.US) : "";
        return msg.contains("canceled") || msg.contains("cancelled") || msg.contains("destroyed");
    }

    private static String inferErrorReasonFromMessage(String msg) {
        if (msg == null) return JobRegistry.REASON_NONE;
        String low = msg.toLowerCase(Locale.US);
        if (low.contains("403")) return JobRegistry.REASON_HTTP_403;
        if (low.contains("http error 4") || low.contains("http 404") || low.contains("http 410") || low.contains("http 401")) {
            return JobRegistry.REASON_HTTP_4XX;
        }
        return JobRegistry.REASON_NONE;
    }

    public static boolean cancelTaskInternal(Context ctx, String taskId, String reason) {
        if (taskId == null || taskId.trim().isEmpty()) return false;
        String id = taskId.trim();
        String effReason = (reason != null && !reason.isEmpty()) ? reason : JobRegistry.REASON_USER_CANCEL;
        boolean wasKnown = DownloadForegroundService.isTaskActive("engine", id) || ACTIVE_EXTRACTS.contains(id);
        CANCEL_REASONS.put(id, effReason);
        DownloadForegroundService.killTaskProcessTree(id);
        if (ctx != null) {
            Publisher.deleteTempFilesForTask(ctx, id);
            DownloadForegroundService.release(ctx, "engine", id);
            JobRegistry reg = JobRegistry.getInstance(ctx);
            JobRegistry.JobRecord rec = reg.getJob(id);
            if (rec != null && JobRegistry.isActiveState(rec.state)) {
                JobRegistry.JobRecord updated = reg.markCanceled(id, effReason);
                DownloadForegroundService.notifyObservers(JobRegistry.buildStatePayload(updated));
                wasKnown = true;
            }
        }
        return wasKnown;
    }

    private static String preserveOrApplyExt(String requested, String producedName) {
        int pDot = producedName.lastIndexOf('.');
        String pExt = pDot > 0 ? producedName.substring(pDot) : "";
        int rDot = requested.lastIndexOf('.');
        String rStem = rDot > 0 ? requested.substring(0, rDot) : requested;
        return pExt.isEmpty() ? requested : (rStem + pExt);
    }

    private static File pickProducedFile(File dir) {
        File[] files = dir.listFiles();
        if (files == null) return null;
        File best = null;
        for (File f : files) {
            if (!f.isFile()) continue;
            String n = f.getName().toLowerCase(Locale.US);
            if (n.endsWith(".part") || n.endsWith(".aria2") || n.endsWith(".ytdl") || n.endsWith(".temp")) continue;
            if (best == null || f.length() > best.length()) best = f;
        }
        return best;
    }

    private static YoutubeDL.UpdateChannel resolveStableChannel() throws Exception {
        Class<?> chCls = YoutubeDL.UpdateChannel.class;
        try {
            Class<?> stableCls = Class.forName(chCls.getName() + "$STABLE");
            Field inst = stableCls.getField("INSTANCE");
            return (YoutubeDL.UpdateChannel) inst.get(null);
        } catch (Exception ignored) {
            Field f = chCls.getField("STABLE");
            return (YoutubeDL.UpdateChannel) f.get(null);
        }
    }

    @PluginMethod
    public void getEngineStatus(PluginCall call) {
        executor.execute(() -> {
            try {
                JSONObject status = getEngineStatusJson(getContext());
                call.resolve(JSObject.fromJSONObject(status));
            } catch (Throwable e) {
                call.reject("Engine status error: " + describeThrowable(e));
            }
        });
    }

    @PluginMethod
    public void extractWithYtDlp(PluginCall call) {
        String url = call.getString("url", "").trim();
        if (url.isEmpty()) {
            call.reject("url is required");
            return;
        }
        String cookieHeader = call.getString("cookieHeader", "");
        String playlistItems = call.getString("playlistItems", "");
        String processId = call.getString("processId", call.getString("taskId", "extract_" + System.nanoTime()));

        executor.execute(() -> {
            try {
                JSONObject res = extractWithYtDlpSync(getContext(), url, cookieHeader, playlistItems, processId);
                call.resolve(JSObject.fromJSONObject(res));
            } catch (Publisher.CanceledException ce) {
                call.reject("Download cancelled");
            } catch (Throwable e) {
                call.reject("yt-dlp extract failed: " + describeThrowable(e));
            }
        });
    }

    @PluginMethod
    public void downloadWithYtDlp(PluginCall call) {
        String url = call.getString("url", "").trim();
        if (url.isEmpty()) {
            call.reject("url is required");
            return;
        }
        String taskId = call.getString("taskId", "ytdl_" + System.nanoTime());
        String formatId = call.getString("formatId", "");
        boolean audioOnly = call.getBoolean("audioOnly", false);
        String cookieHeader = call.getString("cookieHeader", call.getString("cookies", ""));
        String filename = call.getString("filename", "");
        boolean useAria2c = call.hasOption("useAria2c")
            ? call.getBoolean("useAria2c", true)
            : call.getBoolean("useAria2", true);
        boolean isPlaylist = call.getBoolean("isPlaylist", false);
        String subdir = call.getString("subdir", "");
        String storageTreeUri = call.getString("storageTreeUri", "");
        boolean saveToPhotos = call.getBoolean("saveToPhotos", true);
        String mergeFormat = call.getString("mergeFormat", "mp4");
        boolean embedSubs = call.getBoolean("embedSubs", false);
        boolean embedThumb = call.getBoolean("embedThumb", false);

        executor.execute(() -> {
            final long[] lastEmit = {0L};
            try {
                JSONObject res = downloadWithYtDlpSync(
                    getContext(),
                    taskId,
                    url,
                    formatId,
                    audioOnly,
                    cookieHeader,
                    filename,
                    useAria2c,
                    isPlaylist,
                    subdir,
                    storageTreeUri,
                    saveToPhotos,
                    mergeFormat,
                    embedSubs,
                    embedThumb,
                    null,
                    (phase, bytes, total, percent, speedBps, etaSeconds, engine) -> {
                        long now = System.currentTimeMillis();
                        if (now - lastEmit[0] < 200L && percent < 99 && "downloading".equals(phase)) return;
                        lastEmit[0] = now;
                        JSObject ev = new JSObject();
                        ev.put("taskId", taskId);
                        ev.put("phase", phase);
                        ev.put("bytes", Math.max(0L, bytes));
                        ev.put("total", Math.max(0L, total));
                        ev.put("percent", Math.max(0, Math.min(100, percent)));
                        ev.put("speed", Math.max(0L, speedBps));
                        ev.put("eta", etaSeconds);
                        ev.put("engine", engine);
                        notifyListeners("downloadProgress", ev);
                    },
                    payload -> {
                        try {
                            notifyListeners("downloadState", JSObject.fromJSONObject(payload));
                        } catch (Exception ignored) {}
                    }
                );
                call.resolve(JSObject.fromJSONObject(res));
            } catch (Publisher.CanceledException ce) {
                call.reject("Download cancelled");
            } catch (Throwable e) {
                call.reject("yt-dlp download failed: " + describeThrowable(e));
            }
        });
    }

    @PluginMethod
    public void cancelTask(PluginCall call) {
        cancelEngineDownload(call);
    }

    @PluginMethod
    public void cancelEngineDownload(PluginCall call) {
        String taskId = call.getString("taskId", "").trim();
        boolean cancelled = cancelTaskInternal(getContext(), taskId, JobRegistry.REASON_USER_CANCEL);
        JSObject out = new JSObject();
        out.put("ok", true);
        out.put("cancelled", cancelled);
        call.resolve(out);
    }

    @PluginMethod
    public void updateExtractors(PluginCall call) {
        String packUrl = call.getString("packUrl", "").trim();
        String expectedSha256 = call.getString("sha256", "").trim().toLowerCase(Locale.US);

        executor.execute(() -> {
            try {
                ensureInitialized(getContext());
                Object status = YoutubeDL.getInstance().updateYoutubeDL(getContext(), resolveStableChannel());
                String ver = YoutubeDL.getInstance().version(getContext());
                if (ver != null) ytdlpVersion = ver.trim();

                boolean packUpdated = false;
                String packSha = "";
                if (!packUrl.isEmpty()) {
                    if (expectedSha256.length() != 64) {
                        call.reject("Valid 64-char SHA-256 checksum is required for .pyz pack updates");
                        return;
                    }
                    packSha = downloadAndVerifyPyzPack(getContext(), packUrl, expectedSha256);
                    packUpdated = true;
                }

                JSObject out = new JSObject();
                out.put("ok", true);
                out.put("status", status != null ? status.toString() : "DONE");
                out.put("ytdlpVersion", ytdlpVersion);
                out.put("packUpdated", packUpdated);
                out.put("packSha256", packSha);
                call.resolve(out);
            } catch (Throwable e) {
                call.reject("Extractor update failed: " + describeThrowable(e));
            }
        });
    }

    private static String downloadAndVerifyPyzPack(Context ctx, String packUrl, String expectedSha256) throws Exception {
        if (!packUrl.startsWith("https://")) {
            throw new IllegalArgumentException("packUrl must use HTTPS");
        }
        File dir = new File(ctx.getFilesDir(), "extractors");
        if (!dir.exists() && !dir.mkdirs()) {
            throw new IllegalStateException("Cannot create extractors directory");
        }
        File tmp = new File(dir, "vexzha_pack.pyz.tmp");
        File dest = new File(dir, "vexzha_pack.pyz");

        OkHttpClient client = new OkHttpClient.Builder()
            .connectTimeout(20, TimeUnit.SECONDS)
            .readTimeout(60, TimeUnit.SECONDS)
            .build();
        Request req = new Request.Builder()
            .url(packUrl)
            .header("User-Agent", VxImageProxy.MOBILE_UA)
            .build();

        try (Response resp = client.newCall(req).execute()) {
            if (!resp.isSuccessful() || resp.body() == null) {
                throw new IllegalStateException("Pack HTTP " + resp.code());
            }
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] buf = new byte[16384];
            long total = 0L;
            long maxPackBytes = 16L * 1024L * 1024L;
            try (InputStream is = resp.body().byteStream();
                 FileOutputStream fos = new FileOutputStream(tmp)) {
                int n;
                while ((n = is.read(buf)) != -1) {
                    total += n;
                    if (total > maxPackBytes) {
                        throw new IllegalStateException("Extractor pack exceeds 16 MB limit");
                    }
                    md.update(buf, 0, n);
                    fos.write(buf, 0, n);
                }
            }
            byte[] digest = md.digest();
            StringBuilder hex = new StringBuilder();
            for (byte b : digest) {
                hex.append(String.format(Locale.US, "%02x", b & 0xff));
            }
            String actual = hex.toString();
            if (!actual.equalsIgnoreCase(expectedSha256)) {
                tmp.delete();
                throw new SecurityException("SHA-256 mismatch on extractor pack");
            }
            if (!tmp.renameTo(dest)) {
                throw new IllegalStateException("Failed to install verified extractor pack");
            }
            return actual;
        } finally {
            if (tmp.exists()) tmp.delete();
        }
    }
}
