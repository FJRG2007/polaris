// @vitest-environment jsdom

/**
 * Places' side of the single automations editor: the starter that opens a new
 * automation in the central editor, the list of what could not be moved, and the
 * Places cards the central editor draws for a Places node - "for at least"
 * (held for) included.
 */

import "@/components/app-host/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DeviceView } from "@polaris-app/places/src/lib/device-kinds";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { AutomationView, RunView } from "@polaris-app/places/src/lib/automation-kinds";
import * as auto from "@polaris-app/places/src/lib/automation-kinds";

const replaced: string[] = [];
const pushed: string[] = [];
const saved: unknown[] = [];
const started: unknown[] = [];
let startAnswer: { id?: string; error?: string } = { id: "central-1" };
const contextAsked: (string | null)[] = [];
let toggleAnswer: { error?: string; automation?: AutomationView } = {};

vi.mock("next/navigation", async (original) => ({
    ...(await original<typeof import("next/navigation")>()),
    useRouter: () => ({
        replace: (href: string) => replaced.push(href),
        push: (href: string) => pushed.push(href),
        refresh: vi.fn()
    })
}));

function device(id: string, kind: string, extra: Partial<DeviceView> = {}): DeviceView {
    return {
        id,
        vendor: "fixture",
        kind,
        name: `Fixture ${id}`,
        zone: "",
        placeId: "place-1",
        model: "",
        firmware: "",
        state: "off",
        doorState: "none",
        batteryPercent: null,
        batteryCritical: false,
        online: true,
        controllable: true,
        reading: null,
        stateAt: null,
        ...extra
    };
}

const DEVICES = [
    device("plug", "outlet"),
    device("door", "lock", { state: "locked", doorState: "closed" }),
    device("ac", "climate", {
        state: "on",
        reading: { value: "24", unit: "\u00b0C" },
        climate: {
            mode: "cool",
            modes: ["cool", "heat"],
            target: 24,
            min: 16,
            max: 30,
            step: 1,
            unit: "C",
            fan: "auto",
            fans: ["auto", "high"],
            options: {},
            current: 24
        }
    }),
    device("air", "air", {
        state: "on",
        reading: { value: "12", unit: "µg/m³" },
        air: {
            mode: "auto",
            modes: ["auto", "sleep"],
            speed: null,
            speeds: ["speed_1", "speed_2"],
            humidity: { target: 50, min: 40, max: 70, step: 10 },
            options: { childLock: false },
            readings: { pm25: 12, humidity: 45 },
            filters: []
        }
    })
];

const SAVED: AutomationView = {
    id: "auto-1",
    placeId: "place-1",
    name: "Fixture automation",
    enabled: true,
    ownerName: "Fixture owner",
    definition: {
        timeZone: "UTC",
        triggers: [{ id: "trig01", kind: "manual" }],
        conditions: { match: "all", groups: [] },
        actions: [{ id: "step01", kind: "device", deviceId: "plug", do: "turn-off" }]
    },
    lastRunAt: "2026-09-30T07:00:00.000Z",
    lastStatus: "failed",
    updatedAt: "2026-09-30T06:00:00.000Z"
};

/** One of each kind of row, for the icon each is drawn with. */
const RUNS: RunView[] = [
    {
        id: "run-1",
        automationId: "auto-1",
        status: "failed",
        cause: { kind: "manual", byUser: "Fixture owner", at: "2026-09-30T07:00:00.000Z" },
        steps: [
            {
                stepId: "step01",
                kind: "device",
                outcome: "failed",
                said: "Fixture plug was not answering when it was last checked",
                at: "2026-09-30T07:00:01.000Z"
            }
        ],
        reason: "step",
        startedAt: "2026-09-30T07:00:00.000Z",
        finishedAt: "2026-09-30T07:00:01.000Z",
        dueAt: null
    }
];

