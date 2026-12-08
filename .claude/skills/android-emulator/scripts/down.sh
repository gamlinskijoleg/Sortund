#!/bin/bash
# Stops the emulator and Metro started by up.sh (backend/worker, if any, keep running).
ADB="$LOCALAPPDATA/Android/Sdk/platform-tools/adb.exe"
"$ADB" -s emulator-5554 emu kill 2>/dev/null
sleep 3
taskkill //F //IM qemu-system-x86_64.exe >/dev/null 2>&1
pid=$(netstat -ano | grep -E ':8081 .*LISTENING' | awk '{print $NF}' | head -1)
[ -n "$pid" ] && taskkill //F //T //PID "$pid" >/dev/null 2>&1
echo stopped
