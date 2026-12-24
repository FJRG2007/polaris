# Matter could not see devices on a VLAN Polaris had a leg on

## Seen

Adding a Wi-Fi Matter lamp on an isolated network answered "No commissionable
device was discovered", with the pairing window open and the same network reached
by every IPv4 integration.

## Cause

The legs were created with `disable_ipv6 = 1`. Matter is IPv6 only on the wire
(mDNS over `ff02::fb`, UDP 5540 over link-local), so the bridge had no interface
on those networks to discover or control anything with. It was off because the
legs' input policy was written for IPv4 alone, and IPv6 without its twin would
have opened the server to every device there.

## Guard

A leg takes a link-local address only after the `ip6tables` policy is in place,
and `legs.rs` tests assert the rules and the settings. A readdress flushes IPv4
only: a plain flush removes the link-local address and nothing makes another.
