/** What a Wi-Fi link may be asked for; shared by the server and the share dialog. */

const HOUR_MS = 60 * 60 * 1000;

/** How long a link lives. A closed list: nothing here is open-ended. */
export const WIFI_LINK_TTLS = {
    "1h": HOUR_MS,
    "1d": 24 * HOUR_MS,
    "7d": 7 * 24 * HOUR_MS
} as const;
export type WifiLinkTtl = keyof typeof WIFI_LINK_TTLS;
export const DEFAULT_WIFI_LINK_TTL: WifiLinkTtl = "1d";
