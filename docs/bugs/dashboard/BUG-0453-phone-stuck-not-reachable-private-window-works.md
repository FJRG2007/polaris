# BUG-0453: The phone kept saying Polaris was not reachable while a private window got in

- Area: Connection
- Status: Open, hardened
- Reported: 2026-12-25 (owner)
- Where: `dashboard/apps/web/public/offline.html`,
  `dashboard/apps/web/public/sw.js`,
  `dashboard/apps/web/src/lib/reachability.ts`,
  `dashboard/apps/web/src/components/connection-banner.tsx`

## Seen

- On an iPhone, Polaris said it was not reachable again and again. Reloading
  did not help. A private window got in, and the usual tab came back too,
  maybe by chance.
- The server was healthy: the containers were up, and the connectivity
  monitor recorded no outage in 24 h. The host had restarted at 04:30 UTC, and
  the home line moved to the second line from 10:21:57 to 10:27:48 UTC.

## What the edge log shows

The phone's requests in Traefik's access log for 2026-12-25, in UTC:

- From 02:21 to 11:45:40, nothing from the phone reached the edge. That
  includes the offline page's own probes (one every 3 s while it is shown) and
  any reload. Whatever failed in that window failed before Traefik.
- At 11:45:40, one request over mobile data was answered.
- At 11:46:32 the signed-in tab loaded normally over the home line. Its worker
  installed again at 11:46:33 (the build with BUG-0452 in it). Until then the
  phone had been running the worker and offline page from before BUG-0452.
- At 11:46:40 the private window made its first request and landed on sign-in.
  The usual tab had loaded 8 s before it.
- No 403, 429 or 5xx was sent to the phone in 36 h, and the edge guard blocked
  nothing from it.

## Cause

- Not confirmed: why the phone could not reach the edge before 11:45. Neither
  the relay nor the phone's own path can be seen from here. One candidate fits
  "a private window gets in": the relay keeps an open connection through an
  outage of up to 15 min (`Limits` in `crates/polaris-tunnel/src/engine.rs`).
  Safari would keep sending the tab's requests over that connection, while a
  private window opens new ones. This was not observed.
- Confirmed in the code: the client either held its own warning longer than
  the outage lasted or raised it with no outage at all:
  - The offline page's probe could reach Polaris while the reload it then
    started was answered by the worker with the offline page again. Nothing
    ended that loop. The only difference a private window has is that it runs
    no worker.
  - The banner said "Can't reach Polaris" after a single unanswered probe. On
    a phone, that happens every time the tab comes back from the background:
    the browser has cut its streams, and the radio is still waking up.
  - Once Polaris answered again, the banner stayed until the next probe in the
    backoff, up to 30 s later, even while the page was loading data.
  - A page restored from Safari's back-forward cache did not ask again.
  - An offline page changed on its own never reached a device that already
    had the old one. The page is cached when the worker installs, and a worker
    installs again only when `sw.js` changes.

## Changed

- The offline page notes when Polaris answered its probe. If the reload that
  follows is drawn as the offline page again within 30 s, the page lets the
  worker go and loads from the network directly, the way a private window
  does. This happens at most once every 10 minutes. The app registers the
  worker again on its next load, and the offline copies of pages are kept.
- The banner waits for the same check as the move to the local network (2
  unanswered probes) before saying Polaris cannot be reached. An update rolling
  over is still announced at once.
- Any answer the app gets while Polaris counts as unreachable starts a probe
  at once, at most once a second. The probe still decides, because a captive
  portal answers too.
- A stream cut or a failed request while the page is in the background is not
  treated as silence. A restore from the back-forward cache asks again.
- The worker's offline cache is named after the offline page's contents, and a
  test holds the two together. Every change to the page now installs again on
  every device.

## Verified

Tests run the real `offline.html` and `sw.js`. They cover one failed
navigation followed by success, a worker that keeps answering offline after
Polaris answered, a gateway answering for a server that is down, and the
banner and probe rules above. Not run on a real iPhone or through the relay.

## If it happens again

Note the time to the minute, whether the page was the offline page ("Polaris
is not reachable") or the banner, whether the phone was on Wi-Fi or mobile
data, and whether Safari's own error page appeared after a reload. Then check
the edge log for the phone's requests in that minute. If there are none, the
failure is on the path to the edge (phone, carrier, relay), not in Polaris.
