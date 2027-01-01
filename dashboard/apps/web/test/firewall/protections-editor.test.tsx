// @vitest-environment jsdom
/**
 * The protections screen: what it saves, what a broader scope locks, what it leaves out
 * where the edge cannot do it, and that a refused save puts it back.
 */

import * as core from "@polaris/core";
import { MessagesWrapper } from "../setup/i18n";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const RULE = {
    ipAllowlist: [],
    ipDenylist: [],
    requireLogin: false,
    loginAllowPrincipals: [],
    loginDenyPrincipals: [],
    browserIntegrity: false,
    sqlInjectionProtection: true,
    xssProtection: true,
    emailObfuscation: true,
    frameProtection: true,
    frameAncestors: [],
    frameRules: [],
    presets: [] as string[],
    rules: [],
    protections: core.NO_WAF_PROTECTIONS
};

let above: typeof RULE | null = null;
const save = vi.fn(
    async (_: { protections: core.WafProtections }): Promise<{ error?: string }> => ({})
);

vi.mock("../../src/app/(app)/firewall/client-cert-actions", () => ({
    getClientCertsAction: async () => ({ rows: [] }),
    issueClientCertAction: async () => ({}),
    revokeClientCertAction: async () => ({})
}));
const suggest = vi.fn(async (): Promise<{ found?: core.SuggestedEndpoint[]; error?: string }> => ({
    found: [
        { path: "/orders/{id}", methods: ["GET"], requests: 9 },
        { path: "/old-admin", methods: ["GET"], requests: 1 }
    ]
}));
vi.mock("../../src/app/(app)/firewall/endpoint-actions", () => ({ suggestEndpointsAction: suggest }));
vi.mock("../../src/app/(app)/firewall/page-load-actions", () => ({
    getPageLoadsAction: async () => ({ rows: [] }),
    acceptPageLoadsAction: async () => ({})
}));
vi.mock("../../src/app/(app)/firewall/actions", () => ({ setWafProtectionsAction: save }));
vi.mock("../../src/app/(app)/firewall/firewall-polls", () => ({
    wafRule: async () => ({ rule: RULE, inherited: above, tor: null })
}));

const { ProtectionsEditor } = await import(
    "../../src/app/(app)/firewall/protections/protections-editor"
);

async function open(scopeType: core.WafScopeType = "application") {
    render(
        <MessagesWrapper>
            <ProtectionsEditor scopeType={scopeType} scopeId="" rulesHref="/firewall?scope=x" />
        </MessagesWrapper>
    );
    await screen.findByRole("switch", { name: "Protect images" });
}
const sent = () => save.mock.calls.at(-1)![0].protections;

beforeEach(() => {
    above = null;
    save.mockReset();
    save.mockResolvedValue({});
});
afterEach(cleanup);

describe("the protections of a scope", () => {
    it("save a switch at once, with everything else as it was", async () => {
        await open();
        const images = screen.getByRole("switch", { name: "Protect images" });
        fireEvent.click(images);
        expect(images.getAttribute("aria-checked")).toBe("true");
        await waitFor(() => expect(save).toHaveBeenCalledOnce());
        expect(sent()).toEqual({ ...core.NO_WAF_PROTECTIONS, hotlink: true });
    });

    it("go back to what the server holds when it refuses, and say why", async () => {
        save.mockResolvedValue({ error: "Not allowed." });
        await open();
        fireEvent.click(screen.getByRole("switch", { name: "Challenge bots" }));
        expect((await screen.findByRole("alert")).textContent).toBe("Not allowed.");
        expect(
            screen.getByRole("switch", { name: "Challenge bots" }).getAttribute("aria-checked")
        ).toBe("false");
    });

    it("show what a broader scope turned on as on, and not as something to turn off", async () => {
        above = {
            ...RULE,
            presets: ["dotfiles"],
            protections: { ...core.NO_WAF_PROTECTIONS, hotlink: true }
        };
        await open();
        const images = screen.getByRole("switch", { name: "Protect images" });
        expect(images.getAttribute("aria-checked")).toBe("true");
        expect(images.hasAttribute("disabled")).toBe(true);
        const files = screen.getByRole("link", { name: /exposed secrets/ });
        expect(within(files).getByText("Active")).toBeTruthy();
        expect(files.getAttribute("href")).toBe("/firewall?scope=x&rule=dotfiles");
    });

    it("offer the maze once there is a crawler to send into it", async () => {
        await open();
        expect(screen.queryByText("AI maze")).toBeNull();
        fireEvent.click(screen.getByRole("checkbox", { name: "Training" }));
        expect(screen.getByRole("switch", { name: "AI maze" })).toBeTruthy();
        await waitFor(() => expect(sent().crawlers).toEqual(["training"]));
    });

    it("leave out of Polaris's own scope what its address does not go through", async () => {
        await open("polaris");
        for (const name of ["Leaked passwords", "Replace unsafe scripts", "Challenge bots"])
            expect(screen.queryByText(name)).toBeNull();
        expect(screen.getByText("Limit sign-in attempts")).toBeTruthy();
    });

    it("are found by what they are called or what they do", async () => {
        await open();
        fireEvent.change(screen.getByRole("textbox", { name: "Search protections" }), {
            target: { value: "polyfill" }
        });
        expect(screen.getByText("Replace unsafe scripts")).toBeTruthy();
        expect(screen.queryByText("Protect images")).toBeNull();
    });
});

