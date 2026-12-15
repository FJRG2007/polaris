"use client";

/**
 * Which relying party this browser's passkey prompts run under on the host it
 * is on.
 *
 * The main host lists the instance's other hosts at `/.well-known/webauthn`, and
 * a browser with Related Origin Requests (Chrome, Edge, Safari) accepts the main
 * host's passkeys on any of them. One without it (Firefox) refuses a prompt for
 * another host outright, so the server must not run one there: this checks the
 * browser and leaves a cookie (`PASSKEY_RP_COOKIE`) that tells the server it may.
 * Without the cookie every ceremony stays on the address it runs on, as before.
 *
 * Checked on every screen that raises a prompt, so a browser that loses the
 * feature, or a host that drops off the list, falls back on the next visit.
 */

import { PASSKEY_RP_COOKIE } from "@polaris/core";

/** Where passkeys stand on this host, for this browser. */
export interface PasskeyHost {
    /** The main host, when the instance shares its passkeys from one. */
    readonly main: string | null;
    /** Prompts here run under the main host, so its passkeys work here. */
    readonly relating: boolean;
    /** Why the main host's passkeys cannot be used on this host, when they
     *  cannot - say so, and offer the main host instead. `browser`: this host is
     *  listed but this browser cannot read the list; `host`: no browser can use
     *  them here (a name the list cannot hold). Null where they work. */
    readonly elsewhere: "browser" | "host" | null;
    /** This page on the main host, for the offer. */
    readonly continueUrl: string | null;
}

/** Whether this browser reports Related Origin Requests. Only a definite yes
 *  counts: a browser that cannot say is treated as one without it, which keeps
 *  its prompts on the address - the behavior that always worked. */
export async function browserRelatesOrigins(): Promise<boolean> {
    const credential = window.PublicKeyCredential as unknown as
        { getClientCapabilities?: () => Promise<Record<string, boolean | undefined>> } | undefined;
    try {
        return (await credential?.getClientCapabilities?.())?.relatedOrigins === true;
    } catch {
        return false;
    }
}

/** Set or clear the cookie the server reads. Not a credential: it only lets the
 *  server pick the main host's relying party where it lists this host anyway. */
function rememberRelating(relating: boolean): void {
    const secure = window.location.protocol === "https:" ? "; Secure" : "";
    document.cookie = relating
        ? `${PASSKEY_RP_COOKIE}=related; Path=/; Max-Age=31536000; SameSite=Lax${secure}`
        : `${PASSKEY_RP_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax${secure}`;
}

let settled: Promise<PasskeyHost> | null = null;

/** Check this browser and host, and leave the cookie to match. Asked once per
 *  page load: every caller on the page shares the answer. */
export function settlePasskeyHost(): Promise<PasskeyHost> {
    settled ??= settle();
    return settled;
}

async function settle(): Promise<PasskeyHost> {
    const [place, capable] = await Promise.all([
        Promise.resolve()
            // Loaded on use: the screens that render this load fast without it.
            .then(() => import("@/app/oauth/passkey-place-actions"))
            .then(({ passkeyPlace }) => passkeyPlace())
            .catch(() => null),
        browserRelatesOrigins()
    ]);
    const main = place?.main ?? null;
    const relating = Boolean(place?.related && capable);
    rememberRelating(relating);
    const onMain = Boolean(place?.onMain);
    return {
        main,
        relating,
        elsewhere: main === null || onMain || relating ? null : place?.related ? "browser" : "host",
        continueUrl: main
            ? `https://${main}${window.location.pathname}${window.location.search}`
            : null
    };
}
