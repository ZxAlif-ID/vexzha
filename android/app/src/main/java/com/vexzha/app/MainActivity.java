package com.vexzha.app;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.webkit.CookieManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import androidx.annotation.NonNull;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsAnimationCompat;
import androidx.core.view.WindowInsetsCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;
import java.io.File;
import java.io.FileOutputStream;
import java.io.PrintWriter;
import java.io.StringWriter;
import java.nio.charset.StandardCharsets;
import java.util.List;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {
    public static volatile int safeTopDp = 0;
    public static volatile int safeBottomDp = 0;
    public static volatile int safeLeftDp = 0;
    public static volatile int safeRightDp = 0;
    public static volatile int kbHeightDp = 0;
    public static volatile boolean kbOpen = false;

    private String pendingDeepUrl = "";
    private long lastKbPushMs = 0L;
    private int lastPushedKbDp = -1;
    private boolean lastPushedKbOpen = false;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        installCrashCatcher();
        registerPlugin(VexzhaNativePlugin.class);
        registerPlugin(VexzhaMediaPlugin.class);
        registerPlugin(VexzhaEnginePlugin.class);
        super.onCreate(savedInstanceState);

        try {
            WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        } catch (Throwable ignored) {}
        configureWebView();
        try {
            attachWindowInsetsListener();
        } catch (Throwable ignored) {}

        try {
            VexzhaNotifications.ensureChannel(this);
            requestNotificationPermissionIfNeeded();
        } catch (Throwable ignored) {}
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
        } catch (Throwable ignored) {}

        getBridge().setWebViewClient(new BridgeWebViewClient(getBridge()) {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                if (VxImageProxy.isProxyRequest(request)) {
                    return VxImageProxy.intercept(MainActivity.this, request);
                }
                return super.shouldInterceptRequest(view, request);
            }
        });
    }

    private void attachWindowInsetsListener() {
        if (getWindow() == null) return;
        View decor = getWindow().getDecorView();
        if (decor == null) return;
        ViewCompat.setOnApplyWindowInsetsListener(decor, (v, windowInsets) -> {
            try {
                updateInsetsState(windowInsets, false);
            } catch (Throwable ignored) {}
            return ViewCompat.onApplyWindowInsets(v, windowInsets);
        });
        ViewCompat.setWindowInsetsAnimationCallback(
            decor,
            new WindowInsetsAnimationCompat.Callback(WindowInsetsAnimationCompat.Callback.DISPATCH_MODE_CONTINUE_ON_SUBTREE) {
                @NonNull
                @Override
                public WindowInsetsCompat onProgress(@NonNull WindowInsetsCompat insets, @NonNull List<WindowInsetsAnimationCompat> runningAnimations) {
                    try {
                        updateInsetsState(insets, false);
                    } catch (Throwable ignored) {}
                    return insets;
                }

                @Override
                public void onEnd(@NonNull WindowInsetsAnimationCompat animation) {
                    try {
                        WindowInsetsCompat rootInsets = ViewCompat.getRootWindowInsets(decor);
                        if (rootInsets != null) {
                            updateInsetsState(rootInsets, true);
                        }
                    } catch (Throwable ignored) {}
                }
            }
        );
        ViewCompat.requestApplyInsets(decor);
    }

    private void updateInsetsState(WindowInsetsCompat windowInsets, boolean forcePush) {
        Insets sys = windowInsets.getInsets(
            WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout()
        );
        Insets ime = windowInsets.getInsets(WindowInsetsCompat.Type.ime());
        float density = getResources().getDisplayMetrics().density;
        if (density <= 0f) density = 1f;

        safeTopDp = Math.round(sys.top / density);
        safeBottomDp = Math.round(sys.bottom / density);
        safeLeftDp = Math.round(sys.left / density);
        safeRightDp = Math.round(sys.right / density);

        int rawImePx = Math.max(0, ime.bottom - sys.bottom);
        int nextKbDp = Math.round(rawImePx / density);
        boolean nextKbOpen = windowInsets.isVisible(WindowInsetsCompat.Type.ime()) && nextKbDp > 48;
        if (!nextKbOpen) nextKbDp = 0;

        kbHeightDp = nextKbDp;
        kbOpen = nextKbOpen;

        long now = android.os.SystemClock.uptimeMillis();
        boolean stateFlipped = (nextKbOpen != lastPushedKbOpen);
        boolean deltaBig = Math.abs(nextKbDp - lastPushedKbDp) >= 4;
        if (forcePush || stateFlipped || (deltaBig && (now - lastKbPushMs >= 50L)) || (nextKbDp == 0 && lastPushedKbDp != 0)) {
            lastKbPushMs = now;
            lastPushedKbDp = nextKbDp;
            lastPushedKbOpen = nextKbOpen;
            injectSafeAreaInsets();
        }
    }

    private void injectSafeAreaInsets() {
        if (isFinishing() || isDestroyed() || getBridge() == null || getBridge().getWebView() == null) return;
        final WebView wv = getBridge().getWebView();
        final String js = "(function(){var r=document.documentElement;if(!r||!r.style)return;var s=r.style;"
            + "s.setProperty('--vx-safe-top','" + safeTopDp + "px');"
            + "s.setProperty('--vx-safe-bottom','" + safeBottomDp + "px');"
            + "s.setProperty('--safe-top','" + safeTopDp + "px');"
            + "s.setProperty('--safe-bottom','" + safeBottomDp + "px');"
            + "s.setProperty('--safe-left','" + safeLeftDp + "px');"
            + "s.setProperty('--safe-right','" + safeRightDp + "px');"
            + "s.setProperty('--kb-h','" + kbHeightDp + "px');"
            + "r.classList.toggle('kb-open'," + (kbOpen ? "true" : "false") + ");"
            + "})();";
        wv.post(() -> {
            if (isFinishing() || isDestroyed()) return;
            try {
                wv.evaluateJavascript(js, null);
            } catch (Throwable ignored) {}
        });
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
        if (hasFocus && !isFinishing() && !isDestroyed() && getBridge() != null && getBridge().getWebView() != null) {
            injectSafeAreaInsets();
            final WebView wv = getBridge().getWebView();
            wv.postDelayed(() -> {
                if (isFinishing() || isDestroyed()) return;
                try {
                    wv.evaluateJavascript(
                        "window.dispatchEvent(new CustomEvent('vexzhaWindowFocus'));", null
                    );
                } catch (Throwable ignored) {}
            }, 120);
        }
    }

    @Override
    public void onResume() {
        super.onResume();
        if (isFinishing() || isDestroyed()) return;
        injectSafeAreaInsets();
        if (getBridge() != null && getBridge().getWebView() != null) {
            WebView wv = getBridge().getWebView();
            wv.postDelayed(() -> {
                if (!isFinishing() && !isDestroyed()) injectSafeAreaInsets();
            }, 250);
            wv.postDelayed(() -> {
                if (!isFinishing() && !isDestroyed()) injectSafeAreaInsets();
            }, 900);
            if (!pendingDeepUrl.isEmpty()) {
                final String u = pendingDeepUrl;
                pendingDeepUrl = "";
                String js = "window.dispatchEvent(new CustomEvent('vexzhaSharedUrl',{detail:{url:" + JSONObject.quote(u) + "}}));";
                wv.post(() -> {
                    if (isFinishing() || isDestroyed()) return;
                    try {
                        wv.evaluateJavascript(js, null);
                    } catch (Throwable ignored) {}
                });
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
