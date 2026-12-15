package com.vexzha.app;

import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import androidx.appcompat.app.AppCompatActivity;

public class ShareActivity extends AppCompatActivity {
    private String sharedText = "";
    private WebView webView;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        Intent intent = getIntent();
        if (intent != null && Intent.ACTION_SEND.equals(intent.getAction())) {
            String raw = intent.getStringExtra(Intent.EXTRA_TEXT);
            if (raw != null) sharedText = raw.trim();
        }

        webView = new WebView(this);
        WebSettings ws = webView.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        ws.setAllowFileAccess(false);
        ws.setAllowUniversalAccessFromFileURLs(false);
        ws.setAllowFileAccessFromFileURLs(false);
        webView.addJavascriptInterface(new ShareJsBridge(), "VexzhaShare");
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                String host = u.getHost() != null ? u.getHost() : "";
                return !("localhost".equalsIgnoreCase(host) || "127.0.0.1".equals(host));
            }
        });
        setContentView(webView);

        String target = "https://localhost/share.html?url=" + Uri.encode(sharedText);
        webView.loadUrl(target);
    }

    @Override
    protected void onDestroy() {
        if (webView != null) webView.destroy();
        super.onDestroy();
    }

    private final class ShareJsBridge {
        @JavascriptInterface
        public String getSharedUrl() {
            return sharedText;
        }

        @JavascriptInterface
        public void closeShare() {
            runOnUiThread(() -> finish());
        }
    }
}
