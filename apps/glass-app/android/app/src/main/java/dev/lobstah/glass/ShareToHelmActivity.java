package dev.lobstah.glass;

import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.ImageView;
import android.widget.TextView;
import android.widget.Toast;
import androidx.appcompat.app.AppCompatActivity;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class ShareToHelmActivity extends AppCompatActivity {
    private static final int ATTACHMENT_BYTES_MAX = 25 * 1024 * 1024;
    private static final int CONVERTED_JPEG_QUALITY = 90;

    private final ExecutorService sender = Executors.newSingleThreadExecutor();
    private EditText note;
    private ImageView image;
    private TextView error;
    private TextView signedOut;
    private Button send;
    private Uri sharedImage;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.share_to_helm);
        setFinishOnTouchOutside(true);
        note = findViewById(R.id.share_note);
        image = findViewById(R.id.share_image);
        error = findViewById(R.id.share_error);
        signedOut = findViewById(R.id.share_signed_out);
        send = findViewById(R.id.share_send);
        findViewById(R.id.share_cancel).setOnClickListener(v -> finish());
        if (!GlassHelmMessages.connected(this)) {
            showSignedOut();
            return;
        }
        Intent shared = getIntent();
        if (savedInstanceState == null) {
            note.setText(HelmShare.messageText(shared.getStringExtra(Intent.EXTRA_SUBJECT), shared.getStringExtra(Intent.EXTRA_TEXT)));
        }
        sharedImage = sharedImage(shared);
        if (sharedImage != null) {
            image.setImageURI(sharedImage);
            image.setVisibility(View.VISIBLE);
        }
        send.setOnClickListener(v -> sendToHelm());
    }

    @Override
    protected void onDestroy() {
        sender.shutdown();
        super.onDestroy();
    }

    private Uri sharedImage(Intent shared) {
        String type = shared.getType();
        if (type == null || !type.startsWith("image/")) return null;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) return shared.getParcelableExtra(Intent.EXTRA_STREAM, Uri.class);
        return shared.getParcelableExtra(Intent.EXTRA_STREAM);
    }

    private void showSignedOut() {
        note.setVisibility(View.GONE);
        image.setVisibility(View.GONE);
        error.setVisibility(View.GONE);
        signedOut.setVisibility(View.VISIBLE);
        send.setEnabled(true);
        send.setText(R.string.share_open_app);
        send.setOnClickListener(v -> {
            startActivity(new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            finish();
        });
    }

    private void showError(int message) {
        error.setText(message);
        error.setVisibility(View.VISIBLE);
        send.setEnabled(true);
        send.setText(R.string.share_send);
    }

    private void sendToHelm() {
        String text = note.getText().toString().trim();
        if (text.isEmpty() && sharedImage == null) return;
        error.setVisibility(View.GONE);
        send.setEnabled(false);
        send.setText(R.string.share_sending);
        Uri imageToSend = sharedImage;
        sender.execute(() -> {
            GlassHelmMessages.Attachment attachment = null;
            if (imageToSend != null) {
                attachment = readAttachment(imageToSend);
                if (attachment == null) {
                    runOnUiThread(() -> showError(R.string.share_unreadable));
                    return;
                }
            }
            GlassHelmMessages.Outcome outcome = GlassHelmMessages.send(this, text, attachment);
            runOnUiThread(() -> finishWith(outcome));
        });
    }

    private void finishWith(GlassHelmMessages.Outcome outcome) {
        if (isFinishing()) return;
        switch (outcome) {
            case SENT:
                Toast.makeText(getApplicationContext(), R.string.share_sent, Toast.LENGTH_SHORT).show();
                finish();
                break;
            case SIGNED_OUT:
                showSignedOut();
                break;
            default:
                showError(R.string.share_failed);
        }
    }

    private GlassHelmMessages.Attachment readAttachment(Uri uri) {
        String name = HelmShare.sendableImageName(getContentResolver().getType(uri));
        try (InputStream input = getContentResolver().openInputStream(uri)) {
            if (input == null) return null;
            byte[] bytes = readLimited(input);
            if (bytes == null) return null;
            if (name != null) return new GlassHelmMessages.Attachment(name, bytes);
            Bitmap decoded = BitmapFactory.decodeByteArray(bytes, 0, bytes.length);
            if (decoded == null) return null;
            ByteArrayOutputStream jpeg = new ByteArrayOutputStream();
            decoded.compress(Bitmap.CompressFormat.JPEG, CONVERTED_JPEG_QUALITY, jpeg);
            return new GlassHelmMessages.Attachment(HelmShare.CONVERTED_IMAGE_NAME, jpeg.toByteArray());
        } catch (IOException | SecurityException e) {
            return null;
        }
    }

    private static byte[] readLimited(InputStream input) throws IOException {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        byte[] buffer = new byte[64 * 1024];
        int read;
        while ((read = input.read(buffer)) != -1) {
            if (bytes.size() + read > ATTACHMENT_BYTES_MAX) return null;
            bytes.write(buffer, 0, read);
        }
        return bytes.toByteArray();
    }
}
