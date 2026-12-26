import { describe, expect, it, vi } from "vitest";

vi.mock("@polaris/db", () => ({ prisma: {} }));

const { directSignature, withDismissals } = await import("../../src/lib/deploy/direct-dismissals");

const entry = {
    applicationId: "a",
    name: "VPN control server",
    address: "203.0.113.7:29564",
    held: "installed" as const,
    closing: false
};
const stored = { a: directSignature(entry) };
const dismissed = (row: Parameters<typeof withDismissals>[0][number]) =>
    withDismissals([row], stored)[0]?.dismissed;

describe("dismissed direct ports", () => {
    it("stays hidden while the row reports the same thing", () => {
        expect(dismissed(entry)).toBe(true);
        expect(dismissed({ ...entry, name: "renamed" })).toBe(true);
    });

    it("comes back when the port, address or reason changes", () => {
        expect(dismissed({ ...entry, address: "203.0.113.7:29565" })).toBe(false);
        expect(dismissed({ ...entry, address: "203.0.113.8:29564" })).toBe(false);
        expect(dismissed({ ...entry, held: "keptRelease" })).toBe(false);
    });

    it("never hides a port that can be closed", () => {
        const [row] = withDismissals([{ ...entry, held: null }], {
            a: `null|${entry.address}`
        });
        expect(row?.dismissed).toBe(false);
    });
});
