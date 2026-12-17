package com.vexzha.app;

import android.content.Context;
import android.net.Uri;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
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
            if (!clean.isEmpty() && !"application/octet-stream".equals(clean) && !"binary/octet-stream".equals(clean)) {
                return clean;
            }
        }
        String low = filename != null ? filename.toLowerCase(Locale.US) : "";
        if (low.endsWith(".png")) return "image/png";
        if (low.endsWith(".jpg") || low.endsWith(".jpeg")) return "image/jpeg";
        if (low.endsWith(".webp")) return "image/webp";
        if (low.endsWith(".gif")) return "image/gif";
        if (low.endsWith(".svg")) return "image/svg+xml";
        if (low.endsWith(".avif")) return "image/avif";
        if (low.endsWith(".mp4") || low.endsWith(".m4v")) return "video/mp4";
        if (low.endsWith(".webm")) return "video/webm";
        if (low.endsWith(".mkv")) return "video/x-matroska";
        if (low.endsWith(".mov")) return "video/quicktime";
        if (low.endsWith(".ts")) return "video/mp2t";
        if (low.endsWith(".m4a") || low.endsWith(".m4b")) return "audio/mp4";
        if (low.endsWith(".aac")) return "audio/aac";
        if (low.endsWith(".mp3")) return "audio/mpeg";
        if (low.endsWith(".flac")) return "audio/flac";
        if (low.endsWith(".opus")) return "audio/opus";
        if (low.endsWith(".ogg") || low.endsWith(".oga")) return "audio/ogg";
        if (low.endsWith(".wav")) return "audio/wav";
        if (low.endsWith(".pdf")) return "application/pdf";
        if (low.endsWith(".zip")) return "application/zip";
        if (low.endsWith(".txt")) return "text/plain";
        return "application/octet-stream";
    }

    public static String sanitizeFilename(String raw, String fallback) {
        return Sanitizer.sanitizeFilename(raw, fallback);
    }

    public static File nextUniqueFile(File dir, String filename) {
        return Publisher.nextUniqueFile(dir, filename);
    }

    private static SavedResult wrap(Publisher.SavedResult res) {
        return new SavedResult(res.uri, res.bytes, res.filename, res.displayPath, res.mime);
    }

    public static SavedResult writeBytesWithResult(
        Context ctx,
        String filename,
        String mime,
        byte[] data,
        boolean saveToPhotos
    ) throws IOException {
        return writeBytesWithResult(ctx, filename, mime, data, saveToPhotos, "", "");
    }

    public static SavedResult writeBytesWithResult(
        Context ctx,
        String filename,
        String mime,
        byte[] data,
        boolean saveToPhotos,
        String subdir,
        String storageTreeUri
    ) throws IOException {
        String safeName = sanitizeFilename(filename, "vexzha_file");
        String resolvedMime = inferMime(safeName, mime);
        Publisher.PublishRequest req = new Publisher.PublishRequest(
            safeName, resolvedMime, mime, subdir, storageTreeUri, saveToPhotos
        );
        return wrap(Publisher.publishBytes(ctx, "bytes_" + System.nanoTime(), data, req));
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
        return copyStreamWithProgress(ctx, filename, mime, in, contentLength, saveToPhotos, "", "", listener);
    }

    public static SavedResult copyStreamWithProgress(
        Context ctx,
        String filename,
        String mime,
        InputStream in,
        long contentLength,
        boolean saveToPhotos,
        String subdir,
        String storageTreeUri,
        ProgressListener listener
    ) throws IOException {
        String safeName = sanitizeFilename(filename, "vexzha_media");
        String resolvedMime = inferMime(safeName, mime);
        Publisher.PublishRequest req = new Publisher.PublishRequest(
            safeName, resolvedMime, mime, subdir, storageTreeUri, saveToPhotos
        );
        Publisher.SavedResult res = Publisher.streamAndPublish(
            ctx,
            "stream_" + System.nanoTime(),
            in,
            contentLength,
            req,
            listener != null ? listener::onProgress : null,
            null
        );
        return wrap(res);
    }

    public static SavedResult copyStreamToDownloadsWithUri(Context ctx, String filename, String mime, InputStream in) throws IOException {
        return copyStreamWithProgress(ctx, filename, mime, in, -1L, true, null);
    }

    public static long copyStreamToDownloads(Context ctx, String filename, String mime, InputStream in) throws IOException {
        return copyStreamToDownloadsWithUri(ctx, filename, mime, in).bytes;
    }
}
