package dev.lobstah.glass.fixture;

import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.os.Build;
import android.view.Window;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "GeometryChrome")
public class GeometryChromePlugin extends Plugin {
    @PluginMethod
    public void setReading(PluginCall call) {
        Boolean reading = call.getBoolean("reading");
        if (reading == null) {
            call.reject("A reading surface is required.");
            return;
        }
        getActivity().runOnUiThread(() -> {
            Window window = getActivity().getWindow();
            window.setBackgroundDrawable(new ColorDrawable(reading ? Color.rgb(14, 17, 22) : Color.rgb(22, 27, 34)));
            window.setNavigationBarColor(Color.TRANSPARENT);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                window.setNavigationBarContrastEnforced(false);
            }
            call.resolve();
        });
    }
}
