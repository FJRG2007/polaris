# BUG-0192: Hospitality's Devices tab said "Not reached here" for addresses that work

- Area: Hospitality, Devices tab (Addresses)
- Status: Fixed (not yet observed on the venue network after the fix)
- Reported: 2026-12-01 (owner)

## Seen

The Addresses list on the Devices tab showed:

- `https://<domain>/hospitality-link` - no label
- `https://192.168.1.142/hospitality-link` - "Not reached here"
- `https://polaris.local/hospitality-link` - "Not reached here"
- `https://lan-192-168-1-142.<domain>/hospitality-link` - "Works here"

The owner could open the bare IP address.

## Cause

`useAddresses` (`apps/hospitality/src/screens/lan-address.tsx`) proved each LAN
address with the instance challenge (`verifyAlternate`) and labeled anything other
than "same" as "Not reached here". The bare IP and `.local` name are served with
the venue's own certificate. A browser that does not trust that certificate fails
the fetch with the same opaque `TypeError` as an address that is not there, so
"certificate not trusted in this browser" was reported as "unreachable". The LAN
name works because its certificate is public. An address that answered as another
server was also labeled "Not reached".

## Changed

- `apps/hospitality/src/model/lan-address.ts`: `classifyReach` (pure) decides the
  label from the verdicts:
  - `ok`: proved to be this Polaris, or this page is open on it;
  - `other`: something answered, but not this Polaris;
  - `unreachable`: no answer, and a certificate cannot be the reason (a public
    certificate, or another venue-certificate address already proved that this
    browser trusts the venue certificate);
  - `certificate`: no answer, on the venue certificate, and nothing shows this
    browser trusts it. It is labeled "Trust the certificate to check" and links to
    the venue certificate, never "Not reached".
- `moveTarget`: the automatic move to the LAN prefers a proven address on a public
  certificate, then a proven venue-certificate one.
- The internet address gets a label too ("Works here" on the address the page is
  open on, otherwise checked like the others).
- The dashboard's own move to the local address (#1233, `lib/local-address.ts`)
  already proves only addresses on a public certificate and only moves to a
  proven one; nothing changed there.

## Verified

- `test/hospitality/model/lan-address.test.ts`: the reported case (IP and `.local`
  silent, LAN name proven -> `certificate`, `certificate`, `ok`), public-certificate
  silence -> `unreachable`, trust shown by another venue address or by the page's
  own origin, a runtime-reported certificate failure, another server answering,
  pending checks, and the move preference.
- Hospitality and dashboard typecheck.

## Not verified

- On the venue network in a real browser (no headless browser run against the
  owner's network from here). A browser cannot tell an untrusted certificate apart
  from a missing address, so a venue-certificate address that is truly down on a
  device that does not trust the certificate also reads "Trust the certificate to
  check". That is the honest limit of what the page can know.

## If it happens again

Which browser and device, whether the venue certificate is installed on it, and
whether opening the address directly shows a certificate warning.
