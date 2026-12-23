package br.ufpi.monolith.a36;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.content.pm.ApplicationInfo;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.provider.AlarmClock;
import android.provider.MediaStore;
import android.util.Log;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import androidx.activity.OnBackPressedCallback;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.annotation.Nullable;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.content.FileProvider;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.webkit.WebViewAssetLoader;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Iterator;
import java.util.Locale;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

public class MainActivity extends AppCompatActivity {

    private static final String TAG = "MonolithA36";
    private static final String APP_ENTRY_URL = "https://appassets.androidplatform.net/assets/www/index.html";
    private static final int HTTP_TIMEOUT_MS = 15000;

    // A photo upload must not hold up a state poll or a launcher action.
    private final ThreadPoolExecutor requests = new ThreadPoolExecutor(
            2, 2, 0L, TimeUnit.MILLISECONDS, new ArrayBlockingQueue<>(3));
    private WebView webView;
    @Nullable
    private ValueCallback<Uri[]> filePathCallback;
    @Nullable
    private Uri pendingCameraPhotoUri;
    private ActivityResultLauncher<Intent> fileChooserLauncher;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(@Nullable Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        getWindow().setStatusBarColor(Color.BLACK);
        getWindow().setNavigationBarColor(Color.BLACK);
        getWindow().getDecorView().setBackgroundColor(Color.BLACK);

        fileChooserLauncher = registerForActivityResult(
            new ActivityResultContracts.StartActivityForResult(),
            result -> {
                if (filePathCallback == null) {
                    return;
                }
                Uri[] results = null;
                if (result.getResultCode() == Activity.RESULT_OK) {
                    Intent data = result.getData();
                    if (data != null && data.getData() != null) {
                        results = new Uri[] { data.getData() };
                    } else if (data != null && data.getClipData() != null && data.getClipData().getItemCount() > 0) {
                        results = new Uri[] { data.getClipData().getItemAt(0).getUri() };
                    } else if (pendingCameraPhotoUri != null) {
                        results = new Uri[] { pendingCameraPhotoUri };
                    }
                }
                filePathCallback.onReceiveValue(results);
                filePathCallback = null;
                pendingCameraPhotoUri = null;
            }
        );

        if ((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0) {
            WebView.setWebContentsDebuggingEnabled(true);
        }

        webView = new WebView(this);
        webView.setBackgroundColor(Color.BLACK);

        final WebViewAssetLoader assetLoader = new WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this))
            .build();

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(true);
        settings.setMediaPlaybackRequiresUserGesture(false);

