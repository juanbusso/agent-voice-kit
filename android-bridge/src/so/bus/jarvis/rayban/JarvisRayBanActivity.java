package so.bus.jarvis.rayban;

import android.Manifest;
import android.app.Activity;
import android.app.SearchManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.media.AudioDeviceInfo;
import android.media.AudioManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.text.InputType;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.inputmethod.EditorInfo;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Pantalla principal: estado de anteojos/servidor, escucha continua, push-to-talk, texto y log. */
public class JarvisRayBanActivity extends Activity implements JarvisLog.Listener {
    private static final int BG = 0xFF0B0D12, CARD = 0xFF141823, LINE = 0xFF232A3A, FG = 0xFFE8ECF4,
            MUTED = 0xFF8A93A6, ACCENT = 0xFF4F8CFF, OK = 0xFF2ECC71, BAD = 0xFFFF5C5C;
    private static final String GLASSES_NAME = "Ray-Ban Meta";

    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private TextView glassesTv, micTv, serverTv, serviceTv, listenerTv, logTv;
    private Button toggleBtn;
    private EditText input;
    private final Runnable refresher = new Runnable() {
        @Override
        public void run() {
            refreshLocal();
            refreshServer();
            main.postDelayed(this, 5000);
        }
    };
    private final Runnable micMeter = new Runnable() {
        @Override
        public void run() {
            refreshMic();
            main.postDelayed(this, 200);
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().setStatusBarColor(BG);
        getWindow().setNavigationBarColor(BG);
        setContentView(buildUi());
        requestMissingPermissions();
        JarvisClient.init(this);
        JarvisSpeaker.init(this);
        handleAssistIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        handleAssistIntent(intent);
    }

    @Override
    protected void onResume() {
        super.onResume();
        JarvisLog.setListener(this);
        onLogChanged();
        main.post(refresher);
        main.post(micMeter);
    }

    @Override
    protected void onPause() {
        JarvisLog.setListener(null);
        main.removeCallbacks(refresher);
        main.removeCallbacks(micMeter);
        super.onPause();
    }

    @Override
    public void onLogChanged() {
        String log = JarvisLog.dump();
        logTv.setText(log.isEmpty() ? "Sin actividad todavía." : log);
        refreshLocal();
    }

    /** Gesto de asistente del auricular/anteojos (VOICE_COMMAND / ASSIST) o búsqueda por voz. */
    private void handleAssistIntent(Intent intent) {
        if (intent == null || intent.getAction() == null) return;
        switch (intent.getAction()) {
            case Intent.ACTION_VOICE_COMMAND:
            case Intent.ACTION_ASSIST:
                JarvisLog.add("🎛️ Gesto de asistente → escuchando");
                sendToService(JarvisGlassesService.ACTION_PTT, null);
                break;
            case "android.media.action.MEDIA_PLAY_FROM_SEARCH":
                String q = intent.getStringExtra(SearchManager.QUERY);
                if (q != null && !q.trim().isEmpty()) {
                    sendToService(JarvisGlassesService.ACTION_ASK_TEXT, q);
                } else {
                    sendToService(JarvisGlassesService.ACTION_PTT, null);
                }
                break;
            default:
                break;
        }
    }

    private void sendToService(String action, String text) {
        Intent i = new Intent(this, JarvisGlassesService.class).setAction(action);
        if (text != null) i.putExtra(JarvisGlassesService.EXTRA_TEXT, text);
        startForegroundService(i);
        main.postDelayed(this::refreshLocal, 300);
    }

    private void toggleListening() {
        if (JarvisGlassesService.running) {
            startService(new Intent(this, JarvisGlassesService.class).setAction(JarvisGlassesService.ACTION_STOP));
        } else {
            startForegroundService(new Intent(this, JarvisGlassesService.class)
                    .setAction(JarvisGlassesService.ACTION_START)
                    .putExtra(JarvisGlassesService.EXTRA_CONTINUOUS, true));
        }
        main.postDelayed(this::refreshLocal, 400);
    }

    private void sendText() {
        String text = input.getText().toString().trim();
        if (text.isEmpty()) return;
        input.setText("");
        if (JarvisGlassesService.running) {
            sendToService(JarvisGlassesService.ACTION_ASK_TEXT, text);
            return;
        }
        JarvisLog.add("⌨️ " + text);
        io.execute(() -> {
            JarvisClient.Reply r = JarvisClient.ask(text);
            main.post(() -> {
                JarvisLog.add((r.error == null ? "🤖 " : "⚠️ ") + r.reply
                        + " [" + (r.server != null ? r.server : "sin servidor") + " · " + (r.millis / 100) / 10.0 + "s]");
                JarvisSpeaker.speak(this, r, null);
            });
        });
    }

    // ───────────── Estado ─────────────

    private void refreshLocal() {
        glassesTv.setText(glassesStatus());
        boolean on = JarvisGlassesService.running;
        serviceTv.setText(on ? "🟢 Servicio: " + JarvisGlassesService.state
                + (JarvisGlassesService.continuous ? " · modo continuo" : " · push-to-talk") : "⚪ Servicio detenido");
        toggleBtn.setText(on ? "⏹ Desactivar Escucha en Ray-Ban" : "🕶️ Activar Escucha en Ray-Ban (\"Hey Jarvis\")");
        toggleBtn.setBackground(round(on ? BAD : ACCENT, 16));
        String enabled = Settings.Secure.getString(getContentResolver(), "enabled_notification_listeners");
        boolean listenerOn = enabled != null && enabled.contains(getPackageName());
        listenerTv.setText(listenerOn ? "🔔 Puente Meta AI (notificaciones): activo"
                : "🔕 Puente Meta AI inactivo — tocá para habilitar");
        listenerTv.setTextColor(listenerOn ? MUTED : BAD);
    }

    /**
     * En Android el A2DP se llama "RB Meta ..." pero el SCO se llama como el teléfono
     * ("CPH2415"): nos quedamos con el nombre de los anteojos y juntamos los perfiles activos.
     */
    private String glassesStatus() {
        AudioManager am = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
        List<String> types = new ArrayList<>();
        for (AudioDeviceInfo d : am.getDevices(AudioManager.GET_DEVICES_OUTPUTS | AudioManager.GET_DEVICES_INPUTS)) {
            int t = d.getType();
            String label = t == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP ? "A2DP"
                    : t == AudioDeviceInfo.TYPE_BLUETOOTH_SCO ? "HFP"
                    : Build.VERSION.SDK_INT >= 31 && t == AudioDeviceInfo.TYPE_BLE_HEADSET ? "LE" : null;
            if (label != null && !types.contains(label)) types.add(label);
        }
        String name = JarvisGlassesService.glassesName(am);
        if (name == null && types.isEmpty()) return "🕶️ " + GLASSES_NAME + ": no conectados";
        if (name == null) name = "Bluetooth";
        boolean isMeta = name.contains("RB Meta") || name.toLowerCase().contains("ray-ban");
        return (isMeta ? "🕶️ " : "🎧 ") + name + ": conectados (" + String.join(" + ", types) + ")";
    }

    private void refreshMic() {
        if (!JarvisGlassesService.running || !JarvisGlassesService.micActive) {
            micTv.setText("🎙️ Mic: inactivo");
            micTv.setTextColor(MUTED);
            return;
        }
        int pct = Math.max(0, Math.min(100, JarvisGlassesService.micPercent));
        int bars = Math.round(pct / 10f);
        StringBuilder bar = new StringBuilder();
        for (int i = 0; i < 10; i++) bar.append(i < bars ? '█' : '░');
        micTv.setText("🎙️ Mic: " + JarvisGlassesService.micSourceName + "  " + bar + "  " + JarvisGlassesService.micDb + " dB");
        micTv.setTextColor(JarvisGlassesService.micSourceName.contains("SCO") || JarvisGlassesService.micSourceName.contains("LE Audio")
                ? OK : FG);
    }

    private void refreshServer() {
        io.execute(() -> {
            StringBuilder sb = new StringBuilder("🖥️ Jarvis Live Server\n");
            for (int i = 0; i < JarvisClient.SERVERS.length; i++) {
                long ms = JarvisClient.health(i);
                sb.append(ms >= 0 ? "   ✅ " : "   ❌ ").append(JarvisClient.SERVER_NAMES[i]).append("  ")
                        .append(JarvisClient.SERVERS[i].replace("http://", ""))
                        .append(ms >= 0 ? "  · " + ms + " ms" : "").append(i == 0 ? "\n" : "");
            }
            main.post(() -> serverTv.setText(sb.toString()));
        });
    }

    private void requestMissingPermissions() {
        List<String> perms = new ArrayList<>();
        perms.add(Manifest.permission.RECORD_AUDIO);
        if (Build.VERSION.SDK_INT >= 31) {
            perms.add(Manifest.permission.BLUETOOTH_CONNECT);
            perms.add(Manifest.permission.BLUETOOTH_SCAN);
        }
        if (Build.VERSION.SDK_INT >= 33) perms.add(Manifest.permission.POST_NOTIFICATIONS);
        List<String> missing = new ArrayList<>();
        for (String p : perms) if (checkSelfPermission(p) != PackageManager.PERMISSION_GRANTED) missing.add(p);
        if (!missing.isEmpty()) requestPermissions(missing.toArray(new String[0]), 1);
    }

    // ───────────── UI ─────────────

    private View buildUi() {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(BG);
        root.setPadding(dp(16), dp(28), dp(16), dp(12));

        TextView title = text("Botonera Voice Bridge", 22, FG);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        root.addView(title);
        root.addView(text("Voice Bridge configurable · Sin credenciales", 13, MUTED), lp(0, 0, 0, 12));

        LinearLayout status = card();
        glassesTv = text("", 15, FG);
        micTv = text("🎙️ Mic: inactivo", 14, MUTED);
        micTv.setTypeface(Typeface.MONOSPACE);
        serverTv = text("🖥️ Jarvis Live Server\n   …", 14, FG);
        serviceTv = text("", 14, MUTED);
        listenerTv = text("", 13, MUTED);
        listenerTv.setOnClickListener(v -> startActivity(new Intent("android.settings.ACTION_NOTIFICATION_LISTENER_SETTINGS")));
        status.addView(glassesTv);
        status.addView(micTv, lp(0, 6, 0, 0));
        status.addView(serverTv, lp(0, 8, 0, 0));
        status.addView(serviceTv, lp(0, 8, 0, 0));
        status.addView(listenerTv, lp(0, 6, 0, 0));
        root.addView(status, lp(0, 0, 0, 12));

        toggleBtn = button("", ACCENT);
        toggleBtn.setOnClickListener(v -> toggleListening());
        root.addView(toggleBtn, lp(0, 0, 0, 10));

        Button ptt = button("🎙️ Hablar Ahora (Push-to-Talk)", 0xFF263046);
        ptt.setOnClickListener(v -> sendToService(JarvisGlassesService.ACTION_PTT, null));
        root.addView(ptt, lp(0, 0, 0, 10));

        EditText urlInput = new EditText(this);
        urlInput.setHint("URL servidor (ej: https://tu-servidor.ejemplo.com)");
        urlInput.setHintTextColor(MUTED);
        urlInput.setTextColor(FG);
        urlInput.setSingleLine(true);
        urlInput.setText(JarvisClient.SERVERS[0]);
        urlInput.setBackground(round(0xFF0F131C, 12, LINE));
        urlInput.setPadding(dp(10), dp(8), dp(10), dp(8));
        root.addView(urlInput, lp(0, 0, 0, 6));

        EditText tokInput = new EditText(this);
        tokInput.setHint("Bearer Token (opcional)");
        tokInput.setHintTextColor(MUTED);
        tokInput.setTextColor(FG);
        tokInput.setSingleLine(true);
        tokInput.setText(JarvisClient.AUTH_TOKEN);
        tokInput.setBackground(round(0xFF0F131C, 12, LINE));
        tokInput.setPadding(dp(10), dp(8), dp(10), dp(8));
        root.addView(tokInput, lp(0, 0, 0, 6));

        Button saveCfg = button("💾 Guardar servidor y probar /health", 0xFF1A2538);
        saveCfg.setOnClickListener(v -> {
            JarvisClient.saveConfig(this, urlInput.getText().toString(), tokInput.getText().toString());
            refreshServer();
        });
        root.addView(saveCfg, lp(0, 0, 0, 12));

        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        input = new EditText(this);
        input.setHint("Mandar comando al servidor…");
        input.setHintTextColor(MUTED);
        input.setTextColor(FG);
        input.setSingleLine(true);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
        input.setImeOptions(EditorInfo.IME_ACTION_SEND);
        input.setBackground(round(0xFF0F131C, 12, LINE));
        input.setPadding(dp(12), dp(10), dp(12), dp(10));
        input.setOnEditorActionListener((v, actionId, e) -> {
            sendText();
            return true;
        });
        Button send = button("Enviar", 0xFF263046);
        send.setOnClickListener(v -> sendText());
        row.addView(input, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        LinearLayout.LayoutParams sendLp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT,
                LinearLayout.LayoutParams.MATCH_PARENT);
        sendLp.leftMargin = dp(8);
        row.addView(send, sendLp);
        root.addView(row, lp(0, 0, 0, 12));

        ScrollView scroll = new ScrollView(this);
        LinearLayout logCard = card();
        logTv = text("", 13, FG);
        logTv.setTypeface(Typeface.MONOSPACE);
        logTv.setTextIsSelectable(true);
        logCard.addView(logTv);
        scroll.addView(logCard);
        root.addView(scroll, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f));
        return root;
    }

