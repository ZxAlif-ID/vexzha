package com.vexzha.app;

import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Locale;

public final class PayloadSniffer {
    public static final int SNIFF_BUFFER_BYTES = 512;

    public static final class SniffResult {
        public final boolean valid;
        public final String detectedMime;
        public final String reason;
        public final boolean htmlOrErrorMasquerade;

        public SniffResult(boolean valid, String detectedMime, String reason, boolean htmlOrErrorMasquerade) {
            this.valid = valid;
            this.detectedMime = detectedMime != null ? detectedMime : "";
            this.reason = reason != null ? reason : "";
            this.htmlOrErrorMasquerade = htmlOrErrorMasquerade;
        }
    }

    private PayloadSniffer() {}

    public static String cleanContentType(String contentType) {
        if (contentType == null) return "";
        return contentType.split(";", 2)[0].trim().toLowerCase(Locale.US);
    }

    public static boolean isLikelyHtmlOrError(byte[] head, int len) {
        if (head == null || len <= 0) return false;
        int n = Math.min(head.length, Math.min(len, SNIFF_BUFFER_BYTES));
        int offset = 0;
        if (n >= 3 && (head[0] & 0xFF) == 0xEF && (head[1] & 0xFF) == 0xBB && (head[2] & 0xFF) == 0xBF) {
            offset = 3;
        }
        String text = new String(head, offset, n - offset, StandardCharsets.UTF_8)
            .trim()
            .toLowerCase(Locale.US);
        if (text.isEmpty()) return false;
        if (text.startsWith("<svg") || text.contains("<svg")) {
            return false;
        }
        if (text.startsWith("<!doctype") || text.startsWith("<html") || text.startsWith("<head")
                || text.startsWith("<body") || text.startsWith("<script") || text.startsWith("<title")
                || text.startsWith("<?xml")) {
            return true;
        }
        if (text.startsWith("{") && (text.contains("\"error\"") || text.contains("\"message\"") && text.contains("403"))) {
            return true;
        }
        if (text.contains("403 forbidden") || text.contains("404 not found")
                || text.contains("access denied") || text.contains("cloudflare")) {
            return true;
        }
        return false;
    }

    public static String detectMagicMime(byte[] head, int len) {
        if (head == null || len < 4) return null;
        int n = Math.min(head.length, len);

        // %PDF
        if (n >= 4 && head[0] == 0x25 && head[1] == 0x50 && head[2] == 0x44 && head[3] == 0x46) {
            return "application/pdf";
        }
        // EBML (WebM / Matroska)
        if (n >= 4 && (head[0] & 0xFF) == 0x1A && (head[1] & 0xFF) == 0x45
                && (head[2] & 0xFF) == 0xDF && (head[3] & 0xFF) == 0xA3) {
            return "video/webm";
        }
        // PNG
        if (n >= 8 && (head[0] & 0xFF) == 0x89 && head[1] == 0x50 && head[2] == 0x4E && head[3] == 0x47
                && head[4] == 0x0D && head[5] == 0x0A && head[6] == 0x1A && head[7] == 0x0A) {
            return "image/png";
        }
        // JPEG
        if (n >= 3 && (head[0] & 0xFF) == 0xFF && (head[1] & 0xFF) == 0xD8 && (head[2] & 0xFF) == 0xFF) {
            return "image/jpeg";
        }
        // GIF
        if (n >= 4 && head[0] == 'G' && head[1] == 'I' && head[2] == 'F' && head[3] == '8') {
            return "image/gif";
        }
        // RIFF -> WEBP or WAVE
        if (n >= 12 && head[0] == 'R' && head[1] == 'I' && head[2] == 'F' && head[3] == 'F') {
            if (head[8] == 'W' && head[9] == 'E' && head[10] == 'B' && head[11] == 'P') {
                return "image/webp";
            }
            if (head[8] == 'W' && head[9] == 'A' && head[10] == 'V' && head[11] == 'E') {
                return "audio/wav";
            }
        }
        // OggS
        if (n >= 4 && head[0] == 'O' && head[1] == 'g' && head[2] == 'g' && head[3] == 'S') {
            return "audio/ogg";
        }
        // fLaC
        if (n >= 4 && head[0] == 'f' && head[1] == 'L' && head[2] == 'a' && head[3] == 'C') {
            return "audio/flac";
        }
        // ID3 or raw MP3 frame sync
        if (n >= 3 && head[0] == 'I' && head[1] == 'D' && head[2] == '3') {
            return "audio/mpeg";
        }
        if (n >= 2 && (head[0] & 0xFF) == 0xFF && ((head[1] & 0xE0) == 0xE0) && (head[1] & 0xFF) != 0xFF) {
            return "audio/mpeg";
        }
        // ZIP
        if (n >= 4 && head[0] == 'P' && head[1] == 'K' && head[2] == 0x03 && head[3] == 0x04) {
            return "application/zip";
        }
        // ISO BMFF (ftyp at offset 4: MP4, M4A, MOV)
        if (n >= 12 && head[4] == 'f' && head[5] == 't' && head[6] == 'y' && head[7] == 'p') {
            String brand = new String(head, 8, 4, StandardCharsets.US_ASCII);
            if ("M4A ".equals(brand) || "M4B ".equals(brand) || "M4P ".equals(brand)) {
                return "audio/mp4";
            }
            if ("qt  ".equals(brand)) {
                return "video/quicktime";
            }
            return "video/mp4";
        }
        return null;
    }

