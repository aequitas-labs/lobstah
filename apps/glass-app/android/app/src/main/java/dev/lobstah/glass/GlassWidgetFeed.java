package dev.lobstah.glass;

import android.content.Context;
import android.content.SharedPreferences;
import android.widget.AdapterView;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

final class GlassWidgetFeed {
    static final String TOKEN_PREFIX = "w.";
    private static final String STORE = "glass-widget";
    private static final String TOKEN = "token";
    private static final String FEED = "feed";
    private static final String LAST_FEED = "last-feed";
    private static final int TIMEOUT_MS = 10_000;
    private static final int FEED_BYTES_MAX = 64 * 1024;

    static final class Item {
        final String kind;
        final String title;
        final String detail;
        final String boat;
        final String route;

        Item(String kind, String title, String detail, String boat, String route) {
            this.kind = kind;
            this.title = title;
            this.detail = detail;
            this.boat = boat;
            this.route = route;
        }
    }

    static final class Attention {
        final boolean signedIn;
        final int count;
        final List<Item> items;
        final String glassOrigin;

        Attention(boolean signedIn, int count, List<Item> items, String glassOrigin) {
            this.signedIn = signedIn;
            this.count = count;
            this.items = items;
            this.glassOrigin = glassOrigin;
        }

        long decisionIdAt(int position) {
            if (position < 0 || position >= items.size()) return AdapterView.INVALID_ROW_ID;
            return Long.parseLong(items.get(position).route.substring("#card/c".length()));
        }

        boolean hasSameDecisions(Attention other) {
            if (signedIn != other.signedIn || items.size() != other.items.size()) return false;
            for (int index = 0; index < items.size(); index++) {
                if (!items.get(index).route.equals(other.items.get(index).route)) return false;
            }
            return true;
        }

        static Attention signedOut() {
            return new Attention(false, 0, Collections.emptyList(), null);
        }
    }

    private GlassWidgetFeed() {}

    private static SharedPreferences store(Context context) {
        return context.getSharedPreferences(STORE, Context.MODE_PRIVATE);
    }

    static void connect(Context context, String token, String feed) {
        store(context).edit().putString(TOKEN, token).putString(FEED, feed).remove(LAST_FEED).apply();
    }

    static void disconnect(Context context) {
        store(context).edit().clear().apply();
    }

    static Attention load(Context context) {
        SharedPreferences store = store(context);
        String token = store.getString(TOKEN, null);
        String feed = store.getString(FEED, null);
        if (token == null || feed == null) return Attention.signedOut();
        try {
            HttpURLConnection connection = (HttpURLConnection) new URL(feed).openConnection();
            connection.setConnectTimeout(TIMEOUT_MS);
            connection.setReadTimeout(TIMEOUT_MS);
            connection.setInstanceFollowRedirects(false);
            connection.setRequestProperty("Authorization", "Bearer " + token);
            connection.setRequestProperty("Accept", "application/json");
            int status = connection.getResponseCode();
            if (status == 401 || status == 403) {
                disconnect(context);
                return Attention.signedOut();
            }
            if (status != 200) return cached(store, feed);
            String body = read(connection.getInputStream());
            store.edit().putString(LAST_FEED, body).apply();
            return parse(body, feed);
        } catch (IOException | JSONException e) {
            return cached(store, feed);
        }
    }

    static Attention cached(SharedPreferences store, String feed) {
        String last = store.getString(LAST_FEED, null);
        try {
            return last == null ? new Attention(true, 0, Collections.emptyList(), originOf(feed)) : parse(last, feed);
        } catch (JSONException e) {
            return new Attention(true, 0, Collections.emptyList(), originOf(feed));
        }
    }

    static Attention cached(Context context) {
        String feed = store(context).getString(FEED, null);
        return feed == null ? Attention.signedOut() : cached(store(context), feed);
    }

    static Attention parse(String body, String feed) throws JSONException {
        JSONObject json = new JSONObject(body);
        JSONArray rawItems = json.optJSONArray("decisions");
        if (rawItems == null) rawItems = json.optJSONArray("items");
        List<Item> items = new ArrayList<>();
        for (int i = 0; rawItems != null && i < rawItems.length(); i++) {
            JSONObject item = rawItems.getJSONObject(i);
            String route = item.optString("route");
            if (!route.matches("^#card/c\\d{1,15}$")) continue;
            items.add(new Item(item.optString("kind"), item.optString("title"), item.optString("detail"), item.optString("boat", null), route));
        }
        return new Attention(true, Math.max(0, json.optInt("total", json.optInt("count"))), items, originOf(feed));
    }

    private static String originOf(String feed) {
        try {
            URL url = new URL(feed);
            return new URL(url.getProtocol(), url.getHost(), url.getPort(), "/").toString();
        } catch (IOException e) {
            return null;
        }
    }

    private static String read(InputStream input) throws IOException {
        try (InputStream stream = input; ByteArrayOutputStream bytes = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[8192];
            int read;
            while ((read = stream.read(buffer)) != -1) {
                bytes.write(buffer, 0, read);
                if (bytes.size() > FEED_BYTES_MAX) throw new IOException("feed too large");
            }
            return bytes.toString(StandardCharsets.UTF_8.name());
        }
    }
}
