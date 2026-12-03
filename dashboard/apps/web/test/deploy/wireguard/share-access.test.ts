/**
 * Who gets through a share's access rule: the password gate and the
 * organization check the sign-in hop asks.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { hashLinkPassword } from "@polaris/core/link-password";

const state = vi.hoisted(() => ({
    share: null as null | { access: string; passwordHash: string | null },
    member: null as null | { id: string },
    allowed: true
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        portShare: { findUnique: async () => state.share },
        organizationMember: { findFirst: async () => state.member }
    }
}));
vi.mock("@/lib/rate-limit-service", () => ({
    rateLimit: async () => ({ ok: state.allowed, retryAfterMs: 1000 })
}));

const { checkShareGate, mayOpenShare } = await import("@/lib/deploy/wireguard/share-service");

const ID = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
const basic = (password: string) => `Basic ${Buffer.from(`anyone:${password}`).toString("base64")}`;

describe("the password gate", () => {
    beforeEach(async () => {
        state.share = { access: "password", passwordHash: await hashLinkPassword("fixture-pass") };
        state.allowed = true;
    });

    it("asks when nothing or the wrong password is sent", async () => {
        expect(await checkShareGate(ID, null, "203.0.113.9")).toBe("ask");
        expect(await checkShareGate(ID, basic("wrong-pass"), "203.0.113.9")).toBe("ask");
    });

    it("opens for the right password", async () => {
        expect(await checkShareGate(ID, basic("fixture-pass"), "203.0.113.9")).toBe("open");
    });

    it("slows down a guesser", async () => {
        state.allowed = false;
        expect(await checkShareGate(ID, basic("another-guess"), "203.0.113.9")).toBe("slow");
    });

    it("never opens a share that has no password", async () => {
        state.share = { access: "public", passwordHash: null };
        expect(await checkShareGate(ID, basic("x-anything"), "203.0.113.9")).toBe("ask");
    });
});

describe("an organization share", () => {
    const share = { access: "org", orgId: ID, ownerId: "owner" };

    it("admits its owner and members, nobody else", async () => {
        state.member = null;
        expect(await mayOpenShare(share, "owner")).toBe(true);
        expect(await mayOpenShare(share, "stranger")).toBe(false);
        state.member = { id: "m1" };
        expect(await mayOpenShare(share, "colleague")).toBe(true);
    });
});
