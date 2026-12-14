package com.vexzha.app;

import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.WebSettings;
import android.webkit.WebView;
import androidx.appcompat.app.AppCompatActivity;

public class ShareActivity extends AppCompatActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        String sharedText = "";
        Intent intent = getIntent();
        if (intent != null && Intent.ACTION_SEND.equals(intent.getAction())) {
            String raw = intent.getStringExtra(Intent.EXTRA_TEXT);
            if (raw != null) sharedText = raw.trim();
        }

        WebView web = new WebView(this);
        WebSettings ws = web.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        setContentView(web);

        String target = "https://localhost/share.html?url=" + Uri.encode(sharedText);
        web.loadUrl(target);
    }
}
