# Router app: captive portal (RouterOS)

A network of a MikroTik router can ask guests to register or enter a code before it
gives them the internet. Off by default, per network, set in the network dialog.

## The approach, and why

RouterOS Hotspot on the network's VLAN interface, with its login page served by Polaris and
its users created by Polaris over REST. The router keeps doing what only it can do at line
rate and without Polaris being up: intercept an unauthenticated client, hold it in the walled
garden, open the internet on login, count time and data per user, and drop the session at its
limit. Polaris adds the page, the vouchers and the registrations. RADIUS was rejected: it needs
a shared secret between the router and Polaris and a UDP listener on the Polaris host (a new
port, a new process and a value that cannot travel through `.env`), and it would still need the
same login page. A pure firewall/address-list redirect was rejected: it has no data limit and no
session accounting, so Polaris would have to rebuild what Hotspot does. Hotspot needs nothing
new on an existing install: the page is a path on port 80 that the edge already listens on,
and the files and records are written by the same apply flow as the rest of the network.

## Flow

1. A device joins the Wi-Fi and gets an address from the network's DHCP server.
2. Its first HTTP request is intercepted by the Hotspot, which serves `login.html` from
   `polaris-portal-<network id>/`. That file only redirects to
   `http://<Polaris address on the network>/guest-portal?r=<router>&n=<network>&mac=..&dst=..`.
   The walled garden lets exactly that address (TCP 80) through before login.
3. The edge route `polaris-guest-portal.yml` (priority 100, entrypoint `web`, private source
   addresses only, written by `writeDynamicFile`) carries the path to `/api/router/portal`.
4. The guest enters a code or registers. Input is validated by one schema
   (`lib/router/portal/schema.ts`) after one normalizer, and rate limited per address (8 codes
   or 6 registrations per 10 minutes) and per network (120 and 300).
5. Polaris creates the Hotspot user on the router (a code is the user name with an empty
   password; a registration gets `g-<id>` and a random password) with `limit-uptime` and
   `limit-bytes-total`, and answers `303` to `http://<router address>/login?username=..&password=..`.
   The router logs the browser in and redirects to where it was going.

## Polaris accounts

"Sign in with Polaris" is on the page in every mode, code-only included; where it cannot be
offered (no public domain, or a device the router does not report) the page says so. "Who can
get in" is per network and governs the registration form: with "Only accounts of this Polaris"
it is gone, and codes staff issued still work.

Polaris has no open registration (accounts are made by the first-run setup, an invite, or single
sign-on where its provider may create them), so the portal offers none: a visitor with no account
is told to ask whoever runs the network. An account access is a guest
record with `userId`.

A password or second factor never crosses the guest network unencrypted. The HTTP page holds no
account field and its handler rejects account posts. The flow:

1. The HTTP page asks the router which device is at the requesting address
   (`/ip/hotspot/host`) and links to `https://<public domain>/api/router/portal/account` with a
   signed 10 minute ticket naming the network and that device. The walled garden accepts that
   one host on TCP 443 (`dst-host`, comment `polaris:hs:<id>:signin`); the record is written by
   the apply flow and, when missing or stale, when the link is made.
2. The HTTPS page takes email, password and second factor, and links to Polaris's own sign-in
   screen (passkeys and every other way in) which comes back to it. A visitor already signed in
   to Polaris in that browser types nothing: one button connects the device (and accepts the
   terms of use). It is a button so that a link somebody else made for their own device cannot
   spend a session by being opened. The captive-portal sheet of a phone usually has no cookies,
   so it shows the form there.
3. It moves the browser back to the HTTP portal with a signed grant: 2 minutes, one use, and
   only for the device the router reports at the address presenting it.

The public domain is the first one the dashboard answers on, served by the edge's dashboard
router (priority 50) with its certificate. With none, no account sign-in is offered: an
accounts-only network says so on the page and in the network dialog, and codes keep working.

Why not point that domain at Polaris's address on the guest network with a router DNS record:
RouterOS static DNS applies to every client of the router, not one network, so the other
networks would reach the dashboard through the guest VLAN and lose it (that address answers
only the portal). So guests reach the domain the way the internet does. This needs the domain
to open from the guest network: a proxied or tunneled domain does; a plain port forward needs
the router's hairpin NAT, which Polaris does not configure.

