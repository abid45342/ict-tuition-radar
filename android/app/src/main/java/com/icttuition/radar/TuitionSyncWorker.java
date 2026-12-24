package com.icttuition.radar;

import android.content.Context;
import android.content.SharedPreferences;
import androidx.annotation.NonNull;
import androidx.work.Worker;
import androidx.work.WorkerParameters;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.TimeZone;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

public class TuitionSyncWorker extends Worker {
    public static final String PREFS_NAME = "ict_tuition_radar_prefs";
    public static final String WORK_NAME = "ict_tuition_feed_sync";
    public static final String WORK_NAME_ONCE = "ict_tuition_feed_sync_once";

    public static final String KEY_FEED_URL = "feed_url";
    public static final String KEY_SYNC_ENABLED = "sync_enabled";
    public static final String KEY_INTERVAL_MINUTES = "interval_minutes";
    public static final String KEY_PRIVATE_REMINDER_ENABLED = "private_reminder_enabled";
    public static final String KEY_PRIVATE_REMINDER_HOURS = "private_reminder_hours";
    public static final String KEY_PRIVATE_GROUP_COUNT = "private_group_count";
    public static final String KEY_SEEN_IDS_JSON = "seen_ids_json";
    public static final String KEY_LAST_SYNC_AT = "last_sync_at";
    public static final String KEY_LAST_STATUS = "last_status";
    public static final String KEY_LAST_ERROR = "last_error";
    public static final String KEY_LAST_NEW_COUNT = "last_new_count";

    private static final int MAX_SEEN_IDS = 500;
    private static final int MAX_INDIVIDUAL_NOTIFS = 5;
    private static final Object SEEN_LOCK = new Object();

    public TuitionSyncWorker(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    private static String utcNowIso() {
        SimpleDateFormat sdf = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US);
        sdf.setTimeZone(TimeZone.getTimeZone("UTC"));
        return sdf.format(new Date());
    }

    public static List<String> loadSeenIds(SharedPreferences prefs) {
        synchronized (SEEN_LOCK) {
            List<String> list = new ArrayList<>();
            String raw = prefs.getString(KEY_SEEN_IDS_JSON, "[]");
            try {
                JSONArray arr = new JSONArray(raw == null ? "[]" : raw);
                for (int i = 0; i < arr.length(); i++) {
                    String id = arr.optString(i, "").trim();
                    if (!id.isEmpty()) {
                        list.add(id);
                    }
                }
            } catch (JSONException ignored) {
                // Corrupt preferences reset gracefully.
            }
            return list;
        }
    }

    public static int appendSeenIds(SharedPreferences prefs, List<String> newIds) {
        synchronized (SEEN_LOCK) {
            List<String> existing = loadSeenIds(prefs);
            Set<String> seenSet = new HashSet<>(existing);
            for (String id : newIds) {
                if (id == null) continue;
                String clean = id.trim();
                if (!clean.isEmpty() && !seenSet.contains(clean)) {
                    existing.add(clean);
                    seenSet.add(clean);
                }
            }
            if (existing.size() > MAX_SEEN_IDS) {
                existing = new ArrayList<>(
                    existing.subList(existing.size() - MAX_SEEN_IDS, existing.size())
                );
            }
            JSONArray out = new JSONArray();
            for (String id : existing) {
                out.put(id);
            }
            prefs.edit().putString(KEY_SEEN_IDS_JSON, out.toString()).apply();
            return existing.size();
        }
    }

    private static String withCacheBust(String url) {
        String sep = url.contains("?") ? "&" : "?";
        return url + sep + "_t=" + System.currentTimeMillis();
    }