    private LinearLayout card() {
        LinearLayout c = new LinearLayout(this);
        c.setOrientation(LinearLayout.VERTICAL);
        c.setBackground(round(CARD, 16, LINE));
        c.setPadding(dp(14), dp(12), dp(14), dp(12));
        return c;
    }

    private TextView text(String s, int sp, int color) {
        TextView t = new TextView(this);
        t.setText(s);
        t.setTextColor(color);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        return t;
    }

    private Button button(String s, int color) {
        Button b = new Button(this);
        b.setText(s);
        b.setAllCaps(false);
        b.setTextColor(Color.WHITE);
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        b.setTypeface(Typeface.DEFAULT_BOLD);
        b.setGravity(Gravity.CENTER);
        b.setPadding(dp(14), dp(16), dp(14), dp(16));
        b.setBackground(round(color, 16));
        b.setStateListAnimator(null);
        return b;
    }

    private GradientDrawable round(int color, int radiusDp) {
        return round(color, radiusDp, 0);
    }

    private GradientDrawable round(int color, int radiusDp, int stroke) {
        GradientDrawable g = new GradientDrawable();
        g.setColor(color);
        g.setCornerRadius(dp(radiusDp));
        if (stroke != 0) g.setStroke(dp(1), stroke);
        return g;
    }

    private LinearLayout.LayoutParams lp(int l, int t, int r, int b) {
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT);
        p.setMargins(dp(l), dp(t), dp(r), dp(b));
        return p;
    }

    private int dp(int v) {
        return Math.round(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics()));
    }
}
