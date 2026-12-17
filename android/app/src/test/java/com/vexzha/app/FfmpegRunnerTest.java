package com.vexzha.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import java.util.List;
import org.junit.Test;

public class FfmpegRunnerTest {
    @Test
    public void buildsMuxAndAudioCommandsAndParsesTime() {
        List<String> copyCmd = FfmpegRunner.buildMuxCommand("v.mp4", "a.m4a", "out.mp4", false);
        assertTrue(copyCmd.contains("copy"));
        assertTrue(copyCmd.contains("+faststart"));

        List<String> aacCmd = FfmpegRunner.buildMuxCommand("v.mp4", "a.opus", "out.mp4", true);
        assertTrue(aacCmd.contains("aac"));
        assertTrue(aacCmd.contains("192k"));

        List<String> flacCmd = FfmpegRunner.buildExtractAudioCommand("in.mp4", "out.flac", "flac");
        assertTrue(flacCmd.contains("flac"));

        assertEquals(65250L, FfmpegRunner.parseTimeMsFromLine("frame=120 fps=30 size=1024kB time=00:01:05.25 bitrate=500kbits/s"));
        assertEquals(-1L, FfmpegRunner.parseTimeMsFromLine("no timestamp here"));
    }
}
