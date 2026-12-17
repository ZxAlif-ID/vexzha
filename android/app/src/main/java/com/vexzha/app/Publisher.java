package com.vexzha.app;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.ParcelFileDescriptor;
import android.provider.MediaStore;
import androidx.documentfile.provider.DocumentFile;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.Locale;

public final class Publisher {
    public interface ProgressListener {
        void onProgress(long loaded, long total);
    }

    public interface CancelCheck {
        boolean isCancelled();
    }

    public static final class IntegrityException extends IOException {
        public final String reasonCode;

        public IntegrityException(String reasonCode, String message) {
            super(message);
            this.reasonCode = reasonCode != null ? reasonCode : JobRegistry.REASON_INTEGRITY_FAIL;
        }
    }

    public static final class CanceledException extends IOException {
        public CanceledException(String message) {
            super(message);
        }
    }

    public static final class TargetSpec {
        public final String bucket;
        public final String baseDir;
        public final String relDir;
        public final String collectionKind; // "image" | "video" | "audio" | "download"

        public TargetSpec(String bucket, String baseDir, String relDir, String collectionKind) {
            this.bucket = bucket;
            this.baseDir = baseDir;
            this.relDir = relDir;
            this.collectionKind = collectionKind;
        }
    }

    public static final class PublishRequest {
        public final String filename;
        public final String expectedMime;
        public final String responseContentType;
        public final String subdir;
        public final String storageTreeUri;
        public final boolean saveToPhotos;

        public PublishRequest(
            String filename,
            String expectedMime,
            String responseContentType,
            String subdir,
            String storageTreeUri,
            boolean saveToPhotos
        ) {
            this.filename = filename;
            this.expectedMime = expectedMime;
            this.responseContentType = responseContentType;
            this.subdir = subdir;
            this.storageTreeUri = storageTreeUri != null ? storageTreeUri.trim() : "";
            this.saveToPhotos = saveToPhotos;
        }
    }

    public static final class LocalPublishResult {
        public final File file;
        public final long bytes;
        public final String filename;
        public final String displayPath;
        public final String mime;

        public LocalPublishResult(File file, long bytes, String filename, String displayPath, String mime) {
            this.file = file;
            this.bytes = bytes;
            this.filename = filename;
            this.displayPath = displayPath;
            this.mime = mime;
        }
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

    private Publisher() {}

