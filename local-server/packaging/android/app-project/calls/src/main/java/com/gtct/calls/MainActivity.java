package com.gtct.calls;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ComponentName;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.provider.Settings;
import android.text.InputFilter;
import android.text.InputType;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.Switch;
import android.widget.TextView;
import android.widget.Toast;

import java.util.ArrayList;
import java.util.List;

/** One screen: pair with the POS, switches for mobile / WhatsApp calls, test call. */
public class MainActivity extends Activity {
    private static final int PERM_MOBILE = 1;
    private static final int PERM_CONTACTS = 2;
    private static final int PERM_NOTIFY = 3;
    private static final int NAVY = Color.rgb(30, 58, 138);

    private final Handler ui = new Handler(Looper.getMainLooper());
    private Store st;
    private TextView status;
    private TextView last;
    private Switch mobile;
    private Switch wa;
    private Button pairBtn;
    private Button testBtn;
    private Button batteryBtn;
    private Button unpairBtn;
    private TextView waNote;
    private TextView mobileNote;
    private final Runnable tick = new Runnable() {
        @Override public void run() {
            refresh();
            ui.postDelayed(this, 2000);
        }
    };

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        st = new Store(this);
        setTitle("GTCT Calls");
        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        int pad = dp(18);
        col.setPadding(pad, pad, pad, pad);

        status = text(17, true);
        status.setPadding(dp(14), dp(14), dp(14), dp(14));
        col.addView(status, matchWrap());

        pairBtn = button("Pair with POS", true);
        pairBtn.setOnClickListener(v -> startPairing());
        col.addView(pairBtn, gap(matchWrap(), 12));

