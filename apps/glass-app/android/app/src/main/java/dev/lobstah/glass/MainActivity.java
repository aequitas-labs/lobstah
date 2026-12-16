package dev.lobstah.glass;

import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;
import android.content.Intent;
import android.webkit.CookieManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebView;
import android.graphics.Color;
import android.os.Bundle;
import android.os.Build;
import androidx.activity.OnBackPressedCallback;
import androidx.appcompat.app.AppCompatDelegate;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;

public class MainActivity extends BridgeActivity {
    private static final String RESTORED_ROUTE = "glass-route";
    private String routeAfterRendererLoss;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        AppCompatDelegate.setDefaultNightMode(AppCompatDelegate.MODE_NIGHT_YES);
        registerPlugin(GeometryChromePlugin.class);
        registerPlugin(GlassSignInPlugin.class);
        registerPlugin(GlassPasskeysPlugin.class);
        registerPlugin(GlassShellPlugin.class);
        registerPlugin(GlassWidgetPlugin.class);
        registerPlugin(GlassSharePlugin.class);
        super.onCreate(savedInstanceState);
        GlassPasskeys.enableForApp(getBridge().getWebView().getSettings());
        GlassNotifications.ensureDecisionChannel(this);
        getBridge().addWebViewListener(new WebViewListener() {
            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                routeAfterRendererLoss = view.getUrl();
                runOnUiThread(MainActivity.this::recreate);
                return true;
            }
        });
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        getWindow().setStatusBarColor(Color.TRANSPARENT);
        getWindow().setNavigationBarColor(Color.TRANSPARENT);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            getWindow().setNavigationBarContrastEnforced(false);
        }
        WindowInsetsControllerCompat bars = new WindowInsetsControllerCompat(getWindow(), getWindow().getDecorView());
        bars.setAppearanceLightStatusBars(false);
        bars.setAppearanceLightNavigationBars(false);
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (getBridge().getWebView().canGoBack()) {
                    getBridge().getWebView().goBack();
                } else {
                    moveTaskToBack(true);
                }
            }
        });
        if (savedInstanceState == null) openGlassLink(getIntent());
        else openGlassRoute(savedInstanceState.getString(RESTORED_ROUTE));
    }

    @Override
    public void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        String route = routeAfterRendererLoss != null ? routeAfterRendererLoss : getBridge().getWebView().getUrl();
        if (route != null) outState.putString(RESTORED_ROUTE, route);
    }

    @Override
    public void onPause() {
        super.onPause();
        CookieManager.getInstance().flush();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        openGlassLink(intent);
    }

    private void openGlassLink(Intent intent) {
        if (intent == null) return;
        String shortcut = GlassLinks.shortcutRoute(intent.getAction(), getBridge().getServerUrl());
        if (shortcut != null) openGlassRoute(shortcut);
        else if (Intent.ACTION_VIEW.equals(intent.getAction()) && intent.getData() != null) openGlassRoute(intent.getData().toString());
    }

    private void openGlassRoute(String link) {
        String route = GlassLinks.appRoute(link, getBridge().getServerUrl());
        if (route != null) getBridge().getWebView().loadUrl(route);
    }
}
