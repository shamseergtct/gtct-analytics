package com.gtct.calls;

import android.content.Context;
import android.os.Build;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/** Talks to the shop's POS on the Wi-Fi: find it, pair, send calls (signed with this phone's key). */
final class Pos {
    static final int DISCOVERY_PORT_OFFSET = 1;
    private static final ExecutorService NET = Executors.newSingleThreadExecutor();

    private Pos() {}

    static final class Found {
        final String host;
        final int port;
        final String shopName;
        Found(String host, int port, String shopName) { this.host = host; this.port = port; this.shopName = shopName; }
    }

    static final class Result {
        final int status;
        final JSONObject json;
        Result(int status, JSONObject json) { this.status = status; this.json = json; }
        boolean ok() { return status >= 200 && status < 300; }
        String error() {
            String e = json == null ? "" : json.optString("error", "");
            return e.isEmpty() ? (status == 0 ? "Cannot reach the POS on the Wi-Fi." : "The POS said no (" + status + ").") : e;
        }
    }

    /** Ask every POS on this Wi-Fi to answer (UDP broadcast), for 1.5 seconds. */
    static List<Found> discover(int port) {
        List<Found> out = new ArrayList<>();
        try (DatagramSocket s = new DatagramSocket()) {
            s.setBroadcast(true);
            s.setSoTimeout(1500);
            byte[] msg = "GTCT-CALLS-DISCOVER".getBytes(StandardCharsets.UTF_8);
            s.send(new DatagramPacket(msg, msg.length, InetAddress.getByName("255.255.255.255"), port + DISCOVERY_PORT_OFFSET));
            long end = System.currentTimeMillis() + 1500;
            byte[] buf = new byte[2048];
            while (System.currentTimeMillis() < end) {
                DatagramPacket in = new DatagramPacket(buf, buf.length);
                try {
                    s.receive(in);
                } catch (SocketTimeoutException t) {
                    break;
                }
                try {
                    JSONObject j = new JSONObject(new String(in.getData(), 0, in.getLength(), StandardCharsets.UTF_8));
                    if (!"gtct-pos".equals(j.optString("app"))) continue;
                    String host = in.getAddress().getHostAddress();
                    boolean dup = false;
                    for (Found f : out) if (f.host.equals(host)) dup = true;
                    if (!dup) out.add(new Found(host, j.optInt("port", port), j.optString("shopName", "GTCT POS")));
                } catch (Exception ignored) {
                    // not a POS answer
                }
            }
        } catch (Exception ignored) {
            // no Wi-Fi: nothing found
        }
        return out;
    }

    /** A POS at a typed address (when the Wi-Fi blocks the finder). */
    static Found hello(String host, int port) {
        Result r = http("GET", host, port, "/gtct-calls/hello", null, null);
        if (!r.ok() || r.json == null || !"gtct-pos".equals(r.json.optString("app"))) return null;
        return new Found(host, r.json.optInt("port", port), r.json.optString("shopName", "GTCT POS"));
    }

    static Result pair(Context c, Found pos, String code) {
        try {
            JSONObject body = new JSONObject();
            body.put("code", code);
            body.put("name", (Build.MANUFACTURER + " " + Build.MODEL).trim());
            Result r = http("POST", pos.host, pos.port, "/gtct-calls/pair", body.toString(), null);
            if (r.ok() && r.json != null) {
                new Store(c).savePairing(pos.host, pos.port, r.json.getString("deviceId"), r.json.getString("secret"),
                        r.json.optString("shopName", pos.shopName));
            }
            return r;
        } catch (Exception e) {
            return new Result(0, null);
        }
    }

    /**
     * Send a ringing call in the background. If the POS moved to another Wi-Fi address,
     * find it again; keep trying for about a minute (short Wi-Fi drops).
     */
    static void sendCall(Context ctx, String phone, String label, String source, boolean test, Runnable done) {
        final Context c = ctx.getApplicationContext();
        NET.execute(() -> {
            Store st = new Store(c);
            String who = test ? "Test call" : (phone != null && !phone.isEmpty() ? phone : label);
            Result r = new Result(0, null);
            long until = System.currentTimeMillis() + 60_000;
            boolean rediscovered = false;
            while (st.paired()) {
                try {
                    JSONObject body = new JSONObject();
                    body.put("deviceId", st.deviceId());
                    body.put("ts", System.currentTimeMillis());
                    body.put("nonce", UUID.randomUUID().toString());
                    if (test) body.put("test", true);
                    if (phone != null && !phone.isEmpty()) body.put("phone", phone);
                    if (label != null && !label.isEmpty()) body.put("label", label);
                    body.put("source", source);
                    String raw = body.toString();
                    r = http("POST", st.host(), st.port(), "/gtct-calls/call", raw, sign(st.secret(), raw));
                } catch (Exception e) {
                    r = new Result(0, null);
                }
                if (r.ok() || (r.status >= 400 && r.status < 500)) break; // done, or refused: retrying will not help
                if (!rediscovered) {
                    rediscovered = true;
                    for (Found f : discover(st.port())) {
                        if (f.shopName.equals(st.shopName())) {
                            st.saveAddress(f.host, f.port);
                            break;
                        }
                    }
                    continue;
                }
                if (System.currentTimeMillis() > until) break;
                try { Thread.sleep(5000); } catch (InterruptedException ie) { break; }
            }
            String time = new SimpleDateFormat("HH:mm", Locale.US).format(new Date());
            st.setLastStatus(r.ok() ? "✓ " + time + " sent: " + who : "✗ " + time + " not sent (" + who + "): " + r.error());
            if (done != null) done.run();
        });
    }

    static String sign(String secret, String raw) throws Exception {
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
        byte[] h = mac.doFinal(raw.getBytes(StandardCharsets.UTF_8));
        StringBuilder sb = new StringBuilder();
        for (byte b : h) sb.append(String.format(Locale.US, "%02x", b));
        return sb.toString();
    }

    static Result http(String method, String host, int port, String path, String body, String sig) {
        HttpURLConnection con = null;
        try {
            String h = host.contains(":") && !host.startsWith("[") ? "[" + host + "]" : host;
            con = (HttpURLConnection) new URL("http://" + h + ":" + port + path).openConnection();
            con.setRequestMethod(method);
            con.setConnectTimeout(3000);
            con.setReadTimeout(5000);
            con.setRequestProperty("Accept", "application/json");
            if (sig != null) con.setRequestProperty("X-GTCT-Sig", sig);
            if (body != null) {
                byte[] b = body.getBytes(StandardCharsets.UTF_8);
                con.setDoOutput(true);
                con.setRequestProperty("Content-Type", "application/json");
                con.setFixedLengthStreamingMode(b.length);
                try (OutputStream os = con.getOutputStream()) { os.write(b); }
            }
            int status = con.getResponseCode();
            InputStream in = status >= 400 ? con.getErrorStream() : con.getInputStream();
            JSONObject json = null;
            if (in != null) {
                try (InputStream is = in) {
                    ByteArrayOutputStream out = new ByteArrayOutputStream();
                    byte[] buf = new byte[1024];
                    int n;
                    while ((n = is.read(buf)) > 0 && out.size() < 16384) out.write(buf, 0, n);
                    String text = out.toString("UTF-8");
                    if (!text.isEmpty()) json = new JSONObject(text);
                } catch (Exception ignored) {
                    json = null;
                }
            }
            return new Result(status, json);
        } catch (Exception e) {
            return new Result(0, null);
        } finally {
            if (con != null) con.disconnect();
        }
    }
}
