/**
 * Post-quantum safety of end-to-end encryption: what keeps content secret
 * against a quantum computer that records today and breaks classical keys
 * later.
 *
 * - Every key agreement and key wrap that protects content is hybrid: X-Wing
 *   (X25519 + ML-KEM-768) for HPKE, MLS suite 0x004F (X25519 + ML-KEM-768) for
 *   groups. The delivery service refuses the classic MLS suite, the hybrid
 *   envelope refuses any other KEM, and call keys are wrapped with X-Wing.
 * - Classical-only primitives left in the E2EE code are listed below with what
 *   they do. A new one fails this test until it is listed, so none arrives
 *   unreviewed. Ed25519 signatures authenticate (a quantum forger would need to
 *   act live, not record now and read later) and are named in
 *   docs/e2ee-readiness.md as the remaining non-post-quantum piece.
 */

import { join } from "node:path";
import * as call from "@/lib/chat/call-e2ee";
import { describe, expect, it } from "vitest";
import { mlsBody } from "@/lib/chat/e2ee/schemas";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { HybridOpenError, openHybrid, sealHybrid } from "@polaris/chat-crypto/hybrid-envelope";
import {
    accountHpkeKeyPair,
    accountPublicKeys,
    generateAccountKey
} from "@polaris/chat-crypto/account-key";

const DASHBOARD = join(__dirname, "../../../../..");
const ROOTS = [
    "packages/chat-crypto/src",
    "apps/web/src/lib/chat/e2ee",
    "apps/web/src/lib/drive/e2ee",
    "apps/web/src/lib/chat/call-e2ee.ts",
    "apps/web/src/app/(app)/chat/call-e2ee-session.ts"
];

/** Classical key agreement: never allowed in E2EE code (X25519 only inside X-Wing or the hybrid MLS suite). */
const KEY_AGREEMENT = /\bP-256\b|\bP-384\b|namedCurve|name: "ECDH"|"ECDH"|\bsecp256\w*|RSA-OAEP/;
/** Classical signatures and PAKEs: allowed only where listed below. */
const CLASSICAL = /\bEd25519\b|\bed25519\b|\bECDSA\b|RSA-PSS|ristretto|@serenity-kit\/opaque/;

/**
 * Where a classical primitive is used, and what for. Each one either only
 * authenticates, or sits beside a hybrid secret that keeps the content closed.
 */
const LISTED: Record<string, string> = {
    "packages/chat-crypto/src/account-key.ts":
        "Ed25519 account signing pair (authentication); the HPKE pair is X-Wing",
    "packages/chat-crypto/src/device-handover.ts":
        "Ed25519 trust statements (authentication); the handover is sealed with X-Wing",
    "packages/chat-crypto/src/hybrid-signature.ts":
        "Ed25519 half of the hybrid Ed25519 + ML-DSA-65 account signature, and the Ed25519-only form older records carry (authentication)",
    "packages/chat-crypto/src/drive-keys.ts":
        "Ed25519 Drive record signatures (authentication); keys are wrapped with X-Wing",
    "packages/chat-crypto/src/key-log.ts":
        "Ed25519 key transparency log heads and handovers (authentication)",
    "packages/chat-crypto/src/message-content.ts":
        "Ed25519 content and history-key signatures (authentication); history keys are sealed with X-Wing",
    "packages/chat-crypto/src/qr-approval.ts":
        "Ed25519 approval signatures (authentication); the key travels under X-Wing",
    "packages/chat-crypto/src/recovery.ts":
        "Ed25519 release signatures (authentication); shares are sealed with X-Wing",
    "packages/chat-crypto/src/safety-number.ts":
        "Ed25519 public keys hashed into a safety number (comparison only)",
    "packages/chat-crypto/src/spake2.ts":
        "SPAKE2 over Ed25519 authenticates a support code; the session secret comes from X-Wing (support-session.ts)",
    "packages/chat-crypto/src/opaque-server.ts":
        "OPAQUE password sign-in (ristretto255); the account key under the password lock is AES-256 under Argon2id",
    "packages/chat-crypto/src/password-lock.ts":
        "OPAQUE export key, stretched with Argon2id into an AES-256 lock",
    "packages/chat-crypto/src/device-lock.ts":
        "names the Ed25519-only or hybrid format a held generation was published in; no key operation",
    "apps/web/src/lib/chat/e2ee/account-key-client.ts":
        "picks which half of the account signature a hand-over is checked with, by the published format (authentication)",
    "apps/web/src/lib/chat/e2ee/account-key-rotation.ts":
        "Ed25519 rotation statements (authentication)",
    "apps/web/src/lib/chat/e2ee/clear-password-pool.ts": "OPAQUE sign-in worker",
    "apps/web/src/lib/chat/e2ee/key-log-client.ts":
        "Ed25519 or hybrid account signing keys compared against key log entries (comparison only)",
    "apps/web/src/lib/chat/e2ee/key-log-handler.ts": "Ed25519 key log (authentication)",
    "apps/web/src/lib/chat/e2ee/key-log.ts": "Ed25519 key log (authentication)",
    "apps/web/src/lib/chat/e2ee/key-rotation-client.ts":
        "Ed25519 rotation statements (authentication)",
    "apps/web/src/lib/chat/e2ee/legacy-migration.ts":
        "Ed25519 migration statements (authentication)",
    "apps/web/src/lib/chat/e2ee/schemas.ts": "sizes of Ed25519 keys and signatures",
    "apps/web/src/lib/chat/e2ee/search-segment.ts": "Ed25519 segment signatures (authentication)",
    "apps/web/src/lib/chat/e2ee/search-segments-service.ts":
        "Ed25519 segment signatures (authentication)",
    "apps/web/src/lib/drive/e2ee/schemas.ts": "sizes of Ed25519 keys and signatures"
};

