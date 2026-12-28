/**
 * What a Wi-Fi password has to pass, on the screen as it is typed and on the
 * server before it is saved: the length and identity rules account passwords go
 * through (`passwordWeakness`), on top of what WPA itself takes.
 *
 * Pure. The breach corpus is asked separately (`wifi-breach`, `usePasswordBreached`).
 */

import { MIN_PASSWORD_LENGTH, passwordWeakness } from "@polaris/core";
import { WIFI_PASSWORD } from "./equipment/networks";

export { MIN_PASSWORD_LENGTH };

export type WifiPasswordProblem = "badWifiPassword" | "wifiShort" | "wifiIdentity";

/** `identity` is what the password protects: the network's name and its Wi-Fi name. */
export function wifiPasswordProblem(
    password: string,
    identity: readonly (string | null | undefined)[]
): WifiPasswordProblem | null {
    if (password.length < MIN_PASSWORD_LENGTH) return "wifiShort";
    if (!WIFI_PASSWORD.test(password)) return "badWifiPassword";
    return passwordWeakness(password, identity) === "identity" ? "wifiIdentity" : null;
}
