#!/bin/sh
# Build sin Gradle: aapt2 + javac + d8 + zipalign + apksigner -> /tmp/botonera-bridge.apk
set -eu
cd "$(dirname "$0")"
JAVA_HOME=${JAVA_HOME:-/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home}
SDK=${ANDROID_SDK_ROOT:-$HOME/Library/Android/sdk}
BT="$SDK/build-tools/35.0.0"
JAR="$SDK/platforms/android-35/android.jar"
KS=${JARVIS_KEYSTORE:-$HOME/.android/debug.keystore}
OUT=${1:-/tmp/botonera-bridge.apk}
export JAVA_HOME PATH="$JAVA_HOME/bin:$PATH"

rm -rf build && mkdir -p build/gen build/classes build/dex
"$BT/aapt2" compile --dir res -o build/res.zip
"$BT/aapt2" link -I "$JAR" --manifest AndroidManifest.xml --java build/gen \
    --min-sdk-version 26 --target-sdk-version 34 -o build/base.apk build/res.zip
javac --release 11 -classpath "$JAR" -encoding UTF-8 -nowarn \
    -d build/classes $(find src build/gen -name '*.java')
"$BT/d8" --release --min-api 26 --lib "$JAR" --output build/dex $(find build/classes -name '*.class')
cp build/base.apk build/unsigned.apk
(cd build/dex && zip -q -j ../unsigned.apk classes.dex)
"$BT/zipalign" -f -p 4 build/unsigned.apk build/aligned.apk
"$BT/apksigner" sign --ks "$KS" --ks-pass pass:android --key-pass pass:android \
    --ks-key-alias androiddebugkey --out "$OUT" build/aligned.apk
"$BT/apksigner" verify "$OUT"
echo "APK OK: $OUT ($(du -h "$OUT" | cut -f1))"
