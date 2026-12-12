/**
 * The rules of end-to-end encrypted Drive (`lib/drive/e2ee/policy.ts`) and the
 * route's body schema. Pinned: it is off everywhere until a release turns it
 * on; no migration without a saved recovery kit; no purge before 14 days after
 * verification, and none while the person is turning encryption off; an agent
 * grant is approved only by the owner, from another device, while pending;
 * Google integrations are off inside an encrypted Drive.
 */

import { describe, expect, it } from "vitest";
import * as policy from "@/lib/drive/e2ee/policy";
import { driveE2eeBody } from "@/lib/drive/e2ee/schemas";

const NOW = new Date("2026-11-29T12:00:00Z");

describe("whether encrypted Drive is served", () => {
    it("is off by default, and held rather than off while anything is sealed", () => {
        expect(policy.DRIVE_E2EE_DEFAULT_ON).toBe(false);
        expect(policy.driveE2eeStateFrom(undefined, false, false)).toBe("off");
        expect(policy.driveE2eeStateFrom(undefined, false, true)).toBe("held");
        expect(policy.driveE2eeStateFrom("1", false, false)).toBe("on");
        expect(policy.driveE2eeStateFrom("0", true, false)).toBe("held");
        expect(policy.driveE2eeStateFrom("yes", false, false)).toBe("off");
        expect(policy.driveE2eeStateFrom(undefined, true, false)).toBe("on");
    });

    it("reads migrating and reverting with no migration work as where the switch was going", () => {
        const none = { plain: 0, sealed: 0, verified: 0, purged: 0 };
        expect(policy.effectiveAccountState("migrating", none)).toBe("on");
        expect(policy.effectiveAccountState("reverting", none)).toBe("off");
        expect(policy.effectiveAccountState("reverting", { ...none, purged: 4 })).toBe("off");
        expect(policy.effectiveAccountState("migrating", { ...none, plain: 1 })).toBe("migrating");
        expect(policy.effectiveAccountState("on", none)).toBe("on");
    });

    it("reads an unknown stored account state as off", () => {
        expect(policy.accountStateFrom(null)).toBe("off");
        expect(policy.accountStateFrom("sideways")).toBe("off");
        expect(policy.accountStateFrom("on")).toBe("on");
    });
});

describe("turning encryption on and off", () => {
    const ready = { served: "on" as const, hasDriveKey: true, hasRecoveryKit: true, state: "off" as const };

    it("refuses to start without a saved recovery kit, before anything else about the account", () => {
        expect(policy.migrationRefusal(ready)).toBeNull();
        expect(policy.migrationRefusal({ ...ready, hasRecoveryKit: false })).toBe("no-recovery-kit");
        expect(policy.migrationRefusal({ ...ready, hasRecoveryKit: false, hasDriveKey: false })).toBe("no-recovery-kit");
        expect(policy.migrationRefusal({ ...ready, hasDriveKey: false })).toBe("no-drive-key");
        expect(policy.migrationRefusal({ ...ready, served: "off" })).toBe("unavailable");
        expect(policy.migrationRefusal({ ...ready, served: "held" })).toBe("held");
        expect(policy.migrationRefusal({ ...ready, state: "migrating" })).toBe("already-on");
        // Turning it back on while reverting is allowed: nothing was lost.
        expect(policy.migrationRefusal({ ...ready, state: "reverting" })).toBeNull();
    });

    it("lets encryption be turned off only while every plain original is still held", () => {
        expect(policy.revertRefusal({ state: "migrating", purged: 0, nodes: 0 })).toBeNull();
        expect(policy.revertRefusal({ state: "on", purged: 0, nodes: 0 })).toBeNull();
        expect(policy.revertRefusal({ state: "on", purged: 1, nodes: 0 })).toBe("purged");
        expect(policy.revertRefusal({ state: "off", purged: 0, nodes: 0 })).toBe("not-on");
        // A file kept only sealed would be left unreadable and undeletable.
        expect(policy.revertRefusal({ state: "on", purged: 0, nodes: 1 })).toBe("has-files");
    });
});

