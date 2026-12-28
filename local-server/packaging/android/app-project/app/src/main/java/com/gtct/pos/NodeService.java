package com.gtct.pos;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.system.Os;
import android.util.Log;

import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

/**
 * Keeps the GTCT POS server (Node.js) running on this tablet, with a permanent notification
 * so Android does not stop it. The POS screens (WebView) talk to it on http://127.0.0.1:8787.
 */
public class NodeService extends Service {
    static final String TAG = "GTCT-POS";
    static final String CHANNEL = "gtct_pos_server";
    private static final AtomicBoolean started = new AtomicBoolean(false);
    private PowerManager.WakeLock wakeLock;

    static {
        System.loadLibrary("node");
        System.loadLibrary("gtct-node-bridge");
    }

    private static native int startNodeWithArguments(String[] args);

    public static void start(Context ctx) {
        Intent i = new Intent(ctx, NodeService.class);
        if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i); else ctx.startService(i);
    }

    private boolean foreground = false;

    @Override
    public void onCreate() {
        super.onCreate();
        try {
            goForeground();
            foreground = true;
        } catch (RuntimeException e) {
            // Android 12+ does not let a service come back to the foreground by itself from the
            // background (e.g. after the POS server stopped). It starts again when the app is opened.
            Log.w(TAG, "Not allowed to start in the background now; waiting for the app to be opened", e);
            stopSelf();
            return;
        }
        // Keep the CPU awake so orders / kitchen printing keep working with the screen off.
        PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "gtct:pos-server");
        wakeLock.setReferenceCounted(false);
        wakeLock.acquire();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (!foreground) return START_NOT_STICKY;
        if (started.compareAndSet(false, true)) {
            new Thread(this::runNode, "gtct-node").start();
        }
        return START_STICKY;
    }

    private void runNode() {
        try {
            File files = getFilesDir();
            File project = new File(files, "nodejs-project");
            File data = new File(files, "pos-data");          // shop data: kept across app updates
            if (!data.exists() && !data.mkdirs()) Log.e(TAG, "Could not create " + data);
            unpackIfUpdated(project);
            Os.setenv("TMPDIR", getCacheDir().getAbsolutePath(), true);
            // The tablet's time zone (e.g. Asia/Bahrain) for the shop's business day.
            Os.setenv("GTCT_DEVICE_TIMEZONE", java.util.TimeZone.getDefault().getID(), true);
            Log.i(TAG, "Starting POS server");
            int code = startNodeWithArguments(new String[]{
                    "node", new File(project, "android-boot.mjs").getAbsolutePath(), data.getAbsolutePath()
            });
            Log.e(TAG, "POS server stopped, code " + code);
            getSharedPreferences("gtct", MODE_PRIVATE).edit()
                    .putString("lastStop", "POS server stopped (code " + code + ") at " + new java.util.Date()).apply();
        } catch (Throwable t) {
            Log.e(TAG, "POS server failed", t);
            getSharedPreferences("gtct", MODE_PRIVATE).edit()
                    .putString("lastStop", "POS server failed: " + t).apply();
        }
        // Node can only start once per process: end the process, Android restarts the sticky service.
        stopSelf();
        android.os.Process.killProcess(android.os.Process.myPid());
    }

    /** Unpacks assets/nodejs-project.zip when the app was installed or updated. */
    private void unpackIfUpdated(File project) throws Exception {
        PackageInfo info = getPackageManager().getPackageInfo(getPackageName(), 0);
        String stamp = info.lastUpdateTime + ":" + info.versionName;
        SharedPreferences prefs = getSharedPreferences("gtct", MODE_PRIVATE);
        if (stamp.equals(prefs.getString("projectStamp", "")) && new File(project, "android-boot.mjs").exists()) return;
        Log.i(TAG, "Unpacking POS server files");
        deleteTree(project);
        if (!project.mkdirs()) throw new IOException("Could not create " + project);
        String root = project.getCanonicalPath() + File.separator;
        try (InputStream in = getAssets().open("nodejs-project.zip");
             ZipInputStream zip = new ZipInputStream(new BufferedInputStream(in))) {
            byte[] buf = new byte[64 * 1024];
            ZipEntry e;
            while ((e = zip.getNextEntry()) != null) {
                File out = new File(project, e.getName());
                if (!out.getCanonicalPath().startsWith(root)) throw new IOException("Bad zip entry " + e.getName());
                if (e.isDirectory()) { out.mkdirs(); continue; }
                File parent = out.getParentFile();
                if (parent != null) parent.mkdirs();
                try (FileOutputStream fo = new FileOutputStream(out)) {
                    int n;
                    while ((n = zip.read(buf)) > 0) fo.write(buf, 0, n);
                }
            }
        }
        prefs.edit().putString("projectStamp", stamp).apply();
    }

    private static void deleteTree(File f) {
        if (!f.exists()) return;
        File[] kids = f.listFiles();
        if (kids != null) for (File k : kids) deleteTree(k);
        f.delete();
    }

    private void goForeground() {
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel ch = new NotificationChannel(CHANNEL, "GTCT POS server", NotificationManager.IMPORTANCE_LOW);
            ch.setDescription("Keeps the POS running for orders, kitchen and printing");
            nm.createNotificationChannel(ch);
        }
        PendingIntent open = PendingIntent.getActivity(this, 0,
                new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, CHANNEL) : new Notification.Builder(this);
        Notification n = b.setContentTitle("GTCT POS is running")
                .setContentText("Orders, kitchen and printing are ready")
                .setSmallIcon(android.R.drawable.stat_sys_upload_done)
                .setContentIntent(open)
                .setOngoing(true)
                .build();
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(1, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        } else {
            startForeground(1, n);
        }
    }

    @Override
    public void onDestroy() {
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}