function files(root: string): string[] {
    const path = join(DASHBOARD, root);
    if (statSync(path).isFile()) return [root];
    return readdirSync(path, { withFileTypes: true })
        .filter((entry) => entry.name !== "vendor")
        .flatMap((entry) =>
            entry.isDirectory()
                ? files(`${root}/${entry.name}`)
                : /\.tsx?$/.test(entry.name)
                  ? [`${root}/${entry.name}`]
                  : []
        );
}

describe("post-quantum safety of end-to-end encryption", () => {
    it("the delivery service accepts only the hybrid MLS suite 0x004F", () => {
        const channelId = "6f1c2d4e-0000-4000-8000-000000000001";
        const group = (ciphersuite: number) => ({
            op: "create-group",
            channelId,
            groupId: "A".repeat(22),
            ciphersuite,
            groupInfo: "AAAA"
        });
        const claim = (ciphersuite: number) => ({
            op: "claim-key-packages",
            channelId,
            userIds: [channelId],
            ciphersuite
        });
        for (const body of [group, claim]) {
            expect(mlsBody.safeParse(body(0x004f)).success, `${body(0).op} on 0x004F`).toBe(true);
            for (const classic of [0x0001, 0x0003, 0x0002])
                expect(
                    mlsBody.safeParse(body(classic)).success,
                    `${body(0).op} on 0x${classic.toString(16)}`
                ).toBe(false);
        }
        const client = readFileSync(
            join(DASHBOARD, "apps/web/src/lib/chat/e2ee/mls-client.ts"),
            "utf8"
        );
        expect(client).toMatch(/export const MLS_SUITE = 0x004f;/);
    });

    it("the hybrid envelope refuses an envelope that names any KEM but X-Wing", async () => {
        const accountKey = generateAccountKey();
        const { hpkePublicKey } = await accountPublicKeys(accountKey);
        const { privateKey } = await accountHpkeKeyPair(accountKey);
        const envelope = await sealHybrid(hpkePublicKey, new Uint8Array(32), "pq-check", ["a"]);
        expect([envelope[1], envelope[2]]).toEqual([0x64, 0x7a]);
        // DHKEM(X25519) and DHKEM(P-256): classical KEMs, refused rather than negotiated down.
        for (const kem of [0x0020, 0x0010]) {
            const downgraded = envelope.slice();
            downgraded[1] = kem >> 8;
            downgraded[2] = kem & 0xff;
            await expect(
                openHybrid(privateKey, downgraded, "pq-check", ["a"])
            ).rejects.toBeInstanceOf(HybridOpenError);
        }
    });

    it("call keys are wrapped with X-Wing, and a version 1 (P-256) client is refused a ticket", async () => {
        expect(call.CALL_E2EE_VERSION).toBeGreaterThanOrEqual(2);
        expect(call.callE2eeRefusal(false, 1)).toBe("outdated");
        const pair = await call.makeCallKeyPair();
        expect(call.fromBase64(pair.pub)).toHaveLength(1216);
    });

    it("no classical key agreement in E2EE code, and every classical signature or PAKE is listed with its purpose", () => {
        const seen = new Set<string>();
        const unlisted: string[] = [];
        const agreements: string[] = [];
        for (const file of ROOTS.flatMap(files)) {
            const text = readFileSync(join(DASHBOARD, file), "utf8");
            // Code, not prose: a comment may say what an older version used.
            const code = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
            if (KEY_AGREEMENT.test(code)) agreements.push(file);
            if (/\bX25519\b/.test(text) && !/X-Wing|XWing|ML-KEM/i.test(text))
                agreements.push(`${file} (X25519 without ML-KEM)`);
            if (!CLASSICAL.test(text)) continue;
            seen.add(file);
            if (!LISTED[file]) unlisted.push(file);
        }
        expect(agreements, "classical key agreement in E2EE code").toEqual([]);
        expect(unlisted, "classical primitives not listed in pq-safety.test.ts").toEqual([]);
        // A listed file that no longer uses one is taken off the list, so the list stays the truth.
        expect(
            Object.keys(LISTED).filter((file) => !seen.has(file)),
            "listed files that no longer use a classical primitive"
        ).toEqual([]);
    });
});
