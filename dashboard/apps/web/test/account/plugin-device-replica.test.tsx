// @vitest-environment jsdom
/**
 * The Stream 100's settings are edited on a drawing of the device: its knobs
 * (turn and press) and buttons where they sit, the actions beside it. An
 * action dragged onto a control is saved to that control's setting, a control
 * dragged onto another of its kind swaps the two, and the same is done without
 * a pointer by selecting a control and pressing an action - all through the
 * settings section's one save path.
 */

import { join } from "node:path";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readPluginManifest, readPluginSettingValues } from "@polaris/core/device-plugins";
import {
    cleanup,
    createEvent,
    fireEvent,
    render,
    screen,
    waitFor,
    within
} from "@testing-library/react";

vi.mock("@/components/i18n/i18n-provider", () => ({
    useLocale: () => "es-ES",
    useTranslations: () => (key: string, values?: Record<string, string>) =>
        values ? `${key}(${Object.values(values).join("|")})` : key
}));
const desktop = vi.hoisted(() => ({ bridge: null as unknown }));
vi.mock("@/components/desktop-app", () => ({ useDesktopBridge: () => desktop.bridge }));
const toast = vi.hoisted(() => ({ show: vi.fn() }));
vi.mock("@polaris/ui", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    useToast: () => toast
}));
vi.mock("@/components/confirm-dialog", () => ({ useConfirm: () => [async () => false, null] }));

const { PluginPage } = await import("@/app/(app)/account/plugins/plugins-view");
const { pagedLayout, replicaDrop, replicaLayout } =
    await import("@/app/(app)/account/plugins/device-replica");
const { deviceActionCategory } = await import("@/app/(app)/account/plugins/action-catalog");
const { resetPluginsCache, resetPluginSettingsCache } = await import("@/lib/device-plugins-client");

const raw = JSON.parse(
    readFileSync(
        join(process.cwd(), "../../../clients/device-plugins/hercules-stream100/manifest.json"),
        "utf8"
    )
) as Record<string, unknown>;
const manifest = readPluginManifest(raw)!;

function open(
    setSetting: (id: string, key: string, value: unknown) => Promise<unknown>,
    live: unknown = null,
    stored: Record<string, unknown> = {},
    part: { kind: "general" } | { kind: "group"; key: string } = { kind: "group", key: "knobs" },
    appVersion = "0.1.89"
) {
    desktop.bridge = {
        plugins: {
            get: async () => ({
                platform: "win32-x64",
                appVersion,
                catalog: null,
                installed: [
                    {
                        id: manifest.id,
                        version: manifest.version,
                        enabled: true,
                        granted: [],
                        manifest: raw,
                        update: null,
                        run: { state: "sleeping" }
                    }
                ],
                installing: {}
            }),
            onChange: () => () => undefined,
            settings: async () => stored,
            setSetting,
            setEnabled: vi.fn(async () => true),
            uninstall: vi.fn(async () => true),
            ...(live ? { live: async () => live, onLive: () => () => undefined } : {})
        }
    };
    // The knobs' own screen: the device is drawn on it, with the action list beside it.
    return render(<PluginPage id={manifest.id} part={part} />);
}

/** jsdom has no DataTransfer: what a drag carries is the component's own state, this only lets it be set. */
function transfer() {
    return { setData: vi.fn(), getData: () => "", effectAllowed: "all", dropEffect: "none" };
}

function dragOnto(from: Element, to: Element) {
    const dataTransfer = transfer();
    fireEvent.dragStart(from, { dataTransfer });
    fireEvent.dragOver(to, { dataTransfer });
    fireEvent.drop(to, { dataTransfer });
    fireEvent.dragEnd(from, { dataTransfer });
}

/** The app's side: it keeps what it is sent and answers with everything it holds, refusing the keys in `refuse`. */
function app(refuse: readonly string[] = []) {
    const held: Record<string, unknown> = {};
    return vi.fn(async (_id: string, key: string, value: unknown) => {
        if (refuse.includes(key)) return null;
        held[key] = value;
        return { ...held };
    });
}

