package com.vexzha.app;

import android.content.Context;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONObject;

public final class JobRegistry {
    public static final String STATE_RUNNING = "running";
    public static final String STATE_MERGING = "merging";
    public static final String STATE_VERIFYING = "verifying";
    public static final String STATE_PUBLISHING = "publishing";
    public static final String STATE_WAITING_NETWORK = "waiting_for_network";
    public static final String STATE_COMPLETED = "completed";
    public static final String STATE_CANCELED = "canceled";
    public static final String STATE_ERROR = "error";

    public static final String REASON_NONE = "";
    public static final String REASON_USER_CANCEL = "user_cancel";
    public static final String REASON_NOTIF_CANCEL = "notif_cancel";
    public static final String REASON_INTERRUPTED = "interrupted";
    public static final String REASON_NETWORK_LOST = "network_lost";
    public static final String REASON_STALL = "stall";
    public static final String REASON_HTTP_403 = "http_403";
    public static final String REASON_INTEGRITY_FAIL = "integrity_fail";
    public static final String REASON_HTTP_4XX = "http_4xx";
    public static final String REASON_MUX_INCOMPATIBLE = "mux_incompatible";

    private static final Set<String> ACTIVE_STATES = Collections.unmodifiableSet(new HashSet<>(Arrays.asList(
        STATE_RUNNING, STATE_MERGING, STATE_VERIFYING, STATE_PUBLISHING, STATE_WAITING_NETWORK
    )));

    private static final Set<String> TERMINAL_STATES = Collections.unmodifiableSet(new HashSet<>(Arrays.asList(
        STATE_COMPLETED, STATE_CANCELED, STATE_ERROR
    )));

    private static final Set<String> NON_RETRY_REASONS = Collections.unmodifiableSet(new HashSet<>(Arrays.asList(
        REASON_USER_CANCEL, REASON_NOTIF_CANCEL, REASON_INTEGRITY_FAIL, REASON_HTTP_4XX, REASON_MUX_INCOMPATIBLE
    )));

    private static final int MAX_PERSISTED_JOBS = 120;

    public static final class JobRecord {
        public String taskId;
        public String owner;
        public String state;
        public String reason;
        public String phase;
        public String engine;
        public String filename;
        public String mime;
        public String uri;
        public String displayPath;
        public long bytes;
        public long total;
        public int percent;
        public String diag;
        public boolean interrupted;
        public long createdAt;
        public long updatedAt;

        public JobRecord(String taskId) {
            this.taskId = taskId != null ? taskId : "";
            this.owner = "native";
            this.state = STATE_RUNNING;
            this.reason = REASON_NONE;
            this.phase = "downloading";
            this.engine = "http";
            this.filename = "";
            this.mime = "";
            this.uri = "";
            this.displayPath = "";
            this.bytes = 0L;
            this.total = 0L;
            this.percent = 0;
            this.diag = "";
            this.interrupted = false;
            long now = System.currentTimeMillis();
            this.createdAt = now;
            this.updatedAt = now;
        }

        public JSONObject toJson() {
            JSONObject obj = new JSONObject();
            try {
                obj.put("taskId", taskId);
                obj.put("owner", owner);
                obj.put("state", state);
                obj.put("reason", reason);
                obj.put("phase", phase);
                obj.put("engine", engine);
                obj.put("filename", filename);
                obj.put("mime", mime);
                obj.put("uri", uri);
                obj.put("displayPath", displayPath);
                obj.put("bytes", bytes);
                obj.put("total", total);
                obj.put("percent", percent);
                obj.put("diag", diag);
                obj.put("interrupted", interrupted);
                obj.put("createdAt", createdAt);
                obj.put("updatedAt", updatedAt);
            } catch (Exception ignored) {}
            return obj;
        }

        public static JobRecord fromJson(JSONObject obj) {
            JobRecord r = new JobRecord(obj.optString("taskId", ""));
            r.owner = obj.optString("owner", "native");
            r.state = obj.optString("state", STATE_CANCELED);
            r.reason = obj.optString("reason", REASON_NONE);
            r.phase = obj.optString("phase", "downloading");
            r.engine = obj.optString("engine", "http");
            r.filename = obj.optString("filename", "");
            r.mime = obj.optString("mime", "");
            r.uri = obj.optString("uri", "");
            r.displayPath = obj.optString("displayPath", "");
            r.bytes = obj.optLong("bytes", 0L);
            r.total = obj.optLong("total", 0L);
            r.percent = obj.optInt("percent", 0);
            r.diag = Sanitizer.redactDiagnostic(obj.optString("diag", ""));
            r.interrupted = obj.optBoolean("interrupted", false);
            r.createdAt = obj.optLong("createdAt", System.currentTimeMillis());
            r.updatedAt = obj.optLong("updatedAt", r.createdAt);
            return r;
        }
    }

    private static volatile JobRegistry instance;
    private final File storeFile;
    private final Map<String, JobRecord> jobs = new LinkedHashMap<>();
    private boolean bootReconciled = false;

    public JobRegistry(File storeFile) {
        this.storeFile = storeFile;
        loadFromDisk();
    }

