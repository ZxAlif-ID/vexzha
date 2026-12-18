package com.vexzha.app;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Bundle;
import android.text.TextUtils;
import android.view.Gravity;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;

public class VexzhaCookieActivity extends AppCompatActivity {
    public static final String PREFS_NAME = "vexzha_cookies";
    public static final String META_PREFS_NAME = "vexzha_cookies_meta";

    private WebView webView;
    private TextView domainLabel;
    private String targetDomain = "";
    private String currentUrl = "https://";

    public static String normalizeDomain(String raw) {
        if (raw == null) return "";
        String clean = raw.trim().toLowerCase(Locale.US);
        if (clean.isEmpty()) return "";
        if (clean.startsWith("http://") || clean.startsWith("https://")) {
            try {
                String h = Uri.parse(clean).getHost();
                clean = h != null ? h.toLowerCase(Locale.US) : "";
            } catch (Exception ignored) {}
        }
        if (clean.startsWith("www.")) {
            clean = clean.substring(4);
        }
        int colon = clean.indexOf(':');
        if (colon > 0) clean = clean.substring(0, colon);
        return clean;
    }

    public static int countCookies(String cookieHeader) {
        if (cookieHeader == null || cookieHeader.trim().isEmpty()) return 0;
        int n = 0;
        for (String part : cookieHeader.split(";")) {
            if (part.trim().contains("=")) n++;
        }
        return n;
    }

    public static String mergeCookieHeaders(String existing, String fresh) {
        Map<String, String> map = new LinkedHashMap<>();
        String[] sources = new String[]{existing, fresh};
        for (String src : sources) {
            if (src == null || src.trim().isEmpty()) continue;
            for (String part : src.split(";")) {
                String trimmed = part.trim();
                int eq = trimmed.indexOf('=');
                if (eq > 0) {
                    String k = trimmed.substring(0, eq).trim();
                    String v = trimmed.substring(eq + 1).trim();
                    if (!k.isEmpty()) map.put(k, v);
                }
            }
        }
        if (map.isEmpty()) return "";
        StringBuilder sb = new StringBuilder();
        for (Map.Entry<String, String> e : map.entrySet()) {
            if (sb.length() > 0) sb.append("; ");
            sb.append(e.getKey()).append('=').append(e.getValue());
        }
        return sb.toString();
    }

    public static int persistCookiesForDomain(Context ctx, String domain, String cookieHeader) {
        String norm = normalizeDomain(domain);
        if (norm.isEmpty()) return 0;
        String clean = cookieHeader != null ? cookieHeader.trim() : "";
        int count = countCookies(clean);
        SharedPreferences prefs = ctx.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        SharedPreferences meta = ctx.getApplicationContext().getSharedPreferences(META_PREFS_NAME, Context.MODE_PRIVATE);
        if (count == 0) {
            prefs.edit().remove(norm).apply();
            meta.edit().remove(norm).apply();
            return 0;
        }
        prefs.edit().putString(norm, clean).apply();
        meta.edit().putLong(norm, System.currentTimeMillis()).apply();
        return count;
    }

    private Button makeBarButton(String text, int bgHex, int fgHex) {
        Button b = new Button(this);
        b.setText(text);
        b.setAllCaps(false);
        b.setTextSize(13f);
        b.setTextColor(fgHex);
        b.setPadding(24, 10, 24, 10);
        b.setMinHeight(0);
        b.setMinimumHeight(0);
        GradientDrawable gd = new GradientDrawable();
        gd.setColor(bgHex);
        gd.setCornerRadius(16f);
        gd.setStroke(2, Color.parseColor("#2D2C29"));
        b.setBackground(gd);
        return b;
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        String rawDomain = getIntent() != null ? getIntent().getStringExtra("domain") : "";
        String rawUrl = getIntent() != null ? getIntent().getStringExtra("url") : "";

        if ((rawUrl == null || rawUrl.trim().isEmpty()) && rawDomain != null && !rawDomain.trim().isEmpty()) {
            String d = normalizeDomain(rawDomain);
            rawUrl = d.isEmpty() ? "https://" : "https://" + d;
        }
        if (rawUrl == null || rawUrl.trim().isEmpty()) {
            rawUrl = "https://";
        }
        if (!rawUrl.startsWith("http://") && !rawUrl.startsWith("https://")) {
            rawUrl = "https://" + rawUrl;
        }
        currentUrl = rawUrl;
        targetDomain = normalizeDomain(rawDomain != null && !rawDomain.trim().isEmpty() ? rawDomain : currentUrl);

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Color.parseColor("#141412"));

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
        top.setBackgroundColor(Color.parseColor("#1D1C19"));

        Button closeBtn = makeBarButton("Close", Color.parseColor("#262521"), Color.parseColor("#F4F2EC"));
        closeBtn.setOnClickListener(v -> {
            setResult(Activity.RESULT_CANCELED);
            finish();
        });

