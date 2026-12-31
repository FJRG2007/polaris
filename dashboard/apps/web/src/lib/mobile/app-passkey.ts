/**
 * The passkey ceremony the iPhone app hands to this Polaris in the system
 * sign-in sheet, when its signature cannot run it in the app itself (a free
 * Apple ID signs no associated domain; `mobile/ios/Polaris/AppPasskey.swift`).
 *
 * The app sends the WebAuthn options in the URL's fragment, which no server
 * receives, and gets the authenticator's answer back in a `polaris-passkey:`
 * URL only it listens to. The answer is worth nothing without the challenge
 * cookie the app's own web view holds, and no session is made here.
 *
 * Pure: no React and no server, so it can be asserted in a test.
 */

import { z } from "zod";

/** Where the answer goes. Fixed here, never taken from the request. */
export const APP_PASSKEY_CALLBACK = "polaris-passkey://done";

const MAX_FRAGMENT = 64 * 1024;

const bytes = z.string().min(1).max(2048).regex(/^[A-Za-z0-9_-]+$/);
const listed = z
    .array(z.object({ type: z.literal("public-key"), id: bytes, transports: z.array(z.string().max(32)).max(8).optional() }))
    .max(64)
    .optional();
const verification = z.enum(["required", "preferred", "discouraged"]).optional();

const getOptions = z.object({
    challenge: bytes,
    rpId: z.string().max(253).optional(),
    timeout: z.number().optional(),
    userVerification: verification,
    allowCredentials: listed
});

const createOptions = z.object({
    challenge: bytes,
    rp: z.object({ id: z.string().max(253).optional(), name: z.string().max(256) }),
    user: z.object({ id: bytes, name: z.string().max(256), displayName: z.string().max(256) }),
    pubKeyCredParams: z.array(z.object({ type: z.literal("public-key"), alg: z.number().int() })).max(16),
    timeout: z.number().optional(),
    attestation: z.enum(["none", "indirect", "direct", "enterprise"]).optional(),
    excludeCredentials: listed,
    authenticatorSelection: z
        .object({
            authenticatorAttachment: z.enum(["platform", "cross-platform"]).optional(),
            residentKey: verification,
            requireResidentKey: z.boolean().optional(),
            userVerification: verification
        })
        .optional()
});

const why = z.enum(["free", "domain"]);

const requestSchema = z.discriminatedUnion("type", [
    z.object({ type: z.literal("get"), why, publicKey: getOptions }),
    z.object({ type: z.literal("create"), why, publicKey: createOptions })
]);

export type AppPasskeyRequest = z.infer<typeof requestSchema>;

export function fromBase64Url(value: string): Uint8Array {
    const raw = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
    return Uint8Array.from(raw, (char) => char.charCodeAt(0));
}

export function toBase64Url(value: ArrayBuffer | Uint8Array): string {
    const view = value instanceof Uint8Array ? value : new Uint8Array(value);
    let raw = "";
    for (const byte of view) raw += String.fromCharCode(byte);
    return btoa(raw).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The request in a `#...` fragment, or null when it is not one. */
export function readAppPasskeyRequest(fragment: string): AppPasskeyRequest | null {
    const text = fragment.replace(/^#/, "");
    if (!text || text.length > MAX_FRAGMENT) return null;
    try {
        const json: unknown = JSON.parse(new TextDecoder().decode(fromBase64Url(text)));
        const parsed = requestSchema.safeParse(json);
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

const descriptors = (list: { id: string; transports?: string[] }[] | undefined) =>
    list?.map((item) => ({
        type: "public-key" as const,
        id: fromBase64Url(item.id) as BufferSource,
        ...(item.transports ? { transports: item.transports as AuthenticatorTransport[] } : {})
    }));

/** Run the ceremony and answer with the authenticator's response as JSON. */
export async function runAppPasskey(request: AppPasskeyRequest): Promise<object> {
    let made: Credential | null;
    if (request.type === "get") {
        const options = request.publicKey;
        made = await navigator.credentials.get({
            publicKey: {
                ...options,
                challenge: fromBase64Url(options.challenge) as BufferSource,
                allowCredentials: descriptors(options.allowCredentials)
            }
        });
    } else {
        const options = request.publicKey;
        made = await navigator.credentials.create({
            publicKey: {
                ...options,
                challenge: fromBase64Url(options.challenge) as BufferSource,
                user: { ...options.user, id: fromBase64Url(options.user.id) as BufferSource },
                excludeCredentials: descriptors(options.excludeCredentials)
            }
        });
    }
    if (!made) throw new DOMException("No credential", "NotAllowedError");
    return credentialJson(made as PublicKeyCredential);
}

export function credentialJson(credential: PublicKeyCredential): object {
    const response: Record<string, string> = {};
    const source = credential.response as unknown as Record<string, ArrayBuffer | null | undefined>;
    for (const key of ["clientDataJSON", "authenticatorData", "signature", "userHandle", "attestationObject"]) {
        const value = source[key];
        if (value) response[key] = toBase64Url(value);
    }
    return {
        id: credential.id,
        rawId: toBase64Url(credential.rawId),
        type: credential.type,
        authenticatorAttachment: credential.authenticatorAttachment ?? undefined,
        response
    };
}

/** The address that hands an answer back to the app. */
export function appPasskeyReturn(answer: { ok: true; credential: object } | { ok: false; name: string }): string {
    return `${APP_PASSKEY_CALLBACK}#${toBase64Url(new TextEncoder().encode(JSON.stringify(answer)))}`;
}