describe("the migration ledger and the purge", () => {
    it("moves each item forward one step, or back to plain before the purge, and never out of purged", () => {
        expect(policy.itemTransitionAllowed("plain", "sealed")).toBe(true);
        expect(policy.itemTransitionAllowed("sealed", "verified")).toBe(true);
        expect(policy.itemTransitionAllowed("sealed", "plain")).toBe(true);
        expect(policy.itemTransitionAllowed("verified", "purged")).toBe(true);
        expect(policy.itemTransitionAllowed("verified", "plain")).toBe(true);
        expect(policy.itemTransitionAllowed("plain", "purged")).toBe(false);
        expect(policy.itemTransitionAllowed("sealed", "purged")).toBe(false);
        expect(policy.itemTransitionAllowed("purged", "plain")).toBe(false);
        expect(policy.itemTransitionAllowed("verified", "verified")).toBe(true);
    });

    it("purges a plain original only 14 days after its sealed copy was verified", () => {
        const verifiedAt = new Date("2026-11-01T00:00:00Z");
        const purgeAfter = policy.purgeAfterFrom(verifiedAt);
        expect(purgeAfter.toISOString()).toBe("2026-11-15T00:00:00.000Z");
        const item = { state: "verified", purgeAfter };
        expect(policy.mayPurge(item, "on", new Date("2026-11-14T23:59:59Z"))).toBe(false);
        expect(policy.mayPurge(item, "on", purgeAfter)).toBe(true);
        expect(policy.mayPurge(item, "reverting", NOW)).toBe(false);
        expect(policy.mayPurge(item, "off", NOW)).toBe(false);
        expect(policy.mayPurge({ state: "sealed", purgeAfter }, "on", NOW)).toBe(false);
        expect(policy.mayPurge({ state: "verified", purgeAfter: null }, "on", NOW)).toBe(false);
    });
});

describe("agent grants", () => {
    const grant = { userId: "u1", status: "pending", requestedFrom: "session-a", expiresAt: new Date(NOW.getTime() + 60_000), ttlSeconds: 900 };

    it("is approved only by the owner, from another device, while it is pending and has not lapsed", () => {
        expect(policy.grantRefusal(grant, { userId: "u1", deviceId: "session-b" }, NOW)).toBeNull();
        expect(policy.grantRefusal(grant, { userId: "u1", deviceId: "session-a" }, NOW)).toBe("same-device");
        expect(policy.grantRefusal(grant, { userId: "u2", deviceId: "session-b" }, NOW)).toBe("not-owner");
        expect(policy.grantRefusal({ ...grant, status: "approved" }, { userId: "u1", deviceId: "session-b" }, NOW)).toBe("not-pending");
        expect(policy.grantRefusal({ ...grant, expiresAt: NOW }, { userId: "u1", deviceId: "session-b" }, NOW)).toBe("expired");
        expect(policy.grantRefusal({ ...grant, ttlSeconds: policy.GRANT_MAX_SECONDS + 1 }, { userId: "u1", deviceId: "session-b" }, NOW)).toBe("bad-duration");
    });

    it("lets the agent read only while approved, unexpired and holding a sealed key", () => {
        const later = new Date(NOW.getTime() + 1000);
        expect(policy.grantActive({ status: "approved", expiresAt: later, sealedKey: new Uint8Array(1) }, NOW)).toBe(true);
        expect(policy.grantActive({ status: "approved", expiresAt: NOW, sealedKey: new Uint8Array(1) }, NOW)).toBe(false);
        expect(policy.grantActive({ status: "approved", expiresAt: later, sealedKey: null }, NOW)).toBe(false);
        expect(policy.grantActive({ status: "revoked", expiresAt: later, sealedKey: new Uint8Array(1) }, NOW)).toBe(false);
    });
});

describe("integrations", () => {
    it("turns Google off inside an encrypted Drive and leaves an unencrypted one as it is", () => {
        expect(policy.integrationAllowed("gdrive", "off")).toBe(true);
        expect(policy.integrationAllowed("gdrive", "migrating")).toBe(false);
        expect(policy.integrationAllowed("office-google", "on")).toBe(false);
        expect(policy.integrationAllowed("office-google", "reverting")).toBe(false);
        expect(policy.integrationAllowed("s3", "on")).toBe(true);
    });
});

describe("the route's body", () => {
    const b64 = (bytes: number) => Buffer.alloc(bytes, 1).toString("base64url");

    it("takes a Drive key only with envelopes and public keys of their exact sizes", () => {
        const body = {
            op: "create-drive-key",
            dkVersion: 1,
            akVersion: 1,
            signPublicKey: b64(32),
            hpkePublicKey: b64(1216),
            envelope: b64(61),
            rootEnvelope: b64(1175)
        };
        expect(driveE2eeBody.safeParse(body).success).toBe(true);
        expect(driveE2eeBody.safeParse({ ...body, envelope: b64(62) }).success).toBe(false);
        expect(driveE2eeBody.safeParse({ ...body, hpkePublicKey: b64(32) }).success).toBe(false);
        expect(driveE2eeBody.safeParse({ ...body, dkVersion: 0 }).success).toBe(false);
        expect(driveE2eeBody.safeParse({ op: "approve-grant", grantId: "not-a-uuid", sealedKey: b64(1175) }).success).toBe(false);
        expect(driveE2eeBody.safeParse({ op: "drop-everything" }).success).toBe(false);
    });
});