afterEach(() => {
    cleanup();
    resetPluginsCache();
    resetPluginSettingsCache();
});

describe("the device replica", () => {
    const layout = replicaLayout(manifest)!;
    const values = readPluginSettingValues(manifest.settings, {});
    const slots = new Map(
        manifest.settings
            .filter((setting) => setting.kind === "choice" || setting.kind === "action")
            .map((setting) => [setting.key, setting] as const)
    );
    const slot = (key: string) => slots.get(key) as Parameters<typeof replicaDrop>[1];

    it("pairs each knob's turn with its press, in order, and keeps the buttons apart", () => {
        expect(layout.knobs.map((knob) => [knob.turn?.key, knob.press?.key])).toEqual([
            ["knob1", "press1"],
            ["knob2", "press2"],
            ["knob3", "press3"],
            ["knob4", "press4"]
        ]);
        expect(layout.buttons.map((button) => button.key)).toEqual([
            "button1",
            "button2",
            "button3",
            "button4"
        ]);
        // What holding a button runs belongs to that button, not a button of its own.
        expect(layout.holds.map((hold) => hold?.key)).toEqual(["hold1", "hold2", "hold3", "hold4"]);
        expect(replicaLayout({ settings: manifest.settings, groups: [] })).toBeNull();
    });

    it("lands an action only where it fits, and swaps two controls of one kind", () => {
        expect(
            replicaDrop(
                { from: "library", kind: "action", value: "call.share" },
                slot("press2"),
                slots,
                values
            )
        ).toEqual({ press2: "call.share" });
        expect(
            replicaDrop(
                { from: "library", kind: "action", value: "none" },
                slot("button1"),
                slots,
                values
            )
        ).toEqual({ button1: null });
        expect(
            replicaDrop(
                { from: "library", kind: "choice", value: "music" },
                slot("knob1"),
                slots,
                values
            )
        ).toEqual({ knob1: "music" });
        expect(
            replicaDrop(
                { from: "library", kind: "choice", value: "music" },
                slot("button1"),
                slots,
                values
            )
        ).toBeNull();
        expect(
            replicaDrop(
                { from: "library", kind: "action", value: "call.mic" },
                slot("knob1"),
                slots,
                values
            )
        ).toBeNull();
        expect(
            replicaDrop(
                { from: "library", kind: "choice", value: "nowhere" },
                slot("knob1"),
                slots,
                values
            )
        ).toBeNull();
        expect(replicaDrop({ from: "slot", key: "knob1" }, slot("knob4"), slots, values)).toEqual({
            knob1: "output",
            knob4: "calls"
        });
        // A knob's press and a button both run an action, so they swap too.
        expect(
            replicaDrop({ from: "slot", key: "press1" }, slot("button2"), slots, values)
        ).toEqual({ press1: "call.deafen", button2: null });
        expect(
            replicaDrop({ from: "slot", key: "knob1" }, slot("button2"), slots, values)
        ).toBeNull();
        expect(
            replicaDrop({ from: "slot", key: "button1" }, slot("button1"), slots, values)
        ).toBeNull();
    });

    it("adds an action dragged from the list after the ones a button already runs", async () => {
        const setSetting = app();
        const view = open(setSetting);
        await screen.findByRole("region", { name: "Ruedas" });
        const library = screen.getByRole("complementary", { name: "plugins.replica.library" });
        dragOnto(
            within(library).getByRole("button", { name: "plugins.action.share" }),
            view.container.querySelector("#setting-button4")!
        );
        // Button 4 already hangs up: the dropped action runs after it, it does not take its place.
        await waitFor(() =>
            expect(setSetting).toHaveBeenCalledWith(manifest.id, "button4", [
                { action: "call.hangup" },
                { action: "call.share" }
            ])
        );
        expect(setSetting).toHaveBeenCalledTimes(1);
    });

    it("names the desktop update when an older app refuses a list of actions", async () => {
        const older = vi.fn(async (_id: string, _key: string, value: unknown) =>
            Array.isArray(value) ? null : {}
        );
        const view = open(older);
        await screen.findByRole("region", { name: "Ruedas" });
        const library = screen.getByRole("complementary", { name: "plugins.replica.library" });
        toast.show.mockClear();
        dragOnto(
            within(library).getByRole("button", { name: "plugins.action.share" }),
            view.container.querySelector("#setting-button4")!
        );
        await waitFor(() =>
            expect(toast.show).toHaveBeenCalledWith({ title: "plugins.steps.update" })
        );
    });

    it("does not ask a current app to update when it refuses a list for another reason", async () => {
        const refusing = vi.fn(async (_id: string, _key: string, value: unknown) =>
            Array.isArray(value) ? null : {}
        );
        const view = open(refusing, null, {}, { kind: "group", key: "knobs" }, "0.1.202");
        await screen.findByRole("region", { name: "Ruedas" });
        const library = screen.getByRole("complementary", { name: "plugins.replica.library" });
        toast.show.mockClear();
        dragOnto(
            within(library).getByRole("button", { name: "plugins.action.share" }),
            view.container.querySelector("#setting-button4")!
        );
        await waitFor(() =>
            expect(toast.show).toHaveBeenCalledWith({ title: "plugins.detail.saveFailed" })
        );
    });

    it("swaps two buttons dragged one onto the other, saving both", async () => {
        const setSetting = app();
        const view = open(setSetting);
        await screen.findByRole("region", { name: "Ruedas" });
        dragOnto(
            view.container.querySelector("#setting-button1")!,
            view.container.querySelector("#setting-button2")!
        );
        await waitFor(() => expect(setSetting).toHaveBeenCalledTimes(2));
        expect(setSetting).toHaveBeenCalledWith(manifest.id, "button1", "call.deafen");
        expect(setSetting).toHaveBeenCalledWith(manifest.id, "button2", "call.mic");
        expect(view.container.querySelector("#setting-button1")?.textContent).toContain(
            "plugins.action.deafen"
        );
    });

    it("puts the old values back when the app refuses one half of a swap", async () => {
        const setSetting = app(["knob2"]);
        const view = open(setSetting);
        await screen.findByRole("region", { name: "Ruedas" });
        dragOnto(
            view.container.querySelector("#setting-knob1")!,
            view.container.querySelector("#setting-knob2")!
        );
        // knob1 was taken, knob2 refused: knob1 is set back to what it held.
        await waitFor(() => expect(setSetting).toHaveBeenCalledWith(manifest.id, "knob1", "calls"));
        await waitFor(() =>
            expect(view.container.querySelector("#setting-knob1")?.textContent).toContain(
                "Llamadas"
            )
        );
    });

    it("does the same with no pointer: select a control, then press an action", async () => {
        const setSetting = app();
        const view = open(setSetting);
        await screen.findByRole("region", { name: "Ruedas" });
        const press = view.container.querySelector<HTMLButtonElement>("#setting-press3")!;
        fireEvent.click(press);
        expect(press.getAttribute("aria-pressed")).toBe("true");
        const library = screen.getByRole("complementary", { name: "plugins.replica.library" });
        // A volume group does not fit a press: it is offered, but not usable there.
        expect(
            within(library).getByRole("button", { name: "Música" }).getAttribute("aria-disabled")
        ).toBe("true");
        fireEvent.click(within(library).getByRole("button", { name: "Música" }));
        fireEvent.click(within(library).getByRole("button", { name: "plugins.action.camera" }));
        await waitFor(() =>
            expect(setSetting).toHaveBeenCalledWith(manifest.id, "press3", "call.camera")
        );
        expect(setSetting).toHaveBeenCalledTimes(1);
    });

    it("reads each button and press from the page the device is on, for an app that still names its second page's keys", () => {
        // An app from before pages of your own: its second page is settings of its own, named by the device.
        const copy = (key: string, as: string) => ({
            ...manifest.settings.find((setting) => setting.key === key)!,
            key: as,
            paged: false
        });
        const legacy = {
            settings: [
                ...manifest.settings,
                copy("button1", "page2Button1"),
                copy("press2", "page2Press2")
            ]
        };
        const second = {
            button1: "page2Button1",
            press2: "page2Press2",
            button3: "nowhere",
            button4: "knob1"
        };
        const paged = pagedLayout(layout, legacy, second);
        expect(paged.buttons.map((button) => button.key)).toEqual([
            "page2Button1",
            "button2",
            "button3",
            "button4"
        ]);
        expect(paged.knobs.map((knob) => [knob.turn?.key, knob.press?.key])[1]).toEqual([
            "knob2",
            "page2Press2"
        ]);
        // The first page, or an app older than pages: the layout as declared.
        expect(pagedLayout(layout, legacy, null)).toBe(layout);
        expect(pagedLayout(layout, legacy, {})).toBe(layout);
    });

    it("draws the second page's controls while the device shows it, and says which page it is", async () => {
        const live = {
            knobs: [],
            page: {
                index: 1,
                count: 2,
                slots: {
                    button1: "button1@2",
                    button2: "button2@2",
                    press1: "press1@2",
                    press2: "press2@2"
                }
            }
        };
        const setSetting = app();
        open(setSetting, live, { "@pages": 2 });
        expect(await screen.findByText(/plugins.replica.page/)).toBeTruthy();
        const buttons = screen.getByRole("region", { name: "Botones" });
        const library = screen.getByRole("complementary", { name: "plugins.replica.library" });
        dragOnto(
            within(library).getByRole("button", { name: "plugins.action.camera" }),
            within(buttons).getAllByRole("button")[0]!
        );
        await waitFor(() =>
            expect(setSetting).toHaveBeenCalledWith(manifest.id, "button1@2", "call.camera")
        );
    });

    it("shelves the device's own actions under the app each one reaches, apart from the custom ones", async () => {
        open(app());
        await screen.findByRole("region", { name: "Ruedas" });
        const library = screen.getByRole("complementary", { name: "plugins.replica.library" });
        const own = manifest.actions ?? [];
        expect(own.length).toBeGreaterThan(0);
        for (const category of ["device", "discord", "media", "stream"] as const) {
            const expected = own
                .filter((action) => deviceActionCategory(action.value) === category)
                .map((action) => action.label["es-ES"] ?? action.label["en-US"]);
            expect(expected.length, category).toBeGreaterThan(0);
            const shelf = within(library).getByRole("group", {
                name: `plugins.picker.category.${category}`
            });
            expect(
                within(shelf)
                    .getAllByRole("button")
                    .map((button) => button.textContent)
            ).toEqual(expected);
        }
        expect(
            within(library).queryByRole("group", { name: "plugins.picker.category.custom" })
        ).toBeNull();
    });

    it("draws the whole device on General, with a button's press and hold edited together", async () => {
        const setSetting = app();
        const view = open(setSetting, null, {}, { kind: "general" });
        await screen.findByRole("region", { name: "Botones" });
        // Four keys, not eight: holding a button is part of that button.
        expect(
            within(screen.getByRole("region", { name: "Botones" })).getAllByRole(
                "button"
            )
        ).toHaveLength(4);
        fireEvent.click(view.container.querySelector("#setting-button2")!);
        const hold = manifest.settings.find((setting) => setting.key === "hold2")!;
        const holdName = hold.label["es-ES"] ?? hold.label["en-US"]!;
        // The part's own name picks it; the picker beside it carries the same name.
        const pick = screen
            .getAllByRole("button", { name: holdName })
            .find((button) => button.hasAttribute("aria-pressed"))!;
        expect(pick.getAttribute("aria-pressed")).toBe("false");
        fireEvent.click(pick);
        expect(pick.getAttribute("aria-pressed")).toBe("true");
        const library = screen.getByRole("complementary", { name: "plugins.replica.library" });
        fireEvent.click(within(library).getByRole("button", { name: "plugins.action.camera" }));
        await waitFor(() =>
            expect(setSetting).toHaveBeenCalledWith(manifest.id, "hold2", "call.camera")
        );
    });

    it("opens the screen's own settings when the screen is picked", async () => {
        open(app(), null, {}, { kind: "general" });
        const display = await screen.findByRole("button", { name: "plugins.replica.screen" });
        fireEvent.click(display);
        expect(display.getAttribute("aria-pressed")).toBe("true");
        const brightness = manifest.settings.find((setting) => setting.key === "brightness")!;
        expect(
            screen.getAllByText(brightness.label["es-ES"] ?? brightness.label["en-US"]!).length
        ).toBeGreaterThan(0);
        // A knob's own picture stays with that knob, not on the screen's list.
        const knobImage = manifest.settings.find((setting) => setting.key === "knob1Image")!;
        expect(
            screen.queryByText(knobImage.label["es-ES"] ?? knobImage.label["en-US"]!)
        ).toBeNull();
    });

    it("narrows the list to what is typed", async () => {
        open(app());
        await screen.findByRole("region", { name: "Ruedas" });
        const library = screen.getByRole("complementary", { name: "plugins.replica.library" });
        fireEvent.change(within(library).getByRole("textbox", { name: "plugins.replica.find" }), {
            target: { value: "músi" }
        });
        expect(
            within(library)
                .getAllByRole("button")
                .map((button) => button.textContent)
        ).toEqual(["Música"]);
        fireEvent.change(within(library).getByRole("textbox", { name: "plugins.replica.find" }), {
            target: { value: "zzz" }
        });
        expect(within(library).getByText("plugins.replica.noMatch")).toBeTruthy();
    });
});

