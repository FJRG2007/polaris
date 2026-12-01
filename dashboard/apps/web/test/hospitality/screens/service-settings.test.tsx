// @vitest-environment jsdom
/**
 * The Settings page's Service steps and Stations: a step switches at once and
 * goes back if the server refuses; a station lists the rooms it serves; a new
 * station of the venue's own needs a name before it saves, with the rooms
 * ticked. And opening a bar tab: by a typed name, or one tap on a free place
 * at the bar (never one already open).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const VENUE = "0196f1d2-0000-7000-8000-00000000d001";
const SALON = "0196f1d2-0000-7000-8000-00000000r001";
const TERRAZA = "0196f1d2-0000-7000-8000-00000000r002";

const state = vi.hoisted(() => ({
    read: vi.fn(),
    save: vi.fn(async (_input: unknown) => ({ ok: true, id: "x" })),
    remove: vi.fn(async (_input: unknown) => ({ ok: true })),
    step: vi.fn(async (_input: unknown): Promise<{ ok: boolean; steps?: unknown }> => ({ ok: false }))
}));

vi.mock("@polaris-app/hospitality/src/screens/i18n", () => ({
    useHospitalityT: () => (key: string, values?: Record<string, unknown>) => (values ? `${key}:${Object.values(values).join(",")}` : key),
    unwrap: async (call: () => Promise<{ ok: boolean }>) => {
        const answer = await call();
        if (!answer.ok) throw new Error("refused");
        return answer;
    }
}));
// The design system's Select is a portal listbox; a native one stands in, labelled by its Field.
vi.mock("@polaris/ui", async (load) => ({
    ...(await load<object>()),
    Select: (props: { value: string; onValueChange: (v: string) => void; options: Array<{ value: string; label: string }> }) => (
        <select value={props.value} onChange={(e) => props.onValueChange(e.target.value)}>
            {props.options.map((o) => (
                <option key={o.value} value={o.value}>
                    {o.label}
                </option>
            ))}
        </select>
    )
}));
vi.mock("@polaris-app/hospitality/src/actions/stations", () => ({
    readStationsAction: state.read,
    saveStationAction: state.save,
    removeStationAction: state.remove,
    setStepAction: state.step
}));

const { ServicePanel } = await import("@polaris-app/hospitality/src/screens/service-settings");
const { BarTabDialog } = await import("@polaris-app/hospitality/src/screens/bar-tab-dialog");

afterEach(cleanup);

const view = () => ({
    ok: true,
    stations: [
        { id: "s1", key: "kitchen", name: "", kind: "kitchen", roomIds: [], position: 0 },
        { id: "s2", key: "barra-terraza", name: "Barra terraza", kind: "bar", roomIds: [TERRAZA], position: 1 }
    ],
    rooms: [{ id: SALON, name: "Salón" }, { id: TERRAZA, name: "Terraza" }],
    steps: { prep: true, pass: true, cleaning: true }
});

describe("hospitality service settings", () => {
    beforeEach(() => {
        state.read.mockReset();
        state.read.mockImplementation(async () => view());
        state.save.mockClear();
        state.step.mockClear();
    });

    it("lists each station with the rooms it serves", async () => {
        render(<ServicePanel venueId={VENUE} />);
        expect(await screen.findByText("Barra terraza")).toBeTruthy();
        expect(screen.getByText("stations.kitchen")).toBeTruthy();
        expect(screen.getByText("stations.kinds.bar - Terraza")).toBeTruthy();
        expect(screen.getByText("stations.kinds.kitchen - stations.allRooms")).toBeTruthy();
    });

    it("switches a step at once and puts it back when the server refuses", async () => {
        render(<ServicePanel venueId={VENUE} />);
        const pass = (await screen.findByRole("switch", { name: "steps.pass.title" })) as HTMLButtonElement;
        expect(pass.getAttribute("aria-checked")).toBe("true");
        fireEvent.click(pass);
        expect(state.step).toHaveBeenCalledWith({ venueId: VENUE, step: "pass", on: false });
        await waitFor(() => expect(pass.getAttribute("aria-checked")).toBe("true"));
    });

    it("saves a new station of the venue's own only once it has a name, with the rooms ticked", async () => {
        render(<ServicePanel venueId={VENUE} />);
        fireEvent.click(await screen.findByRole("button", { name: /stations.add/ }));
        fireEvent.click(screen.getByRole("checkbox", { name: "Salón" }));
        // A kitchen may stay unnamed; switched to "other", the name is required.
        fireEvent.change(screen.getByRole("combobox", { name: /stations\.kind/ }), { target: { value: "other" } });
        const save = screen.getByRole("button", { name: "actions.save" });
        expect(save.getAttribute("aria-disabled") === "true" || (save as HTMLButtonElement).disabled).toBe(true);
        fireEvent.change(screen.getByPlaceholderText("stations.namePlaceholder"), { target: { value: "Horno" } });
        fireEvent.click(screen.getByRole("button", { name: "actions.save" }));
        await waitFor(() => expect(state.save).toHaveBeenCalledTimes(1));
        expect(state.save.mock.calls[0]![0]).toMatchObject({ venueId: VENUE, name: "Horno", kind: "other", roomIds: [SALON] });
    });
});

describe("hospitality bar tab dialog", () => {
    it("opens by a typed name, and offers only the places at the bar no tab is using", () => {
        const done = vi.fn();
        render(<BarTabDialog taken={["barTabs.spot:1"]} onClose={vi.fn()} onDone={done} />);
        expect(screen.queryByRole("button", { name: "barTabs.spot:1" })).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "barTabs.spot:2" }));
        expect(done).toHaveBeenLastCalledWith("barTabs.spot:2");
        fireEvent.change(screen.getByPlaceholderText("barTabs.namePlaceholder"), { target: { value: "  Paco  " } });
        fireEvent.click(screen.getByRole("button", { name: "barTabs.open" }));
        expect(done).toHaveBeenLastCalledWith("Paco");
    });
});
