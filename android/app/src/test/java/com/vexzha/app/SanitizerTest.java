package com.vexzha.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.text.Normalizer;
import org.junit.Test;

public class SanitizerTest {
    @Test
    public void sanitizeFilenameAppliesNfcBlocksTraversalAndReservedNames() {
        String nfd = Normalizer.normalize("cafe\u0301", Normalizer.Form.NFD);
        String out = Sanitizer.sanitizeFilename(nfd + ".mp4", "fallback.mp4");
        assertTrue(Normalizer.isNormalized(out, Normalizer.Form.NFC));
        assertFalse(out.contains(".."));

        assertEquals("etc_passwd", Sanitizer.sanitizeFilename("../../../etc/passwd", "safe"));
        assertEquals("_CON.mp4", Sanitizer.sanitizeFilename("CON.mp4", "safe.mp4"));
        assertEquals("safe.bin", Sanitizer.sanitizeFilename("...", "safe.bin"));
    }

    @Test
    public void sanitizeSubdirEnforcesWhitelistAndRejectsTraversal() {
        assertEquals("Download/Vexzha", Sanitizer.sanitizeSubdir("", "Download/Vexzha"));
        assertEquals("Music/Vexzha", Sanitizer.sanitizeSubdir("Music/Vexzha", "Download/Vexzha"));
        assertEquals("Documents/Vexzha/Scans", Sanitizer.sanitizeSubdir("Documents/Vexzha/Scans", "Download/Vexzha"));

        // Traversal or scheme attempts fall back to default bucket
        assertEquals("Download/Vexzha", Sanitizer.sanitizeSubdir("../Secret", "Download/Vexzha"));
        assertEquals("Download/Vexzha", Sanitizer.sanitizeSubdir("Download/Vexzha/../../etc", "Download/Vexzha"));
        assertEquals("Download/Vexzha", Sanitizer.sanitizeSubdir("content://com.android.externalstorage/tree/1", "Download/Vexzha"));
        assertEquals("Download/Vexzha", Sanitizer.sanitizeSubdir("DCIM/Camera", "Download/Vexzha"));
        assertEquals("Music/Vexzha/Playlists", Sanitizer.sanitizeSubdir("Playlists", "Music/Vexzha"));
    }

    @Test
    public void redactDiagnosticStripsCookiesAuthAndSignedParams() {
        String raw = "Cookie: sessionid=secret123\n"
            + "Authorization: Bearer tok_999\n"
            + "GET https://cdn.example.com/v.mp4?expires=1700000&sig=abc123&token=xyz&itag=137\n"
            + "--cookies /data/user/0/ck.txt";
        String redacted = Sanitizer.redactDiagnostic(raw);
        assertFalse(redacted.contains("secret123"));
        assertFalse(redacted.contains("tok_999"));
        assertFalse(redacted.contains("abc123"));
        assertFalse(redacted.contains("xyz"));
        assertFalse(redacted.contains("/data/user/0/ck.txt"));
        assertTrue(redacted.contains("[REDACTED]"));
        assertTrue(redacted.contains("itag=137"));
    }

    @Test
    public void redactThrowableNeverReturnsBlankAndRedactsSecrets() {
        String emptyMsg = Sanitizer.redactThrowable(new NullPointerException());
        assertEquals("NullPointerException", emptyMsg);

        String withCause = Sanitizer.redactThrowable(
            new IllegalStateException((String) null, new IllegalArgumentException("Cookie: sid=topsecret"))
        );
        assertTrue(withCause.contains("IllegalStateException"));
        assertTrue(withCause.contains("IllegalArgumentException"));
        assertFalse(withCause.contains("topsecret"));
    }
}
