# The launcher

[Back to the README](../README.md#the-launcher)

A small native home screen for Android TV: **about 572 KB**, plain Java, built for TVs with 1 GB of RAM.
No blur, no video, no network permission, no background services. This page has the details the
README leaves out: settings, languages, remote keys and building it yourself. Every key a theme can
set is in [`themes/README.md`](../themes/README.md#keys), and the opt-in switches with their
screenshots are in [`docs/switches.md`](switches.md).

## Which TVs

The **TV** needs Android 8.0 (API 26) or newer: `minSdk` is a compile-time floor in
[`launcher/app/build.gradle`](../launcher/app/build.gradle), and the install script asks the TV for
`ro.build.version.sdk` before it builds, so an older set is told both numbers instead of failing at
`pm install` (see [Troubleshooting](TROUBLESHOOTING.md) for what is left on such a set).

## Build it yourself

It needs JDK 17 and Android SDK platform 34. On macOS: `brew install openjdk@17 android-commandlinetools`
and `sdkmanager "platforms;android-34" "build-tools;34.0.0"`. On Linux the install script finds
`~/Android/Sdk` and the `java` on your PATH.

## Configure

[`config.xml`](../launcher/app/src/main/res/values/config.xml) sets:

- the dock order, hidden apps and the Live TV package;
- columns (tiles shrink from 5 up) and rows under the dock;
- an optional VPN app for the network pill;
- `reduced_motion`, for TVs whose GPU cannot keep up.

Themes set the same keys plus a background color and a wallpaper.

## Launcher settings and the default home

Click **Settings** for Launcher settings (`launcher_settings_button`, on by default since 3.6; a theme
that sets it to `false` gets the TV's own settings there instead). Hold OK on it for its menu:

- **Launcher settings**, when a click opens the TV's settings instead.
- **Native settings**, where the TV ships a settings app of its own beside Android's - Xiaomi China,
  TCL/FFALCON and Fire OS are in `settings_fallback_components` - because that app holds pages
  Android's has no row for, such as Xiaomi's Account & Security with the ADB switch.
- **Module cards**, with `module_cards`.
- **Edit dock**, with `dock_row`.
- **Reorder apps**: OK picks an app up, the arrows move it, Back places it, and Back again finishes.
  With `tile_menu` (on by default since 3.3), holding OK on a tile offers **Move**, which picks that app up straight away.
- **Restart…** while `HomeKeyService` runs, which opens the system power menu (a launcher may not
  restart the TV itself).

The launcher's own page has its groups on the left and the rows of the one in focus on the right. Right goes
into a group and Left comes back to it.

**Home screen**, with a small Home at the top that changes as you pick:

- **Apps per row** 4, 5, 6 or 7; **Rows below dock** 0 to 3, how many rows of tiles stay visible under the
  dock band; **Dock band opacity** 100%, 70%, 50% or 30%. The last two only do anything while the dock is
  its own row (`dock_row`, on by default).
- **Clock**: **System** follows the TV's 12- or 24-hour setting; **12-hour** or **24-hour** sets the launcher's
  clocks (Home and the clock screensaver) to that, whatever the TV uses (`clock_format` in a theme).
- **Reorder apps**, only with `launcher_settings_button`, the same as the menu's.
- **Open on start**, only with `open_on_start_choice`: Off, or an app that opens instead of Home the first
  time Home comes up after the TV starts. Once per boot, so Home and Back still reach the launcher.

**Appearance**:

- **Wallpaper**: one image from the theme's collection (or its `wallpaper.jpg`), one of your own, **None**, or
  **Theme default**. A pick holds that image and stops the rotation until you choose Theme default, press
  Follow theme, or push the theme again. **Add an image from this TV** shows on a TV with a file or photo app;
  your images stay when the theme changes. **Remove one of your images** deletes one, and
  whatever showed it goes back to the theme.
- **Seasonal look**, on by default: Home dresses up by itself on the dates your Polaris uses - pumpkins and bats
  from 7 October to 2 November, snow and snowmen from 15 November to 9 January, and lanterns for the lunar new
  year. A theme with its own festival keeps it, and a Polaris with seasons turned off keeps the TV plain too.
- **Weather outside**, on by default: the weather at the home set in your Polaris, under the date on Home and on
  the screensaver. It needs a linked Polaris whose home has a location in Places.
- **Themes & add-ons**: the catalog, to apply or install from the TV.
- **Animations** on or off, and **Advanced effects** (tile lift, icon zoom and smooth ambient-color
  transitions; they may use more memory) once animations are on.
- **Follow theme (reset on-TV choices)**, which clears the choices a theme has a say in. Pushing or resetting a
  theme clears them too.

**Screensaver**:

- **Starts after**: how long Home waits without a key before the clock comes up, or Never
  (`home_idle_clock_minutes` in a theme).
- **Background**: the same image as Home, a soft glow, black, or one image of the theme's or your own.
- **See it now** opens it, and **Use it outside Home too** opens the TV's own screensaver settings, where it is
  called Clock.

**Account and profiles**:

- **Polaris account**: link this TV to your Polaris, or see the one it is linked to. Until it is linked,
  Home also shows a **Link to Polaris** pill that opens the same page.
- **Profiles**: who uses this TV, each with a name, a color and a PIN if they want one, and kids profiles.
- **Language**: the launcher's own language, or **Same as the TV**. It outlives a theme change; a theme's
  `locale` applies only while nothing was picked here.

**System**:

- **Updates**: the version installed and, linked to a Polaris, the newest one and the way to install it.
- **Now playing**, on a linked TV: shows what is playing in your Polaris and controls it from there. The first press
  asks for notification access.
- **Block ads and trackers**: this TV's private DNS, on or off.
- **TV system settings**, the TV's own settings app, and **Choose default home**, Android's home picker.

**Change the default home:** Launcher settings and the optional Default-home tile
(`show_home_settings_shortcut`) open Android's home picker. Choose the original launcher to stop using
Polaris TV as Home, or Polaris TV to return. The original launcher must be enabled; if the install
script disabled it, run the [restore script](../README.md#restoring-your-tv) first. Some TVs provide no
home picker.

## Languages

English, German, Danish, Spanish, Latin American Spanish, Catalan, French, Russian, Serbian (Latin), Polish, Czech, Italian, Portuguese,
Turkish, Arabic, Hebrew, Simplified Chinese, Traditional Chinese (Taiwan), Thai, Finnish, Vietnamese,
Bangla, Indonesian, Norwegian Bokmål, Swedish, Dutch, Uzbek (Latin), Ukrainian, Korean,
Japanese, Greek, Hungarian, Slovak and Asturian. The launcher follows the TV's language. Android 13+ can set it for the launcher
alone: `tools/tv.py 'cmd locale set-app-locales app.polaris.tv --locales ca'`.

Hebrew mirrors the layout:

- menu buttons on the left, date and clock on the right with the greeting above;
- dock and app rows starting on the right, with matching remote navigation;
- the input selector's icons and labels on the right;
- dates with the month prefix ב (for example, 19 באוקטובר).

| ![Hebrew Home: the buttons on the left, the greeting, clock and date on the right](hebrew-home.png) | ![Dock and grid: both rows start on the right](hebrew-apps.png) |
|---|---|
| ![The Inputs menu: source names and icons on the right, what is not connected on the left](hebrew-inputs.png) | ![The Clock screensaver, the date under the time, right of center](hebrew-screensaver.png) |

The Clock screensaver right-aligns its date and time. Russian covers every screen, including race
weekends, festival greetings and the Shamsi date. Other languages keep their original layouts.

## Module cards

Any TV app can declare its own tile (label, caption, glow). The launcher asks you once per app, keeps it
hidden by default, and remembers the answer for that app's signing key and card name. Hold OK on Settings
and choose Module cards to change your mind. How to make one: [`docs/modules.md`](modules.md); the
contract: [`docs/specs/card.md`](specs/card.md). Ready-made ones are in [`addons/`](../addons/).

## Clock screensaver

Pick "Clock" in the TV's screensaver settings, or over ADB:

```bash
tools/tv.py 'settings put secure screensaver_components app.polaris.tv/.ClockDream; settings put secure screensaver_enabled 1'
```

## Remote keys

- An optional accessibility service keeps the remote's **Input** button working on Google TV
  (`INPUT_KEY_SERVICE=1` at install).
- It can bring back other buttons only the stock launcher answered, such as the **YouTube** button
  (`app_keys` and `input_key_keycodes`, in config.xml or a theme; `HOME_KEY_SERVICE=1` reads `app_keys` too).
- A `hold:` prefix on an `app_keys` entry gives that button a second app: a normal press opens the
  unprefixed app, holding for half a second opens the hold one (by keycode or `hold:scan:...`). An entry can
  name an activity (`package/.Activity`), such as an add-on's quick bar, instead of the app's launcher entry.
  A `front:` prefix sets what a tap opens while that button's own app is already in front (`HomeKeyService`
  only).
- In place of an app, an `app_keys` entry can name an action: `back`, `home`, `recents`, `mute`, `sleep`
  (standby, Android 9 and later), `screensaver`, `settings`, `wifi`, `library` (Home with the App library
  open, for a remote's Apps button; needs `app_library`) or `ignore` (the button does nothing), so a spare
  color button can mute the TV or, held, put it in standby.
- `HOME_KEY_SERVICE=1` also fixes sticks whose Home key sends ALL_APPS, and opens Settings from the remote's
  **gear** button, even one Android does not map (scancodes or keycodes in config.xml).
- With `settings_key_panel` the gear opens a [small quick settings panel](quick-settings-panel.jpg)
  over Home or any app: TV settings, Display, Network, Apps and Launcher settings.

The full `app_keys` format is in the [`themes/README.md` keys table](../themes/README.md#keys).

## Navigation and artwork

Up and Down move one row. The top buttons never fall through to tiles, and Down from them returns to the
dock tile you came from. The last focused app is remembered, and installing or removing an app refreshes
the tiles while Home is open. App banners load at xhdpi or better, so low-density TV UIs do not downsample
them before the focus zoom.
