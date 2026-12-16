// @vitest-environment jsdom

/**
 * The router's front panel: every port a numbered tile, lit by its link, marked
 * by its role - and, as a picker, the same tiles toggled by clicking them.
 */

import { MessagesWrapper } from "../../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { PortGrid, portLabel } from "@/app/(app)/router/equipment/port-grid";

afterEach(() => cleanup());

const port = (name: string, extra: Partial<Record<string, unknown>> = {}) =>
    ({
        name,
        type: "ether",
        running: false,
        disabled: false,
        sfp: false,
        cage: null,
        comment: "",
        addresses: [],
        ...extra
    }) as never;

const PORTS = [
    port("ether1"),
    port("ether2", { running: true, addresses: ["192.0.2.10/24"] }),
    port("ether3", { disabled: true }),
    port("sfp-sfpplus1", { sfp: true, cage: "SFP+" })
];

describe("PortGrid", () => {
    it("labels ports by their number and keeps a cage's own name", () => {
        expect(portLabel("ether12")).toBe("12");
        expect(portLabel("sfp-sfpplus1")).toBe("sfpplus1");
    });

    it("draws a tile per port with link state, address and role", () => {
        render(
            <PortGrid ports={PORTS} roles={{ ether2: "wan" }} label="Ports" />,
            { wrapper: MessagesWrapper }
        );
        const tiles = within(screen.getByRole("list", { name: "Ports" })).getAllByRole("listitem");
        expect(tiles).toHaveLength(4);
        expect(tiles[0]!.textContent).toContain("No link");
        expect(tiles[1]!.textContent).toContain("192.0.2.10/24");
        expect(tiles[1]!.textContent).toContain("WAN");
        expect(tiles[2]!.textContent).toContain("Disabled");
        expect(tiles[3]!.textContent).toContain("SFP+");
        expect(tiles[1]!.getAttribute("title")).toContain("ether2");
    });

    it("toggles a port when picked, and ignores a disabled one", () => {
        const onToggle = vi.fn();
        render(
            <PortGrid ports={PORTS} selected={["ether1"]} onToggle={onToggle} label="Trunk" />,
            { wrapper: MessagesWrapper }
        );
        const buttons = screen.getAllByRole("button");
        expect(buttons).toHaveLength(4);
        expect(buttons[0]!.getAttribute("aria-pressed")).toBe("true");
        expect(buttons[0]!.textContent).toContain("Trunk");
        fireEvent.click(buttons[1]!);
        expect(onToggle).toHaveBeenCalledWith("ether2");
        fireEvent.click(buttons[2]!);
        expect(onToggle).toHaveBeenCalledTimes(1);
    });
});
