package com.vexzha.app;

import android.content.ContentValues;
import android.content.Context;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.Locale;

public final class MediaPaths {
    private MediaPaths() {}

    public interface ProgressListener {
        void onProgress(long loaded, long total);
    }

    public static final class SavedResult {
        public final Uri uri;
        public final long bytes;
        public final String filename;
        public final String displayPath;
        public final String mime;

        public SavedResult(Uri uri, long bytes, String filename, String displayPath, String mime) {
            this.uri = uri;
            this.bytes = bytes;
            this.filename = filename;
            this.displayPath = displayPath;
            this.mime = mime;
        }
    }

    public static String inferMime(String filename, String headerMime) {
        if (headerMime != null) {
            String clean = headerMime.split(";", 2)[0].trim().toLowerCase(Locale.US);
            if (!clean.isEmpty() && !"application/octet-stream".equals(clean)) {
                return clean;
            }
        }
        String low = filename != null ? filename.toLowerCase(Locale.US) : "";
        if (low.endsWith(".png")) return "image/png";
        if (low.endsWith(".jpg") || low.endsWith(".jpeg")) return "image/jpeg";
        if (low.endsWith(".webp")) return "image/webp";
        if (low.endsWith(".gif")) return "image/gif";
        if (low.endsWith(".mp4") || low.endsWith(".m4v")) return "video/mp4";
        if (low.endsWith(".webm")) return "video/webm";
        if (low.endsWith(".mov")) return "video/quicktime";
        if (low.endsWith(".ts")) return "video/mp2t";
        if (low.endsWith(".m4a")) return "audio/mp4";
        if (low.endsWith(".mp3")) return "audio/mpeg";
        if (low.endsWith(".wav")) return "audio/wav";
        if (low.endsWith(".pdf")) return "application/pdf";
        if (low.endsWith(".zip")) return "application/zip";
        if (low.endsWith(".txt")) return "text/plain";
        return "application/octet-stream";
    }

    public static String sanitizeFilename(String raw, String fallback) {
        if (raw == null) return fallback;
        String clean = raw
            .replaceAll("[\\x00-\\x1f\\x7f]+", "")
            .replaceAll("\\.\\.+", "_")
            .replaceAll("[<>:\"/\\\\|?*]+", "_")
            .replaceAll("_+", "_")
            .trim();
        if (clean.isEmpty() || clean.equals(".") || clean.equals("..")) {
            return fallback;
        }
        return clean.length() > 96 ? clean.substring(0, 96) : clean;
    }

    public static File nextUniqueFile(File dir, String filename) {
        File candidate = new File(dir, filename);
        if (!candidate.exists()) return candidate;
        int dot = filename.lastIndexOf('.');
        String stem = dot > 0 ? filename.substring(0, dot) : filename;
        String ext = dot > 0 ? filename.substring(dot) : "";
        for (int idx = 1; idx < 9999; idx++) {
            File f = new File(dir, stem + "_" + idx + ext);
            if (!f.exists()) return f;
        }
        return new File(dir, stem + "_" + System.currentTimeMillis() + ext);
    }

    private static final class TargetCollection {
        final Uri collection;
        final String baseDir;
        final String relDir;
        TargetCollection(Uri collection, String baseDir, String relDir) {
            this.collection = collection;
            this.baseDir = baseDir;
            this.relDir = relDir;
        }
    }

    private static TargetCollection resolveTarget(String mime, boolean saveToPhotos) {
        String m = mime != null ? mime.toLowerCase(Locale.US) : "";
        if (saveToPhotos && m.startsWith("image/") && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            return new TargetCollection(
                MediaStore.Images.Media.EXTERNAL_CONTENT_URI,
                Environment.DIRECTORY_PICTURES,
                Environment.DIRECTORY_PICTURES + "/Vexzha"
            );
        }
        if (saveToPhotos && m.startsWith("video/") && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            return new TargetCollection(
                MediaStore.Video.Media.EXTERNAL_CONTENT_URI,
                Environment.DIRECTORY_MOVIES,
                Environment.DIRECTORY_MOVIES + "/Vexzha"
            );
        }
        if (saveToPhotos && m.startsWith("image/")) {
            return new TargetCollection(null, Environment.DIRECTORY_PICTURES, "Pictures/Vexzha");
        }
        if (saveToPhotos && m.startsWith("video/")) {
            return new TargetCollection(null, Environment.DIRECTORY_MOVIES, "Movies/Vexzha");
        }
        return new TargetCollection(
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q ? MediaStore.Downloads.EXTERNAL_CONTENT_URI : null,
            Environment.DIRECTORY_DOWNLOADS,
            "Download/Vexzha"
        );
    }

