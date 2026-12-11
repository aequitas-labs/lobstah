package dev.lobstah.glass;

import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.view.View;
import android.widget.RemoteViews;
import android.widget.RemoteViewsService;

public class GlassWidgetService extends RemoteViewsService {
    @Override
    public RemoteViewsFactory onGetViewFactory(Intent intent) {
        return new DecisionCards(getApplicationContext());
    }

    static final class DecisionCards implements RemoteViewsFactory {
        private final Context context;
        private GlassWidgetFeed.Attention attention = GlassWidgetFeed.Attention.signedOut();

        DecisionCards(Context context) {
            this.context = context;
        }

        @Override
        public void onCreate() { onDataSetChanged(); }

        @Override
        public void onDataSetChanged() { attention = GlassWidgetFeed.cached(context); }

        @Override
        public void onDestroy() { attention = GlassWidgetFeed.Attention.signedOut(); }

        @Override
        public int getCount() { return attention.items.size(); }

        @Override
        public RemoteViews getViewAt(int position) {
            GlassWidgetFeed.Attention current = attention;
            if (position < 0 || position >= current.items.size()) return null;
            GlassWidgetFeed.Item decision = current.items.get(position);
            RemoteViews card = new RemoteViews(context.getPackageName(), R.layout.glass_widget_item);
            card.setTextViewText(R.id.widget_item_label, GlassWidgetProvider.label(context, decision));
            card.setTextViewText(R.id.widget_item_title, decision.title);
            card.setTextViewText(R.id.widget_item_detail, decision.detail);
            card.setViewVisibility(R.id.widget_item_detail, decision.detail.isEmpty() ? View.GONE : View.VISIBLE);
            if (current.glassOrigin != null) {
                card.setOnClickFillInIntent(R.id.widget_item, new Intent().setData(Uri.parse(current.glassOrigin + decision.route)));
            }
            return card;
        }

        @Override
        public RemoteViews getLoadingView() { return null; }

        @Override
        public int getViewTypeCount() { return 1; }

        @Override
        public long getItemId(int position) { return attention.decisionIdAt(position); }

        @Override
        public boolean hasStableIds() { return true; }
    }
}