    public static JobRegistry getInstance(Context ctx) {
        if (instance == null) {
            synchronized (JobRegistry.class) {
                if (instance == null) {
                    File dir = ctx.getApplicationContext().getFilesDir();
                    instance = new JobRegistry(new File(dir, "vexzha_jobs_registry.json"));
                }
            }
        }
        return instance;
    }

    public static boolean isActiveState(String state) {
        return state != null && ACTIVE_STATES.contains(state);
    }

    public static boolean isTerminalState(String state) {
        return state != null && TERMINAL_STATES.contains(state);
    }

    public static boolean shouldRetryReason(String reason) {
        if (reason == null || reason.isEmpty()) return false;
        return !NON_RETRY_REASONS.contains(reason);
    }

    public static String mapHttpStatusToReason(int statusCode) {
        if (statusCode == 403) return REASON_HTTP_403;
        if (statusCode >= 400 && statusCode < 500) return REASON_HTTP_4XX;
        return REASON_NONE;
    }

    public synchronized List<JobRecord> reconcileOnBoot() {
        if (!bootReconciled) {
            boolean dirty = false;
            long now = System.currentTimeMillis();
            for (JobRecord r : jobs.values()) {
                if (isActiveState(r.state)) {
                    r.state = STATE_CANCELED;
                    r.reason = REASON_INTERRUPTED;
                    r.interrupted = true;
                    r.updatedAt = now;
                    dirty = true;
                }
            }
            bootReconciled = true;
            if (dirty) {
                persistToDisk();
            }
        }
        return listJobs();
    }

    public synchronized JobRecord startJob(String taskId, String owner, String engine, String filename, String mime) {
        if (taskId == null || taskId.trim().isEmpty()) return null;
        JobRecord r = jobs.get(taskId);
        if (r == null) {
            r = new JobRecord(taskId);
            jobs.put(taskId, r);
        }
        r.owner = owner != null ? owner : "native";
        r.state = STATE_RUNNING;
        r.reason = REASON_NONE;
        r.phase = "downloading";
        r.engine = engine != null ? engine : "http";
        r.filename = filename != null ? filename : "";
        r.mime = mime != null ? mime : "";
        r.uri = "";
        r.displayPath = "";
        r.bytes = 0L;
        r.total = 0L;
        r.percent = 0;
        r.diag = "";
        r.interrupted = false;
        r.updatedAt = System.currentTimeMillis();
        bootReconciled = true;
        pruneLocked();
        persistToDisk();
        return copyOf(r);
    }

    public synchronized JobRecord transitionState(String taskId, String newState, String reason, String diag) {
        if (taskId == null || taskId.trim().isEmpty()) return null;
        JobRecord r = jobs.get(taskId);
        if (r == null) {
            r = new JobRecord(taskId);
            jobs.put(taskId, r);
        }
        String nextState = newState != null ? newState : r.state;
        r.state = nextState;
        r.reason = reason != null ? reason : REASON_NONE;
        if (STATE_MERGING.equals(nextState)) r.phase = "merging";
        else if (STATE_VERIFYING.equals(nextState)) r.phase = "verifying";
        else if (STATE_PUBLISHING.equals(nextState)) r.phase = "publishing";
        if (diag != null) {
            r.diag = Sanitizer.redactDiagnostic(diag);
        }
        r.interrupted = REASON_INTERRUPTED.equals(r.reason);
        r.updatedAt = System.currentTimeMillis();
        persistToDisk();
        return copyOf(r);
    }

    public synchronized JobRecord markCompleted(String taskId, String uri, String displayPath, String filename, String mime, long bytes) {
        if (taskId == null || taskId.trim().isEmpty()) return null;
        JobRecord r = jobs.get(taskId);
        if (r == null) {
            r = new JobRecord(taskId);
            jobs.put(taskId, r);
        }
        r.state = STATE_COMPLETED;
        r.reason = REASON_NONE;
        r.phase = "completed";
        r.uri = uri != null ? uri : "";
        r.displayPath = displayPath != null ? displayPath : "";
        if (filename != null && !filename.isEmpty()) r.filename = filename;
        if (mime != null && !mime.isEmpty()) r.mime = mime;
        r.bytes = Math.max(0L, bytes);
        r.total = Math.max(r.total, r.bytes);
        r.percent = 100;
        r.interrupted = false;
        r.updatedAt = System.currentTimeMillis();
        pruneLocked();
        persistToDisk();
        return copyOf(r);
    }

    public synchronized JobRecord markCanceled(String taskId, String reason) {
        String effectiveReason = (reason != null && !reason.isEmpty()) ? reason : REASON_USER_CANCEL;
        return transitionState(taskId, STATE_CANCELED, effectiveReason, null);
    }

    public synchronized JobRecord markError(String taskId, String reason, String diag) {
        return transitionState(taskId, STATE_ERROR, reason != null ? reason : REASON_NONE, diag);
    }

