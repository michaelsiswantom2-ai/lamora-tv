# Testing guide for the IT team

Four ways to test, from no effort to a real TV. Start at the top; each one finds problems the one before cannot.

| | What | Needs | Time |
|---|---|---|---|
| A | Read GitHub's automatic test results | a browser | 1 min |
| B | Laptop demo: the whole system on one computer | Node 18+ | 15 min to set up, then explore |
| C | One test TV (one command, Android Studio, or by hand) | a Xiaomi A32 (or any Android/Google TV 8+), the laptop from B | 1 hour |
| D | The full automated suite on your own machine | Node, Python 3, a few packages | 10 min to set up, 4 min to run |

The real-TV pilot with real staff and the go / no-go decision is a separate checklist: **PILOT.md**.

## A. GitHub's automatic tests
Every pull request and every push to `main` runs the whole suite (D) and builds a test APK on GitHub.
- Repository page → **Actions** → the newest run of **Tests and test APK**. Green ✓ = every check passed. Red ✗ = open it, the failing step
  says which check failed and why; screenshots of the failing screens are attached under **Artifacts → test-screenshots**.
- On a pull request the same result shows at the bottom of the page. Do not merge a red one.
- To run it by hand: Actions → Tests and test APK → **Run workflow**.

## B. Laptop demo
Runs the order server, the staff page, the kitchen board, the menu editor, room-service order taking, the front-desk Rooms page and the TV screen on one computer,
with demo logins and sample data. Works on Windows, macOS and Linux.

    git clone https://github.com/michaelsiswantom2-ai/lamora-tv.git
    cd lamora-tv
    npm install
    npm run demo

It prints every address and login. Open the **TV screen** address in Chrome and make the window 1366 × 768 (F12 → device toolbar →
Responsive → 1366 × 768), or use full screen. The keyboard is the remote: **arrow keys** move, **Enter** = OK, **Backspace** or **Esc** = Back.

Things to try (each one touches a different part of the system):
- [ ] **Room Service**: add two dishes, choose Cash, place the order. On the **kitchen board** (login `kitchen`) press START · 20 min, READY, DELIVERED.
      Back on the TV, within a minute a short message tells the guest about each step ("Arriving about …"), and **My orders** shows it.
- [ ] **Menu editor** (login `fnb`): change a price, hide a dish, switch one to Sold out. Within a minute the TV's Room Service follows.
- [ ] **Room service orders** (`/staff/orders`, login `fnb`): take a phone order for room `516` (two dishes, a note, Cash, 30 min). It shows on the kitchen
      board as PHONE with "Promised to the guest by …", and the TV of room 0516 lists it under My orders with its arrival time.
- [ ] Same page, **WhatsApp**: paste this message and press "Fill in from the message", then send. Paste and send it a second time: the page says "Already entered".

          Room service, Room 0517 (Ayu Lestari)
          2x Tofu Salad
          1x Beef Soup
          Notes: No spice
          Total Rp200.860 (incl. service & tax)
          Pay: Cash on delivery
          Ref OTEST12345

- [ ] Same page, **Orders** tab: place an order on the TV. It waits under "Needs confirming". Confirm it with 30 min: within a minute the TV says
      "Your order is confirmed. Arriving about …". Place another and **Decline** it with "An item is sold out": the TV says why.
- [ ] **Delivery**: on the kitchen board the ticket says "Guest told …": press START · keep, then READY. Open `/staff/orders` as `kitchen` (a phone with `--lan`, or a narrow window): only the
      delivery list, no guest names. Press Delivered, choose how the guest paid, and confirm.
- [ ] **Sales report** (`/staff/report`, login `staff`): press **Today**. The orders you just placed are there: on the TV or by phone/WhatsApp under "How the orders came in", the
      dishes under "What sold", the delivered one paid the way you chose at the door. Switch to **ID**, try **Last 7 days**, and open **Download (CSV)** in Excel.
- [ ] **Request Service** (towels, extra pillow…) and a **Wake-up call**: they appear on the **staff page** (login `staff`); press Done.
- [ ] **Airport transfer** from the TV: it appears on the staff page with its date, time and people.
- [ ] **Front desk** (`/staff/rooms`): check a guest in to room 0516 with another name and Bahasa Indonesia. Within a minute the TV greets the
      new guest in Indonesian. Check them out: the TV forgets the guest (cart, language, messages).
- [ ] **Message to a room** from the staff page: the TV shows a badge on Notifications.
- [ ] **Do Not Disturb** on the TV: the staff page lists the room.
- [ ] **Diagnostics** (the IT service code): on Home press Up Up Down Down Left Right. It shows the room, app version, page build, server, last heartbeat,
      page errors, WebView version and hotel time, and has a **Test the server** button.
