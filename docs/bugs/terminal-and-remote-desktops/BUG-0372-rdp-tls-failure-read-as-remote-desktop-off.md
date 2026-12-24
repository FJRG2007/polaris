# BUG-0372: A Windows PC that rejected the TLS handshake was reported as having remote desktop off

- Area: Remote desktops
- Status: Fixed, watching
- Reported: 2026-12-10
- Where: `dashboard/apps/web/rdcleanpath.mjs`,
  `dashboard/apps/web/desktop-gateway.mjs`,
  `clients/desktop/src/main/remote-desktop-gateway.ts`,
  `dashboard/apps/remote-desktops/src/screens/engines.ts`

## What happened

Connecting to a Windows PC that Microsoft Remote Desktop opens fine showed
"answered, but remote desktop seems to be turned off on it", with the detail
"received an RDCleanPath error: general error (code 1); TLS alert 40
handshake failure".

## Cause

Two things. The TLS leg of the RDCleanPath module, shared by the server
gateway and the desktop app's own, used one profile, the TLS library's
defaults (TLS 1.2 and up, current ciphers, a post-quantum key share in the
hello), and never tried anything else. A Windows RDP server with older
security settings turns that down. Second, both gateways answered
`tlsAlert: 40` for any handshake error (a reset or a timeout too), so the
number shown was not necessarily what the computer sent, and the screen
worded every such failure as remote desktop being off.

## What has to change

- On a handshake failure (alert 40/70/71, no shared cipher, a hang-up
  mid-handshake) dial once more with a permissive profile: TLS 1.0 and up,
  cipher security level 0, classic key-exchange groups, each option kept only
  if the TLS library (OpenSSL or Electron's BoringSSL) accepts it.
- Report the alert the library gave, none for a timeout.
- A TLS failure is worded as security settings not matching, with what to
  check on that PC; "off" stays for real refusals.

## How to tell it is fixed

A computer that speaks only TLS 1.0 connects (covered by a test). One that
still refuses shows the security-settings sentence. The desktop app's own
gateway carries the fix only from the desktop release that includes it.

## What was changed

See the pull request.
