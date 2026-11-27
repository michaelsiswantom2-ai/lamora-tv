#!/usr/bin/env bash
# Usage: tools/check-tv.sh <ip[:port]>
# Reads the real numbers from one TV: screen, RAM, free storage, WebView version, and what the app uses.
# Run it with the TV on the guest home screen, then again after opening Netflix and coming back.
PKG=com.lamorasagan.tv
command -v adb >/dev/null || { echo "adb not found"; exit 1; }
case "$1" in "") echo "usage: $0 <ip[:port]>"; exit 1;; *:*) S="$1";; *) S="$1:5555";; esac
adb connect "$S" >/dev/null 2>&1
adb -s "$S" get-state >/dev/null 2>&1 || { echo "cannot reach $S (is ADB / network debugging on?)"; exit 1; }
tv() { adb -s "$S" shell "$@" | tr -d '\r'; }

echo "== Device"
echo "model:      $(tv getprop ro.product.model)"
echo "android:    $(tv getprop ro.build.version.release) (API $(tv getprop ro.build.version.sdk))"
echo "screen:     $(tv wm size | tail -1)   $(tv wm density | tail -1)"
echo "== Memory"
tv grep -E 'MemTotal|MemAvailable' /proc/meminfo
echo "== Storage (/data)"
tv df -h /data | tail -1
echo "== WebView (page needs 84 or newer)"
tv dumpsys webviewupdate | grep -iE 'current webview package|version' | head -3
echo "== App"
tv pm path "$PKG" | head -1
APK=$(tv pm path "$PKG" | head -1 | sed 's/^package://')
[ -n "$APK" ] && echo "apk size:   $(tv ls -l "$APK" | awk '{printf "%.2f MB\n", $5/1048576}')"
echo "app data:   $(tv du -sk /data/data/$PKG 2>/dev/null | awk '{print $1 " KB"}') (needs root; blank = not readable)"
echo "-- processes using memory (PSS, MB)"
tv dumpsys meminfo | grep -E "$PKG|webview|sandboxed_process" | head -6
echo
echo "Tip: PSS of $PKG plus its sandboxed_process line is the page's real cost. After opening another app,"
echo "that line should disappear (the page is released); if it stays, the page was not destroyed."
