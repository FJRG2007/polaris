// @vitest-environment jsdom

/**
 * The Polaris Cloud card: a Link button before anything, a link that finishes by
 * itself while it waits (the code form one click away, and the only way on a
 * service that cannot be asked), and once
 * linked the address, what it points at, the certificate and the game servers -
 * each with something to copy.
 */

import type { ReactElement } from "react";
import { MessagesWrapper } from "../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CloudView } from "@/lib/polaris-cloud/service";
import { cleanup, fireEvent, render as draw, screen, waitFor } from "@testing-library/react";

const completeCloudLinkAction = vi.fn();
const pollCloudLinkAction = vi.fn();
vi.mock("@/app/(app)/admin/domains/cloud-actions", () => ({
    startCloudLinkAction: vi.fn(),
    completeCloudLinkAction,
    pollCloudLinkAction,
    cancelCloudLinkAction: vi.fn(),
    unlinkCloudAction: vi.fn(),
    refreshCloudAction: vi.fn()
}));
let search = new URLSearchParams();
vi.mock("next/navigation", () => ({ useSearchParams: () => search }));

const { CloudCard } = await import("@/app/(app)/admin/domains/cloud-card");

const render = (ui: ReactElement) => draw(ui, { wrapper: MessagesWrapper });

afterEach(() => {
    vi.useRealTimers();
    pollCloudLinkAction.mockReset();
    search = new URLSearchParams();
    cleanup();
    vi.unstubAllGlobals();
    globalThis.localStorage?.clear?.();
});

const UNLINKED: CloudView = {
    state: "unlinked",
    edition: "full",
    pending: null,
    hostname: null,
    linkedAt: null,
    plan: null,
    published: false,
    suspended: null,
    addresses: { ipv4: null, ipv6: null },
    lastHeartbeatAt: null,
    error: null,
    warnings: [],
    certificate: { expiresAt: null, error: null, retryAt: null },
    gamesApp: true,
    games: [],
    gamesError: null
};

const PENDING: CloudView = {
    ...UNLINKED,
    state: "pending",
    pending: {
        authorizeUrl: "https://panel.example/link?request=1",
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
        redirect: false
    }
};

function serve(view: CloudView) {
    vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(JSON.stringify(view), { status: 200 }))
    );
}

