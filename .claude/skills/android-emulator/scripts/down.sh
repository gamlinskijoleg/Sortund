#!/bin/bash
# Stops the emulator and Metro started by up.sh (backend/worker, if any, keep running).
ADB="$LOCALAPPDATA/Android/Sdk/platform-tools/adb.exe"
"$ADB" -s emulator-5554 emu kill 2>/dev/null
sleep 3
taskkill //F //IM qemu-system-x86_64.exe >/dev/null 2>&1
# taskkill from Git Bash silently fails on Metro's node.exe; Stop-Process works.
powershell -NoProfile -Command "Get-NetTCPConnection -LocalPort 8081 -State Listen -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id \$_.OwningProcess -Force }"
echo stopped
