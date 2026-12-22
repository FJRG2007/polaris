// @vitest-environment jsdom

/**
 * Adding equipment starts from the list of makes Polaris has a driver for:
 * found by typing, picked into the form with its own defaults, and changed
 * again without losing what was typed.
 */

import { MessagesWrapper } from "../../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

vi.mock("@/app/(app)/router/reads", async () => ({
    ...(await import("@/app/(app)/router/equipment/actions"))
}));
vi.mock("@/app/(app)/router/equipment/actions", () => ({
    probeEquipmentAction: vi.fn(),
    addEquipmentAction: vi.fn(),
    hostGatewayAction: vi.fn(async () => ({ gateway: null })),
    discoverNetworkAction: vi.fn(() => new Promise(() => undefined))
}));

const { AddEquipmentDialog } = await import("@/app/(app)/router/equipment/add-equipment-dialog");

afterEach(() => cleanup());

const CORE = {
    id: "fixture-1",
    kind: "routeros",
    name: "Core router",
    host: "192.0.2.1",
    port: 443,
    scheme: "https",
    username: "admin",
    site: "default",
    fingerprint: null,
    unifiOs: false,
    managed: false,
    addedAt: "2026-01-01T00:00:00.000Z"
} as const;

function open(existing: readonly (typeof CORE)[] = [], onClose: () => void = () => {}) {
    render(
        <AddEquipmentDialog existing={existing as never} onClose={onClose} onAdded={() => {}} />,
        {
            wrapper: MessagesWrapper
        }
    );
    return screen.getByRole("dialog");
}

describe("AddEquipmentDialog", () => {
    it("lists every make with a driver, and a search narrows it", () => {
        const dialog = open();
        const list = within(dialog).getByRole("list", { name: "Make" });
        expect(
            within(list)
                .getAllByRole("button")
                .map((row) => row.textContent)
        ).toEqual([expect.stringContaining("MikroTik"), expect.stringContaining("Ubiquiti")]);
        const search = within(dialog).getByRole("searchbox", {
            name: "Search for a make or a model"
        });
        fireEvent.change(search, { target: { value: "access point" } });
        expect(within(list).getAllByRole("button")).toHaveLength(1);
        expect(within(list).getByRole("button").textContent).toContain("Ubiquiti");
        fireEvent.change(search, { target: { value: "no such brand" } });
        expect(
            within(dialog).getByText('No supported equipment matches "no such brand".')
        ).toBeTruthy();
    });

    it("fills the make's defaults, and Change goes back to the list", () => {
        const dialog = open();
        fireEvent.click(within(dialog).getByRole("button", { name: /MikroTik/ }));
        expect((within(dialog).getByLabelText("Name *") as HTMLInputElement).value).toBe(
            "MikroTik"
        );
        expect((within(dialog).getByLabelText("Username *") as HTMLInputElement).value).toBe(
            "admin"
        );
        expect(within(dialog).queryByLabelText("Site")).toBeNull();
        expect((within(dialog).getByLabelText("Port") as HTMLInputElement).placeholder).toBe("443");

        fireEvent.change(within(dialog).getByLabelText("Address *"), {
            target: { value: "192.0.2.1" }
        });
        fireEvent.click(within(dialog).getByRole("button", { name: "Change" }));
        fireEvent.click(within(dialog).getByRole("button", { name: /Ubiquiti/ }));
        expect((within(dialog).getByLabelText("Name *") as HTMLInputElement).value).toBe("UniFi");
        expect((within(dialog).getByLabelText("Username *") as HTMLInputElement).value).toBe("");
        expect((within(dialog).getByLabelText("Address *") as HTMLInputElement).value).toBe(
            "192.0.2.1"
        );
        expect(within(dialog).getByLabelText("Site")).toBeTruthy();
        expect((within(dialog).getByLabelText("Port") as HTMLInputElement).placeholder).toBe(
            "8443"
        );
    });

    it("keeps a name somebody typed when the make changes", () => {
        const dialog = open();
        fireEvent.click(within(dialog).getByRole("button", { name: /MikroTik/ }));
        fireEvent.change(within(dialog).getByLabelText("Name *"), {
            target: { value: "Office router" }
        });
        fireEvent.click(within(dialog).getByRole("button", { name: "Change" }));
        fireEvent.click(within(dialog).getByRole("button", { name: /Ubiquiti/ }));
        expect((within(dialog).getByLabelText("Name *") as HTMLInputElement).value).toBe(
            "Office router"
        );
    });
    it("names a device already on the list as its address is typed, and does not offer to add it", () => {
        const dialog = open([CORE]);
        fireEvent.click(within(dialog).getByRole("button", { name: /MikroTik/ }));
        fireEvent.change(within(dialog).getByLabelText("Address *"), {
            target: { value: " 192.0.2.1 " }
        });
        expect(within(dialog).getByText("Already added as Core router.")).toBeTruthy();
        expect(
            within(dialog)
                .getByRole("button", { name: "Read certificate" })
                .getAttribute("aria-disabled")
        ).toBe("true");
        expect(within(dialog).getByRole("button", { name: "Show it" })).toBeTruthy();
        // Another port is another device.
        fireEvent.change(within(dialog).getByLabelText("Port"), { target: { value: "8443" } });
        expect(within(dialog).queryByText("Already added as Core router.")).toBeNull();
    });
    it("closes on the device already listed when Show it is pressed", () => {
        const onClose = vi.fn();
        const dialog = open([CORE], onClose);
        fireEvent.click(within(dialog).getByRole("button", { name: /MikroTik/ }));
        fireEvent.change(within(dialog).getByLabelText("Address *"), {
            target: { value: "192.0.2.1" }
        });
        fireEvent.click(within(dialog).getByRole("button", { name: "Show it" }));
        expect(onClose).toHaveBeenCalled();
    });
});