describe("Polaris Cloud card", () => {
    it("offers to link when nothing is linked", async () => {
        serve(UNLINKED);
        render(<CloudCard />);
        expect(await screen.findByRole("button", { name: "Link" })).toBeTruthy();
    });

    it("says who gives names out when the account has none, after the approval came back", async () => {
        search = new URLSearchParams("cloud=unassigned");
        serve(UNLINKED);
        render(<CloudCard />);
        expect((await screen.findByRole("status")).textContent).toMatch(
            /Names are given out by whoever runs Polaris Cloud/
        );
        expect(screen.getByRole("button", { name: "Link" })).toBeTruthy();
    });

    it("takes the code on request while a link waits, and holds Finish until it is whole", async () => {
        serve(PENDING);
        pollCloudLinkAction.mockResolvedValue({
            view: null,
            error: null,
            poll: { state: "pending", intervalSeconds: 5 }
        });
        completeCloudLinkAction.mockResolvedValue({ view: null, error: null });
        render(<CloudCard />);
        expect(await screen.findByText("Waiting for your approval...")).toBeTruthy();
        expect(
            screen.getByText("Open the approval page again").closest("a")?.getAttribute("href")
        ).toBe("https://panel.example/link?request=1");
        expect(screen.queryByRole("textbox")).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "Have a code?" }));
        const finish = screen.getByRole("button", { name: "Finish linking" });
        expect(finish.getAttribute("aria-disabled")).toBe("true");
        const input = screen.getByRole("textbox");
        fireEvent.change(input, { target: { value: "abcd-2345-efgh" } });
        expect(finish.getAttribute("aria-disabled")).toBe("false");
        fireEvent.click(finish);
        await waitFor(() =>
            expect(completeCloudLinkAction).toHaveBeenCalledWith({ code: "ABCD2345EFGH" })
        );
    });

    it("finishes by itself once the link is approved", async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const linked: CloudView = {
            ...UNLINKED,
            state: "linked",
            hostname: "myhome.onpolaris.app",
            linkedAt: new Date().toISOString(),
            plan: "free"
        };
        // The status route answers what the server holds: pending until the check
        // comes back approved, linked after - so the card's own background refresh
        // cannot land late and put the waiting state back.
        let current: CloudView = PENDING;
        vi.stubGlobal(
            "fetch",
            vi.fn(async () => new Response(JSON.stringify(current), { status: 200 }))
        );
        pollCloudLinkAction.mockResolvedValueOnce({
            view: null,
            error: null,
            poll: { state: "pending", intervalSeconds: 1 }
        });
        pollCloudLinkAction.mockImplementationOnce(async () => {
            current = linked;
            return { view: linked, error: null, poll: { state: "linked" } };
        });
        render(<CloudCard />);
        await screen.findByText("Waiting for your approval...");
        await vi.advanceTimersByTimeAsync(3_000);
        expect(pollCloudLinkAction).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(3_000);
        expect(await screen.findByText("https://myhome.onpolaris.app")).toBeTruthy();
        expect(pollCloudLinkAction).toHaveBeenCalledTimes(2);
    });

    it("opens the code form when the service cannot be asked", async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        serve(PENDING);
        pollCloudLinkAction.mockResolvedValue({
            view: null,
            error: null,
            poll: { state: "unsupported" }
        });
        render(<CloudCard />);
        await screen.findByText("Waiting for your approval...");
        await vi.advanceTimersByTimeAsync(3_000);
        expect(await screen.findByRole("textbox")).toBeTruthy();
        expect(screen.queryByText("Waiting for your approval...")).toBeNull();
        expect(screen.getByText(/type the code it shows here/)).toBeTruthy();
        await vi.advanceTimersByTimeAsync(10_000);
        expect(pollCloudLinkAction).toHaveBeenCalledTimes(1);
    });

    it("stops asking once the request expires", async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        serve({
            ...PENDING,
            pending: { ...PENDING.pending!, expiresAt: new Date(Date.now() + 5_000).toISOString() }
        });
        pollCloudLinkAction.mockResolvedValue({
            view: null,
            error: null,
            poll: { state: "pending", intervalSeconds: 1 }
        });
        render(<CloudCard />);
        await screen.findByText("Waiting for your approval...");
        await vi.advanceTimersByTimeAsync(60_000);
        expect(pollCloudLinkAction.mock.calls.length).toBeLessThanOrEqual(2);
        const settled = pollCloudLinkAction.mock.calls.length;
        await vi.advanceTimersByTimeAsync(60_000);
        expect(pollCloudLinkAction).toHaveBeenCalledTimes(settled);
    });

    it("waits while the tab is hidden and asks again when it is back", async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        serve(PENDING);
        pollCloudLinkAction.mockResolvedValue({
            view: null,
            error: null,
            poll: { state: "pending", intervalSeconds: 1 }
        });
        const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
        render(<CloudCard />);
        await screen.findByText("Waiting for your approval...");
        await vi.advanceTimersByTimeAsync(30_000);
        expect(pollCloudLinkAction).not.toHaveBeenCalled();
        visibility.mockReturnValue("visible");
        document.dispatchEvent(new Event("visibilitychange"));
        await vi.advanceTimersByTimeAsync(0);
        expect(pollCloudLinkAction).toHaveBeenCalledTimes(1);
        visibility.mockRestore();
    });

    it("says why when the request is declined", async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        serve(PENDING);
        pollCloudLinkAction.mockResolvedValue({
            view: null,
            error: "The link was declined.",
            poll: { state: "closed", message: "declined", code: "access_denied" }
        });
        render(<CloudCard />);
        await screen.findByText("Waiting for your approval...");
        await vi.advanceTimersByTimeAsync(3_000);
        expect(await screen.findByText("The link was declined.")).toBeTruthy();
        await vi.advanceTimersByTimeAsync(10_000);
        expect(pollCloudLinkAction).toHaveBeenCalledTimes(1);
    });

    it("shows the address, what it points at and the game servers once linked", async () => {
        serve({
            ...UNLINKED,
            state: "linked",
            hostname: "myhome.onpolaris.app",
            linkedAt: new Date().toISOString(),
            plan: "free",
            published: true,
            addresses: { ipv4: "203.0.113.7", ipv6: null },
            lastHeartbeatAt: new Date().toISOString(),
            certificate: {
                expiresAt: new Date(Date.now() + 80 * 86_400_000).toISOString(),
                error: null,
                retryAt: null
            },
            games: [
                { label: "survival", port: 25570, hostname: "survival.mc.myhome.onpolaris.app" }
            ]
        });
        render(<CloudCard />);
        const address = await screen.findByText("https://myhome.onpolaris.app");
        expect(address.closest("a")?.getAttribute("href")).toBe("https://myhome.onpolaris.app");
        expect(screen.getByText("Active")).toBeTruthy();
        expect(screen.getByText("203.0.113.7")).toBeTruthy();
        expect(screen.getByText("survival.mc.myhome.onpolaris.app")).toBeTruthy();
        expect(screen.getByRole("button", { name: "Unlink server" })).toBeTruthy();
    });

    it("says nothing about game servers when the Game servers app is not installed", async () => {
        serve({
            ...UNLINKED,
            state: "linked",
            hostname: "myhome.onpolaris.app",
            linkedAt: new Date().toISOString(),
            plan: "free",
            published: true,
            gamesApp: false,
            games: [
                { label: "survival", port: 25570, hostname: "survival.mc.myhome.onpolaris.app" }
            ]
        });
        render(<CloudCard />);
        await screen.findByText("https://myhome.onpolaris.app");
        expect(screen.queryByText("survival.mc.myhome.onpolaris.app")).toBeNull();
        expect(document.body.textContent?.toLowerCase()).not.toContain("game");
    });

    it("says when the account unlinked this server, and offers to link again", async () => {
        serve({ ...UNLINKED, state: "revoked", hostname: "myhome.onpolaris.app" });
        render(<CloudCard />);
        expect(await screen.findByRole("button", { name: "Link again" })).toBeTruthy();
        expect(screen.getByText(/unlinked from your account/)).toBeTruthy();
    });
});
