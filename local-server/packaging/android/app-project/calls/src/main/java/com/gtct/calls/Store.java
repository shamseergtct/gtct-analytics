package com.gtct.calls;

import android.content.Context;
import android.content.SharedPreferences;

/** This phone's pairing with the POS and its switches (private to this app). */
final class Store {
    private final SharedPreferences p;

    Store(Context c) {
        p = c.getApplicationContext().getSharedPreferences("gtct_calls", Context.MODE_PRIVATE);
    }

    boolean paired() { return !deviceId().isEmpty() && !secret().isEmpty() && !host().isEmpty(); }
    String host() { return p.getString("host", ""); }
    int port() { return p.getInt("port", 8790); }
    String deviceId() { return p.getString("deviceId", ""); }
    String secret() { return p.getString("secret", ""); }
    String shopName() { return p.getString("shopName", ""); }
    boolean mobileOn() { return p.getBoolean("mobileOn", true); }
    boolean waOn() { return p.getBoolean("waOn", true); }
    String lastStatus() { return p.getString("lastStatus", ""); }

    void savePairing(String host, int port, String deviceId, String secret, String shopName) {
        p.edit().putString("host", host).putInt("port", port).putString("deviceId", deviceId)
                .putString("secret", secret).putString("shopName", shopName).apply();
    }

    void saveAddress(String host, int port) {
        p.edit().putString("host", host).putInt("port", port).apply();
    }

    void unpair() {
        p.edit().remove("deviceId").remove("secret").remove("shopName").putString("lastStatus", "").apply();
    }

    void setMobileOn(boolean on) { p.edit().putBoolean("mobileOn", on).apply(); }
    void setWaOn(boolean on) { p.edit().putBoolean("waOn", on).apply(); }
    void setLastStatus(String s) { p.edit().putString("lastStatus", s).apply(); }

    /** The same caller is sent once per ring (Android and WhatsApp repeat their notices). */
    synchronized boolean firstTime(String key, long windowMs) {
        long now = System.currentTimeMillis();
        long last = p.getLong("seen:" + key, 0);
        if (now - last < windowMs) return false;
        p.edit().putLong("seen:" + key, now).apply();
        return true;
    }
}