    public static TargetSpec resolveTargetSpec(String mime, String rawSubdir, boolean saveToPhotos) {
        String m = mime != null ? mime.toLowerCase(Locale.US) : "";
        String defaultBucket;
        String baseDir;
        String kind;

        if (m.startsWith("audio/")) {
            defaultBucket = Sanitizer.BUCKET_MUSIC;
            baseDir = "Music";
            kind = "audio";
        } else if (saveToPhotos && m.startsWith("image/")) {
            defaultBucket = Sanitizer.BUCKET_PICTURES;
            baseDir = "Pictures";
            kind = "image";
        } else if (saveToPhotos && m.startsWith("video/")) {
            defaultBucket = Sanitizer.BUCKET_MOVIES;
            baseDir = "Movies";
            kind = "video";
        } else if ("application/pdf".equals(m)) {
            defaultBucket = Sanitizer.BUCKET_DOCUMENTS;
            baseDir = "Documents";
            kind = "document";
        } else {
            defaultBucket = Sanitizer.BUCKET_DOWNLOADS;
            baseDir = "Download";
            kind = "download";
        }

        String safeRel = Sanitizer.sanitizeSubdir(rawSubdir, defaultBucket);
        // Ensure final bucket/baseDir aligns with resolved safeRel
        if (safeRel.startsWith(Sanitizer.BUCKET_MUSIC)) {
            baseDir = "Music";
            kind = "audio";
        } else if (safeRel.startsWith(Sanitizer.BUCKET_PICTURES)) {
            baseDir = "Pictures";
            kind = saveToPhotos && m.startsWith("image/") ? "image" : "download";
        } else if (safeRel.startsWith(Sanitizer.BUCKET_MOVIES)) {
            baseDir = "Movies";
            kind = saveToPhotos && m.startsWith("video/") ? "video" : "download";
        } else if (safeRel.startsWith(Sanitizer.BUCKET_DOCUMENTS)) {
            baseDir = "Documents";
            kind = "document";
        } else {
            baseDir = "Download";
            if (!"audio".equals(kind)) {
                kind = "download";
            }
        }

        return new TargetSpec(defaultBucket, baseDir, safeRel, kind);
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

    /**
     * Pure JVM-unit-testable atomic publish into a target directory.
     */
    public static LocalPublishResult publishToDirectory(
        File targetDir,
        File stagedFile,
        String filename,
        String responseContentType,
        String expectedMime
    ) throws IOException {
        if (targetDir == null) throw new IOException("Target directory is null");
        if (!targetDir.exists() && !targetDir.mkdirs()) {
            throw new IOException("Cannot create output directory: " + targetDir.getAbsolutePath());
        }
        String safeName = Sanitizer.sanitizeFilename(filename, "vexzha_file");
        PayloadSniffer.SniffResult sniff = PayloadSniffer.verifyFile(stagedFile, responseContentType, expectedMime, safeName);
        if (!sniff.valid) {
            throw new IntegrityException(JobRegistry.REASON_INTEGRITY_FAIL, sniff.reason);
        }

        String resolvedMime = MediaPaths.inferMime(safeName, !sniff.detectedMime.isEmpty() ? sniff.detectedMime : expectedMime);
        File outFile = nextUniqueFile(targetDir, safeName);
        File tmp = new File(targetDir, "." + outFile.getName() + ".tmp");
        try {
            byte[] buf = new byte[32768];
            long total = 0L;
            try (FileInputStream fis = new FileInputStream(stagedFile);
                 FileOutputStream fos = new FileOutputStream(tmp)) {
                int n;
                while ((n = fis.read(buf)) != -1) {
                    fos.write(buf, 0, n);
                    total += n;
                }
                fos.getFD().sync();
            }
            if (total <= 0L) {
                throw new IntegrityException(JobRegistry.REASON_INTEGRITY_FAIL, "Published 0 bytes");
            }
            if (!tmp.renameTo(outFile)) {
                throw new IOException("Atomic rename failed");
            }
            return new LocalPublishResult(outFile, total, outFile.getName(), outFile.getAbsolutePath(), resolvedMime);
        } catch (IOException e) {
            if (tmp.exists()) tmp.delete();
            throw e;
        }
    }

    public static File getAppStagingDir(Context ctx) {
        File dir = new File(ctx.getApplicationContext().getCacheDir(), "vx_stage");
        if (!dir.exists()) dir.mkdirs();
        return dir;
    }

    public static File createStagingFile(Context ctx, String taskId, String filename) throws IOException {
        File root = getAppStagingDir(ctx);
        String safeTask = Sanitizer.sanitizePathSegment(taskId != null ? taskId : "job");
        if (safeTask.isEmpty()) safeTask = "job";
        String safeName = Sanitizer.sanitizeFilename(filename, "staged.bin");
        File jobDir = new File(root, safeTask);
        if (!jobDir.exists() && !jobDir.mkdirs()) {
            throw new IOException("Cannot create staging dir");
        }
        return new File(jobDir, safeName + ".part");
    }

    public static long streamToStaging(
        InputStream in,
        File staged,
        long contentLength,
        String responseContentType,
        String expectedMime,
        String filename,
        ProgressListener listener,
        CancelCheck cancelCheck
    ) throws IOException {
        byte[] buf = new byte[32768];
        byte[] sniffBuf = new byte[PayloadSniffer.SNIFF_BUFFER_BYTES];
        int sniffFilled = 0;
        boolean earlySniffed = false;
        long total = 0L;

        try (FileOutputStream fos = new FileOutputStream(staged)) {
            int n;
            while ((n = in.read(buf)) != -1) {
                if (cancelCheck != null && cancelCheck.isCancelled()) {
                    throw new CanceledException("Download cancelled");
                }
                if (!earlySniffed) {
                    int copyLen = Math.min(n, sniffBuf.length - sniffFilled);
                    if (copyLen > 0) {
                        System.arraycopy(buf, 0, sniffBuf, sniffFilled, copyLen);
                        sniffFilled += copyLen;
                    }
                    if (sniffFilled >= 64) {
                        PayloadSniffer.SniffResult early = PayloadSniffer.verifyPayload(
                            sniffBuf, sniffFilled, responseContentType, expectedMime, filename
                        );
                        if (!early.valid && early.htmlOrErrorMasquerade) {
                            throw new IntegrityException(JobRegistry.REASON_INTEGRITY_FAIL, early.reason);
                        }
                        earlySniffed = true;
                    }
                }
                fos.write(buf, 0, n);
                total += n;
                if (listener != null) {
                    listener.onProgress(total, contentLength);
                }
            }
            fos.getFD().sync();
        }
        if (cancelCheck != null && cancelCheck.isCancelled()) {
            throw new CanceledException("Download cancelled");
        }
        return total;
    }

    public static SavedResult streamAndPublish(
        Context ctx,
        String taskId,
        InputStream in,
        long contentLength,
        PublishRequest req,
        ProgressListener listener,
        CancelCheck cancelCheck
    ) throws IOException {
        File staged = createStagingFile(ctx, taskId, req.filename);
        try {
            streamToStaging(
                in,
                staged,
                contentLength,
                req.responseContentType,
                req.expectedMime,
                req.filename,
                listener,
                cancelCheck
            );
            return publishStagedFile(ctx, staged, req);
        } finally {
            cleanupStagingFile(staged);
        }
    }

    public static SavedResult publishBytes(
        Context ctx,
        String taskId,
        byte[] data,
        PublishRequest req
    ) throws IOException {
        if (data == null || data.length == 0) {
            throw new IntegrityException(JobRegistry.REASON_INTEGRITY_FAIL, "Empty byte payload");
        }
        File staged = createStagingFile(ctx, taskId, req.filename);
        try {
            try (FileOutputStream fos = new FileOutputStream(staged)) {
                fos.write(data);
                fos.getFD().sync();
            }
            return publishStagedFile(ctx, staged, req);
        } finally {
            cleanupStagingFile(staged);
        }
    }

    public static SavedResult publishStagedFile(
        Context ctx,
        File stagedFile,
        PublishRequest req
    ) throws IOException {
        String safeName = Sanitizer.sanitizeFilename(req.filename, "vexzha_media");
        PayloadSniffer.SniffResult sniff = PayloadSniffer.verifyFile(
            stagedFile, req.responseContentType, req.expectedMime, safeName
        );
        if (!sniff.valid) {
            throw new IntegrityException(JobRegistry.REASON_INTEGRITY_FAIL, sniff.reason);
        }

        String resolvedMime = MediaPaths.inferMime(
            safeName,
            !sniff.detectedMime.isEmpty() ? sniff.detectedMime : req.expectedMime
        );

        // 1. Optional SAF DocumentFile target when storageTreeUri is configured
        if (req.storageTreeUri != null && !req.storageTreeUri.isEmpty()) {
            try {
                SavedResult safRes = publishToSafTree(ctx, stagedFile, safeName, resolvedMime, req.subdir, req.storageTreeUri);
                if (safRes != null) return safRes;
            } catch (IOException safErr) {
                throw safErr;
            }
        }

        TargetSpec spec = resolveTargetSpec(resolvedMime, req.subdir, req.saveToPhotos);

        // 2. Android Q+ MediaStore IS_PENDING = 1 -> copy -> verify -> IS_PENDING = 0
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            return publishToMediaStoreQ(ctx, stagedFile, safeName, resolvedMime, spec);
        }

        // 3. Pre-Q File + MediaScanner
        File root = Environment.getExternalStoragePublicDirectory(mapLegacyBaseDir(spec.baseDir));
        String relativeSuffix = spec.relDir;
        int firstSlash = relativeSuffix.indexOf('/');
        String subAfterRoot = firstSlash > 0 ? relativeSuffix.substring(firstSlash + 1) : "Vexzha";
        File targetDir = new File(root, subAfterRoot);

        LocalPublishResult res = publishToDirectory(targetDir, stagedFile, safeName, req.responseContentType, resolvedMime);
        File finalFile = res.file;
        MediaScannerConnection.scanFile(
            ctx.getApplicationContext(),
            new String[]{finalFile.getAbsolutePath()},
            new String[]{resolvedMime},
            null
        );
        return new SavedResult(
            Uri.fromFile(finalFile),
            res.bytes,
            res.filename,
            spec.relDir + "/" + res.filename,
            resolvedMime
        );
    }

