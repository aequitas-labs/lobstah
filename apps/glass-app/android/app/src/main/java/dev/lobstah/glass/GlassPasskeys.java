package dev.lobstah.glass;

import android.webkit.WebSettings;
import androidx.webkit.WebSettingsCompat;
import androidx.webkit.WebViewFeature;

final class GlassPasskeys {
    private GlassPasskeys() {}

    static boolean enableForApp(WebSettings settings) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_AUTHENTICATION)) return false;
        WebSettingsCompat.setWebAuthenticationSupport(settings, WebSettingsCompat.WEB_AUTHENTICATION_SUPPORT_FOR_APP);
        return WebSettingsCompat.getWebAuthenticationSupport(settings) == WebSettingsCompat.WEB_AUTHENTICATION_SUPPORT_FOR_APP;
    }
}
