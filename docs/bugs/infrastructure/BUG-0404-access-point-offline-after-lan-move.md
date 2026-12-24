# BUG-0404: An adopted access point showed Offline after the LAN moved to a new range

- Area: Router, Access points
- Status: Open
- Reported: 2026-12-16 (owner)
- Where: `dashboard/apps/web/src/lib/router/equipment/inform/`

## Seen

After the network moved to a new address range, the UniFi access point Polaris
had adopted stayed Offline in Access points. The device answered on its new
address and its SSH port was open.

## Cause

An adopted device keeps the inform URL it was given at adoption, which names
the server's old address. When the server moves, the device keeps reporting to
an address nobody answers on, and Polaris never hears from it again.

## Workaround

Access points > Adopt by address with the device's new address: Polaris signs
in over SSH and gives it the current inform URL.

## Fix (to do)

When the server's own address changes, Polaris should find each adopted device
by its hardware address on the current networks, as storage already does for a
NAS, and point it at the new inform URL itself.
