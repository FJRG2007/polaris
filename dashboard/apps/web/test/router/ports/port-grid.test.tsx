// @vitest-environment jsdom

/**
 * The port grid and the port picker at both ends: eight ports are the plain
 * front panel and a plain select with no search chrome, and a stack of 5000
 * ports draws a page at a time under a search and filters.
 */

import * as scale from "@/lib/router/ports";
import { afterEach, describe, expect, it, vi } from "vitest";
import messages from "../../../messages/en-US/router.json";
import { PortMultiSelect, PortSelect } from "@/app/(app)/router/port-select";
import type { RosPort } from "@/lib/router/equipment/routeros";
import { PortGrid } from "@/app/(app)/router/equipment/port-grid";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

/** The router words as they are written, so the screens render without the whole catalog. */
vi.mock("@/components/i18n/i18n-provider", () => {
    // One function for every render, as the provider's own is.
    const translate = (key: string, values: Record<string, unknown> = {}) => {
        const text = key
            .split(".")
            .reduce<unknown>(
                (at, part) => (at as Record<string, unknown> | undefined)?.[part],
                messages
            );
        return String(typeof text === "string" ? text : key).replace(/\{(\w+)\}/g, (_, name) =>
            String(values[name] ?? "")
        );
    };
    return { useTranslations: () => translate };
});

const wrapper = undefined;

/**
 * The async picker is a dashboard-wide control with its own tests; here it is a
 * stand-in that asks the screen for its first page and for a search, so what is
 * tested is what this screen hands it.
 */
vi.mock("@polaris/ui", async (original) => {
    const React = await import("react");
    const ui = await original<Record<string, unknown>>();
    function AsyncSelect(props: {
        load: (ask: {
            query: string;
            cursor: string | null;
        }) => Promise<{ items: { name: string }[]; next: string | null }>;
        itemDetail: (item: never) => string;
        value: string | null;
    }) {
        const [shown, setShown] = React.useState<Record<string, string>>({});
        React.useEffect(() => {
            void (async () => {
                const first = await props.load({ query: "", cursor: null });
                const hit = await props.load({ query: "door badge", cursor: null });
                setShown({
                    "data-first-page": String(first.items.length),
                    "data-first-name": first.items[0]!.name,
                    "data-first-detail": props.itemDetail(first.items[0] as never),
                    "data-label-hit": hit.items[0]!.name,
                    "data-selected": props.value ?? ""
                });
            })();
            // eslint-disable-next-line react-hooks/exhaustive-deps
        }, []);
        return <div data-testid="async-port-select" {...shown} />;
    }
    function AsyncMultiSelect(props: {
        load: (ask: {
            query: string;
            cursor: string | null;
        }) => Promise<{ items: { name: string }[] }>;
        itemDisabled: (item: never) => boolean;
        itemDetail: (item: never) => string;
    }) {
        const [rows, setRows] = React.useState<{ name: string }[]>([]);
        React.useEffect(() => {
            void props.load({ query: "", cursor: null }).then((page) => setRows([...page.items]));
            // eslint-disable-next-line react-hooks/exhaustive-deps
        }, []);
        return (
            <ul>
                {rows.map((row) => (
                    <li key={row.name} aria-disabled={props.itemDisabled(row as never)}>
                        {`${row.name}: ${props.itemDetail(row as never)}`}
                    </li>
                ))}
            </ul>
        );
    }
    return { ...ui, AsyncSelect, AsyncMultiSelect };
});

afterEach(() => cleanup());

function rosPorts(count: number, perSwitch = 0): RosPort[] {
    return Array.from({ length: count }, (_, at) => ({
        name: perSwitch
            ? `sw${Math.floor(at / perSwitch) + 1}/ether${(at % perSwitch) + 1}`
            : `ether${at + 1}`,
        type: "ether",
        running: at % 2 === 0,
        disabled: false,
        sfp: false,
        cage: null,
        comment: at === 42 ? "core uplink" : "",
        addresses: []
    }));
}

