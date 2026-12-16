package com.vexzha.app;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.webkit.CookieManager;
import android.webkit.WebSettings;
import android.webkit.WebView;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import com.getcapacitor.BridgeActivity;
import java.io.File;
import java.io.FileOutputStream;
import java.io.PrintWriter;
import java.io.StringWriter;
import java.nio.charset.StandardCharsets;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {
    public static volatile int safeTopDp = 0;
    public static volatile int safeBottomDp = 0;
    public static volatile int safeLeftDp = 0;
    public static volatile int safeRightDp = 0;

    private String pendingDeepUrl = "";

    @Override
    public void onCreate(Bundle savedInstanceState) {
        installCrashCatcher();
        registerPlugin(VexzhaNativePlugin.class);
        registerPlugin(VexzhaMediaPlugin.class);
        super.onCreate(savedInstanceState);

        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        configureWebView();
        attachWindowInsetsListener();

        VexzhaNotifications.ensureChannel(this);
        requestNotificationPermissionIfNeeded();
        captureDeepLink(getIntent());
    }

    private void requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                    != PackageManager.PERMISSION_GRANTED) {
                ActivityCompat.requestPermissions(this, new String[]{Manifest.permission.POST_NOTIFICATIONS}, 4409);
            }
        }
    }

    private void configureWebView() {
        if (getBridge() == null || getBridge().getWebView() == null) return;
        WebView webView = getBridge().getWebView();
        WebSettings ws = webView.getSettings();
        ws.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        ws.setDomStorageEnabled(true);
        ws.setAllowFileAccess(true);
        ws.setAllowContentAccess(true);
        ws.setLoadsImagesAutomatically(true);
        ws.setBlockNetworkImage(false);
        try {
            CookieManager cm = CookieManager.getInstance();
            cm.setAcceptCookie(true);
            cm.setAcceptThirdPartyCookies(webView, true);
        } catch (Exception ignored) {}
    }

    private void attachWindowInsetsListener() {
        android.view.View decor = getWindow().getDecorView();
        ViewCompat.setOnApplyWindowInsetsListener(decor, (v, windowInsets) -> {
            Insets sys = windowInsets.getInsets(
                WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout()
            );
            float density = getResources().getDisplayMetrics().density;
            if (density <= 0f) density = 1f;
            safeTopDp = Math.round(sys.top / density);
            safeBottomDp = Math.round(sys.bottom / density);
            safeLeftDp = Math.round(sys.left / density);
            safeRightDp = Math.round(sys.right / density);
            injectSafeAreaInsets();
            return ViewCompat.onApplyWindowInsets(v, windowInsets);
        });
        ViewCompat.requestApplyInsets(decor);
    }

    private void injectSafeAreaInsets() {
        if (getBridge() == null || getBridge().getWebView() == null) return;
        final WebView wv = getBridge().getWebView();
        final String js = "(function(){var s=document.documentElement&&document.documentElement.style;"
            + "if(!s)return;"
            + "s.setProperty('--safe-top','" + safeTopDp + "px');"
            + "s.setProperty('--safe-bottom','" + safeBottomDp + "px');"
            + "s.setProperty('--safe-left','" + safeLeftDp + "px');"
            + "s.setProperty('--safe-right','" + safeRightDp + "px');"
            + "})();";
        wv.post(() -> wv.evaluateJavascript(js, null));
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        captureDeepLink(intent);
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus && getBridge() != null && getBridge().getWebView() != null) {
            injectSafeAreaInsets();
            final WebView wv = getBridge().getWebView();
            wv.postDelayed(() -> wv.evaluateJavascript(
                "window.dispatchEvent(new CustomEvent('vexzhaWindowFocus'));", null
            ), 120);
        }
    }

    @Override
    public void onResume() {
        super.onResume();
        injectSafeAreaInsets();
        if (getBridge() != null && getBridge().getWebView() != null) {
            WebView wv = getBridge().getWebView();
            wv.postDelayed(this::injectSafeAreaInsets, 250);
            wv.postDelayed(this::injectSafeAreaInsets, 900);
            if (!pendingDeepUrl.isEmpty()) {
                final String u = pendingDeepUrl;
                pendingDeepUrl = "";
                String js = "window.dispatchEvent(new CustomEvent('vexzhaSharedUrl',{detail:{url:" + JSONObject.quote(u) + "}}));";
                wv.post(() -> wv.evaluateJavascript(js, null));
            }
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
