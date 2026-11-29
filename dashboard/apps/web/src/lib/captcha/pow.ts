/**
 * The default check: a proof of work in the ALTCHA v2 format (altcha-lib), signed
 * with a secret this instance generates and keeps itself. Nothing leaves the
 * machine, nothing tracks the visitor, and it works on a LAN with no internet.
 *
 * Deterministic mode: the server picks the counter, so the client cannot pick an
 * easy one, and the derived key is signed too, so verifying costs one HMAC
 * instead of re-running the work. Each challenge is single-use (its signature is
 * claimed in the rate-limit table until it expires) and lives five minutes.
 *
 * Difficulty is a level from 0 to MAX_LEVEL, signed into the challenge's data, so
 * a challenge solved while the address was in good standing cannot be spent
 * after it started failing passwords.
 */

import { prisma } from "@polaris/db";
import { powSecrets } from "./secrets";
import { createHash } from "node:crypto";
import { deriveKey } from "altcha-lib/algorithms/pbkdf2";
import type { PowChallenge, PowPayload } from "./shared";
import { createChallenge, randomInt, verifySolution } from "altcha-lib";

export const POW_ALGORITHM = "PBKDF2/SHA-256";
/** PBKDF2 iterations per attempt. */
export const POW_COST = 1_000;
export const MAX_LEVEL = 6;
/** Attempts at level 0 are drawn from [BASE_COUNTER / 4, BASE_COUNTER]; each level doubles it. */
const BASE_COUNTER = 400;
export const CHALLENGE_TTL_MS = 5 * 60 * 1000;

export type PowVerdict = "ok" | "invalid" | "expired" | "replayed" | "too-easy";

export function clampLevel(level: number): number {
    return Math.max(0, Math.min(MAX_LEVEL, Math.floor(level)));
}

/** A fresh signed challenge at a difficulty level. */
export async function createPowChallenge(level: number, now: number = Date.now()): Promise<PowChallenge> {
    const at = clampLevel(level);
    const top = BASE_COUNTER * 2 ** at;
    const { current } = await powSecrets();
    const challenge = await createChallenge({
        algorithm: POW_ALGORITHM,
        cost: POW_COST,
        counter: randomInt(Math.floor(top / 4), top),
        deriveKey,
        expiresAt: Math.floor((now + CHALLENGE_TTL_MS) / 1000),
        data: { level: at },
        hmacSignatureSecret: current.signature,
        hmacKeySignatureSecret: current.key
    });
    return { parameters: challenge.parameters, signature: challenge.signature ?? "" } as PowChallenge;
}

/**
 * Whether a solved challenge proves enough work for `requiredLevel`, and claims
 * it so it can never be spent again. Accepts the current and the previous secret,
 * so a rotation never refuses a challenge handed out a moment before it.
 */
export async function verifyPow(payload: PowPayload, requiredLevel: number): Promise<PowVerdict> {
    const secrets = await powSecrets();
    let verified = false;
    for (const secret of [secrets.current, secrets.previous]) {
        if (!secret) continue;
        const result = await verifySolution({
            challenge: payload.challenge,
            solution: payload.solution,
            deriveKey,
            hmacSignatureSecret: secret.signature,
            hmacKeySignatureSecret: secret.key
        }).catch(() => null);
        if (result?.expired) return "expired";
        if (result?.verified) {
            verified = true;
            break;
        }
    }
    if (!verified) return "invalid";
    const parameters = payload.challenge.parameters;
    if (parameters.algorithm !== POW_ALGORITHM || parameters.cost < POW_COST) return "invalid";
    const level = Number(parameters.data?.level ?? -1);
    if (!Number.isInteger(level) || level < clampLevel(requiredLevel)) return "too-easy";
    return (await claimChallenge(payload.challenge.signature, parameters.expiresAt)) ? "ok" : "replayed";
}

/**
 * Mark a challenge spent. The unique key makes the second claim fail even when
 * two requests race; the row is swept once the challenge could no longer verify.
 */
async function claimChallenge(signature: string, expiresAtSeconds: number | undefined): Promise<boolean> {
    const key = `captcha-used:${createHash("sha256").update(signature).digest("base64url")}`;
    const now = new Date();
    const expiresAt = new Date(expiresAtSeconds ? expiresAtSeconds * 1000 : now.getTime() + CHALLENGE_TTL_MS);
    try {
        await prisma.rateLimitCounter.create({ data: { key, count: 1, windowStart: now, expiresAt } });
        return true;
    } catch (caught) {
        if ((caught as { code?: string }).code === "P2002") return false;
        // The store is down: refusing would lock everyone out, and the signature
        // and expiry still hold. Logged so it is seen.
        console.error("[captcha] could not record a spent challenge", caught);
        return true;
    }
}
