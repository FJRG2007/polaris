// @vitest-environment jsdom

/**
 * Making a home automation in the editor's simple view, end to end: the
 * editor, the app's builder in its slot, and the graph that gets saved.
 *
 * The app is imported by path so that a checkout whose workspace links point
 * elsewhere still tests its own sources.
 */

import "@/components/app-host/client";
import * as core from "@polaris/core";
import { MessagesWrapper } from "../setup/i18n";
import { deliverApps, deliverManifests } from "../helpers/app-manifests";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

const { saved, detail, devices } = vi.hoisted(() => ({
    saved: [] as unknown[],
    detail: { current: null as unknown },
    devices: [
        {
            id: "door",
            name: "Front door",
            kind: "sensor",
            zone: "",
            online: true,
            controllable: false,
            state: "unknown",
            roomId: "hall",
            reading: { value: "Closed" }
        },
        {
            id: "lamp-1",
            name: "Hallway light",
            kind: "light",
            zone: "",
            online: true,
            controllable: true,
            state: "off",
            roomId: "hall",
            reading: null
        },
        {
            id: "lamp-2",
            name: "Mirror light",
            kind: "light",
            zone: "",
            online: true,
            controllable: true,
            state: "off",
            roomId: "hall",
            reading: null
        }
    ]
}));

vi.mock("@polaris/db", () => ({ prisma: {} }));
vi.mock("@/app/(app)/account/step-up-actions", () => ({ proveStepUpAction: vi.fn() }));
vi.mock("@/app/(app)/automations/alert-actions", () => ({}));
vi.mock("@/app/(app)/automations/actions", () => ({
    getAutomationAction: async () => ({ ok: true, automation: detail.current, secrets: [] }),
    saveDraftAction: async (_id: string, graph: unknown) => {
        saved.push(graph);
        return { ok: true };
    },
    appWarningsAction: async () => []
}));
vi.mock("next/navigation", () => ({
    useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
    usePathname: () => "/automations/one",
    useSearchParams: () => new URLSearchParams()
}));
// The slot the running dashboard mounts from the app's bundle, mounted directly.
vi.mock("@/components/app-extensions/installed-client", async () => {
    const { PlacesSlot } = await import("../../../places/src/screens/extension-slot");
    return { AppSlotView: ({ slot }: { slot: never }) => <PlacesSlot slot={slot} /> };
});
vi.mock("../../../places/src/screens/automations/actions", () => ({
    nodeContextAction: async () => ({
        context: {
            placeId: "11111111-1111-4111-8111-111111111111",
            has: { watchable: true, sensor: true, operable: true, mirrorable: true },
            siblings: [],
            rooms: [{ id: "hall", placeId: "p", name: "Hallway", floor: "" }]
        }
    }),
    searchAutomationDevicesAction: async (ask: { filter: string }) => ({
        items: devices.filter((device) =>
            ask.filter === "sensor" ? device.kind === "sensor" : device.kind === "light"
        ),
        next: null
    }),
    devicesByIdsAction: async (_place: string, ids: string[]) => ({
        devices: devices.filter((device) => ids.includes(device.id))
    })
}));
vi.mock("../../../places/src/screens/scenes/actions", () => ({
    listScenesAction: async () => ({ data: { scenes: [], candidates: [], canCreate: false } })
}));

import { AutomationEditor } from "@/app/(app)/automations/[id]/automation-editor";

beforeAll(() => deliverManifests(["places"]));
afterAll(() => deliverApps([]));
afterEach(() => {
    cleanup();
    saved.length = 0;
    localStorage.clear();
});

let opened = 0;

/** The editor over a draft, as a new automation or an existing one is opened. */
function open(draft: core.AutomationGraph): void {
    opened += 1;
    detail.current = {
        id: `one-${opened}`,
        name: "Hallway",
        description: "",
        draft,
        published: false,
        enabled: false,
        publishedVersion: null,
        canEdit: true,
        origin: null,
        originRef: null,
        lastTestRunId: null,
        allowLocalNetwork: false,
        localNetworkRefusal: null,
        sceneIcon: null,
        sceneColor: null,
        mode: "single",
        maxRuns: 10,
        rateLimit: 20,
        appNodes: {},
        eventApps: [],
        unnamed: false,
        builder: {
            app: "home",
            slot: {
                app: "home",
                kind: "automation-builder",
                props: null,
                bundle: { src: "/bundle.js", name: "PlacesSlot" }
            }
        }
    };
    render(<AutomationEditor id={`one-${opened}`} />, { wrapper: MessagesWrapper });
}