describe("the addresses a service answers", () => {
    it("are taken from its traffic, without the ones left out, before others are refused", async () => {
        await open();
        const only = screen.getByRole("switch", { name: "Known addresses only" });
        expect(only.hasAttribute("disabled")).toBe(true);
        fireEvent.click(screen.getByRole("button", { name: "Find in traffic" }));
        const dialog = await screen.findByRole("dialog");
        fireEvent.click(await within(dialog).findByRole("checkbox", { name: "/old-admin" }));
        fireEvent.click(within(dialog).getByRole("button", { name: "Add 1 address" }));
        await waitFor(() => expect(save).toHaveBeenCalledOnce());
        const endpoints = [{ path: "/orders/{id}", methods: ["GET"], label: "" }];
        expect(sent()).toMatchObject({ endpoints, knownOnly: false });

        fireEvent.click(only);
        await waitFor(() => expect(sent()).toMatchObject({ endpoints, knownOnly: true }));
    });

    it("let everything in again once none is left", async () => {
        const held = { ...core.NO_WAF_PROTECTIONS, endpoints: [{ path: "/a", methods: [], label: "" }], knownOnly: true };
        const before = RULE.protections;
        RULE.protections = held;
        await open().finally(() => (RULE.protections = before));
        fireEvent.click(screen.getByRole("button", { name: "Delete: /a" }));
        await waitFor(() => expect(sent()).toMatchObject({ endpoints: [], knownOnly: false }));
    });

    it("are one service's, so a wider scope has none", async () => {
        await open("project");
        expect(screen.queryByText("Known addresses only")).toBeNull();
    });
});

describe("a rate limit", () => {
    it("is only saved whole, and complains about an address once one is typed", async () => {
        await open();
        fireEvent.click(screen.getByRole("button", { name: "Add limit" }));
        const dialog = await screen.findByRole("dialog");
        const button = within(dialog).getByRole("button", { name: "Save" });
        expect(button.hasAttribute("disabled")).toBe(true);
        fireEvent.change(within(dialog).getByRole("textbox", { name: "Name" }), {
            target: { value: " Search " }
        });
        const path = within(dialog).getByRole("textbox", { name: "Address" });
        fireEvent.change(path, { target: { value: "api?q=1" } });
        expect(within(dialog).getByRole("alert")).toBeTruthy();
        fireEvent.change(path, { target: { value: "/api" } });
        fireEvent.click(button);
        await waitFor(() => expect(save).toHaveBeenCalledOnce());
        expect(sent().rateLimits).toEqual([
            {
                name: "Search",
                enabled: true,
                path: "/api",
                methods: [],
                requests: 100,
                windowSec: 60,
                action: "block",
                blockSec: 600
            }
        ]);
        expect(screen.getByText("Search")).toBeTruthy();
    });
});
