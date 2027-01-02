/**
 * The browser's half of the session risk engine (lib/session-risk).
 *
 * GET hands out a challenge, says which device key the session is bound to (an
 * id, never a key), carries the DBSC registration header where the session has
 * none yet, and reports the session's standing for the status popover.
 *
 * POST is the proof call the dashboard makes on load and every few minutes: the
 * device key's signature over the challenge, a new generation of the rotating
 * token, and the soft signals only a page can see (a private window, the
 * fingerprint parts, the Polaris extension's statement). A wrong signature ends
 * the session as stolen. A bound session whose browser no longer has its key is
 * not: the key may simply have been wiped, so the session is unbound and
 * enrolls a new key.
 *
 * A copy of the cookie that sends no proof at all is not caught here: the key's
 * freshness is the session's, kept up by its owner. What ties it to the key is
 * the rotor - a bound session is handed a new generation only by a call the key
 * answered, so a copy cannot keep pace and is caught by the rotor when it
 * presents a generation the owner has moved past. One that presents none is
 * only unbound (BUG-0387).
 *
 * A browser can lose the newest generation without anybody else holding it: the
 * computer was switched off before it reached the disk. The guard refuses it, and
 * here, only here, it may still answer with the device key and be handed the
 * newest one. Without the key's answer it gets nothing, as a copy would (BUG-0572).
 */

import { RECOGNITION_PARTS } from "@/lib/device-sessions/device-recognition";
import { z } from "zod";
import { prisma } from "@polaris/db";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { sameOrigin } from "@/lib/same-origin";
import { recordAudit } from "@/lib/audit-service";
import { rateLimit } from "@/lib/rate-limit-service";
import { guardSession, revokeStolenSession } from "@/lib/session-guard";
import { backgroundUser, resolveSession } from "@/lib/session";
import { clientUserAgentPlatform } from "@/lib/request-context";
import { attestationValid } from "@/lib/session-risk/extension";
import { FINGERPRINT_PARTS, rotorShouldAdvance, type SessionRiskBreach } from "@polaris/core";
import { requestTransport, rotorCookies } from "@/lib/session-risk/cookies";
import { DBSC_CHALLENGE_USE, registrationHeader } from "@/lib/session-risk/dbsc";
import {
    applyRiskReport,
    deviceKeyLost,
    ensureSessionRisk,
    riskStatusOf
} from "@/lib/session-risk/engine";
import {
    challengeValid,
    deviceProofValid,
    deviceSecret,
    issueChallenge,
    newRiskId
} from "@/lib/session-risk/keys";

// enigma:allow-unlimited-auth - nothing here is guessable: every call already
// needs a signed-in session, and what it checks is a challenge MAC under a server
// key plus a signature by a key the browser holds, not a secret a person typed.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };
const PROOF_USE = "proof";

/** How often one session may be put back by its key. Two browsers sharing one
 *  copied profile would put each other out in turns; this is where that ends. */
const RESTORES_PER_DAY = 10;
const DAY_MS = 24 * 60 * 60_000;

/**
 * The session behind the request, guarded, as itself (never a view-as identity).
 * `behind` is a session refused for nothing but an outdated rotating token, whose
 * browser may answer with the device key; it is given nothing before it does.
 */
async function caller() {
    const served = (await backgroundUser()) !== null;
    const session = await resolveSession();
    if (!session) return null;
    const who = {
        userId: session.id,
        sessionId: session.sessionId,
        createdAt: session.sessionCreatedAt,
        behind: !served
    };
    if (served) return who;
    const verdict = await guardSession({
        userId: who.userId,
        sessionId: who.sessionId,
        sessionCreatedAt: who.createdAt,
        touch: false
    });
    return !verdict.ok && verdict.stale && verdict.provable ? who : null;
}

async function accountKeyIds(userId: string): Promise<string[]> {
    const rows = await prisma.sessionRisk.findMany({
        where: { userId, keyId: { not: null } },
        select: { keyId: true },
        orderBy: { updatedAt: "desc" },
        distinct: ["keyId"],
        take: 20
    });
    return rows.flatMap((row) => (row.keyId ? [row.keyId] : []));
}