        webView.setWebViewClient(new WebViewClient() {
            @Nullable
            @Override
            public WebResourceResponse shouldInterceptRequest(
                WebView view,
                WebResourceRequest request
            ) {
                return assetLoader.shouldInterceptRequest(request.getUrl());
            }
        });
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage consoleMessage) {
                Log.d(
                    TAG,
                    consoleMessage.messageLevel()
                        + " [" + consoleMessage.sourceId()
                        + ":" + consoleMessage.lineNumber()
                        + "] " + consoleMessage.message()
                );
                return super.onConsoleMessage(consoleMessage);
            }

            @Override
            public boolean onShowFileChooser(
                WebView view,
                ValueCallback<Uri[]> callback,
                FileChooserParams fileChooserParams
            ) {
                if (filePathCallback != null) {
                    filePathCallback.onReceiveValue(null);
                    filePathCallback = null;
                }
                filePathCallback = callback;
                pendingCameraPhotoUri = null;

                Intent contentIntent = new Intent(Intent.ACTION_GET_CONTENT);
                contentIntent.addCategory(Intent.CATEGORY_OPENABLE);
                contentIntent.setType("image/*");

                Intent captureIntent = createCameraCaptureIntent();

                Intent chooser = Intent.createChooser(contentIntent, "Select Study Photo");
                if (captureIntent != null) {
                    chooser.putExtra(Intent.EXTRA_INITIAL_INTENTS, new Intent[] { captureIntent });
                }

                try {
                    fileChooserLauncher.launch(chooser);
                    return true;
                } catch (ActivityNotFoundException ex) {
                    if (filePathCallback != null) {
                        filePathCallback.onReceiveValue(null);
                        filePathCallback = null;
                    }
                    pendingCameraPhotoUri = null;
                    return false;
                }
            }
        });

        webView.addJavascriptInterface(new MonolithAndroidBridge(), "MonolithAndroid");
        setContentView(webView);

        ViewCompat.setOnApplyWindowInsetsListener(webView, (view, windowInsets) -> {
            Insets insets = windowInsets.getInsets(
                WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout()
            );
            view.setPadding(insets.left, insets.top, insets.right, insets.bottom);
            return windowInsets;
        });
        ViewCompat.requestApplyInsets(webView);

        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (webView != null && webView.canGoBack()) {
                    webView.goBack();
                } else {
                    setEnabled(false);
                    getOnBackPressedDispatcher().onBackPressed();
                }
            }
        });

        webView.loadUrl(APP_ENTRY_URL);
    }

    @Nullable
    private Intent createCameraCaptureIntent() {
        try {
            File cameraDir = new File(getCacheDir(), "camera");
            if (!cameraDir.exists() && !cameraDir.mkdirs()) {
                return null;
            }
            String stamp = new SimpleDateFormat("yyyyMMdd_HHmmss", Locale.US).format(new Date());
            File photoFile = File.createTempFile("monolith_" + stamp + "_", ".jpg", cameraDir);
            Uri photoUri = FileProvider.getUriForFile(
                this,
                getPackageName() + ".fileprovider",
                photoFile
            );
            pendingCameraPhotoUri = photoUri;

            Intent captureIntent = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
            captureIntent.putExtra(MediaStore.EXTRA_OUTPUT, photoUri);
            captureIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
            return captureIntent;
        } catch (IOException | IllegalArgumentException ex) {
            pendingCameraPhotoUri = null;
            return null;
        }
    }

    private void safeStartActivity(Intent intent) {
        try {
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(intent);
        } catch (ActivityNotFoundException ignored) {
            // Gracefully ignore missing handler apps on device.
        }
    }

    private static String readStream(@Nullable InputStream stream) throws IOException {
        if (stream == null) {
            return "";
        }
        StringBuilder sb = new StringBuilder();
        try (BufferedReader reader = new BufferedReader(new InputStreamReader(stream, StandardCharsets.UTF_8))) {
            char[] buf = new char[4096];
            int len;
            while ((len = reader.read(buf)) != -1) {
                sb.append(buf, 0, len);
            }
        }
        return sb.toString();
    }

    @Override
    protected void onDestroy() {
        requests.shutdownNow();
        if (webView != null) {
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    public final class MonolithAndroidBridge {

        @JavascriptInterface
        public void httpRequestAsync(String id, String method, String urlString,
                                     String headersJson, String body) {
            try {
                requests.execute(() -> deliver(id, httpRequest(method, urlString, headersJson, body)));
            } catch (RejectedExecutionException busy) {
                deliver(id, "{\"ok\":false,\"status\":0,\"error\":\"Network busy. Please retry.\"}");
            }
        }

        private void deliver(String id, String response) {
            runOnUiThread(() -> {
                if (webView == null || isDestroyed() || isFinishing()) return;
                webView.evaluateJavascript("window.monolithHttpResult && window.monolithHttpResult("
                        + JSONObject.quote(id) + "," + JSONObject.quote(response) + ")", null);
            });
        }

        @JavascriptInterface
        public String httpRequest(String method, String urlString, String headersJson, String body) {
            HttpURLConnection conn = null;
            JSONObject result = new JSONObject();
            try {
                URL url = new URL(urlString);
                conn = (HttpURLConnection) url.openConnection();
                String upperMethod = (method == null || method.isEmpty()) ? "GET" : method.toUpperCase(Locale.US);
                conn.setRequestMethod(upperMethod);
                int timeout = url.getPath().equals("/sync/attachment") ? HTTP_TIMEOUT_MS : 4000;
                conn.setConnectTimeout(timeout);
                conn.setReadTimeout(timeout);
                conn.setUseCaches(false);

                if (headersJson != null && !headersJson.isEmpty()) {
                    JSONObject headers = new JSONObject(headersJson);
                    Iterator<String> keys = headers.keys();
                    while (keys.hasNext()) {
                        String key = keys.next();
                        String value = headers.optString(key, "");
                        if (!key.isEmpty()) {
                            conn.setRequestProperty(key, value);
                        }
                    }
                }

                if ("POST".equals(upperMethod) && body != null && !body.isEmpty()) {
                    conn.setDoOutput(true);
                    byte[] payload = body.getBytes(StandardCharsets.UTF_8);
                    conn.setFixedLengthStreamingMode(payload.length);
                    try (OutputStream os = conn.getOutputStream()) {
                        os.write(payload);
                        os.flush();
                    }
                }

                int status = conn.getResponseCode();
                boolean ok = status >= 200 && status < 300;
                InputStream stream = ok ? conn.getInputStream() : conn.getErrorStream();
                String responseBody = readStream(stream);

                result.put("ok", ok);
                result.put("status", status);
                result.put("body", responseBody);
            } catch (Exception ex) {
                try {
                    result.put("ok", false);
                    result.put("status", 0);
                    result.put("body", "");
                    result.put("error", ex.getMessage() != null ? ex.getMessage() : "HTTP request failed");
                } catch (Exception ignored) {
                    return "{\"ok\":false,\"status\":0,\"body\":\"\",\"error\":\"HTTP request failed\"}";
                }
            } finally {
                if (conn != null) {
                    conn.disconnect();
                }
            }
            return result.toString();
        }

        @JavascriptInterface
        public void openDialer() {
            runOnUiThread(() -> safeStartActivity(new Intent(Intent.ACTION_DIAL)));
        }

        @JavascriptInterface
        public void openSms() {
            runOnUiThread(() -> {
                Intent intent = new Intent(Intent.ACTION_SENDTO, Uri.parse("smsto:"));
                safeStartActivity(intent);
            });
        }

        @JavascriptInterface
        public void openAlarms() {
            runOnUiThread(() -> safeStartActivity(new Intent(AlarmClock.ACTION_SHOW_ALARMS)));
        }

        @JavascriptInterface
        public void openVideoRecorder() {
            runOnUiThread(() -> {
                Intent capture = new Intent(MediaStore.ACTION_VIDEO_CAPTURE);
                capture.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                try {
                    startActivity(capture);
                } catch (ActivityNotFoundException ex) {
                    Intent fallback = new Intent(MediaStore.INTENT_ACTION_VIDEO_CAMERA);
                    safeStartActivity(fallback);
                }
            });
        }

        @JavascriptInterface
        public void setKeepScreenOn(boolean enabled) {
            runOnUiThread(() -> {
                if (enabled) {
                    getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                } else {
                    getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                }
            });
        }

        @JavascriptInterface
        public void setOrientationLock(String mode) {
            runOnUiThread(() -> {
                String normalized = mode == null ? "unlocked" : mode.trim().toLowerCase(Locale.US);
                switch (normalized) {
                    case "portrait":
                        setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_PORTRAIT);
                        break;
                    case "landscape":
                        setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE);
                        break;
                    default:
                        setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
                        break;
                }
            });
        }
    }
}
