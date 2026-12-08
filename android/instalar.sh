#!/usr/bin/env bash
# Compila la app Android con las preguntas actuales del repo y la instala por adb.
#
#   android/instalar.sh               # instala en todos los dispositivos conectados
#   android/instalar.sh <serial>...   # solo en esos dispositivos (ver `adb devices`)
#   android/instalar.sh --solo-apk    # solo compila android/build/TestGen.apk
#
# No usa Gradle: aapt2 + javac + d8 + apksigner del SDK de Android.
# Se reinstala encima (adb install -r), así que el progreso guardado se conserva
# mientras se firme con la misma clave (~/.android/debug.keystore).
set -euo pipefail

RAIZ="$(cd "$(dirname "$0")/.." && pwd)"
AND="$RAIZ/android"
B="$AND/build"
SDK="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Android/Sdk}}"
BT="$(ls -d "$SDK"/build-tools/*/ 2>/dev/null | sort -V | tail -1)"
JAR="$(ls -d "$SDK"/platforms/android-*/ 2>/dev/null | sort -V | tail -1)android.jar"
KS="${TESTGEN_KEYSTORE:-$HOME/.android/debug.keystore}"
ADB="$(command -v adb || echo "$SDK/platform-tools/adb")"

paso() { printf '\033[1;34m▸ %s\033[0m\n' "$*"; }
[ -n "$BT" ] && [ -f "$JAR" ] || { echo "No encuentro el SDK de Android en $SDK (define ANDROID_HOME)" >&2; exit 1; }

paso "Validando el banco de preguntas"
python3 "$RAIZ/scripts/preguntas.py" validar >/dev/null

paso "Preparando assets (web sin la parte de generación + preguntas)"
rm -rf "$B"
mkdir -p "$B/assets/web" "$B/assets/preguntas" "$B/gen" "$B/clases" "$B/dex"
cp "$RAIZ"/web/*.{html,js,css} "$B/assets/web/"
rm -f "$B/assets/web/generar.js"
cp "$AND/movil.css" "$B/assets/web/"
sed -i 's#</head>#  <link rel="stylesheet" href="movil.css">\n  <meta name="theme-color" content="\#3b5bdb">\n</head>#' "$B/assets/web/index.html"
(cd "$RAIZ/preguntas" && find . -name '*.json' -exec cp --parents {} "$B/assets/preguntas/" \;)
N_PREG="$(python3 -c 'import json,sys; print(sum(a.get("total", 0) for a in json.load(open(sys.argv[1])).get("asignaturas", [])))' "$RAIZ/preguntas/index.json" 2>/dev/null || echo '?')"

VCODE=$(( $(date +%s) / 60 ))
VNAME="$(git -C "$RAIZ" describe --always --dirty 2>/dev/null || echo dev)-$(date +%Y%m%d%H%M)"

paso "Compilando recursos (aapt2)"
"$BT/aapt2" compile --dir "$AND/res" -o "$B/res.zip"
"$BT/aapt2" link -o "$B/base.apk" -I "$JAR" --manifest "$AND/AndroidManifest.xml" \
  -A "$B/assets" --java "$B/gen" --version-code "$VCODE" --version-name "$VNAME" "$B/res.zip"

paso "Compilando Java (javac + d8)"
javac -nowarn --release 11 -cp "$JAR" -d "$B/clases" \
  $(find "$AND/src" "$B/gen" -name '*.java') 2>&1 | grep -v '^Note:' || true
"$BT/d8" --release --lib "$JAR" --min-api 24 --output "$B/dex" $(find "$B/clases" -name '*.class')
(cd "$B/dex" && zip -q "$B/base.apk" classes.dex)

paso "Firmando"
if [ ! -f "$KS" ]; then
  mkdir -p "$(dirname "$KS")"
  keytool -genkeypair -keystore "$KS" -storepass android -keypass android -alias androiddebugkey \
    -dname "CN=Android Debug,O=Android,C=US" -keyalg RSA -keysize 2048 -validity 10000 >/dev/null
fi
"$BT/zipalign" -f -p 4 "$B/base.apk" "$B/alineado.apk"
"$BT/apksigner" sign --ks "$KS" --ks-pass pass:android --key-pass pass:android \
  --ks-key-alias androiddebugkey --out "$B/TestGen.apk" "$B/alineado.apk"
echo "  $B/TestGen.apk ($VNAME, $N_PREG preguntas)"

[ "${1:-}" = "--solo-apk" ] && exit 0

if [ $# -gt 0 ]; then
  DISPOSITIVOS=("$@")
else
  mapfile -t DISPOSITIVOS < <("$ADB" devices | awk 'NR>1 && $2=="device" {print $1}')
fi
[ ${#DISPOSITIVOS[@]} -gt 0 ] || { echo "No hay dispositivos conectados con depuración USB (adb devices)" >&2; exit 1; }

for d in "${DISPOSITIVOS[@]}"; do
  modelo="$("$ADB" -s "$d" shell getprop ro.product.model 2>/dev/null | tr -d '\r')"
  paso "Instalando en $modelo ($d)"
  if ! salida="$("$ADB" -s "$d" install -r "$B/TestGen.apk" 2>&1)"; then
    echo "$salida" >&2
    if grep -q 'INSTALL_FAILED_UPDATE_INCOMPATIBLE' <<<"$salida"; then
      echo "  La app instalada está firmada con otra clave. Desinstálala (se pierde el progreso):" >&2
      echo "  $ADB -s $d uninstall es.testgen.app" >&2
    fi
    continue
  fi
  "$ADB" -s "$d" shell am start -n es.testgen.app/.MainActivity >/dev/null
  echo "  ✓ instalada y abierta"
done