    private static SavedResult publishToSafTree(
        Context ctx,
        File stagedFile,
        String safeName,
        String resolvedMime,
        String rawSubdir,
        String treeUriStr
    ) throws IOException {
        Uri treeUri = Uri.parse(treeUriStr);
        DocumentFile root = DocumentFile.fromTreeUri(ctx.getApplicationContext(), treeUri);
        if (root == null || !root.canWrite()) {
            throw new IOException("Selected storage folder is not writable");
        }

        DocumentFile destDir = root;
        StringBuilder relDisplay = new StringBuilder(root.getName() != null ? root.getName() : "SAF");
        String safeSub = Sanitizer.sanitizeSubdir(rawSubdir, Sanitizer.BUCKET_DOWNLOADS);
        // Only create nested subfolder segments beyond the default bucket if user provided custom subdir
        String[] parts = safeSub.split("/");
        for (int i = 2; i < parts.length; i++) {
            String seg = Sanitizer.sanitizePathSegment(parts[i]);
            if (seg.isEmpty()) continue;
            DocumentFile existing = destDir.findFile(seg);
            if (existing != null && existing.isDirectory()) {
                destDir = existing;
            } else {
                DocumentFile created = destDir.createDirectory(seg);
                if (created != null) destDir = created;
            }
            relDisplay.append('/').append(seg);
        }

        String uniqueName = uniqueSafFilename(destDir, safeName);
        DocumentFile doc = destDir.createFile(resolvedMime, uniqueName);
        if (doc == null) {
            throw new IOException("Failed to create SAF document");
        }

        long total = 0L;
        try {
            try (InputStream fis = new FileInputStream(stagedFile);
                 OutputStream out = ctx.getContentResolver().openOutputStream(doc.getUri())) {
                if (out == null) throw new IOException("Cannot open SAF output stream");
                byte[] buf = new byte[32768];
                int n;
                while ((n = fis.read(buf)) != -1) {
                    out.write(buf, 0, n);
                    total += n;
                }
            }
            if (total <= 0L) {
                throw new IntegrityException(JobRegistry.REASON_INTEGRITY_FAIL, "SAF write produced 0 bytes");
            }
            String actualName = doc.getName() != null ? doc.getName() : uniqueName;
            return new SavedResult(doc.getUri(), total, actualName, relDisplay + "/" + actualName, resolvedMime);
        } catch (IOException e) {
            try { doc.delete(); } catch (Exception ignored) {}
            throw e;
        }
    }

