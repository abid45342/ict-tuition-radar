package com.icttuition.radar;

import android.content.Intent;
import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    public static final String EXTRA_OPEN_TAB = "open_tab";
    private static String pendingLaunchTab = "";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(TuitionRadarNativePlugin.class);
        super.onCreate(savedInstanceState);
        captureLaunchTab(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        captureLaunchTab(intent);
    }

    private void captureLaunchTab(Intent intent) {
        if (intent == null) {
            return;
        }
        String tab = intent.getStringExtra(EXTRA_OPEN_TAB);
        if (tab != null && !tab.isEmpty()) {
            pendingLaunchTab = tab;
        }
    }

    public static synchronized String consumeLaunchTab() {
        String tab = pendingLaunchTab;
        pendingLaunchTab = "";
        return tab == null ? "" : tab;
    }
}
