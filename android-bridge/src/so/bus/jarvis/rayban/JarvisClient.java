package so.bus.jarvis.rayban;

import android.util.Base64;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/**
 * Cliente HTTP configurable del Botonera Voice Bridge. Lee URL y Bearer token opcional
 * desde SharedPreferences y solo reintenta en fallas de conexión.
 */
final class JarvisClient {
    static volatile String[] SERVERS = {"http://127.0.0.1:18895"};
    static volatile String[] SERVER_NAMES = {"Server"};
    static volatile String AUTH_TOKEN = "";

    static void init(android.content.Context ctx) {
        android.content.SharedPreferences sp = ctx.getSharedPreferences("botonera_bridge_prefs", android.content.Context.MODE_PRIVATE);
        String url = sp.getString("server_url", "http://127.0.0.1:18895").trim();
        if (url.endsWith("/")) url = url.substring(0, url.length() - 1);
        if (url.isEmpty()) url = "http://127.0.0.1:18895";
        SERVERS = new String[]{url};
        AUTH_TOKEN = sp.getString("auth_token", "").trim();
    }

    static void saveConfig(android.content.Context ctx, String url, String token) {
        url = url == null ? "" : url.trim();
        if (url.endsWith("/")) url = url.substring(0, url.length() - 1);
        if (url.isEmpty()) url = "http://127.0.0.1:18895";
        token = token == null ? "" : token.trim();
        ctx.getSharedPreferences("botonera_bridge_prefs", android.content.Context.MODE_PRIVATE)
           .edit().putString("server_url", url).putString("auth_token", token).apply();
        SERVERS = new String[]{url};
        AUTH_TOKEN = token;
    }
    private static final int[] CONNECT_TIMEOUT_MS = {2500, 5000};
    private static volatile int preferred = 0;

    static final class Reply {
        String transcript = "";
        String reply = "";
        String error;
        String server;
        String tools = "";
        boolean ignored;
        byte[] wav;
        long millis;
    }

    private JarvisClient() {}

    static Reply ask(String text) {
        try {
            JSONObject body = new JSONObject();
            body.put("text", text);
            body.put("client", "android-rayban");
            return post("/api/ask", "application/json; charset=utf-8", body.toString().getBytes(StandardCharsets.UTF_8));
        } catch (Exception e) {
            Reply r = new Reply();
            r.error = e.toString();
            return r;
        }
    }

    /** mode = "continuous" (el servidor exige "Jarvis" fuera de la ventana de seguimiento) o "ptt". */
    static Reply askVoice(byte[] wav, String mode) {
        return post("/api/voice?mode=" + mode, "audio/wav", wav);
    }

    private static Reply post(String path, String contentType, byte[] payload) {
        long t0 = System.currentTimeMillis();
        StringBuilder errors = new StringBuilder();
        for (int k = 0; k < SERVERS.length; k++) {
            int idx = (preferred + k) % SERVERS.length;
            HttpURLConnection c = null;
            try {
                c = (HttpURLConnection) new URL(SERVERS[idx] + path).openConnection();
                c.setConnectTimeout(CONNECT_TIMEOUT_MS[idx]);
                c.setReadTimeout(90000);
                c.setRequestMethod("POST");
                c.setDoOutput(true);
                c.setRequestProperty("Content-Type", contentType);
                if (!AUTH_TOKEN.isEmpty()) c.setRequestProperty("Authorization", "Bearer " + AUTH_TOKEN);
                c.setFixedLengthStreamingMode(payload.length);
                c.connect();
            } catch (Exception e) {
                if (c != null) c.disconnect();
                errors.append(SERVER_NAMES[idx]).append(": ").append(e.getClass().getSimpleName()).append(". ");
                continue;
            }
            Reply r = new Reply();
            r.server = SERVER_NAMES[idx];
            try {
                try (OutputStream os = c.getOutputStream()) {
                    os.write(payload);
                }
                int code = c.getResponseCode();
                JSONObject j = new JSONObject(readAll(code >= 400 ? c.getErrorStream() : c.getInputStream()));
                r.reply = j.optString("reply", "");
                r.transcript = j.optString("transcript", "");
                r.ignored = j.optBoolean("ignored", false);
                if (!j.optBoolean("ok", false)) r.error = j.optString("error", "HTTP " + code);
                String b64 = j.optString("audio_b64", "");
                if (!b64.isEmpty()) r.wav = Base64.decode(b64, Base64.DEFAULT);
                if (j.has("tools")) {
                    StringBuilder t = new StringBuilder();
                    for (int i = 0; i < j.getJSONArray("tools").length(); i++) {
                        JSONObject tool = j.getJSONArray("tools").getJSONObject(i);
                        if (t.length() > 0) t.append(", ");
                        t.append(tool.optString("name"));
                    }
                    r.tools = t.toString();
                }
                preferred = idx;
            } catch (Exception e) {
                r.error = r.server + ": " + e;
            } finally {
                c.disconnect();
            }
            if (r.reply.isEmpty() && r.error != null) r.reply = "Tuve un problema hablando con el servidor.";
            r.millis = System.currentTimeMillis() - t0;
            return r;
        }
        Reply r = new Reply();
        r.error = errors.toString().trim();
        r.reply = "No pude conectarme con el servidor configurado.";
        r.millis = System.currentTimeMillis() - t0;
        return r;
    }