vi.mock("@polaris-app/places/src/screens/automations/actions", async () => ({
    ...(await import("./fake-device-actions")).fakeDeviceActions(DEVICES),
    getAutomationAction: async (id: string | null) => ({
        automation: id ? SAVED : undefined,
        runs: id ? RUNS : [],
        context: {
            placeId: "place-1",
            has: { watchable: true, sensor: true, operable: true, mirrorable: true },
            rooms: [],
            siblings: [{ id: "auto-1", name: "Fixture automation" }]
        }
    }),
    saveAutomationAction: async (_id: string | null, input: unknown) => {
        saved.push(input);
        const value = input as Pick<AutomationView, "name" | "enabled" | "placeId" | "definition">;
        return { automation: { ...SAVED, ...value, id: "auto-2" } };
    },
    startAutomationAction: async (input: unknown) => {
        started.push(input);
        return startAnswer;
    },
    automationRunsAction: async () => ({ runs: RUNS }),
    runAutomationAction: async () => ({}),
    listAutomationsAction: async () => ({
        automations: [SAVED],
        devices: DEVICES,
        placeId: "place-1"
    }),
    nodeContextAction: async (placeId: string | null) => {
        contextAsked.push(placeId);
        return {
            context: {
                placeId: placeId ?? "place-1",
                has: { watchable: true, sensor: true, operable: true, mirrorable: true },
                rooms: [],
                siblings: [{ id: "auto-1", name: "Fixture automation" }]
            }
        };
    },
    setAutomationEnabledAction: async () => toggleAnswer,
    deleteAutomationAction: async () => ({}),
    addAutoOffAction: async () => ({})
}));

const { AutomationStarter } = await import(
    "@polaris-app/places/src/screens/automations/automation-starter"
);

async function painted(): Promise<void> {
    await act(async () => {
        for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
    });
}

beforeEach(() => {
    replaced.length = 0;
    pushed.length = 0;
    saved.length = 0;
    started.length = 0;
    startAnswer = { id: "central-1" };
    toggleAnswer = {};
    try {
        sessionStorage.clear();
    } catch {
        // No storage in this environment is the same as an empty one.
    }
});

afterEach(() => cleanup());


describe("a new automation from the switch-off template", () => {
    it("is named and laid out by the starter, then opened in the central editor", async () => {
        render(<AutomationStarter template="autoOff" deviceId="plug" placeId={null} />);
        await painted();
        expect((screen.getByLabelText(/Name/) as HTMLInputElement).value).toBe(
            "Turn off Fixture plug after 30 minutes"
        );

        fireEvent.click(screen.getByRole("button", { name: "Create" }));
        await painted();

        expect(started).toHaveLength(1);
        const input = started[0] as {
            name: string;
            placeId: string;
            definition: { triggers: unknown[]; actions: unknown[] };
        };
        expect(input).toMatchObject({
            name: "Turn off Fixture plug after 30 minutes",
            placeId: "place-1"
        });
        expect(input.definition.triggers).toEqual([
            expect.objectContaining({
                kind: "stays",
                deviceId: "plug",
                attribute: "state",
                is: "on",
                minutes: 30
            })
        ]);
        expect(input.definition.actions).toEqual([
            expect.objectContaining({ kind: "device", deviceId: "plug", do: "turn-off" })
        ]);
        expect(replaced).toEqual(["/automations/central-1"]);
    });

    it("says why it was not started, and stays on the starter", async () => {
        startAnswer = {
            error: "You have as many automations as you can. Delete one to start another."
        };
        render(<AutomationStarter template="autoOff" deviceId="plug" placeId={null} />);
        await painted();
        fireEvent.click(screen.getByRole("button", { name: "Create" }));
        await painted();
        expect(screen.getByRole("alert").textContent).toBe(
            "You have as many automations as you can. Delete one to start another."
        );
        expect(replaced).toEqual([]);
    });

    it("starts nothing while the name is blank, and does once one is typed", async () => {
        render(<AutomationStarter template={null} deviceId={null} placeId={null} />);
        await painted();
        const name = screen.getByLabelText(/Name/) as HTMLInputElement;
        fireEvent.change(name, { target: { value: "   " } });
        const create = screen.getByRole("button", { name: "Create" });
        expect(create.getAttribute("aria-disabled")).toBe("true");
        fireEvent.click(create);
        await painted();
        expect(started).toHaveLength(0);

        fireEvent.change(name, { target: { value: "  Evening lights  " } });
        expect(create.getAttribute("aria-disabled")).toBeNull();
        fireEvent.click(create);
        await painted();
        expect(started).toHaveLength(1);
        expect(started[0]).toMatchObject({ name: "Evening lights" });
        expect(replaced).toEqual(["/automations/central-1"]);
    });
});


