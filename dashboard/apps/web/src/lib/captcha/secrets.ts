/**
 * The secrets the sign-in check keeps: the proof-of-work signing secret Polaris
 * generates itself, and a third-party provider's secret an administrator typed.
 * Both are sealed under the instance master key in the Setting table, the way
 * every other credential here is stored - no `.env` key, no migration.
 *
 * The proof-of-work secret rotates weekly. The one it replaced keeps verifying
 * until the next rotation, so a challenge handed out a moment before a rotation
 * still passes. Two servers rotating at once settle on one through a
 * compare-and-swap; the loser reads the winner's.
 */

import { z } from "zod";
import { loadEnv } from "@polaris/config";
import { randomBytes, createHmac } from "node:crypto";
import { getSetting, swapSetting } from "@/lib/setting-store";
import { CredentialDecryptError, decryptSecret, encryptSecret } from "@polaris/storage";

const POW_SECRET_KEY = "captcha.pow.secrets";
const ROTATE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;
const CACHE_MS = 60_000;

const sealedSchema = z.object({ c: z.string(), n: z.string(), k: z.string() });
type Sealed = z.infer<typeof sealedSchema>;

export function seal(value: string): Sealed {
    const blob = encryptSecret(value, loadEnv().POLARIS_MASTER_KEY);
    return { c: blob.ciphertext.toString("base64"), n: blob.nonce.toString("base64"), k: blob.keyId };
}

/** The sealed value, or null when it does not open (master key replaced). */
export function unseal(value: unknown): string | null {
    const parsed = sealedSchema.safeParse(value);
    if (!parsed.success) return null;
    try {
        return decryptSecret(
            { ciphertext: Buffer.from(parsed.data.c, "base64"), nonce: Buffer.from(parsed.data.n, "base64"), keyId: parsed.data.k },
            loadEnv().POLARIS_MASTER_KEY
        );
    } catch (caught) {
        if (caught instanceof CredentialDecryptError) return null;
        throw caught;
    }
}

export interface PowSecret {
    /** Signs the challenge. */
    readonly signature: string;
    /** Signs the derived key, so verifying does not re-run the work. */
    readonly key: string;
}

const storedSecrets = z.object({
    current: sealedSchema,
    previous: sealedSchema.nullable(),
    rotatedAt: z.number()
});

function expand(raw: string): PowSecret {
    return {
        signature: createHmac("sha256", raw).update("challenge").digest("base64url"),
        key: createHmac("sha256", raw).update("derived-key").digest("base64url")
    };
}

let cached: { at: number; value: { current: PowSecret; previous: PowSecret | null } } | null = null;

/** Forget the cached secrets (tests, and after a rotation elsewhere). */
export function forgetPowSecrets(): void {
    cached = null;
}

/** The current and previous proof-of-work secrets, created or rotated as needed. */
export async function powSecrets(now: number = Date.now()): Promise<{ current: PowSecret; previous: PowSecret | null }> {
    if (cached && now - cached.at < CACHE_MS) return cached.value;
    for (let attempt = 0; attempt < 3; attempt++) {
        const stored = await getSetting(POW_SECRET_KEY);
        const parsed = stored ? storedSecrets.safeParse(safeJson(stored)) : null;
        const current = parsed?.success ? unseal(parsed.data.current) : null;
        if (parsed?.success && current && now - parsed.data.rotatedAt < ROTATE_AFTER_MS) {
            const previous = parsed.data.previous ? unseal(parsed.data.previous) : null;
            const value = { current: expand(current), previous: previous ? expand(previous) : null };
            cached = { at: now, value };
            return value;
        }
        // Missing, unreadable, or due: write a new one, keeping the old one as previous.
        const next = JSON.stringify({
            current: seal(randomBytes(32).toString("base64url")),
            previous: parsed?.success && current ? parsed.data.current : null,
            rotatedAt: now
        });
        await swapSetting(POW_SECRET_KEY, stored, next);
    }
    throw new Error("Could not settle the sign-in check secret");
}

function safeJson(value: string): unknown {
    try {
        return JSON.parse(value);
    } catch {
        return null;
    }
}
