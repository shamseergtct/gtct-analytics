package com.gtct.calls;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Handler;
import android.os.Looper;
import android.telephony.TelephonyManager;

import java.util.concurrent.atomic.AtomicBoolean;

/** A normal call rings on this phone: send its number to the POS. */
public class PhoneReceiver extends BroadcastReceiver {
    @Override
    @SuppressWarnings("deprecation")
    public void onReceive(Context context, Intent intent) {
        if (intent == null || !TelephonyManager.ACTION_PHONE_STATE_CHANGED.equals(intent.getAction())) return;
        if (!TelephonyManager.EXTRA_STATE_RINGING.equals(intent.getStringExtra(TelephonyManager.EXTRA_STATE))) return;
        // Android sends this twice; only the copy with the number (needs "Call logs" permission) is used.
        String number = intent.getStringExtra(TelephonyManager.EXTRA_INCOMING_NUMBER);
        if (number == null || number.replaceAll("\\D", "").length() < 5) return;
        Store st = new Store(context);
        if (!st.paired() || !st.mobileOn()) return;
        if (!st.firstTime("m:" + number.replaceAll("\\D", ""), 45_000)) return;
        final PendingResult pending = goAsync();
        final AtomicBoolean finished = new AtomicBoolean(false);
        Runnable finish = () -> {
            if (finished.compareAndSet(false, true)) pending.finish();
        };
        // Keep the app awake a few seconds for the send; retries go on in the background.
        new Handler(Looper.getMainLooper()).postDelayed(finish, 8000);
        Pos.sendCall(context, number, "", "mobile", false, finish);
    }
}