const fresh = (): core.AutomationGraph => ({
    ...core.emptyGraph("UTC"),
    nodes: [{ id: "byhand", type: "core.manual", typeVersion: 1, config: {} }]
});

const click = async (name: string | RegExp) =>
    fireEvent.click(await screen.findByRole("button", { name }));

/** Opens the picker of one card and picks in it. */
async function pick(card: string, button: string, names: string[], done: boolean) {
    const section = await screen.findByRole("region", { name: card });
    fireEvent.click(within(section).getByRole("button", { name: button }));
    const dialog = await screen.findByRole("dialog");
    for (const name of names) fireEvent.click(await within(dialog).findByText(name));
    if (done) fireEvent.click(within(dialog).getByRole("button", { name: "Done" }));
}

const saveAndRead = async (): Promise<core.AutomationGraph> => {
    await click("Save draft");
    await vi.waitFor(() => expect(saved).toHaveLength(1));
    return saved[0] as core.AutomationGraph;
};

describe("the simple view of an automation", () => {
    it("makes 'turn on the hallway light when the door opens'", async () => {
        open(fresh());
        await click(/^A sensor/);
        await pick("When", "Choose devices", ["Front door"], true);
        await click("Open");
        await click("Control devices");
        await pick("Do", "Choose devices", ["Hallway light"], true);

        const graph = await saveAndRead();
        expect(graph.nodes.map((node) => node.type)).toEqual([
            "home.trigger.change",
            "home.action.device"
        ]);
        const [trigger, step] = graph.nodes;
        expect(trigger!.config).toMatchObject({
            deviceId: "door",
            attribute: "reading",
            from: "",
            to: "Open"
        });
        expect(step!.config).toMatchObject({ deviceId: "lamp-1", do: "turn-on" });
        expect(graph.edges).toEqual([
            { from: { node: trigger!.id, port: "next" }, to: { node: step!.id } }
        ]);
    });

    it("keeps devices in sync with one trigger and one step", async () => {
        open(fresh());
        await click(/^Keep devices in sync/);
        await pick("Keep these in sync", "Choose devices", ["Hallway light", "Mirror light"], true);

        const graph = await saveAndRead();
        expect(graph.nodes).toHaveLength(2);
        expect(graph.edges).toHaveLength(1);
        const targets = [
            { kind: "device", id: "lamp-1" },
            { kind: "device", id: "lamp-2" }
        ];
        expect(graph.nodes[0]!.config).toMatchObject({
            targets,
            attribute: "state",
            from: "",
            to: ""
        });
        expect(graph.nodes[1]!.config).toMatchObject({ targets, do: "mirror" });
    });

    it("shows two buttons with their own steps as two When and Do blocks", async () => {
        const button = (id: string) => ({ id, type: "core.manual", typeVersion: 1, config: {} });
        const lamp = (id: string, does: string) => ({
            id,
            type: "home.action.device",
            typeVersion: 1,
            config: { kind: "device", placeId: "p1", deviceId: "lamp-1", do: does }
        });
        const wire = (from: string, to: string) => ({
            from: { node: from, port: "next" },
            to: { node: to }
        });
        open({
            ...core.emptyGraph("UTC"),
            nodes: [button("on"), lamp("a", "turn-on"), button("off"), lamp("b", "turn-off")],
            edges: [wire("on", "a"), wire("off", "b")]
        });
        expect(await screen.findAllByRole("region", { name: "When" })).toHaveLength(2);
        expect(screen.getAllByRole("region", { name: "Do" })).toHaveLength(2);
        expect(
            ((await screen.findByRole("radio", { name: "List" })) as HTMLButtonElement).disabled
        ).toBe(false);
    });

    it("leaves a graph it cannot show on the canvas, unchanged", async () => {
        const graph: core.AutomationGraph = {
            ...core.emptyGraph("UTC"),
            nodes: [
                { id: "start", type: "core.manual", typeVersion: 1, config: {} },
                {
                    id: "maybe",
                    type: "core.if",
                    typeVersion: 1,
                    config: { condition: { kind: "group", join: "all", items: [] } }
                }
            ],
            edges: [{ from: { node: "start", port: "next" }, to: { node: "maybe" } }]
        };
        open(graph);
        expect(
            ((await screen.findByRole("radio", { name: "Simple" })) as HTMLButtonElement).disabled
        ).toBe(true);
        expect(screen.queryByText("How should it start?")).toBeNull();
        expect(screen.queryByRole("region", { name: "When" })).toBeNull();
        expect(saved).toHaveLength(0);
    });
});
