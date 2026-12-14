package com.vexzha.app;

import android.app.Service;
import android.content.Intent;
import android.os.IBinder;
import android.os.PowerManager;

public class DownloadForegroundService extends Service {
    private static final int NOTIF_ID = 4401;
    private PowerManager.WakeLock wakeLock;

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String title = intent != null && intent.hasExtra("title") ? intent.getStringExtra("title") : "Vexzha";
        String text = intent != null && intent.hasExtra("text") ? intent.getStringExtra("text") : "Downloading media...";
        int pct = intent != null ? intent.getIntExtra("progress", 0) : 0;

        startForeground(NOTIF_ID, VexzhaNotifications.buildProgress(this, title, text, pct));

        if (wakeLock == null) {
            PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
            if (pm != null) {
                wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "vexzha:download");
                wakeLock.acquire(10 * 60 * 1000L);
            }
        }
        return START_NOT_STICKY;
    }

    @Override
    public void onDestroy() {
        if (wakeLock != null && wakeLock.isHeld()) {
            wakeLock.release();
        }
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