A device that signed in is let in again with no page: the latest record for its MAC on the
network must be an account's, with the MAC reported by the router at sign-in (records from
before this have none), not ended and not expired, the terms unchanged, the account still
allowed to sign in, and the router must list that MAC at the address the request came from.
Anyone admitted on the device after it (guest, code or another account) ends the earlier
account access for good. "Log out" on the router's status page leads back to the portal, which
lets a remembered device in again; ending the access from Guests is what stops it.

The router holds only users in use. Vouchers and guests live in Polaris
(`RouterPortalVoucher`, `RouterPortalGuest`).

## What Polaris writes on the router

| Menu                           | Record                                                                                                                               | Key               |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ | ----------------- |
| `/ip/hotspot/profile`          | `polaris-<id>`: `hotspot-address` the router's address, `html-directory`, `login-by=http-pap`, no RADIUS                             | `polaris:hs:<id>` |
| `/ip/hotspot`                  | `polaris-<id>` on the VLAN interface, `address-pool=none` (the network's DHCP stays)                                                 | `polaris:hs:<id>` |
| `/ip/hotspot/walled-garden/ip` | accept `dst-address=<Polaris address>`, TCP 80, for that server                                                                      | `polaris:hs:<id>` |
| `/file`                        | `polaris-portal-<id>/{login,rlogin,redirect,logout,alogin,status,error}.html`, under `flash/` where the router keeps its files there | by name prefix    |
| `/ip/hotspot/user`             | one per code in use or registered guest, comment `polaris-portal:v:<id>` or `:g:<id>`                                                | by comment        |

Records go through the normal apply flow (undo job first, canceled only once the router
answers). The pages are written before it, since they are harmless until a Hotspot names them,
and pages of a removed portal are deleted only after the change is confirmed. The pages'
directory (`polaris-portal-<id>/`) is created first, since RouterOS refuses a file whose
directory does not exist; a router that already has it refuses the second attempt harmlessly.
Hotspot menus are read only when a network has a portal, so a router without one is never asked.

A write RouterOS or the controller refuses is logged server-side with the method, the path and
the device's own reason, so "the device refused the request" on screen is not the last anyone
sees of it. Passwords, passphrases, scripts and file contents never reach that log; a voucher's
code, stored as the Hotspot user's name, is hidden the same way.

## Devices per code

A code takes a number of devices, 1 unless said otherwise (codes made before this are 1). The
router enforces it: RouterOS `shared-users`, "the number of devices that can be logged in with
the same user name at the same time", set on a user profile `polaris-d<N>` that Polaris adds
when the first such code is entered. It limits devices online together, not how many different
devices use the code over its life. The code's time and data limits are the user's, so they are
spent by all its devices together. The portal runs on RouterOS only; other equipment has none.

## Staff

Networks > a network with a portal > Guests. The Codes tab is a table read a page at a time
from the server: search (code, assigned name or contact, note), filter by status (not started,
unused, in use, used up, expired, revoked), sort by column. "Issue codes" opens the form (count,
time online, data, devices, days valid, start, assigned to, contact, note). Chosen rows (500 at
most) can be revoked, deleted, extended, noted, assigned, printed, exported as CSV or copied.
The other tabs show who is online, with a disconnect that also revokes the code or registration
that let the device in, and the registered guests.

Time and data used are the router's counters for the code's user, kept on the record when the
table is read and by the sweep, so they outlive the user. A limit seen reached marks the code
used up. A user made again (extended code, reset router) gets only what is left.

## Data minimization

A registered guest's name, contact and device address are kept for the network's retention
period (default 30 days, 1 to 365) and then deleted. The terms are stored as a short hash.
Staff can delete a guest at any time. Vouchers carry no personal data and are deleted a
retention period after they expire or are revoked. The sweep (ends expired users on the router,
deletes what retention says to) runs when the portal is visited and when staff open the screen,
at most once in five minutes.

## Limits and what is not covered

- RouterOS 7.9 or later (creating a file over REST). Older versions refuse the apply, and the
  router is left as it was.
- The Hotspot login is plain HTTP on the guest network, as the platform's own captive portals
  are. A code and the random per-guest router password cross the guest LAN in clear; a Polaris
  password or second factor does not.
- The account flow has not been exercised on a real router.
- A voucher's time limit is online time (`limit-uptime`), not a countdown from first use;
  its validity (`expiresAt`) is the window in which it can be entered and used.
- HTTPS-only first requests and captive-portal detection by phones depend on the Hotspot's
  own interception; devices that skip it (private DNS, a VPN) reach the page by opening any
  http site.
- UniFi guest portal, a custom logo and per-network branding are not built.
