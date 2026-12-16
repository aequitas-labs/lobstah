package dev.lobstah.glass;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import org.junit.Test;

public class HelmShareTest {
    @Test
    public void putsAPageTitleAboveItsSharedLink() {
        assertEquals("Release notes\nhttps://example.test/notes", HelmShare.messageText("Release notes", "https://example.test/notes"));
        assertEquals("Look at this https://example.test", HelmShare.messageText("example.test", "Look at this https://example.test"));
        assertEquals("Just the subject", HelmShare.messageText("Just the subject", null));
        assertEquals("Plain text", HelmShare.messageText(null, "  Plain text  "));
        assertEquals("", HelmShare.messageText(null, null));
    }

    @Test
    public void namesImagesTheHelmAcceptsAndLeavesOthersToBeConverted() {
        assertEquals("screenshot.png", HelmShare.sendableImageName("image/png"));
        assertEquals("photo.jpg", HelmShare.sendableImageName("image/jpeg"));
        assertNull(HelmShare.sendableImageName("image/heic"));
        assertNull(HelmShare.sendableImageName(null));
    }
}
