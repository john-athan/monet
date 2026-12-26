#!/usr/bin/env bash
# Does Monet come through a reboot? The process that BOOT_COMPLETED starts may not do everything another one may:
# starting the dataSync service from it ended the app twice in a row, and Android then held back all its jobs.
# Needs an emulator with a paired Monet (ANDROID_SERIAL when there are several); it reboots it, so never a phone.
# The server need not be reachable. Not part of validate.sh: it needs that emulator.
set -euo pipefail

[ "$(adb shell getprop ro.kernel.qemu | tr -d '\r')" = 1 ] || { echo "not an emulator: will not reboot it" >&2; exit 1; }
# A run that is still waiting from before would start the process first, as a job, where the start is allowed.
# Job 3 is Jobs.NOW; the wait lets Android write its job list.
adb shell cmd jobscheduler cancel dev.kaleve.monet 3 >/dev/null
sleep 5
adb logcat -c
adb reboot
adb wait-for-device
ran=""
crash=""
# boot takes a while, and the broadcast that starts Monet comes late in it
for _ in {1..90}; do
  sleep 1
  crash=$(adb logcat -d -b crash 2>/dev/null | grep -A4 'Process: dev.kaleve.monet' || true)
  [ -z "$crash" ] || break
  if [ -z "$ran" ] && adb logcat -d -s Monet:I 2>/dev/null | grep -q 'job backup-.* finished'; then
    ran=$SECONDS
  fi
  # a few seconds more: the service is started off the thread that logs the run
  if [ -n "$ran" ] && ((SECONDS - ran >= 10)); then break; fi
done
if [ -n "$crash" ]; then echo "$crash"; echo "FAILED: Monet crashed after the reboot"; exit 1; fi
[ -n "$ran" ] || { echo "FAILED: no backup ran after the reboot"; exit 1; }
echo "ok: a backup ran after the reboot, no crash"
