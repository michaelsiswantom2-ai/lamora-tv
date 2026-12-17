# Pilot checklist: one real TV, one real week

Everything in this project was tested in a headless browser and with a stand-in for the Android bridge. **Nothing has been run on a real
Xiaomi TV yet.** This checklist is how you find out, on one TV, before you roll out to the hotel. Tick every box; any "no" is a stop.

## Day 0: prepare (30 min)
- [ ] `CONFIG` filled with real values and `npm run build` succeeds (it refuses while placeholders remain).
- [ ] APK built with the **hotel's own key** (README, "Signing key"), not the test key; the key and its passwords are saved in two safe places (every update must use the same one).
- [ ] Before this: the laptop demo and a test TV went through TESTING.md without open problems.
- [ ] Pick **one room you control** (a staff room, not a guest room).
- [ ] Decide the mode: WhatsApp numbers set, or the order server running behind https (see `server/README.md`).

## Day 1: install and measure (1 h)
- [ ] ADB on, install, set as Home (README section 2). The TV boots into the launcher.
- [ ] `tools/check-tv.sh <ip>`: WebView **84 or newer**? Free RAM with the page open? Free storage? Write the numbers here: ______
- [ ] Open Netflix, then `tools/check-tv.sh` again: the page's `sandboxed_process` line is gone (page released).
- [ ] Come back from Netflix with Home: the page returns in about a second; Do Not Disturb is still on; theme and language kept.
- [ ] Leave the TV on the home screen for 2 hours and check it still responds (memory leak check).

## Day 1: use it from the sofa with the real remote
- [ ] Text is readable from the bed or sofa (if not, raise `1.5vw` once in the `.tv` rule).
- [ ] Every control can be reached with arrows, OK activates, Back goes back (it must never leave the launcher).
- [ ] Remote's Home button returns to Home from any screen, also from inside a dialog.
- [ ] Each tile: Spotify / Prime Video / Netflix / YouTube opens the right app; a missing app has no tile.
- [ ] Live TV tile: OK opens the TV's own Live TV with channels playing, and Home brings the launcher back. If nothing opens or a chooser appears, run `tools/find-live-tv.sh <tv-ip>` and put the package it finds in the Live TV entry of `CONFIG.apps`.
- [ ] Weather strip and departures panel appear on Home within a minute of the server being reachable (needs `MET_UA`, `HOTEL_LAT/LON`, and a flights source); unplug the server and they disappear instead of showing old data.
- [ ] Input dialog: HDMI inputs listed; after switching, the remote's Home button brings the launcher back.
- [ ] A guest cannot reach TV Settings (only "Input" in the Android TV dialog). Try hard.
- [ ] Wi-Fi: scan the first QR with an iPhone **and** an Android phone; both join `Lamora Sagan Yogyakarta` and the sign-in page opens. Typing `lamorasagan` / `lamora25` from the TV screen gets them online.
- [ ] If your gateway supports an auto-login address, put it in `CONFIG.hotel.portal.login`; the second QR must then sign a phone in without typing. Note which phones need the sign-in page to be opened by hand.
- [ ] WhatsApp QR: scan; the chat opens with "Hello, I'm in room …".

## Day 2: orders end to end (use a real phone, real staff)
- [ ] Place a cash order. **Server mode:** it appears on the staff page. **WhatsApp mode:** scan, send, the kitchen sees it.
- [ ] The total on the TV equals the total the kitchen charges (service charge and tax rates confirmed with the accountant).
- [ ] A kitchen note ("No spice", "Allergy: call me") reaches the kitchen.
- [ ] Try the order outside kitchen hours: it is refused politely.
- [ ] Online payment (QRIS / e-wallet): only if your payment provider is connected. Pay Rp1,000 for real; the TV shows "Payment received".
      If no provider is connected, check that staff are told to send a payment link.
