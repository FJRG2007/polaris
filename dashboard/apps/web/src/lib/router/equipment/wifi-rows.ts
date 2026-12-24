/**
 * The Wi-Fi page's rows: every network of a plan that has Wi-Fi, narrowed by a
 * typed search and the page's cuts. Pure, so the page and its test share it.
 */

import {
    NETWORK_ROLES,
    WIFI_BANDS,
    WIFI_SECURITY,
    type NetworkPlan,
    type NetworkRole,
    type RouterNetwork,
    type WifiBand,
    type WifiSecurity
} from "./networks";

export interface WifiNetwork extends RouterNetwork {
    wifi: NonNullable<RouterNetwork["wifi"]>;
}

export interface WifiFilter {
    security: "all" | WifiSecurity;
    band: "all" | WifiBand;
    role: "all" | NetworkRole;
    visibility: "all" | "hidden" | "visible";
}

export const NO_WIFI_FILTER: WifiFilter = {
    security: "all",
    band: "all",
    role: "all",
    visibility: "all"
};

export const WIFI_FILTER_VALUES = {
    security: WIFI_SECURITY,
    band: WIFI_BANDS,
    role: NETWORK_ROLES
};

/** No band chosen is the router's usual 2.4 and 5 GHz. */
export const effectiveBands = (bands: readonly WifiBand[]): readonly WifiBand[] =>
    bands.length === 0 ? ["2g", "5g"] : bands;

export function wifiRows(
    plan: Pick<NetworkPlan, "networks">,
    query: string,
    filter: WifiFilter
): WifiNetwork[] {
    const needle = query.trim().toLowerCase();
    return plan.networks.filter((one): one is WifiNetwork => {
        const wifi = one.wifi;
        if (!wifi) return false;
        if (
            needle &&
            !wifi.ssid.toLowerCase().includes(needle) &&
            !one.name.toLowerCase().includes(needle)
        )
            return false;
        if (filter.security !== "all" && wifi.security !== filter.security) return false;
        if (filter.band !== "all" && !effectiveBands(wifi.bands).includes(filter.band))
            return false;
        if (filter.role !== "all" && one.role !== filter.role) return false;
        if (filter.visibility === "hidden" && !wifi.hidden) return false;
        if (filter.visibility === "visible" && wifi.hidden) return false;
        return true;
    });
}
