package dev.lobstah.glass;

import java.util.Map;

final class HelmShare {
    static final String CONVERTED_IMAGE_NAME = "photo.jpg";
    private static final Map<String, String> SENDABLE_IMAGE_NAMES = Map.of(
        "image/png", "screenshot.png",
        "image/jpeg", "photo.jpg",
        "image/gif", "image.gif",
        "image/webp", "image.webp"
    );

    private HelmShare() {}

    static String messageText(String subject, String text) {
        String body = text == null ? "" : text.trim();
        String title = subject == null ? "" : subject.trim();
        if (title.isEmpty() || body.contains(title)) return body;
        return body.isEmpty() ? title : title + "\n" + body;
    }

    static String sendableImageName(String mimeType) {
        return mimeType == null ? null : SENDABLE_IMAGE_NAMES.get(mimeType);
    }
}
