package so.bus.jarvis.rayban;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.media.MediaPlayer;
import android.media.ToneGenerator;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;

import java.io.File;
import java.io.FileOutputStream;
import java.util.Locale;

/**
 * Reproduce la respuesta de Jarvis en los parlantes open-ear de los Ray-Ban (ruta A2DP /
 * USAGE_MEDIA con foco transitorio que baja el volumen de la música). Si el servidor no
 * devolvió audio, usa el TTS de Android en es-AR. Todos los métodos se llaman en el hilo main.
 */
final class JarvisSpeaker {
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static final AudioAttributes ATTRS = new AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_MEDIA)
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
            .build();
    private static MediaPlayer player;
    private static TextToSpeech tts;
    private static boolean ttsReady;
    private static AudioFocusRequest focus;
    private static Runnable pendingDone;
    private static int generation;

    private JarvisSpeaker() {}

    static void init(Context ctx) {
        if (tts != null) return;
        tts = new TextToSpeech(ctx.getApplicationContext(), status -> {
            ttsReady = status == TextToSpeech.SUCCESS;
            if (ttsReady) {
                tts.setLanguage(new Locale("es", "AR"));
                tts.setAudioAttributes(ATTRS);
            }
        });
    }

    static void speak(Context ctx, JarvisClient.Reply r, Runnable onDone) {
        stop();
        pendingDone = onDone;
        int gen = generation;
        if (r.wav != null && r.wav.length > 44) {
            playWav(ctx, r.wav, r.reply, gen);
        } else if (r.reply != null && !r.reply.isEmpty()) {
            speakTts(ctx, r.reply, gen);
        } else {
            finish(ctx, gen);
        }
    }

    static boolean isSpeaking() {
        return player != null || pendingDone != null;
    }

    /** Corta la reproducción en curso (barge-in) sin disparar el callback. */
    static void stop() {
        generation++;
        pendingDone = null;
        if (player != null) {
            try {
                player.stop();
            } catch (Exception ignored) {
            }
            player.release();
            player = null;
        }
        if (tts != null && ttsReady) tts.stop();
    }

    static void chime() {
        try {
            ToneGenerator tg = new ToneGenerator(AudioManager.STREAM_MUSIC, 60);
            tg.startTone(ToneGenerator.TONE_PROP_ACK, 160);
            MAIN.postDelayed(tg::release, 400);
        } catch (RuntimeException ignored) {
            // ToneGenerator puede fallar si el audio está ocupado; el chime es cosmético.
        }
    }

    private static void playWav(Context ctx, byte[] wav, String fallbackText, int gen) {
        try {
            File f = new File(ctx.getCacheDir(), "jarvis_reply.wav");
            try (FileOutputStream fos = new FileOutputStream(f)) {
                fos.write(wav);
            }
            requestFocus(ctx);
            player = new MediaPlayer();
            player.setAudioAttributes(ATTRS);
            player.setDataSource(f.getPath());
            player.setOnCompletionListener(mp -> finish(ctx, gen));
            player.setOnErrorListener((mp, what, extra) -> {
                JarvisLog.add("⚠️ Error reproduciendo audio (" + what + "), uso TTS local");
                releasePlayer();
                speakTts(ctx, fallbackText, gen);
                return true;
            });
            player.prepare();
            player.start();
        } catch (Exception e) {
            JarvisLog.add("⚠️ No pude reproducir el WAV: " + e.getMessage());
            releasePlayer();
            speakTts(ctx, fallbackText, gen);
        }
    }

    private static void speakTts(Context ctx, String text, int gen) {
        if (tts == null || !ttsReady || text == null || text.isEmpty()) {
            init(ctx);
            finish(ctx, gen);
            return;
        }
        requestFocus(ctx);
        tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
            @Override public void onStart(String id) {}
            @Override public void onDone(String id) { MAIN.post(() -> finish(ctx, gen)); }
            @Override public void onError(String id) { MAIN.post(() -> finish(ctx, gen)); }
        });
        tts.speak(text, TextToSpeech.QUEUE_FLUSH, new Bundle(), "jarvis");
    }

    private static void requestFocus(Context ctx) {
        AudioManager am = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
        focus = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
                .setAudioAttributes(ATTRS).build();
        am.requestAudioFocus(focus);
    }

    private static void releasePlayer() {
        if (player != null) {
            player.release();
            player = null;
        }
    }

    private static void finish(Context ctx, int gen) {
        if (gen != generation) return; // callback de una reproducción ya cortada
        releasePlayer();
        if (focus != null) {
            ((AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE)).abandonAudioFocusRequest(focus);
            focus = null;
        }
        Runnable done = pendingDone;
        pendingDone = null;
        if (done != null) done.run();
    }
}
