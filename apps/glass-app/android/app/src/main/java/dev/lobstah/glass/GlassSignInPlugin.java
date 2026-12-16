package dev.lobstah.glass;

import android.net.Uri;
import androidx.browser.customtabs.CustomTabsIntent;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "GlassSignIn")
public class GlassSignInPlugin extends Plugin {
    @PluginMethod
    public void open(PluginCall call) {
        String url = call.getString("url");
        if (!GlassLinks.isSignInStart(url, getBridge().getServerUrl())) {
            call.reject("Sign-in must start on this glass.");
            return;
        }
        getActivity().runOnUiThread(() -> {
            CustomTabsIntent tab = new CustomTabsIntent.Builder().setShowTitle(true).build();
            tab.launchUrl(getActivity(), Uri.parse(url));
            call.resolve(new JSObject());
        });
    }
}
