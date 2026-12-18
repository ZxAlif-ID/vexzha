package com.vexzha.app;

import android.app.NotificationManager;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import androidx.core.app.ServiceCompat;
import androidx.core.content.ContextCompat;
import com.yausername.youtubedl_android.YoutubeDL;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

public class DownloadForegroundService extends Service {
    public static final String ACTION_START = "com.vexzha.app.action.DL_START";
    public static final String ACTION_STOP = "com.vexzha.app.action.DL_STOP";
    public static final String ACTION_CANCEL = "com.vexzha.app.action.DL_CANCEL";
    public static final int NOTIF_ID = VexzhaNotifications.PROGRESS_NOTIF_ID;

    private static final long NOTIFY_THROTTLE_MS = 600L;
    private static final long LOCK_TIMEOUT_MS = 10L * 60L * 1000L;
    private static final long LOCK_RENEW_INTERVAL_MS = 4L * 60L * 1000L;

    public interface TransferCanceller {
        void cancel(String reason);
    }

    public interface StateObserver {
        void onStateChanged(JSONObject statePayload);
    }

    private static final Set<String> ACTIVE_KEYS = ConcurrentHashMap.newKeySet();
    private static final ConcurrentHashMap<String, TransferCanceller> TRANSFERS = new ConcurrentHashMap<>();
    private static final Set<StateObserver> OBSERVERS = ConcurrentHashMap.newKeySet();
    private static final ExecutorService CANCEL_EXECUTOR = Executors.newSingleThreadExecutor();

    private static volatile boolean serviceRunning = false;
    private static volatile long lastNotifyMs = 0L;
    private static volatile String lastTitle = "Vexzha";
    private static volatile String lastDetail = "Downloading media...";
    private static volatile int lastProgress = 0;

    private PowerManager.WakeLock wakeLock;
    private WifiManager.WifiLock wifiLock;
    private long lastLockAcquireMs = 0L;
    private boolean foregroundStarted = false;

    private static String compositeKey(String owner, String taskId) {
        String o = (owner != null && !owner.trim().isEmpty()) ? owner.trim() : "native";
        String t = (taskId != null && !taskId.trim().isEmpty()) ? taskId.trim() : "default";
        return o + ":" + t;
    }

    public static void addStateObserver(StateObserver observer) {
        if (observer != null) OBSERVERS.add(observer);
    }

    public static void removeStateObserver(StateObserver observer) {
        if (observer != null) OBSERVERS.remove(observer);
    }

    public static void notifyObservers(JSONObject statePayload) {
        if (statePayload == null) return;
        for (StateObserver obs : OBSERVERS) {
            try {
                obs.onStateChanged(statePayload);
            } catch (Exception ignored) {}
        }
    }

    public static int getActiveCount() {
        return ACTIVE_KEYS.size();
    }

    public static boolean isTaskActive(String owner, String taskId) {
        return ACTIVE_KEYS.contains(compositeKey(owner, taskId));
    }

    public static void acquire(
        Context ctx,
        String owner,
        String taskId,
        String title,
        String detail,
        int progress,
        TransferCanceller canceller
    ) {
        if (ctx == null) return;
        Context app = ctx.getApplicationContext();
        String key = compositeKey(owner, taskId);
        ACTIVE_KEYS.add(key);
        if (canceller != null) {
            TRANSFERS.put(key, canceller);
        }

        lastTitle = (title != null && !title.isEmpty()) ? title : "Vexzha";
        lastDetail = (detail != null && !detail.isEmpty()) ? detail : "Downloading media...";
        lastProgress = Math.max(0, Math.min(100, progress));

        if (!serviceRunning) {
            try {
                Intent intent = new Intent(app, DownloadForegroundService.class);
                intent.setAction(ACTION_START);
                intent.putExtra("title", lastTitle);
                intent.putExtra("text", lastDetail);
                intent.putExtra("progress", lastProgress);
                ContextCompat.startForegroundService(app, intent);
            } catch (Exception ignored) {}
        } else {
            notifyProgressDirect(app, lastTitle, lastDetail, lastProgress, true);
        }
    }

    public static void updateProgress(
        Context ctx,
        String owner,
        String taskId,
        String title,
        String detail,
        int progress
    ) {
        if (ctx == null) return;
        String key = compositeKey(owner, taskId);
        if (!ACTIVE_KEYS.contains(key)) return;
        Context app = ctx.getApplicationContext();
        lastTitle = (title != null && !title.isEmpty()) ? title : lastTitle;
        lastDetail = (detail != null && !detail.isEmpty()) ? detail : lastDetail;
        lastProgress = Math.max(0, Math.min(100, progress));

        if (serviceRunning) {
            notifyProgressDirect(app, lastTitle, lastDetail, lastProgress, false);
        }
    }

