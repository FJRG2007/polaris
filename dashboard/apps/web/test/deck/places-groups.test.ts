/**
 * Places on a deck, several things at once: a light group and a list of
 * devices as one key, and a device that left its connections saying so on its
 * own key instead of going quiet.
 */

import { describe, expect, it } from "vitest";

const { placesDeckActions, devicesNext, devicesState, groupNext, groupState } = await import(
    "@polaris-app/places/src/lib/deck-actions"
);

const action = (id: string) => placesDeckActions().find((entry) => entry.id === id)!;

const GROUP = "33333333-3333-4333-8333-333333333333";
const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

const light = (state: string, online = true) => ({ id: "x", name: "Lamp", state, online });
const groups = (state: "on" | "off" | "mixed", lights = [light("on"), light("off")]) => ({
    groups: [{ id: GROUP, name: "Living room", state, lights }]
});
const device = (id: string, state: string, extra: Record<string, unknown> = {}) => ({
    id,
    name: id === A ? "Living room lamp" : "Kitchen",
    state,
    online: true,
    operable: true,
    actions: ["turn-on", "turn-off"],
    ...extra
});

describe("a light group on a key", () => {
    const toggle = action("places.light-group");

    it("goes through the group tool, as an assistant would", () => {
        expect(toggle.run.tool).toBe("places_light_group_control");
        expect(toggle.read!.tool).toBe("places_light_groups");
        expect(toggle.scope).toBe("home.control");
        expect(toggle.kind).toBe("toggle");
    });

    it("lists the groups by name with their size, for the picker", () => {
        expect(toggle.fields[0]!.choices!.pick(groups("on"))).toEqual([
            { value: GROUP, label: "Living room (2)" }
        ]);
    });

    it("turns off when every light is on, and on for anything else", () => {
        expect(groupNext(groups("on"), GROUP)).toBe("turn-off");
        expect(groupNext(groups("mixed"), GROUP)).toBe("turn-on");
        expect(groupNext(groups("off"), GROUP)).toBe("turn-on");
        expect(groupNext(groups("on"), "someone-else")).toBeNull();
        expect(toggle.run.input({ group: GROUP }, { read: groups("on") })).toEqual({
            group: GROUP,
            action: "turn-off"
        });
        expect(toggle.run.input({ group: "gone" }, { read: groups("on") })).toBeNull();
    });

    it("draws lit, a count, dark and offline", () => {
        const options = { group: GROUP };
        const lit = [light("on"), light("on")];
        expect(groupState(groups("on", lit), "en-US", options)).toMatchObject({
            tone: "ok",
            on: true
        });
        expect(groupState(groups("mixed"), "en-US", options)).toMatchObject({
            tone: "warn",
            on: false,
            value: "1/2"
        });
        expect(groupState(groups("off", [light("off")]), "en-US", options)).toMatchObject({
            tone: "idle",
            on: false
        });
        expect(
            groupState(groups("off", [light("off", false)]), "es-ES", options)
        ).toMatchObject({ tone: "bad", detail: "Sin conexión" });
    });

    it("shows at once what the press does", () => {
        const options = { group: GROUP };
        const state = groupState(groups("mixed"), "en-US", options);
        expect(toggle.read!.press!(state, options, groups("mixed"), "en-US")).toEqual({
            face: { tone: "ok", on: true, icon: "lightbulb" }
        });
    });
});

