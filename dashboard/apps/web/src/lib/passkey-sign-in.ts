"use client";

/**
 * Signing in with a passkey for the account typed on the sign-in screen.
 *
 * better-auth's `signIn.passkey()` asks for options with no account in them, so
 * the browser opens a discoverable-credential prompt and the person picks the
 * account again. A browser with its own account chooser (Chrome) makes that
 * look like one step; Windows Hello inside the desktop app does not, and asks
 * which passkey to use. With the typed account's credentials in
 * `allowCredentials`, every platform goes straight to that account.
 *
 * Only the prompt is narrowed: the challenge and its cookie still come from
 * better-auth's own `generate-authenticate-options`, and the answer is checked
 * by its own `verify-authentication`, exactly as `signIn.passkey()` does.
 */

import * as localPasskeys from "@/lib/local-passkeys";
import { authClient } from "@/lib/auth-client";
import { fromBase64Url, toBase64Url } from "@/lib/vault/passkey-client";

/** A credential the typed account holds, as the server stores it. */
export interface PasskeyDescriptor {
    /** base64url, as WebAuthn reported it at registration. */
    readonly id: string;
    readonly transports: readonly string[];
}

/** The options better-auth hands out, in WebAuthn's JSON form. */
export interface RequestOptionsJson {
    readonly challenge: string;
    readonly rpId?: string;
    readonly timeout?: number;
    readonly userVerification?: UserVerificationRequirement;
    readonly allowCredentials?: readonly { id: string; transports?: string[] }[];
    readonly extensions?: AuthenticationExtensionsClientInputs;
}

/** A passkey sign-in's outcome. A successful one names the credential and,
 *  only when extensions were asked for, carries the browser's extension
 *  results - which stay in this tab and are never part of what is posted. */
export type PasskeySignInResult =
    | {
          error: null;
          credentialId?: string;
          extensionResults?: AuthenticationExtensionsClientOutputs;
      }
    | {
          error: {
              code?: string;
              /** The browser's own reason (a DOMException name). */ reason?: string;
          };
      };

/**
 * A credential's stored transports, plus `hybrid`. Transports are hints, and a
 * browser only offers another device's passkey (a phone, by QR code) for a
 * credential whose hints allow it: a passkey first used as this computer's own
 * would otherwise never be offered from the phone it is synced to.
 */
export function withHybrid(transports: readonly string[]): AuthenticatorTransport[] {
    const list = [...transports] as AuthenticatorTransport[];
    return list.includes("hybrid") ? list : [...list, "hybrid"];
}

/** The browser's options for these JSON options, limited to `allow` when given. */
export function requestOptions(
    json: RequestOptionsJson,
    allow: readonly PasskeyDescriptor[],
    extra?: AuthenticationExtensionsClientInputs
): PublicKeyCredentialRequestOptions {
    const credentials = allow.length > 0 ? allow : (json.allowCredentials ?? []);
    const extensions = extra ? { ...json.extensions, ...extra } : json.extensions;
    return {
        challenge: fromBase64Url(json.challenge) as BufferSource,
        ...(json.rpId ? { rpId: json.rpId } : {}),
        ...(json.timeout ? { timeout: json.timeout } : {}),
        ...(json.userVerification ? { userVerification: json.userVerification } : {}),
        ...(extensions ? { extensions } : {}),
        allowCredentials: credentials.map((credential) => ({
            type: "public-key" as const,
            id: fromBase64Url(credential.id) as BufferSource,
            ...(credential.transports?.length
                ? { transports: withHybrid(credential.transports) }
                : {})
        }))
    };
}

/** An assertion in the JSON shape `verify-authentication` reads. */
export function assertionJson(credential: PublicKeyCredential): Record<string, unknown> {
    const response = credential.response as AuthenticatorAssertionResponse;
    const bytes = (buffer: ArrayBuffer) => toBase64Url(new Uint8Array(buffer));
    return {
        id: credential.id,
        rawId: bytes(credential.rawId),
        type: credential.type,
        authenticatorAttachment: credential.authenticatorAttachment ?? undefined,
        response: {
            clientDataJSON: bytes(response.clientDataJSON),
            authenticatorData: bytes(response.authenticatorData),
            signature: bytes(response.signature),
            ...(response.userHandle ? { userHandle: bytes(response.userHandle) } : {})
        }
    };
}

/**
 * Run the ceremony for these credentials. A canceled prompt answers with an
 * error like any other failure, so the form is left as it was.
 */
export async function signInWithPasskeys(
    allow: readonly PasskeyDescriptor[],
    /** Extra client extensions (the chat key's PRF, behind the internal flag). */
    extensions?: AuthenticationExtensionsClientInputs
): Promise<PasskeySignInResult> {
    const options = await authClient.$fetch<RequestOptionsJson>(
        "/passkey/generate-authenticate-options",
        { method: "GET", throw: false }
    );
    if (!options.data) return { error: { code: "OPTIONS_FAILED" } };
    let credential: Credential | null;
    try {
        credential = await navigator.credentials.get({
            publicKey: requestOptions(options.data, allow, extensions)
        });
    } catch (caught) {
        const reason = caught instanceof Error ? caught.name : undefined;
        return { error: { code: "AUTH_CANCELLED", ...(reason ? { reason } : {}) } };
    }
    if (!credential || !("rawId" in credential)) return { error: { code: "AUTH_CANCELLED" } };
    const key = credential as PublicKeyCredential;
    const verified = (await authClient.$fetch("/passkey/verify-authentication", {
        method: "POST",
        body: { response: assertionJson(key) },
        throw: false
    })) as { error?: { code?: string } | null };
    if (verified.error) {
        // Removed from the account: this browser must stop offering it on its own.
        if (verified.error.code === "PASSKEY_NOT_FOUND")
            localPasskeys.forgetLocalPasskeys([key.id]);
        return { error: { code: verified.error.code } };
    }
    localPasskeys.rememberLocalPasskey(key);
    localPasskeys.resumeAutomaticPasskey();
    authClient.$store.notify("$sessionSignal");
    return extensions
        ? { error: null, credentialId: key.id, extensionResults: key.getClientExtensionResults() }
        : { error: null };
}
