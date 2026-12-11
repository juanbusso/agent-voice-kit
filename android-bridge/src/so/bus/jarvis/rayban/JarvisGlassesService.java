package so.bus.jarvis.rayban;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.drawable.Icon;
import android.media.AudioDeviceInfo;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.view.KeyEvent;

import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.ArrayDeque;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Servicio foreground v2: captura directa con AudioRecord (16 kHz PCM mono) desde el mic HFP/SCO
 * de los Ray-Ban, VAD propio con pre-roll de 600 ms, y envío del audio crudo a /api/voice
 * (el servidor decide si iba dirigido a "Jarvis"). La respuesta se reproduce por A2DP.
 *
 * Ciclo: SCO on + AudioRecord (VAD) → enunciado → servidor → SCO off → A2DP → SCO on → VAD.
 * El tap del touchpad de la patilla (media button) dispara push-to-talk vía MediaSession.
 */
public class JarvisGlassesService extends Service {
    static final String ACTION_START = "so.bus.jarvis.rayban.START";
    static final String ACTION_PTT = "so.bus.jarvis.rayban.PTT";
    static final String ACTION_TOGGLE_CONTINUOUS = "so.bus.jarvis.rayban.TOGGLE_CONTINUOUS";
    static final String ACTION_ASK_TEXT = "so.bus.jarvis.rayban.ASK_TEXT";
    static final String ACTION_STOP = "so.bus.jarvis.rayban.STOP";
    static final String EXTRA_TEXT = "text";
    static final String EXTRA_CONTINUOUS = "continuous";

    private static final String CHANNEL_ID = "jarvis_live";
    private static final int NOTIF_ID = 1804;
    private static final String PREFS = "jarvis_rayban";

    // Audio / VAD
    private static final int SAMPLE_RATE = 16000;
    private static final int FRAME_MS = 60;
    private static final int FRAME_SAMPLES = SAMPLE_RATE * FRAME_MS / 1000; // 960
    private static final int PREROLL_FRAMES = 600 / FRAME_MS;               // 600 ms
    private static final double RMS_CONTINUOUS = 420, RMS_PTT = 220;
    private static final int SPEECH_START_MS = 180, MIN_SPEECH_MS = 450, END_SILENCE_MS = 900, MAX_UTTERANCE_MS = 12000;
    private static final int PTT_NO_SPEECH_TIMEOUT_MS = 7000;
    private static final long SCO_CONNECT_TIMEOUT_MS = 2500;
    private static final long A2DP_RESUME_DELAY_MS = 600;

    static volatile boolean running;
    static volatile boolean continuous;
    static volatile boolean micActive;
    static volatile String state = "Inactivo";
    static volatile int micPercent;
    static volatile int micDb = -60;
    static volatile String micSourceName = "—";

    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService net = Executors.newSingleThreadExecutor();
    private final Object scoLock = new Object();
    private AudioManager am;
    private PowerManager.WakeLock wakeLock;
    private MediaSession mediaSession;
    private Thread captureThread;
    private volatile boolean capturing;
    private volatile boolean pttArmed;
    private volatile long holdUntil; // ignora el mic (p. ej. durante el chime)
    private boolean busy;
    private boolean scoOn;

