# Kitchen printer: set up and test

With `KITCHEN_PRINTER` set, every new room-service food order prints by itself on a network receipt printer in the kitchen, and the
kitchen board warns when it stops printing. So far this was tested only against a **simulated** printer. This checklist is its first test
on the hotel's real printer. It takes about 45 minutes: one person at a computer, one at the printer.

## What you need
- **The printer:** a thermal receipt printer, 80 mm paper, with a **LAN (Ethernet) port**, that understands **ESC/POS**. Almost all of them do
  (Epson TM-T82 / TM-T88 / TM-m30, Xprinter, Rongta, Bixolon and similar). A USB-only or Bluetooth-only printer will not work: the server reaches
  the printer over the network. Star printers: see [Garbled print](#garbled-print).
- Paper loaded, power on, and a network cable from the printer to the hotel's **staff** network.
- A computer on that network with Node 18+ and this project (the laptop from TESTING.md, part B), or the hotel server itself (server/deploy/README.md).

## 1. Find the printer's address
Print the printer's own **self-test slip**. It lists the IP address, subnet mask, gateway and often whether DHCP is on.
- Most Xprinter-type printers: switch the printer off, hold **FEED**, switch it on while still holding FEED, and let go after about 5 seconds.
  Do not hold it for 20 seconds or more: on many models that resets the network settings.
- Epson TM models with a network port: usually a small button on the back, near the network port, held for about 3 seconds (a "status sheet").
- Anything else: the manual's "self-test" or "status sheet" page.

Write down: IP address ______  subnet mask ______  MAC address ______  port (if listed, usually 9100) ______

If the slip shows an address in another range from the hotel network (for example the printer says `192.168.123.100` and the hotel uses
`192.168.1.x`), the server cannot reach it yet. Step 2 fixes that.

## 2. Give it an address that never changes
If the printer's address changes (after a power cut or a new router), tickets stop printing. Pick **one** way:
- **Easiest:** in the hotel router or DHCP server, reserve an address for the printer's MAC address. Then switch the printer off and on.
- **Or** set a fixed address in the printer: open `http://<printer address>` in a browser (most printers with a network port have a settings page),
  or use the maker's tool (Epson: EpsonNet Config). To reach a printer that is still in another range, give the laptop a fixed address in that
  range for a moment (for example `192.168.123.55`), connect it to the printer with a cable, change the printer, then set the laptop back.

Choose an address in the hotel's staff network that the router does not hand out to other devices. Print the self-test slip again to check.

**Keep the printer off the guest Wi-Fi.** Port 9100 has no password: anyone who can reach it can print on it. If the printer has a settings
page with a password, change that password.

## 3. Send a test print
On the laptop, in the project folder:

    npm run test-print -- 192.168.1.60

On the hotel server (it tests the same network path the server will use):

    node /opt/lamora-tv/tools/test-print.mjs 192.168.1.60

Add `--cols 32` for 58 mm paper. It says what it does in three lines:

    1. Connecting ... yes, the printer accepts print jobs on port 9100.
    2. Paper and cover ... paper in, cover closed, no error.
    3. Printing ... sent (705 bytes).

Line 2 can also say the cover is open, the paper is out or low, or that the printer does not report its status over the network (many
do not; that is fine). If any line says something else, see [When it does not work](#when-it-does-not-work).

## 4. Check the two slips
- [ ] **Two slips** came out, each cut off (a printer without a cutter leaves them for tearing off).
- [ ] Slip 1, **PRINTER TEST**: the **42** ruler fits on one line and ends in `|42`. If it breaks onto a second line, the paper is 58 mm:
      use 32 characters (step 5). The 48 ruler may break; that is fine.
- [ ] Slip 2 is a sample kitchen ticket, made by the same code as the real ones. It should look like this:

          ROOM TEST                     <- big, centred
          ROOM SERVICE
          17/12 15:08   #TEST           <- hotel time and the order's short reference
      ------------------------------------------
      1 x Nasi Goreng Kampung Spesial dengan    <- tall and bold
          Telur Mata Sapi (TEST)                <- a long name wraps, indented
      2 x Creme brulee (TEST)
      ------------------------------------------
      !! PRINTER TEST - DO NOT COOK             <- white on black
      ------------------------------------------
      COLLECT Rp139.150 - Cash

- [ ] The room number can be read from two metres away, and the dishes from where the cook stands.
- [ ] "Creme brulee" has no accents. That is on purpose: the tickets use plain letters only, so they print the same on any printer.

## 5. Turn it on in the server
On the hotel server, in `/etc/lamora-tv/server.env` (`sudo nano /etc/lamora-tv/server.env`), remove the `#` in front of `KITCHEN_PRINTER` and put the address:

    KITCHEN_PRINTER=192.168.1.60
    # only for 58 mm paper:
    # KITCHEN_PRINTER_COLS=32

Another port than 9100: `KITCHEN_PRINTER=192.168.1.60:9101`. Then:

    sudo systemctl restart lamora-tv
    journalctl -u lamora-tv -n 20          # the start-up line says "kitchen printer: 192.168.1.60:9100"

Then run the test once more with the server's own settings, as the server's user. It catches a typing mistake in `server.env`:

    sudo -u lamora node /opt/lamora-tv/tools/test-print.mjs --env /etc/lamora-tv/server.env

To try it before the hotel server exists, the laptop demo can use the real printer: `npm run demo -- --printer 192.168.1.60`
(add `--printer-cols 32` for 58 mm paper).

## 6. Test the whole path
Open the kitchen board (`/staff/kitchen`, login `kitchen`). The printer badge at the top says **Printer ready** until the first ticket.
- [ ] Order a dish on a TV (or the demo's TV page). Within a few seconds the ticket prints and the badge says **Printer OK**.
- [ ] Take a phone order on `/staff/orders`: it prints too, marked "ORDER BY PHONE".
- [ ] Two orders from two rooms within a few seconds: two separate tickets, never mixed on one.
- [ ] A towel request or an airport transfer does **not** print (only food orders do).
- [ ] **Printer off:** switch the printer off and order. Within about 10 seconds the badge turns red, **PRINTER NOT PRINTING**, and the ticket says
      "Ticket did not print". The guest's TV is not affected. Switch the printer on, wait until it is ready, tap **Print** on that ticket:
      it prints marked **(REPRINT)** and the badge says Printer OK again. Tickets that did not print are **not** printed again by themselves: tap Print on each.
- [ ] **Cable out:** the same with the network cable pulled.
- [ ] **No paper:** open the cover or take the roll out, and order. Write down what happens: ______. Many printers keep the ticket and print it
      when the paper is back (the badge still says Printer OK); some refuse it (the badge turns red). Either way the order is on the board.

## 7. Write down the result
Printer make and model ______  address ______  paper 80 / 58 mm  `KITCHEN_PRINTER_COLS` ______
Without paper the printer keeps / drops the ticket ______  tested by ______ on ______
Send it to Michael, or open an issue (TESTING.md, "Reporting a problem") if anything failed.

## What the board can and cannot see
The board only learns about the printer when a ticket is sent:
- A printer switched off at night shows **Printer OK** until the next order fails to print.
- A printer that keeps tickets while the paper is out can show **Printer OK** with nothing coming out.
- A ticket that jammed, fell behind the counter or was thrown away is invisible to it.

So the **board is the list the kitchen works from**; the paper is a reminder. Check the paper roll at the start of each shift, and use rolls with a
coloured stripe near the end.

## When it does not work

| What you see | Most likely | What to do |
|---|---|---|
| test-print: "Nothing answered at …" | The printer is off or unplugged, the address is wrong, or it is in another network range | Print the self-test slip again (step 1). Check the computer's address starts the same way (both `192.168.1.x`). Steps 1 and 2. |
| test-print: "… refused port 9100" | The address is another device, or the printer's raw port is not 9100 or is switched off | The self-test slip or the printer's settings page lists the port (RAW, Port 9100 or JetDirect). Use `address:port`, or switch raw printing on. |
| test-print: "no route to … network" | The computer is on another network (for example the guest Wi-Fi) | Connect to the staff network. On the hotel server, ask whoever runs the network to let the server reach the printer on TCP port 9100. |
| Works from the laptop, not from the hotel server | A firewall or separate network between the server and the kitchen | Allow TCP port 9100 from the server to the printer. Run step 3 on the server. |
| "sent", but nothing comes out | Cover open, no paper, a red light; or that address is another printer | Fix what the light shows and run it again. Still nothing: look for the slips on the office printers, then see [Garbled print](#garbled-print). |
| Random symbols, or codes printed on the paper | The printer does not read ESC/POS, or is in another mode | [Garbled print](#garbled-print), below. |
| The 42 ruler or ticket lines break onto two lines | 58 mm paper, or the printer is set for narrow paper | `KITCHEN_PRINTER_COLS=32`, or set the paper width to 80 mm in the printer's settings. |
| `?` in a dish name or note | Letters outside A–Z (other alphabets, emoji) | On purpose: tickets use plain letters only. Write dish names in Latin letters in the menu editor. |
| No cut, or the cut goes through the last line | No cutter, or the cutter is off in the printer's settings | Tear by hand, or switch the cutter on. If the cut goes through text, tell a developer (`server/printer.mjs`, the feed before the cut). |
| The note is not white on black | The printer cannot print white on black | Fine: the note still starts with `!!` and is bold. |
| Board: red PRINTER NOT PRINTING | Printer off, unplugged, out of paper, or its address changed | Fix it, then tap **Print** on each ticket marked "did not print". The reason is in `journalctl -u lamora-tv \| grep "did not print"`. |
| Printing stopped after a power cut or a new router | The printer got a new address | Step 2: reserve or fix its address. |

### Garbled print
Random symbols, letters printed where the big room number should be, or metres of paper with codes on it: the printer is not reading ESC/POS.
- **Star printers** (TSP100, TSP143 and others) often use Star's own command language. Star's TSP100 Configuration Utility (Windows) has an
  **ESC/POS Mode**; switch to it, apply, then run the test again. Other Star models: look for "emulation" in the manual.
- Other makes: in the printer's settings page or utility, set the **command set** or **emulation** to ESC/POS (sometimes called "Epson").
- A label printer (ZPL, TSPL) or an office printer will not work. Use a receipt printer.

Wrong characters on every line, with everything else right, should not happen: the tickets send plain letters only, so the printer's
code page and "Chinese mode" settings do not matter. If you see it, send a photo of the slip (step 7).

Only one kitchen printer is supported. A second one (a bar, a second kitchen) would need a change in the server.
