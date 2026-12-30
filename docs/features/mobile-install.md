# Installing the mobile apps

Polaris for Android and iPhone install without an app store. Both ask for the address you open Polaris at.

## Android

### APK from GitHub

1. On the phone, open the newest `android-v*` release on [GitHub Releases](https://github.com/FJRG2007/polaris/releases?q=android-v&expanded=true) and download `polaris-android.apk`. Account > Downloads in your Polaris offers the same file.
2. Open it. Android asks once to allow **Install unknown apps** for the browser or file manager you used.
3. Type your Polaris address.

Updates: the app checks for newer releases, downloads them and verifies them against the release's `SHA256SUMS`. Allow Polaris to install apps when it asks, and on Android 12 and later it installs them when you leave the app. Older versions ask with one tap. Without that permission it offers the download instead.

Limits: Play Protect may warn on the first install.

### Obtainium

[Obtainium](https://github.com/ImranR98/Obtainium) installs apps straight from their GitHub releases.

1. Add the app with the address `https://github.com/FJRG2007/polaris`.
2. This repository publishes several products, so set the release title filter to `Polaris for Android`.

Obtainium tracks GitHub release files in general; these steps have not been tested with Polaris. The APK also updates itself, so you do not need both.

## iPhone

The iPhone app is an unsigned file, `polaris-ios.ipa`, on the `ios-v*` releases in [GitHub Releases](https://github.com/FJRG2007/polaris/releases?q=ios-v&expanded=true). iOS only runs signed apps, so a tool signs it with your Apple ID as it installs it. Account > Downloads in your Polaris has an **Add to SideStore** or **Add to AltStore** button, which adds your server's app source so new versions show up in that app. To update by hand instead, download the newer file and install it the same way.

### Web app

In Safari on the iPhone, open your Polaris, tap **Share**, then **Add to Home Screen**, turn on **Open as Web App** if shown, and tap **Add** ([Apple's guide](https://support.apple.com/guide/iphone/open-as-web-app-iphea86e5236/ios)). Nothing to sign or renew. Notifications need iOS 16.4 or later ([WebKit](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/)). Unlike the app, each icon opens one Polaris and it does not set up WireGuard.

### SideStore (recommended)

[SideStore](https://sidestore.io) signs with a free Apple ID.

- Setting it up needs a computer ([SideStore's setup guide](https://docs.sidestore.io/docs/installation/prerequisites)). The pairing file can expire, for example after an iOS update; replacing it needs the computer again.
- After that it renews the 7-day signature on the phone, over Wi-Fi. It needs the pairing file made during setup and its loopback VPN app running.

### AltStore

[AltStore](https://altstore.io) (classic) signs with a free Apple ID.

- AltServer has to run on a computer on the same network to renew the app every 7 days.
- AltStore PAL, the marketplace, installs only notarized apps, so it cannot install this file.

### Limits with a free Apple ID

These apply to both:

- The signature expires after 7 days unless it is renewed.
- At most 3 sideloaded apps active at once.
- At most 10 app IDs every 7 days.
- No push notifications: calls ring only while Polaris is open.
- No Network Extension: the Polaris VPN does not run on the iPhone.

### Paid Apple Developer Program

With a membership (99 USD a year) your Polaris signs the app and installs it from Safari. No computer and no App Store.

Once, an administrator:

1. In App Store Connect, under **Users and Access > Integrations**, creates a team key with the **Admin** role and downloads the `.p8` file.
2. Adds it in **Management > iPhone install** with its Key ID and Issuer ID.

Each person, on the iPhone, in Safari:

1. Opens **Account > Downloads**, picks **iOS**, then **Paid Apple account**.
2. Downloads the enrollment profile, then installs it in **Settings > Profile Downloaded**.
3. Taps **Install the app** once it is ready.

Polaris must be open at an HTTPS address with a trusted certificate. The app offers the update when a newer version is published or its signature is about to expire.

Limits:

- Apple registers at most 100 iPhones and 100 iPads per membership year; removing one does not free its place. One person can enroll 5 devices.
- On a new Apple account a device can take up to 72 hours to be registered.
- Ad hoc signatures last up to a year.
- Calls with the app closed also need an Apple push key in **Admin > Integrations > Apple push**, with the app identifier shown in Management > iPhone install. Push on a re-signed copy has not been tested.
- The published app has no VPN tunnel of its own yet. **Connect** hands the configuration to the WireGuard app.

### Alternative marketplaces (EU)

iOS 17.4 and later allows other app marketplaces in the EU. Polaris is not offered in any of them.
