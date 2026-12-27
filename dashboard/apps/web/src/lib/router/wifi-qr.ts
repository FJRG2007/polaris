/**
 * The text a phone camera reads to join a Wi-Fi network: `WIFI:T:WPA;S:<ssid>;P:<password>;H:<true|false>;;`.
 *
 * Pure, so the screen that draws the QR and the public page share one encoder.
 */

/** What a QR needs to know about a network. */
export interface WifiQrInput {
    readonly ssid: string;
    readonly password: string;
    readonly hidden: boolean;
    /** No password at all. */
    readonly open?: boolean;
}

/**
 * Backslash goes first on purpose: escaping it after the others would double the
 * backslashes just added.
 */
function escapeField(value: string): string {
    return value.replace(/[\\;,:"]/g, (char) => `\\${char}`);
}

/**
 * One field value. A value made only of hex digits would be read as raw hex
 * bytes by Android and iOS, so it travels quoted, as the format asks.
 */
export function wifiQrField(value: string): string {
    const escaped = escapeField(value);
    return /^[0-9a-fA-F]+$/.test(value) ? `"${escaped}"` : escaped;
}

/** WPA covers WPA2 and WPA2/WPA3 networks; cameras join a WPA3-only one with it too. */
export function wifiQrPayload(network: WifiQrInput): string {
    if (network.open)
        return `WIFI:T:nopass;S:${wifiQrField(network.ssid)};H:${network.hidden ? "true" : "false"};;`;
    return `WIFI:T:WPA;S:${wifiQrField(network.ssid)};P:${wifiQrField(network.password)};H:${network.hidden ? "true" : "false"};;`;
}
