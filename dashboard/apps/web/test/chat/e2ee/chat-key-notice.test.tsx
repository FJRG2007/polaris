// @vitest-environment jsdom

/**
 * The chat key line above the composer (BUG-0295). Pinned here: the missing-key
 * line shows only in a sealed conversation that has messages waiting on this
 * device - never in a plain one, never in a sealed one with nothing locked -
 * and Unlock opens a dialog in place with whatever opens the key (password,
 * recovery code), never a link away to Account > Security. The device holding
 * the key asks for the password when the account has no password lock yet.
 *
 * In convenient mode, while this browser's request to the account's other
 * devices is open, the line says the messages open by themselves and offers
 * the other ways second, with no Unlock to press first (BUG-0307).
 */

import type { KitStatus } from "@/lib/chat/e2ee/recovery-kit-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const fake = vi.hoisted(() => ({
    status: { kind: "none" } as KitStatus,
    keyMissing: true,
    waitingIn: new Set<string>(),
    restored: [] as string[],
    unlocked: [] as string[],
    locked: [] as string[],
    unlockAnswer: "unlocked" as string,
    lockAnswer: "unlocked" as string,
    request: { kind: "none" } as
        | { kind: "none" }
        | { kind: "asking" }
        | { kind: "kept" }
        | { kind: "denied" }
        | { kind: "waiting"; mode: "convenient" | "strict"; code: string; otherSessions: number }
}));

vi.mock("@/components/device-key-handover", () => ({
    useKeyRequest: () => fake.request,
    KeyRequestLine: () => null
}));

vi.mock("@/lib/chat/e2ee/sealed-chat", () => ({
    sealedKeyMissingHere: () => fake.keyMissing,
    onSealedKeyHere: () => () => undefined,
    sealedWaitingIn: (channelId: string) => fake.waitingIn.has(channelId),
    onSealedWaiting: () => () => undefined
}));
vi.mock("@/lib/chat/e2ee/recovery-kit-client", () => ({
    kitStatus: async () => fake.status,
    wasPrompted: () => false,
    markPrompted: () => undefined,
    restoreWithCode: async (code: string) => {
        fake.restored.push(code);
        return "restored";
    }
}));
vi.mock("@/lib/chat/e2ee/account-key-client", () => ({
    unlockWithPassword: async (password: string) => {
        fake.unlocked.push(password);
        return fake.unlockAnswer;
    },
    unlockWithPasskey: async () => "unavailable",
    lockWithPassword: async (password: string) => {
        fake.locked.push(password);
        return fake.lockAnswer;
    }
}));
vi.mock("@/components/i18n/i18n-provider", () => ({ useTranslations: () => (key: string) => key }));

const { ChatKeyNotice } = await import("@/app/(app)/chat/chat-key-notice");

const locks = (over: Partial<{ password: boolean; passkey: boolean; adopted: boolean }> = {}) => ({
    password: false,
    passkey: false,
    adopted: true,
    ...over
});
const missing = (over: Partial<Extract<KitStatus, { kind: "missing" }>> = {}): KitStatus => ({
    kind: "missing",
    userId: "u1",
    email: null,
    saved: false,
    locks: locks(),
    ...over
});

async function settle(): Promise<void> {
    await act(async () => {
        for (let turn = 0; turn < 6; turn++) await Promise.resolve();
    });
}

beforeEach(() => {
    fake.status = missing({ saved: true });
    fake.keyMissing = true;
    fake.waitingIn = new Set(["sealed-1"]);
    fake.restored = [];
    fake.unlocked = [];
    fake.locked = [];
    fake.unlockAnswer = "unlocked";
    fake.lockAnswer = "unlocked";
    fake.request = { kind: "none" };
});

afterEach(cleanup);

