#!/bin/bash
# Drives the app on the emulator through uiautomator; coordinates are physical pixels (1280x2856).
#   ui.sh dump                 visible elements: text|content-desc|centre x y
#   ui.sh tap "<regex>" [n]    tap the n-th (default 0) element whose "text|desc|" line matches
#   ui.sh shot <name>          screenshot -> $OUT/<name>.png (prints the path; open it with Read)
#   ui.sh reload               (re)open the dev client on Metro (localhost:8081) — reloads the JS
#   ui.sh wait-bundle          wait until Metro logs a fresh "Bundled"/"failed" line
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
    before=$(grep -cE "Bundled|Bundling failed" "$OUT/metro.log" 2>/dev/null || echo 0)
    for i in $(seq 1 90); do
        now=$(grep -cE "Bundled|Bundling failed" "$OUT/metro.log" 2>/dev/null || echo 0)
        [ "$now" -gt "$before" ] && break
        sleep 2
    done
    grep -E "Bundled|Bundling failed|ERROR" "$OUT/metro.log" | tail -2
    sleep 3
    ;;
*) sed -n '2,9p' "$0" ;;
esac
