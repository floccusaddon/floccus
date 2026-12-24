package org.handmadeideas.floccus;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Iterator;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.TimeUnit;

import okhttp3.Call;
import okhttp3.Callback;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.ResponseBody;

/**
 * HTTP requests with the WebDAV methods (PROPFIND, MKCOL, ...).
 *
 * CapacitorHttp sends everything through HttpURLConnection, whose
 * setRequestMethod() throws a ProtocolException for any method but GET, POST,
 * HEAD, OPTIONS, PUT, DELETE and TRACE, and the WebView's own fetch is held to
 * CORS, which WebDAV servers rarely answer. OkHttp sends any method. The
 * WebDAV adapter uses this on Android only, for the backups of the bookmarks
 * file (listing their folder, creating it).
 */
@CapacitorPlugin(name = "WebDavHttp")
public class WebDavHttpPlugin extends Plugin {

    // OkHttp refuses a request without a body for these
    private static final Set<String> METHODS_WITH_BODY = new HashSet<>(Arrays.asList(
        "POST", "PUT", "PATCH", "PROPPATCH", "REPORT"
    ));

    private final OkHttpClient client = new OkHttpClient.Builder()
        .connectTimeout(30, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .writeTimeout(60, TimeUnit.SECONDS)
        .build();

    @PluginMethod
    public void request(PluginCall call) {
        String url = call.getString("url");
        if (url == null) {
            call.reject("url is required");
            return;
        }
        String method = call.getString("method", "GET").toUpperCase(Locale.ROOT);
        JSObject headers = call.getObject("headers", new JSObject());
        String data = call.getString("data");
        boolean disableRedirects = Boolean.TRUE.equals(call.getBoolean("disableRedirects", false));

        Request.Builder builder = new Request.Builder();
        String contentType = null;
        try {
            builder.url(url);
            Iterator<String> names = headers.keys();
            while (names.hasNext()) {
                String name = names.next();
                String value = headers.getString(name);
                if (value == null) {
                    continue;
                }
                if (name.equalsIgnoreCase("Content-Type")) {
                    contentType = value;
                }
                builder.header(name, value);
            }
            RequestBody body = null;
            if (data != null || METHODS_WITH_BODY.contains(method)) {
                byte[] bytes = data != null ? data.getBytes(StandardCharsets.UTF_8) : new byte[0];
                body = RequestBody.create(bytes, contentType != null ? MediaType.parse(contentType) : null);
            }
            builder.method(method, body);
        } catch (IllegalArgumentException e) {
            call.reject(e.getMessage());
            return;
        }

        OkHttpClient requestClient = client.newBuilder()
            .followRedirects(!disableRedirects)
            .followSslRedirects(!disableRedirects)
            .build();
        requestClient.newCall(builder.build()).enqueue(new Callback() {
            @Override
            public void onFailure(Call request, IOException e) {
                call.reject(e.getMessage(), "NETWORK_ERROR", e);
            }

            @Override
            public void onResponse(Call request, Response response) {
                try (ResponseBody responseBody = response.body()) {
                    JSObject responseHeaders = new JSObject();
                    for (String name : response.headers().names()) {
                        responseHeaders.put(name, response.header(name));
                    }
                    JSObject result = new JSObject();
                    result.put("status", response.code());
                    result.put("headers", responseHeaders);
                    result.put("data", responseBody != null ? responseBody.string() : "");
                    call.resolve(result);
                } catch (IOException e) {
                    call.reject(e.getMessage(), "NETWORK_ERROR", e);
                }
            }
        });
    }
}
