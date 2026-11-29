// @vitest-environment jsdom

/**
 * Switching account from an app's block page (`/oauth/switch`, BUG-0109).
 *
 * A browser holding several accounts reached an app with one it does not admit, and the
 * block page offered no way to the others. What is held here: the page only ever sends
 * anybody back to an address this instance routes (never an open redirect), it lists
 * the other accounts by name and session id only, a browser with nothing to switch to
 * goes straight to adding one, and a switch makes the chosen account active and goes
 * back through `/edge/authorize`, where the app's rule is decided again.
 */

import { MessagesWrapper } from "../setup/i18n";
import { safeRedirect } from "@/lib/safe-redirect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const state = vi.hoisted(() => ({
    routed: new Set<string>(),
    session: null as null | { id: string; sessionId: string; name: string },
    accounts: [] as {
        sessionId: string;
        userId: string;
        name: string;
        email: string;
        token: string;
        active: boolean;
    }[]
}));

class Redirected extends Error {
    constructor(readonly to: string) {
        super(`redirect ${to}`);
    }
}

vi.mock("next/navigation", () => ({
    redirect: (to: string) => {
        throw new Redirected(to);
    }
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/auth", () => ({ auth: {} }));
vi.mock("@/lib/session", () => ({ resolveSession: async () => state.session }));
vi.mock("@/lib/deploy-service", () => ({
    deployAppIdForHost: async (host: string) => (state.routed.has(host) ? "app-1" : null)
}));
vi.mock("@polaris/auth", () => ({
    MAX_DEVICE_ACCOUNTS: 5,
    deviceAccountRoom: (count: number) => Math.max(0, 5 - count),
    listDeviceAccounts: async () => state.accounts
}));
const switchAccountAction = vi.fn(async (_id: unknown): Promise<{ error?: string }> => ({}));
vi.mock("@/app/device-account-actions", () => ({ switchAccountAction }));
const leaveAccount = vi.fn(async (_target: string) => undefined);
vi.mock("@/lib/account-switch", () => ({ leaveAccount }));

const { parseEdgeTarget, routedEdgeTarget, edgeAddAccountPath, edgeSwitchPath } = await import(
    "@/lib/edge-switch"
);
const { default: SwitchAccountPage } = await import("@/app/oauth/switch/page");
const { SwitchView } = await import("@/app/oauth/switch/switch-view");

const APP = "https://shop.example.com/orders?id=7";
const AUTHORIZE = `/edge/authorize?redirect=${encodeURIComponent(APP)}`;

function account(id: string, name: string, active = false) {
    return {
        sessionId: id,
        userId: `user-${name.toLowerCase()}`,
        name,
        email: `${name.toLowerCase()}@example.com`,
        token: `secret-token-${id}`,
        active
    };
}

/** Run the page for a `redirect`, and say where it sent the browser, if anywhere. */
async function open(redirect: unknown): Promise<{ to: string } | { element: unknown }> {
    try {
        const element = await SwitchAccountPage({
            searchParams: Promise.resolve({ redirect: redirect as string })
        });
        return { element };
    } catch (error) {
        if (error instanceof Redirected) return { to: error.to };
        throw error;
    }
}

beforeEach(() => {
    state.routed = new Set(["shop.example.com"]);
    state.session = { id: "user-ana", sessionId: "s-ana", name: "Ana" };
    state.accounts = [account("s-ana", "Ana", true), account("s-bea", "Bea")];
    switchAccountAction.mockClear();
    leaveAccount.mockClear();
});

afterEach(cleanup);

describe("the target", () => {
    it.each([
        ["a relative path", "/orders"],
        ["a protocol-relative address", "//evil.example.net/"],
        ["a script", "javascript:alert(1)"],
        ["data", "data:text/html,<script>alert(1)</script>"],
        ["an empty value", ""],
        ["several values", ["https://shop.example.com/", "https://evil.example.net/"]],
        ["an address too long to be one", `https://shop.example.com/${"a".repeat(5000)}`]
    ])("is refused when it is %s", async (_label, raw) => {
        expect(parseEdgeTarget(raw)).toBeNull();
        expect(await open(raw)).toEqual({ to: "/" });
    });

    it.each([
        "https://evil.example.net/",
        "https://shop.example.com.evil.example.net/",
        "https://evil.example.net/?u=https://shop.example.com/"
    ])("is refused when no app of this instance answers on it: %s", async (raw) => {
        expect(await routedEdgeTarget(raw)).toBeNull();
        expect(await open(raw)).toEqual({ to: "/" });
    });

    it("keeps every way back on the dashboard's own origin", () => {
        const add = new URL(edgeAddAccountPath(APP), "https://polaris.example.com");
        expect(add.pathname).toBe("/oauth/login");
        expect(add.searchParams.get("add")).toBe("1");
        for (const key of ["redirect", "back"]) {
            const back = add.searchParams.get(key);
            expect(back).toBe(AUTHORIZE);
            // What the sign-in page follows is what was written.
            expect(safeRedirect(back)).toBe(back);
        }
        expect(edgeSwitchPath(APP)).toBe(`/oauth/switch?redirect=${encodeURIComponent(APP)}`);
    });
});

describe("the page", () => {
    it("sends a browser that has signed out to the ordinary sign-in, back to the app", async () => {
        state.session = null;
        const result = await open(APP);
        expect(result).toEqual({ to: `/oauth/login?redirect=${encodeURIComponent(AUTHORIZE)}` });
    });

    it("goes straight to adding an account when this is the only one", async () => {
        state.accounts = [account("s-ana", "Ana", true)];
        expect(await open(APP)).toEqual({ to: edgeAddAccountPath(APP) });
    });

    it("lists the other accounts by name and session id, never a token", async () => {
        state.accounts = [account("s-ana", "Ana", true), account("s-bea", "Bea"), account("s-cy", "Cy")];
        const result = await open(APP);
        expect("element" in result).toBe(true);
        const props = (result as { element: { props: Record<string, unknown> } }).element.props;
        expect(props.accounts).toEqual([
            { id: "s-bea", userId: "user-bea", name: "Bea", email: "bea@example.com" },
            { id: "s-cy", userId: "user-cy", name: "Cy", email: "cy@example.com" }
        ]);
        expect(JSON.stringify(props)).not.toContain("secret-token");
        expect(props.authorize).toBe(AUTHORIZE);
        expect(props.add).toBe(edgeAddAccountPath(APP));
        expect(props.host).toBe("shop.example.com");
    });

    it("offers no add once the browser holds as many accounts as it may", async () => {
        state.accounts = ["a", "b", "c", "d", "e"].map((id, index) => account(id, `N${id}`, index === 0));
        const result = await open(APP);
        expect((result as { element: { props: Record<string, unknown> } }).element.props.add).toBeNull();
    });
});

describe("switching", () => {
    function show(add: string | null = edgeAddAccountPath(APP)) {
        render(
            <MessagesWrapper>
                <SwitchView
                    name="Ana"
                    host="shop.example.com"
                    accounts={[{ id: "s-bea", userId: "user-bea", name: "Bea", email: "bea@example.com" }]}
                    authorize={AUTHORIZE}
                    add={add}
                    max={5}
                />
            </MessagesWrapper>
        );
    }

    it("makes the chosen account active and tries the app again with it", async () => {
        show();
        expect(screen.getByText("Ana does not have access to shop.example.com. Choose another account to continue.")).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "Continue as Bea" }));
        await waitFor(() => expect(leaveAccount).toHaveBeenCalledWith(AUTHORIZE));
        expect(switchAccountAction).toHaveBeenCalledWith("s-bea");
    });

    it("stays put and says so when the switch is refused", async () => {
        switchAccountAction.mockResolvedValueOnce({ error: "Too many switches. Wait a minute and try again." });
        show();
        fireEvent.click(screen.getByRole("button", { name: "Continue as Bea" }));
        expect((await screen.findByRole("alert")).textContent).toContain("Too many switches");
        expect(leaveAccount).not.toHaveBeenCalled();
    });

    it("links adding an account and going back to the app's page", () => {
        show();
        const add = screen.getByRole("link", { name: "Add another account" });
        expect(add.getAttribute("href")).toBe(edgeAddAccountPath(APP));
        expect(screen.getByRole("link", { name: "Back" }).getAttribute("href")).toBe(AUTHORIZE);
    });

    it("says why there is no add when the browser is full", () => {
        show(null);
        expect(screen.queryByRole("link", { name: "Add another account" })).toBeNull();
        expect(screen.getByText(/already has 5 accounts/)).toBeTruthy();
    });
});
