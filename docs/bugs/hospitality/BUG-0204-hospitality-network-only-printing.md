# BUG-0204: Hospitality printed only to network printers

- Area: Hospitality, printing
- Status: Fixed, watching (needs the on-site checks below)
- Reported: 2026-12-01 (a bar that does not know which printer it will plug in)

## Seen

Printers in Hospitality settings took an IP address and nothing else. A USB,
serial or Bluetooth receipt printer, a printer installed on the till's
computer, or a Star printer could not be added, and an iPad could not print
at all unless the printer was on the network. There was no way to edit a
printer once added, and no way to find one on the network without already
knowing its address.

## Cause

Printing was built around one path: the server opens a TCP connection to port
9100 and sends ESC/POS. That needs a printer with a network card, an address
the server can reach, and an Epson-compatible command set. A USB or Bluetooth
printer is attached to a device, not to the server, so the server can never
reach it; a Star printer in its native mode ignores ESC/POS; and a printer
that only takes graphics (Star TSP100 to TSP100III, many driver-only models)
needs its driver.

## Changed

- Command sets: `dashboard/packages/core/src/receipt-print/star.ts` encodes
  StarPRNT/Star Line Mode (reset, styles, sizes, alignment, QR, raster images,
  cut, drawer, Star code pages); `page.ts` renders a ticket as an 80, 76 or
  58 mm page for a printer driver; `encode.ts` picks the encoder per printer
  and turns the cut into a feed on a printer without a cutter.
- Printers: `ReceiptPrinter` gains `commandSet`, `cutter`, `holder` and
  `deviceLabel` (migration `20290201000100_receipt_printer_transports`,
  additive). A printer is reached over the network, USB, serial, Bluetooth,
  the print dialog, or the Polaris desktop app.
- Device printing (`dashboard/apps/hospitality/src/device-print/`): the device
  a printer is plugged into holds it. Its print agent claims that printer's
  queued tickets from the same queue the server uses for network printers,
  sends them over WebUSB, Web Serial or Web Bluetooth (or the print dialog, or
  the desktop app), and settles each one as printed, not sent (retried) or
  unknown, so a ticket is never lost and never printed twice by a retry.
  `dashboard/apps/web/src/lib/receipt-print/device-jobs.ts` is the server side;
  only the holding device may settle a job.
- Network: `dashboard/apps/web/src/lib/receipt-print/discover.ts` searches the
  server's local subnets for port 9100 and asks each printer its model.
- Desktop: `clients/desktop/src/main/receipt-printers*.ts` lists the
  computer's printers, prints raw bytes to one (`lp -o raw` on macOS and Linux,
  the spooler's RAW datatype on Windows), prints a page silently through the
  driver, and draws the USB, serial and Bluetooth choosers Electron leaves to
  the app.
- Settings (`dashboard/apps/hospitality/src/screens/printer-form.tsx`,
  `printers-panel.tsx`): add and edit a printer with its connection, paper,
  language, code page and cutter; Test on each row; a banner on the device
  when its printer stops answering, with Reconnect.

## Verified

- Golden bytes for ESC/POS and Star, the page layout at 80 and 58 mm, and
  encoder dispatch: `dashboard/packages/core/test/receipt-print/`.
- Transport fakes for USB, serial and Bluetooth (chunking, BLE fallback to 20
  bytes, timeouts, busy and missing devices), the agent loop, and the
  per-platform reach rules: `dashboard/apps/web/test/hospitality/device-print/`.
- Device job claim and settle rules: `dashboard/apps/web/test/lib/receipt-printer-devices.test.ts`.
- The settings form: `dashboard/apps/web/test/hospitality/screens/printers-panel.test.tsx`.
- Desktop helpers: `clients/desktop/test/main/receipt-printers.test.ts`.

## Not verified

No real printer, Electron window or container was used. Each path below needs
a check on site before it is relied on.

## On-site checklist

For each printer, add it, press Test, then ring up an order and open the
drawer.

1. Network printer (any brand): Search the network finds it; Test prints.
2. USB on Chrome or Edge, Android and macOS: Choose a USB printer, Test.
   On Windows, if the vendor driver is installed, WebUSB cannot open it: use
   the desktop app and pick it from the computer's printers instead.
3. USB on Linux: WebUSB is usually blocked by the `usblp` driver; use the
   desktop app (CUPS queue).
4. Serial or USB-serial: pick the port, try 9600 then 19200 or 115200 baud.
5. Bluetooth classic (most 58 mm handhelds): pair it in the system first, then
   choose it as a serial port (Chrome 117+ desktop, Chrome 138+ Android).
6. Bluetooth LE: Choose a Bluetooth printer, Test, reload the page, print
   again (a reload may ask for one tap to reconnect).
7. iPad or iPhone: a network printer, or the print dialog (AirPrint).
8. Star printer: language Star; a TSP100 to TSP100III prints only as a page,
   through the print dialog or the desktop app.
9. Unplug the printer mid-shift: the banner appears; plug it back, Reconnect,
   and the queued tickets print once.

## Sources

- Niels Leenheer, WebUSBReceiptPrinter, WebSerialReceiptPrinter,
  WebBluetoothReceiptPrinter and ReceiptPrinterEncoder (MIT):
  https://github.com/NielsLeenheer
- Chrome, Serial over Bluetooth: https://developer.chrome.com/blog/serial-over-bluetooth
  and release notes 138: https://developer.chrome.com/release-notes/138
- Electron, Device Access: https://www.electronjs.org/docs/latest/tutorial/devices
- QZ Tray, raw printing: https://qz.io/docs/raw
- Microsoft KB 322091, sending raw data to a printer.
- BLE printer service 18F0: https://gist.github.com/tresf/f5ffb9445072dcd468209596de933202
- Odoo IoT box and ePOS printers (device-held printers fed from a server queue).
