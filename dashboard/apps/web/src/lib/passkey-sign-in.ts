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
 *
 * On a host the main host lists for its passkeys, the prompt runs under the
 * main host (`lib/passkey-relying-party`). A passkey made on this address before
 * that still answers only to this address, so when the account's credentials
 * here are all of that kind - or a prompt with no account named comes back
 * empty and this address holds some - the ceremony is run again on the address
 * itself (`PASSKEY_RP_HEADER`), and an existing sign-in keeps working.
 */

import { passkeyRelyingPartyId, PASSKEY_RP_COOKIE, PASSKEY_RP_HEADER } from "@polaris/core";

import * as localPasskeys from "@/lib/local-passkeys";
import { authClient } from "@/lib/auth-client";
import { fromBase64Url, toBase64Url } from "@/lib/vault/passkey-client";

/** A credential the typed account holds, as the server stores it. */
export interface PasskeyDescriptor {
    /** base64url, as WebAuthn reported it at registration. */
    readonly id: string;
    readonly transports: readonly string[];
    /** The relying party it answers to, when the server said. */
    readonly rpId?: string;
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
 * Which ceremony to run for these credentials: under the relying party the
 * server picked (the main host's on a related host), limited to the ones that
 * answer to it, or - when every one of them was made on this very address -
 * kept on the address. Exported for the test.
 */
export function ceremonyFor(
    allow: readonly PasskeyDescriptor[],
    hostname: string
): { allow: readonly PasskeyDescriptor[]; stayHere: boolean } {
    const own = passkeyRelyingPartyId(hostname);
    const elsewhere = allow.filter((credential) => !credential.rpId || credential.rpId !== own);
    if (elsewhere.length > 0 || allow.length === 0) return { allow: elsewhere, stayHere: false };
    return { allow, stayHere: true };
}

/** Whether this browser runs passkey prompts here under the main host. */
function relatingHere(): boolean {
    if (typeof document === "undefined") return false;
    return document.cookie
        .split(";")
        .some((pair) => pair.trim() === `${PASSKEY_RP_COOKIE}=related`);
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
    const plan = ceremonyFor(allow, globalThis.location?.hostname ?? "");
    const result = await runCeremony(plan.allow, plan.stayHere, extensions);
    if (
        result.error?.code !== "AUTH_CANCELLED" ||
        allow.length > 0 ||
        plan.stayHere ||
        !relatingHere()
    )
        return result;
    // Nobody named, and the main host's prompt found nothing: a passkey made on
    // this address before is the one left to try, when there is one.
    const { passkeysOnlyHere } = await import("@/app/oauth/login/actions");
    if (!(await passkeysOnlyHere().catch(() => false))) return result;
    return runCeremony([], true, extensions);
}

async function runCeremony(
    allow: readonly PasskeyDescriptor[],
    stayHere: boolean,
    extensions?: AuthenticationExtensionsClientInputs
): Promise<PasskeySignInResult> {
    const headers = stayHere ? { [PASSKEY_RP_HEADER]: "own" } : undefined;
    const options = await authClient.$fetch<RequestOptionsJson>(
        "/passkey/generate-authenticate-options",
        { method: "GET", throw: false, headers }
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
        throw: false,
        headers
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
