package dev.lobstah.glass;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class GlassLinksTest {
    private static final String SERVER = "https://glass.lobstah.dev";

    @Test
    public void opensListedGlassRoutesInTheApp() {
        assertEquals(SERVER + "/app-auth/return?code=c&state=s", GlassLinks.appRoute(SERVER + "/app-auth/return?code=c&state=s", SERVER));
        assertEquals(SERVER + "/report/weekly-notes", GlassLinks.appRoute(SERVER + "/report/weekly-notes", SERVER));
        assertEquals(SERVER + "/passkey?boat=mac&pair=p", GlassLinks.appRoute(SERVER + "/passkey?boat=mac&pair=p", SERVER));
        assertEquals(SERVER + "/#card/c12", GlassLinks.appRoute(SERVER + "/#card/c12", SERVER));
        assertEquals(SERVER, GlassLinks.appRoute(SERVER, SERVER));
    }

    @Test
    public void refusesOtherHostsPathsAndCredentials() {
        assertNull(GlassLinks.appRoute("https://evil.test/report/weekly", SERVER));
        assertNull(GlassLinks.appRoute("http://glass.lobstah.dev/report/weekly", SERVER));
        assertNull(GlassLinks.appRoute("https://glass.lobstah.dev:8443/report/weekly", SERVER));
        assertNull(GlassLinks.appRoute("https://user@glass.lobstah.dev/report/weekly", SERVER));
        assertNull(GlassLinks.appRoute(SERVER + "/api/glass", SERVER));
        assertNull(GlassLinks.appRoute(SERVER + "/report/../api/glass", SERVER));
        assertNull(GlassLinks.appRoute(SERVER + "/app-auth/begin?attempt=a", SERVER));
        assertNull(GlassLinks.appRoute("not a link", SERVER));
        assertNull(GlassLinks.appRoute(null, SERVER));
    }

    @Test
    public void startsSignInOnlyOnThisGlass() {
        assertTrue(GlassLinks.isSignInStart(SERVER + "/app-auth/begin?attempt=a", SERVER));
        assertTrue(GlassLinks.isSignInStart("http://10.0.2.2:8789/app-auth/begin?attempt=a", "http://10.0.2.2:8789"));
        assertFalse(GlassLinks.isSignInStart("https://github.com/login/oauth/authorize", SERVER));
        assertFalse(GlassLinks.isSignInStart(SERVER + "/app-auth/return", SERVER));
    }

    @Test
    public void opensOnlyThisGlassPairingPageInTheBrowser() {
        assertTrue(GlassLinks.isPairingPage(SERVER + "/passkey?boat=studio&pair=p", SERVER));
        assertFalse(GlassLinks.isPairingPage("https://evil.test/passkey", SERVER));
        assertFalse(GlassLinks.isPairingPage(SERVER + "/passkey/../api/glass", SERVER));
        assertFalse(GlassLinks.isPairingPage(SERVER + "/report/weekly", SERVER));
    }

    @Test
    public void givesTheWidgetOnlyThisGlassAttentionFeed() {
        assertTrue(GlassLinks.isWidgetFeed(SERVER + "/api/widget/attention", SERVER));
        assertFalse(GlassLinks.isWidgetFeed("https://evil.test/api/widget/attention", SERVER));
        assertFalse(GlassLinks.isWidgetFeed(SERVER + "/api/glass", SERVER));
        assertFalse(GlassLinks.isWidgetFeed(SERVER + "/api/widget/attention?next=https://evil.test", SERVER));
        assertFalse(GlassLinks.isWidgetFeed("http://glass.lobstah.dev/api/widget/attention", SERVER));
    }

    @Test
    public void sendsSharesOnlyToThisGlassHelm() {
        assertTrue(GlassLinks.isHelmMessages(SERVER + "/api/helm/messages", SERVER));
        assertFalse(GlassLinks.isHelmMessages("https://evil.test/api/helm/messages", SERVER));
        assertFalse(GlassLinks.isHelmMessages(SERVER + "/api/glass/threads", SERVER));
        assertFalse(GlassLinks.isHelmMessages(SERVER + "/api/helm/messages?grounds=away", SERVER));
    }

    @Test
    public void opensShortcutsOnDeckAndTheHelmMessageOfThisGlass() {
        assertEquals(SERVER + "/#deck", GlassLinks.shortcutRoute(GlassLinks.DECK_SHORTCUT, SERVER));
        assertEquals(SERVER + "/#message", GlassLinks.shortcutRoute(GlassLinks.MESSAGE_HELM_SHORTCUT, SERVER + "/"));
        assertEquals("http://localhost:8789/#deck", GlassLinks.shortcutRoute(GlassLinks.DECK_SHORTCUT, "http://localhost:8789"));
        assertNull(GlassLinks.shortcutRoute("android.intent.action.VIEW", SERVER));
        assertNull(GlassLinks.shortcutRoute(GlassLinks.DECK_SHORTCUT, null));
        assertEquals(SERVER + "/#message", GlassLinks.appRoute(GlassLinks.shortcutRoute(GlassLinks.MESSAGE_HELM_SHORTCUT, SERVER), SERVER));
    }
}