    /**
     * Updates in-memory progress counters ONLY. Never persists to disk on progress ticks.
     */
    public synchronized void updateProgressInMemory(String taskId, String phase, long bytes, long total, int percent) {
        JobRecord r = jobs.get(taskId);
        if (r == null) return;
        if (phase != null && !phase.isEmpty()) r.phase = phase;
        r.bytes = Math.max(0L, bytes);
        r.total = Math.max(0L, total);
        r.percent = Math.max(0, Math.min(100, percent));
    }

    public synchronized List<JobRecord> cancelAllActive(String reason) {
        String eff = (reason != null && !reason.isEmpty()) ? reason : REASON_NOTIF_CANCEL;
        List<JobRecord> affected = new ArrayList<>();
        long now = System.currentTimeMillis();
        boolean dirty = false;
        for (JobRecord r : jobs.values()) {
            if (isActiveState(r.state)) {
                r.state = STATE_CANCELED;
                r.reason = eff;
                r.interrupted = REASON_INTERRUPTED.equals(eff);
                r.updatedAt = now;
                affected.add(copyOf(r));
                dirty = true;
            }
        }
        if (dirty) {
            persistToDisk();
        }
        return affected;
    }

    public synchronized JobRecord getJob(String taskId) {
        JobRecord r = jobs.get(taskId);
        return r != null ? copyOf(r) : null;
    }

    public synchronized List<JobRecord> listJobs() {
        List<JobRecord> list = new ArrayList<>(jobs.size());
        for (JobRecord r : jobs.values()) {
            list.add(copyOf(r));
        }
        return list;
    }

    public synchronized JSONArray listJobsJson() {
        JSONArray arr = new JSONArray();
        for (JobRecord r : jobs.values()) {
            arr.put(r.toJson());
        }
        return arr;
    }

    public static JSONObject buildStatePayload(JobRecord r) {
        JSONObject ev = new JSONObject();
        try {
            ev.put("taskId", r.taskId);
            ev.put("state", r.state);
            ev.put("reason", r.reason);
            ev.put("uri", r.uri);
            ev.put("displayPath", r.displayPath);
            ev.put("filename", r.filename);
            ev.put("mime", r.mime);
            ev.put("bytes", r.bytes);
            ev.put("diag", r.diag);
        } catch (Exception ignored) {}
        return ev;
    }

    private void pruneLocked() {
        if (jobs.size() <= MAX_PERSISTED_JOBS) return;
        List<String> removable = new ArrayList<>();
        for (JobRecord r : jobs.values()) {
            if (isTerminalState(r.state)) {
                removable.add(r.taskId);
                if (jobs.size() - removable.size() <= MAX_PERSISTED_JOBS) break;
            }
        }
        for (String id : removable) {
            jobs.remove(id);
        }
    }

    private static JobRecord copyOf(JobRecord r) {
        JobRecord c = new JobRecord(r.taskId);
        c.owner = r.owner;
        c.state = r.state;
        c.reason = r.reason;
        c.phase = r.phase;
        c.engine = r.engine;
        c.filename = r.filename;
        c.mime = r.mime;
        c.uri = r.uri;
        c.displayPath = r.displayPath;
        c.bytes = r.bytes;
        c.total = r.total;
        c.percent = r.percent;
        c.diag = r.diag;
        c.interrupted = r.interrupted;
        c.createdAt = r.createdAt;
        c.updatedAt = r.updatedAt;
        return c;
    }

    private void loadFromDisk() {
        if (storeFile == null || !storeFile.exists()) return;
        try (FileInputStream fis = new FileInputStream(storeFile);
             ByteArrayOutputStream baos = new ByteArrayOutputStream()) {
            byte[] buf = new byte[8192];
            int n;
            while ((n = fis.read(buf)) != -1) {
                baos.write(buf, 0, n);
            }
            String raw = new String(baos.toByteArray(), StandardCharsets.UTF_8).trim();
            if (raw.isEmpty()) return;
            JSONArray arr = new JSONArray(raw);
            for (int i = 0; i < arr.length(); i++) {
                JSONObject obj = arr.optJSONObject(i);
                if (obj == null) continue;
                JobRecord r = JobRecord.fromJson(obj);
                if (!r.taskId.isEmpty()) {
                    jobs.put(r.taskId, r);
                }
            }
        } catch (Exception ignored) {}
    }

    private void persistToDisk() {
        if (storeFile == null) return;
        File parent = storeFile.getParentFile();
        if (parent != null && !parent.exists()) {
            parent.mkdirs();
        }
        JSONArray arr = new JSONArray();
        for (JobRecord r : jobs.values()) {
            arr.put(r.toJson());
        }
        byte[] bytes = arr.toString().getBytes(StandardCharsets.UTF_8);
        File tmp = new File(parent, storeFile.getName() + ".tmp");
        try {
            try (FileOutputStream fos = new FileOutputStream(tmp)) {
                fos.write(bytes);
                fos.getFD().sync();
            }
            if (storeFile.exists()) {
                storeFile.delete();
            }
            if (!tmp.renameTo(storeFile)) {
                try (FileOutputStream fos = new FileOutputStream(storeFile)) {
                    fos.write(bytes);
                }
            }
        } catch (Exception ignored) {
        } finally {
            if (tmp.exists()) {
                tmp.delete();
            }
        }
    }
}
