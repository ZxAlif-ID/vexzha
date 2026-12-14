package com.vexzha.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;
import android.os.Build;
import androidx.core.app.NotificationCompat;

public final class VexzhaNotifications {
    public static final String CHANNEL_ID = "vexzha_downloads";

    private VexzhaNotifications() {}

    public static void ensureChannel(Context ctx) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel ch = new NotificationChannel(
                CHANNEL_ID,
                "Vexzha Downloads",
                NotificationManager.IMPORTANCE_LOW
            );
            ch.setDescription("Background media downloads and offline exports");
            NotificationManager nm = ctx.getSystemService(NotificationManager.class);
            if (nm != null) nm.createNotificationChannel(ch);
        }
    }

    public static Notification buildProgress(Context ctx, String title, String text, int progress) {
        ensureChannel(ctx);
        return new NotificationCompat.Builder(ctx, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.stat_sys_download)
            .setContentTitle(title)
            .setContentText(text)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setProgress(100, Math.max(0, Math.min(100, progress)), progress <= 0)
            .build();
    }
}
