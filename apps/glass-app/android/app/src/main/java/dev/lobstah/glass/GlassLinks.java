package dev.lobstah.glass;

import java.net.URI;
import java.net.URISyntaxException;
import java.util.Objects;
import java.util.Set;
import java.util.regex.Pattern;

public final class GlassLinks {
    static final String SIGN_IN_BEGIN_PATH = "/app-auth/begin";
    static final String SIGN_IN_RETURN_PATH = "/app-auth/return";
    static final String PAIRING_PATH = "/passkey";
    static final String WIDGET_FEED_PATH = "/api/widget/attention";
    static final String HELM_MESSAGES_PATH = "/api/helm/messages";
    static final String DECK_SHORTCUT = "dev.lobstah.glass.OPEN_DECK";
    static final String MESSAGE_HELM_SHORTCUT = "dev.lobstah.glass.MESSAGE_HELM";
    private static final Set<String> APP_PATHS = Set.of("/", "/device", PAIRING_PATH, SIGN_IN_RETURN_PATH);
    private static final Pattern REPORT_PATH = Pattern.compile("^/report/[A-Za-z0-9._%-]{1,300}$");

    private GlassLinks() {}

    public static String appRoute(String link, String serverUrl) {
        URI uri = sameOrigin(link, serverUrl);
        if (uri == null) return null;
        String path = uri.getRawPath() == null || uri.getRawPath().isEmpty() ? "/" : uri.getRawPath();
        if (path.contains("..") || !(APP_PATHS.contains(path) || REPORT_PATH.matcher(path).matches())) return null;
        return uri.toString();
    }

    public static boolean isSignInStart(String link, String serverUrl) {
        URI uri = sameOrigin(link, serverUrl);
        return uri != null && SIGN_IN_BEGIN_PATH.equals(uri.getRawPath());
    }

    public static boolean isPairingPage(String link, String serverUrl) {
        URI uri = sameOrigin(link, serverUrl);
        return uri != null && PAIRING_PATH.equals(uri.getRawPath());
    }

    public static boolean isWidgetFeed(String link, String serverUrl) {
        URI uri = sameOrigin(link, serverUrl);
        return uri != null && WIDGET_FEED_PATH.equals(uri.getRawPath()) && uri.getRawQuery() == null && uri.getRawFragment() == null;
    }

    public static boolean isHelmMessages(String link, String serverUrl) {
        URI uri = sameOrigin(link, serverUrl);
        return uri != null && HELM_MESSAGES_PATH.equals(uri.getRawPath()) && uri.getRawQuery() == null && uri.getRawFragment() == null;
    }

    public static String shortcutRoute(String action, String serverUrl) {
        String fragment = DECK_SHORTCUT.equals(action) ? "#deck" : MESSAGE_HELM_SHORTCUT.equals(action) ? "#message" : null;
        URI server = sameOrigin(serverUrl, serverUrl);
        if (fragment == null || server == null) return null;
        return server.getScheme() + "://" + server.getRawAuthority() + "/" + fragment;
    }

    private static URI sameOrigin(String link, String serverUrl) {
        if (link == null || serverUrl == null) return null;
        try {
            URI uri = new URI(link);
            URI server = new URI(serverUrl);
            if (uri.getRawUserInfo() != null || uri.getHost() == null) return null;
            boolean sameOrigin = Objects.equals(uri.getScheme(), server.getScheme())
                && uri.getHost().equalsIgnoreCase(server.getHost())
                && effectivePort(uri) == effectivePort(server);
            return sameOrigin ? uri : null;
        } catch (URISyntaxException e) {
            return null;
        }
    }

    private static int effectivePort(URI uri) {
        if (uri.getPort() != -1) return uri.getPort();
        return "https".equals(uri.getScheme()) ? 443 : "http".equals(uri.getScheme()) ? 80 : -1;
    }
}