    private static String uniqueSafFilename(DocumentFile dir, String filename) {
        if (dir.findFile(filename) == null) return filename;
        int dot = filename.lastIndexOf('.');
        String stem = dot > 0 ? filename.substring(0, dot) : filename;
        String ext = dot > 0 ? filename.substring(dot) : "";
        for (int i = 1; i < 200; i++) {
            String cand = stem + "_" + i + ext;
            if (dir.findFile(cand) == null) return cand;
        }
        return stem + "_" + System.currentTimeMillis() + ext;
    }

    private static SavedResult publishToMediaStoreQ(
        Context ctx,
        File stagedFile,
        String safeName,
        String resolvedMime,
        TargetSpec spec
    ) throws IOException {
        ContentResolver cr = ctx.getApplicationContext().getContentResolver();
        Uri collection = mediaCollectionForQ(spec.collectionKind);

        ContentValues cv = new ContentValues();
        cv.put(MediaStore.MediaColumns.DISPLAY_NAME, safeName);
        cv.put(MediaStore.MediaColumns.MIME_TYPE, resolvedMime);
        cv.put(MediaStore.MediaColumns.RELATIVE_PATH, spec.relDir);
        cv.put(MediaStore.MediaColumns.IS_PENDING, 1);

        Uri uri = null;
        String effectiveRel = spec.relDir;
        try {
            uri = cr.insert(collection, cv);
        } catch (Exception ignored) {}

        if (uri == null) {
            effectiveRel = Sanitizer.BUCKET_DOWNLOADS;
            cv.put(MediaStore.MediaColumns.RELATIVE_PATH, effectiveRel);
            uri = cr.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, cv);
        }
        if (uri == null) {
            throw new IOException("MediaStore insert failed");
        }

