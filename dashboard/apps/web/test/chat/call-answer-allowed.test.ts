/**
 * Answering is not ringing. Somebody who takes no calls from a stranger can
 * still ring one, and the person rung has to be able to pick up.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ onCall: false }));
const startOrJoin = vi.hoisted(() => vi.fn(async () => ({ meetingId: "call-1", rang: false })));

vi.mock("@polaris/auth", () => ({ can: async () => true }));
vi.mock("@/lib/session", () => ({
    requirePermission: async () => ({ id: "vic", name: "Vic", isAdmin: false })
}));
vi.mock("@/lib/chat/call-server", () => ({ callsUnavailable: async () => null }));
vi.mock("@/lib/chat/chat-service", () => ({ directCounterpart: async () => "una" }));
vi.mock("@/lib/chat/meetings", () => ({ onLiveCall: async () => state.onCall, startOrJoin }));
vi.mock("@/lib/privacy-service", () => ({ mayRing: async () => false }));
vi.mock("@/lib/chat/missed-call", () => ({ silencedCallDue: () => false }));
vi.mock("@/lib/i18n/request", () => ({ getTranslations: async () => (key: string) => key }));

const { startCallAction } = await import("@/app/(app)/chat/meeting-actions");

beforeEach(() => {
    state.onCall = false;
    startOrJoin.mockClear();
});

describe("a one-to-one with somebody who takes no calls from the reader", () => {
    it("refuses to ring them", async () => {
        expect(await startCallAction("dm")).toEqual({ error: "errors.noCallsFromYou" });
        expect(startOrJoin).not.toHaveBeenCalled();
    });

    it("lets the reader into the call they are already on", async () => {
        state.onCall = true;
        expect(await startCallAction("dm")).toMatchObject({ meetingId: "call-1" });
    });
});