describe("the missing-key line (BUG-0295)", () => {
    it("shows in a sealed conversation with messages waiting on this device", async () => {
        render(<ChatKeyNotice channelId="sealed-1" sealed />);
        await settle();
        expect(screen.getByText("chatKeyNotice.missingBody")).toBeTruthy();
    });

    it("never shows in a conversation that is not sealed, whatever the account's key", async () => {
        fake.waitingIn = new Set(["plain-1"]);
        render(<ChatKeyNotice channelId="plain-1" sealed={false} />);
        await settle();
        expect(screen.queryByText("chatKeyNotice.missingBody")).toBeNull();
    });

    it("never shows in a sealed conversation where nothing is waiting here", async () => {
        render(<ChatKeyNotice channelId="sealed-2" sealed />);
        await settle();
        expect(screen.queryByText("chatKeyNotice.missingBody")).toBeNull();
    });

    it("unlocks with the recovery code in a dialog, with no link away from the chat", async () => {
        const { container } = render(<ChatKeyNotice channelId="sealed-1" sealed />);
        await settle();
        expect(container.querySelector("a[href*='/account/security']")).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "chatKeyNotice.unlock" }));
        await settle();
        const dialog = screen.getByRole("dialog");
        expect(dialog.textContent).toContain("chatKeyNotice.unlockTitle");
        fireEvent.change(screen.getByLabelText("chatKeyNotice.codeLabel"), {
            target: { value: "ABCD-EFGH" }
        });
        fireEvent.click(screen.getAllByRole("button", { name: "chatKeyNotice.unlock" }).at(-1)!);
        await settle();
        expect(fake.restored).toEqual(["ABCD-EFGH"]);
        expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("offers the password first when it opens the key, and says when it is wrong", async () => {
        fake.status = missing({ saved: true, locks: locks({ password: true }) });
        fake.unlockAnswer = "wrong";
        render(<ChatKeyNotice channelId="sealed-1" sealed />);
        await settle();
        fireEvent.click(screen.getByRole("button", { name: "chatKeyNotice.unlock" }));
        await settle();
        fireEvent.change(screen.getByLabelText("chatKeyNotice.passwordLabel"), {
            target: { value: "hunter2hunter2" }
        });
        fireEvent.click(screen.getAllByRole("button", { name: "chatKeyNotice.unlock" }).at(-1)!);
        await settle();
        expect(fake.unlocked).toEqual(["hunter2hunter2"]);
        expect(screen.getByRole("alert").textContent).toBe("chatKeyNotice.wrongPassword");
        expect(screen.getByRole("button", { name: "chatKeyNotice.useCode" })).toBeTruthy();
    });

    it("says what to do on the other device when nothing here can open the key", async () => {
        fake.status = missing();
        render(<ChatKeyNotice channelId="sealed-1" sealed />);
        await settle();
        fireEvent.click(screen.getByRole("button", { name: "chatKeyNotice.unlock" }));
        await settle();
        expect(screen.getByText("chatKeyNotice.noLockBody")).toBeTruthy();
        expect(screen.queryByLabelText("chatKeyNotice.passwordLabel")).toBeNull();
    });
});

