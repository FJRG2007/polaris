// @vitest-environment jsdom

/**
 * The Polaris Cloud card: a Link button before anything, the paste-a-code step
 * while a link waits (with the button held until the code is whole), and once
 * linked the address, what it points at, the certificate and the game servers -
 * each with something to copy.
 */

import type { ReactElement } from "react";
import { MessagesWrapper } from "../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CloudView } from "@/lib/polaris-cloud/service";
import { cleanup, fireEvent, render as draw, screen, waitFor } from "@testing-library/react";

const completeCloudLinkAction = vi.fn();
vi.mock("@/app/(app)/admin/domains/cloud-actions", () => ({
    startCloudLinkAction: vi.fn(),
    completeCloudLinkAction,
    cancelCloudLinkAction: vi.fn(),
    unlinkCloudAction: vi.fn(),
    refreshCloudAction: vi.fn()
}));
let search = new URLSearchParams();
vi.mock("next/navigation", () => ({ useSearchParams: () => search }));

const { CloudCard } = await import("@/app/(app)/admin/domains/cloud-card");

const render = (ui: ReactElement) => draw(ui, { wrapper: MessagesWrapper });

afterEach(() => {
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
    games: [],
    gamesError: null
};

function serve(view: CloudView) {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(view), { status: 200 })));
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
        expect((await screen.findByRole("status")).textContent).toMatch(/Names are given out by whoever runs Polaris Cloud/);
        expect(screen.getByRole("button", { name: "Link" })).toBeTruthy();
    });

    it("asks for the code while a link waits, and holds Finish until it is whole", async () => {
        serve({
            ...UNLINKED,
            state: "pending",
            pending: {
                authorizeUrl: "https://panel.example/link?request=1",
                expiresAt: new Date(Date.now() + 600_000).toISOString(),
                redirect: false
            }
        });
        completeCloudLinkAction.mockResolvedValue({ view: null, error: null });
        render(<CloudCard />);
        const finish = await screen.findByRole("button", { name: "Finish linking" });
        expect(finish.getAttribute("aria-disabled")).toBe("true");
        expect(screen.getByText("Open the approval page again").closest("a")?.getAttribute("href")).toBe(
            "https://panel.example/link?request=1"
        );
        const input = screen.getByPlaceholderText("XXXX-XXXX-XXXX");
        fireEvent.change(input, { target: { value: "abcd-2345-efgh" } });
        expect(finish.getAttribute("aria-disabled")).toBe("false");
        fireEvent.click(finish);
        await waitFor(() => expect(completeCloudLinkAction).toHaveBeenCalledWith({ code: "ABCD-2345-EFGH" }));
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
            certificate: { expiresAt: new Date(Date.now() + 80 * 86_400_000).toISOString(), error: null, retryAt: null },
            games: [{ label: "survival", port: 25570, hostname: "survival.mc.myhome.onpolaris.app" }]
        });
        render(<CloudCard />);
        const address = await screen.findByText("https://myhome.onpolaris.app");
        expect(address.closest("a")?.getAttribute("href")).toBe("https://myhome.onpolaris.app");
        expect(screen.getByText("Active")).toBeTruthy();
        expect(screen.getByText("203.0.113.7")).toBeTruthy();
        expect(screen.getByText("survival.mc.myhome.onpolaris.app")).toBeTruthy();
        expect(screen.getByRole("button", { name: "Unlink server" })).toBeTruthy();
    });

    it("says when the account unlinked this server, and offers to link again", async () => {
        serve({ ...UNLINKED, state: "revoked", hostname: "myhome.onpolaris.app" });
        render(<CloudCard />);
        expect(await screen.findByRole("button", { name: "Link again" })).toBeTruthy();
        expect(screen.getByText(/unlinked from your account/)).toBeTruthy();
    });
});
