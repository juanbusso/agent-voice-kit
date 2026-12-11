package so.bus.jarvis.rayban;

import android.os.Handler;
import android.os.Looper;

import java.text.SimpleDateFormat;
import java.util.ArrayDeque;
import java.util.Date;
import java.util.Locale;

/** Log en memoria compartido entre servicio, listener y activity (últimas 80 líneas). */
final class JarvisLog {
    interface Listener {
        void onLogChanged();
    }

    private static final int MAX_LINES = 80;
    private static final ArrayDeque<String> LINES = new ArrayDeque<>();
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static final SimpleDateFormat FMT = new SimpleDateFormat("HH:mm:ss", Locale.US);
    private static Listener listener;

    private JarvisLog() {}

    static synchronized void add(String msg) {
        LINES.addFirst(FMT.format(new Date()) + "  " + msg);
        while (LINES.size() > MAX_LINES) LINES.removeLast();
        android.util.Log.i("JarvisRayBan", msg);
        notifyListener();
    }

    static synchronized String dump() {
        StringBuilder sb = new StringBuilder();
        for (String l : LINES) sb.append(l).append('\n');
        return sb.toString();
    }

    static synchronized void setListener(Listener l) {
        listener = l;
    }

    static void notifyListener() {
        MAIN.post(() -> {
            Listener l;
            synchronized (JarvisLog.class) {
                l = listener;
            }
            if (l != null) l.onLogChanged();
        });
    }
}