- [ ] Charge to room: it reaches the front desk and the folio is posted by a person (no automatic PMS posting exists yet).
- [ ] Airport transfer booking: arrives with destination, date, time, passengers; reception can confirm the price and flight number.
- [ ] Each request type reaches the right department; pressing the same one twice within a minute is blocked.
- [ ] Stop the server (or unplug the TV's network cable) and place an order and a request: the TV offers to **send them on WhatsApp** instead (same reference number), and the cart is still
      there. If the server had in fact received the order, the kitchen sees the same reference twice and can ignore one. With no WhatsApp number set, the TV says it could not send and gives the extension to dial.
      Restart the TV while the server is still down: Room Service still shows the last menu.
- [ ] **Wake-up call** (Request Service): set one for tomorrow 06:30. It reaches the front desk with room, time and day; they put it in the phone system and press Done. Today only offers times still ahead.
- [ ] **My orders** (Room Service header): place an order, then change its status on the kitchen board. The TV shows a short message at each step (being prepared, on its way, delivered) and the list agrees.
      A guest who checks in next sees none of the previous guest's orders.
- [ ] Late check-out and Check-out request arrive at the front desk.

## Day 2: the menu, by the F&B team
- [ ] `FNB_PASSWORD` is set; the F&B lead opens `/staff/menu` on their own phone, signs in as `fnb`, and starts the real menu (sample or empty) **without any help from IT**.
- [ ] They add one real dish with a photo taken on the phone, change its price, hide it and show it again. The room TV shows each change within a minute; the picture is sharp and not slow to appear.
- [ ] They mark an item sold out, and delete a test item that is in a room's cart: the TV removes it from the cart with a message.
- [ ] They make a mistake on purpose (change a price) and undo it with **History > Restore**.
- [ ] The Indonesian names are filled in for the menu; a TV set to Bahasa Indonesia shows them.
- [ ] With the full photo menu in place, open Room Service on the pilot TV and switch categories ten times: the photos appear quickly, nothing stutters, and `tools/check-tv.sh` still shows free memory. If not, use smaller photos.
- [ ] The logo file is in `hotel.logo` and shows under "LAMORA SAGAN" on the home screen (no dashed placeholder), and the website in the footer is `lamorasagan-yogyakarta.com`.

## Day 2: the kitchen tablet
- [ ] `/staff/kitchen` on the kitchen tablet, logged in as `kitchen`; **Start** tapped, full screen, screen stays on for an hour.
- [ ] Place an order from the room TV: the tablet sounds within 3 seconds and repeats until START is pressed. Turn the tablet's Wi-Fi off: the red banner and the low tone appear.
- [ ] A cook runs one real order through START, READY, DELIVERED; the runner reads the amount to collect. Mark an item **Sold out**: the room TV shows it as sold out within a minute.
- [ ] Charge-to-room order: delivered; the front desk finds it in `/staff/api/charges.csv` (or, once `data/pms.mjs` exists, the staff page says posted).
- [ ] Getting Around on the TV shows the next trains for Tugu and Lempuyangan, and they match the KAI Access app.

## Day 2: orders by phone and WhatsApp, and the runners
- [ ] Decide who answers room-service calls and WhatsApp, and who confirms the TV's orders (reception or F&B), and on which device. Open `/staff/orders` there (login `fnb` or `staff`) and switch the sound on.
- [ ] A colleague in the pilot room phones an order: it is typed in, reaches the kitchen tablet as PHONE with the promised time, and the room TV shows the arrival time under My orders.
- [ ] An order placed on the room TV waits under "Needs confirming" until someone confirms it with a time; the TV then says when it will arrive. Decline a test order with a reason: the TV shows the reason.
- [ ] Unplug the TV's network and order: the TV gives the WhatsApp message. Send it to the hotel's WhatsApp, paste it on the page, send; the order keeps the TV's reference. Plug the TV back in.
- [ ] A runner opens `/staff/orders` on their own phone as `kitchen`: only the delivery list, no guest names. They deliver a tray and record how the guest paid (cash, card, QRIS, or charge to room).

## Day 3: a guest's day (use a real colleague as the guest)
- [ ] Check-in: the front desk opens `/staff/rooms`, presses **Check in** (name, language, departure date, optional welcome text). Within a minute the TV greets the guest by name, in their language.
      (Without the Rooms page you can still use `--es guest … --es sal … --es depart …`.) Room type and smoking policy appear on the TV only if the front desk entered them.
- [ ] **Extend the stay** (Edit, new departure date): the guest's cart, theme and language stay. Press **Check out** and the TV forgets the guest: name, cart, Do Not Disturb, theme, language, orders.
- [ ] Staff message from the staff page appears with a badge, and is gone from the badge after it is read.
- [ ] Do Not Disturb: housekeeping sees it (server mode) or knows it is TV-only (no server).
- [ ] The day before departure the Home promotions offer Late check-out and Airport transfer.
- [ ] **Late check-out and room upgrade:** on `/staff/content` set the usual check-out time, two late times with prices and one upgrade (Save). On the TV, Request Service > Late check-out shows those times
      with prices; pick one. It waits at the top of `/staff/rooms`; press **Confirm**. Within a minute the TV says it is confirmed (Notifications and My orders). Ask for an upgrade the same way and **Decline** it with a reason:
      the TV shows the reason. `/staff/api/charges.csv` and Today's `/staff/report` show the confirmed late check-out only. Decide with the owner whether the prices include service and tax (now: final amounts).
- [ ] Rate your stay: the rating arrives; a 4-5 rating shows the review QR.
- [ ] Indonesian: switch to Bahasa Indonesia; a native speaker reads every screen and corrects the wording (the translations are a first draft).
- [ ] Check-out also needs the streaming apps signed out: the Rooms page flags the room until it is done. Run `tools/signout-worker.sh` (it follows the page's list; see `server/deploy/README.md`) or
      `tools/checkout.sh <ip>` by hand, then confirm on the TV that Netflix / YouTube / Spotify / Prime ask for a login. **This is the one step that has never run on a real A32: check it first.**
- [ ] Service code for IT: on Home press Up Up Down Down Left Right within 5 seconds. Diagnostics opens (room, app version, page build, server, TV token, menu, heartbeat, stay, page errors). Press **Test the server**: it shows the answer time and the clock difference, or says the token is refused. Do it on a TV that is deliberately offline too.

## Day 4-7: leave it running
- [ ] No crash notice ("This screen needs a restart") appeared. If it did, note when and what was on screen.
- [ ] Heartbeat: the staff page shows "TV seen < 1 h ago" and the app version.
- [ ] Idle: after 2 minutes on another screen it returns to Home; after 10 minutes the screensaver starts; any key wakes it.
- [ ] The facts on screen (spa level, pool hours, breakfast times, emergency number, hospital) are correct. Walk the hotel and check.
- [ ] Staff used the staff page for a real shift and did not need help.
- [ ] Each evening the owner opens `/staff/report` (Today), and once at the end of the week (Last 7 days). The room-service total agrees with the kitchen's own count and the
      charge-to-room list; "Ordered on the TVs" is the number to watch for the go/no-go. **Download (CSV)** opens in Excel.

## Go / no-go
**Go** only if: every box above is ticked, free RAM stays above ______ MB with Netflix open, and one front-desk person and one
kitchen person say they would use it every day. **No-go items to write down:** ______
After a go: provision 5 rooms next (README section 4), watch for a week, then the rest. Keep ADB access to a staff VLAN only.
