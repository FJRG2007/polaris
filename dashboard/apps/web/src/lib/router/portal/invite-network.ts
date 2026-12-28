/**
 * Whether people can be invited to a network now, and what their card would hold.
 *
 * Server-only.
 */

import { portalTarget } from "./service";
import { signInHost } from "./sign-in-host";
import type { WifiShareCredentials } from "@/lib/router/wifi-share";
import { storedPasswords } from "@/lib/router/equipment/network-service";

export type InviteBlock = "noPortal" | "noSignIn" | "noWifi" | "noPassword";

export type InviteNetwork =
    | { readonly blocked: InviteBlock }
    | { readonly blocked: null; readonly credentials: WifiShareCredentials };

export async function inviteNetwork(routerId: string, networkId: string): Promise<InviteNetwork> {
    const target = await portalTarget(routerId, networkId);
    if (!target) return { blocked: "noPortal" };
    const wifi = target.network.wifi;
    if (!wifi) return { blocked: "noWifi" };
    // Invited people identify with their account, which takes a public address.
    if (!(await signInHost())) return { blocked: "noSignIn" };
    const open = wifi.security === "open";
    const password = open ? "" : (await storedPasswords(routerId))[networkId];
    if (password === undefined) return { blocked: "noPassword" };
    return {
        blocked: null,
        credentials: { ssid: wifi.ssid, password, hidden: wifi.hidden, security: wifi.security }
    };
}
