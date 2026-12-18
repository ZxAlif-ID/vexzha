package com.vexzha.app;

import java.text.Normalizer;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public final class Sanitizer {
    public static final String BUCKET_DOWNLOADS = "Download/Vexzha";
    public static final String BUCKET_MUSIC = "Music/Vexzha";
    public static final String BUCKET_DOCUMENTS = "Documents/Vexzha";
    public static final String BUCKET_PICTURES = "Pictures/Vexzha";
    public static final String BUCKET_MOVIES = "Movies/Vexzha";

    public static final Set<String> WHITELIST_BUCKETS = Collections.unmodifiableSet(new HashSet<>(Arrays.asList(
        BUCKET_DOWNLOADS,
        BUCKET_MUSIC,
        BUCKET_DOCUMENTS
    )));

    public static final Set<String> ALL_ALLOWED_BUCKETS = Collections.unmodifiableSet(new HashSet<>(Arrays.asList(
        BUCKET_DOWNLOADS,
        BUCKET_MUSIC,
        BUCKET_DOCUMENTS,
        BUCKET_PICTURES,
        BUCKET_MOVIES
    )));

    private static final Set<String> WINDOWS_RESERVED = new HashSet<>(Arrays.asList(
        "CON", "PRN", "AUX", "NUL",
        "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
        "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9"
    ));

    private static final Set<String> KNOWN_SYSTEM_ROOTS = new HashSet<>(Arrays.asList(
        "download", "downloads", "music", "documents", "pictures", "movies",
        "dcim", "android", "data", "obb", "etc", "system", "sdcard", "storage", "root", "tmp"
    ));

    private static final Pattern HEADER_SECRET_PATTERN = Pattern.compile(
        "(?im)((?:^|\\s+)(?:cookie|set-cookie|authorization|proxy-authorization|x-auth-[a-z0-9_-]+|x-api-key)\\s*:\\s*)([^\\r\\n]+)"
    );

    private static final Pattern INLINE_COOKIE_FLAG_PATTERN = Pattern.compile(
        "(?i)(--cookies\\s+\\S+|--add-header\\s+[\"']?(?:cookie|authorization)\\s*:[^\"'\\r\\n]+[\"']?)"
    );

    private static final Pattern SIGNED_QUERY_PARAM_PATTERN = Pattern.compile(
        "(?i)([?&](?:token|auth|sig|signature|key|apikey|api_key|access_token|session|sessionid|cookie|expires|policy|key-pair-id|x-amz-signature|x-amz-credential|x-amz-security-token|x-goog-signature|x-goog-credential|hdnts|hash|secret|password|pwd)=)([^&\\s\"']+)"
    );

    private Sanitizer() {}

    public static String nfc(String input) {
        if (input == null) return "";
        return Normalizer.normalize(input, Normalizer.Form.NFC);
    }

    public static String sanitizeFilename(String raw, String fallback) {
        String safeFallback = (fallback != null && !fallback.trim().isEmpty()) ? fallback.trim() : "vexzha_file";
        if (raw == null) return safeFallback;

        String clean = nfc(raw)
            .replaceAll("[\\x00-\\x1f\\x7f]+", "")
            .replaceAll("\\.\\.+", "_")
            .replaceAll("[<>:\"/\\\\|?*]+", "_")
            .replaceAll("_+", "_")
            .trim();

        while (clean.startsWith(".") || clean.startsWith("_")) {
            clean = clean.substring(1).trim();
        }
        while (clean.endsWith(".") || clean.endsWith("_")) {
            clean = clean.substring(0, clean.length() - 1).trim();
        }

        if (clean.isEmpty() || ".".equals(clean) || "..".equals(clean)) {
            return safeFallback;
        }

        int dot = clean.lastIndexOf('.');
        String stem = dot > 0 ? clean.substring(0, dot) : clean;
        String ext = dot > 0 ? clean.substring(dot) : "";
        if (WINDOWS_RESERVED.contains(stem.toUpperCase(Locale.US))) {
            stem = "_" + stem;
            clean = stem + ext;
        }

        if (clean.length() > 96) {
            if (!ext.isEmpty() && ext.length() < 16) {
                int maxStem = Math.max(8, 96 - ext.length());
                clean = stem.substring(0, Math.min(stem.length(), maxStem)) + ext;
            } else {
                clean = clean.substring(0, 96);
            }
        }
        return clean;
    }

    public static String sanitizePathSegment(String raw) {
        if (raw == null) return "";
        String clean = nfc(raw)
            .replaceAll("[\\x00-\\x1f\\x7f]+", "")
            .replaceAll("[<>:\"/\\\\|?*]+", "_")
            .replaceAll("\\.\\.+", "")
            .replaceAll("_+", "_")
            .trim();
        while (clean.startsWith(".") || clean.startsWith("_")) {
            clean = clean.substring(1).trim();
        }
        while (clean.endsWith(".") || clean.endsWith("_")) {
            clean = clean.substring(0, clean.length() - 1).trim();
        }
        if (clean.isEmpty() || ".".equals(clean) || "..".equals(clean)) {
            return "";
        }
        if (WINDOWS_RESERVED.contains(clean.toUpperCase(Locale.US))) {
            clean = "_" + clean;
        }
        return clean.length() > 48 ? clean.substring(0, 48) : clean;
    }

    public static boolean containsTraversal(String raw) {
        if (raw == null) return false;
        String norm = nfc(raw).replace('\\', '/');
        if (norm.indexOf('\0') >= 0) return true;
        for (String seg : norm.split("/")) {
            String trimmed = seg.trim();
            if ("..".equals(trimmed) || trimmed.contains("..")) {
                return true;
            }
        }
        return false;
    }

    public static String normalizeBucket(String candidate, String fallbackBucket) {
        String fb = ALL_ALLOWED_BUCKETS.contains(fallbackBucket) ? fallbackBucket : BUCKET_DOWNLOADS;
        if (candidate == null || candidate.trim().isEmpty()) return fb;
        String norm = nfc(candidate).replace('\\', '/').trim();
        while (norm.startsWith("/")) norm = norm.substring(1);
        while (norm.endsWith("/")) norm = norm.substring(0, norm.length() - 1);
        String low = norm.toLowerCase(Locale.US);
        if (low.equals("download/vexzha") || low.equals("downloads/vexzha")) return BUCKET_DOWNLOADS;
        if (low.equals("music/vexzha")) return BUCKET_MUSIC;
        if (low.equals("documents/vexzha")) return BUCKET_DOCUMENTS;
        if (low.equals("pictures/vexzha")) return BUCKET_PICTURES;
        if (low.equals("movies/vexzha")) return BUCKET_MOVIES;
        return null;
    }

    public static boolean isWhitelistedBucket(String bucket) {
        return WHITELIST_BUCKETS.contains(bucket) || ALL_ALLOWED_BUCKETS.contains(bucket);
    }

    /**
     * Sanitizes a relative subdir into one of the whitelisted app buckets
     * (Download/Vexzha, Music/Vexzha, Documents/Vexzha, and Pictures/Vexzha or Movies/Vexzha when media bucket).
     * Rejects path traversal (..), URI schemes, and disallowed roots by falling back to defaultBucket.
     */
    public static String sanitizeSubdir(String rawSubdir, String defaultBucket) {
        String baseBucket = ALL_ALLOWED_BUCKETS.contains(defaultBucket) ? defaultBucket : BUCKET_DOWNLOADS;
        if (rawSubdir == null || rawSubdir.trim().isEmpty()) {
            return baseBucket;
        }
        String norm = nfc(rawSubdir).trim().replace('\\', '/');
        if (norm.contains("://") || norm.startsWith("/") || containsTraversal(norm)) {
            return baseBucket;
        }

        String[] rawParts = norm.split("/");
        List<String> nonEmpty = new ArrayList<>();
        for (String p : rawParts) {
            String t = p.trim();
            if (!t.isEmpty() && !".".equals(t)) {
                nonEmpty.add(t);
            }
        }
        if (nonEmpty.isEmpty()) {
            return baseBucket;
        }

        String firstLow = nonEmpty.get(0).toLowerCase(Locale.US);
        String matchedBucket = null;
        int subStartIndex = 0;

        if (nonEmpty.size() >= 2) {
            String twoSeg = nonEmpty.get(0) + "/" + nonEmpty.get(1);
            matchedBucket = normalizeBucket(twoSeg, baseBucket);
            if (matchedBucket != null) {
                subStartIndex = 2;
            }
        }

        if (matchedBucket == null) {
            if (KNOWN_SYSTEM_ROOTS.contains(firstLow)) {
                // Attempted a root outside Vexzha bucket (e.g. DCIM/Camera, Download/Other, Android/data)
                return baseBucket;
            }
            matchedBucket = baseBucket;
            subStartIndex = 0;
        }

        StringBuilder out = new StringBuilder(matchedBucket);
        int subCount = 0;
        for (int i = subStartIndex; i < nonEmpty.size() && subCount < 3; i++) {
            String safeSeg = sanitizePathSegment(nonEmpty.get(i));
            if (!safeSeg.isEmpty()) {
                out.append('/').append(safeSeg);
                subCount++;
            }
        }
        String result = out.toString();
        return result.length() > 180 ? baseBucket : result;
    }

    /**
     * Redacts cookies, authorization headers, and signed URL query parameters from diagnostics/logs.
     */
    public static String redactDiagnostic(String raw) {
        if (raw == null || raw.isEmpty()) return "";
        String out = HEADER_SECRET_PATTERN.matcher(raw).replaceAll("$1[REDACTED]");
        out = INLINE_COOKIE_FLAG_PATTERN.matcher(out).replaceAll("[REDACTED_CREDENTIAL]");
        Matcher m = SIGNED_QUERY_PARAM_PATTERN.matcher(out);
        StringBuffer sb = new StringBuffer();
        while (m.find()) {
            m.appendReplacement(sb, Matcher.quoteReplacement(m.group(1) + "[REDACTED]"));
        }
        m.appendTail(sb);
        out = sb.toString();
        if (out.length() > 2000) {
            out = out.substring(out.length() - 2000);
        }
        return out;
    }

    public static String redactThrowable(Throwable t) {
        if (t == null) return "Unknown error";
        String msg = t.getMessage();
        if ((msg == null || msg.trim().isEmpty()) && t.getCause() != null) {
            Throwable c = t.getCause();
            String cm = c.getMessage();
            msg = c.getClass().getSimpleName() + (cm != null && !cm.trim().isEmpty() ? (": " + cm) : "");
        }
        String cls = t.getClass().getSimpleName();
        if (msg == null || msg.trim().isEmpty()) {
            return cls;
        }
        return redactDiagnostic(cls + ": " + msg);
    }
}