describe("PortGrid", () => {
    it("draws eight ports whole, with no search or filters", () => {
        render(<PortGrid ports={rosPorts(8)} label="Ports" />, { wrapper });
        expect(
            within(screen.getByRole("list", { name: "Ports" })).getAllByRole("listitem")
        ).toHaveLength(8);
        expect(screen.queryByRole("textbox")).toBeNull();
        expect(screen.queryByText(/ports match/)).toBeNull();
    });

    it("draws 5000 ports a page at a time, grouped by switch, and a search finds one", () => {
        render(<PortGrid ports={rosPorts(5000, 100)} label="Ports" />, { wrapper });
        // Fifty switches, one open: a page of its ports and nothing of the other 4900.
        expect(screen.getAllByRole("listitem").length).toBeLessThanOrEqual(scale.PORT_PAGE);
        expect(screen.getAllByRole("button", { expanded: false })).toHaveLength(49);
        expect(screen.queryByText(/ports match/)).toBeNull();
        fireEvent.change(screen.getByRole("textbox", { name: "Search ports" }), {
            target: { value: "core uplink" }
        });
        return screen.findByText("1 of 5000 ports match").then(() => {
            expect(screen.getAllByRole("listitem")).toHaveLength(1);
        });
    });

    it("keeps a filter that matches every switch to a page of tiles", async () => {
        render(<PortGrid ports={rosPorts(5000, 100)} label="Ports" />, { wrapper });
        fireEvent.click(screen.getByRole("radio", { name: "Connected" }));
        await screen.findByText("2500 of 5000 ports match");
        expect(screen.getAllByRole("listitem").length).toBeLessThanOrEqual(scale.PORT_PAGE);
    });

    it("shows what matches in a switch that was folded before the search", async () => {
        render(<PortGrid ports={rosPorts(200, 100)} label="Ports" />, { wrapper });
        fireEvent.click(screen.getAllByRole("button", { expanded: true })[0]!);
        fireEvent.change(screen.getByRole("textbox", { name: "Search ports" }), {
            target: { value: "sw1/ether5" }
        });
        await screen.findByText("1 of 200 ports match");
        expect(screen.getAllByRole("listitem")).toHaveLength(1);
    });

    it("does not build the search again when a port is picked", () => {
        const built = vi.spyOn(scale, "portSearch");
        const ports = rosPorts(200, 100);
        const grid = (selected: string[]) => (
            <PortGrid ports={ports} label="Trunk" selected={selected} onToggle={() => {}} />
        );
        const { rerender } = render(grid([]), { wrapper });
        const before = built.mock.calls.length;
        rerender(grid(["sw1/ether1"]));
        expect(built.mock.calls.length).toBe(before);
        expect(screen.getByRole("button", { pressed: true }).textContent).toContain("Trunk");
        built.mockRestore();
    });

    it("refuses a port it cannot take and says why, and still lets a picked one go", () => {
        const onToggle = vi.fn();
        render(
            <PortGrid
                ports={rosPorts(3)}
                label="Trunk"
                selected={["ether1"]}
                onToggle={onToggle}
                refusalOf={() => "No room"}
            />,
            { wrapper }
        );
        const [picked, other] = screen.getAllByRole("button");
        fireEvent.click(other!);
        expect(onToggle).not.toHaveBeenCalled();
        expect(other!.getAttribute("aria-label")).toContain("No room");
        fireEvent.click(picked!);
        expect(onToggle).toHaveBeenCalledWith("ether1");
    });
});

describe("PortSelect", () => {
    const small = scale.entriesOf(["ether1", "ether2", "ether3"]);
    const large = scale.entriesOf(
        Array.from({ length: 5000 }, (_, at) => `sw${(at % 50) + 1}/ether${at}`),
        (name) => ({
            up: name.endsWith("0"),
            comment: name === "sw3/ether2" ? "door badge reader" : ""
        })
    );

    it("is the plain select for a few ports", () => {
        render(
            <PortSelect
                id="p"
                aria-label="Port"
                value="ether1"
                onValueChange={() => {}}
                ports={small}
            />
        );
        expect(screen.getByRole("combobox", { name: "Port" }).textContent).toContain("ether1");
        expect(screen.queryByTestId("async-port-select")).toBeNull();
    });

    it("is the async picker for thousands: a page of 100, free ports with a cable first, search by label", async () => {
        render(
            <PortSelect
                id="p"
                aria-label="Port"
                value="sw3/ether2"
                onValueChange={() => {}}
                ports={large}
            />
        );
        const picker = await screen.findByTestId("async-port-select");
        expect(picker.getAttribute("data-first-page")).toBe(String(scale.PORT_PAGE));
        expect(picker.getAttribute("data-first-name")).toMatch(/ether\d*0$/);
        expect(picker.getAttribute("data-first-detail")).toContain("Connected");
        expect(picker.getAttribute("data-label-hit")).toBe("sw3/ether2");
        expect(picker.getAttribute("data-selected")).toBe("sw3/ether2");
    });
});

describe("PortMultiSelect", () => {
    it("says what each port does, free ones first, and stops at the most allowed", async () => {
        const ports = scale.entriesOf(["ether1", "ether2", "ether3"], (name) =>
            name === "ether1" ? { up: true, use: "wan", useLabel: "WAN", vlans: [7] } : { up: true }
        );
        render(
            <PortMultiSelect
                id="m"
                aria-label="Ports"
                values={["ether3"]}
                onValuesChange={() => {}}
                ports={ports}
                max={1}
                placeholder=""
            />
        );
        const rows = await screen.findAllByRole("listitem");
        expect(rows.map((row) => row.textContent)).toEqual([
            "ether2: Connected - Unused",
            "ether3: Connected - Unused",
            "ether1: Connected - WAN - VLAN 7"
        ]);
        expect(rows.map((row) => row.getAttribute("aria-disabled"))).toEqual([
            "true",
            "false",
            "true"
        ]);
    });
});
