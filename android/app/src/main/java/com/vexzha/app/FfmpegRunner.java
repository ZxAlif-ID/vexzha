package com.vexzha.app;

import android.content.Context;
import java.io.BufferedReader;
import java.io.File;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public final class FfmpegRunner {
    public interface ProgressCallback {
        void onProgress(long outTimeMs, String line);
    }

    public static final class Result {
        public final boolean ok;
        public final boolean canceled;
        public final int exitCode;
        public final String redactedLog;

        public Result(boolean ok, boolean canceled, int exitCode, String redactedLog) {
            this.ok = ok;
            this.canceled = canceled;
            this.exitCode = exitCode;
            this.redactedLog = redactedLog != null ? redactedLog : "";
        }
    }

    private static final ConcurrentHashMap<String, Process> RUNNING_PROCESSES = new ConcurrentHashMap<>();
    private static final Set<String> CANCELLED_TASKS = ConcurrentHashMap.newKeySet();
    private static final Pattern TIME_PATTERN = Pattern.compile("time=(\\d+):(\\d{2}):(\\d{2})\\.(\\d{2})");

    private FfmpegRunner() {}

    public static List<String> buildMuxCommand(
        String videoPath,
        String audioPath,
        String outPath,
        boolean transcodeAudioToAac
    ) {
        List<String> args = new ArrayList<>();
        args.add("-i");
        args.add(videoPath);
        args.add("-i");
        args.add(audioPath);
        args.add("-c:v");
        args.add("copy");
        if (transcodeAudioToAac) {
            args.add("-c:a");
            args.add("aac");
            args.add("-b:a");
            args.add("192k");
        } else {
            args.add("-c:a");
            args.add("copy");
        }
        args.add("-shortest");
        args.add("-movflags");
        args.add("+faststart");
        args.add(outPath);
        return args;
    }

    public static List<String> buildExtractAudioCommand(String inputPath, String outPath, String outExt) {
        List<String> args = new ArrayList<>();
        args.add("-i");
        args.add(inputPath);
        args.add("-vn");
        String ext = outExt != null ? outExt.toLowerCase(Locale.US) : "m4a";
        if ("mp3".equals(ext)) {
            args.addAll(Arrays.asList("-c:a", "libmp3lame", "-q:a", "2"));
        } else if ("flac".equals(ext)) {
            args.addAll(Arrays.asList("-c:a", "flac"));
        } else if ("wav".equals(ext)) {
            args.addAll(Arrays.asList("-c:a", "pcm_s16le"));
        } else {
            args.addAll(Arrays.asList("-c:a", "aac", "-b:a", "192k"));
        }
        args.add(outPath);
        return args;
    }

    public static List<String> buildVideoProcessCommand(
        String inputPath,
        String outPath,
        int maxWidth,
        int fps,
        String codec,
        int bitrateBps
    ) {
        List<String> args = new ArrayList<>();
        args.add("-i");
        args.add(inputPath);
        if (maxWidth > 0) {
            args.add("-vf");
            args.add("scale='min(" + maxWidth + ",iw)':-2");
        }
        if (fps > 0) {
            args.add("-r");
            args.add(String.valueOf(fps));
        }
        String c = codec != null ? codec.toLowerCase(Locale.US) : "h264";
        String vCodec = ("hevc".equals(c) || "h265".equals(c)) ? "libx265" : "libx264";
        int kbps = Math.max(300, Math.min(20000, bitrateBps / 1000));
        args.addAll(Arrays.asList(
            "-c:v", vCodec,
            "-b:v", kbps + "k",
            "-preset", "veryfast",
            "-c:a", "aac",
            "-b:a", "128k",
            "-movflags", "+faststart",
            outPath
        ));
        return args;
    }

    public static long parseTimeMsFromLine(String line) {
        if (line == null || line.isEmpty()) return -1L;
        Matcher m = TIME_PATTERN.matcher(line);
        if (!m.find()) return -1L;
        try {
            long hh = Long.parseLong(m.group(1));
            long mm = Long.parseLong(m.group(2));
            long ss = Long.parseLong(m.group(3));
            long cs = Long.parseLong(m.group(4));
            return ((hh * 3600L) + (mm * 60L) + ss) * 1000L + (cs * 10L);
        } catch (NumberFormatException e) {
            return -1L;
        }
    }

    public static File resolveFfmpegBinary(Context ctx) {
        if (ctx == null) return null;
        String nativeDir = ctx.getApplicationInfo().nativeLibraryDir;
        if (nativeDir != null) {
            File f = new File(nativeDir, "libffmpeg.so");
            if (f.exists() && f.canExecute()) return f;
        }
        File unpacked = new File(ctx.getNoBackupFilesDir(), "youtubedl-android/packages/ffmpeg/usr/bin/ffmpeg");
        if (unpacked.exists() && unpacked.canExecute()) return unpacked;
        return null;
    }

    public static boolean isAvailable(Context ctx) {
        return resolveFfmpegBinary(ctx) != null;
    }

    public static boolean cancel(String taskId) {
        if (taskId == null || taskId.trim().isEmpty()) return false;
        CANCELLED_TASKS.add(taskId);
        Process p = RUNNING_PROCESSES.remove(taskId);
        if (p != null) {
            try {
                p.destroyForcibly();
            } catch (Exception ignored) {}
            return true;
        }
        return false;
    }

    public static void cancelAll() {
        for (String id : RUNNING_PROCESSES.keySet()) {
            cancel(id);
        }
    }

    public static boolean isCancelled(String taskId) {
        return taskId != null && CANCELLED_TASKS.contains(taskId);
    }

    public static void clearCancelFlag(String taskId) {
        if (taskId != null) {
            CANCELLED_TASKS.remove(taskId);
        }
    }

    public static Result run(
        Context ctx,
        String taskId,
        List<String> args,
        ProgressCallback callback
    ) {
        if (ctx == null || args == null || args.isEmpty()) {
            return new Result(false, false, -1, "Invalid ffmpeg arguments");
        }
        String key = (taskId != null && !taskId.trim().isEmpty()) ? taskId.trim() : ("ff_" + System.nanoTime());
        if (CANCELLED_TASKS.contains(key)) {
            CANCELLED_TASKS.remove(key);
            return new Result(false, true, -1, "Cancelled before start");
        }

        File bin = resolveFfmpegBinary(ctx);
        if (bin == null) {
            return new Result(false, false, -1, "FFmpeg binary unavailable");
        }

        List<String> cmd = new ArrayList<>();
        cmd.add(bin.getAbsolutePath());
        cmd.add("-y");
        cmd.addAll(args);

        StringBuilder logBuf = new StringBuilder();
        Process proc = null;
        try {
            ProcessBuilder pb = new ProcessBuilder(cmd);
            pb.redirectErrorStream(true);
            String nativeDir = ctx.getApplicationInfo().nativeLibraryDir;
            File ffLib = new File(ctx.getNoBackupFilesDir(), "youtubedl-android/packages/ffmpeg/usr/lib");
            File pyLib = new File(ctx.getNoBackupFilesDir(), "youtubedl-android/packages/python/usr/lib");
            String ldPath = (nativeDir != null ? nativeDir : "")
                + ":" + ffLib.getAbsolutePath()
                + ":" + pyLib.getAbsolutePath();
            String existingLd = pb.environment().get("LD_LIBRARY_PATH");
            if (existingLd != null && !existingLd.isEmpty()) {
                ldPath = ldPath + ":" + existingLd;
            }
            pb.environment().put("LD_LIBRARY_PATH", ldPath);

            proc = pb.start();
            RUNNING_PROCESSES.put(key, proc);

            try (BufferedReader br = new BufferedReader(new InputStreamReader(proc.getInputStream(), StandardCharsets.UTF_8))) {
                String line;
                while ((line = br.readLine()) != null) {
                    if (CANCELLED_TASKS.contains(key) || Thread.currentThread().isInterrupted()) {
                        proc.destroyForcibly();
                        return new Result(false, true, -1, Sanitizer.redactDiagnostic(logBuf.toString()));
                    }
                    if (logBuf.length() < 4096) {
                        logBuf.append(line).append('\n');
                    }
                    if (callback != null) {
                        long tMs = parseTimeMsFromLine(line);
                        if (tMs >= 0L) {
                            callback.onProgress(tMs, line);
                        }
                    }
                }
            }

            boolean finished = proc.waitFor(10, TimeUnit.MINUTES);
            if (CANCELLED_TASKS.contains(key) || Thread.currentThread().isInterrupted()) {
                proc.destroyForcibly();
                return new Result(false, true, -1, Sanitizer.redactDiagnostic(logBuf.toString()));
            }
            if (!finished) {
                proc.destroyForcibly();
                return new Result(false, false, -1, "FFmpeg timed out");
            }
            int code = proc.exitValue();
            return new Result(code == 0, false, code, Sanitizer.redactDiagnostic(logBuf.toString()));
        } catch (Exception e) {
            boolean wasCancelled = CANCELLED_TASKS.contains(key);
            if (e.getMessage() != null) {
                logBuf.append(e.getMessage());
            }
            return new Result(false, wasCancelled, -1, Sanitizer.redactDiagnostic(logBuf.toString()));
        } finally {
            RUNNING_PROCESSES.remove(key);
            CANCELLED_TASKS.remove(key);
            if (proc != null) {
                try {
                    proc.destroy();
                } catch (Exception ignored) {}
            }
        }
    }
}
