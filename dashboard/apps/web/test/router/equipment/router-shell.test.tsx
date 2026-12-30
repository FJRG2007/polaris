// @vitest-environment jsdom

/**
 * One router's pages: the section nav paints from the id alone, each section is
 * its own link with the current one marked, a router the list does not hold says
 * so, and equipment that is not a router is sent to the list where it lives.
 */

import { MessagesWrapper } from "../../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

const ID = "7b1f2c1e-3b0a-4f3e-9d0b-0a1b2c3d4e5f";

const navigation = vi.hoisted(() => ({ path: "", replace: vi.fn() }));
vi.mock("next/navigation", () => ({
    usePathname: () => navigation.path,
    useRouter: () => ({ replace: navigation.replace }),
    useSearchParams: () => new URLSearchParams()
}));

const listing = vi.hoisted(() => ({ items: [] as unknown[] }));
vi.mock("@/app/(app)/router/reads", async () => ({
    ...(await import("@/app/(app)/router/equipment/actions"))
}));
vi.mock("@/app/(app)/router/equipment/actions", () => ({
    listEquipmentAction: vi.fn(async () => ({ items: listing.items }))
}));

const { RouterShell } = await import("@/app/(app)/router/equipment/router-shell");
const { ROUTER_SECTIONS, routerPath } = await import("@/app/(app)/router/equipment/sections");

const item = (kind: string) => ({
    id: ID,
    kind,
    name: "Core router",
    host: "192.0.2.1",
    port: 443,
    managed: false
});

afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.stubGlobal("fetch", undefined);
});

function show(path: string) {
    navigation.path = path;
    vi.stubGlobal(
        "fetch",
        vi.fn(async () => ({ json: async () => ({ reading: { ok: false }, message: null }) }))
    );
    render(
        <RouterShell routerId={ID}>
            <p>section body</p>
        </RouterShell>,
        { wrapper: MessagesWrapper }
    );
}

describe("routerPath", () => {
    it("keeps the overview where the router always was and gives every section its own route", () => {
        expect(routerPath(ID)).toBe(`/router/equipment/${ID}`);
        expect(routerPath(ID, "dns")).toBe(`/router/equipment/${ID}/dns`);
        const paths = ROUTER_SECTIONS.map((one) => routerPath(ID, one.id));
        expect(new Set(paths).size).toBe(ROUTER_SECTIONS.length);
    });
});

describe("RouterShell", () => {
    it("draws every section as a link at once and marks the current one", async () => {
        listing.items = [item("routeros")];
        show(routerPath(ID, "dns"));
        const nav = screen.getByRole("navigation", { name: "Sections" });
        const links = Array.from(nav.querySelectorAll("a"));
        expect(links.map((one) => one.textContent)).toEqual([
            "Overview",
            "Internet",
            "Networks",
            "DNS",
            "System",
            "Connections",
            "Log"
        ]);
        expect(links.find((one) => one.getAttribute("aria-current") === "page")?.textContent).toBe(
            "DNS"
        );
        expect(links[1]!.getAttribute("href")).toBe(routerPath(ID, "internet"));
        expect(await screen.findByText("Core router")).toBeTruthy();
        expect(screen.getByText("section body")).toBeTruthy();
    });

    it("says so, with the way back, when the router is not in the list", async () => {
        listing.items = [];
        show(routerPath(ID));
        expect(await screen.findByText("This router is not in the list")).toBeTruthy();
        expect(screen.queryByText("section body")).toBeNull();
        expect(screen.getByRole("link", { name: "Network equipment" }).getAttribute("href")).toBe(
            "/router/equipment"
        );
    });

    it("sends equipment that is not a router to the list, where it is shown", async () => {
        listing.items = [item("unifi")];
        show(routerPath(ID));
        await waitFor(() =>
            expect(navigation.replace).toHaveBeenCalledWith(`/router/equipment?item=${ID}`)
        );
    });
});
