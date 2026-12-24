/**
 * A session carried to another address of this Polaris (the desktop app moving
 * to its LAN address) continues the sign-in it came from, so a passkey sign-in
 * stays a passkey sign-in across the move. Any other way in - a QR or approval
 * sign-in from another device - still has to prove itself.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

interface Row {
    userId: string;
    signInMethod: string | null;
    authorizedBySessionId: string | null;
}

const rows = new Map<string, Row>();

vi.mock("@polaris/config", () => ({
    loadEnv: () => ({ POLARIS_APP_URL: "https://polaris.example" })
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        sessionState: {
            findUnique: vi.fn(async ({ where }: { where: { sessionId: string } }) => rows.get(where.sessionId) ?? null)
        }
    }
}));

const { sessionOpenedWithPasskey } = await import("../../src/security.js");

beforeEach(() => rows.clear());

describe("sessionOpenedWithPasskey", () => {
    it("counts a session moved to the LAN address from a passkey sign-in as a passkey sign-in", async () => {
        rows.set("desktop", { userId: "u1", signInMethod: "passkey", authorizedBySessionId: null });
        rows.set("lan", { userId: "u1", signInMethod: "address-handoff", authorizedBySessionId: "desktop" });
        expect(await sessionOpenedWithPasskey("lan")).toBe(true);
    });

    it("follows more than one move back to the sign-in", async () => {
        rows.set("a", { userId: "u1", signInMethod: "passkey", authorizedBySessionId: null });
        rows.set("b", { userId: "u1", signInMethod: "address-handoff", authorizedBySessionId: "a" });
        rows.set("c", { userId: "u1", signInMethod: "address-handoff", authorizedBySessionId: "b" });
        expect(await sessionOpenedWithPasskey("c")).toBe(true);
    });

    it("does not lend a passkey to a move from a password sign-in", async () => {
        rows.set("desktop", { userId: "u1", signInMethod: "password", authorizedBySessionId: null });
        rows.set("lan", { userId: "u1", signInMethod: "address-handoff", authorizedBySessionId: "desktop" });
        expect(await sessionOpenedWithPasskey("lan")).toBe(false);
    });

    it("never follows another device's sign-in, such as a QR approval", async () => {
        rows.set("phone", { userId: "u1", signInMethod: "passkey", authorizedBySessionId: null });
        rows.set("tv", { userId: "u1", signInMethod: "qr", authorizedBySessionId: "phone" });
        expect(await sessionOpenedWithPasskey("tv")).toBe(false);
    });

    it("never crosses to another account's session", async () => {
        rows.set("theirs", { userId: "u2", signInMethod: "passkey", authorizedBySessionId: null });
        rows.set("lan", { userId: "u1", signInMethod: "address-handoff", authorizedBySessionId: "theirs" });
        expect(await sessionOpenedWithPasskey("lan")).toBe(false);
    });

    it("stops on a loop or a missing origin", async () => {
        rows.set("x", { userId: "u1", signInMethod: "address-handoff", authorizedBySessionId: "y" });
        rows.set("y", { userId: "u1", signInMethod: "address-handoff", authorizedBySessionId: "x" });
        expect(await sessionOpenedWithPasskey("x")).toBe(false);
        rows.set("orphan", { userId: "u1", signInMethod: "address-handoff", authorizedBySessionId: "gone" });
        expect(await sessionOpenedWithPasskey("orphan")).toBe(false);
    });

    it("still reads a plain passkey sign-in as one", async () => {
        rows.set("s", { userId: "u1", signInMethod: "passkey", authorizedBySessionId: null });
        expect(await sessionOpenedWithPasskey("s")).toBe(true);
    });
});
