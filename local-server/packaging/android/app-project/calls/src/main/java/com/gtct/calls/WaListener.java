package com.gtct.calls;

import android.app.Notification;
import android.database.Cursor;
import android.os.Bundle;
import android.provider.ContactsContract;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;

import java.util.LinkedHashSet;
import java.util.Locale;
import java.util.Set;

/**
 * WhatsApp calls: WhatsApp does not give the caller's number to other apps, but it shows an
 * "incoming call" notification. This reads only that notification (not chats or messages).
 * Unsaved caller -> the notification shows the number. Saved caller -> it shows the name:
 * the number is looked up in the phone's contacts (one match only; else the name is sent).
 */
public class WaListener extends NotificationListenerService {
    private static final Set<String> APPS = new java.util.HashSet<>(java.util.Arrays.asList("com.whatsapp", "com.whatsapp.w4b"));

    @Override
    public void onNotificationPosted(StatusBarNotification sbn) {
        try {
            if (sbn == null || !APPS.contains(sbn.getPackageName())) return;
            Store st = new Store(this);
            if (!st.paired() || !st.waOn()) return;
            Notification n = sbn.getNotification();
            if (n == null || !isIncomingCall(n)) return;
            Bundle x = n.extras;
            CharSequence t = x == null ? null : x.getCharSequence(Notification.EXTRA_TITLE);
            String title = t == null ? "" : t.toString().trim();
            if (title.isEmpty()) return;
            if (!st.firstTime("w:" + title.toLowerCase(Locale.ROOT), 90_000)) return;
            if (looksLikeNumber(title)) {
                Pos.sendCall(this, title, "", "whatsapp", false, null);
            } else {
                String number = numberForName(title);
                Pos.sendCall(this, number, title, "whatsapp", false, null);
            }
        } catch (Exception ignored) {
            // never crash the listener
        }
    }

    /** Incoming (ringing) call, not the "ongoing call" or "missed call" notice. */
    static boolean isIncomingCall(Notification n) {
        Bundle x = n.extras;
        // Android 12+ call style says it directly: 1 = incoming, 2 = ongoing, 3 = screening.
        if (x != null && x.containsKey("android.callType")) return x.getInt("android.callType") == 1;
        if (!Notification.CATEGORY_CALL.equals(n.category)) return false;
        if (n.fullScreenIntent != null) return true;
        String text = String.valueOf(x == null ? "" : x.getCharSequence(Notification.EXTRA_TEXT)).toLowerCase(Locale.ROOT);
        return text.contains("incoming") || text.contains("ringing") || text.contains("وارد");
    }

    static boolean looksLikeNumber(String s) {
        String digits = s.replaceAll("\\D", "");
        return digits.length() >= 6 && s.matches("[+\\d\\s\\-()\\u202a\\u202c\\u200e]+");
    }

    /** One number saved under this exact name, else "" (the POS then shows the name). */
    private String numberForName(String name) {
        Set<String> found = new LinkedHashSet<>();
        String first = "";
        try (Cursor c = getContentResolver().query(
                ContactsContract.CommonDataKinds.Phone.CONTENT_URI,
                new String[]{ContactsContract.CommonDataKinds.Phone.NUMBER},
                ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME + " = ?",
                new String[]{name}, null)) {
            while (c != null && c.moveToNext()) {
                String num = c.getString(0);
                if (num == null) continue;
                String d = num.replaceAll("\\D", "");
                if (d.length() < 6) continue;
                // The same number saved twice (with / without +973) counts once.
                String key = d.length() > 8 ? d.substring(d.length() - 8) : d;
                if (found.add(key) && first.isEmpty()) first = num;
            }
        } catch (SecurityException noContactsPermission) {
            return "";
        } catch (Exception ignored) {
            return "";
        }
        return found.size() == 1 ? first : "";
    }
}