describe("several devices on a key", () => {
    const several = action("places.devices-switch");
    const ids = [A, B];

    it("keeps a list of devices in one setting and refuses nonsense", () => {
        const parsed = several.options.safeParse({ deviceIds: `${A}, ${B}` });
        expect(parsed.success && parsed.data).toEqual({ deviceIds: [A, B], command: "toggle" });
        expect(several.options.safeParse({ deviceIds: "" }).success).toBe(false);
        expect(several.options.safeParse({ deviceIds: "not-an-id" }).success).toBe(false);
        expect(
            several.options.safeParse({ deviceIds: Array(21).fill(A).join(",") }).success
        ).toBe(false);
        expect(several.options.safeParse({ deviceIds: A, command: "dump" }).success).toBe(false);
    });

    it("is a multiple pick of anything that switches, and one command", () => {
        const [list, command] = several.fields;
        expect(list!.multiple).toBe(true);
        expect(
            list!.choices!.pick({
                devices: [
                    device(A, "on"),
                    { ...device(B, "on"), actions: ["lock"] },
                    { ...device("c", "on"), name: "Plug" }
                ]
            })
        ).toEqual([
            { value: A, label: "Living room lamp" },
            { value: "c", label: "Plug" }
        ]);
        expect(command!.fixed!.map((choice) => choice.label["es-ES"])).toEqual([
            "Alternar",
            "Encender",
            "Apagar"
        ]);
    });

    it("toggles to off only when every one is on, to on otherwise", () => {
        const both = (a: string, b: string) => ({ devices: [device(A, a), device(B, b)] });
        expect(devicesNext("toggle", both("on", "on"), ids)).toBe("turn-off");
        expect(devicesNext("toggle", both("on", "off"), ids)).toBe("turn-on");
        expect(devicesNext("toggle", both("off", "off"), ids)).toBe("turn-on");
        expect(devicesNext("turn-off", both("off", "off"), ids)).toBe("turn-off");
        expect(devicesNext("toggle", { devices: [] }, ids)).toBeNull();
        expect(
            several.run.input(
                { deviceIds: ids, command: "toggle" },
                { read: both("on", "on") }
            )
        ).toEqual({ deviceIds: ids, action: "turn-off" });
        expect(several.run.tool).toBe("places_devices_switch");
    });

    it("counts only the devices that can answer, and says when none can", () => {
        const options = { deviceIds: ids };
        expect(
            devicesState({ devices: [device(A, "on"), device(B, "on")] }, "en-US", options)
        ).toMatchObject({ tone: "ok", on: true });
        expect(
            devicesState({ devices: [device(A, "on"), device(B, "off")] }, "en-US", options)
        ).toMatchObject({ tone: "warn", on: false, value: "1/2" });
        // The one that is gone is not counted against the others.
        expect(
            devicesState(
                { devices: [device(A, "on"), device(B, "off", { gone: "away" })] },
                "en-US",
                options
            )
        ).toMatchObject({ tone: "ok", on: true });
        expect(
            devicesState(
                {
                    devices: [
                        device(A, "on", { online: false }),
                        device(B, "off", { gone: "away" })
                    ]
                },
                "es-ES",
                options
            )
        ).toMatchObject({ tone: "bad", detail: "Sin conexión" });
    });
});

describe("a device that left its connections", () => {
    const toggle = action("places.device-toggle");
    const gone = (kind: "away" | "back") => ({
        devices: [
            {
                id: A,
                name: "Kitchen",
                state: "off",
                online: true,
                gone: kind,
                operable: false,
                actions: []
            }
        ]
    });

    it("says so on its key, in the reader's language, and draws no press", () => {
        expect(toggle.read!.pick(gone("away"), "en-US")).toEqual({
            tone: "bad",
            detail: "Not here"
        });
        expect(toggle.read!.pick(gone("away"), "es-ES")).toEqual({
            tone: "bad",
            detail: "No está"
        });
        expect(toggle.read!.pick(gone("back"), "en-US")).toEqual({
            tone: "bad",
            detail: "Restore it"
        });
        const state = toggle.read!.pick(gone("away"), "en-US");
        expect(toggle.read!.press!(state, { deviceId: A }, gone("away"), "en-US")).toBeUndefined();
    });

    it("is left out of every picker, since it takes no command", () => {
        expect(toggle.fields[0]!.choices!.pick(gone("away"))).toEqual([]);
    });

    it("says so on a device's own key too, in its kind's icon", () => {
        const own = action("places.device");
        expect(
            own.read!.pick({ devices: [{ ...gone("away").devices[0], kind: "switch" }] }, "en-US")
        ).toEqual({ tone: "bad", icon: "lightbulb", detail: "Not here" });
    });
});

