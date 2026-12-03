# Testing guide for the IT team

Four ways to test, from no effort to a real TV. Start at the top; each one finds problems the one before cannot.

| | What | Needs | Time |
|---|---|---|---|
| A | Read GitHub's automatic test results | a browser | 1 min |
| B | Laptop demo: the whole system on one computer | Node 18+ | 15 min to set up, then explore |
| C | One test TV with the test APK | a Xiaomi A32 (or any Android/Google TV 8+), adb, the laptop from B | 1 hour |
| D | The full automated suite on your own machine | Node, Python 3, a few packages | 10 min to set up, 4 min to run |

The real-TV pilot with real staff and the go / no-go decision is a separate checklist: **PILOT.md**.

## A. GitHub's automatic tests
Every pull request and every push to `main` runs the whole suite (D) and builds a test APK on GitHub.
- Repository page → **Actions** → the newest run of **Tests and test APK**. Green ✓ = every check passed. Red ✗ = open it, the failing step
  says which check failed and why; screenshots of the failing screens are attached under **Artifacts → test-screenshots**.
- On a pull request the same result shows at the bottom of the page. Do not merge a red one.
- To run it by hand: Actions → Tests and test APK → **Run workflow**.

## B. Laptop demo
Runs the order server, the staff page, the kitchen board, the menu editor, the front-desk Rooms page and the TV screen on one computer,
with demo logins and sample data. Works on Windows, macOS and Linux.

    git clone https://github.com/michaelsiswantom2-ai/lamora-tv.git
    cd lamora-tv
    npm install
    npm run demo

It prints every address and login. Open the **TV screen** address in Chrome and make the window 1366 × 768 (F12 → device toolbar →
Responsive → 1366 × 768), or use full screen. The keyboard is the remote: **arrow keys** move, **Enter** = OK, **Backspace** or **Esc** = Back.

Things to try (each one touches a different part of the system):
- [ ] **Room Service**: add two dishes, choose Cash, place the order. On the **kitchen board** (login `kitchen`) press START, READY, DELIVERED.
      Back on the TV, within a minute a short message tells the guest about each step, and **My orders** shows it.
- [ ] **Menu editor** (login `fnb`): change a price, hide a dish, switch one to Sold out. Within a minute the TV's Room Service follows.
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

## C. One test TV with the test APK
1. **Get the APK**: Actions → the newest green run → Artifacts → **lamora-tv-test-apk** (a zip with the APK inside). It is signed with the
   shared **test key**, so the next test APK installs over this one and the TV keeps its settings.
2. **Install** (README section 2 has the TV's developer settings):

        adb connect <tv-ip>:5555
        adb install -r lamora-tv-1.3-test-xxxxxxx.apk

3. **Point the TV at the laptop demo** (B running on the laptop that runs adb; the TV reaches it as `localhost` through adb):

        adb reverse tcp:8787 tcp:8787
        adb shell am start -n com.lamorasagan.tv/.MainActivity --es room 0516 --es api http://localhost:8787 --es token <token of 0516>

   The token is printed by the demo (and kept in `.demo-data/demo-rooms.csv`). `adb reverse` lasts until the TV or adb restarts; run it again then.
4. Use it with the **real remote** from the bed or sofa, and run `tools/check-tv.sh <tv-ip>` for WebView version, memory and storage.
   Then follow the Day 1 part of PILOT.md.

Never install a test APK on a guest TV: it carries the sample menu and placeholder phone numbers, and anyone with the repository has its key.
Guest TVs get an APK built with the hotel's own key (README, "Signing key").

## D. The full suite on your own machine
    npm install
    python3 -m pip install playwright opencv-python-headless numpy
    python3 -m playwright install chromium
    npm test

23 steps, about 890 checks, in a headless browser and against the real server code. Set `ANDROID_JAR=<Android SDK>/platforms/android-35/android.jar`
to also compile the Java shell. Screenshots go to your temp folder (`lamora-shots`). `npm test` rebuilds the test copy of the page, so git may
show `app/src/main/assets/index.html` as changed afterwards; that is expected.

## Reporting a problem
Repository → **Issues → New issue → Bug report**. The form asks for where you saw it (laptop demo, test TV and which APK), the steps, what you
expected, what happened, and a photo or screenshot. On a TV, a photo of the **Diagnostics** screen helps a lot.

## Changing something
Make a branch, change it, open a pull request. GitHub runs every check on it. Edit `web/index.html` (never the built copy under `app/src/main/assets`)
and the files under `server/`. Add or update a test in `tools/verify/` for anything you change, so the next change cannot break it silently.