    @Override
    public void onCreate() {
        super.onCreate();
        running = true;
        am = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
        continuous = getSharedPreferences(PREFS, MODE_PRIVATE).getBoolean(EXTRA_CONTINUOUS, true);
        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "jarvis:rayban-live");
        wakeLock.setReferenceCounted(false);
        wakeLock.acquire();
        NotificationManager nm = getSystemService(NotificationManager.class);
        nm.createNotificationChannel(new NotificationChannel(CHANNEL_ID, "Jarvis Ray-Ban Live",
                NotificationManager.IMPORTANCE_LOW));
        if (Build.VERSION.SDK_INT >= 29) {
            startForeground(NOTIF_ID, buildNotification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
                    | ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
        } else {
            startForeground(NOTIF_ID, buildNotification());
        }
        JarvisSpeaker.init(this);
        setupMediaSession();
        JarvisLog.add("🟢 Servicio Jarvis Ray-Ban v2 iniciado");
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent != null && intent.getAction() != null ? intent.getAction() : ACTION_START;
        switch (action) {
            case ACTION_START:
                if (intent != null && intent.hasExtra(EXTRA_CONTINUOUS)) {
                    setContinuous(intent.getBooleanExtra(EXTRA_CONTINUOUS, true));
                }
                if (continuous && !busy) startCapture();
                else if (!busy) setState("Listo (push-to-talk)");
                break;
            case ACTION_PTT:
                pushToTalk();
                break;
            case ACTION_TOGGLE_CONTINUOUS:
                setContinuous(!continuous);
                if (continuous && !busy) {
                    startCapture();
                } else if (!continuous && !pttArmed) {
                    stopCapture();
                    disableSco();
                    if (!busy) setState("Listo (push-to-talk)");
                }
                break;
            case ACTION_ASK_TEXT:
                String text = intent.getStringExtra(EXTRA_TEXT);
                if (text != null && !text.trim().isEmpty()) askText(text.trim());
                break;
            case ACTION_STOP:
                stopSelf();
                return START_NOT_STICKY;
            default:
                break;
        }
        updateNotification();
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        running = false;
        main.removeCallbacksAndMessages(null);
        stopCapture();
        JarvisSpeaker.stop();
        disableSco();
        if (mediaSession != null) mediaSession.release();
        net.shutdownNow();
        if (wakeLock.isHeld()) wakeLock.release();
        state = "Inactivo";
        JarvisLog.add("🔴 Servicio detenido");
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    // ───────────── Controles ─────────────

    private void setContinuous(boolean on) {
        continuous = on;
        getSharedPreferences(PREFS, MODE_PRIVATE).edit().putBoolean(EXTRA_CONTINUOUS, on).apply();
        JarvisLog.add(on ? "🔊 Modo continuo ON — decí \"Jarvis …\"" : "🔇 Modo continuo OFF (push-to-talk)");
    }

    private void pushToTalk() {
        if (JarvisSpeaker.isSpeaking()) {
            JarvisSpeaker.stop(); // barge-in: cortamos la respuesta y escuchamos
            busy = false;
        }
        if (busy) {
            JarvisLog.add("⏳ Todavía estoy pensando la respuesta anterior");
            return;
        }
        pttArmed = true;
        holdUntil = System.currentTimeMillis() + 350;
        JarvisSpeaker.chime();
        setState("Escuchando tu pedido…");
        startCapture();
    }

    /** Tap en el touchpad de la patilla de los Ray-Ban (llega como media button). */
    private void setupMediaSession() {
        mediaSession = new MediaSession(this, "JarvisRayBan");
        mediaSession.setCallback(new MediaSession.Callback() {
            @Override
            public boolean onMediaButtonEvent(Intent mediaButtonIntent) {
                KeyEvent ev = mediaButtonIntent.getParcelableExtra(Intent.EXTRA_KEY_EVENT);
                if (ev == null) return false;
                switch (ev.getKeyCode()) {
                    case KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE:
                    case KeyEvent.KEYCODE_HEADSETHOOK:
                    case KeyEvent.KEYCODE_MEDIA_PLAY:
                    case KeyEvent.KEYCODE_MEDIA_PAUSE:
                        if (ev.getAction() == KeyEvent.ACTION_DOWN && ev.getRepeatCount() == 0) {
                            JarvisLog.add("👆 Tap en Ray-Ban (" + KeyEvent.keyCodeToString(ev.getKeyCode()) + ")");
                            main.post(JarvisGlassesService.this::pushToTalk);
                        }
                        return true;
                    default:
                        return false;
                }
            }
        }, main);
        mediaSession.setPlaybackState(new PlaybackState.Builder()
                .setActions(PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE | PlaybackState.ACTION_PLAY_PAUSE)
                .setState(PlaybackState.STATE_PLAYING, 0, 1f)
                .build());
        mediaSession.setActive(true);
    }

    // ───────────── Captura + VAD ─────────────

    private void startCapture() {
        if (captureThread != null && captureThread.isAlive()) {
            setState(pttArmed ? "Escuchando tu pedido…" : "Esperando \"Jarvis…\"");
            return;
        }
        capturing = true;
        setState(pttArmed ? "Escuchando tu pedido…" : "Esperando \"Jarvis…\"");
        captureThread = new Thread(this::captureLoop, "jarvis-mic");
        captureThread.start();
    }

    private void stopCapture() {
        capturing = false;
        Thread t = captureThread;
        captureThread = null;
        if (t != null && t != Thread.currentThread()) {
            try {
                t.join(600);
            } catch (InterruptedException ignored) {
                Thread.currentThread().interrupt();
            }
        }
        micActive = false;
        micPercent = 0;
        micDb = -60;
    }

    private void captureLoop() {
        boolean bt = enableSco();
        if (bt) waitForSco();
        if (!capturing) return;

        int minBuf = AudioRecord.getMinBufferSize(SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
        AudioRecord rec;
        try {
            rec = new AudioRecord(MediaRecorder.AudioSource.VOICE_COMMUNICATION, SAMPLE_RATE,
                    AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, Math.max(minBuf, FRAME_SAMPLES * 2 * 4));
        } catch (SecurityException e) {
            JarvisLog.add("⛔ Falta permiso de micrófono");
            return;
        }
        if (rec.getState() != AudioRecord.STATE_INITIALIZED) {
            JarvisLog.add("⚠️ No pude abrir el micrófono (AudioRecord sin inicializar)");
            rec.release();
            main.postDelayed(() -> { if (capturing && running) restartCapture(); }, 3000);
            return;
        }
        AudioDeviceInfo btIn = findBtInput();
        if (btIn != null) rec.setPreferredDevice(btIn);
        rec.startRecording();
        micActive = true;

        short[] frame = new short[FRAME_SAMPLES];
        ArrayDeque<short[]> preroll = new ArrayDeque<>();
        ByteArrayOutputStream utter = null;
        double noiseFloor = 150;
        int aboveMs = 0, speechMs = 0, silenceMs = 0, totalMs = 0;
        long pttStartedAt = pttArmed ? System.currentTimeMillis() : 0;
        long lastRouteCheck = 0;
        String lastSource = null;

        while (capturing) {
            int n = rec.read(frame, 0, FRAME_SAMPLES);
            if (n <= 0) {
                if (n == AudioRecord.ERROR_DEAD_OBJECT) break;
                continue;
            }
            long now = System.currentTimeMillis();
            if (now - lastRouteCheck > 1000) {
                lastRouteCheck = now;
                micSourceName = describeSource(rec.getRoutedDevice());
                if (!micSourceName.equals(lastSource)) {
                    JarvisLog.add("🎙️ Mic: " + micSourceName);
                    lastSource = micSourceName;
                }
            }
            double rms = rms(frame, n);
            double db = rms < 1 ? -60 : Math.max(-60, 20 * Math.log10(rms / 32768.0));
            micDb = (int) Math.round(db);
            micPercent = (int) Math.round((db + 60) / 60 * 100);

            short[] copy = new short[n];
            System.arraycopy(frame, 0, copy, 0, n);
            boolean ptt = pttArmed;
            if (ptt && pttStartedAt == 0) pttStartedAt = now;
            if (now < holdUntil) {
                continue;
            }
            double threshold = Math.max(ptt ? RMS_PTT : RMS_CONTINUOUS, noiseFloor * 2.5);

            if (utter == null) {
                preroll.addLast(copy);
                while (preroll.size() > PREROLL_FRAMES) preroll.removeFirst();
                if (rms > threshold) {
                    aboveMs += FRAME_MS;
                    if (aboveMs >= SPEECH_START_MS) {
                        utter = new ByteArrayOutputStream();
                        for (short[] f : preroll) writePcm(utter, f);
                        preroll.clear();
                        speechMs = aboveMs;
                        silenceMs = 0;
                        totalMs = PREROLL_FRAMES * FRAME_MS;
                    }
                } else {
                    aboveMs = 0;
                    noiseFloor = 0.95 * noiseFloor + 0.05 * rms; // piso de ruido adaptativo
                    if (ptt && now - pttStartedAt > PTT_NO_SPEECH_TIMEOUT_MS) {
                        pttStartedAt = 0;
                        main.post(this::onPttTimeout);
                    }
                }
            } else {
                writePcm(utter, copy);
                totalMs += FRAME_MS;
                if (rms > threshold * 0.7) {
                    speechMs += FRAME_MS;
                    silenceMs = 0;
                } else {
                    silenceMs += FRAME_MS;
                }
                boolean ended = silenceMs >= END_SILENCE_MS || totalMs >= MAX_UTTERANCE_MS;
                if (ended) {
                    if (speechMs >= MIN_SPEECH_MS) {
                        byte[] wav = toWav(utter.toByteArray());
                        String mode = ptt ? "ptt" : "continuous";
                        int secs10 = totalMs / 100;
                        main.post(() -> onUtterance(wav, mode, secs10 / 10.0));
                        capturing = false; // el hilo main reanuda cuando termine la respuesta
                    }
                    utter = null;
                    aboveMs = speechMs = silenceMs = totalMs = 0;
                }
            }
        }
        try {
            rec.stop();
        } catch (IllegalStateException ignored) {
        }
        rec.release();
        micActive = false;
        micPercent = 0;
        micDb = -60;
    }

    private void restartCapture() {
        stopCapture();
        startCapture();
    }

    private void onPttTimeout() {
        if (!pttArmed) return;
        pttArmed = false;
        JarvisLog.add("🤷 No escuché ningún pedido");
        if (!continuous && !busy) {
            stopCapture();
            disableSco();
            setState("Listo (push-to-talk)");
        } else if (!busy) {
            setState("Esperando \"Jarvis…\"");
        }
    }

    private void onUtterance(byte[] wav, String mode, double seconds) {
        if (!running || busy) return;
        busy = true;
        pttArmed = false;
        stopCapture(); // pausa el VAD; el SCO sigue arriba por si el servidor ignora el audio
        setState("Pensando…");
        if ("ptt".equals(mode)) JarvisLog.add("🎙️ Pedido de " + seconds + " s → Jarvis");
        net.execute(() -> {
            JarvisClient.Reply r = JarvisClient.askVoice(wav, mode);
            main.post(() -> onReply(r, mode));
        });
    }

    // ───────────── Pedido al servidor y respuesta ─────────────

    private void askText(String text) {
        if (JarvisSpeaker.isSpeaking()) JarvisSpeaker.stop();
        busy = true;
        pttArmed = false;
        stopCapture();
        setState("Pensando…");
        JarvisLog.add("🗣️ " + text);
        net.execute(() -> {
            JarvisClient.Reply r = JarvisClient.ask(text);
            main.post(() -> onReply(r, "text"));
        });
    }

    private void onReply(JarvisClient.Reply r, String mode) {
        if (!running) return;
        if (r.ignored) {
            // Audio no dirigido a Jarvis: seguimos escuchando sin decir nada.
            busy = false;
            resumeListening(0);
            return;
        }
        if (!r.transcript.isEmpty() && !"text".equals(mode)) JarvisLog.add("🗣️ " + r.transcript);
        String meta = " [" + (r.server != null ? r.server : "sin servidor") + " · " + (r.millis / 100) / 10.0 + "s"
                + (r.tools.isEmpty() ? "" : " · " + r.tools) + "]";
        JarvisLog.add((r.error == null ? "🤖 " : "⚠️ ") + r.reply + meta);
        if (r.error != null) JarvisLog.add("   " + r.error);
        setState("Hablando…");
        // Cortamos el SCO para que el WAV de Aoede salga en A2DP; si estaba activo, damos tiempo a
        // que el A2DP se reanude así no se pierde el inicio de la respuesta.
        boolean wasSco = disableSco();
        main.postDelayed(() -> JarvisSpeaker.speak(this, r, () -> {
            busy = false;
            resumeListening(250);
        }), wasSco ? A2DP_RESUME_DELAY_MS : 0);
    }

    private void resumeListening(long delayMs) {
        if (!running) return;
        if (continuous || pttArmed) {
            main.postDelayed(() -> {
                if (running && !busy) startCapture();
            }, delayMs);
        } else {
            setState("Listo (push-to-talk)");
        }
    }

    // ───────────── Ruteo Bluetooth (estilo GemGlasses BluetoothAudioRouter) ─────────────

    /** Pone el audio en modo comunicación y abre el canal HFP/SCO de los anteojos. True si hay BT. */
    private boolean enableSco() {
        synchronized (scoLock) {
            am.setMode(AudioManager.MODE_IN_COMMUNICATION);
            boolean found = false;
            if (Build.VERSION.SDK_INT >= 31) {
                for (AudioDeviceInfo d : am.getAvailableCommunicationDevices()) {
                    if (isBtVoice(d.getType()) && am.setCommunicationDevice(d)) {
                        found = true;
                        break;
                    }
                }
            } else {
                found = am.isBluetoothScoAvailableOffCall() && findBtInput() != null;
            }
            if (found || Build.VERSION.SDK_INT < 31) {
                // OxygenOS 14 necesita además el camino legacy para levantar el canal SCO.
                am.startBluetoothSco();
                am.setBluetoothScoOn(true);
            }
            scoOn = true;
            return found;
        }
    }

    private boolean disableSco() {
        synchronized (scoLock) {
            if (!scoOn) return false;
            scoOn = false;
            if (Build.VERSION.SDK_INT >= 31) am.clearCommunicationDevice();
            am.setBluetoothScoOn(false);
            am.stopBluetoothSco();
            am.setMode(AudioManager.MODE_NORMAL);
            return true;
        }
    }

    private void waitForSco() {
        long deadline = System.currentTimeMillis() + SCO_CONNECT_TIMEOUT_MS;
        while (capturing && System.currentTimeMillis() < deadline) {
            if (Build.VERSION.SDK_INT >= 31) {
                AudioDeviceInfo d = am.getCommunicationDevice();
                if (d != null && isBtVoice(d.getType()) && am.isBluetoothScoOn()) return;
            } else if (am.isBluetoothScoOn()) {
                return;
            }
            try {
                Thread.sleep(50);
            } catch (InterruptedException e) {
                return;
            }
        }
    }

    private AudioDeviceInfo findBtInput() {
        for (AudioDeviceInfo d : am.getDevices(AudioManager.GET_DEVICES_INPUTS)) {
            if (isBtVoice(d.getType())) return d;
        }
        return null;
    }

    private static boolean isBtVoice(int type) {
        return type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO
                || (Build.VERSION.SDK_INT >= 31 && type == AudioDeviceInfo.TYPE_BLE_HEADSET);
    }

    /** En OxygenOS el SCO se llama como el teléfono ("CPH2415"); usamos el nombre A2DP de los anteojos. */
    private String describeSource(AudioDeviceInfo routed) {
        if (routed != null && isBtVoice(routed.getType())) {
            String name = glassesName(am);
            if (name == null) name = String.valueOf(routed.getProductName());
            return name + (routed.getType() == AudioDeviceInfo.TYPE_BLUETOOTH_SCO ? " (HFP SCO)" : " (LE Audio)");
        }
        return "Teléfono (Integrado)";
    }

    /** Nombre de los anteojos (o del dispositivo Bluetooth de audio conectado), o null. */
    static String glassesName(AudioManager am) {
        String any = null;
        for (AudioDeviceInfo d : am.getDevices(AudioManager.GET_DEVICES_OUTPUTS | AudioManager.GET_DEVICES_INPUTS)) {
            int t = d.getType();
            if (t != AudioDeviceInfo.TYPE_BLUETOOTH_A2DP && !isBtVoice(t)) continue;
            String name = String.valueOf(d.getProductName());
            if (name.contains("RB Meta") || name.toLowerCase().contains("ray-ban")) return name;
            if (any == null && t == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP) any = name;
        }
        return any;
    }

    // ───────────── PCM / WAV ─────────────

    private static double rms(short[] buf, int n) {
        double sum = 0;
        for (int i = 0; i < n; i++) sum += (double) buf[i] * buf[i];
        return Math.sqrt(sum / n);
    }

    private static void writePcm(ByteArrayOutputStream out, short[] samples) {
        ByteBuffer bb = ByteBuffer.allocate(samples.length * 2).order(ByteOrder.LITTLE_ENDIAN);
        for (short s : samples) bb.putShort(s);
        out.write(bb.array(), 0, bb.position());
    }

    private static byte[] toWav(byte[] pcm) {
        ByteBuffer h = ByteBuffer.allocate(44 + pcm.length).order(ByteOrder.LITTLE_ENDIAN);
        h.put("RIFF".getBytes()).putInt(36 + pcm.length).put("WAVE".getBytes());
        h.put("fmt ".getBytes()).putInt(16).putShort((short) 1).putShort((short) 1)
                .putInt(SAMPLE_RATE).putInt(SAMPLE_RATE * 2).putShort((short) 2).putShort((short) 16);
        h.put("data".getBytes()).putInt(pcm.length).put(pcm);
        return h.array();
    }

    // ───────────── Notificación ─────────────

    private void setState(String s) {
        state = s;
        updateNotification();
        JarvisLog.notifyListener();
    }

    private void updateNotification() {
        if (!running) return;
        getSystemService(NotificationManager.class).notify(NOTIF_ID, buildNotification());
    }

    private Notification buildNotification() {
        Intent open = new Intent(this, JarvisRayBanActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        Icon icon = Icon.createWithResource(this, R.drawable.ic_jarvis);
        return new Notification.Builder(this, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_jarvis)
                .setContentTitle("Jarvis Ray-Ban · " + state)
                .setContentText(continuous ? "Modo continuo: decí \"Jarvis …\" o tocá la patilla" : "Push-to-talk: tocá la patilla")
                .setOngoing(true)
                .setShowWhen(false)
                .setContentIntent(PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE))
                .addAction(new Notification.Action.Builder(icon, "🎙️ Hablar con Jarvis", servicePi(ACTION_PTT, 1)).build())
                .addAction(new Notification.Action.Builder(icon,
                        continuous ? "🔊 Modo Continuo OFF" : "🔊 Modo Continuo ON",
                        servicePi(ACTION_TOGGLE_CONTINUOUS, 2)).build())
                .addAction(new Notification.Action.Builder(icon, "Detener", servicePi(ACTION_STOP, 3)).build())
                .build();
    }

    private PendingIntent servicePi(String action, int requestCode) {
        Intent i = new Intent(this, JarvisGlassesService.class).setAction(action);
        return PendingIntent.getService(this, requestCode, i,
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }
}
