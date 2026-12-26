#!/bin/bash
# Drives the app on the emulator through uiautomator; coordinates are physical pixels (1280x2856).
#   ui.sh dump                 visible elements: text|content-desc|centre x y
#   ui.sh tap "<regex>" [n]    tap the n-th (default 0) element whose "text|desc|" line matches
#   ui.sh shot <name>          screenshot -> $OUT/<name>.png (prints the path; open it with Read)
#   ui.sh reload               (re)open the dev client on Metro (localhost:8081), which reloads the JS
#   ui.sh wait-bundle          wait until Metro logs a fresh "Bundled"/"failed" line
#   ui.sh metro-restart        restart Metro with --clear (stale code after reload), then reload
# Raw input: "$ADB" -s emulator-5554 shell input tap X Y | input text abc | input keyevent 4 (back)
set -u
ADB="$LOCALAPPDATA/Android/Sdk/platform-tools/adb.exe"
DEV=emulator-5554
APP=com.sortund.dev
OUT="${OUT:-$TEMP/sortund-emu}"
mkdir -p "$OUT"
export MSYS_NO_PATHCONV=1

dump() {
    "$ADB" -s $DEV shell 'uiautomator dump /data/local/tmp/ui.xml >/dev/null; cat /data/local/tmp/ui.xml' |
        tr '>' '\n' | grep -E 'bounds=' |
        sed -nE 's/.*text="([^"]*)".*content-desc="([^"]*)".*bounds="\[([0-9]+),([0-9]+)\]\[([0-9]+),([0-9]+)\]".*/\1|\2|\3 \4 \5 \6/p' |
        awk -F'|' '($1!="" || $2!="") { split($3,b," "); printf "%s|%s|%d %d\n", $1, $2, (b[1]+b[3])/2, (b[2]+b[4])/2 }'
}

case "${1:-}" in
dump) dump ;;
tap)
    n=${3:-0}
    line=$(dump | grep -E "$2" | sed -n "$((n + 1))p")
    if [ -z "$line" ]; then echo "NOT FOUND: $2"; exit 1; fi
    xy=${line##*|}
    "$ADB" -s $DEV shell input tap $xy
    echo "tapped: $line"
    ;;
shot)
    "$ADB" -s $DEV exec-out screencap -p >"$OUT/$2.png"
    echo "$OUT/$2.png"
    ;;
reload)
    "$ADB" -s $DEV shell "am force-stop $APP; am start -n $APP/com.sortund.MainActivity -a android.intent.action.VIEW -d 'exp+sortund://expo-development-client/?url=http%3A%2F%2Flocalhost%3A8081'" | tail -1
    ;;
wait-bundle)
    before=$(grep -cE "Bundled|Bundling failed" "$OUT/metro.log" 2>/dev/null)
    for i in $(seq 1 90); do
        now=$(grep -cE "Bundled|Bundling failed" "$OUT/metro.log" 2>/dev/null)
        [ "${now:-0}" -gt "${before:-0}" ] && break
        sleep 2
    done
    grep -E "Bundled|Bundling failed|ERROR" "$OUT/metro.log" | tail -2
    sleep 3
    ;;
metro-restart)
    # taskkill from Git Bash silently fails on Metro's node.exe; Stop-Process works.
    powershell -NoProfile -Command "Get-NetTCPConnection -LocalPort 8081 -State Listen -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id \$_.OwningProcess -Force }"
    sleep 2
    if netstat -ano | grep -qE ':8081 .*LISTENING'; then echo "port 8081 still busy"; exit 1; fi
    root="$(cd "$(dirname "$0")/../../../.." && pwd)"
    (cd "$root/apps/frontend" && CI=1 nohup pnpm exec expo start --dev-client --port 8081 --clear >"$OUT/metro.log" 2>&1 &) >/dev/null 2>&1 </dev/null
    for i in $(seq 1 60); do curl -s -m 3 -o /dev/null http://127.0.0.1:8081/status && break; sleep 2; done
    "$0" reload >/dev/null
    "$0" wait-bundle
    ;;
*) sed -n '2,10p' "$0" ;;
esac
