# Lamora TV – Android TV Home app (WebView shell), tuned for 1 GB RAM / 8 GB flash / 1366×768 / D-pad

A full-screen WebView that shows the guest page and acts as the TV's Home app. A small bridge (`window.Android`)
lets the page launch TV apps, switch HDMI inputs, remember Do-Not-Disturb and (staff only) open Settings.

**Testing it?** Start with **TESTING.md**: GitHub's automatic checks, a downloadable test APK, `npm run demo` (the whole system on one laptop)
and `npm run tv -- <tv-ip>` (installs the app on a test TV, links it to the demo and opens it). Engineers: **CLAUDE.md** is the handoff.

## Hardware budget and what was done about it

| Spec | What the app does |
|---|---|
| **1–1.5 GB RAM** | No background service, no animations, no blur/shadows-on-scroll, no scale transforms, no web fonts or images. Timers: one clock tick per minute, slow rotators (8 s promo, 10 s footer), an idle check every 10 s. **The WebView is destroyed in `onStop()`** – the moment the guest opens Netflix/YouTube/HDMI, the page and its renderer process (100+ MB) are released; it is rebuilt in about a second when they come back. A crashed renderer is rebuilt after 3 s; after 3 crashes in a minute the screen says so instead of looping. |
| **8 GB flash** | Page is one ~80 KB file (readable source 65 KB + QR library, minified by esbuild; Indonesian translations are most of the growth). No DOM storage, `LOAD_NO_CACHE` for the bundled page, cache cleared on close for a remote page. R8 + resource shrinking on release builds; the code is ~13 KB of classes. Estimated APK size: **about 1 MB including the launcher banner** (measure yours with `tools/check-tv.sh`). |
| **720p (1366×768)** | Everything is sized in `em` from one base (`1.5vw` ≈ 20 px on 1366 wide, or `min(1.5vw, 2.667vh)`). Smallest text anywhere is 16 device px (checked at 1366×768 and at the 1024×576 @1.334 that Android reports for a tvdpi 720p panel). Icons are SVG, so they stay sharp; `setTextZoom(100)` stops the TV's font-scale from breaking the layout. |
| **D-pad only** | No hover, touch or mouse use. Arrow keys move focus to the nearest control, **OK/Enter** activates, **Back** closes a dialog or returns to Home (Back never leaves the launcher). Focus is a white ring with an accent ring around it, visible on every colour. Holding OK does not repeat an action. Do-Not-Disturb is a *hold Right* slider so it cannot be set by accident. |

