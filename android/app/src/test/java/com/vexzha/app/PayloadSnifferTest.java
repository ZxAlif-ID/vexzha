package com.vexzha.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.nio.charset.StandardCharsets;
import org.junit.Test;

public class PayloadSnifferTest {
    @Test
    public void detectsExpectedMagicSignatures() {
        byte[] ftyp = new byte[]{0x00, 0x00, 0x00, 0x18, 'f', 't', 'y', 'p', 'i', 's', 'o', 'm'};
        assertEquals("video/mp4", PayloadSniffer.detectMagicMime(ftyp, ftyp.length));

        byte[] ebml = new byte[]{0x1A, 0x45, (byte) 0xDF, (byte) 0xA3, 0x01, 0x00};
        assertEquals("video/webm", PayloadSniffer.detectMagicMime(ebml, ebml.length));

        byte[] pdf = "%PDF-1.7\n".getBytes(StandardCharsets.US_ASCII);
        assertEquals("application/pdf", PayloadSniffer.detectMagicMime(pdf, pdf.length));

        byte[] id3 = new byte[]{'I', 'D', '3', 0x03, 0x00};
        assertEquals("audio/mpeg", PayloadSniffer.detectMagicMime(id3, id3.length));

        byte[] ogg = new byte[]{'O', 'g', 'g', 'S', 0x00, 0x02};
        assertEquals("audio/ogg", PayloadSniffer.detectMagicMime(ogg, ogg.length));

        byte[] png = new byte[]{(byte) 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A};
        assertEquals("image/png", PayloadSniffer.detectMagicMime(png, png.length));

        byte[] jpg = new byte[]{(byte) 0xFF, (byte) 0xD8, (byte) 0xFF, (byte) 0xE0};
        assertEquals("image/jpeg", PayloadSniffer.detectMagicMime(jpg, jpg.length));

        byte[] webp = new byte[]{'R', 'I', 'F', 'F', 0x00, 0x00, 0x00, 0x00, 'W', 'E', 'B', 'P'};
        assertEquals("image/webp", PayloadSniffer.detectMagicMime(webp, webp.length));
    }

    @Test
    public void rejectsHtmlAnd403MasqueradingAsMedia() {
        byte[] html = "<!DOCTYPE html><html><body>403 Forbidden</body></html>".getBytes(StandardCharsets.UTF_8);
        PayloadSniffer.SniffResult r1 = PayloadSniffer.verifyPayload(html, html.length, "video/mp4", "video/mp4", "clip.mp4");
        assertFalse(r1.valid);
        assertTrue(r1.htmlOrErrorMasquerade);

        byte[] fakeImg = "<html>Cloudflare Access Denied</html>".getBytes(StandardCharsets.UTF_8);
        PayloadSniffer.SniffResult r2 = PayloadSniffer.verifyPayload(fakeImg, fakeImg.length, "text/html; charset=utf-8", "image/jpeg", "pic.jpg");
        assertFalse(r2.valid);
        assertTrue(r2.htmlOrErrorMasquerade);

        byte[] pdf = "%PDF-1.5\n".getBytes(StandardCharsets.US_ASCII);
        PayloadSniffer.SniffResult r3 = PayloadSniffer.verifyPayload(pdf, pdf.length, "application/pdf", "application/pdf", "doc.pdf");
        assertTrue(r3.valid);
        assertEquals("application/pdf", r3.detectedMime);
    }
}
