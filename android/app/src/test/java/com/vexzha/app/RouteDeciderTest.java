package com.vexzha.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class RouteDeciderTest {
    @Test
    public void routesDirectSplitManifestAndEngine() {
        RouteDecider.Decision direct = RouteDecider.decide(new RouteDecider.Request(
            "https://cdn.example.com/v.mp4", "", "mp4", "", "mp4", "direct",
            false, false, false, false, true, true
        ));
        assertEquals(RouteDecider.RouteKind.DIRECT, direct.kind);

        RouteDecider.Decision splitAac = RouteDecider.decide(new RouteDecider.Request(
            "https://cdn.example.com/v.mp4", "https://cdn.example.com/a.m4a", "mp4", "m4a", "mp4", "split",
            false, false, false, false, true, true
        ));
        assertEquals(RouteDecider.RouteKind.SPLIT, splitAac.kind);
        assertFalse(splitAac.needsAudioTranscodeToAac);

        RouteDecider.Decision splitOpus = RouteDecider.decide(new RouteDecider.Request(
            "https://cdn.example.com/v.mp4", "https://cdn.example.com/a.opus", "mp4", "opus", "mp4", "split",
            false, false, false, false, true, true
        ));
        assertEquals(RouteDecider.RouteKind.SPLIT, splitOpus.kind);
        assertTrue(splitOpus.needsAudioTranscodeToAac);
        assertTrue(splitOpus.requiresFfmpeg);

        RouteDecider.Decision manifest = RouteDecider.decide(new RouteDecider.Request(
            "https://cdn.example.com/master.m3u8", "", "mp4", "", "mp4", "",
            false, false, false, false, true, true
        ));
        assertEquals(RouteDecider.RouteKind.MANIFEST, manifest.kind);

        RouteDecider.Decision playlist = RouteDecider.decide(new RouteDecider.Request(
            "https://youtube.com/playlist?list=1", "", "mp4", "", "mp4", "",
            true, false, false, false, true, true
        ));
        assertEquals(RouteDecider.RouteKind.ENGINE, playlist.kind);
    }

    @Test
    public void validatesContainerPairing() {
        assertTrue(RouteDecider.isContainerPairCompatible("mp4", "m4a"));
        assertTrue(RouteDecider.isContainerPairCompatible("webm", "opus"));
        assertFalse(RouteDecider.isContainerPairCompatible("mp4", "opus"));
    }
}
