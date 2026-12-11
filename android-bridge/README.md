# Botonera Voice Bridge (Android nativo sin Gradle)

Proyecto fuente limpio y listo para editar/compilar tu propia APK de Android con:
- Push-to-Talk y escucha continua por micrófono del teléfono o Bluetooth/Ray-Ban Meta (HFP/SCO + BLE + A2DP).
- Configuración dinámica de URL del servidor y Bearer Token opcional desde la propia pantalla de la app (guardado en `SharedPreferences`).
- Reproducción automática de audio WAV devuelto por el backend (`audio_b64`) o TTS local de respaldo.
- Compilación directa en ~2 segundos sin Gradle (`aapt2` + `javac` + `d8` + `zipalign` + `apksigner`).

## Estructura del proyecto
- `AndroidManifest.xml` — Permisos (micrófono, Bluetooth, foreground service, notificaciones) y componentes.
- `build.sh` — Script de compilación directa a APK firmado.
- `res/drawable/ic_jarvis.xml` — Ícono vectorial de la app.
- `src/so/bus/jarvis/rayban/`
  - `JarvisRayBanActivity.java` — Pantalla principal (estado Bluetooth/mic/servidor, inputs de URL + token, PTT, escucha continua y log).
  - `JarvisClient.java` — Cliente HTTP (`/health`, `/api/ask`, `/api/voice?mode=ptt|continuous`) con header `Authorization: Bearer <token>` opcional.
  - `JarvisGlassesService.java` — Foreground Service de audio (grabación PCM 16 kHz -> WAV, VAD/wake-word, enrutamiento Bluetooth SCO/BLE).
  - `JarvisSpeaker.java` — Reproductor de respuesta WAV (`audio_b64`) y fallback a `TextToSpeech` de Android.
  - `JarvisMetaListenerService.java` — Listener opcional de notificaciones para disparadores externos.
  - `JarvisLog.java` — Buffer de logs en vivo para depuración en pantalla.

## Requisitos para compilar
1. **JDK 11 o superior** (en macOS: `brew install openjdk@21`, o setear `JAVA_HOME`).
2. **Android SDK** (`ANDROID_SDK_ROOT`, por defecto `~/Library/Android/sdk`) con:
   - `build-tools/35.0.0`
   - `platforms/android-35`
3. **Keystore de firma** (`~/.android/debug.keystore`, se genera con `keytool -genkey -v -keystore ~/.android/debug.keystore -storepass android -alias androiddebugkey -keypass android -keyalg RSA -keysize 2048 -validity 10000` si no existe, o pasar `JARVIS_KEYSTORE=/ruta/tu.keystore`).

## Cómo compilar e instalar
```sh
chmod +x build.sh
./build.sh ./botonera-bridge.apk
adb install -r ./botonera-bridge.apk
```

## Contrato de endpoints que espera la app
- `GET /health` -> `{"ok": true}`
- `POST /api/ask` (`Content-Type: application/json`)
  - Request: `{"text": "...", "client": "android-rayban"}`
  - Response: `{"ok": true, "reply": "texto", "audio_b64": "<wav base64 opcional>"}`
- `POST /api/voice?mode=ptt` (o `mode=continuous`, `Content-Type: audio/wav`, body WAV PCM16 16kHz)
  - Response: `{"ok": true, "transcript": "...", "reply": "...", "audio_b64": "<wav base64 opcional>", "ignored": false}`

## Cómo personalizarla para tu botonera
- Podés cambiar el `package` en `AndroidManifest.xml` y el `android:label` por el nombre de tu app.
- Podés setear tu URL por defecto en `JarvisClient.java` (`init`) o dejar que cada usuario la cargue en pantalla.
- Si querés sumar tus tarjetas de sesiones web (por ejemplo tu dashboard web/PWA) dentro de la misma APK, podés agregar un `WebView` en `JarvisRayBanActivity.java` apuntando a tu URL y reutilizar `JarvisGlassesService` / `JarvisSpeaker` para la capa de voz nativa y Bluetooth.