describe("a control that runs a list of actions", () => {
    const values = readPluginSettingValues(manifest.settings, {});
    const slots = new Map(
        manifest.settings
            .filter((setting) => setting.kind === "choice" || setting.kind === "action")
            .map((setting) => [setting.key, setting] as const)
    );
    const slot = (key: string) => slots.get(key) as Parameters<typeof replicaDrop>[1];
    const library = (value: string) => ({ from: "library", kind: "action", value }) as const;

    it("takes a dropped action after the others, keeps one as plain text, and replaces on request", () => {
        // Nothing held: the action alone, as before.
        expect(replicaDrop(library("call.share"), slot("press2"), slots, values)).toEqual({
            press2: "call.share"
        });
        // Something held: appended.
        expect(replicaDrop(library("call.share"), slot("button1"), slots, values)).toEqual({
            button1: [{ action: "call.mic" }, { action: "call.share" }]
        });
        const two = { ...values, button1: [{ action: "call.mic" }, { action: "call.share" }] };
        expect(replicaDrop(library("call.camera"), slot("button1"), slots, two)).toEqual({
            button1: [{ action: "call.mic" }, { action: "call.share" }, { action: "call.camera" }]
        });
        // Replace takes the place of the whole list; Nothing always clears it.
        expect(replicaDrop(library("call.camera"), slot("button1"), slots, two, "replace")).toEqual(
            { button1: "call.camera" }
        );
        expect(replicaDrop(library("none"), slot("button1"), slots, two)).toEqual({
            button1: null
        });
        // A full list takes no more.
        const full = {
            ...values,
            button1: Array.from({ length: 8 }, () => ({ action: "call.mic" }))
        };
        expect(replicaDrop(library("call.share"), slot("button1"), slots, full)).toBeNull();
        // An action that lasts while held cannot join a list, and a drop meant to add to it does not throw the list away.
        const held = { held: new Set(["device:discord.ptt"]) };
        expect(
            replicaDrop(library("device:discord.ptt"), slot("button1"), slots, two, "append", held)
        ).toBeNull();
        // Replacing the list is still there, on purpose.
        expect(
            replicaDrop(library("device:discord.ptt"), slot("button1"), slots, two, "replace", held)
        ).toEqual({ button1: "device:discord.ptt" });
        expect(
            replicaDrop(
                library("call.camera"),
                slot("button1"),
                slots,
                { ...values, button1: "device:discord.ptt" },
                "append",
                held
            )
        ).toEqual({ button1: "call.camera" });
        // A list moves whole when two controls swap.
        expect(replicaDrop({ from: "slot", key: "button1" }, slot("press1"), slots, two)).toEqual({
            button1: null,
            press1: two.button1
        });
    });

    it("adds from the list to what the selected control runs, and offers to use only that one", async () => {
        const setSetting = app();
        const view = open(setSetting, null, {}, { kind: "general" });
        await screen.findByRole("region", { name: "Botones" });
        fireEvent.click(view.container.querySelector("#setting-button1")!);
        const shelf = screen.getByRole("complementary", { name: "plugins.replica.library" });
        fireEvent.click(within(shelf).getByRole("button", { name: "plugins.action.camera" }));
        await waitFor(() =>
            expect(setSetting).toHaveBeenCalledWith(manifest.id, "button1", [
                { action: "call.mic" },
                { action: "call.camera" }
            ])
        );
        // Both are shown on the control, and the editor lists them in order.
        expect(view.container.querySelector("#setting-button1")?.textContent).toContain("+1");
        expect(await screen.findByLabelText("plugins.steps.step(2)")).toBeTruthy();
        fireEvent.click(
            await screen.findByRole("button", { name: "plugins.replica.replaceInstead" })
        );
        await waitFor(() =>
            expect(setSetting).toHaveBeenLastCalledWith(manifest.id, "button1", "call.camera")
        );
    });

    it("refuses a held action dropped on a list without Alt, says so, and replaces it with Alt", async () => {
        const setSetting = app();
        const list = [{ action: "call.mic" }, { action: "call.share" }];
        const view = open(setSetting, null, { button1: list }, { kind: "general" });
        await screen.findByRole("region", { name: "Botones" });
        const shelf = screen.getByRole("complementary", { name: "plugins.replica.library" });
        const hold = within(shelf).getByRole("button", {
            name: "Mantener para silenciar la rueda 1"
        });
        const button1 = view.container.querySelector("#setting-button1")!;
        dragOnto(hold, button1);
        expect(
            await screen.findByText((text) => text.startsWith("plugins.replica.refused("))
        ).toBeTruthy();
        expect(setSetting).not.toHaveBeenCalled();
        const dataTransfer = transfer();
        fireEvent.dragStart(hold, { dataTransfer });
        expect(fireEvent.dragOver(button1, { dataTransfer })).toBe(false);
        // jsdom has no DragEvent, so Alt is set on the event itself.
        const drop = createEvent.drop(button1, { dataTransfer });
        Object.defineProperty(drop, "altKey", { value: true });
        fireEvent(button1, drop);
        fireEvent.dragEnd(hold, { dataTransfer });
        await waitFor(() =>
            expect(setSetting).toHaveBeenCalledWith(manifest.id, "button1", "device:hold1")
        );
        expect(
            screen.queryByText((text) => text.startsWith("plugins.replica.refused("))
        ).toBeNull();
    });

    it("offers to use only a refused action picked from the list", async () => {
        const setSetting = app();
        const list = [{ action: "call.mic" }, { action: "call.share" }];
        const view = open(setSetting, null, { button1: list }, { kind: "general" });
        await screen.findByRole("region", { name: "Botones" });
        fireEvent.click(view.container.querySelector("#setting-button1")!);
        const shelf = screen.getByRole("complementary", { name: "plugins.replica.library" });
        fireEvent.click(
            within(shelf).getByRole("button", { name: "Mantener para silenciar la rueda 1" })
        );
        const notice = await screen.findByText((text) =>
            text.startsWith("plugins.replica.refused(")
        );
        expect(setSetting).not.toHaveBeenCalled();
        fireEvent.click(
            within(notice.closest("p")!).getByRole("button", {
                name: "plugins.replica.replaceInstead"
            })
        );
        await waitFor(() =>
            expect(setSetting).toHaveBeenCalledWith(manifest.id, "button1", "device:hold1")
        );
    });

    it("reorders, removes and sets the wait of a control's steps, saving each change", async () => {
        const setSetting = app();
        const list = [{ action: "call.mic" }, { action: "call.camera" }, { action: "call.share" }];
        const view = open(setSetting, null, { button1: list }, { kind: "general" });
        await screen.findByRole("region", { name: "Botones" });
        fireEvent.click(view.container.querySelector("#setting-button1")!);

        fireEvent.click(await screen.findByRole("button", { name: "plugins.steps.down(1)" }));
        await waitFor(() =>
            expect(setSetting).toHaveBeenLastCalledWith(manifest.id, "button1", [
                { action: "call.camera" },
                { action: "call.mic" },
                { action: "call.share" }
            ])
        );
        // The first step has nothing to wait for; the others have a wait in seconds.
        expect(screen.queryByLabelText("plugins.steps.wait(1)")).toBeNull();
        fireEvent.change(await screen.findByLabelText("plugins.steps.wait(2)"), {
            target: { value: "1.5" }
        });
        await waitFor(() =>
            expect(setSetting).toHaveBeenLastCalledWith(manifest.id, "button1", [
                { action: "call.camera" },
                { action: "call.mic", delay: 1500 },
                { action: "call.share" }
            ])
        );
        // Removing the first step makes the next one first, which has nothing to wait for.
        fireEvent.click(await screen.findByRole("button", { name: "plugins.steps.remove(1)" }));
        await waitFor(() =>
            expect(setSetting).toHaveBeenLastCalledWith(manifest.id, "button1", [
                { action: "call.mic" },
                { action: "call.share" }
            ])
        );
    });

    it("moves a step with the pointer too, by its grip", async () => {
        const setSetting = app();
        const list = [{ action: "call.mic" }, { action: "call.camera" }];
        const view = open(setSetting, null, { button1: list }, { kind: "general" });
        await screen.findByRole("region", { name: "Botones" });
        fireEvent.click(view.container.querySelector("#setting-button1")!);
        const rows = (await screen.findAllByRole("listitem")).filter((item) =>
            item.querySelector(":scope > span[draggable=true]")
        );
        expect(rows).toHaveLength(2);
        dragOnto(rows[0]!.querySelector(":scope > span[draggable=true]")!, rows[1]!);
        await waitFor(() =>
            expect(setSetting).toHaveBeenLastCalledWith(manifest.id, "button1", [
                { action: "call.camera" },
                { action: "call.mic" }
            ])
        );
    });
});

describe("the apps a device reaches", () => {
    it("are named only where an assigned action needs one, with the setup in a dialog", async () => {
        open(async () => ({}), null, { button1: "device:stream.record" }, { kind: "general" });
        await screen.findByRole("region", { name: "Botones" });
        // Selected control is knob 1, which runs no streaming action.
        expect(document.getElementById("group-stream")).toBeNull();
        fireEvent.click(document.getElementById("setting-button1")!);
        const row = await waitFor(() => document.getElementById("group-stream") ?? Promise.reject(new Error("no row")));
        expect(document.getElementById("setting-streamSecret")).toBeNull();
        fireEvent.click(within(row).getByRole("button", { name: "plugins.apps.connect" }));
        await waitFor(() => expect(document.getElementById("setting-streamSecret")).not.toBeNull());
    });
});
