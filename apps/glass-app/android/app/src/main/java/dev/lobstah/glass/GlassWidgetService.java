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
            if (position < 0 || position >= attention.items.size()) return null;
            GlassWidgetFeed.Item decision = attention.items.get(position);
            RemoteViews card = new RemoteViews(context.getPackageName(), R.layout.glass_widget_item);
            card.setTextViewText(R.id.widget_item_label, GlassWidgetProvider.label(context, decision));
            card.setTextViewText(R.id.widget_item_title, decision.title);
            card.setTextViewText(R.id.widget_item_detail, decision.detail);
            card.setViewVisibility(R.id.widget_item_detail, decision.detail.isEmpty() ? View.GONE : View.VISIBLE);
            card.setTextViewText(R.id.widget_item_position, context.getString(R.string.widget_item_position, position + 1, getCount()));
            card.setViewVisibility(R.id.widget_item_position, getCount() > 1 ? View.VISIBLE : View.GONE);
            if (attention.glassOrigin != null) {
                card.setOnClickFillInIntent(R.id.widget_item, new Intent().setData(Uri.parse(attention.glassOrigin + decision.route)));
            }
            return card;
        }

        @Override
        public RemoteViews getLoadingView() { return null; }

        @Override
        public int getViewTypeCount() { return 1; }

        @Override
        public long getItemId(int position) { return Long.parseLong(attention.items.get(position).route.substring(7)); }

        @Override
        public boolean hasStableIds() { return true; }
    }
}
