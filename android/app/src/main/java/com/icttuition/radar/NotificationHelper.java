package com.icttuition.radar;

import android.Manifest;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;

public final class NotificationHelper {
    public static final String CHANNEL_TUITION = "ict_tuition_alerts";
    public static final String CHANNEL_REMINDER = "private_group_reminders";

    private static final int SUMMARY_NOTIFICATION_ID = 900100;
    private static final int PRIVATE_REMINDER_ID = 900200;
    private static final int TEST_NOTIFICATION_ID = 900300;

    private NotificationHelper() {}

    public static void ensureChannels(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            return;
        }
        NotificationManager manager =
            (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager == null) {
            return;
        }

        NotificationChannel tuitionChannel = new NotificationChannel(
            CHANNEL_TUITION,
            "নতুন HSC ICT টিউশন অ্যালার্ট",
            NotificationManager.IMPORTANCE_HIGH
        );
        tuitionChannel.setDescription("পাবলিক ফেসবুক গ্রুপে নতুন ICT টিউশন পোস্ট হলে তাৎক্ষণিক নোটিফিকেশন");
        tuitionChannel.enableVibration(true);
        manager.createNotificationChannel(tuitionChannel);

        NotificationChannel reminderChannel = new NotificationChannel(
            CHANNEL_REMINDER,
            "প্রাইভেট গ্রুপ রিমাইন্ডার",
            NotificationManager.IMPORTANCE_DEFAULT
        );
        reminderChannel.setDescription("১-ট্যাপে প্রাইভেট গ্রুপের ICT পোস্ট দেখার রিমাইন্ডার");
        manager.createNotificationChannel(reminderChannel);
    }

    public static boolean hasNotificationPermission(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            return true;
        }
        return ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.POST_NOTIFICATIONS
        ) == PackageManager.PERMISSION_GRANTED;
    }

    private static PendingIntent createAppPendingIntent(Context context, String openTab, int requestCode) {
        Intent intent = new Intent(context, MainActivity.class);
        intent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        if (openTab != null && !openTab.isEmpty()) {
            intent.putExtra(MainActivity.EXTRA_OPEN_TAB, openTab);
        }
        return PendingIntent.getActivity(
            context,
            requestCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
    }

    private static PendingIntent createPostPendingIntent(Context context, String postUrl, int requestCode) {
        if (postUrl != null && (postUrl.startsWith("https://") || postUrl.startsWith("http://"))) {
            Intent viewIntent = new Intent(Intent.ACTION_VIEW, Uri.parse(postUrl));
            viewIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            return PendingIntent.getActivity(
                context,
                requestCode,
                viewIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
            );
        }
        return createAppPendingIntent(context, "feed", requestCode);
    }

    public static void showTuitionPostNotification(
        Context context,
        String postId,
        String groupName,
        String snippet,
        String postUrl
    ) {
        ensureChannels(context);
        if (!hasNotificationPermission(context)) {
            return;
        }

        int notificationId = Math.abs(postId.hashCode());
        if (notificationId == 0) {
            notificationId = 1001;
        }
        String safeTitle = (groupName == null || groupName.trim().isEmpty())
            ? "নতুন HSC ICT টিউশন!"
            : "ICT টিউশন • " + groupName.trim();
        String safeText = snippet == null ? "" : snippet.trim();

        PendingIntent pendingIntent = createPostPendingIntent(context, postUrl, notificationId);
        NotificationCompat.Builder builder = new NotificationCompat.Builder(context, CHANNEL_TUITION)
            .setSmallIcon(context.getApplicationInfo().icon)
            .setContentTitle(safeTitle)
            .setContentText(safeText)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(safeText))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(pendingIntent);

        try {
            NotificationManagerCompat.from(context).notify(notificationId, builder.build());
        } catch (SecurityException ignored) {
            // Permission revoked between check and notify.
        }
    }

    public static void showSummaryNotification(Context context, int extraCount) {
        ensureChannels(context);
        if (!hasNotificationPermission(context) || extraCount <= 0) {
            return;
        }

        String text = "আরও " + extraCount + "টি নতুন HSC ICT টিউশন পাওয়া গেছে। দেখতে ট্যাপ করুন।";
        PendingIntent pendingIntent = createAppPendingIntent(context, "feed", SUMMARY_NOTIFICATION_ID);

        NotificationCompat.Builder builder = new NotificationCompat.Builder(context, CHANNEL_TUITION)
            .setSmallIcon(context.getApplicationInfo().icon)
            .setContentTitle("ICT Tuition Radar")
            .setContentText(text)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(pendingIntent);

        try {
            NotificationManagerCompat.from(context).notify(SUMMARY_NOTIFICATION_ID, builder.build());
        } catch (SecurityException ignored) {
            // Permission revoked between check and notify.
        }
    }

    public static void showPrivateReminderNotification(Context context, int groupCount) {
        ensureChannels(context);
        if (!hasNotificationPermission(context)) {
            return;
        }

        String text = "আপনার " + groupCount + "টি প্রাইভেট গ্রুপ ১-ট্যাপে চেক করতে ট্যাপ করুন (০% ব্যান রিস্ক)।";
        PendingIntent pendingIntent = createAppPendingIntent(context, "private", PRIVATE_REMINDER_ID);

        NotificationCompat.Builder builder = new NotificationCompat.Builder(context, CHANNEL_REMINDER)
            .setSmallIcon(context.getApplicationInfo().icon)
            .setContentTitle("প্রাইভেট গ্রুপ চেকের সময় হয়েছে")
            .setContentText(text)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(text))
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            .setAutoCancel(true)
            .setContentIntent(pendingIntent);

        try {
            NotificationManagerCompat.from(context).notify(PRIVATE_REMINDER_ID, builder.build());
        } catch (SecurityException ignored) {
            // Permission revoked between check and notify.
        }
    }

    public static void showTestNotification(Context context) {
        ensureChannels(context);
        if (!hasNotificationPermission(context)) {
            return;
        }

        String body = "ICT Tuition Radar সঠিকভাবে কাজ করছে! নতুন টিউশন পোস্ট এলে ঠিক এভাবেই অ্যালার্ট পাবেন।";
        PendingIntent pendingIntent = createAppPendingIntent(context, "feed", TEST_NOTIFICATION_ID);

        NotificationCompat.Builder builder = new NotificationCompat.Builder(context, CHANNEL_TUITION)
            .setSmallIcon(context.getApplicationInfo().icon)
            .setContentTitle("নতুন HSC ICT টিউশন (টেস্ট)")
            .setContentText(body)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(pendingIntent);

        try {
            NotificationManagerCompat.from(context).notify(TEST_NOTIFICATION_ID, builder.build());
        } catch (SecurityException ignored) {
            // Permission revoked between check and notify.
        }
    }
}
