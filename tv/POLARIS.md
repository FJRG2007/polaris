# Polaris TV

This folder is Polaris TV: the Android TV launcher `app.polaris.tv`, its add-ons, themes, tools and
device lists. They work on their own, with no Polaris instance.

It runs on Android TV and Google TV only. Samsung, LG, Roku, Vizio and VIDAA sets run other systems
that cannot take it.

## What Polaris adds

- **An optional Polaris account.** Launcher settings has a Polaris row. Nothing goes on the network until
  somebody connects an instance there, so `INTERNET` is declared but unused on a TV with no account. It stays
  off by default.
- **Connecting.** `PolarisActivity` opens a device grant at `/api/tv/authorize`, shows a code and a QR, and
  stores a key of kind `tv` sealed under the Android Keystore. That key has no scopes: it reads the owner's
  name and notification counts at `/api/tv/state`, and works their house through `/api/tv/house`.
- **One account per profile.** In Manage profiles each profile uses its own account, the TV's account or none
  (`TvAccounts`); unset, an adult uses the TV's and a kids profile none. Every account link is its own key, so
  removing one leaves the others. Home, the house and Show on TV follow the profile watching. Updates and the
  catalog use the TV's account, or any connected one. What an account asks from Account > TV (update, ad
  blocking, theme) reaches the TV while a profile using it is watching.
- **Local fallback.** `PolarisFailover` is the Java copy of `dashboard/packages/core/src/instance-fallback.ts`.
  An alternate address sees the key only after signing a fresh nonce with the instance's Ed25519 key, which
  `PolarisEd25519` verifies because the platform only has it from API 33. A change to that protocol changes
  both files.
- **Local certificate.** A Polaris's local https addresses (polaris.local, its LAN IP) carry a certificate from
  the instance's own local CA. When `/api/instance`, read over an https usual address, publishes
  `localCaSha256`, `PolarisLocalCa` (the copy of `clients/desktop/src/main/local-ca-pin.ts`) accepts on those other
  https hosts only - never the usual one - a chain whose leaf names the host and is not a CA, with every
  certificate in date and each signed by the next up to a certificate with that SHA-256. Everything else keeps
  the system's trust. With a pin the plain-http alternates are dropped, so the key never crosses the network
  unencrypted; a record with no pin (an older Polaris, or an http usual address) keeps them. A TV paired before
  its Polaris published the pin asks the usual address again once and keeps the new record only for the same
  instance and key.
- **Block ads and trackers.** A Launcher settings row on Android 9+ that points Private DNS at a filtering
  resolver: the Polaris Network filter's hostname from `/api/tv/network-filter` when it publishes one, or any
  hostname typed there. `PrivateDns` saves the TV's own setting first, keeps the new one only when Android
  validates it and a name resolves through it within 30 s, and puts the old one back otherwise, on Off, and
  when Home finds names no longer resolving. It needs `WRITE_SECURE_SETTINGS`, which the desktop installer
  grants only when its "block ads and trackers" box is ticked; the installer's backup keeps the DNS from before.
- **The house.** `HouseActivity` shows the account's Places devices and routines from `/api/tv/house` and
  works them with the remote, through the same Places tools and permission checks as everything else. It
  locks but never unlocks or opens a door. The top bar's House pill and Quick settings offer it only while
  there is something to show, and never to a kids profile.
- **Show on TV.** `ShowInbox` holds one request open at `/api/tv/inbox`, whatever is in front and with the screen
  off: one listener per process, kept up by whatever already runs this launcher (Home, `GuardRevival`,
  `HomeKeyService`, `InputKeyService`), with no service of its own. Failures back off from 15 s to 5 min, cut short
  when the screen comes on. What arrives wakes the screen, ends a screensaver and opens by itself where Android
  allows it (before Android 10, Home in front, this launcher as the TV's Home, or one of its accessibility helpers
  bound); anywhere else it is a full-screen notification, which most TVs do not draw. A TV that suspends its
  processor in standby hears nothing until it wakes. What the linked
  account sends (a file, their screen) opens in `ShowActivity`, a WebView of `/tv-show` on the same instance. The
  page holds a two-minute, single-use ticket from the address fragment, exchanged for a cookie that reads that one
  show; the TV's key never reaches it. Back ends the show. Launchers before versionCode 23 are not offered.
- **LAN address.** The `/api/tv/state` poll carries `lan`, the TV's own private IPv4 addresses (up to four, no
  VPN or tunnel; `LanAddresses`), so Places can tell which television it is when the TV calls in from the router's
  public address.
- **Now playing.** With notification access (the one `GuardRevival` holds), `NowPlayingRun` reads the TV's media
  sessions and tells `/api/tv/playing` what plays, on change only; while something does, one request is held open
  for play, pause, seek and stop. Places shows it on that TV's panel to whoever may operate the TV, matched by the
  TV's LAN address. No notification is read. Settings > Now playing switches it off.
- **Updates.** A Launcher settings row shows the installed version and the newest on the instance
  (`/api/tv/update`), with Update now. The TV also updates itself (`AutoUpdate`): it checks every 4 hours (Home's minute tick and a
  `JobScheduler` job), and on Android 12+ installs while idle (screen off, screensaver, or Home untouched for
  10 minutes, never while sound plays). Where Android would ask, or an automatic install failed in the last day,
  Home shows an "Install update" button instead. An "Update" on
  `/account/tv` reaches the TV as `updateRequest` on its next `/api/tv/state` poll, which carries the TV's
  `versionName`/`versionCode`, and runs the same flow. `SelfUpdate` downloads the APK from the instance
  (resumed with `Range`, waiting out `Retry-After`), checks its SHA-256 and version code, never installs an
  equal or older build, installs through `PackageInstaller`, and reports each step to `/api/tv/update/report`.
  On Android 12+ the install asks nobody when the app updates itself; otherwise the TV shows the system
  confirm and Polaris says "Confirm on the TV". The desktop installer stays the way to install a TV whose
  launcher is too old for this.
