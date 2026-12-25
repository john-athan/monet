#!/usr/bin/env bash
# Does a new photo still lead to a backup when Android has ended Monet's process? It does that all the time and
# starts the process again for a job; whatever is rescheduled on start can cancel that very job (fixed in 0.4).
# Needs a phone on adb (ANDROID_SERIAL when there are several) with a paired Monet that is not on screen, on a
# network its switches allow. Not part of validate.sh: it needs that phone.
# The new photo is one pixel in Pictures, a folder Monet leaves alone by default; it is deleted at the end.
# Forcing the job with "cmd jobscheduler run" is no substitute: without its real trigger it gets no network.
set -euo pipefail

pkg=dev.kaleve.monet
photo=monet-wake-test.png
png=iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==
backup_events() {
  adb shell dumpsys jobscheduler "$pkg" | grep -oE "(START|STOP): #[^ ]+/[0-9]+ #(Watch|Backup)Worker#.*$pkg.*" | sed -E 's#@androidx[^ ]*##' || true
  # Some Android 16 builds show only SystemJobService in dumpsys. A successful
  # WorkManager result with a NEW UUID also identifies this exact worker.
  adb logcat -d -s WM-WorkerWrapper:I | grep -oE 'Worker result SUCCESS for Work .*class=dev\.kaleve\.monet\.work\.BackupWorker,' || true
}
remove() { adb shell "content delete --uri content://media/external/images/media --where \"_display_name='$photo'\"; rm -f /sdcard/Pictures/$photo" >/dev/null; }
trap remove EXIT
fail=0

# wake <crash|kill>: end the process, add a photo, expect a backup that runs to its end.
# "crash" stands for every death the user did not ask for, such as low memory. "kill" is logged as the user's wish,
# like a swipe out of the recents, and then WorkManager reschedules every job on the next start.
wake() {
  local how=$1 before now ok=""
  echo "== $how, then a new photo"
  remove; sleep 1
  adb shell input keyevent KEYCODE_WAKEUP  # photos are taken with the screen on; asleep, Android holds jobs back
  adb shell am "$how" "$pkg" >/dev/null
  for _ in {1..5}; do sleep 1; [ -n "$(adb shell pidof "$pkg" || true)" ] || break; done
  [ -z "$(adb shell pidof "$pkg" || true)" ] || { echo "Monet is still running: leave the app and try again" >&2; exit 1; }
  before=$(backup_events)
  adb shell "echo $png | base64 -d > /sdcard/Pictures/$photo; content call --uri content://media --method scan_file --arg /sdcard/Pictures/$photo" >/dev/null
  # the watcher waits 10 seconds for more photos before it fires, and Android may add a minute to batch jobs
  for _ in {1..60}; do
    sleep 1
    now=$(backup_events | grep -vxFf <(echo "$before") || true)
    if grep -qE 'STOP: .*#BackupWorker#.*app called jobFinished|^Worker result SUCCESS for Work ' <<<"$now"; then ok=1; break; fi
  done
  echo "$now"
  if [ -n "$ok" ]; then echo "ok: a backup ran"; else echo "FAILED: no backup ran"; fail=1; fi
}

wake crash
wake kill
exit $fail