describe("a Places node in the central editor", () => {
    const PLACE = "11111111-1111-4111-8111-111111111111";

    it("edits a trigger node with the Places trigger card, keeping its place and leaving out its id", async () => {
        const { HomeNodeFields } = await import(
            "@polaris-app/places/src/screens/automations/node-fields"
        );
        const setConfig = vi.fn();
        render(
            <HomeNodeFields
                node={{
                    id: "trig01",
                    type: "home.trigger.change",
                    config: {
                        placeId: PLACE,
                        kind: "change",
                        deviceId: "plug",
                        attribute: "state",
                        from: "",
                        to: "on"
                    }
                }}
                setConfig={setConfig}
            />
        );
        expect((await screen.findAllByText(/Fixture plug/)).length).toBeGreaterThan(0);
        expect(setConfig).not.toHaveBeenCalled();
        expect(contextAsked.at(-1)).toBe(PLACE);
    });

    it("edits a step node with the Places step card, and a conditions node group by group", async () => {
        const { HomeNodeFields } = await import(
            "@polaris-app/places/src/screens/automations/node-fields"
        );
        render(
            <HomeNodeFields
                node={{
                    id: "step01",
                    type: "home.action.device",
                    config: { placeId: PLACE, kind: "device", deviceId: "plug", do: "turn-off" }
                }}
                setConfig={vi.fn()}
            />
        );
        expect((await screen.findAllByText(/Fixture plug/)).length).toBeGreaterThan(0);
        cleanup();
        render(
            <HomeNodeFields
                node={{
                    id: "cond01",
                    type: "home.condition.check",
                    config: {
                        placeId: PLACE,
                        match: "any",
                        groups: [
                            { id: "grp01", match: "all", items: [{ kind: "weekday", days: [1] }] },
                            { id: "grp02", match: "all", items: [{ kind: "weekday", days: [2] }] }
                        ]
                    }
                }}
                setConfig={vi.fn()}
            />
        );
        expect(await screen.findByLabelText("How the groups join")).toBeTruthy();
    });
});

describe("a held-for span on a Places node in the central editor", () => {
    const PLACE = "11111111-1111-4111-8111-111111111111";
    beforeEach(() => {
        Element.prototype.scrollIntoView = vi.fn();
    });

    const trigger = (extra: Record<string, unknown> = {}) => ({
        id: "trig01",
        type: "home.trigger.change",
        config: {
            placeId: PLACE,
            kind: "change",
            deviceId: "plug",
            attribute: "state",
            from: "",
            to: "on",
            ...extra
        }
    });

    it("shows the span a moved trigger was saved with", async () => {
        const { HomeNodeFields } = await import(
            "@polaris-app/places/src/screens/automations/node-fields"
        );
        render(<HomeNodeFields node={trigger({ forMinutes: 15 })} setConfig={vi.fn()} />);
        const field = (await screen.findByLabelText(/^For at least/)) as HTMLInputElement;
        expect(field.value).toBe("15");
    });

    it("changes it, keeping the place and leaving out the id", async () => {
        const { HomeNodeFields } = await import(
            "@polaris-app/places/src/screens/automations/node-fields"
        );
        const setConfig = vi.fn();
        render(<HomeNodeFields node={trigger({ forMinutes: 15 })} setConfig={setConfig} />);
        fireEvent.change(await screen.findByLabelText(/^For at least/), {
            target: { value: "20" }
        });
        const config = setConfig.mock.calls.at(-1)![0] as Record<string, unknown>;
        expect(config).toMatchObject({ placeId: PLACE, kind: "change", forMinutes: 20 });
        expect(config).not.toHaveProperty("id");
    });

    it("drops it when emptied, so the trigger fires on the change again", async () => {
        const { HomeNodeFields } = await import(
            "@polaris-app/places/src/screens/automations/node-fields"
        );
        const setConfig = vi.fn();
        render(<HomeNodeFields node={trigger({ forMinutes: 15 })} setConfig={setConfig} />);
        fireEvent.change(await screen.findByLabelText(/^For at least/), { target: { value: "" } });
        const config = setConfig.mock.calls.at(-1)![0] as Record<string, unknown>;
        expect(config).not.toHaveProperty("forMinutes");
        expect(config).toMatchObject({ placeId: PLACE, deviceId: "plug" });
    });

    it("offers it on a trigger that never had one", async () => {
        const { HomeNodeFields } = await import(
            "@polaris-app/places/src/screens/automations/node-fields"
        );
        render(<HomeNodeFields node={trigger()} setConfig={vi.fn()} />);
        const field = (await screen.findByLabelText(/^For at least/)) as HTMLInputElement;
        expect(field.value).toBe("");
    });
});