    public static void release(Context ctx, String owner, String taskId) {
        if (ctx == null) return;
        String key = compositeKey(owner, taskId);
        ACTIVE_KEYS.remove(key);
        TRANSFERS.remove(key);
        Context app = ctx.getApplicationContext();

        int remaining = ACTIVE_KEYS.size();
        if (remaining <= 0) {
            if (serviceRunning) {
                try {
                    Intent intent = new Intent(app, DownloadForegroundService.class);
                    intent.setAction(ACTION_STOP);
                    app.startService(intent);
                } catch (Exception ignored) {
                    try {
                        app.stopService(new Intent(app, DownloadForegroundService.class));
                    } catch (Exception ignored2) {}
                }
            }
        } else if (serviceRunning) {
            notifyProgressDirect(app, "Vexzha Downloads", remaining + " active transfer(s)", lastProgress, true);
        }
    }

    public static void startOrUpdate(Context ctx, String title, String text, int progress) {
        acquire(ctx, "legacy", "default", title, text, progress, null);
    }

    public static void stop(Context ctx) {
        release(ctx, "legacy", "default");
    }

    private static void notifyProgressDirect(Context ctx, String title, String detail, int progress, boolean force) {
        long now = System.currentTimeMillis();
        if (!force && (now - lastNotifyMs) < NOTIFY_THROTTLE_MS) {
            return;
        }
        lastNotifyMs = now;
        try {
            NotificationManager nm = ctx.getSystemService(NotificationManager.class);
            if (nm != null) {
                nm.notify(NOTIF_ID, VexzhaNotifications.buildProgress(ctx, title, detail, progress, Math.max(1, ACTIVE_KEYS.size())));
            }
        } catch (Exception ignored) {}
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent != null ? intent.getAction() : ACTION_START;

        if (ACTION_CANCEL.equals(action)) {
            stopForegroundCompat();
            stopSelfResult(startId);
            cancelAllActiveTransfers(JobRegistry.REASON_NOTIF_CANCEL);
            return START_NOT_STICKY;
        }

        if (ACTION_STOP.equals(action)) {
            if (ACTIVE_KEYS.isEmpty()) {
                stopForegroundCompat();
                stopSelfResult(startId);
            }
            return START_NOT_STICKY;
        }

        String title = intent != null && intent.hasExtra("title") ? intent.getStringExtra("title") : lastTitle;
        String text = intent != null && intent.hasExtra("text") ? intent.getStringExtra("text") : lastDetail;
        int pct = intent != null ? intent.getIntExtra("progress", lastProgress) : lastProgress;

        int fgsType = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
            ? ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
            : 0;
        ServiceCompat.startForeground(
            this,
            NOTIF_ID,
            VexzhaNotifications.buildProgress(this, title, text, pct, Math.max(1, ACTIVE_KEYS.size())),
            fgsType
        );
        foregroundStarted = true;
        serviceRunning = true;
        lastNotifyMs = System.currentTimeMillis();

        if (ACTIVE_KEYS.isEmpty()) {
            stopForegroundCompat();
            stopSelfResult(startId);
            return START_NOT_STICKY;
        }

        ensureLocksHeld();
        return START_NOT_STICKY;
    }

    @Override
    public void onTimeout(int startId, int fgsType) {
        stopForegroundCompat();
        stopSelfResult(startId);
        cancelAllActiveTransfers(JobRegistry.REASON_INTERRUPTED);
    }

    private void cancelAllActiveTransfers(String reason) {
        final Context app = getApplicationContext();
        final List<Map.Entry<String, TransferCanceller>> snapshot = new ArrayList<>(TRANSFERS.entrySet());
        ACTIVE_KEYS.clear();
        TRANSFERS.clear();

        CANCEL_EXECUTOR.execute(() -> {
            for (Map.Entry<String, TransferCanceller> entry : snapshot) {
                try {
                    entry.getValue().cancel(reason);
                } catch (Throwable ignored) {}
            }

            try {
                FfmpegRunner.cancelAll();
            } catch (Throwable ignored) {}

            // Kill any yt-dlp / aria2c / ffmpeg child processes belonging to this app UID
            try {
                killChildEngineProcesses();
            } catch (Throwable ignored) {}

            // Sweep .part / .aria2 / .ytdl / staging artifacts
            try {
                Publisher.deleteRecursively(new File(app.getCacheDir(), "vx_stage"));
                Publisher.deleteRecursively(new File(app.getCacheDir(), "ytdlp_stage"));
            } catch (Throwable ignored) {}

            // Transition any remaining active jobs in JobRegistry and emit downloadState
            try {
                List<JobRegistry.JobRecord> canceled = JobRegistry.getInstance(app).cancelAllActive(reason);
                for (JobRegistry.JobRecord rec : canceled) {
                    notifyObservers(JobRegistry.buildStatePayload(rec));
                }
            } catch (Throwable ignored) {}
        });
    }

