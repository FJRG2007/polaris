// @vitest-environment jsdom

/**
 * Start and Stop in a server's own header land at once (BUG-0243).
 *
 * The header used to sit disabled, with the old state on its badge, for as long
 * as the stop took and a re-render of the page after it. Now the badge says
 * Stopping and the button flips on the press, and a refusal puts both back.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

let answerRunning: (value: { error?: string }) => void = () => undefined;
const runningAsked = vi.fn();
const refresh = vi.fn();

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh }) }));
vi.mock("@/components/i18n/i18n-provider", () => ({
    useTranslations: () => Object.assign((key: string) => key, { has: () => false })
}));
vi.mock("@/components/i18n/use-nav-label", () => ({ useNavLabel: () => (label: string) => label }));
vi.mock("@/app/(app)/apps/installed/[id]/use-runtime-log", () => ({
    useRuntimeLog: () => ({ log: "", refresh: vi.fn() })
}));
vi.mock("@/app/(app)/apps/installed/[id]/redeploy-note", () => ({ RedeployNote: () => null }));
vi.mock("@/components/app-extensions/installed-client", () => ({ AppSlotView: () => null }));
vi.mock("@/components/log-viewer", () => ({ LogViewer: () => null }));
vi.mock("@/components/transfer/transfer-button", () => ({ TransferButton: () => null }));
vi.mock("@/app/(app)/apps/marketplace/uninstall-dialog", () => ({ UninstallDialog: () => null }));
vi.mock("@/app/(app)/apps/installed/[id]/actions", () => ({
    setInstalledAppRunningAction: (id: string, running: boolean) => {
        runningAsked(id, running);
        return new Promise((resolve) => {
            answerRunning = resolve;
        });
    },
    redeployInstalledAppAction: async () => ({})
}));

const { InstalledAppDashboard } = await import(
    "@/app/(app)/apps/installed/[id]/installed-app-dashboard"
);
const { ToastProvider } = await import("@polaris/ui");

afterEach(() => {
    cleanup();
    runningAsked.mockClear();
    refresh.mockClear();
});

const APP = {
    id: "4f1c2a3b-5d6e-4f70-8a9b-0c1d2e3f4a5b",
    name: "Survival",
    catalogId: "minecraft",
    catalogName: "Minecraft",
    applicationId: "app-1",
    applicationStatus: "running",
    serverName: "node-0"
} as unknown as Parameters<typeof InstalledAppDashboard>[0]["app"];

function renderHeader() {
    render(
        <ToastProvider>
            <InstalledAppDashboard app={APP} settings={[]} />
        </ToastProvider>
    );
}

function button(name: string): HTMLButtonElement {
    return screen.getByRole("button", { name }) as HTMLButtonElement;
}

describe("power in the server header", () => {
    it("says Stopping on the press and settles when the stop goes through", async () => {
        renderHeader();
        expect(screen.getByText("status.running")).toBeTruthy();
        fireEvent.click(button("stop"));

        expect(screen.getByText("status.stopping")).toBeTruthy();
        expect(runningAsked).toHaveBeenCalledWith(APP.id, false);
        // The button already offers what comes next, and waits for this to finish.
        expect(button("start").disabled).toBe(true);

        await act(async () => answerRunning({}));
        await waitFor(() => expect(button("start").disabled).toBe(false));
        expect(refresh).toHaveBeenCalled();
    });

    it("puts the header back and says why when the stop is refused", async () => {
        renderHeader();
        fireEvent.click(button("stop"));
        expect(screen.getByText("status.stopping")).toBeTruthy();

        await act(async () => answerRunning({ error: "The machine is offline" }));

        expect(await screen.findByText("The machine is offline")).toBeTruthy();
        expect(screen.getByText("status.running")).toBeTruthy();
        expect(button("stop").disabled).toBe(false);
        expect(refresh).not.toHaveBeenCalled();
    });
});