    public static SniffResult verifyPayload(byte[] head, int len, String responseContentType, String expectedMime, String filename) {
        if (head == null || len <= 0) {
            return new SniffResult(false, "", "Empty payload", false);
        }

        String exp = cleanContentType(expectedMime);
        String respCt = cleanContentType(responseContentType);
        String lowName = filename != null ? filename.toLowerCase(Locale.US) : "";
        boolean expectsText = exp.startsWith("text/") || "application/json".equals(exp)
            || lowName.endsWith(".txt") || lowName.endsWith(".json") || lowName.endsWith(".srt") || lowName.endsWith(".vtt");

        if (!expectsText && ("text/html".equals(respCt) || "application/xhtml+xml".equals(respCt))) {
            return new SniffResult(false, respCt, "HTML response masquerading as media", true);
        }

        if (!expectsText && isLikelyHtmlOrError(head, len)) {
            return new SniffResult(false, "text/html", "HTML or HTTP error payload detected", true);
        }

        String magic = detectMagicMime(head, len);

        if ("application/pdf".equals(exp) || lowName.endsWith(".pdf")) {
            if (!"application/pdf".equals(magic)) {
                return new SniffResult(false, magic != null ? magic : respCt, "Missing %PDF magic header", false);
            }
            return new SniffResult(true, "application/pdf", "", false);
        }

        if (exp.startsWith("image/") && !"image/svg+xml".equals(exp)) {
            if (magic == null || !magic.startsWith("image/")) {
                return new SniffResult(false, magic != null ? magic : respCt, "Expected image magic bytes", false);
            }
            return new SniffResult(true, magic, "", false);
        }

        if (magic != null) {
            if (exp.startsWith("video/") && magic.startsWith("image/")) {
                return new SniffResult(false, magic, "Image payload returned for video download", false);
            }
            if (exp.startsWith("audio/") && magic.startsWith("image/")) {
                return new SniffResult(false, magic, "Image payload returned for audio download", false);
            }
            if (exp.startsWith("audio/") && "video/mp4".equals(magic)) {
                return new SniffResult(true, "audio/mp4", "", false);
            }
            if (exp.startsWith("audio/") && "video/webm".equals(magic)) {
                return new SniffResult(true, "audio/webm", "", false);
            }
            return new SniffResult(true, magic, "", false);
        }

        String resolved = !respCt.isEmpty() && !"application/octet-stream".equals(respCt)
            ? respCt
            : (exp.isEmpty() ? "application/octet-stream" : exp);
        return new SniffResult(true, resolved, "", false);
    }

    public static SniffResult verifyFile(File file, String responseContentType, String expectedMime, String filename) throws IOException {
        if (file == null || !file.exists() || file.length() <= 0) {
            return new SniffResult(false, "", "Empty or missing file", false);
        }
        byte[] buf = new byte[SNIFF_BUFFER_BYTES];
        int read;
        try (FileInputStream fis = new FileInputStream(file)) {
            read = fis.read(buf);
        }
        return verifyPayload(buf, read, responseContentType, expectedMime, filename != null ? filename : file.getName());
    }
}
