package com.vexzha.app;

import java.util.Locale;

public final class RouteDecider {
    public enum RouteKind {
        DIRECT("direct"),
        SPLIT("split"),
        MANIFEST("manifest"),
        ENGINE("engine");

        public final String id;

        RouteKind(String id) {
            this.id = id;
        }
    }

    public static final class Request {
        public final String url;
        public final String audioUrl;
        public final String videoExt;
        public final String audioExt;
        public final String targetContainer;
        public final String planKind;
        public final boolean isPlaylist;
        public final boolean isHlsOrDash;
        public final boolean customMode;
        public final boolean useAria2c;
        public final boolean engineAvailable;
        public final boolean ffmpegAvailable;

        public Request(
            String url,
            String audioUrl,
            String videoExt,
            String audioExt,
            String targetContainer,
            String planKind,
            boolean isPlaylist,
            boolean isHlsOrDash,
            boolean customMode,
            boolean useAria2c,
            boolean engineAvailable,
            boolean ffmpegAvailable
        ) {
            this.url = url != null ? url : "";
            this.audioUrl = audioUrl != null ? audioUrl : "";
            this.videoExt = videoExt != null ? videoExt.toLowerCase(Locale.US) : "";
            this.audioExt = audioExt != null ? audioExt.toLowerCase(Locale.US) : "";
            this.targetContainer = targetContainer != null ? targetContainer.toLowerCase(Locale.US) : "mp4";
            this.planKind = planKind != null ? planKind.toLowerCase(Locale.US) : "";
            this.isPlaylist = isPlaylist;
            this.isHlsOrDash = isHlsOrDash;
            this.customMode = customMode;
            this.useAria2c = useAria2c;
            this.engineAvailable = engineAvailable;
            this.ffmpegAvailable = ffmpegAvailable;
        }
    }

    public static final class Decision {
        public final RouteKind kind;
        public final String reason;
        public final boolean requiresFfmpeg;
        public final boolean needsAudioTranscodeToAac;

        public Decision(RouteKind kind, String reason, boolean requiresFfmpeg, boolean needsAudioTranscodeToAac) {
            this.kind = kind;
            this.reason = reason;
            this.requiresFfmpeg = requiresFfmpeg;
            this.needsAudioTranscodeToAac = needsAudioTranscodeToAac;
        }
    }

    private RouteDecider() {}

    public static boolean needsAacTranscodeForMp4(String audioMimeOrExt, String targetContainer) {
        String target = targetContainer != null ? targetContainer.toLowerCase(Locale.US) : "mp4";
        if (!"mp4".equals(target) && !"m4v".equals(target) && !"mov".equals(target)) {
            return false;
        }
        String a = audioMimeOrExt != null ? audioMimeOrExt.toLowerCase(Locale.US) : "";
        return a.contains("opus") || a.contains("vorbis") || a.contains("webm") || a.contains("ogg") || a.contains("flac");
    }

    public static boolean isContainerPairCompatible(String videoExtOrMime, String audioExtOrMime) {
        String v = videoExtOrMime != null ? videoExtOrMime.toLowerCase(Locale.US) : "";
        String a = audioExtOrMime != null ? audioExtOrMime.toLowerCase(Locale.US) : "";
        boolean vMp4 = v.contains("mp4") || v.contains("m4v") || v.contains("avc") || v.contains("h264") || v.contains("hevc");
        boolean aMp4 = a.contains("m4a") || a.contains("mp4") || a.contains("aac") || a.contains("mp4a");
        if (vMp4 && aMp4) return true;
        boolean vWebm = v.contains("webm") || v.contains("vp8") || v.contains("vp9") || v.contains("av01");
        boolean aWebm = a.contains("webm") || a.contains("opus") || a.contains("vorbis") || a.contains("ogg");
        return vWebm && aWebm;
    }

    public static Decision decide(Request req) {
        if (req.isPlaylist || req.customMode || "engine".equals(req.planKind)) {
            return new Decision(RouteKind.ENGINE, req.isPlaylist ? "playlist" : "engine_requested", false, false);
        }

        String lowUrl = req.url.toLowerCase(Locale.US);
        boolean looksManifest = req.isHlsOrDash
            || "manifest".equals(req.planKind)
            || lowUrl.contains(".m3u8")
            || lowUrl.contains(".mpd");
        if (looksManifest) {
            return new Decision(RouteKind.MANIFEST, "manifest_stream", req.ffmpegAvailable, false);
        }

        boolean hasSplitAudio = !req.audioUrl.trim().isEmpty() || "split".equals(req.planKind);
        if (hasSplitAudio) {
            boolean transcodeAac = needsAacTranscodeForMp4(req.audioExt, req.targetContainer);
            boolean compatible = isContainerPairCompatible(req.videoExt, req.audioExt);
            boolean needsFfmpeg = transcodeAac || !compatible;
            return new Decision(RouteKind.SPLIT, transcodeAac ? "split_transcode_aac" : "split_mux", needsFfmpeg, transcodeAac);
        }

        if (req.engineAvailable && req.useAria2c && !lowUrl.startsWith("http://") && !lowUrl.startsWith("https://")) {
            return new Decision(RouteKind.ENGINE, "non_http_engine", false, false);
        }

        return new Decision(RouteKind.DIRECT, "direct_http", false, false);
    }
}
