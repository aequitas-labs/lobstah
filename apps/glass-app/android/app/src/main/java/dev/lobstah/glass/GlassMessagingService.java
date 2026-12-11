package dev.lobstah.glass;

import androidx.annotation.NonNull;
import com.capacitorjs.plugins.pushnotifications.MessagingService;
import com.google.firebase.messaging.RemoteMessage;

public class GlassMessagingService extends MessagingService {
    static final String WIDGET_REFRESH_KEY = "widget";
    static final String WIDGET_REFRESH_VALUE = "refresh";

    @Override
    public void onMessageReceived(@NonNull RemoteMessage message) {
        if (WIDGET_REFRESH_VALUE.equals(message.getData().get(WIDGET_REFRESH_KEY))) {
            GlassWidgetProvider.refreshAll(this);
            return;
        }
        super.onMessageReceived(message);
    }
}
