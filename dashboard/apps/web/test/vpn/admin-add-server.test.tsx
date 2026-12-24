// @vitest-environment jsdom

/**
 * The VPN's "Add server" leads to the Servers page only once the answer says
 * every machine is already a node - never while it is unread or after it failed.
 */

import type { ReactNode } from "react";
import { MessagesWrapper } from "../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

const { read } = vi.hoisted(() => ({
    read: { data: null as unknown, error: null as string | null }
}));

vi.mock("next/navigation", () => ({
    useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
    useSearchParams: () => new URLSearchParams(),
    usePathname: () => "/vpn"
}));
vi.mock("next/link", () => ({
    default: ({ children, href }: { children: ReactNode; href: string }) => (
        <a href={href}>{children}</a>
    )
}));
vi.mock("@/app/(app)/vpn/actions", () => ({ setVpnMeshAction: vi.fn() }));
vi.mock("@/app/(app)/vpn/overview", () => ({ VpnOverviewSection: () => null }));
vi.mock("@/app/(app)/vpn/connect-actions", () => ({
    vpnAdminAction: vi.fn(),
    listVpnNodesAction: async () => ({ items: [], next: null, total: 0 }),
    listVpnAccessAction: async () => ({ items: [], next: null, total: 0 })
}));
vi.mock("@/app/(app)/vpn/use-vpn-read", () => ({
    useVpnRead: () => ({ ...read, confirmed: true, reload: vi.fn(), set: vi.fn() })
}));

const { VpnAdminSettings } = await import("@/app/(app)/vpn/vpn-admin-settings");
const { ADD_SERVER_HREF } = await import("@/components/add-server");

afterEach(cleanup);

function draw(data: unknown, error: string | null = null) {
    read.data = data;
    read.error = error;
    render(<VpnAdminSettings />, { wrapper: MessagesWrapper });
}

const answer = { nodes: [], mine: [], mesh: false };
const button = () => screen.getByRole("button", { name: "Add new server" }) as HTMLButtonElement;

describe("the VPN's Add server", () => {
    it.each([
        ["unread", null],
        ["failed", "It failed"]
    ])("stays a disabled button while the answer is %s", (_, error) => {
        draw(null, error);
        expect(button().disabled).toBe(true);
    });

    it("opens the dialog when a machine is left", () => {
        draw({ ...answer, canAdd: true });
        expect(button().disabled).toBe(false);
    });

    it("leads to the Servers page when every machine is already one", () => {
        draw({ ...answer, canAdd: false });
        const link = screen.getByRole("link", { name: "Add new server" });
        expect(link.getAttribute("href")).toBe(ADD_SERVER_HREF);
    });
});
