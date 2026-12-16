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

public final class VexzhaNotifications {
    public static final String CHANNEL_ID = "vexzha_downloads";
    public static final String CHANNEL_PROGRESS = "vexzha_downloads_progress";
    public static final String CHANNEL_COMPLETE = "vexzha_downloads_complete";

    private VexzhaNotifications() {}

    public static void ensureChannel(Context ctx) {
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

    private static PendingIntent openFilePendingIntent(Context ctx, int reqCode, Uri fileUri, String mime) {
        if (fileUri != null) {
            try {
                Intent view = new Intent(Intent.ACTION_VIEW);
                view.setDataAndType(fileUri, (mime != null && !mime.isEmpty()) ? mime : "*/*");
                view.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                return PendingIntent.getActivity(ctx, reqCode, view, pendingFlags());
            } catch (Exception ignored) {}
        }
        return openAppPendingIntent(ctx, reqCode);
    }

    public static Notification buildProgress(Context ctx, String title, String text, int progress) {
        ensureChannel(ctx);
        int pct = Math.max(0, Math.min(100, progress));
        return new NotificationCompat.Builder(ctx, CHANNEL_PROGRESS)
            .setSmallIcon(android.R.drawable.stat_sys_download)
            .setContentTitle(title)
            .setContentText(text)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setContentIntent(openAppPendingIntent(ctx, 4401))
            .setProgress(100, pct, pct <= 0)
            .build();
    }

    public static void showProgress(Context ctx, int notifId, String title, String detail, int percent) {
        try {
            NotificationManager nm = ctx.getSystemService(NotificationManager.class);
            if (nm == null) return;
            nm.notify(notifId, buildProgress(ctx, title, detail, percent));
        } catch (Exception ignored) {}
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

    public static void showFailed(Context ctx, int notifId, String filename, String reason) {
        try {
            ensureChannel(ctx);
            NotificationManager nm = ctx.getSystemService(NotificationManager.class);
            if (nm == null) return;
            String msg = (reason != null && !reason.isEmpty()) ? reason : "Download failed";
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
