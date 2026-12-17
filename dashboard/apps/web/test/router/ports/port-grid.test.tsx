// @vitest-environment jsdom

/**
 * The port grid and the port picker at both ends: eight ports are the plain
 * front panel and a plain select with no search chrome, and a stack of 5000
 * ports draws a page at a time under a search and filters.
 */

import * as scale from "@/lib/router/ports";
import { afterEach, describe, expect, it, vi } from "vitest";
import messages from "../../../messages/en-US/router.json";
import { PortSelect } from "@/app/(app)/router/port-select";
import type { RosPort } from "@/lib/router/equipment/routeros";
import { PortGrid } from "@/app/(app)/router/equipment/port-grid";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

/** The router words as they are written, so the screens render without the whole catalog. */
vi.mock("@/components/i18n/i18n-provider", () => ({
    useTranslations: () => (key: string, values: Record<string, unknown> = {}) => {
        const text = key
            .split(".")
            .reduce<unknown>((at, part) => (at as Record<string, unknown> | undefined)?.[part], messages);
        return String(typeof text === "string" ? text : key).replace(/\{(\w+)\}/g, (_, name) =>
            String(values[name] ?? "")
        );
    }
}));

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
        load: (ask: { query: string; cursor: string | null }) => Promise<{ items: { name: string }[]; next: string | null }>;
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
    return { ...ui, AsyncSelect };
});

afterEach(() => cleanup());

function rosPorts(count: number, perSwitch = 0): RosPort[] {
    return Array.from({ length: count }, (_, at) => ({
        name: perSwitch ? `sw${Math.floor(at / perSwitch) + 1}/ether${(at % perSwitch) + 1}` : `ether${at + 1}`,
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
        expect(within(screen.getByRole("list", { name: "Ports" })).getAllByRole("listitem")).toHaveLength(8);
        expect(screen.queryByRole("textbox")).toBeNull();
        expect(screen.queryByText(/Showing/)).toBeNull();
    });

    it("draws 5000 ports a page at a time, grouped by switch, and a search finds one", () => {
        render(<PortGrid ports={rosPorts(5000, 100)} label="Ports" />, { wrapper });
        // Fifty switches, one open: a page of its ports and nothing of the other 4900.
        expect(screen.getAllByRole("listitem").length).toBeLessThanOrEqual(scale.PORT_PAGE);
        expect(screen.getAllByRole("button", { expanded: false })).toHaveLength(49);
        expect(screen.getByText("Showing 5000 of 5000")).toBeTruthy();
        fireEvent.change(screen.getByRole("textbox", { name: "Search ports" }), {
            target: { value: "core uplink" }
        });
        return screen.findByText(/Showing 50 of 5000|Showing 1 of 5000/).then(() => {
            expect(screen.getAllByRole("listitem").length).toBeLessThanOrEqual(scale.PORT_PAGE);
        });
    });
});

describe("PortSelect", () => {
    const small = scale.entriesOf(["ether1", "ether2", "ether3"]);
    const large = scale.entriesOf(
        Array.from({ length: 5000 }, (_, at) => `sw${(at % 50) + 1}/ether${at}`),
        (name) => ({ up: name.endsWith("0"), comment: name === "sw3/ether2" ? "door badge reader" : "" })
    );

    it("is the plain select for a few ports", () => {
        render(<PortSelect id="p" aria-label="Port" value="ether1" onValueChange={() => {}} ports={small} />);
        expect(screen.getByRole("combobox", { name: "Port" }).textContent).toContain("ether1");
        expect(screen.queryByTestId("async-port-select")).toBeNull();
    });

    it("is the async picker for thousands: a page of 100, free ports with a cable first, search by label", async () => {
        render(<PortSelect id="p" aria-label="Port" value="sw3/ether2" onValueChange={() => {}} ports={large} />);
        const picker = await screen.findByTestId("async-port-select");
        expect(picker.getAttribute("data-first-page")).toBe(String(scale.PORT_PAGE));
        expect(picker.getAttribute("data-first-name")).toMatch(/ether\d*0$/);
        expect(picker.getAttribute("data-first-detail")).toContain("Connected");
        expect(picker.getAttribute("data-label-hit")).toBe("sw3/ether2");
        expect(picker.getAttribute("data-selected")).toBe("sw3/ether2");
    });
});
