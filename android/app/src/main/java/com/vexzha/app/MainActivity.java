package com.vexzha.app;

import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import com.getcapacitor.BridgeActivity;
import java.io.File;
import java.io.FileOutputStream;
import java.io.PrintWriter;
import java.io.StringWriter;
import java.nio.charset.StandardCharsets;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {
    private String pendingDeepUrl = "";

    @Override
    public void onCreate(Bundle savedInstanceState) {
        installCrashCatcher();
        registerPlugin(VexzhaNativePlugin.class);
        registerPlugin(VexzhaMediaPlugin.class);
        super.onCreate(savedInstanceState);
        VexzhaNotifications.ensureChannel(this);
        captureDeepLink(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        captureDeepLink(intent);
    }

    @Override
    public void onResume() {
        super.onResume();
        if (!pendingDeepUrl.isEmpty() && getBridge() != null && getBridge().getWebView() != null) {
            final String u = pendingDeepUrl;
            pendingDeepUrl = "";
            String js = "window.dispatchEvent(new CustomEvent('vexzhaSharedUrl',{detail:{url:" + JSONObject.quote(u) + "}}));";
            getBridge().getWebView().post(() -> getBridge().getWebView().evaluateJavascript(js, null));
        }
    }

    private void captureDeepLink(Intent intent) {
        if (intent == null) return;
        Uri data = intent.getData();
        if (data != null && "vexzha".equalsIgnoreCase(data.getScheme())) {
            String target = data.getQueryParameter("url");
            if (target != null && !target.trim().isEmpty()) {
                pendingDeepUrl = target.trim();
            }
        }
    }

    private void installCrashCatcher() {
        final Thread.UncaughtExceptionHandler prev = Thread.getDefaultUncaughtExceptionHandler();
        Thread.setDefaultUncaughtExceptionHandler((t, e) -> {
            try {
                File dir = new File(getFilesDir(), "logs");
                if (!dir.exists()) dir.mkdirs();
                File out = new File(dir, "last_crash.txt");
                StringWriter sw = new StringWriter();
                e.printStackTrace(new PrintWriter(sw));
                String report = "Time: " + System.currentTimeMillis() +
                    "\nThread: " + t.getName() +
                    "\nSDK: " + Build.VERSION.SDK_INT +
                    "\nModel: " + Build.MODEL +
                    "\n\n" + sw;
                try (FileOutputStream fos = new FileOutputStream(out)) {
                    fos.write(report.getBytes(StandardCharsets.UTF_8));
                }
            } catch (Exception ignored) {}
            if (prev != null) prev.uncaughtException(t, e);
        });
    }
}
