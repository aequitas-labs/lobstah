package dev.lobstah.glass;

import android.net.Uri;
import androidx.browser.customtabs.CustomTabsIntent;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "GlassPasskeys")
public class GlassPasskeysPlugin extends Plugin {
    @PluginMethod
    public void status(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            JSObject result = new JSObject();
            result.put("available", GlassPasskeys.enableForApp(getBridge().getWebView().getSettings()));
            call.resolve(result);
        });
    }

    @PluginMethod
    public void openInBrowser(PluginCall call) {
        String url = call.getString("url");
        if (!GlassLinks.isPairingPage(url, getBridge().getServerUrl())) {
            call.reject("Only this glass's pairing page opens in the browser.");
            return;
        }
        getActivity().runOnUiThread(() -> {
            new CustomTabsIntent.Builder().setShowTitle(true).build().launchUrl(getActivity(), Uri.parse(url));
            call.resolve(new JSObject());
        });
    }
}