    private static String downloadText(String feedUrl) throws IOException {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(withCacheBust(feedUrl));
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("GET");
            conn.setInstanceFollowRedirects(true);
            conn.setConnectTimeout(15000);
            conn.setReadTimeout(15000);
            conn.setRequestProperty("Accept", "application/json");
            conn.setRequestProperty("Cache-Control", "no-cache");

            int code = conn.getResponseCode();
            if (code != HttpURLConnection.HTTP_OK) {
                throw new IOException("HTTP " + code);
            }

            BufferedReader reader = new BufferedReader(
                new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8)
            );
            StringBuilder sb = new StringBuilder();
            String line;
            while ((line = reader.readLine()) != null) {
                sb.append(line).append('\n');
            }
            reader.close();
            return sb.toString();
        } finally {
            if (conn != null) {
                conn.disconnect();
            }
        }
    }

    @NonNull
    @Override
    public Result doWork() {
        Context context = getApplicationContext();
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        String feedUrl = prefs.getString(KEY_FEED_URL, "");
        if (feedUrl == null || feedUrl.trim().isEmpty()) {
            return Result.success();
        }
        String cleanUrl = feedUrl.trim();
        if (!cleanUrl.startsWith("https://") && !cleanUrl.startsWith("http://")) {
            prefs.edit()
                .putString(KEY_LAST_SYNC_AT, utcNowIso())
                .putString(KEY_LAST_STATUS, "error")
                .putString(KEY_LAST_ERROR, "Invalid feed URL")
                .apply();
            return Result.failure();
        }

        try {
            String body = downloadText(cleanUrl);
            JSONObject root = new JSONObject(body);
            JSONArray posts = root.optJSONArray("posts");
            if (posts == null) {
                throw new JSONException("Missing posts array");
            }

            Set<String> seenSet = new HashSet<>(loadSeenIds(prefs));
            List<JSONObject> newPosts = new ArrayList<>();
            List<String> newIds = new ArrayList<>();

            for (int i = 0; i < posts.length(); i++) {
                JSONObject post = posts.optJSONObject(i);
                if (post == null) continue;
                String id = post.optString("id", "").trim();
                if (id.isEmpty() || seenSet.contains(id)) continue;
                seenSet.add(id);
                newIds.add(id);
                newPosts.add(post);
            }

            if (!newPosts.isEmpty()) {
                int toShow = Math.min(MAX_INDIVIDUAL_NOTIFS, newPosts.size());
                for (int i = 0; i < toShow; i++) {
                    JSONObject p = newPosts.get(i);
                    String id = p.optString("id", "post-" + i);
                    String groupName = p.optString("groupName", "Facebook Group");
                    String text = p.optString("text", "");
                    String snippet = text.length() > 240 ? text.substring(0, 240) + "..." : text;
                    String postUrl = p.optString("url", p.optString("groupUrl", ""));
                    NotificationHelper.showTuitionPostNotification(
                        context,
                        id,
                        groupName,
                        snippet,
                        postUrl
                    );
                }
                if (newPosts.size() > MAX_INDIVIDUAL_NOTIFS) {
                    NotificationHelper.showSummaryNotification(
                        context,
                        newPosts.size() - MAX_INDIVIDUAL_NOTIFS
                    );
                }
                appendSeenIds(prefs, newIds);
            }

            prefs.edit()
                .putString(KEY_LAST_SYNC_AT, utcNowIso())
                .putString(KEY_LAST_STATUS, "ok")
                .putString(KEY_LAST_ERROR, "")
                .putInt(KEY_LAST_NEW_COUNT, newPosts.size())
                .apply();
            return Result.success();
        } catch (IOException ioEx) {
            String msg = ioEx.getMessage() == null ? "Network error" : ioEx.getMessage();
            prefs.edit()
                .putString(KEY_LAST_SYNC_AT, utcNowIso())
                .putString(KEY_LAST_STATUS, "error")
                .putString(KEY_LAST_ERROR, msg)
                .apply();
            return getRunAttemptCount() < 3 ? Result.retry() : Result.failure();
        } catch (JSONException jsonEx) {
            String msg = jsonEx.getMessage() == null ? "Invalid JSON" : jsonEx.getMessage();
            prefs.edit()
                .putString(KEY_LAST_SYNC_AT, utcNowIso())
                .putString(KEY_LAST_STATUS, "error")
                .putString(KEY_LAST_ERROR, msg)
                .apply();
            return Result.failure();
        }
    }
}
