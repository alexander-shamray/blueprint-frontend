#!/usr/bin/env bash
# Installs the emulator on a hosted Linux runner and makes the `walk` device boot.sh boots.
set -euo pipefail
image='system-images;android-36;google_apis;x86_64'

echo 'KERNEL=="kvm", GROUP="kvm", MODE="0666", OPTIONS+="static_node=kvm"' \
  | sudo tee /etc/udev/rules.d/99-kvm.rules
sudo udevadm control --reload-rules
sudo udevadm trigger --name-match=kvm

tools="$ANDROID_HOME/cmdline-tools/latest/bin"
export ANDROID_AVD_HOME="$HOME/.android/avd"
mkdir -p "$ANDROID_AVD_HOME"
# `yes` dies of a closed pipe once the licences are answered, so its exit is not the install's.
for attempt in 1 2 3; do
  if (set +o pipefail; yes | "$tools/sdkmanager" --install emulator platform-tools "$image" > sdkmanager.log); then
    break
  fi
  tail -n 30 sdkmanager.log
  echo "The emulator's download failed (attempt $attempt)." >&2
  if [ "$attempt" = 3 ]; then exit 1; fi
  sleep 10
done

echo no | "$tools/avdmanager" create avd --name walk --package "$image" --device pixel_7
# Every pixel is drawn by the processor, so a quarter of the phone's, at the same layout.
sed -i -E '/^hw\.(lcd\.(width|height|density)|cpu\.ncore)=/d' "$ANDROID_AVD_HOME/walk.avd/config.ini"
printf '%s\n' hw.lcd.width=540 hw.lcd.height=1200 hw.lcd.density=210 hw.cpu.ncore=4 \
  >> "$ANDROID_AVD_HOME/walk.avd/config.ini"
echo "ANDROID_AVD_HOME=$ANDROID_AVD_HOME" >> "$GITHUB_ENV"
printf '%s\n' "$ANDROID_HOME/platform-tools" "$ANDROID_HOME/emulator" >> "$GITHUB_PATH"
