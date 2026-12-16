package dev.lobstah.glass;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;

final class GlassNotifications {
    private GlassNotifications() {}

    static void ensureDecisionChannel(Context context) {
        NotificationChannel decisions = new NotificationChannel(
            context.getString(R.string.decision_channel_id),
            context.getString(R.string.decision_channel_name),
            NotificationManager.IMPORTANCE_HIGH
        );
        decisions.setDescription(context.getString(R.string.decision_channel_description));
        context.getSystemService(NotificationManager.class).createNotificationChannel(decisions);
    }
}
