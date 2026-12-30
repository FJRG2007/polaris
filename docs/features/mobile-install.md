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

With a membership (99 USD a year) you sign the file yourself, directly or through SideStore or AltStore with that account. The signature lasts a year, the push and VPN entitlements are available, and there is no App Store review.

- Calls with the app closed also need an Apple push key in **Admin > Integrations > Apple push**. Push on a re-signed copy of this file has not been tested.
- The published app has no VPN tunnel of its own yet. **Connect** hands the configuration to the WireGuard app.

### Alternative marketplaces (EU)

iOS 17.4 and later allows other app marketplaces in the EU. Polaris is not offered in any of them.