    static final class GetReply {
        JSONObject json;
        String error;
        String server;
        long millis;
    }

    
    private static GetReply getJson(String path) {
        long t0 = System.currentTimeMillis();
        StringBuilder errors = new StringBuilder();
        for (int k = 0; k < SERVERS.length; k++) {
            int idx = (preferred + k) % SERVERS.length;
            HttpURLConnection c = null;
            try {
                c = (HttpURLConnection) new URL(SERVERS[idx] + path).openConnection();
                c.setConnectTimeout(CONNECT_TIMEOUT_MS[idx]);
                c.setReadTimeout(15000);
                c.setRequestMethod("GET");
                if (!AUTH_TOKEN.isEmpty()) c.setRequestProperty("Authorization", "Bearer " + AUTH_TOKEN);
                c.connect();
            } catch (Exception e) {
                if (c != null) c.disconnect();
                errors.append(SERVER_NAMES[idx]).append(": ").append(e.getClass().getSimpleName()).append(". ");
                continue;
            }
            GetReply r = new GetReply();
            r.server = SERVER_NAMES[idx];
            try {
                int code = c.getResponseCode();
                String body = readAll(code >= 400 ? c.getErrorStream() : c.getInputStream());
                JSONObject j = new JSONObject(body);
                r.json = j;
                if (code >= 400 || !j.optBoolean("ok", true)) {
                    r.error = j.optString("error", "HTTP " + code);
                }
                preferred = idx;
            } catch (Exception e) {
                r.error = r.server + ": " + e.getMessage();
            } finally {
                c.disconnect();
            }
            r.millis = System.currentTimeMillis() - t0;
            return r;
        }
        GetReply r = new GetReply();
        r.error = "Sin conexión al servidor (" + errors.toString().trim() + ")";
        r.millis = System.currentTimeMillis() - t0;
        return r;
    }

    /** Latencia en ms del GET /health, o -1 si no responde. */
    static long health(int idx) {
        long t0 = System.currentTimeMillis();
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(SERVERS[idx] + "/health").openConnection();
            c.setConnectTimeout(2500);
            c.setReadTimeout(3000);
            if (!AUTH_TOKEN.isEmpty()) c.setRequestProperty("Authorization", "Bearer " + AUTH_TOKEN);
            if (c.getResponseCode() != 200) return -1;
            JSONObject j = new JSONObject(readAll(c.getInputStream()));
            return j.optBoolean("ok") ? System.currentTimeMillis() - t0 : -1;
        } catch (Exception e) {
            return -1;
        } finally {
            if (c != null) c.disconnect();
        }
    }

    private static String readAll(InputStream in) throws java.io.IOException {
        if (in == null) return "{}";
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] buf = new byte[16384];
        int n;
        while ((n = in.read(buf)) > 0) bos.write(buf, 0, n);
        in.close();
        return new String(bos.toByteArray(), StandardCharsets.UTF_8);
    }
}
