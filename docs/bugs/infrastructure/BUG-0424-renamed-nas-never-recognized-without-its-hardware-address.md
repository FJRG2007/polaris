# BUG-0424: A NAS that renamed itself overnight was refused until a person confirmed it

- Area: Storage (followed NAS), network
- Status: Fixed, watching
- Reported: 2026-12-18

## Seen

A UniFi UNAS connection at a LAN address stopped signing in after the NAS put its
factory name back. The log repeated, for hours, that Polaris could not tell
whether the device at the address was the one the connection remembers, "nothing
hard to compare", and did not sign in. The host's neighbor table did list the
NAS's hardware address, and nothing said the table could not be read. Pressing
"This is my device" on the uploads screen fixed it.

## Cause

The connection had remembered the device by its SMB server GUID and its name,
and never by its hardware address. A UNAS spells its name into its GUID, so
a rename changes both, and neither survives one; only the hardware address does.

`rememberAfterSuccess` (`dashboard/apps/web/src/lib/storage-whereabouts/follow.ts`)
skipped any identity that was already confirmable and seen in the last six hours.
A GUID counted as confirmable, so a connection with a GUID and no hardware
address was treated as complete and the address was never asked for, however many
sign-ins worked. The next rename then left nothing to compare, the verdict was
"unknown", and an unknown verdict is refused. The stored `seenAt` was hours before
the person pressed the button because no sign-in succeeded after the rename: a
refused connection writes nothing.

## Changed

- An identity remembered without a hardware address is not finished: the next
  successful sign-in reads the host's table and stores it, even when the identity
  is recent. When the table cannot be read, it is tried again after ten minutes,
  not on every sign-in.
- A device that only renamed itself (same hardware address) was already
  recognized by it; the stored name and GUID follow on the next sign-in.
- The security rule is unchanged: a different hardware address is still refused.

## Guarded by

`dashboard/apps/web/test/storage/storage-follows-device.test.ts`, the block
"a remembered device with no hardware address learns it": the address is stored
on a recent identity, a rename afterwards is confirmed and remembered, a rename
with a different hardware address is still refused, an unreadable table is not
asked on every sign-in, and an identity whose GUID is only its name gets the
address.
