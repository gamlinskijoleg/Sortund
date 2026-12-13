#!/bin/bash
# Brings the app up on the Android emulator: emulator, Metro, port forwarding, dev client.
#   up.sh          frontend only (local library, offline features); API from apps/frontend/.env
#   up.sh --full   also Docker Postgres, AI worker and backend locally; the app talks to localhost:3000
# Idempotent: anything already running is reused. Background launches redirect the whole
# subshell, otherwise it keeps this script's stdout open and a caller piping it never finishes.
# Logs go to $OUT (default %TEMP%/sortund-emu).
set -u
SDK="$LOCALAPPDATA/Android/Sdk"
ADB="$SDK/platform-tools/adb.exe"
DEV=emulator-5554
APP=com.sortund.dev
OUT="${OUT:-$TEMP/sortund-emu}"
ROOT="$(cd "$(dirname "$0")/../../../.." && pwd)"
FULL=0; [ "${1:-}" = "--full" ] && FULL=1
mkdir -p "$OUT"

if ! tasklist | grep -qi qemu-system; then
    echo "starting emulator…"
    powershell -NoProfile -Command "Start-Process -WindowStyle Hidden '$SDK/emulator/emulator.exe' -ArgumentList '-avd','Pixel_9_Pro','-gpu','swiftshader_indirect','-no-snapshot-load','-no-boot-anim','-cores','6'"
fi

if [ $FULL = 1 ]; then
    docker info >/dev/null 2>&1 || powershell -NoProfile -Command 'Start-Process "C:\Program Files\Docker\Docker\Docker Desktop.exe"'
    for i in $(seq 1 100); do docker info >/dev/null 2>&1 && break; sleep 3; done
    docker start sortund-pg-local >/dev/null
    for i in $(seq 1 30); do docker exec sortund-pg-local pg_isready -U postgres >/dev/null 2>&1 && break; sleep 2; done
    curl -s -o /dev/null http://127.0.0.1:8000/health ||
        (cd "$ROOT/apps/ai-worker" && ENABLE_WHISPER=false nohup uv run uvicorn app.main:app --host 127.0.0.1 --port 8000 >"$OUT/worker.log" 2>&1 &) >/dev/null 2>&1 </dev/null
    curl -s -o /dev/null http://127.0.0.1:3000/ ||
        (cd "$ROOT/apps/backend" && nohup pnpm exec nest start >"$OUT/backend.log" 2>&1 &) >/dev/null 2>&1 </dev/null
fi

if ! curl -s -m 3 -o /dev/null http://127.0.0.1:8081/status; then
    echo "starting Metro…"
    if [ $FULL = 1 ]; then
        (cd "$ROOT/apps/frontend" && CI=1 EXPO_PUBLIC_API_URL=http://localhost:3000 nohup pnpm exec expo start --dev-client --port 8081 >"$OUT/metro.log" 2>&1 &) >/dev/null 2>&1 </dev/null
    else
        (cd "$ROOT/apps/frontend" && CI=1 nohup pnpm exec expo start --dev-client --port 8081 >"$OUT/metro.log" 2>&1 &) >/dev/null 2>&1 </dev/null
    fi
fi

for i in $(seq 1 150); do
    [ "$("$ADB" -s $DEV shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = "1" ] && break
    sleep 3
done
for i in $(seq 1 60); do curl -s -m 3 -o /dev/null http://127.0.0.1:8081/status && break; sleep 2; done

"$ADB" -s $DEV reverse tcp:8081 tcp:8081 >/dev/null
[ $FULL = 1 ] && "$ADB" -s $DEV reverse tcp:3000 tcp:3000 >/dev/null
"$ADB" -s $DEV shell "settings put global hide_error_dialogs 1;
    pm grant $APP android.permission.READ_MEDIA_AUDIO;
    pm grant $APP android.permission.POST_NOTIFICATIONS;
    input keyevent KEYCODE_WAKEUP; wm dismiss-keyguard" 2>/dev/null

"$(dirname "$0")/ui.sh" reload >/dev/null

echo "boot=$("$ADB" -s $DEV shell getprop sys.boot_completed | tr -d '\r')" \
    "metro=$(curl -s -m 3 -o /dev/null -w '%{http_code}' http://127.0.0.1:8081/status)" \
    "installed=$("$ADB" -s $DEV shell pm list packages $APP | grep -c $APP)"
echo "logs: $OUT  (wait for 'Bundled' in metro.log before looking at the screen)"
