// @vitest-environment jsdom

/**
 * The QR beside the password form keeps a live code on screen by itself.
 *
 * Reported (BUG-0098): the code never loaded, or loaded, ran out and never came
 * back. An open that failed once left the panel on a skeleton forever, a code
 * that ran out waited for a button, and polls on a fixed interval piled up
 * behind a slow link. These drive the panel through each of those.
 */

import { MessagesWrapper } from "../setup/i18n";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renewDelayMs, retryDelayMs } from "../../src/app/oauth/login/qr-schedule";

type Code = {
    url: string;
    userCode: string;
    deviceCode: string;
    expiresAt: string;
    lifetimeMs: number;
    pollMs: number;
};

let opened = 0;
function code(): Code {
    opened += 1;
    return {
        url: `https://polaris.example.com/account/scan?code=CODE${opened}`,
        userCode: `ABCD000${opened}`,
        deviceCode: `device-${opened}`,
        expiresAt: new Date(Date.now() + 120_000).toISOString(),
        lifetimeMs: 120_000,
        pollMs: 3_000
    };
}

const startQrSignIn = vi.fn(async (): Promise<{ code?: Code; error?: string }> => ({ code: code() }));
const pollQrSignIn = vi.fn(async (_deviceCode: string): Promise<string> => "pending");
vi.mock("../../src/app/oauth/login/actions", () => ({
    startQrSignIn,
    pollQrSignIn,
    pollQrSignInWithKeys: vi.fn()
}));
const landAfterSignIn = vi.fn();
vi.mock("../../src/app/oauth/login/post-login-target", () => ({ landAfterSignIn }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }) }));

const { QrSignInPanel } = await import("../../src/app/oauth/login/qr-panel");

async function advance(ms: number) {
    await act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
    });
}

async function show() {
    render(
        <MessagesWrapper>
            <QrSignInPanel />
        </MessagesWrapper>
    );
    await advance(0);
}

/** The user code under the QR, as the panel groups it. */
const shown = (n: number) => screen.queryByText(`ABCD-000${n}`);

beforeEach(() => {
    vi.useFakeTimers();
    opened = 0;
    startQrSignIn.mockReset().mockImplementation(async () => ({ code: code() }));
    pollQrSignIn.mockReset().mockImplementation(async () => "pending");
    landAfterSignIn.mockReset();
    window.matchMedia = ((query: string) => ({
        matches: true,
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined
    })) as unknown as typeof window.matchMedia;
});

afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe("the sign-in QR", () => {
    it("retries an open that failed instead of staying on a skeleton", async () => {
        startQrSignIn.mockRejectedValueOnce(new TypeError("Failed to fetch"));
        await show();
        expect(shown(1)).toBeNull();
        expect(screen.getByText("Reconnecting...")).toBeTruthy();
        await advance(retryDelayMs(1));
        expect(shown(1)).toBeTruthy();
        expect(screen.queryByText("Reconnecting...")).toBeNull();
    });

    it("keeps the code's line while the code is on its way, so the form beside it does not move (BUG-0568)", async () => {
        let answer: (result: { code?: Code }) => void = () => undefined;
        startQrSignIn.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
        await show();
        const lines = () => document.querySelectorAll("p").length;
        const before = lines();
        expect(shown(1)).toBeNull();
        answer({ code: code() });
        await advance(0);
        expect(shown(1)).toBeTruthy();
        expect(lines()).toBe(before);
    });

    it("opens the next code by itself when the server says this one ran out", async () => {
        await show();
        expect(shown(1)).toBeTruthy();
        pollQrSignIn.mockResolvedValueOnce("expired");
        await advance(3_500);
        expect(startQrSignIn).toHaveBeenCalledTimes(2);
        expect(shown(2)).toBeTruthy();
    });

    it("renews a code before its end even when no poll gets through", async () => {
        await show();
        pollQrSignIn.mockRejectedValue(new TypeError("Failed to fetch"));
        await advance(renewDelayMs(120_000));
        expect(startQrSignIn).toHaveBeenCalledTimes(2);
        expect(shown(2)).toBeTruthy();
    });

    it("never has two polls in flight behind a slow link", async () => {
        let answer: (status: string) => void = () => undefined;
        pollQrSignIn.mockImplementation(() => new Promise<string>((resolve) => (answer = resolve)));
        await show();
        await advance(30_000);
        expect(pollQrSignIn).toHaveBeenCalledTimes(1);
        await act(async () => answer("approved"));
        expect(landAfterSignIn).toHaveBeenCalledTimes(1);
    });

    it("parks a code that ran out in a hidden tab and renews it when looked at", async () => {
        await show();
        Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
        pollQrSignIn.mockResolvedValueOnce("expired");
        await advance(3_500);
        expect(startQrSignIn).toHaveBeenCalledTimes(1);
        expect(screen.getByText("This code has expired.")).toBeTruthy();
        Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
        await act(async () => {
            document.dispatchEvent(new Event("visibilitychange"));
        });
        await advance(0);
        expect(shown(2)).toBeTruthy();
    });
});
