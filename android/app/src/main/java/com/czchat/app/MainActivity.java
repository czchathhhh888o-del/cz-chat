package com.czchat.app;

import android.Manifest;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import androidx.activity.OnBackPressedCallback;
import androidx.browser.customtabs.CustomTabsIntent;
import androidx.core.app.ActivityCompat;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.BridgeActivity;
import com.google.android.gms.auth.api.signin.GoogleSignIn;
import com.google.android.gms.auth.api.signin.GoogleSignInAccount;
import com.google.android.gms.auth.api.signin.GoogleSignInClient;
import com.google.android.gms.auth.api.signin.GoogleSignInOptions;
import com.google.android.gms.common.api.ApiException;
import com.google.android.gms.tasks.Task;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {
    private static final int RC_GOOGLE_SIGN_IN = 9401;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private ServerSocket authServerSocket;
    private Thread authServerThread;
    private volatile boolean authInProgress = false;
    private volatile boolean authCompleted = false;
    private volatile boolean nativeSheetActive = false;
    private String pendingFirebaseConfigJson = "{}";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        Window window = getWindow();
        if (window != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            window.setStatusBarColor(Color.parseColor("#0A0A0C"));
            window.setNavigationBarColor(Color.parseColor("#070709"));
        }
        if (this.bridge != null && this.bridge.getWebView() != null) {
            this.bridge.getWebView().addJavascriptInterface(new NativeAuthBridge(), "CZNativeAuth");
        }
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (MainActivity.this.bridge != null && MainActivity.this.bridge.getWebView() != null) {
                    MainActivity.this.bridge.getWebView().evaluateJavascript(
                        "(function(){try{return Boolean(window.__czHandleAndroidBack&&window.__czHandleAndroidBack());}catch(e){return false;}})()",
                        result -> {
                            if ("true".equals(result)) {
                                return;
                            }
                            setEnabled(false);
                            getOnBackPressedDispatcher().onBackPressed();
                            setEnabled(true);
                        }
                    );
                } else {
                    setEnabled(false);
                    getOnBackPressedDispatcher().onBackPressed();
                    setEnabled(true);
                }
            }
        });
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == RC_GOOGLE_SIGN_IN) {
            nativeSheetActive = false;
            handleNativeGoogleSignInResult(data);
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (intent != null && intent.getData() != null) {
            Uri data = intent.getData();
            if ("czchat".equals(data.getScheme()) && "auth".equals(data.getHost())) {
                String status = data.getQueryParameter("status");
                if ("cancelled".equals(status) && authInProgress && !authCompleted) {
                    authInProgress = false;
                    authCompleted = true;
                    deliverAuthToWebView("{\"cancelled\":true}");
                    closeAuthServer();
                }
            }
        }
    }

    @Override
    public void onResume() {
        super.onResume();
        if (!nativeSheetActive && authInProgress && !authCompleted) {
            mainHandler.postDelayed(() -> {
                if (!nativeSheetActive && authInProgress && !authCompleted) {
                    authInProgress = false;
                    deliverAuthToWebView("{\"cancelled\":true}");
                    closeAuthServer();
                }
            }, 900);
        }
    }

    @Override
    public void onDestroy() {
        closeAuthServer();
        super.onDestroy();
    }

    private class NativeAuthBridge {
        private int notifySeq = 1000;

        @JavascriptInterface
        public boolean isAvailable() {
            return true;
        }

        @JavascriptInterface
        public void startGoogleSignIn(final String firebaseConfigJson) {
            mainHandler.post(() -> beginGoogleSignIn(firebaseConfigJson));
        }

        @JavascriptInterface
        public void signOutGoogle(final String firebaseConfigJson) {
            mainHandler.post(() -> performNativeGoogleSignOut(firebaseConfigJson));
        }

        @JavascriptInterface
        public void setSecureScreen(final boolean enabled) {
            mainHandler.post(() -> {
                Window window = getWindow();
                if (window != null) {
                    if (enabled) {
                        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE);
                    } else {
                        window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
                    }
                }
            });
        }

        @JavascriptInterface
        public void requestNotificationPermission() {
            mainHandler.post(() -> {
                if (Build.VERSION.SDK_INT >= 33) {
                    if (ContextCompat.checkSelfPermission(MainActivity.this, Manifest.permission.POST_NOTIFICATIONS)
                        != PackageManager.PERMISSION_GRANTED) {
                        ActivityCompat.requestPermissions(
                            MainActivity.this,
                            new String[]{Manifest.permission.POST_NOTIFICATIONS},
                            9402
                        );
                    }
                }
            });
        }

        @JavascriptInterface
        public void showNotification(final String title, final String body) {
            mainHandler.post(() -> postLocalNotification(title, body, ++notifySeq));
        }
    }

    private void postLocalNotification(String title, String body, int notifyId) {
        try {
            if (Build.VERSION.SDK_INT >= 33 &&
                ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                    != PackageManager.PERMISSION_GRANTED) {
                return;
            }
            NotificationManager manager = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            if (manager == null) return;
            String channelId = "cz_chat_alerts";
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                NotificationChannel channel = new NotificationChannel(
                    channelId,
                    "CZ Chat Messages & Calls",
                    NotificationManager.IMPORTANCE_HIGH
                );
                channel.setDescription("Incoming CZ Chat messages and calls");
                channel.enableLights(true);
                channel.setLightColor(Color.parseColor("#D4AF37"));
                channel.enableVibration(true);
                manager.createNotificationChannel(channel);
            }
            Intent launchIntent = new Intent(this, MainActivity.class);
            launchIntent.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            int flags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                flags |= PendingIntent.FLAG_IMMUTABLE;
            }
            PendingIntent pendingIntent = PendingIntent.getActivity(this, 0, launchIntent, flags);
            NotificationCompat.Builder builder = new NotificationCompat.Builder(this, channelId)
                .setSmallIcon(getApplicationInfo().icon)
                .setContentTitle(title != null && !title.isEmpty() ? title : "CZ Chat")
                .setContentText(body != null ? body : "New message")
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setAutoCancel(true)
                .setContentIntent(pendingIntent);
            manager.notify(notifyId, builder.build());
        } catch (Exception ignored) {
        }
    }

    private void performNativeGoogleSignOut(final String firebaseConfigJson) {
        try {
            JSONObject cfg = new JSONObject(firebaseConfigJson != null ? firebaseConfigJson : "{}");
            String webClientId = cfg.optString("oAuthClientId", "").trim();
            GoogleSignInOptions.Builder builder = new GoogleSignInOptions.Builder(GoogleSignInOptions.DEFAULT_SIGN_IN)
                .requestEmail();
            if (!webClientId.isEmpty()) {
                builder.requestIdToken(webClientId);
            }
            GoogleSignIn.getClient(MainActivity.this, builder.build()).signOut();
        } catch (Exception ignored) {
        }
    }

    private void beginGoogleSignIn(final String firebaseConfigJson) {
        pendingFirebaseConfigJson = firebaseConfigJson != null ? firebaseConfigJson : "{}";
        authCompleted = false;
        authInProgress = false;

        try {
            JSONObject cfg = new JSONObject(pendingFirebaseConfigJson);
            String webClientId = cfg.optString("oAuthClientId", "").trim();
            if (!webClientId.isEmpty()) {
                nativeSheetActive = true;
                GoogleSignInOptions gso = new GoogleSignInOptions.Builder(GoogleSignInOptions.DEFAULT_SIGN_IN)
                    .requestIdToken(webClientId)
                    .requestEmail()
                    .build();
                GoogleSignInClient client = GoogleSignIn.getClient(MainActivity.this, gso);
                startActivityForResult(client.getSignInIntent(), RC_GOOGLE_SIGN_IN);
                return;
            }
        } catch (Exception ignored) {
            nativeSheetActive = false;
        }

        launchLoopbackGoogleSignIn(pendingFirebaseConfigJson);
    }

    private void handleNativeGoogleSignInResult(Intent data) {
        try {
            Task<GoogleSignInAccount> task = GoogleSignIn.getSignedInAccountFromIntent(data);
            GoogleSignInAccount account = task.getResult(ApiException.class);
            String idToken = account != null ? account.getIdToken() : null;
            if (idToken != null && !idToken.isEmpty()) {
                JSONObject ok = new JSONObject();
                ok.put("idToken", idToken);
                deliverAuthToWebView(ok.toString());
                return;
            }
            launchLoopbackGoogleSignIn(pendingFirebaseConfigJson);
        } catch (ApiException ex) {
            int code = ex.getStatusCode();
            // 12501 = user cancelled, 16 = cancelled
            if (code == 12501 || code == 16) {
                deliverAuthToWebView("{\"cancelled\":true}");
                return;
            }
            // DEVELOPER_ERROR (10) or Play Services fallback -> seamless Custom Tabs auth
            launchLoopbackGoogleSignIn(pendingFirebaseConfigJson);
        } catch (Exception ex) {
            launchLoopbackGoogleSignIn(pendingFirebaseConfigJson);
        }
    }

    private void launchLoopbackGoogleSignIn(final String firebaseConfigJson) {
        closeAuthServer();
        authInProgress = true;
        authCompleted = false;

        try {
            final ServerSocket server = new ServerSocket(0, 16, InetAddress.getByName("127.0.0.1"));
            authServerSocket = server;
            final int port = server.getLocalPort();
            final String htmlPage = buildAuthHtml(firebaseConfigJson);

            authServerThread = new Thread(() -> runAuthHttpServer(server, htmlPage), "cz-auth-http");
            authServerThread.setDaemon(true);
            authServerThread.start();

            String authUrl = "http://localhost:" + port + "/auth";
            CustomTabsIntent customTabsIntent = new CustomTabsIntent.Builder()
                .setShowTitle(true)
                .build();
            if (isPackageInstalled("com.android.chrome")) {
                customTabsIntent.intent.setPackage("com.android.chrome");
            }
            customTabsIntent.launchUrl(MainActivity.this, Uri.parse(authUrl));
        } catch (Exception ex) {
            authInProgress = false;
            try {
                JSONObject errObj = new JSONObject();
                errObj.put("error", ex.getMessage() != null ? ex.getMessage() : "Unable to start Google Sign-In.");
                deliverAuthToWebView(errObj.toString());
            } catch (Exception ignored) {
                deliverAuthToWebView("{\"error\":\"Unable to start Google Sign-In.\"}");
            }
            closeAuthServer();
        }
    }

    private boolean isPackageInstalled(String packageName) {
        try {
            getPackageManager().getPackageInfo(packageName, 0);
            return true;
        } catch (Exception ignored) {
            return false;
        }
    }

    private synchronized void closeAuthServer() {
        if (authServerSocket != null) {
            try {
                authServerSocket.close();
            } catch (Exception ignored) {
            }
            authServerSocket = null;
        }
        if (authServerThread != null) {
            authServerThread.interrupt();
            authServerThread = null;
        }
    }

    private void deliverAuthToWebView(final String jsonPayload) {
        mainHandler.post(() -> {
            if (this.bridge != null && this.bridge.getWebView() != null) {
                String js = "window.__onCZNativeGoogleAuth && window.__onCZNativeGoogleAuth("
                    + JSONObject.quote(jsonPayload)
                    + ");";
                this.bridge.getWebView().evaluateJavascript(js, null);
            }
        });
    }

    private void bringAppToForegroundAfterAuth() {
        mainHandler.post(() -> {
            try {
                Intent back = new Intent(MainActivity.this, MainActivity.class);
                back.setAction(Intent.ACTION_VIEW);
                back.setData(Uri.parse("czchat://auth?status=ok"));
                back.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
                startActivity(back);
            } catch (Exception ignored) {
            }
        });
    }

    private void runAuthHttpServer(final ServerSocket server, final String htmlPage) {
        while (!server.isClosed()) {
            try {
                final Socket client = server.accept();
                Thread worker = new Thread(() -> handleAuthClient(client, htmlPage), "cz-auth-conn");
                worker.setDaemon(true);
                worker.start();
            } catch (Exception ignored) {
                if (server.isClosed()) {
                    break;
                }
            }
        }
    }

    private void handleAuthClient(Socket client, String htmlPage) {
        try (Socket sock = client) {
            sock.setSoTimeout(5000);
            InputStream in = sock.getInputStream();
            OutputStream out = sock.getOutputStream();

            ByteArrayOutputStream headerBuf = new ByteArrayOutputStream();
            int prev3 = 0, prev2 = 0, prev1 = 0, b;
            while ((b = in.read()) != -1) {
                headerBuf.write(b);
                if (prev3 == '\r' && prev2 == '\n' && prev1 == '\r' && b == '\n') {
                    break;
                }
                prev3 = prev2;
                prev2 = prev1;
                prev1 = b;
                if (headerBuf.size() > 32768) {
                    break;
                }
            }

            String headerText = headerBuf.toString(StandardCharsets.US_ASCII.name());
            if (headerText.isEmpty()) {
                return;
            }

            String[] lines = headerText.split("\r\n");
            String requestLine = lines.length > 0 ? lines[0] : "";
            String[] parts = requestLine.split(" ");
            String method = parts.length > 0 ? parts[0].toUpperCase(Locale.US) : "GET";
            String reqPath = parts.length > 1 ? parts[1] : "/";

            int contentLength = 0;
            for (int i = 1; i < lines.length; i++) {
                String lower = lines[i].toLowerCase(Locale.US);
                if (lower.startsWith("content-length:")) {
                    try {
                        contentLength = Integer.parseInt(lines[i].substring(15).trim());
                    } catch (NumberFormatException ignored) {
                    }
                }
            }

            byte[] bodyBytes = new byte[Math.max(0, Math.min(contentLength, 65536))];
            int readTotal = 0;
            while (readTotal < bodyBytes.length) {
                int n = in.read(bodyBytes, readTotal, bodyBytes.length - readTotal);
                if (n == -1) break;
                readTotal += n;
            }
            String bodyText = new String(bodyBytes, 0, readTotal, StandardCharsets.UTF_8);

            if ("OPTIONS".equals(method)) {
                writeHttpResponse(out, 204, "text/plain", new byte[0]);
            } else if ("POST".equals(method) && reqPath.startsWith("/complete")) {
                writeHttpResponse(
                    out,
                    200,
                    "application/json; charset=utf-8",
                    "{\"ok\":true}".getBytes(StandardCharsets.UTF_8)
                );
                authCompleted = true;
                authInProgress = false;
                deliverAuthToWebView(bodyText.isEmpty() ? "{\"error\":\"Empty auth response.\"}" : bodyText);
                bringAppToForegroundAfterAuth();
                closeAuthServer();
            } else if ("GET".equals(method) && (reqPath.startsWith("/auth") || "/".equals(reqPath))) {
                writeHttpResponse(
                    out,
                    200,
                    "text/html; charset=utf-8",
                    htmlPage.getBytes(StandardCharsets.UTF_8)
                );
            } else {
                writeHttpResponse(out, 204, "text/plain", new byte[0]);
            }
        } catch (Exception ignored) {
        }
    }

    private void writeHttpResponse(OutputStream out, int status, String contentType, byte[] body) throws Exception {
        String statusText = status == 200 ? "OK" : (status == 204 ? "No Content" : "Bad Request");
        String headers = "HTTP/1.1 " + status + " " + statusText + "\r\n"
            + "Content-Type: " + contentType + "\r\n"
            + "Content-Length: " + body.length + "\r\n"
            + "Cache-Control: no-store, no-cache, must-revalidate\r\n"
            + "Connection: close\r\n\r\n";
        out.write(headers.getBytes(StandardCharsets.US_ASCII));
        if (body.length > 0) {
            out.write(body);
        }
        out.flush();
    }

    private String buildAuthHtml(String firebaseConfigJson) {
        String safeJson = (firebaseConfigJson != null && !firebaseConfigJson.isEmpty())
            ? firebaseConfigJson.replace("</", "<\\/")
            : "{}";

        return "<!doctype html>\n"
            + "<html lang=\"en\">\n"
            + "<head>\n"
            + "  <meta charset=\"utf-8\" />\n"
            + "  <meta name=\"viewport\" content=\"width=device-width, initial-scale=1.0\" />\n"
            + "  <title>CZ Chat — Google Sign-In</title>\n"
            + "  <link rel=\"modulepreload\" href=\"https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js\" />\n"
            + "  <link rel=\"modulepreload\" href=\"https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js\" />\n"
            + "  <style>\n"
            + "    *{box-sizing:border-box;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif}\n"
            + "    body{margin:0;min-height:100vh;background:#070709;color:#fafafa;display:flex;align-items:center;justify-content:center;padding:20px}\n"
            + "    .card{width:100%;max-width:390px;background:#101014;border:1px solid rgba(212,175,55,.35);border-radius:24px;padding:28px 22px;text-align:center;box-shadow:0 24px 60px rgba(0,0,0,.6)}\n"
            + "    .badge{display:inline-flex;width:54px;height:54px;border-radius:16px;background:linear-gradient(135deg,#0d0d11,#1b160a);border:1px solid rgba(212,175,55,.55);align-items:center;justify-content:center;font-weight:800;font-size:20px;color:#F3D578;margin-bottom:14px}\n"
            + "    h1{margin:0 0 8px;font-size:20px;font-weight:700}\n"
            + "    p{margin:0 0 20px;font-size:13px;color:#a1a1aa;line-height:1.5}\n"
            + "    button,.retBtn{width:100%;min-height:52px;border:none;border-radius:16px;background:#D4AF37;color:#09090B;font-size:15px;font-weight:700;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:10px;text-decoration:none}\n"
            + "    button:disabled{opacity:.6}\n"
            + "    .cancel{display:inline-block;margin-top:16px;font-size:13px;color:#a1a1aa;text-decoration:none}\n"
            + "    .msg{margin-top:16px;padding:12px;border-radius:14px;font-size:12px;line-height:1.45;display:none;text-align:left;word-break:break-word}\n"
            + "    .err{background:rgba(127,29,29,.45);border:1px solid rgba(239,68,68,.5);color:#fecaca}\n"
            + "    .ok{background:rgba(6,78,59,.45);border:1px solid rgba(16,185,129,.5);color:#a7f3d0}\n"
            + "  </style>\n"
            + "</head>\n"
            + "<body>\n"
            + "  <div class=\"card\">\n"
            + "    <div class=\"badge\">CZ</div>\n"
            + "    <h1>Continue with Google</h1>\n"
            + "    <p>Sign in with your Gmail account to restore your CZ UID, friends, and chats.</p>\n"
            + "    <button id=\"btn\" type=\"button\">Continue with Google</button>\n"
            + "    <a id=\"retBtn\" class=\"retBtn\" href=\"czchat://auth?status=ok\" style=\"display:none\">Open CZ Chat Now →</a>\n"
            + "    <div id=\"err\" class=\"msg err\"></div>\n"
            + "    <div id=\"ok\" class=\"msg ok\"></div>\n"
            + "    <a id=\"cancelLink\" class=\"cancel\" href=\"czchat://auth?status=cancelled\">Cancel &amp; return to CZ Chat</a>\n"
            + "  </div>\n"
            + "  <script id=\"cz-cfg\" type=\"application/json\">" + safeJson + "</script>\n"
            + "  <script type=\"module\">\n"
            + "    import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js';\n"
            + "    import { getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult } from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js';\n"
            + "    const cfg = JSON.parse(document.getElementById('cz-cfg').textContent || '{}');\n"
            + "    const btn = document.getElementById('btn');\n"
            + "    const retBtn = document.getElementById('retBtn');\n"
            + "    const cancelLink = document.getElementById('cancelLink');\n"
            + "    const errEl = document.getElementById('err');\n"
            + "    const okEl = document.getElementById('ok');\n"
            + "    const showErr = (m) => { errEl.textContent = m; errEl.style.display = 'block'; };\n"
            + "    const showOk = (m) => { okEl.textContent = m; okEl.style.display = 'block'; };\n"
            + "    const app = initializeApp(cfg);\n"
            + "    const auth = getAuth(app);\n"
            + "    const provider = new GoogleAuthProvider();\n"
            + "    provider.setCustomParameters({ prompt: 'select_account' });\n"
            + "    async function finishAuth(result) {\n"
            + "      const cred = GoogleAuthProvider.credentialFromResult(result);\n"
            + "      const idToken = cred?.idToken || '';\n"
            + "      const accessToken = cred?.accessToken || '';\n"
            + "      if (!idToken && !accessToken) {\n"
            + "        throw new Error('Google did not return a sign-in token. Please try again.');\n"
            + "      }\n"
            + "      btn.style.display = 'none';\n"
            + "      retBtn.style.display = 'flex';\n"
            + "      cancelLink.style.display = 'none';\n"
            + "      showOk('Signed in! Tap \"Open CZ Chat Now\" if it does not switch back automatically.');\n"
            + "      await fetch('/complete', {\n"
            + "        method: 'POST',\n"
            + "        headers: { 'Content-Type': 'application/json' },\n"
            + "        body: JSON.stringify({ idToken, accessToken })\n"
            + "      });\n"
            + "      window.location.replace('czchat://auth?status=ok');\n"
            + "    }\n"
            + "    getRedirectResult(auth).then((res) => {\n"
            + "      if (res) { btn.disabled = true; return finishAuth(res); }\n"
            + "    }).catch((e) => {\n"
            + "      if (e?.message) showErr(e.message);\n"
            + "    });\n"
            + "    btn.addEventListener('click', async () => {\n"
            + "      errEl.style.display = 'none';\n"
            + "      btn.disabled = true;\n"
            + "      btn.textContent = 'Opening Google...';\n"
            + "      try {\n"
            + "        const res = await signInWithPopup(auth, provider);\n"
            + "        await finishAuth(res);\n"
            + "      } catch (e) {\n"
            + "        const code = e?.code || '';\n"
            + "        if (code === 'auth/popup-blocked' || code === 'auth/operation-not-supported-in-this-environment') {\n"
            + "          try { await signInWithRedirect(auth, provider); return; } catch (re) { showErr(re?.message || 'Sign-in failed.'); }\n"
            + "        } else if (code === 'auth/unauthorized-domain' || String(e?.message || '').toLowerCase().includes('invalid')) {\n"
            + "          showErr('Add \"localhost\" in Firebase Console -> Authentication -> Settings -> Authorized domains, then tap Continue with Google again.');\n"
            + "        } else if (code !== 'auth/popup-closed-by-user') {\n"
            + "          showErr(e?.message || 'Unable to sign in with Google.');\n"
            + "        }\n"
            + "        btn.disabled = false;\n"
            + "        btn.textContent = 'Continue with Google';\n"
            + "      }\n"
            + "    });\n"
            + "  </script>\n"
            + "</body>\n"
            + "</html>\n";
    }
}