describe("a new device in convenient mode (BUG-0307)", () => {
    const waiting = (otherSessions = 1, mode: "convenient" | "strict" = "convenient") => ({
        kind: "waiting" as const,
        mode,
        code: "1234 5678 9012",
        otherSessions
    });

    it("says the messages open by themselves while another device is asked, with nothing to press first", async () => {
        fake.request = waiting();
        render(<ChatKeyNotice channelId="sealed-1" sealed />);
        await settle();
        const line = screen.getByRole("status");
        expect(line.textContent).toContain("chatKeyNotice.waitingBody");
        expect(line.getAttribute("aria-busy")).toBe("true");
        expect(screen.queryByText("chatKeyNotice.missingBody")).toBeNull();
        expect(screen.queryByRole("button", { name: "chatKeyNotice.unlock" })).toBeNull();
        expect(screen.queryByRole("button", { name: "chatKeyNotice.later" })).toBeNull();
    });

    it("says the same while the first ask is still on its way, never that the history is locked", async () => {
        fake.request = { kind: "asking" };
        render(<ChatKeyNotice channelId="sealed-1" sealed />);
        await settle();
        expect(screen.getByText("chatKeyNotice.waitingBody")).toBeTruthy();
        expect(screen.queryByText("chatKeyNotice.missingBody")).toBeNull();
    });

    it("says the same once the key was kept and the rows are still opening, never that the history is locked", async () => {
        fake.request = { kind: "kept" };
        render(<ChatKeyNotice channelId="sealed-1" sealed />);
        await settle();
        expect(screen.getByText("chatKeyNotice.waitingBody")).toBeTruthy();
        expect(screen.queryByText("chatKeyNotice.missingBody")).toBeNull();
        expect(screen.queryByRole("button", { name: "chatKeyNotice.unlock" })).toBeNull();
    });

    it("keeps the password and recovery code as another way", async () => {
        fake.request = waiting();
        fake.status = missing({ saved: true, locks: locks({ password: true }) });
        render(<ChatKeyNotice channelId="sealed-1" sealed />);
        await settle();
        fireEvent.click(screen.getByRole("button", { name: "chatKeyNotice.otherWay" }));
        await settle();
        fireEvent.change(screen.getByLabelText("chatKeyNotice.passwordLabel"), {
            target: { value: "hunter2hunter2" }
        });
        fireEvent.click(screen.getAllByRole("button", { name: "chatKeyNotice.unlock" }).at(-1)!);
        await settle();
        expect(fake.unlocked).toEqual(["hunter2hunter2"]);
    });

    it("offers no other way when this device has none", async () => {
        fake.request = waiting();
        fake.status = missing();
        render(<ChatKeyNotice channelId="sealed-1" sealed />);
        await settle();
        expect(screen.getByText("chatKeyNotice.waitingBody")).toBeTruthy();
        expect(screen.queryByRole("button")).toBeNull();
    });

    it("says to sign in elsewhere when no other device of the account is signed in and nothing here opens the key", async () => {
        fake.request = waiting(0);
        fake.status = missing();
        render(<ChatKeyNotice channelId="sealed-1" sealed />);
        await settle();
        expect(screen.getByText("chatKeyNotice.noDeviceBody")).toBeTruthy();
        expect(screen.getByRole("status").getAttribute("aria-busy")).toBeNull();
    });

    it("offers Unlock first, with the recovery code, when no other device is signed in and a kit is saved", async () => {
        fake.request = waiting(0);
        fake.status = missing({ saved: true });
        render(<ChatKeyNotice channelId="sealed-1" sealed />);
        await settle();
        expect(screen.getByText("chatKeyNotice.noDeviceUnlockBody")).toBeTruthy();
        expect(screen.queryByText("chatKeyNotice.noDeviceBody")).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "chatKeyNotice.unlock" }));
        await settle();
        expect(screen.getByLabelText("chatKeyNotice.codeLabel")).toBeTruthy();
    });

    it("keeps Unlock in strict mode, where the code is compared in its dialog", async () => {
        fake.request = waiting(1, "strict");
        render(<ChatKeyNotice channelId="sealed-1" sealed />);
        await settle();
        expect(screen.getByText("chatKeyNotice.missingBody")).toBeTruthy();
        expect(screen.getByRole("button", { name: "chatKeyNotice.unlock" })).toBeTruthy();
    });
});

describe("the device that holds the key (BUG-0295)", () => {
    it("asks for the password once when the account has no password lock, and seals it", async () => {
        fake.status = { kind: "held", userId: "u1", email: null, saved: true, locks: locks() };
        render(<ChatKeyNotice channelId="sealed-1" sealed />);
        await settle();
        expect(screen.getByText("chatKeyNotice.lockBody")).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "chatKeyNotice.lockAction" }));
        await settle();
        fireEvent.change(screen.getByLabelText("chatKeyNotice.passwordLabel"), {
            target: { value: "hunter2hunter2" }
        });
        fireEvent.click(
            screen.getAllByRole("button", { name: "chatKeyNotice.lockAction" }).at(-1)!
        );
        await settle();
        expect(fake.locked).toEqual(["hunter2hunter2"]);
        expect(screen.queryByText("chatKeyNotice.lockBody")).toBeNull();
    });

    it("asks nothing once a password lock exists and the kit is saved", async () => {
        fake.status = {
            kind: "held",
            userId: "u1",
            email: null,
            saved: true,
            locks: locks({ password: true })
        };
        const { container } = render(<ChatKeyNotice channelId="sealed-1" sealed />);
        await settle();
        expect(container.textContent).toBe("");
    });
});
