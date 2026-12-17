package com.vexzha.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class PublisherTest {
    @Rule
    public TemporaryFolder tmp = new TemporaryFolder();

    @Test
    public void routesAudioToMusicAndPdfToDocuments() {
        Publisher.TargetSpec aud = Publisher.resolveTargetSpec("audio/flac", "", true);
        assertEquals("Music/Vexzha", aud.relDir);
        assertEquals("audio", aud.collectionKind);

        Publisher.TargetSpec pdf = Publisher.resolveTargetSpec("application/pdf", "", false);
        assertEquals("Documents/Vexzha", pdf.relDir);

        Publisher.TargetSpec img = Publisher.resolveTargetSpec("image/png", "Anime", true);
        assertEquals("Pictures/Vexzha/Anime", img.relDir);
        assertEquals("image", img.collectionKind);
    }

    @Test
    public void publishToDirectoryVerifiesMagicBytesAndDeduplicatesFilenames() throws Exception {
        File outDir = tmp.newFolder("out");
        File staged = new File(tmp.getRoot(), "staged.png");
        try (FileOutputStream fos = new FileOutputStream(staged)) {
            fos.write(new byte[]{(byte) 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3, 4});
        }

        Publisher.LocalPublishResult r1 = Publisher.publishToDirectory(outDir, staged, "art.png", "image/png", "image/png");
        Publisher.LocalPublishResult r2 = Publisher.publishToDirectory(outDir, staged, "art.png", "image/png", "image/png");
        assertEquals("art.png", r1.filename);
        assertEquals("art_1.png", r2.filename);
        assertTrue(r1.file.exists());
        assertTrue(r2.file.exists());

        File bad = new File(tmp.getRoot(), "bad.mp4");
        try (FileOutputStream fos = new FileOutputStream(bad)) {
            fos.write("<html>403 Forbidden</html>".getBytes(StandardCharsets.UTF_8));
        }
        try {
            Publisher.publishToDirectory(outDir, bad, "clip.mp4", "text/html", "video/mp4");
            fail("Expected IntegrityException");
        } catch (Publisher.IntegrityException expected) {
            assertEquals(JobRegistry.REASON_INTEGRITY_FAIL, expected.reasonCode);
        }
    }
}
