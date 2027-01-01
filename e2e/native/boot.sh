#!/usr/bin/env bash
# Boots the `walk` emulator emulator.yml made and installs the debug APK on it. `emulator.ended`
# appears when the emulator's process does, which is how the workflow tells its crash from a finding.
set -euo pipefail
rm -f emulator.ended
{
  emulator -avd walk -no-window -no-audio -no-boot-anim -no-snapshot \
    -gpu swiftshader_indirect -memory 3072 || echo "the emulator exited $?"
  touch emulator.ended
} >> emulator.log 2>&1 &

until [ "$(timeout 10 adb shell getprop sys.boot_completed 2> /dev/null | tr -d '\r')" = 1 ]; do
  if [ -e emulator.ended ]; then
    echo "The emulator ended as it booted." >&2
    exit 1
  fi
  sleep 2
done
# The runner is slow enough for a dialog about it to cover the screen.
adb shell settings put global hide_error_dialogs 1
for scale in window_animation transition_animation animator_duration; do
  adb shell settings put global "${scale}_scale" 0
done
# A first boot goes on working after it says it is done, and starves what is started then.
for _ in $(seq 40); do
  read -r load _ < <(adb shell cat /proc/loadavg)
  echo "load $load"
  if [ "${load%.*}" -lt 4 ]; then break; fi
  sleep 5
done
# Not `npm run emulator:android:run`: it gives the app five seconds to start, which an emulator
# drawing in software can miss, and then kills the adb server. The walk starts the app itself.
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
