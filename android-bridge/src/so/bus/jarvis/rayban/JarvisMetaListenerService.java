package so.bus.jarvis.rayban;

import android.app.Notification;
import android.content.Intent;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;

import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Escucha las notificaciones de Meta AI (app de los Ray-Ban, com.facebook.stella). Si una
 * notificación o transcripción menciona "Jarvis", reenvía el pedido al Jarvis Live Server y
 * reproduce la respuesta en los anteojos.
 */
public class JarvisMetaListenerService extends NotificationListenerService {
    private static final String[] META_PACKAGES = {"com.facebook.stella", "com.facebook.stella_debug"};
    private static final Pattern JARVIS = Pattern.compile("(?iu)\\bjarvis\\b[\\s,.:;!?¡¿-]*(.*)", Pattern.DOTALL);
    private static final long DEDUPE_MS = 60_000;

    private final Handler main = new Handler(Looper.getMainLooper());
    private String lastCommand;
    private long lastAt;

    @Override
    public void onListenerConnected() {
        JarvisSpeaker.init(this);
        JarvisLog.add("🔔 Escucha de notificaciones Meta AI activa");
    }

    @Override
    public void onNotificationPosted(StatusBarNotification sbn) {
        if (!isMeta(sbn.getPackageName())) return;
        Bundle ex = sbn.getNotification().extras;
        String all = join(ex.getCharSequence(Notification.EXTRA_TITLE),
                ex.getCharSequence(Notification.EXTRA_BIG_TEXT) != null
                        ? ex.getCharSequence(Notification.EXTRA_BIG_TEXT)
                        : ex.getCharSequence(Notification.EXTRA_TEXT));
        Matcher m = JARVIS.matcher(all);
        if (!m.find()) return;
        String cmd = m.group(1).trim();
        if (cmd.isEmpty()) cmd = all.trim();
        long now = System.currentTimeMillis();
        if (cmd.equals(lastCommand) && now - lastAt < DEDUPE_MS) return;
        lastCommand = cmd;
        lastAt = now;
        JarvisLog.add("📲 Meta AI → Jarvis: " + cmd);

        if (JarvisGlassesService.running) {
            startService(new Intent(this, JarvisGlassesService.class)
                    .setAction(JarvisGlassesService.ACTION_ASK_TEXT)
                    .putExtra(JarvisGlassesService.EXTRA_TEXT, cmd));
            return;
        }
        final String query = cmd;
        new Thread(() -> {
            JarvisClient.Reply r = JarvisClient.ask(query);
            main.post(() -> {
                JarvisLog.add((r.error == null ? "🤖 " : "⚠️ ") + r.reply);
                JarvisSpeaker.speak(this, r, null);
            });
        }, "jarvis-meta-ask").start();
    }

    private static boolean isMeta(String pkg) {
        for (String p : META_PACKAGES) if (p.equals(pkg)) return true;
        return false;
    }

    private static String join(CharSequence a, CharSequence b) {
        StringBuilder sb = new StringBuilder();
        if (a != null) sb.append(a);
        if (b != null) sb.append(sb.length() > 0 ? " " : "").append(b);
        return sb.toString();
    }
}