        domainLabel = new TextView(this);
        domainLabel.setText(targetDomain.isEmpty() ? "Sign In" : targetDomain);
        domainLabel.setTextColor(Color.parseColor("#F4F2EC"));
        domainLabel.setTextSize(13f);
        domainLabel.setSingleLine(true);
        domainLabel.setEllipsize(TextUtils.TruncateAt.END);
        LinearLayout.LayoutParams lblLp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        lblLp.setMargins(16, 0, 16, 0);

        Button clearBtn = makeBarButton("Clear", Color.parseColor("#262521"), Color.parseColor("#E0B5A8"));
        LinearLayout.LayoutParams clearLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        clearLp.setMargins(0, 0, 10, 0);
        clearBtn.setOnClickListener(v -> clearDomainCookies());

        Button saveBtn = makeBarButton("Save Cookies", Color.parseColor("#FAF8F3"), Color.parseColor("#171614"));
        saveBtn.setOnClickListener(v -> saveAndFinish());

        top.addView(closeBtn);
        top.addView(domainLabel, lblLp);
        top.addView(clearBtn, clearLp);
        top.addView(saveBtn);
        root.addView(top, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        webView = new WebView(this);
        WebSettings ws = webView.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        ws.setDatabaseEnabled(true);
        ws.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        ws.setUseWideViewPort(true);
        ws.setLoadWithOverviewMode(true);
        ws.setUserAgentString(VxImageProxy.MOBILE_UA);

        try {
            CookieManager cm = CookieManager.getInstance();
            cm.setAcceptCookie(true);
            cm.setAcceptThirdPartyCookies(webView, true);
        } catch (Throwable ignored) {}

        webView.setWebChromeClient(new WebChromeClient());
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                if (isFinishing() || isDestroyed() || req == null) return true;
                Uri u = req.getUrl();
                String scheme = u != null && u.getScheme() != null ? u.getScheme().toLowerCase(Locale.US) : "";
                return !"http".equals(scheme) && !"https".equals(scheme);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                if (isFinishing() || isDestroyed()) return;
                if (url != null && !url.isEmpty()) {
                    currentUrl = url;
                    String host = normalizeDomain(url);
                    if (!host.isEmpty()) {
                        if (targetDomain.isEmpty()) targetDomain = host;
                        if (domainLabel != null) domainLabel.setText(host);
                    }
                }
            }
        });

        root.addView(webView, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        setContentView(root);
        ViewCompat.requestApplyInsets(root);

        webView.loadUrl(currentUrl);
    }

    private void clearDomainCookies() {
        if (isFinishing() || isDestroyed()) return;
        String activeDomain = !targetDomain.isEmpty() ? targetDomain : normalizeDomain(currentUrl);
        if (!activeDomain.isEmpty()) {
            getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).edit().remove(activeDomain).apply();
            getSharedPreferences(META_PREFS_NAME, Context.MODE_PRIVATE).edit().remove(activeDomain).apply();
        }
        try {
            CookieManager cm = CookieManager.getInstance();
            cm.removeAllCookies(null);
            cm.flush();
        } catch (Throwable ignored) {}
        Toast.makeText(this, "Cleared cookies for " + (activeDomain.isEmpty() ? "session" : activeDomain), Toast.LENGTH_SHORT).show();
        if (webView != null) webView.reload();
    }

    private void saveAndFinish() {
        if (isFinishing() || isDestroyed()) return;
        String urlNow = webView != null && webView.getUrl() != null ? webView.getUrl() : currentUrl;
        String hostNow = normalizeDomain(urlNow);
        String finalDomain = !targetDomain.isEmpty() ? targetDomain : hostNow;

        String merged = "";
        try {
            CookieManager cm = CookieManager.getInstance();
            cm.flush();
            if (urlNow != null && !urlNow.isEmpty()) {
                merged = mergeCookieHeaders(merged, cm.getCookie(urlNow));
            }
            if (!finalDomain.isEmpty()) {
                merged = mergeCookieHeaders(merged, cm.getCookie("https://" + finalDomain));
                merged = mergeCookieHeaders(merged, cm.getCookie("https://www." + finalDomain));
            }
        } catch (Throwable ignored) {}

        int count = persistCookiesForDomain(this, finalDomain, merged);
        if (!hostNow.isEmpty() && !hostNow.equals(finalDomain)) {
            persistCookiesForDomain(this, hostNow, merged);
        }

        Intent res = new Intent();
        res.putExtra("ok", true);
        res.putExtra("domain", finalDomain);
        res.putExtra("cookies", merged);
        res.putExtra("cookieCount", count);
        res.putExtra("hasCookies", count > 0);
        setResult(Activity.RESULT_OK, res);
        finish();
    }

    @Override
    protected void onDestroy() {
        if (webView != null) {
            try { webView.stopLoading(); } catch (Throwable ignored) {}
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }
}
