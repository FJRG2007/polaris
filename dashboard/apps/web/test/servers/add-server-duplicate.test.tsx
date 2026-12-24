// @vitest-environment jsdom

/**
 * Adding a server already on the list is refused as its address is typed, before
 * any SSH attempt, and again by the server: same address and SSH port, however
 * the address is spelled.
 */

import { MessagesWrapper } from "../setup/i18n";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ServerRow } from "@/app/(app)/apps/servers/types";

const createHostAction = vi.fn(async () => ({}));
const { host } = vi.hoisted(() => ({ host: { findMany: vi.fn() } }));

vi.mock("next/navigation", () => ({
    useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
    useSearchParams: () => new URLSearchParams()
}));
vi.mock("@/app/(app)/apps/servers/actions", () => ({ createHostAction }));
vi.mock("@/app/(app)/apps/servers/quick-enroll", () => ({ QuickEnroll: () => null }));
vi.mock("@/components/server-picker", () => ({ dropServerOptions: vi.fn() }));
vi.mock("@polaris/db", () => ({ prisma: { host } }));

const { HostDialog } = await import("@/app/(app)/apps/servers/host-dialog");
const { hostWithAddress } = await import("@/lib/host-service");

afterEach(() => cleanup());
beforeEach(() => vi.clearAllMocks());

const ROW: ServerRow = {
    id: "fixture-host-1",
    kind: "host",
    name: "Backup box",
    detail: "admin",
    os: "",
    address: "192.0.2.20",
    port: 22,
    authMethod: "password",
    sudo: false,
    hostId: "fixture-host-1",
    environment: "unknown",
    wildcardDomain: "",
    suggested: "unknown",
    confirmed: false
};

function openManual() {
    render(
        <>
            <HostDialog servers={[ROW]} />
            <table>
                <tbody>
                    <tr id="listed-server-fixture-host-1" tabIndex={0}>
                        <td>Backup box</td>
                    </tr>
                </tbody>
            </table>
        </>,
        { wrapper: MessagesWrapper }
    );
    fireEvent.click(screen.getByRole("button", { name: "Add server" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Enter SSH details" }));
    return dialog;
}

describe("Add a server", () => {
    it("names a server already listed at that address and port, and never submits it", () => {
        const dialog = openManual();
        const address = within(dialog).getByPlaceholderText("192.168.1.10");
        fireEvent.change(address, { target: { value: " 192.0.2.20 " } });
        expect(within(dialog).getByText("Already on your list as Backup box.")).toBeTruthy();
        const add = within(dialog)
            .getAllByRole("button", { name: "Add server" })
            .at(-1) as HTMLButtonElement;
        expect(add.disabled).toBe(true);
        fireEvent.submit(address.closest("form")!);
        expect(createHostAction).not.toHaveBeenCalled();
        // Another SSH port is another server.
        fireEvent.change(within(dialog).getByDisplayValue("22"), { target: { value: "2222" } });
        expect(within(dialog).queryByText(/Already on your list/)).toBeNull();
    });

    it("Show it closes the dialog on the listed server's row", async () => {
        const dialog = openManual();
        fireEvent.change(within(dialog).getByPlaceholderText("192.168.1.10"), {
            target: { value: "192.0.2.20" }
        });
        fireEvent.click(within(dialog).getByRole("button", { name: "Show it" }));
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        await waitFor(() =>
            expect(document.activeElement?.id).toBe("listed-server-fixture-host-1")
        );
    });
});

describe("hostWithAddress", () => {
    it("finds the owner's server on that port however the address is spelled", async () => {
        host.findMany.mockResolvedValue([{ name: "Lab", address: "Lab.Example.test" }]);
        expect(await hostWithAddress("owner", "lab.example.test.", 22)).toBe("Lab");
        expect(host.findMany).toHaveBeenCalledWith({
            where: { ownerId: "owner", port: 22 },
            orderBy: { createdAt: "desc" },
            take: 500,
            select: { name: true, address: true }
        });
        expect(await hostWithAddress("owner", "other.example.test", 22)).toBeNull();
    });
});
