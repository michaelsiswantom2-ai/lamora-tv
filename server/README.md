# Reference order server

A small, dependency-free Node server (Node 18+) that the TVs talk to, plus a page for staff. It is a **starting point for one hotel**, written
to be read in an afternoon. It is not a payment system and does not talk to your PMS.

    cd server
    node make-tokens.mjs 0101 0102 0103           # one token per room: prints "room,token" once, stores only hashes
    STAFF_PASSWORD='a-long-password' node server.mjs   # http://127.0.0.1:8787   staff page: /staff (user: staff)

Put it behind https (nginx / Caddy / a tunnel) before real TVs use it: the TV app only accepts `https://` (and `http://localhost` for testing with
`adb reverse tcp:8787 tcp:8787`). Then provision: `API=https://tv.example.com/api ./provision.sh rooms.csv app-release.apk` with the tokens in `rooms.csv`
(the server accepts both `https://tv.example.com/orders` and `https://tv.example.com/api/orders`, so the proxy can forward everything unchanged).

| Setting (environment) | Default |
|---|---|
| `STAFF_PASSWORD` | **required**, at least 8 characters; the server will not start without it |
| `PORT`, `HOST` | `8787`, `127.0.0.1` |
| `DATA_DIR` | `server/data` (db.json, tokens.json, optional files below) |
| `TZ_OFFSET_MIN` | `420` (Yogyakarta, UTC+7), used for the daily report |
| `RATE_PER_MIN` | `60` requests per minute per TV |
| `REQUIRE_STAY` | `1` makes the server refuse orders and requests from a room that has no guest checked in. It only takes effect **after the front desk has started using check-in** (see below), so switching it on early cannot lock the hotel out. Default: off |
| `BACKUP_DAYS` | `14`: how many daily copies of the data folder to keep (`DATA_DIR/backups/YYYY-MM-DD/`, by hotel day) |
| `KITCHEN_PRINTER` | optional: a network receipt printer in the kitchen that prints every new room-service order as it arrives, such as `192.168.1.50` (port 9100) or `192.168.1.50:9100`. It must take ESC/POS on a raw TCP port, which almost all 80 mm thermal printers with a LAN port do (Epson TM-T82/T88, Xprinter and the like). `KITCHEN_PRINTER_COLS`: characters per line, 42 by default; 32 for 58 mm paper. |
| `KITCHEN_PASSWORD` | optional, at least 8 characters and different from `STAFF_PASSWORD`: a second login (user `kitchen`) that opens **only** the kitchen board and the runners' delivery list. Use it on the kitchen tablet and the runners' phones. |
| `FNB_PASSWORD` | optional, the same rules: user `fnb` opens the menu editor, the kitchen board and room-service order taking (`/staff/orders`) |
| `MET_UA` | **required for weather**: your app name and contact e-mail, e.g. `LamoraTV/1.0 it@yourhotel.com` (MET Norway blocks anonymous clients) |
| `HOTEL_LAT`, `HOTEL_LON` | the hotel's coordinates (default: central Yogyakarta); rounded to 4 decimals as MET requires |
| `AERODATABOX_KEY` | departures for `FLIGHTS_AIRPORT` (default `YIA`) from AeroDataBox via RapidAPI; `FLIGHTS_TTL_MIN` (default 30) keeps you inside the quota |
| `FLIGHTS_PROVIDER=file` | read `data/flights.json` instead: `{"updated":"2026-11-25T08:00:00+07:00","airport":"YIA","rows":[["Garuda","GA 211","Jakarta","09:15","On time"]]}`, ignored if older than 6 hours |

