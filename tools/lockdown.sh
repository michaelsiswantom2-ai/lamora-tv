#!/usr/bin/env bash
# Usage: tools/lockdown.sh <ip[:port]> on|off [--apply]
# Disables (on) or re-enables (off) apps on the TV that guests should not use, for example the Play Store or a browser.
# DRY RUN BY DEFAULT: without --apply it only prints what it would do. It only touches packages that really exist on
# that TV, and it uses "pm disable-user", which is undone by "off" (or by "pm enable <package>").
#
# The package list below is a STARTING POINT, not verified for your TV model. Check what is installed first:
#   adb shell pm list packages | sort
# and edit PACKAGES (or pass PACKAGES="a.b.c d.e.f" in the environment). Never add the TV's own launcher unless you
# have another Home app set (this one), and keep a way back: try one TV first.
PACKAGES="${PACKAGES:-com.android.vending com.android.chrome com.google.android.apps.youtube.music com.google.android.play.games}"
command -v adb >/dev/null || { echo "adb not found"; exit 1; }
case "$1" in "") echo "usage: $0 <ip[:port]> on|off [--apply]"; exit 1;; *:*) S="$1";; *) S="$1:5555";; esac
case "$2" in on) CMD="disable-user --user 0";; off) CMD="enable";; *) echo "usage: $0 <ip[:port]> on|off [--apply]"; exit 1;; esac
APPLY=""; [ "$3" = "--apply" ] && APPLY=1
adb connect "$S" >/dev/null 2>&1
adb -s "$S" get-state >/dev/null 2>&1 || { echo "cannot reach $S"; exit 1; }
INSTALLED=$(adb -s "$S" shell pm list packages -u | tr -d '\r' | sed 's/^package://')
for p in $PACKAGES; do
  if ! echo "$INSTALLED" | grep -qx "$p"; then echo "-- $p: not on this TV, skipped"; continue; fi
  if [ -n "$APPLY" ]; then echo "== $2: $p"; adb -s "$S" shell pm $CMD "$p" | tr -d '\r'; else echo "[dry run] pm $CMD $p"; fi
done
adb disconnect "$S" >/dev/null 2>&1
if [ -z "$APPLY" ]; then echo "Nothing was changed. Add --apply to do it."; fi