export async function GET(): Promise<Response> {
    const who = await caller();
    if (!who)
        return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE });
    const risk = await ensureSessionRisk({
        userId: who.userId,
        sessionId: who.sessionId,
        platform: (await clientUserAgentPlatform()) ?? null
    });
    if (who.behind)
        return NextResponse.json(
            {
                challenge: issueChallenge(who.sessionId, PROOF_USE),
                keyId: risk?.keyId ?? null,
                knownKeyIds: [],
                status: null
            },
            { headers: NO_STORE }
        );
    const headers = new Headers(NO_STORE);
    // DBSC is HTTPS-only, like the browsers that offer it; any other browser
    // ignores the header, and the session is bound only once one registers.
    if (risk && !risk.dbscId && (await requestTransport()).https)
        headers.set(
            "Secure-Session-Registration",
            registrationHeader(issueChallenge(who.sessionId, DBSC_CHALLENGE_USE))
        );
    return NextResponse.json(
        {
            challenge: issueChallenge(who.sessionId, PROOF_USE),
            keyId: risk?.keyId ?? null,
            // Ids, never keys: which of the keys this browser may hold belong to
            // the account, so an unbound session can be proven by one of them.
            knownKeyIds: risk && !risk.keyId ? await accountKeyIds(who.userId) : [],
            status: riskStatusOf(risk)
        },
        { headers }
    );
}

const ROTOR_COLUMNS = { rotorIssued: true, rotorSeen: true, rotorSeenAt: true } as const;

/**
 * The generation to hand this call: a new one when `rotorShouldAdvance` allows
 * it, else the newest again. The advance is a compare-and-set on the generation
 * read, so calls racing past the check still hand out one generation between them.
 */
async function rotorGeneration(sessionId: string, now: Date): Promise<number> {
    const row = await prisma.sessionRisk.findUnique({
        where: { sessionId },
        select: ROTOR_COLUMNS
    });
    if (!row) return 0;
    const issued = row.rotorIssued;
    if (!rotorShouldAdvance({ issued, seen: row.rotorSeen, seenAt: row.rotorSeenAt }, now))
        return issued;
    const { count } = await prisma.sessionRisk.updateMany({
        where: { sessionId, rotorIssued: issued },
        data: { rotorIssued: issued + 1 }
    });
    if (count > 0) return issued + 1;
    const current = await prisma.sessionRisk.findUnique({
        where: { sessionId },
        select: { rotorIssued: true }
    });
    return current?.rotorIssued ?? 0;
}

const KEY_ID = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

const reportSchema = z.object({
    challenge: z.string().min(1).max(200),
    proof: z
        .object({ keyId: KEY_ID, signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/) })
        .nullable(),
    /** The session is bound and this browser holds no key for it. */
    keyMissing: z.boolean(),
    /** This browser can keep a non-extractable key (WebCrypto, IndexedDB, a secure context). */
    capable: z.boolean(),
    privateMode: z.boolean().nullable(),
    fingerprint: z.object(
        Object.fromEntries(
            FINGERPRINT_PARTS.map((part) => [part, z.string().trim().max(512).optional()])
        ) as Record<(typeof FINGERPRINT_PARTS)[number], z.ZodOptional<z.ZodString>>
    ),
    extension: z.string().max(200).nullable(),
    /** The hardware parts for recognizing this device from another browser,
     *  each a digest. Optional: a tab on an older build sends none. */
    recognition: z
        .object(
            Object.fromEntries(
                RECOGNITION_PARTS.map((part) => [part, z.string().trim().max(512).optional()])
            ) as Record<(typeof RECOGNITION_PARTS)[number], z.ZodOptional<z.ZodString>>
        )
        .optional()
});

