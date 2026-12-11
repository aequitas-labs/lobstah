package dev.lobstah.glass;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.view.View;
import android.widget.RemoteViews;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class GlassWidgetProvider extends AppWidgetProvider {
    private static final ExecutorService LOADER = Executors.newSingleThreadExecutor();

    @Override
    public void onUpdate(Context context, AppWidgetManager manager, int[] widgetIds) {
        PendingResult pending = goAsync();
        LOADER.execute(() -> {
            try {
                GlassWidgetFeed.Attention previous = GlassWidgetFeed.cached(context);
                GlassWidgetFeed.Attention attention = GlassWidgetFeed.load(context);
                boolean resetPage = attention.items.size() <= 1 || !previous.hasSameDecisions(attention);
                for (int widgetId : widgetIds) {
                    manager.updateAppWidget(widgetId, views(context, attention, widgetId, resetPage));
                    manager.notifyAppWidgetViewDataChanged(widgetId, R.id.widget_items);
                }
            } finally {
                pending.finish();
            }
        });
    }

    static void refreshAll(Context context) {
        int[] widgetIds = AppWidgetManager.getInstance(context).getAppWidgetIds(new ComponentName(context, GlassWidgetProvider.class));
        if (widgetIds.length == 0) return;
        Intent update = new Intent(context, GlassWidgetProvider.class)
            .setAction(AppWidgetManager.ACTION_APPWIDGET_UPDATE)
            .putExtra(AppWidgetManager.EXTRA_APPWIDGET_IDS, widgetIds);
        context.sendBroadcast(update);
    }

    static RemoteViews views(Context context, GlassWidgetFeed.Attention attention, int widgetId, boolean resetPage) {
        RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.glass_widget);
        boolean waiting = attention.signedIn && attention.count > 0;
        views.setOnClickPendingIntent(R.id.widget_root, openGlass(context, attention.glassOrigin, "", 0));
        views.setViewVisibility(R.id.widget_sign_in, attention.signedIn ? View.GONE : View.VISIBLE);
        views.setViewVisibility(R.id.widget_lobster, waiting ? View.GONE : View.VISIBLE);
        views.setViewVisibility(R.id.widget_lobster_corner, waiting ? View.VISIBLE : View.GONE);
        views.setViewVisibility(R.id.widget_waiting, waiting ? View.VISIBLE : View.GONE);
        Intent adapter = new Intent(context, GlassWidgetService.class)
            .putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widgetId);
        adapter.setData(Uri.parse("glass-widget://decisions/" + widgetId));
        views.setRemoteAdapter(R.id.widget_items, adapter);
        if (resetPage) views.setDisplayedChild(R.id.widget_items, 0);
        views.setPendingIntentTemplate(R.id.widget_items, openDecision(context, widgetId));
        if (!waiting) return views;
        views.setTextViewText(R.id.widget_count, context.getResources().getQuantityString(R.plurals.widget_waiting, attention.count, attention.count));
        return views;
    }

    static String label(Context context, GlassWidgetFeed.Item item) {
        int kind;
        switch (item.kind) {
            case "question": kind = R.string.widget_kind_question; break;
            case "permission": kind = R.string.widget_kind_permission; break;
            case "report": kind = R.string.widget_kind_report; break;
            default: kind = R.string.widget_kind_decision;
        }
        String name = context.getString(kind);
        return item.boat == null || item.boat.isEmpty() ? name : context.getString(R.string.widget_item_label, name, item.boat);
    }

    private static PendingIntent openDecision(Context context, int widgetId) {
        Intent open = new Intent(context, MainActivity.class)
            .setAction(Intent.ACTION_VIEW)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        return PendingIntent.getActivity(context, widgetId, open, PendingIntent.FLAG_MUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    private static PendingIntent openGlass(Context context, String glassOrigin, String route, int requestCode) {
        Intent open = glassOrigin == null
            ? new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
            : new Intent(Intent.ACTION_VIEW, Uri.parse(glassOrigin + route));
        open.setClass(context, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        return PendingIntent.getActivity(context, requestCode, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }
}
