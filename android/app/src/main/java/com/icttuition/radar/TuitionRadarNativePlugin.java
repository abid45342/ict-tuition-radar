package com.icttuition.radar;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import androidx.work.Constraints;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.ExistingWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.OneTimeWorkRequest;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.TimeUnit;
import org.json.JSONException;

@CapacitorPlugin(
    name = "TuitionRadarNative",
    permissions = {
        @Permission(
            strings = { Manifest.permission.POST_NOTIFICATIONS },
            alias = "notifications"
        )
    }
)
public class TuitionRadarNativePlugin extends Plugin {

    private SharedPreferences getPrefs() {
        return getContext()
            .getSharedPreferences(TuitionSyncWorker.PREFS_NAME, Context.MODE_PRIVATE);
    }

    @PluginMethod
    public void requestNotificationPermission(PluginCall call) {
        NotificationHelper.ensureChannels(getContext());
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            JSObject res = new JSObject();
            res.put("granted", true);
            call.resolve(res);
            return;
        }
        if (getPermissionState("notifications") == PermissionState.GRANTED) {
            JSObject res = new JSObject();
            res.put("granted", true);
            call.resolve(res);
            return;
        }
        requestPermissionForAlias("notifications", call, "notificationsPermsCallback");
    }

    @PermissionCallback
    private void notificationsPermsCallback(PluginCall call) {
        boolean granted = getPermissionState("notifications") == PermissionState.GRANTED;
        JSObject res = new JSObject();
        res.put("granted", granted);
        call.resolve(res);
    }

    @PluginMethod
    public void configureSync(PluginCall call) {
        String feedUrl = call.getString("feedUrl", "");
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        int intervalMinutes = call.getInt("intervalMinutes", 30);
        boolean privateReminderEnabled = Boolean.TRUE.equals(
            call.getBoolean("privateReminderEnabled", false)
        );
        int privateReminderHours = call.getInt("privateReminderHours", 4);
        int privateGroupCount = call.getInt("privateGroupCount", 0);

        int safeInterval = Math.max(15, intervalMinutes);
        int safeReminderHours = Math.max(1, privateReminderHours);
        String cleanUrl = feedUrl == null ? "" : feedUrl.trim();

        getPrefs().edit()
            .putString(TuitionSyncWorker.KEY_FEED_URL, cleanUrl)
            .putBoolean(TuitionSyncWorker.KEY_SYNC_ENABLED, enabled)
            .putInt(TuitionSyncWorker.KEY_INTERVAL_MINUTES, safeInterval)
            .putBoolean(TuitionSyncWorker.KEY_PRIVATE_REMINDER_ENABLED, privateReminderEnabled)
            .putInt(TuitionSyncWorker.KEY_PRIVATE_REMINDER_HOURS, safeReminderHours)
            .putInt(TuitionSyncWorker.KEY_PRIVATE_GROUP_COUNT, privateGroupCount)
            .apply();

        WorkManager wm = WorkManager.getInstance(getContext());

        if (enabled && !cleanUrl.isEmpty()) {
            Constraints constraints = new Constraints.Builder()
                .setRequiredNetworkType(NetworkType.CONNECTED)
                .build();
            PeriodicWorkRequest syncWork = new PeriodicWorkRequest.Builder(
                TuitionSyncWorker.class,
                safeInterval,
                TimeUnit.MINUTES
            )
                .setConstraints(constraints)
                .build();
            wm.enqueueUniquePeriodicWork(
                TuitionSyncWorker.WORK_NAME,
                ExistingPeriodicWorkPolicy.UPDATE,
                syncWork
            );
        } else {
            wm.cancelUniqueWork(TuitionSyncWorker.WORK_NAME);
        }

        if (privateReminderEnabled && privateGroupCount > 0) {
            PeriodicWorkRequest reminderWork = new PeriodicWorkRequest.Builder(
                PrivateReminderWorker.class,
                safeReminderHours,
                TimeUnit.HOURS
            )
                .setInitialDelay(safeReminderHours, TimeUnit.HOURS)
                .build();
            wm.enqueueUniquePeriodicWork(
                PrivateReminderWorker.WORK_NAME,
                ExistingPeriodicWorkPolicy.UPDATE,
                reminderWork
            );
        } else {
            wm.cancelUniqueWork(PrivateReminderWorker.WORK_NAME);
        }

        JSObject res = new JSObject();
        res.put("ok", true);
        call.resolve(res);
    }

    @PluginMethod
    public void syncNow(PluginCall call) {
        Constraints constraints = new Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED)
            .build();
        OneTimeWorkRequest req = new OneTimeWorkRequest.Builder(TuitionSyncWorker.class)
            .setConstraints(constraints)
            .build();
        WorkManager.getInstance(getContext()).enqueueUniqueWork(
            TuitionSyncWorker.WORK_NAME_ONCE,
            ExistingWorkPolicy.REPLACE,
            req
        );

        JSObject res = new JSObject();
        res.put("ok", true);
        call.resolve(res);
    }

    @PluginMethod
    public void testNotification(PluginCall call) {
        NotificationHelper.showTestNotification(getContext());
        boolean granted = NotificationHelper.hasNotificationPermission(getContext());
        JSObject res = new JSObject();
        res.put("ok", granted);
        call.resolve(res);
    }

    @PluginMethod
    public void openExternalUrl(PluginCall call) {
        String url = call.getString("url", "");
        if (url == null || (!url.startsWith("https://") && !url.startsWith("http://"))) {
            JSObject res = new JSObject();
            res.put("ok", false);
            call.resolve(res);
            return;
        }
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url.trim()));
            intent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            JSObject res = new JSObject();
            res.put("ok", true);
            call.resolve(res);
        } catch (Exception ex) {
            call.reject("Could not open link: " + ex.getMessage());
        }
    }

    @PluginMethod
    public void markSeenIds(PluginCall call) {
        JSArray idsArr = call.getArray("ids");
        List<String> ids = new ArrayList<>();
        if (idsArr != null) {
            for (int i = 0; i < idsArr.length(); i++) {
                try {
                    String id = idsArr.getString(i);
                    if (id != null && !id.trim().isEmpty()) {
                        ids.add(id.trim());
                    }
                } catch (JSONException ignored) {
                    // Skip non-string entry.
                }
            }
        }
        int total = TuitionSyncWorker.appendSeenIds(getPrefs(), ids);
        JSObject res = new JSObject();
        res.put("ok", true);
        res.put("seenCount", total);
        call.resolve(res);
    }

    @PluginMethod
    public void getSyncStatus(PluginCall call) {
        SharedPreferences prefs = getPrefs();
        List<String> seen = TuitionSyncWorker.loadSeenIds(prefs);

        JSObject res = new JSObject();
        res.put("lastSyncAt", prefs.getString(TuitionSyncWorker.KEY_LAST_SYNC_AT, ""));
        res.put("lastStatus", prefs.getString(TuitionSyncWorker.KEY_LAST_STATUS, "idle"));
        res.put("lastError", prefs.getString(TuitionSyncWorker.KEY_LAST_ERROR, ""));
        res.put("lastNewCount", prefs.getInt(TuitionSyncWorker.KEY_LAST_NEW_COUNT, 0));
        res.put("seenCount", seen.size());
        res.put("notificationsGranted", NotificationHelper.hasNotificationPermission(getContext()));
        call.resolve(res);
    }

    @PluginMethod
    public void getLaunchTab(PluginCall call) {
        String tab = MainActivity.consumeLaunchTab();
        JSObject res = new JSObject();
        res.put("tab", tab);
        call.resolve(res);
    }

    @PluginMethod
    public void getAppInfo(PluginCall call) {
        JSObject res = new JSObject();
        try {
            PackageInfo pInfo = getContext()
                .getPackageManager()
                .getPackageInfo(getContext().getPackageName(), 0);
            String versionName = pInfo.versionName != null ? pInfo.versionName : "1.0.0";
            long versionCode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                ? pInfo.getLongVersionCode()
                : pInfo.versionCode;
            res.put("versionName", versionName);
            res.put("versionCode", (int) versionCode);
        } catch (PackageManager.NameNotFoundException ignored) {
            res.put("versionName", "1.0.0");
            res.put("versionCode", 1);
        }
        call.resolve(res);
    }
}
