/**
 * Control of a screen shared in a call: the wire between the two browsers and
 * the hand-over of the session code.
 *
 * Somebody watching a share asks; the sharer is asked, behind a warning, and
 * either declines or allows. Allowing opens a remote support session (the
 * Remote desktops app's: same permissions, limits, switch and audit) for the
 * sharer to host, and its code - the four rendezvous digits the server knows
 * and five secret digits only the sharer's browser drew - goes to the person
 * who asked, sealed for them alone: ECDH (P-256) between one-off key pairs the
 * two browsers made for this request, HKDF-SHA-256 bound to the call, both
 * seats and the request, AES-GCM. The secret digits are the session's PAKE
 * password (`@polaris/chat-crypto/support-session`), so the relay that carries
 * the input sees ciphertext only and a relay in the middle gets one guess.
 * The hand-over itself rests on the keys the call server relayed, as a call
 * without a conversation group does (`call-e2ee`).
 *
 * Pure apart from WebCrypto, so the rules are tested without a call.
 */

import { z } from "zod";
import { fromBase64, toBase64 } from "./call-e2ee";
import {
    formatSupportCode,
    parseSupportCode,
    type SupportCode
} from "@polaris/core/support-protocol";

/** Data-message topic the asks and answers travel on. */
export const CONTROL_TOPIC = "polaris.call-control";

/** Participant attribute a sharer's browser sets while its screen can be controlled: "1" or empty. */
export const CONTROL_OFFER = "polaris.control";

/** How long an ask waits for the sharer before it can be asked again. */
export const CONTROL_ASK_MS = 60_000;

const id = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);
const b64 = z
    .string()
    .min(1)
    .max(512)
    .regex(/^[A-Za-z0-9+/=]+$/);

export const controlMessageSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("control-ask"), id, pub: b64 }).strict(),
    z.object({ kind: z.literal("control-deny"), id }).strict(),
    z.object({ kind: z.literal("control-grant"), id, pub: b64, iv: b64, sealed: b64 }).strict(),
    z.object({ kind: z.literal("control-end"), id }).strict()
]);
export type ControlMessage = z.infer<typeof controlMessageSchema>;

/** One message from the call, or null when it is not one. */
export function readControlMessage(raw: unknown): ControlMessage | null {
    const parsed = controlMessageSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
}

/** Whether a seat's attributes say its screen can be controlled now. */
export function offersControl(attributes: Record<string, string> | undefined): boolean {
    return attributes?.[CONTROL_OFFER] === "1";
}

/** A request id: random, unguessable, url-safe. */
export function controlRequestId(): string {
    const bytes = crypto.getRandomValues(new Uint8Array(12));
    return toBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const ECDH = { name: "ECDH", namedCurve: "P-256" } as const;

/** A one-off key pair for one ask, and its public half as base64. */
export async function controlKeyPair(): Promise<{ pair: CryptoKeyPair; pub: string }> {
    const pair = await crypto.subtle.generateKey(ECDH, false, ["deriveBits"]);
    const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
    return { pair, pub: toBase64(raw) };
}

/** What a sealed code is bound to: this call, the sharer, the asker and the ask. */
export interface ControlBinding {
    readonly room: string;
    readonly sharer: string;
    readonly asker: string;
    readonly id: string;
}

function info(binding: ControlBinding): Uint8Array<ArrayBuffer> {
    return new TextEncoder().encode(
        ["polaris/call-control/v1", binding.room, binding.sharer, binding.asker, binding.id].join(
            "\n"
        )
    );
}

async function sealingKey(
    own: CryptoKey,
    peerPub: string,
    binding: ControlBinding
): Promise<CryptoKey> {
    const peer = await crypto.subtle.importKey("raw", fromBase64(peerPub), ECDH, false, []);
    const shared = await crypto.subtle.deriveBits({ name: "ECDH", public: peer }, own, 256);
    const material = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
    return crypto.subtle.deriveKey(
        { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(32), info: info(binding) },
        material,
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"]
    );
}

/** The grant for the asker: the code sealed to their key. Made by the sharer. */
export async function sealControlCode(
    code: SupportCode,
    own: { pair: CryptoKeyPair; pub: string },
    askerPub: string,
    binding: ControlBinding
): Promise<Extract<ControlMessage, { kind: "control-grant" }>> {
    const key = await sealingKey(own.pair.privateKey, askerPub, binding);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const plain = new TextEncoder().encode(formatSupportCode(code));
    const sealed = new Uint8Array(
        await crypto.subtle.encrypt(
            { name: "AES-GCM", iv, additionalData: info(binding) },
            key,
            plain
        )
    );
    return {
        kind: "control-grant",
        id: binding.id,
        pub: own.pub,
        iv: toBase64(iv),
        sealed: toBase64(sealed)
    };
}

/** The code inside a grant, or null when it does not open: another ask, another seat, a changed byte. */
export async function openControlCode(
    grant: Extract<ControlMessage, { kind: "control-grant" }>,
    own: CryptoKeyPair,
    binding: ControlBinding
): Promise<SupportCode | null> {
    if (grant.id !== binding.id) return null;
    try {
        const key = await sealingKey(own.privateKey, grant.pub, binding);
        const plain = await crypto.subtle.decrypt(
            { name: "AES-GCM", iv: fromBase64(grant.iv), additionalData: info(binding) },
            key,
            fromBase64(grant.sealed)
        );
        return parseSupportCode(new TextDecoder().decode(plain));
    } catch {
        return null;
    }
}

/** The key on the controlled computer that ends control, as the desktop app registers it. */
export const STOP_KEYS = "Ctrl+Alt+End";

/** A key press as the controlled computer types it: by its place, so the layout never matters. */
export function controlKey(code: string): string | null {
    return /^[A-Za-z0-9]{1,24}$/.test(code) ? code : null;
}

/** Wheel movement in notches, from a wheel event's pixels or lines; zero when it is too small to count. */
export function wheelNotches(delta: number, mode: number): number {
    const lines = mode === 1 ? delta : mode === 2 ? delta * 3 : delta / 40;
    const notches = Math.trunc(lines / 3);
    return Math.max(
        -20,
        Math.min(20, notches === 0 && Math.abs(lines) >= 1 ? Math.sign(lines) : notches)
    );
}
