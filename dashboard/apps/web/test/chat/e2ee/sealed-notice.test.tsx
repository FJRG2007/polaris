// @vitest-environment jsdom

/**
 * The "end-to-end encrypted" line at the start of a conversation and the lock
 * beside its name. Pinned here: they show only where sends really are sealed
 * (`sealsSendsIn`), never while sealed chat is off, never while the answer is
 * unknown or could not be had, and the line opens the explainer - with the
 * safety number in a one-to-one, and the group sentence otherwise.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useEffect, type ReactNode } from "react";

const sealed = vi.hoisted(() => ({
    active: true,
    answer: true as boolean | Error,
    asked: [] as string[],
    listeners: new Set<() => void>(),
    changed: new Set<(channelId: string) => void>()
}));

vi.mock("@/lib/chat/e2ee/sealed-chat", () => ({
    sealedChatActive: () => sealed.active,
    settleWaiting: () => undefined,
    onSealedChatActive: (listener: () => void) => {
        sealed.listeners.add(listener);
        return () => void sealed.listeners.delete(listener);
    },
    onSealingChanged: (listener: (channelId: string) => void) => {
        sealed.changed.add(listener);
        return () => void sealed.changed.delete(listener);
    },
    publicUnsealed: async () => false,
    sealsSendsIn: async (channelId: string) => {
        sealed.asked.push(channelId);
        if (sealed.answer instanceof Error) throw sealed.answer;
        return sealed.answer;
    }
}));
vi.mock("@/components/i18n/i18n-provider", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("@/app/(app)/chat/safety-number", () => ({
    SafetyNumberView: ({ peerName }: { peerName: string }) => <p>safety number of {peerName}</p>
}));

const { SealedMark, SealedNotice } = await import("@/app/(app)/chat/sealed-notice");

/** The chat provider: turns sealed chat on in its effect, which React runs after its children's. */
function TurnsSealedChatOn({ children }: { children: ReactNode }) {
    useEffect(() => {
        sealed.active = true;
        for (const listener of sealed.listeners) listener();
    }, []);
    return <>{children}</>;
}

/** Lets the `sealsSendsIn` answer land. */
async function settle(): Promise<void> {
    await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
    });
}

beforeEach(() => {
    sealed.active = true;
    sealed.answer = true;
    sealed.asked = [];
});

afterEach(cleanup);

describe("SealedNotice", () => {
    it("says the conversation is sealed once sends there are sealed", async () => {
        render(<SealedNotice channelId="c1" peer={null} />);
        await settle();
        expect(screen.getByText("sealedNotice.line")).toBeTruthy();
        expect(sealed.asked).toEqual(["c1"]);
    });

    it("shows nothing while sealed chat is off, and does not ask", async () => {
        sealed.active = false;
        const { container } = render(<SealedNotice channelId="c1" peer={null} />);
        await settle();
        expect(container.textContent).toBe("");
        expect(sealed.asked).toEqual([]);
    });

    // BUG-0232: a hydration mismatch renders the whole page again on the client, so the conversation
    // mounts in the same commit as the chat provider, and its effect runs before the provider's.
    it("asks once sealed chat turns on in the effect of the provider it was mounted with", async () => {
        sealed.active = false;
        render(
            <TurnsSealedChatOn>
                <SealedNotice channelId="c1" peer={null} />
            </TurnsSealedChatOn>
        );
        await settle();
        expect(sealed.asked).toEqual(["c1"]);
        expect(screen.getByText("sealedNotice.line")).toBeTruthy();
    });

    it("shows nothing in a conversation that still sends in the clear (held)", async () => {
        sealed.answer = false;
        const { container } = render(<SealedNotice channelId="c1" peer={null} />);
        await settle();
        expect(container.textContent).toBe("");
    });

    it("shows nothing when it cannot be told", async () => {
        sealed.answer = new Error("device unavailable");
        const { container } = render(<SealedNotice channelId="c1" peer={null} />);
        await settle();
        expect(container.textContent).toBe("");
    });

    it("asks again when the conversation on screen is sealed, and only for that one", async () => {
        sealed.answer = false;
        const { container } = render(<SealedNotice channelId="c1" peer={null} />);
        await settle();
        sealed.answer = true;
        act(() => {
            for (const listener of sealed.changed) listener("c2");
        });
        await settle();
        expect(container.textContent).toBe("");
        act(() => {
            for (const listener of sealed.changed) listener("c1");
        });
        await settle();
        expect(container.textContent).toContain("sealedNotice.line");
        expect(sealed.asked).toEqual(["c1", "c1"]);
    });

    it("does not carry one conversation's answer to the next", async () => {
        const { container, rerender } = render(<SealedNotice channelId="c1" peer={null} />);
        await settle();
        expect(container.textContent).toContain("sealedNotice.line");
        sealed.answer = false;
        rerender(<SealedNotice channelId="c2" peer={null} />);
        expect(container.textContent).toBe("");
        await settle();
        expect(container.textContent).toBe("");
    });

    it("opens the explainer with the safety number in a one-to-one", async () => {
        render(<SealedNotice channelId="c1" peer={{ id: "u2", name: "Ana" }} />);
        await settle();
        fireEvent.click(screen.getByRole("button"));
        expect(screen.getByText("sealedNotice.body")).toBeTruthy();
        expect(screen.getByText("safety number of Ana")).toBeTruthy();
        expect(screen.queryByText("sealedNotice.groupVerify")).toBeNull();
    });

    it("opens the explainer without a number in a group", async () => {
        render(<SealedNotice channelId="c1" peer={null} />);
        await settle();
        fireEvent.click(screen.getByRole("button"));
        expect(screen.getByText("sealedNotice.groupVerify")).toBeTruthy();
        expect(screen.queryByText(/safety number of/)).toBeNull();
    });
});

describe("SealedMark", () => {
    it("draws the lock only in a sealed conversation", async () => {
        const { container, rerender } = render(<SealedMark channelId="c1" peer={null} />);
        await settle();
        expect(screen.getByRole("button", { name: "sealedNotice.mark" })).toBeTruthy();
        sealed.answer = false;
        rerender(<SealedMark channelId="c2" peer={null} />);
        await settle();
        expect(container.innerHTML).toBe("");
    });
});
