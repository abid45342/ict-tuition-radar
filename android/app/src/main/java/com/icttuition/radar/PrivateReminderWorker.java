package com.icttuition.radar;

import android.content.Context;
import android.content.SharedPreferences;
import androidx.annotation.NonNull;
import androidx.work.Worker;
import androidx.work.WorkerParameters;
import java.util.Calendar;

public class PrivateReminderWorker extends Worker {
    public static final String WORK_NAME = "ict_private_group_reminder";

    public PrivateReminderWorker(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    @NonNull
    @Override
    public Result doWork() {
        Context context = getApplicationContext();
        SharedPreferences prefs =
            context.getSharedPreferences(TuitionSyncWorker.PREFS_NAME, Context.MODE_PRIVATE);

        boolean enabled = prefs.getBoolean(TuitionSyncWorker.KEY_PRIVATE_REMINDER_ENABLED, false);
        int groupCount = prefs.getInt(TuitionSyncWorker.KEY_PRIVATE_GROUP_COUNT, 0);
        if (!enabled || groupCount <= 0) {
            return Result.success();
        }

        // Only remind between 8:00 AM and 10:59 PM local phone time.
        int hour = Calendar.getInstance().get(Calendar.HOUR_OF_DAY);
        if (hour < 8 || hour >= 23) {
            return Result.success();
        }

        NotificationHelper.showPrivateReminderNotification(context, groupCount);
        return Result.success();
    }
}
