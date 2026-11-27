#!/bin/sh
# Find out how this TV opens its own Live TV, before you roll the launcher out.
#   tools/find-live-tv.sh <tv-ip>
# Needs adb and "Network debugging" turned on in the TV's developer options. Changes nothing on the TV except
# opening the Live TV screen once (last step), so it is safe to run on a guest TV when the room is empty.
set -u
IP="${1:-}"
[ -n "$IP" ] || { echo "usage: $0 <tv-ip>" >&2; exit 2; }
adb connect "$IP:5555" >/dev/null 2>&1
A="adb -s $IP:5555"
$A get-state >/dev/null 2>&1 || { echo "Cannot reach $IP over adb." >&2; exit 1; }
echo "== Model"
$A shell getprop ro.product.model
echo
echo "== TV input services (a tuner shows here; HDMI inputs are separate)"
$A shell dumpsys tv_input 2>/dev/null | grep -i "TvInputInfo{id=" | sed 's/^ *//' | cut -c1-200
echo
echo "== Packages that look like live TV"
$A shell pm list packages 2>/dev/null | grep -iE 'livetv|live\.tv|tvonline|tuner|com\.android\.tv$|com\.google\.android\.tv$|mitvplus|tvhome' | sort
echo
echo "== What the system opens for the channel list"
$A shell cmd package resolve-activity --brief -a android.intent.action.VIEW -d content://android.media.tv/channel 2>/dev/null | tail -n 2
echo
echo "== Opening it now (watch the TV)"
$A shell am start -a android.intent.action.VIEW -d content://android.media.tv/channel 2>&1 | tail -n 3
echo
echo "If the TV's Live TV opened, the Live TV tile works as it is."
echo "If not, put the package from the list above into CONFIG.apps (the Live TV entry's second field) and rebuild."
