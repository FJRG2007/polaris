"use client";

/**
 * Browser auth client for sign-in/out, second-factor management, passkeys, and
 * sign-in by emailed link. The plugins are registered here rather than driven
 * through server actions: they own the TOTP secret, the challenge cookie, the
 * link token and the WebAuthn ceremony, so letting them talk to their own
 * endpoints keeps that material out of Polaris code entirely. Passkeys in
 * particular cannot work any other way - the credential never leaves the browser.
 */

import { createAuthClient } from "better-auth/react";
import { captchaProof } from "@/lib/captcha/client";
import { authPath, CAPTCHA_HEADER, GUARDED_AUTH_PATHS } from "@/lib/captcha/shared";
import { currentAccount } from "@/lib/account-marker";
import { leaveAccount } from "@/lib/account-switch";
import { passkeyClient } from "@better-auth/passkey/client";
import { signOutDeviceAccount } from "@/lib/device-account-requests";
import { magicLinkClient, twoFactorClient } from "better-auth/client/plugins";

export const authClient = createAuthClient({
    plugins: [twoFactorClient(), magicLinkClient(), passkeyClient()],
    fetchOptions: {
        // Every guarded endpoint gets a fresh sign-in check, here rather than at
        // each call site, so a new one cannot forget it. The server is the control.
        onRequest: async (context) => {
            const path = authPath(String(context.url));
            if (!GUARDED_AUTH_PATHS.has(path)) return context;
            const body = typeof context.body === "string" ? safeJson(context.body) : context.body;
            const identifier =
                body && typeof body === "object" ? (body as { email?: unknown }).email : undefined;
            const proof = await captchaProof(
                typeof identifier === "string" ? identifier : undefined
            );
            if (proof) context.headers.set(CAPTCHA_HEADER, proof);
            return context;
        }
    }
});

function safeJson(value: string): unknown {
    try {
        return JSON.parse(value);
    } catch {
        return null;
    }
}

export const { signIn, signUp, useSession } = authClient;

/**
 * Sign the account this browser is acting as out, and forget what was kept for it.
 *
 * Only that account: a browser can hold several, and the others stay signed in -
 * the next one takes over, and the sign-in screen this lands on sends it straight
 * on to its own home. Ending every account at once is the switcher's separate
 * "sign out of all".
 *
 * Screens paint from a snapshot of their last read before the request leaves, and
 * those snapshots outlive a sign-out, so `leaveAccount` drops them along with the
 * rest of the account's traces and reloads the page - here rather than at each
 * place that signs out, so a new one cannot forget, and in a `finally`, because a
 * sign-out that failed on the wire has still ended this session's claim on what
 * is in the tab. A sign-out the server refused has not: the session is still
 * live, so the tab stays where it is and the refusal is handed back to be shown.
 */
export async function signOut(): Promise<string | null> {
    let refused: string | undefined;
    try {
        // The chat MLS device leaves the conversations' groups while the session can still say so.
        const account = currentAccount();
        if (account)
            await import("@/lib/chat/e2ee/mls-browser")
                .then((mls) => mls.retireBrowserDevice(account))
                .catch(() => undefined);
        refused = (await signOutDeviceAccount()).error;
    } finally {
        if (!refused) await leaveAccount("/oauth/login", "this");
    }
    return refused ?? null;
}
