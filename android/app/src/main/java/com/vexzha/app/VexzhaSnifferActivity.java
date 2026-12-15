package com.vexzha.app;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

public class VexzhaSnifferActivity extends AppCompatActivity {
    private static final String[] BLOCKED_HOSTS = {
        "doubleclick.net", "googlesyndication.com", "googletagmanager.com",
        "adservice.google.com", "analytics.tiktok.com", "popads.net", "exoclick.com"
    };

    private final Set<String> captured = new LinkedHashSet<>();
    private final Handler handler = new Handler(Looper.getMainLooper());
    private WebView webView;
    private TextView countBadge;
    private Button saveLatestBtn;

    private final Runnable domScanTask = new Runnable() {
        @Override
        public void run() {
            if (webView != null) {
                String js = "(function(){var r=[];document.querySelectorAll('video,audio,source').forEach(function(e){if(e.src&&e.src.indexOf('http')===0)r.push(e.src);if(e.currentSrc&&e.currentSrc.indexOf('http')===0)r.push(e.currentSrc);});if(window.performance&&performance.getEntriesByType){performance.getEntriesByType('resource').forEach(function(it){if(/\\.(mp4|m3u8|mpd|m4a)(\\?|$)/i.test(it.name))r.push(it.name);});}if(window.VexzhaSnifferHook)window.VexzhaSnifferHook.report(JSON.stringify(r));})();";
                webView.evaluateJavascript(js, null);
            }
            handler.postDelayed(this, 1600);
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Color.parseColor("#10100F"));

        ViewCompat.setOnApplyWindowInsetsListener(root, (v, windowInsets) -> {
            Insets sys = windowInsets.getInsets(
                WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout()
            );
            v.setPadding(sys.left, sys.top, sys.right, sys.bottom);
            return windowInsets;
        });

        LinearLayout top = new LinearLayout(this);
        top.setOrientation(LinearLayout.HORIZONTAL);
        top.setPadding(24, 20, 24, 16);
        top.setGravity(Gravity.CENTER_VERTICAL);

        Button closeBtn = new Button(this);
        closeBtn.setText("Close");
        closeBtn.setOnClickListener(v -> finish());

        countBadge = new TextView(this);
        countBadge.setText("0 streams");
        countBadge.setTextColor(Color.parseColor("#F4F2EC"));
        countBadge.setPadding(24, 0, 24, 0);

        saveLatestBtn = new Button(this);
        saveLatestBtn.setText("Pick Latest");
        saveLatestBtn.setEnabled(false);
        saveLatestBtn.setOnClickListener(v -> {
            List<String> list = new ArrayList<>(captured);
            if (!list.isEmpty()) {
                Intent data = new Intent();
                data.putExtra("streamUrl", list.get(list.size() - 1));
                setResult(Activity.RESULT_OK, data);
                finish();
            }
        });

        top.addView(closeBtn);
        top.addView(countBadge);
        top.addView(saveLatestBtn);
        root.addView(top, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        webView = new WebView(this);
        WebSettings ws = webView.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        ws.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        ws.setMediaPlaybackRequiresUserGesture(false);
        try {
            CookieManager.getInstance().setAcceptCookie(true);
            CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true);
        } catch (Exception ignored) {}

        webView.addJavascriptInterface(new SnifferJsBridge(), "VexzhaSnifferHook");
        webView.setWebChromeClient(new WebChromeClient());
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                String scheme = u.getScheme() != null ? u.getScheme().toLowerCase() : "";
                if (!"http".equals(scheme) && !"https".equals(scheme)) {
                    return true;
                }
                return false;
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                if (u == null) return super.shouldInterceptRequest(view, req);
                String url = u.toString();
                if (isBlockedAd(url)) {
                    return new WebResourceResponse("text/plain", "utf-8", null);
                }
                if (looksLikeMediaStream(url)) {
                    recordStream(url);
                }
                return super.shouldInterceptRequest(view, req);
            }
        });

        root.addView(webView, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        setContentView(root);
        ViewCompat.requestApplyInsets(root);

        String target = getIntent() != null ? getIntent().getStringExtra("url") : "https://";
        webView.loadUrl(target != null && !target.trim().isEmpty() ? target.trim() : "https://");
        handler.postDelayed(domScanTask, 1500);
    }

    private boolean isBlockedAd(String url) {
        try {
            String host = Uri.parse(url).getHost();
            if (host == null) return false;
            String h = host.toLowerCase();
            for (String b : BLOCKED_HOSTS) {
                if (h.equals(b) || h.endsWith("." + b)) return true;
            }
        } catch (Exception ignored) {}
        return false;
    }

    private boolean looksLikeMediaStream(String url) {
        String low = url.toLowerCase();
        if (low.contains(".ts?") || low.endsWith(".ts") || low.contains(".m4s")) return false;
        return low.contains(".mp4") || low.contains(".m3u8") || low.contains(".mpd") || low.contains(".m4a") || low.contains(".webm");
    }

    private void recordStream(String url) {
        runOnUiThread(() -> {
            if (captured.add(url)) {
                countBadge.setText(captured.size() + " stream(s)");
                saveLatestBtn.setEnabled(true);
            }
        });
    }

    @Override
    protected void onDestroy() {
        handler.removeCallbacks(domScanTask);
        if (webView != null) webView.destroy();
        super.onDestroy();
    }

    private final class SnifferJsBridge {
        @JavascriptInterface
        public void report(String jsonArray) {
            try {
                org.json.JSONArray arr = new org.json.JSONArray(jsonArray);
                for (int i = 0; i < arr.length(); i++) {
                    String u = arr.optString(i, "");
                    if (!u.isEmpty() && !isBlockedAd(u)) recordStream(u);
                }
            } catch (Exception ignored) {}
        }
    }
}