- [ ] Stop the demo (Ctrl+C) and place an order on the TV: it says the server cannot be reached and offers to send the same order
      on WhatsApp (in the test build that is the placeholder number, so nothing is delivered).
      Start the demo again: everything that was there is still there.

Options: `npm run demo -- --reset` starts clean; `npm run demo -- --lan` also opens the staff pages to phones and tablets on the same Wi-Fi
(with random passwords, printed at start), so you can try the kitchen board on a real tablet.

The demo uses a sample menu, a sample train timetable and made-up flight departures. Weather stays hidden unless `MET_UA` is set (server/README.md).

## C. One test TV
First, on the TV: Settings → System → About → press **Android TV OS build** 7 times (developer mode), then Settings → System →
Developer options → **USB debugging** on (and **Network debugging** / **Wireless debugging** if the TV shows it). Note the TV's IP address
(Settings → Network & Internet → your network). The first time a computer connects, the TV asks **"Allow USB debugging?"**: choose
**Always allow from this computer**.

Keep the laptop demo (B) running in one window. Then pick one way:

**1. One command (easiest).** In a second window, in the project folder:

    npm run tv -- 192.168.1.50

It finds adb, connects to the TV, installs the newest APK it finds, links the TV to the laptop demo and opens the app as room 0516.
"Newest APK" means an Android Studio build, or the GitHub test APK unzipped into your Downloads folder.
Other rooms: `--room 0517`. A specific file: `--apk <file>`. `npm run tv -- --help` lists every option.

**2. Android Studio.** Use **File → Open** on the project folder and wait for the Gradle sync to finish. Connect the TV: in Android Studio's
**Terminal** tab run `adb connect 192.168.1.50:5555`, and the TV appears in the device list at the top. Press **Run ▶**: Android Studio
installs the test build and opens it. Then send it the room and the demo server:

    npm run tv -- --serial 192.168.1.50:5555 --no-install

**3. The GitHub test APK by hand.** Actions → the newest green run → Artifacts → **lamora-tv-test-apk**, then unzip it.

    adb connect 192.168.1.50:5555
    adb install -r lamora-tv-1.4-test-xxxxxxx.apk
    adb reverse tcp:8787 tcp:8787
    adb shell am start -S -n com.lamorasagan.tv/.MainActivity --es room 0516 --es api http://localhost:8787 --es token <token of 0516>

The token is printed by the demo and kept in `.demo-data/demo-rooms.csv`.

Then:
- The app is also in the TV's app list as **Lamora TV**. Use it with the **real remote**, from the bed or the sofa.
- `adb reverse` lasts until the TV or adb restarts. Run `npm run tv -- <tv-ip> --no-install` again after that.
- **Inspect the page** from your computer while the TV is connected: Chrome → `chrome://inspect`. This works with test builds (Android Studio's
  Run, the GitHub test APK), never with the hotel's release APK.
- `tools/check-tv.sh <tv-ip>` shows the WebView version, memory and storage. Then follow the Day 1 part of PILOT.md.

If the install is refused with **"signatures do not match"**, the TV has an older copy built with a different key. Add `--fresh` once,
or answer Yes when Android Studio offers to uninstall it.

Never install a test APK on a guest TV: it carries the sample menu and placeholder phone numbers, and anyone with the repository has its key.
Guest TVs get an APK built with the hotel's own key (README, "Signing key").

## D. The full suite on your own machine
    npm install
    python3 -m pip install playwright opencv-python-headless numpy
    python3 -m playwright install chromium
    npm test

29 steps, about 1,300 checks, in a headless browser and against the real server code. Set `ANDROID_JAR=<Android SDK>/platforms/android-35/android.jar`
to also compile the Java shell. Screenshots go to your temp folder (`lamora-shots`). `npm test` rebuilds the test copy of the page, so git may
show `app/src/main/assets/index.html` as changed afterwards; that is expected.

## Reporting a problem
Repository → **Issues → New issue → Bug report**. The form asks for where you saw it (laptop demo, test TV and which APK), the steps, what you
expected, what happened, and a photo or screenshot. On a TV, a photo of the **Diagnostics** screen helps a lot.

## Changing something
Make a branch, change it, open a pull request. GitHub runs every check on it. Edit `web/index.html` (never the built copy under `app/src/main/assets`)
and the files under `server/`. Add or update a test in `tools/verify/` for anything you change, so the next change cannot break it silently.
