/**
 * The system's own settings pages the launcher finds ("bluetooth", "display"),
 * each opened by the address the system publishes for it. A fixed list: nothing
 * typed ever becomes part of an address. The addresses are the ones Switchblade
 * (MIT, github.com/anomalyco/switchblade) opens. Linux has no one address that
 * every desktop answers, so it lists none.
 */

export interface SettingsPage {
    readonly id: string;
    readonly label: string;
    readonly uri: string;
    /** Other words it is found by. */
    readonly aliases: readonly string[];
}

/** Name, the other words for it, the Windows page and the macOS pane (empty when that system has none). */
const PAGES: readonly (readonly [string, readonly string[], string, string])[] = [
    ["Display", ["screen", "monitor", "resolution"], "display", "com.apple.Displays-Settings.extension"],
    ["Sound", ["audio", "volume", "speaker", "microphone"], "sound", "com.apple.Sound-Settings.extension"],
    ["Bluetooth", ["devices", "headphones"], "bluetooth", "com.apple.BluetoothSettings"],
    ["Wi-Fi", ["wifi", "wireless", "internet"], "network-wifi", "com.apple.wifi-settings-extension"],
    ["Network", ["ethernet", "internet"], "network", "com.apple.Network-Settings.extension"],
    ["VPN", [], "network-vpn", ""],
    ["Notifications", ["alerts"], "notifications", "com.apple.Notifications-Settings.extension"],
    ["Keyboard", ["typing", "shortcuts"], "keyboard", "com.apple.Keyboard-Settings.extension"],
    ["Mouse", ["pointer"], "mousetouchpad", "com.apple.Mouse-Settings.extension"],
    ["Trackpad", ["touchpad"], "devices-touchpad", "com.apple.Trackpad-Settings.extension"],
    ["Printers", ["scanner"], "printers", "com.apple.Print-Scan-Settings.extension"],
    ["Power and battery", ["sleep", "energy"], "powersleep", "com.apple.Battery-Settings.extension"],
    ["Storage", ["disk", "space"], "storagesense", "com.apple.settings.Storage"],
    ["Installed apps", ["uninstall", "programs"], "appsfeatures", ""],
    ["Default apps", ["browser"], "defaultapps", ""],
    ["Startup apps", ["login items", "autostart"], "startupapps", "com.apple.LoginItems-Settings.extension"],
    ["Date and time", ["clock", "timezone"], "dateandtime", "com.apple.Date-Time-Settings.extension"],
    ["Language and region", ["locale"], "regionlanguage", ""],
    ["Appearance", ["theme", "dark mode", "colors"], "colors", "com.apple.Appearance-Settings.extension"],
    ["Wallpaper", ["background"], "personalization-background", "com.apple.Wallpaper-Settings.extension"],
    ["Privacy and security", ["permissions"], "privacy", "com.apple.preference.security"],
    ["Software update", ["windows update", "upgrade"], "windowsupdate", "com.apple.Software-Update-Settings.extension"],
    ["About this computer", ["version", "system information"], "about", ""]
];

export function settingsPages(platform: NodeJS.Platform): SettingsPage[] {
    const at = platform === "win32" ? 2 : platform === "darwin" ? 3 : null;
    if (at === null) return [];
    const scheme = platform === "win32" ? "ms-settings:" : "x-apple.systempreferences:";
    return PAGES.filter((page) => page[at]).map((page) => ({ id: page[at], label: `${page[0]} settings`, aliases: page[1], uri: `${scheme}${page[at]}` }));
}
