#!/usr/bin/env bash
# Usage: tools/checkout.sh <ip[:port]> [-n]
# Check-out reset for one TV: clears the previous guest from the launcher (name, Do-Not-Disturb, theme, language,
# read messages, departure date, Wi-Fi password override) and signs the guest out of the streaming apps.
#   -n   dry run: only print what would be done
# The room number, server address and token stay. Set the new guest afterwards with:
#   adb shell am start -n com.lamorasagan.tv/.MainActivity --es guest "Name" --es sal "Mr." [--es depart YYYY-MM-DD]
# WARNING: "pm clear" deletes the app's data, which signs the guest's accounts out. That is the point; do not
# list apps here whose data you need to keep.
PKG=com.lamorasagan.tv
# Streaming apps to sign out. Package names differ between TV makers and app versions: check yours with
#   adb shell pm list packages | grep -iE 'netflix|youtube|spotify|amazon|disney'
APPS="${APPS:-com.netflix.ninja com.google.android.youtube.tv com.spotify.tv.android com.amazon.amazonvideo.livingroom}"
command -v adb >/dev/null || { echo "adb not found"; exit 1; }
case "$1" in "") echo "usage: $0 <ip[:port]> [-n]"; exit 1;; *:*) S="$1";; *) S="$1:5555";; esac
DRY=""; [ "$2" = "-n" ] && DRY=1
adb connect "$S" >/dev/null 2>&1
adb -s "$S" get-state >/dev/null 2>&1 || { echo "cannot reach $S"; exit 1; }
run() { if [ -n "$DRY" ]; then echo "[dry run] adb shell $*"; else adb -s "$S" shell "$@" | tr -d '\r'; fi; }
echo "== $S: clearing the launcher's guest data"
run am start -n "$PKG/.MainActivity" --ez reset true
INSTALLED=$(adb -s "$S" shell pm list packages | tr -d '\r' | sed 's/^package://')
for a in $APPS; do
  if echo "$INSTALLED" | grep -qx "$a"; then echo "== signing out of $a"; run pm clear "$a"; else echo "-- $a is not installed, skipped"; fi
done
adb disconnect "$S" >/dev/null 2>&1
echo "done${DRY:+ (dry run: nothing was changed)}"