    public static SavedResult writeBytesWithResult(Context ctx, String filename, String mime, byte[] data, boolean saveToPhotos) throws IOException {
        String safeName = sanitizeFilename(filename, "vexzha_file");
        String resolvedMime = inferMime(safeName, mime);
        TargetCollection tc = resolveTarget(resolvedMime, saveToPhotos);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ContentValues cv = new ContentValues();
            cv.put(MediaStore.MediaColumns.DISPLAY_NAME, safeName);
            cv.put(MediaStore.MediaColumns.MIME_TYPE, resolvedMime);
            cv.put(MediaStore.MediaColumns.RELATIVE_PATH, tc.relDir);
            Uri uri = ctx.getContentResolver().insert(tc.collection, cv);
            if (uri == null) {
                cv.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/Vexzha");
                uri = ctx.getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, cv);
                tc = new TargetCollection(MediaStore.Downloads.EXTERNAL_CONTENT_URI, Environment.DIRECTORY_DOWNLOADS, "Download/Vexzha");
            }
            if (uri == null) throw new IOException("MediaStore insert failed");
            try (OutputStream out = ctx.getContentResolver().openOutputStream(uri)) {
                if (out == null) throw new IOException("Unable to open MediaStore stream");
                out.write(data);
            }
            return new SavedResult(uri, data.length, safeName, tc.relDir + "/" + safeName, resolvedMime);
        } else {
            File dir = new File(Environment.getExternalStoragePublicDirectory(tc.baseDir), "Vexzha");
            if (!dir.exists() && !dir.mkdirs()) {
                throw new IOException("Cannot create output directory");
            }
            File outFile = nextUniqueFile(dir, safeName);
            File tmp = new File(dir, "." + outFile.getName() + ".tmp");
            try (FileOutputStream fos = new FileOutputStream(tmp)) {
                fos.write(data);
            }
            if (!tmp.renameTo(outFile)) {
                throw new IOException("Atomic rename failed");
            }
            MediaScannerConnection.scanFile(ctx, new String[]{outFile.getAbsolutePath()}, new String[]{resolvedMime}, null);
            return new SavedResult(Uri.fromFile(outFile), data.length, outFile.getName(), tc.relDir + "/" + outFile.getName(), resolvedMime);
        }
    }

    public static Uri writeBytesToDownloads(Context ctx, String filename, String mime, byte[] data) throws IOException {
        return writeBytesWithResult(ctx, filename, mime, data, true).uri;
    }

    public static SavedResult copyStreamWithProgress(
        Context ctx,
        String filename,
        String mime,
        InputStream in,
        long contentLength,
        boolean saveToPhotos,
        ProgressListener listener
    ) throws IOException {
        String safeName = sanitizeFilename(filename, "vexzha_media");
        String resolvedMime = inferMime(safeName, mime);
        TargetCollection tc = resolveTarget(resolvedMime, saveToPhotos);
        byte[] buf = new byte[32768];
        long total = 0;

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ContentValues cv = new ContentValues();
            cv.put(MediaStore.MediaColumns.DISPLAY_NAME, safeName);
            cv.put(MediaStore.MediaColumns.MIME_TYPE, resolvedMime);
            cv.put(MediaStore.MediaColumns.RELATIVE_PATH, tc.relDir);
            Uri uri = ctx.getContentResolver().insert(tc.collection, cv);
            if (uri == null) {
                cv.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/Vexzha");
                uri = ctx.getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, cv);
                tc = new TargetCollection(MediaStore.Downloads.EXTERNAL_CONTENT_URI, Environment.DIRECTORY_DOWNLOADS, "Download/Vexzha");
            }
            if (uri == null) throw new IOException("MediaStore insert failed");
            try (OutputStream out = ctx.getContentResolver().openOutputStream(uri)) {
                if (out == null) throw new IOException("Unable to open MediaStore stream");
                int n;
                while ((n = in.read(buf)) != -1) {
                    out.write(buf, 0, n);
                    total += n;
                    if (listener != null) listener.onProgress(total, contentLength);
                }
            }
            return new SavedResult(uri, total, safeName, tc.relDir + "/" + safeName, resolvedMime);
        } else {
            File dir = new File(Environment.getExternalStoragePublicDirectory(tc.baseDir), "Vexzha");
            if (!dir.exists() && !dir.mkdirs()) {
                throw new IOException("Cannot create download directory");
            }
            File outFile = nextUniqueFile(dir, safeName);
            File tmp = new File(dir, "." + outFile.getName() + ".tmp");
            try (FileOutputStream fos = new FileOutputStream(tmp)) {
                int n;
                while ((n = in.read(buf)) != -1) {
                    fos.write(buf, 0, n);
                    total += n;
                    if (listener != null) listener.onProgress(total, contentLength);
                }
            }
            if (!tmp.renameTo(outFile)) {
                throw new IOException("Atomic rename failed");
            }
            MediaScannerConnection.scanFile(ctx, new String[]{outFile.getAbsolutePath()}, new String[]{resolvedMime}, null);
            return new SavedResult(Uri.fromFile(outFile), total, outFile.getName(), tc.relDir + "/" + outFile.getName(), resolvedMime);
        }
    }

    public static SavedResult copyStreamToDownloadsWithUri(Context ctx, String filename, String mime, InputStream in) throws IOException {
        return copyStreamWithProgress(ctx, filename, mime, in, -1L, true, null);
    }

    public static long copyStreamToDownloads(Context ctx, String filename, String mime, InputStream in) throws IOException {
        return copyStreamToDownloadsWithUri(ctx, filename, mime, in).bytes;
    }
}
