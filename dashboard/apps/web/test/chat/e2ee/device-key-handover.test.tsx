// @vitest-environment jsdom

/**
 * The page-wide half of the hand-over: a device holding the key answers as soon
 * as the chat stream says a request moved, on any page, and a new device only
 * counts as unanswered after `ANSWER_GRACE_MS`.
 */

import { act, cleanup, render, renderHook } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({
    frame: null as null | ((frame: { kind: string }) => void),
    reopen: null as null | (() => void),
    open: null as null | { requestId: string; mode: string; code: string; otherSessions: number },
    pending: [] as { requestId: string }[],
    approved: [] as string[]
}));

vi.mock("@/app/(app)/chat/use-chat-stream", () => ({
    useChatStream: (frame: (value: { kind: string }) => void, reopen: () => void) => {
        fake.frame = frame;
        fake.reopen = reopen;
    }
}));
vi.mock("@/lib/chat/e2ee/device-handover-client", () => ({
    requestKey: async () => fake.open,
    collectKey: async () => "waiting",
    pendingRequests: async () => ({ mode: "convenient", requests: fake.pending, added: [] }),
    approve: async (request: { requestId: string }) => {
        fake.approved.push(request.requestId);
        return "approved";
    }
}));
vi.mock("@/lib/chat/e2ee/mls-browser", () => ({ browserDeviceId: () => "desk" }));
vi.mock("@/components/i18n/i18n-provider", () => ({ useTranslations: () => (key: string) => key }));

// The first transform of the component's imports is slow on a loaded machine; no test waits on it.
beforeAll(async () => {
    await import("@/components/device-key-handover");
}, 120_000);

async function settle(): Promise<void> {
    await act(async () => {
        await vi.dynamicImportSettled();
        await vi.advanceTimersByTimeAsync(10);
    });
}

beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    fake.open = null;
    fake.pending = [];
    fake.approved = [];
});

afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe("a device holding the key", () => {
    it("answers on the stream's frame and after the stream reopens, without waiting for a poll", async () => {
        const { DeviceKeyHandover } = await import("@/components/device-key-handover");
        render(<DeviceKeyHandover userId="u1" />);
        await settle();

        fake.pending = [{ requestId: "r1" }];
        act(() => fake.frame!({ kind: "device-key" }));
        await settle();
        expect(fake.approved).toEqual(["r1"]);

        fake.pending = [{ requestId: "r2" }];
        act(() => fake.reopen!());
        await settle();
        expect(fake.approved).toEqual(["r1", "r2"]);
    });
});

describe("a new device", () => {
    it("is not told anything is wrong until the other devices have had time to answer", async () => {
        const handover = await import("@/components/device-key-handover");
        fake.open = { requestId: "r1", mode: "convenient", code: "1234", otherSessions: 1 };
        render(<handover.DeviceKeyHandover userId="u1" />);
        const overdue = renderHook(() => handover.useKeyRequestOverdue());
        await settle();
        expect(overdue.result.current).toBe(false);

        await act(async () => {
            await vi.advanceTimersByTimeAsync(handover.ANSWER_GRACE_MS);
        });
        expect(overdue.result.current).toBe(true);
    });
});
