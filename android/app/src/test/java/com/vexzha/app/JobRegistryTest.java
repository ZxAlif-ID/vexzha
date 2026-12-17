package com.vexzha.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.List;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class JobRegistryTest {
    @Rule
    public TemporaryFolder tmp = new TemporaryFolder();

    @Test
    public void persistsTransitionsAndReconcilesInterruptedJobsOnBoot() throws Exception {
        File store = new File(tmp.getRoot(), "jobs.json");
        JobRegistry reg1 = new JobRegistry(store);
        reg1.startJob("t1", "native", "http", "clip.mp4", "video/mp4");
        reg1.updateProgressInMemory("t1", "downloading", 1024, 4096, 25);
        reg1.startJob("t2", "engine", "yt-dlp", "song.m4a", "audio/mp4");
        reg1.markCompleted("t2", "content://media/2", "Music/Vexzha/song.m4a", "song.m4a", "audio/mp4", 999);

        assertTrue(store.exists());
        assertTrue(new String(Files.readAllBytes(store.toPath()), StandardCharsets.UTF_8).contains("clip.mp4"));

        // Simulate app restart
        JobRegistry reg2 = new JobRegistry(store);
        List<JobRegistry.JobRecord> reconciled = reg2.reconcileOnBoot();
        assertEquals(2, reconciled.size());

        JobRegistry.JobRecord j1 = reg2.getJob("t1");
        assertNotNull(j1);
        assertEquals(JobRegistry.STATE_CANCELED, j1.state);
        assertEquals(JobRegistry.REASON_INTERRUPTED, j1.reason);
        assertTrue(j1.interrupted);

        JobRegistry.JobRecord j2 = reg2.getJob("t2");
        assertNotNull(j2);
        assertEquals(JobRegistry.STATE_COMPLETED, j2.state);
        assertFalse(j2.interrupted);
    }

    @Test
    public void enforcesTypedReasonsRetryGateAndDiagnosticRedaction() throws Exception {
        File store = new File(tmp.getRoot(), "jobs2.json");
        JobRegistry reg = new JobRegistry(store);
        reg.startJob("t3", "native", "http", "a.mp4", "video/mp4");
        reg.markError("t3", JobRegistry.REASON_HTTP_403, "Cookie: s=secret999\nhttps://x/v?sig=tok123");

        JobRegistry.JobRecord j3 = reg.getJob("t3");
        assertNotNull(j3);
        assertEquals(JobRegistry.STATE_ERROR, j3.state);
        assertEquals(JobRegistry.REASON_HTTP_403, j3.reason);
        assertFalse(j3.diag.contains("secret999"));
        assertFalse(j3.diag.contains("tok123"));

        assertFalse(JobRegistry.shouldRetryReason(JobRegistry.REASON_USER_CANCEL));
        assertFalse(JobRegistry.shouldRetryReason(JobRegistry.REASON_NOTIF_CANCEL));
        assertFalse(JobRegistry.shouldRetryReason(JobRegistry.REASON_INTEGRITY_FAIL));
        assertFalse(JobRegistry.shouldRetryReason(JobRegistry.REASON_HTTP_4XX));
        assertFalse(JobRegistry.shouldRetryReason(JobRegistry.REASON_MUX_INCOMPATIBLE));
        assertTrue(JobRegistry.shouldRetryReason(JobRegistry.REASON_STALL));
        assertTrue(JobRegistry.shouldRetryReason(JobRegistry.REASON_NETWORK_LOST));
        assertTrue(JobRegistry.shouldRetryReason(JobRegistry.REASON_HTTP_403));

        reg.startJob("t4", "engine", "yt-dlp", "b.mp4", "video/mp4");
        List<JobRegistry.JobRecord> canceled = reg.cancelAllActive(JobRegistry.REASON_NOTIF_CANCEL);
        assertEquals(1, canceled.size());
        assertEquals(JobRegistry.REASON_NOTIF_CANCEL, reg.getJob("t4").reason);
    }
}
