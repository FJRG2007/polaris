// @vitest-environment jsdom
/** A helper's nine boxes: a pasted code connects by itself, once. */

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const redeem = vi.fn(async () => ({ ok: false, error: "no" }));

vi.mock("@polaris/app-host/client", () => ({
    hostUi: {
        appUrl: { useAppUrl: () => "https://polaris.example" },
        i18nProvider: { useLocale: () => "en-US" },
        runAction: { runAction: async (call: () => Promise<unknown>) => await call() }
    }
}));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams() }));
vi.mock("../../../remote-desktops/src/actions/support", () => ({
    redeemSupportCodeAction: redeem,
    createSupportCodeAction: vi.fn(),
    endSupportSessionAction: vi.fn()
}));
vi.mock("../../../remote-desktops/src/screens/support-view", () => ({ SupportView: () => null }));

const { HelpScreen } = await import("../../../remote-desktops/src/screens/help-screen");

afterEach(cleanup);

describe("entering a code", () => {
    it("submits when the ninth digit lands from a paste", async () => {
        render(<HelpScreen />);
        const box = screen.getByRole("textbox") as HTMLInputElement;
        await act(async () => {
            fireEvent.paste(box, { clipboardData: { getData: () => "123 456 789" } });
            await new Promise((done) => setTimeout(done, 20));
        });
        expect(redeem).toHaveBeenCalledTimes(1);
        expect(redeem).toHaveBeenCalledWith({ rendezvous: "1234" });
    });
});
