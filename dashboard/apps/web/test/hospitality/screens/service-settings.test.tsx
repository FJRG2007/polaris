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
    step: vi.fn(async (_input: unknown): Promise<{ ok: boolean; steps?: unknown }> => ({
        ok: false
    })),
    prep: vi.fn(async (_input: unknown): Promise<{ ok: boolean; steps?: unknown }> => ({
        ok: false
    }))
}));

vi.mock("@polaris-app/hospitality/src/screens/i18n", () => ({
    useHospitalityT: () => (key: string, values?: Record<string, unknown>) =>
        values ? `${key}:${Object.values(values).join(",")}` : key,
    unwrap: async (call: () => Promise<{ ok: boolean }>) => {
        const answer = await call();
        if (!answer.ok) throw new Error("refused");
        return answer;
    }
}));
// The design system's Select is a portal listbox; a native one stands in, labeled by its Field.
vi.mock("@polaris/ui", async (load) => ({
    ...(await load<object>()),
    Select: (props: {
        value: string;
        onValueChange: (v: string) => void;
        options: Array<{ value: string; label: string }>;
        "aria-label"?: string;
    }) => (
        <select
            value={props.value}
            aria-label={props["aria-label"]}
            onChange={(e) => props.onValueChange(e.target.value)}
        >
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
    setStepAction: state.step,
    setPrepModeAction: state.prep
}));

const { ServicePanel } = await import("@polaris-app/hospitality/src/screens/service-settings");
const { BarTabDialog } = await import("@polaris-app/hospitality/src/screens/bar-tab-dialog");

afterEach(cleanup);

const view = () => ({
    ok: true,
    stations: [
        { id: "s1", key: "kitchen", name: "", kind: "kitchen", roomIds: [], position: 0 },
        {
            id: "s2",
            key: "barra-terraza",
            name: "Barra terraza",
            kind: "bar",
            roomIds: [TERRAZA],
            position: 1
        }
    ],
    rooms: [
        { id: SALON, name: "Salón" },
        { id: TERRAZA, name: "Terraza" }
    ],
    steps: { prep: true, prepMode: "screen", pass: true, cleaning: true, fireByPrep: false }
});

describe("hospitality service settings", () => {
    beforeEach(() => {
        state.read.mockReset();
        state.read.mockImplementation(async () => view());
        state.save.mockClear();
        state.step.mockClear();
        state.prep.mockReset();
        state.prep.mockImplementation(async () => ({ ok: false }));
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
        const pass = (await screen.findByRole("switch", {
            name: "steps.pass.title"
        })) as HTMLButtonElement;
        expect(pass.getAttribute("aria-checked")).toBe("true");
        fireEvent.click(pass);
        expect(state.step).toHaveBeenCalledWith({ venueId: VENUE, step: "pass", on: false });
        await waitFor(() => expect(pass.getAttribute("aria-checked")).toBe("true"));
    });

    it("flips the fire-by-prep step and sends it under its own stored key", async () => {
        state.step.mockImplementation(async () => ({
            ok: true,
            steps: { ...view().steps, fireByPrep: true }
        }));
        render(<ServicePanel venueId={VENUE} />);
        const fire = (await screen.findByRole("switch", {
            name: "steps.fire.title"
        })) as HTMLButtonElement;
        expect(fire.disabled).toBe(false);
        expect(fire.getAttribute("aria-checked")).toBe("false");
        fireEvent.click(fire);
        expect(state.step).toHaveBeenCalledWith({ venueId: VENUE, step: "fire", on: true });
        await waitFor(() => expect(fire.getAttribute("aria-checked")).toBe("true"));
    });

    it("holds the fire-by-prep switch idle with no screen to hold a dish on while the venue only prints", async () => {
        state.read.mockImplementation(async () => ({
            ...view(),
            steps: { prep: true, prepMode: "print", pass: true, cleaning: true, fireByPrep: false }
        }));
        render(<ServicePanel venueId={VENUE} />);
        const fire = (await screen.findByRole("switch", {
            name: "steps.fire.title"
        })) as HTMLButtonElement;
        expect(fire.disabled).toBe(true);
        expect(screen.getByText("steps.fire.noScreen")).toBeTruthy();
    });

    it("offers a station its own fire choice while it prepares on a screen, naming the venue's current one", async () => {
        render(<ServicePanel venueId={VENUE} />);
        fireEvent.click(await screen.findByRole("button", { name: "stations.edit:Barra terraza" }));
        const fire = (await screen.findByRole("combobox", {
            name: "stations.fire"
        })) as HTMLSelectElement;
        expect([...fire.options].map((o) => o.value)).toEqual(["venue", "on", "off"]);
        expect(fire.options[0]!.textContent).toBe("stations.fireChoices.venueOff");
        fireEvent.change(fire, { target: { value: "on" } });
        fireEvent.click(screen.getByRole("button", { name: "actions.save" }));
        await waitFor(() => expect(state.save).toHaveBeenCalledTimes(1));
        expect(state.save.mock.calls[0]![0]).toMatchObject({ id: "s2", fireByPrep: "on" });
    });

    it("chooses how orders are prepared from three, and goes back when the server refuses", async () => {
        render(<ServicePanel venueId={VENUE} />);
        const prep = (await screen.findByRole("combobox", {
            name: "steps.prep.title"
        })) as HTMLSelectElement;
        expect([...prep.options].map((o) => o.value)).toEqual(["screen", "print", "none"]);
        expect(screen.getByText("steps.prep.hints.screen")).toBeTruthy();
        fireEvent.change(prep, { target: { value: "print" } });
        expect(state.prep).toHaveBeenCalledWith({ venueId: VENUE, mode: "print" });
        await waitFor(() => expect(prep.value).toBe("screen"));
    });

    it("keeps the choice the server confirms, and says what it means", async () => {
        const print = { prep: true, prepMode: "print", pass: true, cleaning: true };
        state.prep.mockImplementation(async () => {
            // The server now reads it back so, as a fresh load of the page would.
            state.read.mockImplementation(async () => ({ ...view(), steps: print }));
            return { ok: true, steps: print };
        });
        render(<ServicePanel venueId={VENUE} />);
        const prep = (await screen.findByRole("combobox", {
            name: "steps.prep.title"
        })) as HTMLSelectElement;
        fireEvent.change(prep, { target: { value: "print" } });
        await waitFor(() => expect(screen.getByText("steps.prep.hints.print")).toBeTruthy());
        expect(
            (screen.getByRole("combobox", { name: "steps.prep.title" }) as HTMLSelectElement).value
        ).toBe("print");
    });

    it("lets one station print only while the venue keeps its screen, and lists it so", async () => {
        state.read.mockImplementation(async () => {
            const v = view();
            return { ...v, stations: [v.stations[0]!, { ...v.stations[1]!, prepMode: "print" }] };
        });
        render(<ServicePanel venueId={VENUE} />);
        expect(
            await screen.findByText("stations.kinds.bar - Terraza - stations.prepModes.print")
        ).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "stations.edit:Barra terraza" }));
        const mode = screen.getByRole("combobox", {
            name: "stations.prepMode"
        }) as HTMLSelectElement;
        expect(mode.value).toBe("print");
        expect([...mode.options].map((o) => o.textContent)).toEqual([
            "stations.prepModes.venue:steps.prep.modes.screen",
            "stations.prepModes.screen",
            "stations.prepModes.print"
        ]);
        fireEvent.change(mode, { target: { value: "venue" } });
        fireEvent.click(screen.getByRole("button", { name: "actions.save" }));
        await waitFor(() => expect(state.save).toHaveBeenCalledTimes(1));
        expect(state.save.mock.calls[0]![0]).toMatchObject({ id: "s2", prepMode: "" });
    });

    it("offers no station choice when the venue has no kitchen", async () => {
        state.read.mockImplementation(async () => ({
            ...view(),
            steps: { prep: false, prepMode: "none", pass: true, cleaning: true }
        }));
        render(<ServicePanel venueId={VENUE} />);
        fireEvent.click(await screen.findByRole("button", { name: "stations.edit:Barra terraza" }));
        expect(screen.queryByRole("combobox", { name: "stations.prepMode" })).toBeNull();
    });

    it("saves a new station of the venue's own only once it has a name, with the rooms ticked", async () => {
        render(<ServicePanel venueId={VENUE} />);
        fireEvent.click(await screen.findByRole("button", { name: /stations.add/ }));
        fireEvent.click(screen.getByRole("checkbox", { name: "Salón" }));
        // A kitchen may stay unnamed; switched to "other", the name is required.
        fireEvent.change(screen.getByRole("combobox", { name: /stations\.kind/ }), {
            target: { value: "other" }
        });
        const save = screen.getByRole("button", { name: "actions.save" });
        expect(
            save.getAttribute("aria-disabled") === "true" || (save as HTMLButtonElement).disabled
        ).toBe(true);
        fireEvent.change(screen.getByPlaceholderText("stations.namePlaceholder"), {
            target: { value: "Horno" }
        });
        fireEvent.click(screen.getByRole("button", { name: "actions.save" }));
        await waitFor(() => expect(state.save).toHaveBeenCalledTimes(1));
        expect(state.save.mock.calls[0]![0]).toMatchObject({
            venueId: VENUE,
            name: "Horno",
            kind: "other",
            roomIds: [SALON]
        });
    });
});

describe("hospitality bar tab dialog", () => {
    it("opens by a typed name, and offers only the places at the bar no tab is using", () => {
        const done = vi.fn();
        render(<BarTabDialog taken={["barTabs.spot:1"]} onClose={vi.fn()} onDone={done} />);
        expect(screen.queryByRole("button", { name: "barTabs.spot:1" })).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "barTabs.spot:2" }));
        expect(done).toHaveBeenLastCalledWith("barTabs.spot:2");
        fireEvent.change(screen.getByPlaceholderText("barTabs.namePlaceholder"), {
            target: { value: "  Paco  " }
        });
        fireEvent.click(screen.getByRole("button", { name: "barTabs.open" }));
        expect(done).toHaveBeenLastCalledWith("Paco");
    });
});
