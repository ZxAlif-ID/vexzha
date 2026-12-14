package com.vexzha.app;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(VexzhaNativePlugin.class);
        super.onCreate(savedInstanceState);
        VexzhaNotifications.ensureChannel(this);
    }
}