        mobile = new Switch(this);
        mobile.setText("📱  Mobile calls");
        mobile.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17);
        mobile.setOnCheckedChangeListener((v, on) -> {
            st.setMobileOn(on);
            if (on) askMobilePermissions();
            refresh();
        });
        col.addView(mobile, gap(matchWrap(), 22));
        mobileNote = text(13, false);
        col.addView(mobileNote, matchWrap());

        wa = new Switch(this);
        wa.setText("🟢  WhatsApp calls");
        wa.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17);
        wa.setOnCheckedChangeListener((v, on) -> {
            st.setWaOn(on);
            if (on) askWhatsAppAccess();
            refresh();
        });
        col.addView(wa, gap(matchWrap(), 16));
        waNote = text(13, false);
        waNote.setOnClickListener(v -> askWhatsAppAccess());
        col.addView(waNote, matchWrap());

        testBtn = button("Send test call", false);
        testBtn.setOnClickListener(v -> {
            testBtn.setEnabled(false);
            st.setLastStatus("Sending test call…");
            refresh();
            Pos.sendCall(this, "", "", "mobile", true, () -> ui.post(() -> {
                testBtn.setEnabled(true);
                refresh();
            }));
        });
        col.addView(testBtn, gap(matchWrap(), 22));

        last = text(14, false);
        col.addView(last, gap(matchWrap(), 8));

        batteryBtn = button("Allow running in the background", false);
        batteryBtn.setOnClickListener(v -> askBattery());
        col.addView(batteryBtn, gap(matchWrap(), 22));

        unpairBtn = button("Unpair from this POS", false);
        unpairBtn.setOnClickListener(v -> new AlertDialog.Builder(this)
                .setMessage("Stop sending calls to " + st.shopName() + "?")
                .setPositiveButton("Unpair", (d, w) -> {
                    st.unpair();
                    CallService.stop(this);
                    refresh();
                })
                .setNegativeButton("Cancel", null)
                .show());
        col.addView(unpairBtn, gap(matchWrap(), 10));

        TextView help = text(12, false);
        help.setText("This phone and the POS must be on the same shop Wi-Fi. "
                + "Only the caller's number (or WhatsApp name) is sent, only to the paired POS.");
        col.addView(help, gap(matchWrap(), 22));

        ScrollView sv = new ScrollView(this);
        sv.addView(col);
        setContentView(sv);

        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, PERM_NOTIFY);
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        CallService.start(this);
        ui.post(tick);
    }

    @Override
    protected void onPause() {
        ui.removeCallbacks(tick);
        super.onPause();
    }

    private void refresh() {
        boolean paired = st.paired();
        GradientDrawable bg = new GradientDrawable();
        bg.setCornerRadius(dp(12));
        bg.setColor(paired ? Color.rgb(231, 246, 236) : Color.rgb(255, 244, 214));
        status.setBackground(bg);
        status.setText(paired
                ? "✓ Connected to " + st.shopName() + "\n" + st.host() + " · port " + st.port()
                : "Not paired yet.\nIn the POS: Shop Settings → Caller ID from phones → Add phone. Then tap Pair with POS here.");
        pairBtn.setText(paired ? "Pair with another POS" : "Pair with POS");
        mobile.setOnCheckedChangeListener(null);
        wa.setOnCheckedChangeListener(null);
        mobile.setChecked(st.mobileOn());
        wa.setChecked(st.waOn());
        mobile.setOnCheckedChangeListener((v, on) -> { st.setMobileOn(on); if (on) askMobilePermissions(); refresh(); });
        wa.setOnCheckedChangeListener((v, on) -> { st.setWaOn(on); if (on) askWhatsAppAccess(); refresh(); });
        mobile.setEnabled(paired);
        wa.setEnabled(paired);
        testBtn.setEnabled(paired);
        unpairBtn.setVisibility(paired ? View.VISIBLE : View.GONE);
        mobileNote.setText(st.mobileOn() && !hasMobilePermissions()
                ? "⚠ Needs Phone and Call logs permission — turn the switch off and on to allow."
                : "Normal calls to this phone's SIM.");
        waNote.setText(st.waOn() && !hasNotificationAccess()
                ? "⚠ Needs notification access — tap here to allow GTCT Calls."
                : "WhatsApp and WhatsApp Business calls. Saved contacts: the number comes from your contacts.");
        last.setText(st.lastStatus());
        PowerManager pm = getSystemService(PowerManager.class);
        batteryBtn.setVisibility(pm != null && pm.isIgnoringBatteryOptimizations(getPackageName()) ? View.GONE : View.VISIBLE);
    }

    /* ---------- pairing ---------- */

    private void startPairing() {
        AlertDialog wait = new AlertDialog.Builder(this).setMessage("Looking for the POS on this Wi-Fi…").setCancelable(false).show();
        new Thread(() -> {
            List<Pos.Found> found = Pos.discover(st.port());
            ui.post(() -> {
                wait.dismiss();
                choosePos(found);
            });
        }).start();
    }

    private void choosePos(List<Pos.Found> found) {
        List<String> items = new ArrayList<>();
        for (Pos.Found f : found) items.add(f.shopName + "  (" + f.host + ")");
        items.add("Type the POS address…");
        new AlertDialog.Builder(this)
                .setTitle(found.isEmpty() ? "No POS found on this Wi-Fi" : "Choose your shop")
                .setItems(items.toArray(new String[0]), (d, i) -> {
                    if (i < found.size()) askCode(found.get(i));
                    else typeAddress();
                })
                .setNegativeButton("Cancel", null)
                .show();
    }

    private void typeAddress() {
        EditText in = new EditText(this);
        in.setHint("e.g. 192.168.1.20");
        in.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        if (!st.host().isEmpty()) in.setText(st.host());
        new AlertDialog.Builder(this)
                .setTitle("POS address")
                .setMessage("Shown in the POS under Shop Settings → Caller ID from phones.")
                .setView(pad(in))
                .setPositiveButton("Next", (d, w) -> {
                    String s = in.getText().toString().trim();
                    int port = 8790;
                    int colon = s.lastIndexOf(':');
                    if (colon > 0 && s.indexOf(':') == colon) {
                        try { port = Integer.parseInt(s.substring(colon + 1)); } catch (NumberFormatException ignored) { /* keep 8790 */ }
                        s = s.substring(0, colon);
                    }
                    final String host = s;
                    final int p = port;
                    new Thread(() -> {
                        Pos.Found f = Pos.hello(host, p);
                        ui.post(() -> {
                            if (f == null) toast("No GTCT POS answers at " + host + ". Same Wi-Fi? Code shown in the POS?");
                            else askCode(f);
                        });
                    }).start();
                })
                .setNegativeButton("Cancel", null)
                .show();
    }

    private void askCode(Pos.Found pos) {
        EditText in = new EditText(this);
        in.setHint("6-digit code");
        in.setInputType(InputType.TYPE_CLASS_NUMBER);
        in.setFilters(new InputFilter[]{new InputFilter.LengthFilter(7)});
        in.setTextSize(TypedValue.COMPLEX_UNIT_SP, 26);
        in.setGravity(Gravity.CENTER);
        new AlertDialog.Builder(this)
                .setTitle("Pair with " + pos.shopName)
                .setMessage("Type the code shown in the POS (Shop Settings → Caller ID from phones).")
                .setView(pad(in))
                .setPositiveButton("Pair", (d, w) -> {
                    String code = in.getText().toString().replaceAll("\\D", "");
                    new Thread(() -> {
                        Pos.Result r = Pos.pair(this, pos, code);
                        ui.post(() -> {
                            if (r.ok()) {
                                toast("✓ Paired with " + st.shopName());
                                st.setLastStatus("Paired. Tap Send test call to check.");
                                CallService.start(this);
                                askMobilePermissions();
                            } else {
                                new AlertDialog.Builder(this).setTitle("Not paired").setMessage(r.error())
                                        .setPositiveButton("OK", null).show();
                            }
                            refresh();
                        });
                    }).start();
                })
                .setNegativeButton("Cancel", null)
                .show();
    }

    /* ---------- permissions ---------- */

    private boolean hasMobilePermissions() {
        return checkSelfPermission(Manifest.permission.READ_PHONE_STATE) == PackageManager.PERMISSION_GRANTED
                && checkSelfPermission(Manifest.permission.READ_CALL_LOG) == PackageManager.PERMISSION_GRANTED;
    }

    private void askMobilePermissions() {
        if (st.mobileOn() && !hasMobilePermissions()) {
            requestPermissions(new String[]{Manifest.permission.READ_PHONE_STATE, Manifest.permission.READ_CALL_LOG}, PERM_MOBILE);
        } else if (st.waOn()) {
            askWhatsAppAccess();
        }
    }

    private boolean hasNotificationAccess() {
        String list = Settings.Secure.getString(getContentResolver(), "enabled_notification_listeners");
        return list != null && list.contains(new ComponentName(this, WaListener.class).flattenToString());
    }

    private void askWhatsAppAccess() {
        if (!st.waOn()) return;
        if (checkSelfPermission(Manifest.permission.READ_CONTACTS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.READ_CONTACTS}, PERM_CONTACTS);
            return;
        }
        if (!hasNotificationAccess()) {
            new AlertDialog.Builder(this)
                    .setTitle("WhatsApp calls")
                    .setMessage("Android will open Notification access. Turn on GTCT Calls there.\n\n"
                            + "GTCT Calls reads only WhatsApp's incoming-call notice — not chats or other apps.")
                    .setPositiveButton("Open", (d, w) -> startActivity(new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)))
                    .setNegativeButton("Later", null)
                    .show();
        }
    }

    private void askBattery() {
        try {
            startActivity(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getPackageName())));
        } catch (Exception e) {
            startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));
        }
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] perms, int[] results) {
        super.onRequestPermissionsResult(code, perms, results);
        if (code == PERM_MOBILE) {
            if (!hasMobilePermissions()) toast("Without Phone and Call logs permission, mobile calls cannot be sent.");
            if (st.waOn()) askWhatsAppAccess();
        } else if (code == PERM_CONTACTS) {
            if (!hasNotificationAccess()) askWhatsAppAccess();
        }
        refresh();
    }

    /* ---------- small view helpers ---------- */

    private TextView text(int sp, boolean bold) {
        TextView t = new TextView(this);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        t.setTextColor(Color.rgb(15, 23, 42));
        if (bold) t.setTypeface(Typeface.DEFAULT_BOLD);
        return t;
    }

    private Button button(String label, boolean primary) {
        Button btn = new Button(this);
        btn.setText(label);
        btn.setAllCaps(false);
        btn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        if (primary) {
            GradientDrawable bg = new GradientDrawable();
            bg.setCornerRadius(dp(10));
            bg.setColor(NAVY);
            btn.setBackground(bg);
            btn.setTextColor(Color.WHITE);
            btn.setMinHeight(dp(52));
        }
        return btn;
    }

    private View pad(View v) {
        LinearLayout box = new LinearLayout(this);
        box.setPadding(dp(20), dp(8), dp(20), 0);
        box.addView(v, matchWrap());
        return box;
    }

    private LinearLayout.LayoutParams matchWrap() {
        return new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
    }

    private LinearLayout.LayoutParams gap(LinearLayout.LayoutParams lp, int topDp) {
        lp.topMargin = dp(topDp);
        return lp;
    }

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }

    private void toast(String s) {
        Toast.makeText(this, s, Toast.LENGTH_LONG).show();
    }
}
