# BUG-0374: A remote desktop handshake that stalled was reported as the computer being off

- Area: Remote desktops
- Status: Fixed, watching
- Reported: 2026-12-10
- Where: `dashboard/apps/web/rdcleanpath.mjs`,
  `dashboard/apps/web/desktop-gateway.mjs`,
  `clients/desktop/src/main/remote-desktop-gateway.ts`,
  `dashboard/apps/remote-desktops/src/screens/engines.ts`

## What happened

After BUG-0372, the same Windows PC showed "is off or cannot be reached.
Check it is switched on and on the office network", with the detail
"received an RDCleanPath error: general error (code 1)" - no TLS alert. The
gateway had reached the PC: the dial succeeded.

## Cause

BUG-0372 stopped inventing alert 40 for every handshake failure and sends only
the alert the TLS library reported. A failure with no alert (the TLS
handshake timing out, no X.224 answer, an answer that is not RDP) then left
the error PDU with nothing but the general error code, and the screen reads
an RDCleanPath error with no WSA code, no alert and no 403 as unreachable.

The handshake also never looked at the computer's X.224 confirm. A PC whose
remote desktop security layer is set to RDP answers with a negotiation
failure or picks standard RDP security, which IronRDP does not speak; the
gateway started TLS anyway, and a TLS hello sent to it can only hang until the
timeout - the same silent failure.

## Fix

- `negotiationOf` reads the confirm (MS-RDPBCGR 2.2.1.2). A negotiation
  failure or a protocol without TLS throws `SecurityLayerError` before any TLS
  is tried, and is not retried.
- `handshakeStatus` gives every handshake failure without an alert an HTTP
  status in the error PDU: 501 for the security layer, 504 for the rest. Both
  gateways send it.
- The screen maps 501 to "only accepts the older RDP security layer... set it
  to Negotiate or SSL" and 504 to "answered, but stopped responding before the
  connection was secured", in en-US and es-ES. Neither offers the desktop app
  as a way round, since the server reached the computer.

## Regression tests

`dashboard/apps/web/test/remote-desktops/rdp-tls-interop.test.ts`: confirm
parsing, a computer that refuses TLS is stopped with 501 after one dial and no
hello, every alert-less failure carries a status, and the screen's mapping of
501 and 504.
