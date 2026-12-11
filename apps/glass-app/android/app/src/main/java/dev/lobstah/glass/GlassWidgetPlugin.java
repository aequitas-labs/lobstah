package dev.lobstah.glass;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "GlassWidget")
public class GlassWidgetPlugin extends Plugin {
    @PluginMethod
    public void connect(PluginCall call) {
        String token = call.getString("token");
        String feed = call.getString("feed");
        if (token == null || !token.startsWith(GlassWidgetFeed.TOKEN_PREFIX) || !GlassLinks.isWidgetFeed(feed, getBridge().getServerUrl())) {
            call.reject("The widget reads only this glass's attention feed.");
            return;
        }
        GlassWidgetFeed.connect(getContext(), token, feed);
        GlassWidgetProvider.refreshAll(getContext());
        call.resolve();
    }

    @PluginMethod
    public void disconnect(PluginCall call) {
        GlassWidgetFeed.disconnect(getContext());
        GlassWidgetProvider.refreshAll(getContext());
        call.resolve();
    }

    @PluginMethod
    public void refresh(PluginCall call) {
        GlassWidgetProvider.refreshAll(getContext());
        call.resolve();
    }
}
