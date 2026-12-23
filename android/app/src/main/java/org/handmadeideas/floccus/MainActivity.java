package org.handmadeideas.floccus;

import android.content.Intent;
import android.os.Bundle;
import android.webkit.WebSettings;

import java.util.regex.Matcher;
import java.util.regex.Pattern;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // Plugins of the app itself have to be registered before the bridge starts
        registerPlugin(WebDavHttpPlugin.class);
        super.onCreate(savedInstanceState);

        // Our bundle needs a WebView that can at least parse ES2020 (see
        // android.minWebViewVersion in capacitor.config.json). On an older one it
        // throws a SyntaxError before anything runs -- including the code that
        // hides the splash screen -- so the app would sit on the splash forever.
        // Capacitor only logs this to Logcat and keeps loading the app anyway,
        // and the page behind server.errorPath gets no bridge injected, so it
        // could not hide the splash either. Bail out to a native screen instead.
        if (bridge != null && !bridge.isMinimumWebViewInstalled() && !engineIsRecentEnough()) {
            startActivity(new Intent(this, WebViewErrorActivity.class));
            finish();
        }
    }

    /**
     * Capacitor judges the WebView by the versionName of its package, which some
     * WebView builds don't set to the Chromium version: /e/OS's reports "1.0.0"
     * while being a current Chromium. The user agent carries the version of the
     * engine actually running, so give that the final say when the package
     * looks too old.
     */
    private boolean engineIsRecentEnough() {
        int engineVersion = getChromiumMajorVersion(this);
        return engineVersion > 0 && engineVersion >= bridge.getConfig().getMinWebViewVersion();
    }

    /**
     * The major Chromium version from the WebView's user agent ("Chrome/123..."),
     * or 0 if it can't be determined.
     */
    static int getChromiumMajorVersion(android.content.Context context) {
        try {
            String userAgent = WebSettings.getDefaultUserAgent(context);
            Matcher matcher = Pattern.compile("Chrome/(\\d+)").matcher(userAgent);
            if (matcher.find()) {
                return Integer.parseInt(matcher.group(1));
            }
        } catch (Exception ignored) {
            // No usable WebView at all
        }
        return 0;
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        this.handleIntent(intent);
    }

    private void handleIntent(Intent intent) {
        String action = intent.getAction();
        String type = intent.getType();
        if (Intent.ACTION_SEND.equals(action) && type != null) {
            bridge.getActivity().setIntent(intent);
            bridge.eval("window.dispatchEvent(new Event('sendIntentReceived'))", s -> {
                // no op
            });
        }
    }
}
