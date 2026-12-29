package com.gtct.pos;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.WindowManager;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import java.net.HttpURLConnection;
import java.net.URL;

/** POS screens: a full-screen WebView on the local POS server (http://127.0.0.1:8787). */
public class MainActivity extends Activity {
    static final String POS_URL = "http://127.0.0.1:8787/";
    private static final int FILE_PICK = 41;
    private static final int CAMERA = 42;
    private Uri cameraUri;
    private WebView web;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private ValueCallback<Uri[]> pendingFiles;
    private boolean loaded = false;
    private long startedAt;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        if (Build.VERSION.SDK_INT >= 33
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 1);
        }
        NodeService.start(this);
        cleanOldScans();

        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setTextZoom(100);
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
                Uri u = req.getUrl();
                String host = u.getHost();
                boolean local = "http".equals(u.getScheme()) && ("127.0.0.1".equals(host) || "localhost".equals(host));
                if (local) return false;
                // WhatsApp (whatsapp://, wa.me), phone numbers, maps, web pages: open the right app.
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, u));
                } catch (ActivityNotFoundException e) {
                    web.evaluateJavascript("alert('No app on this tablet can open this link.')", null);
                }
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams params) {
                // Photos for bills / documents: the tablet offers camera or gallery.
                if (pendingFiles != null) pendingFiles.onReceiveValue(null);
                pendingFiles = cb;
                // "Scan" buttons (capture="environment") open the tablet camera; others the file picker.
                if (params.isCaptureEnabled() && acceptsImages(params) && openCamera()) return true;
                try {
                    startActivityForResult(params.createIntent(), FILE_PICK);
                } catch (ActivityNotFoundException e) {
                    pendingFiles = null;
                    return false;
                }
                return true;
            }
        });
        setContentView(web);
        web.loadDataWithBaseURL(null,
                "<html><body style='font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#f5f7fb;color:#0b539e'>"
                        + "<div style='text-align:center'><h2>GTCT POS</h2><p id='m'>Starting the POS…</p></div></body></html>",
                "text/html", "utf-8", null);
        startedAt = System.currentTimeMillis();
        waitForServer();
    }

    /** Polls the local server, then opens the POS. */
    private void waitForServer() {
        new Thread(() -> {
            boolean up = false;
            try {
                HttpURLConnection c = (HttpURLConnection) new URL(POS_URL).openConnection();
                c.setConnectTimeout(800);
                c.setReadTimeout(1500);
                up = c.getResponseCode() > 0;
                c.disconnect();
            } catch (Exception ignored) { }
            final boolean ready = up;
            // New shop (no admin yet): open first-run setup, like the PC installer does.
            final String first = ready && needsSetup() ? POS_URL + "setup.html" : POS_URL;
            ui.post(() -> {
                if (ready) {
                    loaded = true;
                    web.loadUrl(first);
                } else {
                    if (System.currentTimeMillis() - startedAt > 20000) {
                        String last = getSharedPreferences("gtct", MODE_PRIVATE).getString("lastStop", "");
                        String msg = last.isEmpty()
                                ? "Still starting… (first start after install can take a minute)"
                                : "Still starting… Last problem: " + last;
                        web.evaluateJavascript("document.getElementById('m').textContent=" + org.json.JSONObject.quote(msg), null);
                    }
                    ui.postDelayed(this::waitForServer, 500);
                }
            });
        }).start();
    }

    private static boolean acceptsImages(WebChromeClient.FileChooserParams params) {
        String[] types = params.getAcceptTypes();
        if (types == null || types.length == 0) return true;
        for (String t : types) {
            if (t == null || t.isEmpty() || t.startsWith("image") || t.equals("*/*")) return true;
        }
        return false;
    }

    /** Full-size photo from the camera app, saved into this app's private cache (PhotoProvider). */
    private boolean openCamera() {
        cameraUri = PhotoProvider.uriFor(this, "scan-" + System.currentTimeMillis() + ".jpg");
        Intent cam = new Intent(android.provider.MediaStore.ACTION_IMAGE_CAPTURE);
        cam.putExtra(android.provider.MediaStore.EXTRA_OUTPUT, cameraUri);
        cam.setClipData(android.content.ClipData.newRawUri("", cameraUri));
        cam.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
        try {
            startActivityForResult(cam, CAMERA);
            return true;
        } catch (ActivityNotFoundException | SecurityException e) {
            cameraUri = null;
            return false; // no camera app: fall back to the picker
        }
    }

    /** Old scans are only needed until they are sent; remove those older than a day. */
    private void cleanOldScans() {
        java.io.File[] files = PhotoProvider.folder(this).listFiles();
        if (files == null) return;
        long cutoff = System.currentTimeMillis() - 24L * 3600 * 1000;
        for (java.io.File f : files) if (f.lastModified() < cutoff) f.delete();
    }

    /** Asks the POS whether first-run setup (shop + admin) is still needed. */
    private boolean needsSetup() {
        try {
            HttpURLConnection c = (HttpURLConnection) new URL(POS_URL + "v1/setup/status").openConnection();
            c.setConnectTimeout(1500);
            c.setReadTimeout(3000);
            if (c.getResponseCode() != 200) { c.disconnect(); return false; }
            StringBuilder sb = new StringBuilder();
            try (java.io.BufferedReader r = new java.io.BufferedReader(new java.io.InputStreamReader(c.getInputStream(), "UTF-8"))) {
                String line;
                while ((line = r.readLine()) != null) sb.append(line);
            }
            c.disconnect();
            return new org.json.JSONObject(sb.toString()).optBoolean("needsSetup", false);
        } catch (Exception e) {
            return false;
        }
    }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        if (req == CAMERA && pendingFiles != null) {
            java.io.File shot = cameraUri == null ? null
                    : new java.io.File(PhotoProvider.folder(this), cameraUri.getLastPathSegment());
            boolean ok = res == RESULT_OK && shot != null && shot.length() > 0;
            pendingFiles.onReceiveValue(ok ? new Uri[]{cameraUri} : null);
            pendingFiles = null;
            return;
        }
        if (req == FILE_PICK && pendingFiles != null) {
            pendingFiles.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(res, data));
            pendingFiles = null;
            return;
        }
        super.onActivityResult(req, res, data);
    }

    @Override
    public void onBackPressed() {
        if (loaded && web.canGoBack()) web.goBack();
        else moveTaskToBack(true); // never close the POS with the back button
    }
}
