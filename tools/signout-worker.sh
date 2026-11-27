#!/usr/bin/env bash
# After a check-out the TV forgets the guest by itself (name, cart, messages, theme, language). The guest's STREAMING accounts
# (Netflix, YouTube, Spotify, Prime Video) live in those apps, and Android gives no way to sign them out except over adb.
# This worker does that: it asks the server which rooms were checked out (Rooms page -> Check out), runs tools/checkout.sh
# for each TV, and tells the server it is done. Run it on any Linux machine on the hotel network that can reach the TVs
# (network debugging must be on in each TV) and the server.
#
#   STAFF_PASSWORD=... tools/signout-worker.sh --server https://tv.example.com --rooms /etc/lamora-tv/tv-ips.txt
#
#   --server URL        the order server (what the TVs use as their api address, without /api)
#   --rooms FILE        one TV per line, either "room ip" (whitespace or comma; # starts a comment)
#                           0516 10.0.5.16
#                           0517 10.0.5.17:5555
#                       or the very same rooms.csv you give provision.sh ("ip,room,token,wifi-password"): only the first two columns are read
#   --password-file F   read the staff password from a file instead of $STAFF_PASSWORD
#   --interval N        seconds between checks (default 60)
#   --once              check once and stop (for cron, or a test)
#   -n                  dry run: print what would happen, change nothing, confirm nothing
#
# A room is confirmed only after tools/checkout.sh succeeded. A TV that is off or unreachable stays on the list and is tried
# again on the next round. If the next guest has already checked in, the worker says so in its log: the sign-out then also
# clears whatever that guest has logged in since, so keep the interval short.
set -u
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SERVER="${SERVER:-}"; ROOMS="${ROOMS_FILE:-}"; INTERVAL=60; ONCE=""; DRY=""; PWFILE=""
while [ $# -gt 0 ]; do
  case "$1" in
    --server) SERVER="${2:-}"; shift 2;;
    --rooms) ROOMS="${2:-}"; shift 2;;
    --password-file) PWFILE="${2:-}"; shift 2;;
    --interval) INTERVAL="${2:-60}"; shift 2;;
    --once) ONCE=1; shift;;
    -n) DRY=1; shift;;
    -h|--help) sed -n '2,24p' "$0" | sed 's/^# \{0,1\}//'; exit 0;;
    *) echo "unknown option: $1 (try --help)"; exit 2;;
  esac
done
[ -n "$PWFILE" ] && STAFF_PASSWORD="$(tr -d '\r\n' < "$PWFILE")"
[ -n "$SERVER" ] || { echo "give the server address with --server"; exit 2; }
[ -n "${STAFF_PASSWORD:-}" ] || { echo "set STAFF_PASSWORD or use --password-file"; exit 2; }
[ -f "$ROOMS" ] || { echo "the room list '$ROOMS' is missing (--rooms FILE, one 'room ip' per line)"; exit 2; }
for c in curl node; do command -v "$c" >/dev/null || { echo "$c is needed"; exit 2; }; done
SERVER="${SERVER%/}"
log() { echo "$(date '+%F %T') $*"; }
api() { curl -fsS --max-time 20 -u "staff:$STAFF_PASSWORD" -H 'X-Staff: 1' "$@"; }
ip_of() { awk -v r="$1" 'BEGIN{FS="[ ,\t]+"} /^[ \t]*#/ {next} { if ($1 ~ /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+(:[0-9]+)?$/) { ip=$1; room=$2 } else { room=$1; ip=$2 } if (room==r) { print ip; exit } }' "$ROOMS" | tr -d '\r'; }

round() {
  local list err; err="$(mktemp)"
  if ! list="$(api "$SERVER/staff/api/signouts" 2>"$err")"; then
    if grep -q ' 401' "$err"; then log "the server refused the staff password (check STAFF_PASSWORD); will try again"
    else log "could not reach $SERVER: $(tr -d '\n' < "$err" | cut -c1-140); will try again"; fi
    rm -f "$err"; return 1
  fi
  rm -f "$err"
  printf '%s' "$list" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{for(const r of JSON.parse(s).rooms)console.log(r.room+" "+(r.occupied?1:0))}catch(e){process.exit(1)}})' | {
    while read -r room occ; do
      [ -n "$room" ] || continue
      ip="$(ip_of "$room")"
      if [ -z "$ip" ]; then log "room $room: no IP in $ROOMS, left on the list"; continue; fi
      [ "$occ" = 1 ] && log "room $room: a new guest has already checked in; the sign-out will also clear what they logged in"
      log "room $room ($ip): signing out"
      if [ -n "$DRY" ]; then timeout 120 "$HERE/checkout.sh" "$ip" -n >/dev/null 2>&1; log "room $room: dry run, not confirmed"; continue; fi
      if timeout 180 "$HERE/checkout.sh" "$ip" >/dev/null 2>&1; then
        if api -H 'Content-Type: application/json' -d "{\"room\":\"$room\"}" "$SERVER/staff/api/signouts/ack" >/dev/null; then log "room $room: done"; else log "room $room: signed out, but the server did not take the confirmation (will be repeated)"; fi
      else log "room $room: the TV did not answer (off, or network debugging is not on); will try again"; fi
    done
  }
}

if [ -n "$ONCE" ]; then round; exit 0; fi
log "signing out checked-out rooms every ${INTERVAL}s (server $SERVER)"
while true; do round; sleep "$INTERVAL"; done