## Menu editor (`/staff/menu`)
F&B staff change the room-service menu, pictures and prices on this page, with no coding. Set `FNB_PASSWORD` (8+ characters, different from the other two) and give the F&B team user `fnb`; the `staff` login opens it too, the `kitchen` login does not.
- **Items:** name, category, price in rupiah (what the guest pays with 10% service and 10% tax is shown while typing), description, photo, "Show on TV", "Sold out", optional Indonesian name and description, an emoji for items without a photo. Up/down arrows order items inside a category.
- **Photos:** staff pick or take a photo; the page crops it to 2:1 (zoom and move sliders), shrinks it to a 560×280 JPEG and uploads it. The server accepts only complete JPEGs of 160×80 to 1280×1280 px and 150 KB at most, stores them as `data/menu-img/<hash>.jpg` and serves them publicly at `/menu-img/<hash>.jpg` (cached for a year). Pictures that no version uses are deleted after an hour.
- **Categories:** add, rename (items move along), reorder, delete when empty; optional Indonesian name.
- **History:** each change is saved as a version (last 40 in `data/menu-history/`) with the login that made it and a sentence such as `Changed "Tofu Salad": price Rp 35.000 → Rp 38.000`. **Restore** returns the whole menu to that version as a new version; the service charge and tax rules are not part of a restore.
- **What the TV gets:** `GET /menu` (TV token): shown items in category order with their pictures, Indonesian names and the service/tax rules the server bills with; `GET /menu?rev=N` answers `{"same":true}` when nothing changed.
- **Orders:** the server prices from `data/menu.json`; an item that is hidden, deleted or unknown makes the order fail with `409 {"soldOut":["Item"]}` and the TV tells the guest which item to remove. Renaming or deleting an item updates the sold-out list.
- **Safe to edit together:** every change is applied to the latest menu on the server, so two people editing different items do not overwrite each other.
- `data/menu.json` stays plain JSON (`rev`, `cats`, `items` with `id, name, cat, desc, price, icon, img, hidden, nameId, descId`, `charges`). A hand-written `{"items":[{"name","price"}]}` still works and is filled in when first read. Back up the whole `data/` folder (it holds the pictures too).
- Tests: `tools/verify/menu-test.mjs` (server) and `verify_menu.py` (page in a browser, phone and desktop, and the TV reading the menu and photos).

