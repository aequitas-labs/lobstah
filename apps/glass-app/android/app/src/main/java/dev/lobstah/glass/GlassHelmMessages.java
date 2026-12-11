package dev.lobstah.glass;

import android.content.Context;
import android.content.SharedPreferences;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

final class GlassHelmMessages {
    static final String TOKEN_PREFIX = "h.";
    private static final String STORE = "glass-helm-messages";
    private static final String TOKEN = "token";
    private static final String MESSAGES = "messages";
    private static final int TIMEOUT_MS = 30_000;
    private static final int REPLY_BYTES_MAX = 64 * 1024;

    enum Outcome { SENT, SIGNED_OUT, FAILED }

    static final class Attachment {
        final String name;
        final byte[] bytes;

        Attachment(String name, byte[] bytes) {
            this.name = name;
            this.bytes = bytes;
        }
    }

    private static final class Reply {
        final int status;
        final String body;

        Reply(int status, String body) {
            this.status = status;
            this.body = body;
        }

        boolean signedOut() {
            return status == HttpURLConnection.HTTP_UNAUTHORIZED || status == HttpURLConnection.HTTP_FORBIDDEN;
        }

        boolean accepted() {
            return status >= 200 && status < 300;
        }
    }

    private GlassHelmMessages() {}

    private static SharedPreferences store(Context context) {
        return context.getSharedPreferences(STORE, Context.MODE_PRIVATE);
    }

    static void connect(Context context, String token, String messages) {
        store(context).edit().putString(TOKEN, token).putString(MESSAGES, messages).apply();
    }

    static void disconnect(Context context) {
        store(context).edit().clear().apply();
    }

    static boolean connected(Context context) {
        SharedPreferences store = store(context);
        return store.getString(TOKEN, null) != null && store.getString(MESSAGES, null) != null;
    }

    static Outcome send(Context context, String text, Attachment attachment) {
        SharedPreferences store = store(context);
        String token = store.getString(TOKEN, null);
        String messages = store.getString(MESSAGES, null);
        if (token == null || messages == null) return Outcome.SIGNED_OUT;
        String id = UUID.randomUUID().toString();
        try {
            JSONArray files = new JSONArray();
            if (attachment != null) {
                Reply uploaded = post(messages + "/" + id + "/files", token, id + "-file", "application/octet-stream", attachment.name, attachment.bytes);
                if (uploaded.signedOut()) return signedOut(context);
                if (!uploaded.accepted()) return Outcome.FAILED;
                files.put(new JSONObject(uploaded.body).getString("id"));
            }
            JSONObject message = new JSONObject().put("id", id).put("files", files);
            if (!text.isEmpty()) message.put("text", text);
            Reply sent = post(messages, token, id, "application/json", null, message.toString().getBytes(StandardCharsets.UTF_8));
            if (sent.signedOut()) return signedOut(context);
            return sent.accepted() ? Outcome.SENT : Outcome.FAILED;
        } catch (IOException | JSONException e) {
            return Outcome.FAILED;
        }
    }

    private static Outcome signedOut(Context context) {
        disconnect(context);
        return Outcome.SIGNED_OUT;
    }

    private static Reply post(String link, String token, String idempotencyKey, String contentType, String fileName, byte[] body) throws IOException {
        HttpURLConnection connection = (HttpURLConnection) new URL(link).openConnection();
        connection.setConnectTimeout(TIMEOUT_MS);
        connection.setReadTimeout(TIMEOUT_MS);
        connection.setRequestMethod("POST");
        connection.setDoOutput(true);
        connection.setFixedLengthStreamingMode(body.length);
        connection.setRequestProperty("Authorization", "Bearer " + token);
        connection.setRequestProperty("Idempotency-Key", idempotencyKey);
        connection.setRequestProperty("Content-Type", contentType);
        if (fileName != null) connection.setRequestProperty("X-File-Name", fileName);
        try {
            try (OutputStream out = connection.getOutputStream()) {
                out.write(body);
            }
            int status = connection.getResponseCode();
            InputStream reply = status < 400 ? connection.getInputStream() : connection.getErrorStream();
            return new Reply(status, reply == null ? "" : read(reply));
        } finally {
            connection.disconnect();
        }
    }

    private static String read(InputStream input) throws IOException {
        try (InputStream in = input) {
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            byte[] buffer = new byte[8192];
            int read;
            while ((read = in.read(buffer)) != -1) {
                if (bytes.size() + read > REPLY_BYTES_MAX) throw new IOException("reply too large");
                bytes.write(buffer, 0, read);
            }
            return bytes.toString(StandardCharsets.UTF_8.name());
        }
    }
}
