package dev.lobstah.glass;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "GlassShare")
public class GlassSharePlugin extends Plugin {
    @PluginMethod
    public void connect(PluginCall call) {
        String token = call.getString("token");
        String messages = call.getString("messages");
        if (token == null || !token.startsWith(GlassHelmMessages.TOKEN_PREFIX) || !GlassLinks.isHelmMessages(messages, getBridge().getServerUrl())) {
            call.reject("Sharing sends only to this glass's helm.");
            return;
        }
        GlassHelmMessages.connect(getContext(), token, messages);
        call.resolve();
    }

    @PluginMethod
    public void disconnect(PluginCall call) {
        GlassHelmMessages.disconnect(getContext());
        call.resolve();
    }
}
