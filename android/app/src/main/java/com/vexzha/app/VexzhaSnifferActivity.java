package com.vexzha.app;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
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
import android.widget.EditText;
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

    private static final String HOOK_JS = "(function(){"
        + "if(window.__vxSniffInstalled)return;window.__vxSniffInstalled=true;"
        + "function push(u){try{if(u&&typeof u==='string'&&u.indexOf('http')===0&&window.VexzhaSnifferHook){window.VexzhaSnifferHook.reportUrl(u);}}catch(e){}}"
        + "var oFetch=window.fetch;if(oFetch){window.fetch=function(res){push(typeof res==='string'?res:(res&&res.url));return oFetch.apply(this,arguments);};}"
        + "var oOpen=XMLHttpRequest&&XMLHttpRequest.prototype.open;if(oOpen){XMLHttpRequest.prototype.open=function(m,u){push(u);return oOpen.apply(this,arguments);};}"
        + "function scan(){var r=[];document.querySelectorAll('video,audio,source').forEach(function(e){"
        + "if(e.src&&e.src.indexOf('http')===0)r.push(e.src);"
        + "if(e.currentSrc&&e.currentSrc.indexOf('http')===0)r.push(e.currentSrc);"
        + "});if(window.performance&&performance.getEntriesByType){performance.getEntriesByType('resource').forEach(function(it){r.push(it.name);});}"
        + "if(window.VexzhaSnifferHook&&r.length)window.VexzhaSnifferHook.report(JSON.stringify(r));}"
        + "scan();setInterval(scan,1600);})();";

    private final Set<String> captured = new LinkedHashSet<>();
    private final Handler handler = new Handler(Looper.getMainLooper());
    private WebView webView;
    private EditText urlBar;
    private Button pickBtn;

    private final Runnable domScanTask = new Runnable() {
        @Override
        public void run() {
            if (webView != null) {
                webView.evaluateJavascript(HOOK_JS, null);
            }
            handler.postDelayed(this, 1800);
        }
    };

    private Button makePillButton(String text, int bgHex, int fgHex) {
        Button b = new Button(this);
        b.setText(text);
        b.setAllCaps(false);
        b.setTextColor(fgHex);
        b.setPadding(28, 12, 28, 12);
        GradientDrawable gd = new GradientDrawable();
        gd.setColor(bgHex);
        gd.setCornerRadius(999f);
        gd.setStroke(2, Color.parseColor("#2D2C29"));
        b.setBackground(gd);
        return b;
    }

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
        top.setPadding(20, 14, 20, 14);
        top.setGravity(Gravity.CENTER_VERTICAL);
        top.setBackgroundColor(Color.parseColor("#181816"));

        Button closeBtn = makePillButton("Close", Color.parseColor("#222220"), Color.parseColor("#F4F2EC"));
        closeBtn.setOnClickListener(v -> finish());

        urlBar = new EditText(this);
        urlBar.setSingleLine(true);
        urlBar.setTextColor(Color.parseColor("#F4F2EC"));
        urlBar.setHintTextColor(Color.parseColor("#7C7870"));
        urlBar.setHint("https://...");
        urlBar.setTextSize(13f);
        urlBar.setPadding(20, 10, 20, 10);
        GradientDrawable urlBg = new GradientDrawable();
        urlBg.setColor(Color.parseColor("#10100F"));
        urlBg.setCornerRadius(16f);
        urlBg.setStroke(2, Color.parseColor("#2D2C29"));
        urlBar.setBackground(urlBg);
        LinearLayout.LayoutParams urlLp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        urlLp.setMargins(12, 0, 12, 0);

        Button goBtn = makePillButton("Go", Color.parseColor("#222220"), Color.parseColor("#F4F2EC"));
        goBtn.setOnClickListener(v -> {
            String raw = urlBar.getText().toString().trim();
            if (!raw.isEmpty()) {
                if (!raw.startsWith("http://") && !raw.startsWith("https://")) raw = "https://" + raw;
                webView.loadUrl(raw);
            }
        });

        pickBtn = makePillButton("0 streams", Color.parseColor("#222220"), Color.parseColor("#A19D94"));
        pickBtn.setEnabled(false);
        LinearLayout.LayoutParams pickLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        pickLp.setMargins(10, 0, 0, 0);
        pickBtn.setOnClickListener(v -> showCapturedChooser());

        top.addView(closeBtn);
        top.addView(urlBar, urlLp);
        top.addView(goBtn);
        top.addView(pickBtn, pickLp);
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
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                super.onPageStarted(view, url, favicon);
                if (url != null) urlBar.setText(url);
                view.evaluateJavascript(HOOK_JS, null);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                if (url != null) urlBar.setText(url);
                view.evaluateJavascript(HOOK_JS, null);
            }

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
        String initial = target != null && !target.trim().isEmpty() ? target.trim() : "https://";
        urlBar.setText(initial);
        webView.loadUrl(initial);
        handler.postDelayed(domScanTask, 1200);
    }

    private void showCapturedChooser() {
        List<String> list = new ArrayList<>(captured);
        if (list.isEmpty()) return;
        if (list.size() == 1) {
            returnStreamUrl(list.get(0));
            return;
        }
        String[] labels = new String[list.size()];
        for (int i = 0; i < list.size(); i++) {
            String u = list.get(list.size() - 1 - i);
            labels[i] = u.length() > 86 ? u.substring(0, 86) + "..." : u;
        }
        new AlertDialog.Builder(this)
            .setTitle("Captured Streams (" + list.size() + ")")
            .setItems(labels, (dlg, idx) -> returnStreamUrl(list.get(list.size() - 1 - idx)))
            .setNegativeButton("Cancel", null)
            .show();
    }

    private void returnStreamUrl(String streamUrl) {
        Intent data = new Intent();
        data.putExtra("streamUrl", streamUrl);
        setResult(Activity.RESULT_OK, data);
        finish();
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
        if (url == null || url.isEmpty()) return false;
        String low = url.toLowerCase();
        if (low.contains(".ts?") || low.endsWith(".ts") || low.contains(".m4s") || low.endsWith(".vtt")) return false;
        return low.contains(".mp4")
            || low.contains(".m3u8")
            || low.contains(".mpd")
            || low.contains(".m4a")
            || low.contains(".webm")
            || low.contains(".mp3")
            || low.contains(".mov")
            || low.contains("mime_type=video")
            || low.contains("/video/tos/")
            || low.contains("videoplayback")
            || low.contains("video.twimg.com")
            || low.contains("bilivideo.")
            || (low.contains("fbcdn.net") && low.contains("video"))
            || (low.contains("cdninstagram.com") && low.contains("video"));
    }

    private void recordStream(String url) {
        if (url == null || isBlockedAd(url)) return;
        runOnUiThread(() -> {
            if (captured.add(url)) {
                pickBtn.setText("Streams (" + captured.size() + ")");
                pickBtn.setEnabled(true);
                GradientDrawable gd = new GradientDrawable();
                gd.setColor(Color.parseColor("#F4F2EC"));
                gd.setCornerRadius(999f);
                pickBtn.setBackground(gd);
                pickBtn.setTextColor(Color.parseColor("#111110"));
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
        public void reportUrl(String url) {
            if (looksLikeMediaStream(url)) recordStream(url);
        }

        @JavascriptInterface
        public void report(String jsonArray) {
            try {
                org.json.JSONArray arr = new org.json.JSONArray(jsonArray);
                for (int i = 0; i < arr.length(); i++) {
                    String u = arr.optString(i, "");
                    if (!u.isEmpty() && looksLikeMediaStream(u)) recordStream(u);
                }
            } catch (Exception ignored) {}
        }
    }
}
