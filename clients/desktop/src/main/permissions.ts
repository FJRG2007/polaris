/**
 * Which browser permissions the Polaris window is given. Pure, for the tests.
 *
 * Deny by default, and only ever for the configured Polaris - never for a page
 * in a frame it embeds, or for anything else that ends up in a window:
 *
 * - `notifications` - the dashboard's own notices (calls, messages, mail).
 * - `clipboard-read`, `clipboard-sanitized-write` - copy and paste buttons.
 * - `media` - the microphone and camera, which a call in Chat cannot work
 *   without; the operating system still asks the person the first time.
 * - `fullscreen` - a video or a call's stage, full screen.
 * - `pointerLock` - a game holding the mouse to look around; Esc gives it back.
 * - `display-capture` - sharing a screen or a window in a call, or recording a
 *   clip of one; what is shared is picked by the person (`screen-share`).
 * - `geolocation` - sharing a location in Chat, asked only when somebody does.
 * - `fileSystem` - writing back to a file opened from this computer in Office;
 *   the person picked or dropped that file, and Chromium keeps its own list of
 *   system folders that stay out of reach.
 * - `usb`, `serial` - a receipt printer for Hospitality, on a device the
 *   person picked in the chooser (receipt-printers-electron.ts).
 * - `loopback-network`, `local-network-access` - a remote desktop opened
 *   "Direct from this computer" connects to the app's own gateway on
 *   127.0.0.1 (remote-desktop-gateway.ts); Chromium's Local Network Access
 *   asks first for a public page reaching loopback.
 */

const GRANTED = new Set([
    "notifications",
    "clipboard-read",
    "clipboard-sanitized-write",
    "media",
    "fullscreen",
    // A game holds the mouse while it is played; Chromium asks for a click first and Esc always frees it.
    "pointerLock",
    "display-capture",
    // Chat's location sharing; Chromium still shows nothing until the page asks.
    "geolocation",
    // Office saving a file on this computer back to itself.
    "fileSystem",
    // Hospitality's receipt printers on USB and serial ports; the person still picks the device.
    "usb",
    "serial",
    // A remote desktop "Direct from this computer": the page reaches the app's gateway on 127.0.0.1.
    "loopback-network",
    "local-network-access"
]);


export function allowPermission(permission: string, requestingUrl: string, serverOrigin: string | null): boolean {
    if (!serverOrigin || !GRANTED.has(permission)) return false;
    try {
        return new URL(requestingUrl).origin === serverOrigin;
    } catch {
        return false;
    }
}
