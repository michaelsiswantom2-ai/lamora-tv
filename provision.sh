#!/usr/bin/env bash
# Usage: [API=https://tv.example.com/api] [RESET=1] ./provision.sh rooms.csv app-release.apk
# rooms.csv: one TV per line ->  192.168.20.101,0101,secret-token-for-this-tv,wifi-password-for-this-room
#            (ip:port instead of ip for Wireless debugging; token is only needed when API is set;
#             the 4th column, a per-room Wi-Fi password, is optional)
# API   = your order server. It must be https:// (the app ignores anything else). Leave unset for WhatsApp / demo mode.
# RESET = also clear the previous guest (name, Do-Not-Disturb, theme, language) on each TV.
# Prints a summary at the end and exits non-zero if any TV failed.
PKG=com.lamorasagan.tv
command -v adb >/dev/null || { echo "adb not found"; exit 1; }
[ -f "$1" ] && [ -f "$2" ] || { echo "usage: [API=...] [RESET=1] $0 rooms.csv app-release.apk"; exit 1; }
case "${API:-}" in ""|https://*) ;; *) echo "API must start with https:// (got: $API)"; exit 1;; esac
OK=0; FAIL=""
while IFS=, read -r addr room token wifipass; do
  addr=$(echo "$addr" | tr -d '[:space:]'); [ -z "$addr" ] && continue
  case "$addr" in \#*) continue;; esac
  case "$addr" in *:*) S="$addr";; *) S="$addr:5555";; esac
  echo "== $S (room $room)"
  if ! adb connect "$S" >/dev/null 2>&1; then echo "   cannot connect"; FAIL="$FAIL $room"; continue; fi
  if adb -s "$S" install -r "$2" \
     && adb -s "$S" shell am start -n "$PKG/.MainActivity" --es room "$room" ${API:+--es api "$API"} ${token:+--es token "$token"} \
          ${wifipass:+--es wifipass "$wifipass"} ${RESET:+--ez reset true} \
     && adb -s "$S" shell cmd package set-home-activity "$PKG/.MainActivity"; then OK=$((OK+1)); else FAIL="$FAIL $room"; fi
  adb disconnect "$S" >/dev/null 2>&1
done < "$1"
echo; echo "done: $OK ok${FAIL:+, FAILED rooms:$FAIL}"
[ -z "$FAIL" ]