describe("a press sent twice lands where its key showed it going (BUG-0454)", () => {
    // The first arrival already did it; the second reads that. As a bare
    // toggle it flipped the lights back; with `on` it asks for the same again.
    it("a light group asks for what the key showed, whatever the group reads now", () => {
        const group = action("places.light-group");
        expect(group.run.input({ group: GROUP }, { read: groups("off"), on: false })).toEqual({
            group: GROUP,
            action: "turn-off"
        });
        expect(group.run.input({ group: GROUP }, { read: groups("on"), on: true })).toEqual({
            group: GROUP,
            action: "turn-on"
        });
        // An older plugin says nothing: the group's own state decides, as before.
        expect(group.run.input({ group: GROUP }, { read: groups("off") })).toEqual({
            group: GROUP,
            action: "turn-on"
        });
    });

    it("several devices set to toggle do the same, and a fixed command stays fixed", () => {
        const several = action("places.devices-switch");
        const ids = [A, B];
        const off = { devices: [device(A, "off"), device(B, "off")] };
        expect(
            several.run.input({ deviceIds: ids, command: "toggle" }, { read: off, on: false })
        ).toEqual({
            deviceIds: ids,
            action: "turn-off"
        });
        expect(
            several.run.input({ deviceIds: ids, command: "turn-on" }, { read: off, on: false })
        ).toEqual({
            deviceIds: ids,
            action: "turn-on"
        });
    });

    it("one device's switch key, and its own key, ask for what the key showed", () => {
        const DEVICE = "22222222-2222-4222-8222-222222222222";
        expect(
            action("places.device-toggle").run.input(
                { deviceId: DEVICE },
                { current: { tone: "idle", on: false }, on: false }
            )
        ).toEqual({ deviceId: DEVICE, action: "turn-off", wait: false });
        const own = action("places.device");
        const read = (state: string, actions: string[]) => ({
            devices: [{ id: DEVICE, name: "Thing", online: true, operable: true, state, actions }]
        });
        expect(
            own.run.input(
                { deviceId: DEVICE },
                { read: read("off", ["turn-on", "turn-off"]), on: false }
            )
        ).toEqual({ deviceId: DEVICE, action: "turn-off", wait: false });
        expect(
            own.run.input(
                { deviceId: DEVICE },
                { read: read("locked", ["lock", "unlock"]), on: true }
            )
        ).toEqual({ deviceId: DEVICE, action: "lock", wait: false });
        // An opener always opens: what it shows has nothing to say about that.
        expect(
            own.run.input({ deviceId: DEVICE }, { read: read("locked", ["open"]), on: false })
        ).toEqual({
            deviceId: DEVICE,
            action: "open",
            wait: false
        });
    });

    it("camera privacy asks for what the key showed", () => {
        const privacy = action("places.camera-privacy");
        expect(
            privacy.run.input({ target: "all" }, { current: { tone: "ok", on: true }, on: true })
        ).toEqual({ target: "all", private: true });
    });

    it("every key that works one device answers as soon as the command is sent", () => {
        const controls = placesDeckActions().filter(
            (entry) => entry.run.tool === "places_device_control"
        );
        expect(controls.length).toBeGreaterThan(5);
        const DEVICE = "22222222-2222-4222-8222-222222222222";
        const read = {
            devices: [
                {
                    id: DEVICE,
                    name: "Thing",
                    online: true,
                    operable: true,
                    state: "on",
                    actions: ["turn-on", "turn-off"],
                    climate: { target: 22, min: 16, max: 30, step: 0.5 }
                }
            ]
        };
        for (const entry of controls) {
            const sent = entry.run.input(
                {
                    deviceId: DEVICE,
                    command: "turn-on",
                    level: 50,
                    change: 1,
                    kelvin: 2700,
                    value: "x"
                },
                { read, current: { tone: "ok", on: true } }
            );
            if (sent !== null) expect(sent).toMatchObject({ wait: false });
        }
    });
});