## What the guest can do
Home (apps installed on the TV, promotions, welcome, Rate your stay) · Notifications (messages from the front desk) · Settings (theme,
English / Bahasa Indonesia) · Screensaver · Do Not Disturb · Wi-Fi QR (complimentary; the open network `Lamora Sagan Yogyakarta` has a sign-in page, so the screen also shows the username and password) · WhatsApp the front desk · **Room Service** (menu with photos kept by the F&B team on `/staff/menu`, cart, kitchen
notes, 10% service charge + 10% tax on top = 121% of the price, 9 payment methods, confirmation with reference) · **Request Service** (housekeeping, repairs, late
check-out, **wake-up call**, airport transfer …) · **Late check-out and room upgrades** (server mode: the guest picks a time or a room and sees the price; the front desk confirms it and the
answer comes back on the TV; only a confirmed one goes on the room bill) · **Airport and railway-station transfer booking** (YIA, Adisutjipto, Tugu, Lempuyangan) · **Getting Around** (Tugu and
Lempuyangan stations with the next departures and arrivals, YIA by train; no fares) · Hotel Info (Alaya Spa, pool on the lobby level, RS Bethesda, map QR codes) · **Live TV** (the TV's own native Live TV app) ·
weather and flight departures (needs the order server, see below) · Android TV inputs. After 2 minutes
without a key press it returns to Home, after 10 minutes it shows the screensaver. Times use hotel time (Asia/Jakarta), not the TV's clock.
**My orders** (Room Service header, server mode): what the room ordered during the stay and where each order is now, with a short message on any screen when the kitchen moves it on
(being prepared, on its way, delivered). **If the order server cannot be reached**, an order or request is offered on WhatsApp instead, with the same reference number (a refusal by the server, such as "sold out", is not treated that way).
The last good menu is kept on the TV, so a TV that restarts while the server is down can still build an order.

## 1. Build
**Just testing?** You do not need to build anything: every pull request and every push to `main` builds a test APK on GitHub
(Actions → the newest run of "Tests and test APK" → Artifacts → `lamora-tv-test-apk`). TESTING.md explains how to use it, and how to run
the whole system on a laptop with `npm run demo`.

To build it yourself you need Node (for the page) and Java 17 with the Android SDK (Android Studio brings both).

    npm install
    npm run build            # web/index.html -> app/src/main/assets/index.html (minified, QR inlined)
    npm run build:dev        # same, but allowed while placeholder content is still there (testing only)
    ./gradlew assembleRelease     # Windows: gradlew.bat assembleRelease   (or Android Studio → Build > Build APK(s))

**`npm run build` refuses to build while `CONFIG` still holds placeholders** (sample menu / prices / charges / transfer prices / facts
listed in `CONFIG.sample`, the fake WhatsApp and phone numbers, the demo Wi-Fi password). Enter your real values, then empty
`CONFIG.sample`. That is deliberate: an unfinished page cannot be shipped to guests by accident.

Release APK: `app/build/outputs/apk/release/app-release.apk`.
Edit `web/index.html` (hotel name, menu, apps, Wi-Fi, WhatsApp… are in the `CONFIG` block), never the generated asset.

### Signing key
Android only installs an update over an app signed with **the same key**. Two keys are involved:
- **Test key** (`app/signing/lamora-test.jks`, in the repository): every build uses it unless the hotel key below is set up, on GitHub, in
  Android Studio and on any laptop alike, so a newer test APK installs over an older one with `adb install -r`. Everyone with the repository
  has it, so **never put an APK signed with it on guest TVs**. The build prints a warning while it is in use.
- **Hotel key**, for the TVs guests use. Make it once, on the machine that builds the hotel's APKs, and keep it out of the repository:

        keytool -genkeypair -keystore lamora-hotel.jks -alias lamora -keyalg RSA -keysize 2048 -validity 10000

  Then create `keystore.properties` in the project folder (git ignores it):

        storeFile=/full/path/to/lamora-hotel.jks
        storePassword=...
        keyAlias=lamora
        keyPassword=...

  (or set `LAMORA_KEYSTORE`, `LAMORA_KEYSTORE_PASSWORD`, `LAMORA_KEY_ALIAS`, `LAMORA_KEY_PASSWORD`). From then on `./gradlew assembleRelease`
  signs with it. **Keep two copies of the .jks file and its passwords in safe places** (for example the hotel's password manager and an
  encrypted USB stick in the safe): if it is lost, no update can be installed on the TVs without uninstalling the app from every one of them.
  A TV that has a test APK must uninstall it once (`adb uninstall com.lamorasagan.tv`) before the first hotel-key APK, then provision again.

## 2. One TV (pilot)
Follow **PILOT.md**: it is the checklist for the first TV and for the go / no-go decision. In short, on the TV: Settings > Device
Preferences > About > tap "Build" 7 times, then Developer options > USB debugging and Network / Wireless debugging. From a PC on the same network:

    adb connect <tv-ip>:5555        # Android 11+ TVs: adb pair <ip:pair-port> first, then adb connect <ip:port>
    adb install -r app-release.apk
    adb shell am start -n com.lamorasagan.tv/.MainActivity --es room 0516
    adb shell cmd package set-home-activity com.lamorasagan.tv/.MainActivity
    adb reboot

If the TV still opens its own launcher: press Home and choose "Always" for Lamora TV, or disable the stock launcher
(`adb shell pm list packages | grep -iE "launcher|tvhome"`, then `adb shell pm disable-user --user 0 <package>`;
undo with `pm enable`). Try this on ONE TV first and keep adb access, so you can undo it.

### Settings you can send with `am start` (all optional, kept on the TV)
| Extra | Meaning |
|---|---|
| `--es room 0516` | room number (shown, and sent with every order) |
| `--es guest "Name" --es sal "Mr."` | guest name and salutation; empty = the page just says "Welcome" |
| `--es api https://… --es token <secret>` | order server (https only; anything else is ignored) and this TV's token |
| `--es url https://…` | load the page from your server instead of the bundled one (falls back to the bundled page if the server is down) |
| `--es depart 2026-12-01` | departure date: the day before, Home offers Late check-out and Airport transfer |
| `--es wifipass <password>` | this room's Wi-Fi password if your Wi-Fi system gives each room its own (shown on the Wi-Fi screen and in its QR) |
| `--es lang id` / `--es theme dark` | default language (`en`/`id`) and theme (`auto`/`light`/`dark`); the guest can change both |
| `--ez staff true` | show every system shortcut in the Android TV dialog |
| `--ez reset true` | **check-out reset**: clears guest name, Do-Not-Disturb, Wi-Fi password override, departure date, theme, language, read messages. Room, server and token stay. |

## 3. Check the real numbers on that TV

    tools/check-tv.sh <tv-ip>

It prints model, screen size/density, RAM, free storage, WebView version, APK size and the app's memory.
Run it on the home screen, then open Netflix and run it again: the page's `sandboxed_process` line should be gone
(the page was released). Things to confirm on the pilot TV:
- **WebView 84 or newer** (`adb shell dumpsys webviewupdate`). Older: update "Android System WebView" from the Play Store.
- **Free RAM** with the home page open and with Netflix in front. If Netflix gets killed, tell us the numbers.
- **Text looks right** from the sofa; if it is too small, raise `1.5vw` in the `.tv` rule (one place).

## 4. Many TVs, and every guest
    API=https://tv.example.com/api ./provision.sh rooms.csv app-release.apk
    # rooms.csv: one TV per line:  ip,room,token[,wifi-password]      (RESET=1 also clears the previous guest)

**At check-out**, for each room (a script can loop over your PMS list):

    tools/checkout.sh <tv-ip>             # clears the guest from the launcher AND signs out Netflix / YouTube / Spotify / Prime
    tools/checkout.sh <tv-ip> -n          # dry run: shows what it would do
    # at check-in:   adb shell am start -n com.lamorasagan.tv/.MainActivity --es guest "Name" --es sal "Ms." --es depart 2026-12-03

`checkout.sh` uses `pm clear` on the streaming apps, which deletes their data (that is what signs the guest out). Check the package names for
your TV first (`adb shell pm list packages`).
**Locking the TV down** (disable Play Store / browser): `tools/lockdown.sh <tv-ip> on` is a **dry run** until you add `--apply`; it only touches
packages that exist on that TV, and `off` undoes it. Its package list is a starting point you must check against your model.

## 4b. The front desk: check-in, check-out and the Rooms page
Open `/staff/rooms` on the server (login `staff`). The front desk checks guests in and out, edits the departure date, types room details (room type, smoking policy), sends a message to a room, or pastes the PMS in-house list (it shows what would change before it does anything).
A TV asks the server once a minute: a new guest is greeted by name in their language, and **the TV forgets the previous guest at check-out** (cart, Do Not Disturb, theme, language, messages, orders).
Extending a stay changes nothing the guest has set up. It is optional and invisible until the front desk uses it; `adb --es guest …` keeps working.
**Late check-out and room upgrades** that guests ask for on the TV wait at the top of the page with the room, guest, time or room asked for and the price. **Confirm** (optional note to the guest) or **Decline**
(a reason the guest sees is required). The guest's TV shows the answer within a minute, in their language. Only a confirmed one is added to the room bill (the charge-to-room list, the PMS hook once it exists,
express check-out's bill, the sales report); declining a confirmed one takes it back off. Moving an upgraded guest to the new room is done as usual (check out, check in); the charge stays with the stay that asked.
Prices and which offers exist are kept on `/staff/content` ("Late check-out & room upgrades"). The front desk confirms a late check-out only when the room is not needed: the page does not check that.
Signing the guest out of Netflix / YouTube / Spotify / Prime is done over `adb`: the page flags the room until it is done, and `tools/signout-worker.sh` does it on its own (see `server/deploy/README.md`).
Hotel IT can open **Diagnostics** on any TV with the remote: on Home press Up Up Down Down Left Right within 5 seconds (room, app version and page build, server address, TV token, menu state and revision, last heartbeat, current stay, page errors, WebView version, hotel time; the **Test the server** button shows the answer time and the clock difference, or says that the token is refused).
Install, https, the staff network, backups and the services that keep it running: `server/deploy/README.md`.

## 5. Staff mode
Guests only get "Input" in the Android TV dialog. To open Settings / Network / Bluetooth / Display / Apps:

    adb shell am start -n com.lamorasagan.tv/.MainActivity --ez staff true      # turn off: --ez staff false

To let guests open some of these, add them to GUEST_ALLOWED in MainActivity.java.

## The menu: F&B staff edit it themselves (no coding)
With the order server (`api` set) the room-service **menu, pictures and prices live on the server**, and the F&B team change them on a web page, `https://<your server>/staff/menu`,
from a phone, tablet or PC. Nobody edits `CONFIG` or rebuilds the app for a price change.
- **Login:** user `fnb` with the `FNB_PASSWORD` you set on the server (it opens the menu page and the kitchen board, nothing else). `staff` opens it too.
- **What they can do:** add, edit, hide and delete items; change names, descriptions and prices; take or choose a **photo** (the page crops it to the TV card's shape and shrinks it to a small JPEG, so a 12-megapixel phone photo is fine);
  add, rename, reorder categories; mark an item **sold out**; type an optional Indonesian name and description (the TV uses them when the guest chooses Bahasa Indonesia).
  Typing a price shows what the guest pays with 10% service and 10% tax. The page is in English or Bahasa Indonesia (EN / ID buttons).
- **Live in about a minute:** the TV fetches the menu when the guest opens Room Service, and again every minute while that screen is open. A change while the guest has an order window open waits until the window closes;
  an item hidden or deleted while it is in someone's cart is taken out of the cart with a message, and the server refuses an order for it as well. The server always bills from its own menu, never from the TV.
- **Mistakes:** every change is a saved version (the last 40, with who and what, in words). **History > Restore** puts the whole menu back as it was; later changes stay in the list so they can be restored too.
- **First time:** the page offers "Start with the sample menu" or "Start with an empty menu". Until the server has a menu the TV says "Menu is being updated" (it never shows the page's sample dishes).
- **`CONFIG.menuSrc`:** `'server'` (the default, used whenever `api` is set) or `'page'` (no server: the `CONFIG.food` list is the menu, e.g. WhatsApp ordering). With `'server'` the build no longer demands that `CONFIG.food` and its prices are replaced.
- Pictures are public files (`/menu-img/<name>.jpg`, named from their content, cached for a year): an `<img>` cannot send the TV's token. Do not put anything private in a dish photo.
- Not covered by the menu editor: the service charge and tax rates. Kitchen hours, the hotel facts and the airport-transfer prices are on the hotel content page below.

## Room-service orders by phone, WhatsApp or at the desk, and the runners' list
`https://<your server>/staff/orders` is the page for whoever answers the room-service phone and WhatsApp, on a desk computer, a tablet or a phone (English or Bahasa Indonesia).
- **Take an order:** room number, dishes from the server's menu, kitchen notes, payment and the waiting time to tell the guest. It reaches the kitchen board, the room charges, the report and the guest's TV like a TV order.
- **WhatsApp:** when a TV cannot reach the server it hands the guest a WhatsApp message with a reference. Paste it and the page fills in the order with the same reference, so it can never be entered twice.
- **Orders:** orders placed on the TVs wait to be confirmed: **Confirm** with a waiting time (the guest's TV says when it will arrive) or **Decline** with a reason (the guest sees it).
  The kitchen board's START keeps that time or sets a new one, and the guest's TV always shows the latest; an order the kitchen already started with a time no longer waits here.
- **Delivery:** the runners' list on their phones (login `kitchen`, no guest names): what is ready, what to collect at the door, and "Delivered" with how the guest paid.
- Logins: `staff` or `fnb` for taking and confirming orders. Details and the API: `server/README.md`.

## Hotel content: name, logo, Wi-Fi, promotions, Hotel Info, transfer prices, request and app tiles, payment methods (no coding)
`https://<your server>/staff/content`, staff login. The hotel name, logo, contacts, Wi-Fi details, welcome message, breakfast and kitchen hours, the **promotions** on the home screen
the **Hotel Info** tabs, the **airport and station transfer prices** (which the server then bills), the **Request Service** tiles and their groups (with an optional price the guest
confirms), the **Home app tiles** (an app by its package name, the TV's Live TV, or an HDMI input), the **payment methods** the TVs offer and the **late check-out times and room upgrades** with their prices are edited here, in English and (optionally) Indonesian, and reach every TV within
2 minutes: no rebuild, no reinstall. The page itself can be switched to Bahasa Indonesia, and it says how many TVs already show the latest version.
Press **Start from what the TVs show now** once; until then the TVs show the text built into `CONFIG`. Every save is a version that can be put back. Details: server/README.md.
`CONFIG` still holds the starting text and what a TV without a server shows; the release build still asks for a logo file in `CONFIG` (a logo set on the content page replaces it on every TV that reaches the server).

## The hotel logo and website
The home screen shows the hotel name top right and, below it, a **logo box**. Until a logo is set it is a dashed "HOTEL LOGO" placeholder, and the release build refuses to run while it is.
Put the logo file in `web/` (PNG, SVG, JPG or WebP, 200 KB or less; a transparent PNG or an SVG at about 360×180 px is ideal), set `CONFIG.hotel.logo:'logo.png'`, and build: the build embeds the file in the page.
The logo sits on a light panel so a dark or a light logo stays readable. The website, `lamorasagan-yogyakarta.com`, is `CONFIG.hotel.web` and rotates in the footer with the Instagram name. The hotel has no gym; the page lists the pool, spa (Alaya), breakfast and rooms only.

## Room service, airport transfer, requests, feedback
Everything the TV sends goes one of three ways, decided by how the TV was provisioned:

| Mode | When | What happens |
|---|---|---|
| **Server** | `--es api https://…` is set | The TV sends it by itself (nothing for the guest to tap) and shows a payment QR for online methods. Use the reference server in `server/` or your own. |
| **WhatsApp** | no api, but a number is in `CONFIG.hotel` (`orderWa`, `reqWa`, `deptWa`, else `wa`) | A QR code on the TV opens WhatsApp on the guest's phone with the message already written; they tap **Send**. |
| **Demo** | neither | Nothing is sent; the TV says "demo". |

**WhatsApp mode limits:** the request is **not received until the guest taps Send** and the TV cannot tell whether they did, so the cart is
only cleared when they press "I've sent it". Online payment methods are noted in the message; staff reply with a link. Keep menu item names short:
a big order makes a denser QR code (it is enlarged automatically).
Numbers: `orderWa` for the kitchen, `reqWa` for requests, `deptWa:{Housekeeping:'62…'}` per department; empty ones fall back to `wa`.

**What is in an order:** items, kitchen notes (No spice, No onion, No nuts, Allergy: call me), subtotal, **service charge and tax**
(`CONFIG.charges`: label, rate, applied to subtotal (0) or to the running total (1); defaults 10% and 10%: **confirm your real rates**),
payment method (Cash, Credit card, Debit card, Charge to room, QRIS, OVO, ShopeePay, GoPay, DANA), a reference, and the estimated time
(`CONFIG.eta`). `CONFIG.kitchen` sets opening hours; outside them the menu is greyed and orders are refused.
**Airport transfer**: destination, day, pickup time (30-minute steps), passengers, payment; the WhatsApp message has a blank "Flight no." line for the guest to fill in.
Prices are in `CONFIG.transfer`. **Requests**: 60-second cooldown per request so a repeated press cannot flood the desk.
**Rate your stay**: 1-5 stars to the server (or WhatsApp); a 4-5 rating also shows a QR for your public review page (`hotel.reviewUrl`).

**Server API** (details and the working reference implementation in `server/README.md`):

| Call | Body / response |
|---|---|
| `POST /orders` | food: `{id,type:'food',room,guest,items,notes,sub,charges,total,payment,online}`; transfer: `{id,type:'transfer',room,dest,date,time,pax,flight,price,total,payment,online}`. `id` is also the `Idempotency-Key`. Reply `{id}` (+ `{pay:{value}}` for online) |
| `GET /orders/{id}` | `{payment:"pending"\|"paid"\|"failed"\|"expired"}` polled every 5 s while a QR is on screen |
| `POST /requests` · `POST /feedback` · `POST /heartbeat` | request / rating / "TV is alive" (once a day, with the app version) |
| `POST /rooms/{room}/dnd` | `{enabled}`: housekeeping and the PMS can see Do Not Disturb |
| `GET /rooms/{room}/messages` | `{messages:[{id,text}]}`: shows under Notifications with an unread badge |
| `GET /guest` | `{managed, stay, room, reload, now, today}`: who is checked in (when the front desk uses stays); the TV greets or forgets accordingly |
| `POST /upsells` | `{id, kind:'late', until}` or `{id, kind:'upgrade', name}`: a late check-out or room upgrade the guest asks for; the server prices it from `/staff/content` and the front desk confirms or declines it |
| `GET /my` | `{orders, requests, upsells}` of this room during this stay (status, items or destination, total; no names): the TV's "My orders" and status messages |
| `GET /menu` · `GET /soldout` · `GET /ping` | the menu staff keep on `/staff/menu` (`?rev=` returns `{same:true}` when nothing changed) · dishes switched off · "is the server there" for Diagnostics |

All calls carry `Authorization: Bearer <this TV's token>`; the server must map the token to **one room** and refuse other rooms.
The bundled page runs from `file://`, so the server must answer CORS (the reference server does).

**Payments, honestly:** the TV never handles card numbers. Cash, credit and debit are pay-on-delivery. QRIS and e-wallets need a payment
provider: your server creates the charge and returns the QR text; the provider's callback marks it paid. **The reference server does not create QRIS
charges** (it has a hook, `data/gateway.mjs`, for your provider; without it staff are told to send a payment link). Re-check prices and totals on
the server (the reference server does when `data/menu.json` exists): a TV cannot be trusted with the price.

## Sales report: what room service and transfers earn
`https://<your server>/staff/report` (login `staff`, English or Bahasa Indonesia, a desk computer or a phone) shows what was sold over a period:
Today, Yesterday, Last 7 or 30 days, This month, Last month, or any dates (the address keeps them, so a report can be bookmarked).
- **Four figures:** total sales (up or down on the same number of days before), room service (orders, average order), airport and station transfers (bookings, guests),
  and **what was ordered on the TVs** with its share of sales: the TV's own orders, and the TV's WhatsApp messages that staff entered when the TV could not reach the server.
  Orders taken by phone, typed-in WhatsApp messages and desk orders are counted in the total but not as the TV's.
- **Sales per day** (per month past two months) as a chart with a table under it; **what sold** (each dish: quantity, orders, sales, share; then service charge, tax, total);
  **rooms** (what each spent); **transfers by destination**; **how the orders came in**; **how guests paid** (what the runner recorded at the door, else what the guest chose);
  service requests and the average rating. **Confirmed late check-outs and room upgrades** are counted on the day the front desk confirmed them (a figure, a column per day and room when there are any, and their own list);
  their price is the final amount (no service charge or tax added). Asked but not confirmed, or declined, are not counted.
- **What counts:** every order that was not cancelled or declined, on the hotel day it was placed (a transfer on the day it was booked, not the day of the trip). Orders not delivered
  yet are counted and the page says how many; cancelled ones are listed apart. Amounts are what the guest is charged (dishes, service charge and tax; a transfer's price).
- **Download (CSV)** gives one line per order for Excel or the accountant. The charge-to-room list for the front desk stays at `/staff/api/charges.csv`.

## 6. Network and safety (do this before many rooms)
- **Put the TVs on their own network / VLAN with client isolation**, not on the guest Wi-Fi: otherwise a guest's laptop can see the TVs.
- **Turn ADB (network debugging) off after provisioning**, or limit it to the staff VLAN. Anyone who can reach port 5555 controls the TV.
- The app talks **https only** (plain http is refused by the app and by Android's network policy; `http://localhost` is allowed for testing through `adb reverse`).
- Each TV has its own token; the server stores only its hash. Rotate with `node server/make-tokens.mjs <room>` and re-provision that TV.
- The staff page needs `STAFF_PASSWORD`; put the server behind https (a reverse proxy) before it leaves a test network.
- Per-room Wi-Fi isolation, one SSID per room or a Wi-Fi system with per-room passwords is a **network project, not an app feature**; the app only shows what you give it (`wifipass`).

## 7. Photos and media (keep it small)
The page ships no photos except the hotel logo (inlined at build, ≤200 KB). **Dish photos** come from your server (the menu editor shrinks every upload to a 560×280 JPEG, normally 30–60 KB) and are cached by the TV's WebView,
so each is downloaded once (the shell's HTTP cache is on for exactly this; every other server answer is `no-store`). Keep a menu to what you need and check Room Service on the pilot TV (PILOT.md). Any other picture: 1280×720 WebP, ≤150 KB, loaded from your own server rather than bundled.
Don't add video backgrounds or large GIFs on a 1 GB TV.

## 8. Hosting the page remotely (optional)
Host the built `index.html` yourself and point each TV at it:

    adb shell am start -n com.lamorasagan.tv/.MainActivity --es url https://tv.example.com/

Only use pages you control: the page can launch apps through the bridge. The cache is cleared when the guest leaves the screen. If the
server cannot be reached, the TV falls back to the bundled page.

## 9. Tests
    npm test            # = python3 tools/verify/run-all.py   (TESTING.md, part D, lists what it needs)
GitHub runs the same suite on every pull request and every push to `main`, and builds a test APK (`.github/workflows/ci.yml`; TESTING.md, part A).
It builds, checks the placeholder guard, and then runs, in a headless browser at 1366×768 and 1024×576@1.334 (D-pad only, English and Indonesian): layout and focus, orders and payments, the WhatsApp route and the WhatsApp **fallback** when the server is unreachable,
transfers, requests, **wake-up call**, **My orders** and its status messages, language, Do Not Disturb, rating, Wi-Fi and the idle screens. It also tests, against the real server code: the weather / flights / trains feeds, the kitchen board,
the **menu editor** (server rules, photo upload, undo, the page on a desktop and a phone, the TV reading the menu and photos and keeping the last menu), **room-service order taking** (phone, WhatsApp and desk orders, confirming and declining, the runners' list, the page at five screen sizes from a phone to a desk computer, with the TV's own WhatsApp message), **guest stays** (check-in/out, PMS in-house import, what each TV is told, privacy of `/my`, `REQUIRE_STAY`,
audit trail, restart, daily backups), the Rooms page in a browser with a TV greeting, forgetting and reloading by itself, the check-out sign-out chain (server → `signout-worker.sh` → `checkout.sh` → a stand-in `adb`), and the laptop demo (`npm run demo`). It finishes by compiling the Java shell.
It also tests **late check-out and room upgrades** (the server's prices and rules, the editor, the TV with the remote at three screen sizes and a fixed clock, the Rooms page, the report).
Last full run (2026-12-17): 32 steps, all green, about 1,460 checks. GitHub also installs and
opens the debug and release APKs on Android TV 11 and 14 emulators (`verify_tv_emulator.py`).

What it **cannot** do: measure speed or memory on the real TV (use `tools/check-tv.sh` and PILOT.md); prove the `adb` sign-out of Netflix / YouTube / Spotify / Prime on a real A32
(it runs against a stand-in `adb`); or show that each streaming app's package name and deep link exist on the hotel's TVs.

## Trade-offs to know about
- Because the page is released when a guest opens another app, **the cart and notification list reset when they return**
  (Do-Not-Disturb, theme, language and the last read message do not). Orders are sent the moment they are placed, so nothing is lost.
- A TV with no server shows "Do Not Disturb" **on that TV only**; staff cannot see it. The dialog says so. Use the server to share it with housekeeping.
- Remote hardware buttons (Assistant, Settings, app hotkeys) still work outside this app.

## Check before go-live (the build enforces the first block)
- Replace everything in `CONFIG` marked sample: transfer prices, hotel facts (pool, spa and breakfast hours), WhatsApp numbers, room-service phone / extension, Wi-Fi name and password, and **the logo** (`hotel.logo`). The menu and prices are entered on `/staff/menu` (or in `CONFIG.food` when `menuSrc` is `'page'`).
  Already confirmed by the hotel: Wi-Fi is complimentary, service charge 10% and tax 10% of (price + service charge) = 21%, spa = Alaya, pool on the lobby level, hospital = RS Bethesda.
- Check the emergency number (`112`) and set `hotel.reviewUrl`.
- **Wi-Fi sign-in:** the network `Lamora Sagan Yogyakarta` is open and sends guests to a sign-in page (username `lamorasagan`, password `lamora25`, both in `CONFIG.hotel.portal`).
  A QR code can only carry the network name, never a sign-in, so the TV does two things: the join QR connects the phone, and the screen shows the username and password to type.
  To make it automatic, your Wi-Fi gateway must accept the login in a web address (many hotspot systems do, for example `http://<gateway>/login?username=…&password=…`). Put that address in
  `CONFIG.hotel.portal.login` with `{user}` and `{pass}` where the values go; the TV then shows a second QR that signs the guest in. Ask your Wi-Fi supplier whether, and how, the gateway supports it.
  The cleaner fix is on the network side: a WPA key or per-device remembering (MAC bypass) means guests never see the page. The app follows whichever you choose.
- **Kitchen board and PowerPro posting:** see `server/README.md` (kitchen tablet, sold-out list, room-charge posting).
- **Live TV** opens the TV's own Live TV (Xiaomi A32 runs Google TV): the page asks the shell for the system channel list, then falls back to `com.android.tv` / `com.google.android.tv`.
  This route is **not verified on a real A32**: run `tools/find-live-tv.sh <tv-ip>` on one TV; if it names a different package, put it in the Live TV entry of `CONFIG.apps`.
  A TV with no Live TV app simply has no tile.
- Check app package names: `adb shell pm list packages | grep -iE "netflix|youtube|spotify|amazon"`.
- Weather and flight panels come from the order server (`/weather`, `/flights`); without it, or when a feed fails, the panel is hidden. Fake data is never shown.
  **Weather**: MET Norway (free, commercial use allowed, credit is shown on the TV; set `MET_UA` to an app name plus your contact e-mail, and `HOTEL_LAT` / `HOTEL_LON`).
  **Flights**: there is no open feed that may be used commercially (OpenSky is research only). Use a paid or freemium AeroDataBox key (`AERODATABOX_KEY`; the adapter follows their docs and has **not** been run against the live service)
  or let staff maintain `data/flights.json`. **Trains**: Getting Around holds fixed facts only; live timetables stay with KAI Access / KA Bandara.
- **Front desk:** run the pilot with the Rooms page (`/staff/rooms`) and check the first real check-out on a real A32: signing out of the streaming apps over `adb` has only been tested against a stand-in.
  Put the staff pages on a staff-only network (`server/deploy/Caddyfile` shows how), not on the guest Wi-Fi.
- **Still to supply from the hotel:** the real WhatsApp numbers (kitchen, front desk, departments), the room-service and front-desk extensions, the logo and review URL, the PowerPro / MyPOS details, each TV's address and token,
  the staff network range and the server's host name.
- Run the pilot (PILOT.md) on one real TV before provisioning more.