export async function POST(request: Request): Promise<Response> {
    if (!sameOrigin(request))
        return NextResponse.json({ error: "Forbidden" }, { status: 403, headers: NO_STORE });
    const who = await caller();
    if (!who)
        return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE });
    const text = await request.text().catch(() => "");
    let json: unknown = null;
    try {
        json = text.length <= 16_384 ? JSON.parse(text) : null;
    } catch {
        json = null;
    }
    const parsed = reportSchema.safeParse(json);
    if (!parsed.success)
        return NextResponse.json({ error: "Invalid request" }, { status: 400, headers: NO_STORE });
    const body = parsed.data;
    if (!challengeValid(who.sessionId, PROOF_USE, body.challenge))
        return NextResponse.json(
            { error: "challenge-expired" },
            { status: 409, headers: NO_STORE }
        );

    const risk = await ensureSessionRisk({
        userId: who.userId,
        sessionId: who.sessionId,
        platform: (await clientUserAgentPlatform()) ?? null
    });
    if (!risk)
        return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE });

    if (who.behind) {
        const answered =
            risk.keyId !== null &&
            body.proof?.keyId === risk.keyId &&
            deviceProofValid(who.userId, risk.keyId, body.challenge, body.proof.signature);
        if (
            !answered ||
            !(await rateLimit(`session-restore:${who.sessionId}`, RESTORES_PER_DAY, DAY_MS)).ok
        )
            return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE });
        await recordAudit({
            actorId: who.userId,
            action: "account.session.restored",
            targetType: "session",
            targetId: who.sessionId,
            metadata: { via: "device-key", reasons: ["stale-rotor"] }
        });
    }

    const stolen = async (breach: SessionRiskBreach, detail: Record<string, string | null>) => {
        await revokeStolenSession(who.userId, who.sessionId, { breach, detail });
        return NextResponse.json(
            { error: "session-ended", redirect: "/oauth/login?compromised=1" },
            { status: 401, headers: NO_STORE }
        );
    };

    const now = new Date();
    let enroll: { keyId: string; key: string } | null = null;
    let unbound = risk.keyId === null;
    let proven = false;
    if (risk.keyId) {
        // Bound: the key must answer, and answer rightly.
        if (body.proof) {
            const signed = deviceProofValid(
                who.userId,
                body.proof.keyId,
                body.challenge,
                body.proof.signature
            );
            if (signed && body.proof.keyId === risk.keyId) {
                await prisma.sessionRisk.update({
                    where: { sessionId: who.sessionId },
                    data: { provenAt: now, proofOverdueSince: null }
                });
                proven = true;
            } else if (!signed) {
                return stolen("device-key", {
                    presented: body.proof.keyId === risk.keyId ? "bad-signature" : "other-key"
                });
            }
        } else if (body.keyMissing) {
            // Gone, not wrong: storage cleared, by the browser or its owner.
            const lost = await deviceKeyLost(
                risk,
                "device-key",
                { presented: "no-key" },
                who.createdAt
            );
            unbound = lost === "unbound";
        }
    } else if (body.proof) {
        // Unbound: a key this browser was just given, or one it already holds
        // for this account from an earlier session.
        const offered = body.proof.keyId === risk.pendingKeyId;
        const known =
            offered ||
            (await prisma.sessionRisk.count({
                where: { userId: who.userId, keyId: body.proof.keyId }
            })) > 0;
        if (
            known &&
            deviceProofValid(who.userId, body.proof.keyId, body.challenge, body.proof.signature)
        ) {
            const { count } = await prisma.sessionRisk.updateMany({
                where: { sessionId: who.sessionId, keyId: null },
                data: {
                    keyId: body.proof.keyId,
                    pendingKeyId: null,
                    provenAt: now,
                    proofOverdueSince: null
                }
            });
            proven = count > 0;
        }
    }
    if (unbound && !body.proof && body.capable) {
        const keyId = newRiskId();
        const { count } = await prisma.sessionRisk.updateMany({
            where: { sessionId: who.sessionId, keyId: null },
            data: { pendingKeyId: keyId }
        });
        if (count > 0)
            enroll = { keyId, key: deviceSecret(who.userId, keyId).toString("base64url") };
    }

    // The rotating token, for a session no key binds or a call its key answered.
    if (unbound || proven) {
        const generation = await rotorGeneration(who.sessionId, now);
        if (generation > 0) {
            const jar = await cookies();
            for (const wire of rotorCookies(who.sessionId, generation, await requestTransport()))
                jar.set(wire.name, wire.value, wire.options);
        }
    }

    await applyRiskReport(who.sessionId, who.createdAt, {
        privateMode: body.privateMode,
        fingerprint: body.fingerprint,
        recognition: body.recognition ?? {},
        extensionAttested: await attestationValid(who.userId, body.extension)
    });
    const fresh = await prisma.sessionRisk.findUnique({ where: { sessionId: who.sessionId } });
    return NextResponse.json(
        { ok: true, enroll, askAgain: false, status: riskStatusOf(fresh) },
        { headers: NO_STORE }
    );
}
