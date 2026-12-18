package com.vexzha.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import androidx.core.app.NotificationCompat;
import androidx.core.content.FileProvider;
import java.io.File;

public final class VexzhaNotifications {
    public static final String CHANNEL_ID = "vexzha_downloads";
    public static final String CHANNEL_PROGRESS = "vexzha_downloads_progress";
    public static final String CHANNEL_COMPLETE = "vexzha_downloads_complete";
    public static final int PROGRESS_NOTIF_ID = 4401;

    private VexzhaNotifications() {}

    public static void ensureChannel(Context ctx) {
        if (ctx == null) return;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager nm = ctx.getSystemService(NotificationManager.class);
            if (nm == null) return;

            NotificationChannel legacy = new NotificationChannel(
                CHANNEL_ID,
                "Vexzha Downloads",
                NotificationManager.IMPORTANCE_LOW
            );
            legacy.setDescription("Background media downloads and offline exports");
            nm.createNotificationChannel(legacy);

            NotificationChannel progressCh = new NotificationChannel(
                CHANNEL_PROGRESS,
                "Active Downloads",
                NotificationManager.IMPORTANCE_LOW
            );
            progressCh.setDescription("Live download progress indicator");
            progressCh.setShowBadge(false);
            nm.createNotificationChannel(progressCh);

            NotificationChannel completeCh = new NotificationChannel(
                CHANNEL_COMPLETE,
                "Completed & Failed Downloads",
                NotificationManager.IMPORTANCE_DEFAULT
            );
            completeCh.setDescription("Alerts when downloads or offline tools finish saving");
            nm.createNotificationChannel(completeCh);
        }
    }

    public static int notifIdForTask(String taskId) {
        String key = (taskId != null && !taskId.isEmpty()) ? taskId : "vx_default";
        return 6000 + Math.abs(key.hashCode() % 100000);
    }

    private static int pendingFlags() {
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        return flags;
    }

    private static PendingIntent openAppPendingIntent(Context ctx, int reqCode) {
        Intent launch = new Intent(ctx, MainActivity.class);
        launch.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        return PendingIntent.getActivity(ctx, reqCode, launch, pendingFlags());
    }

    private static PendingIntent cancelAllPendingIntent(Context ctx) {
        Intent cancelIntent = new Intent(ctx.getApplicationContext(), DownloadForegroundService.class);
        cancelIntent.setAction(DownloadForegroundService.ACTION_CANCEL);
        return PendingIntent.getService(ctx.getApplicationContext(), 4402, cancelIntent, pendingFlags());
    }

    private static PendingIntent openFilePendingIntent(Context ctx, int reqCode, Uri fileUri, String mime) {
        if (fileUri != null) {
            try {
                Uri shareUri = fileUri;
                if ("file".equalsIgnoreCase(fileUri.getScheme())) {
                    String path = fileUri.getPath();
                    if (path == null || path.isEmpty()) {
                        return openAppPendingIntent(ctx, reqCode);
                    }
                    shareUri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", new File(path));
                }
                Intent view = new Intent(Intent.ACTION_VIEW);
                view.setDataAndType(shareUri, (mime != null && !mime.isEmpty()) ? mime : "*/*");
                view.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                return PendingIntent.getActivity(ctx, reqCode, view, pendingFlags());
            } catch (Exception ignored) {}
        }
        return openAppPendingIntent(ctx, reqCode);
    }

    public static Notification buildProgress(Context ctx, String title, String text, int progress, int activeCount) {
        ensureChannel(ctx);
        int pct = Math.max(0, Math.min(100, progress));
        String displayTitle = (title != null && !title.isEmpty()) ? title : "Vexzha";
        if (activeCount > 1 && !displayTitle.contains("active")) {
            displayTitle = displayTitle + " (" + activeCount + " active)";
        }
        return new NotificationCompat.Builder(ctx, CHANNEL_PROGRESS)
            .setSmallIcon(android.R.drawable.stat_sys_download)
            .setContentTitle(displayTitle)
            .setContentText(text != null ? text : "Downloading media...")
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setContentIntent(openAppPendingIntent(ctx, PROGRESS_NOTIF_ID))
            .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Cancel", cancelAllPendingIntent(ctx))
            .setProgress(100, pct, pct <= 0)
            .build();
    }

    public static Notification buildProgress(Context ctx, String title, String text, int progress) {
        return buildProgress(ctx, title, text, progress, 1);
    }

    public static void showComplete(Context ctx, String taskId, String filename, String displayPath, Uri fileUri, String mime) {
        showComplete(ctx, notifIdForTask(taskId), filename, displayPath, fileUri, mime);
    }

    public static void showComplete(Context ctx, int notifId, String filename, String displayPath, Uri fileUri, String mime) {
        try {
            ensureChannel(ctx);
            NotificationManager nm = ctx.getSystemService(NotificationManager.class);
            if (nm == null) return;
            String body = "Saved to " + (displayPath != null && !displayPath.isEmpty() ? displayPath : filename);
            NotificationCompat.Builder b = new NotificationCompat.Builder(ctx, CHANNEL_COMPLETE)
                .setSmallIcon(android.R.drawable.stat_sys_download_done)
                .setContentTitle("Saved " + filename)
                .setContentText(body)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
                .setAutoCancel(true)
                .setPriority(NotificationCompat.PRIORITY_DEFAULT)
                .setContentIntent(openFilePendingIntent(ctx, notifId + 10000, fileUri, mime));
            nm.notify(notifId, b.build());
        } catch (Exception ignored) {}
    }

    public static void showFailed(Context ctx, String taskId, String filename, String reason) {
        showFailed(ctx, notifIdForTask(taskId), filename, reason);
    }

    public static void showFailed(Context ctx, int notifId, String filename, String reason) {
        try {
            ensureChannel(ctx);
            NotificationManager nm = ctx.getSystemService(NotificationManager.class);
            if (nm == null) return;
            String msg = Sanitizer.redactDiagnostic((reason != null && !reason.isEmpty()) ? reason : "Download failed");
            NotificationCompat.Builder b = new NotificationCompat.Builder(ctx, CHANNEL_COMPLETE)
                .setSmallIcon(android.R.drawable.stat_notify_error)
                .setContentTitle("Failed: " + filename)
                .setContentText(msg)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(msg))
                .setAutoCancel(true)
                .setPriority(NotificationCompat.PRIORITY_DEFAULT)
                .setContentIntent(openAppPendingIntent(ctx, notifId + 20000));
            nm.notify(notifId, b.build());
        } catch (Exception ignored) {}
    }

    public static void cancel(Context ctx, int notifId) {
        try {
            NotificationManager nm = ctx.getSystemService(NotificationManager.class);
            if (nm != null) nm.cancel(notifId);
        } catch (Exception ignored) {}
    }
}