## Hotel content editor (`/staff/content`)
The hotel's own text on the TVs, changed on a web page with no coding, rebuild or reinstall. **Staff login only** (`kitchen` and `fnb` cannot open it).
- **What it covers:** hotel name, logo, city, address, phone and front-desk extension, website, Instagram, emergency number, nearest hospital, review link, WhatsApp numbers;
  Wi-Fi network, password and login-page username/password; the welcome message (English + Indonesian); breakfast hours and kitchen hours (the TV closes room-service ordering outside them; both empty = always open);
  **promotions** (title and text in both languages, the department and request title that the guest's **Book** sends, or the airport-transfer booking; every day or only the day before departure; hide; order; delete);
  the **Hotel Info** tabs and their lines (both languages, an optional Google Maps QR; `{ext}`, `{emg}`, `{hospital}` are filled in; one tab, ticked by staff, also lists the trains; until then the tab named "Getting Around");
  the **airport and station transfers**: destination (both languages), one price per booking, hide, order;
  **Request Service**: the groups (the chips across the top of the screen, both languages) and the tiles (emoji icon, group, title and text in both languages, the department it goes to,
  or "opens the wake-up call" / "opens the transfer booking", an optional price, hide, order; each tile is one line until **Edit** opens it);
  **app tiles** on Home: name, what it opens (an app by its package name, pasted Google Play addresses are cut to the package; the TV's own Live TV; an HDMI input by the id that the TV's
  Diagnostics screen lists), hide, order; **payment methods**: the name the guest sees (both languages), order within "at the room" and "online", hide.
  The menu and its prices stay on `/staff/menu`. The page is in English or Bahasa Indonesia (EN/ID in the header, remembered on the device, shared with the menu editor).
- **First time:** nothing is managed and `GET /content` answers 404, so the TVs keep the text built into the page. **Start from what the TVs show now** loads `server/content.example.json`
  (kept equal to the page's built-in text by `verify_content.py`) as version 1.
- **Saving:** the page sends the whole content with the version it started from; if someone else saved in between the server answers 409 and the page says to reload, so nobody's change is silently lost.
  Problems (no hotel name, half-filled kitchen hours, a review link that is not https, a WhatsApp number without the country code, a tab with no name, two train tabs,
  a transfer price that is not whole rupiah from 1.000 to 10.000.000, a destination listed twice, two request groups or requests with the same name, a request without a group,
  a package name that is not one, a tile that would open the TV's settings, home screen or the Play Store, an HDMI tile without its id, every payment method hidden) are refused with a sentence saying what to fix.
- **Transfer prices:** content saved before this existed, or a server that started from it, has `transfers: null`: the TVs keep their own list and the server bills `data/transfer.json` as before.
  **Keep the transfer prices here** copies what is billed today (`transfer.json`, else the TV's built-in list); after Save the TVs offer exactly the visible destinations and the server bills
  these prices (a hidden destination is refused). History lines name each change, e.g. `YIA Airport Rp 350.000 → Rp 375.000`. A TV whose guest has the booking dialog open switches when it closes.
- **Request tiles, app tiles, payment methods:** like transfers, `null` until kept here (content started before they existed); **Keep … here** copies the page's built-in list.
  A request tile's **price** is shown on the TV tile; the guest confirms it in a dialog before the request is sent; the server writes the staff's price (looked up by the tile's title,
  never the TV's figure) on the request, where `/staff` and the guest's My orders show it. It is **not billed**: a request is not an order, so the front desk charges it as today.
  **Payment methods** are the nine the server knows (`PAY_METHODS` in `content.mjs`: cash, credit, debit, bill, qris, ovo, shopeepay, gopay, dana); staff cannot add a new kind,
  only rename, reorder and hide. `POST /orders` refuses a hidden one (400). Order taking on `/staff/orders` keeps its own list.
- **Late check-out & room upgrades** (`upsells`, `null` until **Offer late check-out and upgrades** is pressed): the usual check-out time; up to 6 late check-out times, each with its price;
  up to 8 room upgrades (name and text in both languages, price a night). Prices are whole rupiah from 1.000 to 10.000.000 and are **final amounts** (no service charge or tax added). Hide or delete one to stop offering it.
  A Request Service tile or a promotion can open them ("opens late check-out" / "opens the room upgrades"); without offers those tiles send a plain request to the front desk as before.
- **Logo:** the page shrinks the picture to at most 600×300 on the phone or PC (PNG keeps transparency) and uploads it; the server accepts complete PNG or JPEG files of 40×20 to 1200×1200 px, 200 KB at most,
  stored as `data/content-img/<hash>.png|jpg` and served publicly at `/content-img/<name>` (cached for a year). The editor previews it in the TV's light (day) and dark (night) box.
- **History:** every save is a version (last 40 in `data/content-history/`) with the login and a sentence such as `Changed hotel details, promotions (name "A" → "B")`; **Put back** restores one as a new version. Saves also go to the audit trail.
- **What the TV gets:** `GET /content` (TV token), `GET /content?rev=N` answers `{"same":true}` when nothing changed. The TV asks at start and every 2 minutes, redraws Home or Hotel Info if they are open,
  and keeps the last good copy (`Android.setCache('content')`), so a TV that starts while the server is down still shows the hotel's current text.
  The heartbeat reports the version each TV shows (`crev`); the editor says "N of M TVs show this version" and updates it every 30 s. Diagnostics on the TV has a "Hotel content" row.
- Tests: `tools/verify/content-test.mjs` (server) and `verify_content.py` (editor in a browser, desktop and phone, and the TV reading it).

## What it does
- **Orders** (food and airport transfers): stored, deduplicated by `id` (a TV retry never makes a second order), tied to the TV's own room (a TV cannot order for another room).
- **Requests, feedback, heartbeat, Do Not Disturb**: stored; the staff page shows them. TVs that have not reported for 30 h are shown in red.
- **Messages**: staff write to one room or `*` (all rooms); the TV shows them under Notifications with an unread badge.
- **Staff page** (`/staff`): live list of orders (Preparing / Delivered / Cancel / Mark paid), requests (Working on it / Done), rooms in Do Not Disturb, feedback, a message box and today's totals. Optional sound on a new order.
- **Late check-out and room upgrades** (`server/upsells.mjs`, `db.upsells`): `POST /upsells` (TV token) `{id:'u…', kind:'late', until:'14:00'}` or `{id, kind:'upgrade', name}`.
  The server prices it from content: a late check-out is for the stay's departure day if that is today or later, else today, or tomorrow once the usual check-out time has passed;
  an upgrade costs its price a night × the nights left (1 when the departure date is unknown) and is refused on the departure day (`409 {code:'ends'}`). One of each per stay unless the front desk declined it
  (`409 {code:'asked'}`); an offer that is hidden or gone is `409 {code:'gone'}`; with stays in use a room without a guest gets `403 {code:'nostay'}`. Idempotent by `id`.
  `GET /my` adds `upsells` (status `new|confirmed|declined`, the time or room, the price, the note or reason). The front desk answers on `/staff/rooms`:
  `POST /staff/api/upsells/:id/confirm {note}` / `…/decline {reason}` (staff login, `X-Staff: 1`; a reason is required; declining a confirmed one takes it back). Each answer sends the room a message in the stay's language. One still waiting when the guest checks out leaves the page; a page left open cannot confirm it (409), and the next guest is never told about it.
  **Only a confirmed one is billed:** a line in `/staff/api/charges.csv` (on the day it was confirmed), `postCharge` in `data/pms.mjs` once (see below), the express check-out bill and the sales report.
- **Sales report** (`/staff/report`, staff login only; `server/report.mjs`): room service and transfers over a period of hotel days.
  `GET /staff/api/report?from=YYYY-MM-DD&to=YYYY-MM-DD` (or `?date=` for one day, `?last=7` for the 7 days up to today; nothing = today; at most 366 days; a bad period is a 400 with a sentence)
  answers `summary` (total, food with dish sales + each charge, transfers with guests, `tv` = ordered on the TVs, `open` = not delivered yet, `cancelled` = left out), `previous` (the same number of days before),
  `byDay` (every day, empty ones too), `byMonth`, `dishes` (with the menu's Indonesian name), `rooms`, `destinations`, `payments`, `channels`, `requests`, `feedback`, plus the old daily fields
  (`date`, `orders`, `transfers`, `revenue`, `byPayment`) that `/staff` reads for its "Today:" line. `GET /staff/api/report.csv` with the same period: one line per counted order.
  Counted = not cancelled, on the hotel day it was placed (a transfer on the day it was booked). **How it came in** (`channels`): `tv` (no `source`), `tvwa` (a WhatsApp message the TV wrote,
  entered on `/staff/orders` with the TV's reference: TV references start with `o`, the order page's with `p`, `w`, `d`), `phone`, `whatsapp`, `desk`. **How guests paid** (`payments`):
  `collected.method` when the runner recorded one, else the method chosen. The kitchen and F&B logins get 403.

## Guest stays and the Rooms page (`/staff/rooms`)
Optional, and off until the front desk uses it: until the first check-in the TVs keep whatever guest name `adb` gave them, and nothing changes.
- **Check in / Edit / Check out** per room (name, salutation, language, arrival and departure date, optional welcome text), room type and smoking policy (only what the front desk types is shown to the guest),
  **Reload TV**, and a message to one room. **Import the in-house list** (paste the CSV from the PMS): "Check the list" shows what would change first; Apply does it. A different guest in the same room is a check-out then a check-in.
- Each TV asks `GET /guest` once a minute. When the room is managed it gets `{managed, stay, room, reload, now, today}`: a **new stay id** makes the TV forget the previous guest (cart, Do Not Disturb, theme, language, messages, tracked orders)
  and greet the new one; the same stay id (a changed departure date, say) changes nothing the guest has set up. Orders and requests are stamped with the stay.
- **Check-out leaves one job for a person or a script: signing the guest out of Netflix / YouTube / Spotify / Prime.** The room stays flagged on the page until `POST /staff/api/signouts/ack`. `tools/signout-worker.sh` (on any machine that can reach the TVs with `adb`)
  polls `GET /staff/api/signouts`, runs `tools/checkout.sh`, then acknowledges. A pending sign-out is kept even if the next guest checks in first (privacy over convenience).
- `GET /my` (TV token): what **this room** ordered or asked for during **this stay**: status, items or destination, total. No names, no payment details. With stays in use, a room with nobody checked in gets nothing back;
  without stays it shows the last 12 hours, because there is no check-out signal. The TV uses it for "My orders" and for the short message when the kitchen changes a status.
- `GET /ping` (TV token): `{ok, room, now}`, used by the TV's Diagnostics screen.
- An **audit trail** (last 500 changes: who, what, when) is shown on the Rooms page; **daily backups** of the data folder (and the menu pictures, hard-linked) are written by hotel day and the oldest are pruned.
- Roles: the Rooms page and guest names need the `staff` login. The kitchen and F&B logins cannot see them.

## Kitchen board (`/staff/kitchen`)
Open it on a tablet or a screen in the kitchen, sign in as `kitchen` (or `staff`), tap **Start** once (browsers only allow sound after a tap), and leave it. Recommended set-up:
- A 10-inch or larger tablet or a small monitor in landscape, plugged in, screen timeout off, the page in full screen (button at the top). A cheap Android tablet is enough.
- **Three columns:** NEW, PREPARING, READY FOR DELIVERY. One tap moves a ticket on (START, READY, DELIVERED).
- **Promised time:** START is five buttons, **10, 15, 20, 30 or 45 min**: the time the cook expects the food at the door. The guest's TV shows "Arriving about 19:40" in My orders and in the message that the order is being prepared. On PREPARING the ticket shows "Guest told 19:40 · 12 min left" and turns red with "LATE" once that time passes; **+10 min** pushes the time back and the TV tells the guest it will take a little longer, with the new time. Moving a ticket back to NEW forgets the time. (API: `{status:'preparing', readyIn:20}` or `{status:'preparing', later:10}`; a plain `{status:'preparing'}` still works and promises nothing.) Each ticket shows the room, the items, the guest's kitchen notes in a red bar (allergies stand out), what the runner must collect for cash and card orders, and the minutes waited: green under 10, amber 10 to 20, red over 20 (for READY: 5 and 10).
- **Alert:** a new order sounds two tones and the ticket flashes; it repeats every 20 seconds until someone presses START. If the tablet loses the server, a red banner says so and a lower tone sounds: a silent kitchen must never look like a quiet night.
- **To prepare now:** the items of all waiting tickets added together, so the cook can batch.
- **Sold out:** tap an item and every TV shows it as sold out and the server refuses orders for it (the guest sees which item to remove). Needs `data/menu.json` for the list of names.
- **Kitchen printer:** with `KITCHEN_PRINTER` set, every new food order prints by itself on that printer the moment it arrives (room in large letters, items in tall bold print, notes white on black, the amount to collect), so an order is never missed while the tablet is asleep. The board shows **Printer OK**, or a red **PRINTER NOT PRINTING** with a note on each ticket that did not print; **Print** sends it again (marked REPRINT). Two orders arriving together print one after the other, never mixed. The TV never waits for the paper.
- **Print** without a kitchen printer: the tablet's own print dialog, a 72 mm ticket. **History** (last 3 hours) lets you put a delivered or cancelled ticket back.
- The kitchen login sees room numbers, items, notes and amounts, not guest names, requests, messages or reports. Only food orders appear; airport and station transfers go to the front desk on the staff page.
- Statuses are saved with times, so the board shows today's average minutes to ready. The TV can read an order's status (`ready`) from `GET /orders/{id}`.
- Orders typed in on `/staff/orders` say where they came from (PHONE, WHATSAPP, AT THE DESK; TV orders say nothing), on the board and on the printed ticket.
- **One promised time per order**, whoever gave it: an order the order taker confirmed on `/staff/orders` shows **Guest told 14:10** while it is still NEW, and its START offers
  **START · keep 14:10** above the 10 to 45 minute buttons (a new time replaces the old one, and the guest's TV says so). **Confirm** or **Change time** on `/staff/orders` replaces a time the
  kitchen set; moving a ticket back to NEW brings the order taker's time back. An order the kitchen started with a time no longer waits under **Needs confirming**.

## Room service orders (`/staff/orders`)
For whoever answers the room-service phone and WhatsApp, and for the runners who carry the trays up. One page with three tabs, made for a desk computer, a tablet or a phone.
- **Logins:** `staff` and `fnb` get all three tabs. `kitchen` gets only the **Delivery** list, without guest names, so runners can use the kitchen login on their own phones.
- **Take an order** (phone, WhatsApp or at the desk): type the room (`516` is read as `0516`; the page shows who is checked in, the language they speak, and a warning when Do Not Disturb is on), pick dishes
  (search and Enter, Indonesian names work too; sold-out and hidden dishes cannot be picked), kitchen notes, the payment (cash, credit or debit card, charge to room, QRIS at the door) and the waiting time to tell the guest
  (20, 30, 45 or 60 minutes, remembered). The server prices it from its menu with 10% service and 10% tax, like a TV order, stamps it with the stay, and it then goes everywhere a TV order goes: the kitchen board,
  the room charges, the day's report and the guest's TV (My orders, with the arrival time).
- **WhatsApp:** when a TV cannot reach the server it gives the guest a WhatsApp message ending in `Ref O…`. Paste it and press **Fill in from the message**: room, name, dishes, notes and payment are filled in,
  and the order keeps the TV's reference. So the same message entered twice, or an order the TV did get through after all, is caught: **Already entered**, nothing added. A dish that is not on the menu is named and left out.
  OVO, ShopeePay, GoPay and DANA have no payment gateway here: send the guest a payment link yourself or choose another payment. Airport transfers are not taken on this page yet (use the staff page).
- **Problems while sending:** a dish sold out in the meantime is refused by the server and named on the page. With no connection the page says **Not sent** and keeps the order; trying again sends the same reference,
  so an order whose answer was lost is not entered twice.
- **Orders:** orders from the TVs wait under **Needs confirming** (a count on the tab; an optional sound, repeated every 30 seconds while one waits). **Confirm** with a waiting time and the guest's TV says
  "Your order is confirmed. Arriving about 14:10."; the kitchen board shows the promised time (and the kitchen's START with a time counts as confirming). **Decline** needs a reason, which the guest sees on the TV ("The kitchen is closed", "An item is sold out",
  "We could not reach you", "Duplicate order", or typed). Orders typed in on this page are confirmed already. **Change time** gives a new time; late orders turn red.
- **Delivery:** orders ready to take up, with big room numbers, the time promised to the guest and what to do at the door: **Collect Rp 200.860 · Cash**, **Charge to room: the guest signs, nothing to collect**,
  or **Online payment not received yet: ask the guest**. **Delivered** asks how the guest paid (the order's own payment is chosen already) and records who delivered and how it was paid; a charge-to-room order
  is delivered with one tap and stays on the room bill. Runners hear a sound when an order becomes ready (if switched on).
- English or Bahasa Indonesia (the button at the top; each device remembers it).
- **API** (Basic login; POST needs `X-Staff: 1` and JSON): `GET /staff/api/orders` (open food orders and those finished in the last 3 hours; for staff and F&B also the menu, sold-out list and rooms);
  `POST /staff/api/orders/new {id, room, source: phone|whatsapp|desk, payment: cash|credit|debit|bill|qris, items: [{name, qty}], notes, note, guest, eta}`: an `id` already used answers
  `{duplicate: true, at, by, source, …}` and adds nothing; `POST /staff/api/orders/<id>/accept {eta}` (5 to 240 minutes), `/decline {reason}`, `/delivered {collected}`. The kitchen login may only call `delivered`.
  Each order records `source`, `by`, `ack {at, by, eta}`, `reason` and `collected {at, by, method}`; `GET /my` gives the TV `due` (the arrival time) and `reason`.
- Tests: `tools/verify/orders-test.mjs` (server) and `verify_orders.py` (the page in a browser at five screen sizes, with the TV's own WhatsApp message).

## Posting charge-to-room orders to PowerPro
Without anything installed, the server posts nothing: the front desk takes the day's list from `/staff/api/charges.csv` (date, room, order, items, subtotal, service charge, tax, total) and posts it by hand. Confirmed late check-outs and room upgrades are in the same list (no service charge or tax: the price is final).
To post automatically, put `data/pms.mjs` next to `menu.json` (template: `pms.example.mjs`). The server calls its `postCharge(order)` **once, when a charge-to-room order is delivered**: never for cash, card or e-wallet, never for cancelled orders, never twice for one order id.
A confirmed late check-out or room upgrade is posted once too, as `postCharge({id, room, type:'upsell', kind, description, items, sub, total, …})`, shaped like a one-line order (see `pms.example.mjs`); taking a posted one back says that the PMS posting must be reversed by hand.
If PowerPro does not answer, the order is flagged **failed** with the reason on the staff page, and a **Retry PMS post** button posts it again. Use the order id as the posting's external reference so a retry cannot charge the guest twice.
The adapter itself cannot be written yet: PowerPro (powerpro.id) has not published an interface and I could not find any public documentation for a "MyPOS" module. Ask PowerPro for the questions listed at the top of `pms.example.mjs`.

## Station timetables (Getting Around)
`data/trains.json` holds the published timetable for Tugu and Lempuyangan (template: `trains.example.json`, which the server refuses until you set a real `updated` date). The TV shows the next departures and arrivals per station and says tomorrow's first trains are tomorrow's. No fares. KAI has no open live feed, so these are scheduled times, not delays; the screen sends guests to the KAI Access app for those. The server refuses a file not updated for 120 days (`TRAINS_MAX_AGE_DAYS`), because KAI changes its timetable (Gapeka) a few times a year.

## Weather and flight departures (the TV's Home screen)
- `GET /weather` (TV token required): next hours and days from **MET Norway Locationforecast 2.0**, cached and refreshed only when MET says it may. Data is free for commercial use under CC BY 4.0 / NLOD; the TV shows the credit in its footer, please keep it.
- `GET /flights` (TV token required): departures table. OpenSky and OpenFlights are not used: OpenSky's free interface is for research and non-commercial use, takes OAuth2 credentials, and its airport arrivals and departures lists are filled in by an overnight batch, so they cannot show today's board; OpenFlights holds static airport and route reference data with no live schedule. 503 with a reason when no provider is set. No data means the panel is hidden on the TV.
- Why not others: Open-Meteo's free tier is non-commercial, BMKG needs written permission for commercial use, OpenSky is research only.
- The AeroDataBox adapter was written from its documentation and tested only against a mock. Check it with your key before you rely on it.

## Prices: do not trust the TV
Once `data/menu.json` exists (the menu editor creates it; it can also be written by hand) the server recomputes every price and total itself (the TV's numbers are ignored; hidden, deleted and unknown items are refused with 409):

    {"items":[{"name":"Tofu Salad","price":35000}], "charges":[["Service charge",0.10,0],["Tax",0.10,1]]}

and `data/transfer.json`: `{"YIA Airport":350000}` (once staff keep the transfer prices on `/staff/content`, those are billed instead). Without these files the server stores what the TV sends (fine for a demo, not for money).
In server menu mode (`menuSrc:'server'`) the TV shows exactly this menu. With `menuSrc:'page'` the item names must match the page's `CONFIG.food` names exactly.

## Payments (read this)
Cash, credit, debit and "charge to room" are pay-on-delivery: the server just records them. **For QRIS and e-wallets the server does not create a charge.**
The order is stored as `pending`; staff see "send the guest a payment link" and press **Mark paid** when it arrives. To get the QR on the TV, connect a payment
provider (a licensed PJP / payment gateway that supports QRIS and the wallets you want) by writing `data/gateway.mjs`:

    export async function createCharge(order) {      // order: id, room, total, payment ('qris','ovo',…), items …
      // call your provider here, then return the QR text (or checkout URL) the TV should show as a QR code
      return { value: '<QR text from the provider>' }
    }

and have the provider's webhook set the order to paid (add a route to `server.mjs` that checks the provider's signature, then sets `paymentStatus = 'paid'`).
The TV polls `GET /orders/{id}` every 5 seconds and shows the result. Never mark an order paid from anything the TV sends.

## Security notes
- TV calls use `Authorization: Bearer <token>`; only SHA-256 hashes are stored (`data/tokens.json`, mode 0600). 60 requests/min per TV, bodies over 16 KB refused.
- CORS is open (`*`) **for TV calls only**, which is safe because they carry a bearer token and no cookies. The staff routes send no CORS headers and every change needs
  `Content-Type: application/json` plus an `X-Staff: 1` header, which another website cannot send. Ten wrong staff passwords in a minute are blocked for a minute.
- The staff page is served with a strict content-security-policy and shows all text with `textContent`: a guest cannot inject script through a note or a name.
- Data is one JSON file written atomically. Back it up. For more than a few hundred orders a day move to a real database.

## Not included
Real payment charges, PMS posting (the folio), WhatsApp Business Platform forwarding, user accounts for staff (one shared password), email / push alerts, audit trail.
