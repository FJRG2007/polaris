"use client";

/**
 * Answer a step-up passkey challenge in the browser: raise the device's prompt
 * for the credentials the server offered and hand back the assertion for the
 * action that checks it. Null when the prompt was canceled or timed out, which
 * is a choice rather than a failure.
 */

import type { PasskeyAssertion } from "@polaris/core";
import type { PasskeyRequestOptions } from "@polaris/auth";

export async function assertWithPasskey(
    options: PasskeyRequestOptions
): Promise<PasskeyAssertion | null> {
    // Loaded on use: the sign-in module brings the auth client with it, which
    // every confirmation dialog would otherwise load before anybody asked.
    const { assertionJson, requestOptions } = await import("@/lib/passkey-sign-in");
    try {
        const credential = await navigator.credentials.get({
            publicKey: requestOptions(options, [])
        });
        if (!credential || !("rawId" in credential)) return null;
        // The server validates the shape again; this is the same JSON the
        // sign-in ceremony posts.
        return assertionJson(credential as PublicKeyCredential) as unknown as PasskeyAssertion;
    } catch {
        return null;
    }
}

/** Whether this browser can answer a passkey prompt at all. */
export function passkeysSupported(): boolean {
    return (
        typeof window !== "undefined" && window.isSecureContext && "PublicKeyCredential" in window
    );
}
