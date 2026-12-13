---
name: android-emulator
description: Run the Sortund app on the local Android emulator and check a change by hand - start emulator + Metro (+ optionally the local backend/worker), drive the UI with adb/uiautomator, take screenshots. Use when asked to test on the emulator, run the app, reproduce a UI bug, or verify a frontend change in the real app.
---

# Testing Sortund on the Android emulator

Everything runs from Git Bash. Scripts live next to this file in `scripts/`; logs and screenshots go to
`$OUT` (default `%TEMP%/sortund-emu`, set `OUT=<scratchpad>` to keep them in the session scratchpad).

## Setup that already exists (don't recreate)

- SDK: `%LOCALAPPDATA%/Android/Sdk` (adb is **not** on PATH - scripts use the full path).
- AVD `Pixel_9_Pro` (1280x2856 px, density 3.5, so 1 dp = 3.5 px). Started with
  `-gpu swiftshader_indirect -no-snapshot-load -no-boot-anim -cores 6`; other GPU modes hung before.
  `hw.keyboard = no` in its `config.ini` on purpose so the on-screen keyboard shows (bottom-sheet tests).
- Dev client `com.sortund.dev` (activity `com.sortund.MainActivity`) is installed on the AVD. It only
  needs Metro, so JS/TS changes need no rebuild. A new native module needs
  `pnpm exec expo run:android` from `apps/frontend` (slow; tell the user first).
- Test music on the device: `/sdcard/Music/Test`, `/sdcard/Music/Sortund` (copies of `D:/Sortund/temp/*.mp3`).
  After pushing new files run
  `adb shell am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d file:///sdcard/...`.
- Full stack (`--full`): Docker container `sortund-pg-local` (Postgres), worker on :8000, backend on :3000,
  Metro started with `EXPO_PUBLIC_API_URL=http://localhost:3000`, `adb reverse` for 3000 and 8081.
  Without `--full` the app uses the API from `apps/frontend/.env` (production server).

## Workflow

1. `bash .claude/skills/android-emulator/scripts/up.sh [--full]` - run it with `run_in_background`
   (cold boot takes 2-4 min); it's idempotent, so it's also the "reconnect" command.
2. Wait for the bundle: `ui.sh wait-bundle` (or `grep Bundled $OUT/metro.log`). The first bundle takes ~1 min.
3. Navigate by text, not by coordinates: `ui.sh dump`, then `ui.sh tap "<regex>"`. The UI is in Ukrainian
   (bottom tabs: Музика, Медіатека, AI, Статистика; settings = the avatar button, desc "Налаштування").
   Icon buttons are matched by their
   `accessibilityLabel` (content-desc), e.g. `ui.sh tap "\|Більше\|"` for the three-dot menu buttons.
4. `ui.sh shot <name>` and open the PNG with Read to look at it. Check both the dump (what exists)
   and the screenshot (how it looks).
5. After editing code Metro hot-reloads by itself; if the screen looks stale use `ui.sh reload`.
6. Leave the emulator running unless the user asks to stop it (`scripts/down.sh`).

## Gotchas

- Prefix adb calls that take device paths with `MSYS_NO_PATHCONV=1` (Git Bash rewrites `/sdcard/...`).
- `uiautomator dump` fails while an animation is running - `sleep 1` after a tap before dumping.
  While a track plays it fails permanently ("could not get idle state") and returns the _previous_
  screen's dump - don't trust `tap` then. Pause first (`input keyevent KEYCODE_MEDIA_PAUSE`) or tap
  raw coordinates read off a screenshot (Read shows it scaled: multiply by the factor it reports).
- Undo state you changed while testing (favourites, playlists, edited tags) before finishing.
- Metro can keep serving old code (its file watcher missed a change; a reload doesn't help). If a
  change doesn't show up, `ui.sh metro-restart` (`--clear`, ~1 min). Check that it really
  restarted: `grep "Port 8081 is unavailable" $OUT/metro.log` means the old Metro is still serving.
  `taskkill` from Git Bash does not kill Metro's node.exe; the scripts use PowerShell `Stop-Process`.
  Verify on the device (a changed label in `ui.sh dump`); `curl`-ing a bundle URL is not the app's bundle.
- To see a drag in progress, hold it with raw touch events and take a screenshot in between:
  `input motionevent DOWN x y; input motionevent MOVE x y2` -> `ui.sh shot` -> `input motionevent UP x y2`.
- `up.sh` started with the old Metro launch line hung its caller until Metro exited; it's fixed, but
  never pipe a command that starts Metro without redirecting the background subshell.
- Modals (`PopoverMenu`, `Sheet`) appear in the dump as normal nodes; back = `input keyevent 4`.
- `input text` needs `%s` for spaces. Ukrainian text can't be typed through `input text`; use Latin test data.
- A red RN error screen / LogBox shows in the dump as text - always read the dump after a reload.
- Temporary debug hacks in source (e.g. forcing `signedIn`) must be marked `// TMPTEST` and removed;
  `grep -rn TMPTEST apps/frontend/src` must be empty before you finish.
- Don't commit screenshots; report what you checked and what you couldn't.
