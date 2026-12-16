import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: { getPath: () => "" }, safeStorage: {} }));

const { ticketsInDate } = await import("../../src/main/handoff-ticket-store");

const SERVER = "https://192.168.1.142";
const text = (server: string, expiresAt: number) =>
    JSON.stringify({ server, tickets: { "https://polaris.local": { ticket: "t", expiresAt } } });

describe("tickets kept for a restart", () => {
    it("returns the ones still in date for that server", () => {
        expect(ticketsInDate(text(SERVER, 2_000), SERVER, 1_000)).toEqual({
            "https://polaris.local": { ticket: "t", expiresAt: 2_000 }
        });
    });

    it("drops expired ones and other servers' ones", () => {
        expect(ticketsInDate(text(SERVER, 500), SERVER, 1_000)).toBeNull();
        expect(ticketsInDate(text("https://other.example", 2_000), SERVER, 1_000)).toBeNull();
        expect(ticketsInDate("not json", SERVER, 1_000)).toBeNull();
    });
});