        long total = 0L;
        try {
            try (InputStream fis = new FileInputStream(stagedFile);
                 OutputStream out = cr.openOutputStream(uri)) {
                if (out == null) throw new IOException("Unable to open MediaStore stream");
                byte[] buf = new byte[32768];
                int n;
                while ((n = fis.read(buf)) != -1) {
                    out.write(buf, 0, n);
                    total += n;
                }
            }
            if (total <= 0L) {
                throw new IntegrityException(JobRegistry.REASON_INTEGRITY_FAIL, "MediaStore write produced 0 bytes");
            }
            ContentValues done = new ContentValues();
            done.put(MediaStore.MediaColumns.IS_PENDING, 0);
            cr.update(uri, done, null, null);
            return new SavedResult(uri, total, safeName, effectiveRel + "/" + safeName, resolvedMime);
        } catch (IOException | RuntimeException e) {
            try { cr.delete(uri, null, null); } catch (Exception ignored) {}
            if (e instanceof IOException) throw (IOException) e;
            throw new IOException("MediaStore publish failed: " + e.getMessage(), e);
        }
    }

    private static Uri mediaCollectionForQ(String kind) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return null;
        if ("image".equals(kind)) return MediaStore.Images.Media.EXTERNAL_CONTENT_URI;
        if ("video".equals(kind)) return MediaStore.Video.Media.EXTERNAL_CONTENT_URI;
        if ("audio".equals(kind)) return MediaStore.Audio.Media.EXTERNAL_CONTENT_URI;
        if ("document".equals(kind)) return MediaStore.Files.getContentUri("external");
        return MediaStore.Downloads.EXTERNAL_CONTENT_URI;
    }

    private static String mapLegacyBaseDir(String baseDir) {
        if ("Pictures".equals(baseDir)) return Environment.DIRECTORY_PICTURES;
        if ("Movies".equals(baseDir)) return Environment.DIRECTORY_MOVIES;
        if ("Music".equals(baseDir)) return Environment.DIRECTORY_MUSIC;
        if ("Documents".equals(baseDir)) return Environment.DIRECTORY_DOCUMENTS;
        return Environment.DIRECTORY_DOWNLOADS;
    }

    private static void cleanupStagingFile(File staged) {
        if (staged == null) return;
        try {
            if (staged.exists()) staged.delete();
            File parent = staged.getParentFile();
            if (parent != null && parent.exists() && parent.listFiles() != null && parent.listFiles().length == 0) {
                parent.delete();
            }
        } catch (Exception ignored) {}
    }

    public static void deleteTempFilesForTask(Context ctx, String taskId) {
        if (ctx == null || taskId == null || taskId.trim().isEmpty()) return;
        String safeTask = Sanitizer.sanitizePathSegment(taskId);
        File[] roots = new File[]{
            new File(ctx.getCacheDir(), "vx_stage/" + safeTask),
            new File(ctx.getCacheDir(), "ytdlp_stage/" + Sanitizer.sanitizeFilename(taskId, "task"))
        };
        for (File dir : roots) {
            deleteRecursively(dir);
        }
    }

    public static void bootSweep(Context ctx) {
        if (ctx == null) return;
        Context app = ctx.getApplicationContext();

        // 1. Clean app-private staging & temp dirs
        deleteRecursively(new File(app.getCacheDir(), "vx_stage"));
        deleteRecursively(new File(app.getCacheDir(), "ytdlp_stage"));
        deleteRecursively(new File(app.getFilesDir(), "private_ck"));

        File[] cacheFiles = app.getCacheDir().listFiles();
        if (cacheFiles != null) {
            for (File f : cacheFiles) {
                String n = f.getName();
                if (n.startsWith("vx_mux_") || n.startsWith("vx_in_") || n.startsWith("vx_ck_")
                        || n.startsWith("vx_stage_") || n.startsWith("vx_pg_")
                        || n.startsWith("sh_v_") || n.startsWith("sh_a_") || n.startsWith("sh_out_")
                        || n.startsWith("vexzha_audio_") || n.startsWith("vexzha_vid_")
                        || n.startsWith("vexzha_merged_") || n.startsWith("vexzha_split_")
                        || n.startsWith("vexzha_pack_") || n.startsWith("vexzha_compressed_")) {
                    deleteRecursively(f);
                }
            }
        }

        // 2. Clean orphaned IS_PENDING = 1 MediaStore rows owned by this app
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ContentResolver cr = app.getContentResolver();
            String pkg = app.getPackageName();
            Uri[] collections = new Uri[]{
                MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                MediaStore.Video.Media.EXTERNAL_CONTENT_URI,
                MediaStore.Images.Media.EXTERNAL_CONTENT_URI,
                MediaStore.Audio.Media.EXTERNAL_CONTENT_URI
            };
            String sel = MediaStore.MediaColumns.IS_PENDING + " = 1 AND "
                + MediaStore.MediaColumns.OWNER_PACKAGE_NAME + " = ?";
            String[] args = new String[]{pkg};
            for (Uri col : collections) {
                try (Cursor c = cr.query(col, new String[]{MediaStore.MediaColumns._ID}, sel, args, null)) {
                    if (c == null) continue;
                    int idIdx = c.getColumnIndex(MediaStore.MediaColumns._ID);
                    while (c.moveToNext()) {
                        if (idIdx < 0) continue;
                        long id = c.getLong(idIdx);
                        Uri rowUri = Uri.withAppendedPath(col, String.valueOf(id));
                        try { cr.delete(rowUri, null, null); } catch (Exception ignored) {}
                    }
                } catch (Exception ignored) {}
            }
        }
    }

    public static boolean fileExists(Context ctx, String uriOrPath) {
        if (ctx == null || uriOrPath == null || uriOrPath.trim().isEmpty()) return false;
        String clean = uriOrPath.trim();
        if (clean.startsWith("content://")) {
            Uri u = Uri.parse(clean);
            try (Cursor c = ctx.getContentResolver().query(
                    u,
                    new String[]{MediaStore.MediaColumns.SIZE},
                    null, null, null
            )) {
                if (c != null && c.moveToFirst()) {
                    int idx = c.getColumnIndex(MediaStore.MediaColumns.SIZE);
                    if (idx >= 0 && !c.isNull(idx)) {
                        return c.getLong(idx) > 0;
                    }
                    return true;
                }
            } catch (Exception ignored) {}
            try (ParcelFileDescriptor pfd = ctx.getContentResolver().openFileDescriptor(u, "r")) {
                return pfd != null && pfd.getStatSize() != 0;
            } catch (Exception ignored) {
                return false;
            }
        }
        String path = clean.startsWith("file://") ? Uri.parse(clean).getPath() : clean;
        if (path == null || path.isEmpty()) return false;
        File f = new File(path);
        return f.exists() && f.isFile() && f.length() > 0;
    }

    public static void deleteRecursively(File f) {
        if (f == null || !f.exists()) return;
        if (f.isDirectory()) {
            File[] children = f.listFiles();
            if (children != null) {
                for (File c : children) {
                    deleteRecursively(c);
                }
            }
        }
        f.delete();
    }
}
