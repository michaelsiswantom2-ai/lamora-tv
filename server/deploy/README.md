# Putting the server into service

This is the checklist for the hotel's IT person. It takes about an hour. Nothing here needs a programmer.

## What you need
- One small Linux machine on the hotel network that stays on (a mini PC or a VM is fine). Debian or Ubuntu, **Node 18 or newer** (`node --version`).
- A name for it that the TVs can reach over **https**, for example `tv.lamorasagan-yogyakarta.com` (the TV app refuses plain http).
- The room numbers, and the TVs' IP addresses (for provisioning and for the sign-out worker).

## 1. Install
```bash
sudo useradd --system --home /var/lib/lamora-tv --create-home lamora
sudo mkdir -p /opt/lamora-tv /etc/lamora-tv /var/lib/lamora-tv
sudo cp -r server tools /opt/lamora-tv/           # from the unzipped project folder
sudo cp server/deploy/server.env.example /etc/lamora-tv/server.env
sudo chown -R lamora:lamora /var/lib/lamora-tv
sudo chmod 640 /etc/lamora-tv/server.env && sudo chown root:lamora /etc/lamora-tv/server.env
sudo nano /etc/lamora-tv/server.env               # set three DIFFERENT passwords of 8+ characters
```

## 2. One secret per TV
```bash
sudo -u lamora DATA_DIR=/var/lib/lamora-tv node /opt/lamora-tv/server/make-tokens.mjs 0101 0102 0103   # all your room numbers
```
It prints `room,token` lines **once**. Put them into the provisioning file (`rooms.csv`: `ip,room,token,wifi-password`) and keep that file private. The server stores only a hash of each token.

## 3. Start it
```bash
sudo cp server/deploy/lamora-tv.service /etc/systemd/system/
sudo systemctl enable --now lamora-tv
curl http://127.0.0.1:8787/health          # {"ok":true}
journalctl -u lamora-tv -n 20              # the start-up lines say what is on and what is missing
```
Stopping or restarting it is safe: the last changes are written to disk first.

A receipt printer in the kitchen (optional): set it up and test it with **KITCHEN-PRINTER.md**, then set `KITCHEN_PRINTER` in `server.env` and restart.

## 4. https and the staff network
Install [Caddy](https://caddyserver.com/docs/install), copy `server/deploy/Caddyfile` to `/etc/caddy/Caddyfile`, replace `tv.example.com` and the staff subnet, then `sudo systemctl reload caddy`. The file explains the two ways to get a certificate the TVs trust (public machine, or LAN-only with a DNS challenge). Check from a TV's network: `curl https://tv.example.com/health`.

## 5. Install the app on the TVs
Build the signed app (see "Signing" below), then `API=https://tv.example.com/api ./provision.sh rooms.csv app-release.apk`. Each TV opens on its own room.

## 6. Day-to-day, from any PC on the staff network
| Page | For | Login |
|---|---|---|
| `/staff/rooms` | check-in, check-out, the in-house list, messages to a room, which TVs are offline | `staff` |
| `/staff` | orders, requests, feedback, the day's report | `staff` |
| `/staff/kitchen` | the kitchen board | `kitchen` (or `staff`) |
| `/staff/menu` | dishes, prices, pictures | `fnb` (or `staff`) |

**Front desk routine.** In the morning (or whenever the PMS in-house list changes) open *Rooms → Import in-house list*, paste the export from PowerPro, press *Check the list*, read the summary, press *Apply*. A guest who arrives later is checked in with the *Check in* button. At departure press *Check out*: the TV forgets the guest within a minute.

## 7. Streaming-app sign-out after check-out
Android has no way to sign a guest out of Netflix and the like except over adb, so a small worker does it. On the same machine (or any machine that can reach the TVs and the server):
```bash
sudo apt install android-tools-adb curl
sudo cp rooms.csv /etc/lamora-tv/tv-ips.txt        # the provisioning file works as it is; "0101 10.0.5.101" lines work too
sudo cp server/deploy/lamora-signout.service /etc/systemd/system/ && sudo systemctl enable --now lamora-signout
```
Each TV needs *network debugging* switched on (the same setting provisioning uses). The Rooms page shows an amber line on any room that is still waiting for its sign-out. Try it first with `tools/signout-worker.sh --once -n ...` (dry run).

## Backups and restoring
The server keeps a copy of its data folder every day under `/var/lib/lamora-tv/backups/YYYY-MM-DD/` (14 days; `BACKUP_DAYS` changes that). That is on the same disk: **also copy `/var/lib/lamora-tv` to another machine or cloud storage every night** (`rsync` or your usual tool).
To restore: `sudo systemctl stop lamora-tv`, copy the files from the day you want back into `/var/lib/lamora-tv/` (and the `menu-img` and `content-img` folders), `sudo systemctl start lamora-tv`.

## Signing the Android app
The TV app must be signed with a key that you keep for ever (without it you cannot update the app on TVs that already have it).
```bash
keytool -genkeypair -v -keystore lamora-tv.jks -alias lamora -keyalg RSA -keysize 2048 -validity 10000
```
Store `lamora-tv.jks` and its two passwords in two safe places (not in the project folder). In Android Studio: *Build → Generate Signed App Bundle or APK → APK*, choose that file. Raise `versionCode` in `app/build.gradle.kts` for every new release.

## If something is wrong
- A TV shows an old guest or a wrong language: Rooms page → *Reload TV*. Still wrong: on the TV's Home screen press **Up, Up, Down, Down, Left, Right** on the remote (within 5 seconds): *Diagnostics* shows what the TV knows (server, token, menu, last heartbeat, errors) and has a *Test the server* button.
- The Rooms page says a TV is *offline*: it has not reported for 15 minutes. Check power and Wi-Fi/Ethernet first; then `tools/check-tv.sh <ip>`.
- Orders stop arriving: `journalctl -u lamora-tv -f`, then check `https://tv.example.com/health` from the TV network.
