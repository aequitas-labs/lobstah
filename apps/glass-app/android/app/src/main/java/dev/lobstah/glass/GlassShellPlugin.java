package dev.lobstah.glass;

import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.ArrayList;
import java.util.List;

@CapacitorPlugin(name = "GlassShell")
public class GlassShellPlugin extends Plugin {
    static final int BRIDGE_VERSION = 1;
    static final List<String> CAPABILITIES = List.of("sign-in", "passkeys", "reading-surface", "widget", "share", "shortcuts");

    @PluginMethod
    public void info(PluginCall call) {
        try {
            PackageInfo installed = getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0);
            JSObject info = new JSObject();
            info.put("shellVersion", installed.versionName);
            info.put("shellBuild", String.valueOf(installed.getLongVersionCode()));
            info.put("bridgeVersion", BRIDGE_VERSION);
            List<String> capabilities = new ArrayList<>(CAPABILITIES);
            if (firebaseConfigured()) capabilities.add("push");
            info.put("capabilities", new JSArray(capabilities));
            call.resolve(info);
        } catch (PackageManager.NameNotFoundException e) {
            call.reject("The app's version is unavailable.");
        }
    }

    private boolean firebaseConfigured() {
        return getContext().getResources().getIdentifier("google_app_id", "string", getContext().getPackageName()) != 0;
    }
}