    public static void killTaskProcessTree(String taskId) {
        if (taskId != null && !taskId.trim().isEmpty()) {
            try {
                YoutubeDL.getInstance().destroyProcessById(taskId);
            } catch (Throwable ignored) {}
            try {
                FfmpegRunner.cancel(taskId);
            } catch (Throwable ignored) {}
        }
        try {
            killMatchingProcesses(taskId);
        } catch (Throwable ignored) {}
    }

    private static void killChildEngineProcesses() {
        killMatchingProcesses(null);
    }

    private static void killMatchingProcesses(String taskIdFilter) {
        int myPid = android.os.Process.myPid();
        File procDir = new File("/proc");
        File[] entries = procDir.listFiles();
        if (entries == null) return;

        for (File entry : entries) {
            if (!entry.isDirectory()) continue;
            int pid;
            try {
                pid = Integer.parseInt(entry.getName());
            } catch (NumberFormatException e) {
                continue;
            }
            if (pid <= 1 || pid == myPid) continue;

            File cmdFile = new File(entry, "cmdline");
            if (!cmdFile.canRead()) continue;
            String cmd = readProcCmdline(cmdFile);
            if (cmd.isEmpty()) continue;

            String low = cmd.toLowerCase(Locale.US);
            boolean isEngineChild = low.contains("youtubedl-android")
                || low.contains("libaria2c")
                || low.contains("aria2c")
                || low.contains("libffmpeg")
                || low.contains("yt-dlp")
                || low.contains("libpython");

            if (!isEngineChild) continue;
            if (taskIdFilter != null && !taskIdFilter.isEmpty()) {
                String safeFilter = Sanitizer.sanitizeFilename(taskIdFilter, taskIdFilter).toLowerCase(Locale.US);
                if (!low.contains(safeFilter) && !low.contains(taskIdFilter.toLowerCase(Locale.US))) {
                    continue;
                }
            }
            try {
                android.os.Process.sendSignal(pid, 9);
            } catch (Exception ignored) {}
        }
    }

    private static String readProcCmdline(File cmdFile) {
        try (FileInputStream fis = new FileInputStream(cmdFile);
             ByteArrayOutputStream baos = new ByteArrayOutputStream()) {
            byte[] buf = new byte[512];
            int n;
            while ((n = fis.read(buf)) != -1) {
                baos.write(buf, 0, n);
            }
            byte[] raw = baos.toByteArray();
            for (int i = 0; i < raw.length; i++) {
                if (raw[i] == 0) raw[i] = ' ';
            }
            return new String(raw, StandardCharsets.UTF_8).trim();
        } catch (Exception e) {
            return "";
        }
    }

    private void ensureLocksHeld() {
        long now = System.currentTimeMillis();
        if (wakeLock == null || !wakeLock.isHeld() || (now - lastLockAcquireMs) >= LOCK_RENEW_INTERVAL_MS) {
            try {
                if (wakeLock == null) {
                    PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
                    if (pm != null) {
                        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "vexzha:download");
                        wakeLock.setReferenceCounted(false);
                    }
                }
                if (wakeLock != null) {
                    wakeLock.acquire(LOCK_TIMEOUT_MS);
                    lastLockAcquireMs = now;
                }
            } catch (Exception ignored) {}
        }

        if (wifiLock == null || !wifiLock.isHeld()) {
            try {
                if (wifiLock == null) {
                    WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
                    if (wm != null) {
                        int mode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                            ? WifiManager.WIFI_MODE_FULL_LOW_LATENCY
                            : WifiManager.WIFI_MODE_FULL_HIGH_PERF;
                        wifiLock = wm.createWifiLock(mode, "vexzha:wifi");
                        wifiLock.setReferenceCounted(false);
                    }
                }
                if (wifiLock != null && !wifiLock.isHeld()) {
                    wifiLock.acquire();
                }
            } catch (Exception ignored) {}
        }
    }

    private void stopForegroundCompat() {
        serviceRunning = false;
        if (foregroundStarted) {
            try {
                stopForeground(STOP_FOREGROUND_REMOVE);
            } catch (Exception ignored) {}
            foregroundStarted = false;
        }
        if (wakeLock != null) {
            try {
                if (wakeLock.isHeld()) wakeLock.release();
            } catch (Exception ignored) {}
            wakeLock = null;
        }
        if (wifiLock != null) {
            try {
                if (wifiLock.isHeld()) wifiLock.release();
            } catch (Exception ignored) {}
            wifiLock = null;
        }
    }

    @Override
    public void onDestroy() {
        stopForegroundCompat();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
