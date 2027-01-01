// @vitest-environment jsdom

/**
 * Undo and redo in each view of the automation editor, and the "it is day or
 * night" step picked from the node picker, through the editor itself.
 */

import "@/components/app-host/client";
import * as core from "@polaris/core";
import { MessagesWrapper } from "../setup/i18n";
import { deliverApps, deliverManifests } from "../helpers/app-manifests";
import { conditionNodeConfig } from "../../../places/src/lib/automation-nodes";
import { dayNightOf } from "../../../places/src/lib/automation-day-night";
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
            location: null,
            canSetLocation: true,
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
vi.mock("../../../places/src/screens/actions", () => ({
    savePlaceLocationAction: vi.fn()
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
        appNodes: {
            home: {
                app: "home",
                kind: "automation-node",
                props: null,
                bundle: { src: "/bundle.js", name: "PlacesSlot" }
            }
        },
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

const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
const undoButton = () => button("Undo last change");
const redoButton = () => button("Redo last change");
const unsaved = () => !button("Save draft").disabled;
const key = (pressed: string, shiftKey = false, target: Element = document.body) =>
    fireEvent.keyDown(target, { key: pressed, ctrlKey: true, shiftKey });

async function view(name: "Simple" | "Canvas" | "List"): Promise<void> {
    fireEvent.click(await screen.findByRole("radio", { name }));
}

/** Adds a step from the list view's picker, found by searching `term`. */
async function addStep(term: string, label: string): Promise<void> {
    fireEvent.click((await screen.findAllByRole("button", { name: /^Add step/ }))[0]!);
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByRole("searchbox"), { target: { value: term } });
    fireEvent.click(await within(dialog).findByText(label));
}

describe("undo and redo", () => {
    for (const shown of ["Simple", "Canvas", "List"] as const)
        it(`takes a change back and brings it again in the ${shown} view`, async () => {
            open(fresh());
            await view("List");
            expect(undoButton().disabled).toBe(true);
            expect(redoButton().disabled).toBe(true);

            await addStep("wait", "Wait");
            await view(shown);
            expect(unsaved()).toBe(true);

            fireEvent.click(undoButton());
            expect(unsaved()).toBe(false);
            expect(undoButton().disabled).toBe(true);
            fireEvent.click(redoButton());
            expect(unsaved()).toBe(true);

            key("z");
            expect(unsaved()).toBe(false);
            key("Z", true);
            expect(unsaved()).toBe(true);
            key("z");
            key("y");
            expect(unsaved()).toBe(true);
        });

    it("leaves the keys to a field being typed in", async () => {
        open(fresh());
        await view("List");
        await addStep("wait", "Wait");
        const field = document.createElement("input");
        document.body.appendChild(field);
        key("z", false, field);
        expect(unsaved()).toBe(true);
        field.remove();
    });
});

describe("it is day or night", () => {
    it("is found in the picker, saves as the sun condition and undoes in whole steps", async () => {
        open(fresh());
        await view("List");
        await addStep("noche", "It is day or night");
        fireEvent.click(await screen.findByRole("radio", { name: "Day" }));
        expect(screen.getByText(/This place has no location yet/)).toBeTruthy();
        expect(screen.getByRole("button", { name: "Use my location" })).toBeTruthy();

        const graph = await saveAndRead();
        const node = graph.nodes.find((each) => each.type === "home.condition.check")!;
        const config = conditionNodeConfig.parse(node.config);
        expect(dayNightOf(config)).toBe("day");
        expect(config.groups[0]!.items[0]).toMatchObject({
            kind: "sun",
            after: { event: "sunrise" },
            before: { event: "sunset" }
        });

        // The place filled in by itself is no step: the add and the choice are.
        fireEvent.click(undoButton());
        fireEvent.click(undoButton());
        expect(undoButton().disabled).toBe(true);
        expect(redoButton().disabled).toBe(false);
    });
});
