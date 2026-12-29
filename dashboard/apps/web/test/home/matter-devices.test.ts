import { describe, expect, it } from "vitest";
import { placesCatalogs } from "@polaris-app/places/messages";
import * as matter from "@polaris-app/places/src/lib/matter-devices";
import { readingLine } from "@polaris-app/places/src/lib/device-kinds";
import * as automation from "@polaris-app/places/src/lib/automation-kinds";
import { placesRefusalText } from "@polaris-app/places/src/lib/refusal-text";
import * as connections from "@polaris-app/places/src/lib/device-connections";
import * as signaling from "../../../../services/matter-bridge/src/signaling.mjs";
import { deviceCommissionSentence } from "@polaris-app/places/src/lib/matter-code";

/** A color lamp on endpoint 1, lit at half level. */
const LAMP = {
    "0/40/1": "Test Vendor",
    "0/40/3": "Test Lamp",
    "0/40/10": "1.2.3",
    "1/29/0": [{ "0": 0x10d, "1": 1 }],
    "1/6/0": true,
    "1/8/0": 127,
    "1/768/0": 127,
    "1/768/1": 127,
    "1/768/7": 370,
    "1/768/16395": 153,
    "1/768/16396": 500,
    "1/768/65532": 17
};

/** A plug, off, and a remote with two momentary buttons that count presses. */
const PLUG = { "1/29/0": [{ "0": 0x10a, "1": 1 }], "1/6/0": false };
const REMOTE = {
    "0/40/3": "Test Remote",
    "1/29/0": [{ "0": 0x0f, "1": 1 }],
    "1/59/65532": 2 | 8 | 16,
    "2/29/0": [{ "0": 0x0f, "1": 1 }],
    "2/59/65532": 2,
    "3/47/12": 150,
    "3/47/14": 0
};

function kindsOf(attributes: matter.MatterAttributes) {
    return matter.endpointsOf(attributes).map((endpoint) => matter.endpointKind(endpoint));
}

describe("Matter device kinds from clusters", () => {
    it("reads a lamp, a plug and a remote from what they serve", () => {
        expect(kindsOf(LAMP)).toEqual(["light"]);
        expect(kindsOf(PLUG)).toEqual(["outlet"]);
        expect(kindsOf(REMOTE)).toEqual(["remote", "remote", null]);
    });

    it("calls a load with on/off and no lighting type a switch", () => {
        expect(kindsOf({ "1/29/0": [{ "0": 0x10f }], "1/6/0": true })).toEqual(["switch"]);
        expect(kindsOf({ "1/29/0": [{ deviceType: 0x100 }], "1/6/0": true })).toEqual(["light"]);
    });

    it("leaves the root endpoint and a bridge's own endpoint out", () => {
        expect(matter.endpointsOf({ "0/40/3": "x" })).toEqual([]);
        expect(kindsOf({ "1/29/0": [{ "0": 0x0e }] })).toEqual([null]);
    });
});

describe("Matter state decode", () => {
    it("reads on, off and not yet", () => {
        expect(matter.stateOf(LAMP, 1)).toBe("on");
        expect(matter.stateOf(PLUG, 1)).toBe("off");
        expect(matter.stateOf({}, 1)).toBe("unknown");
    });

    it("decodes a color lamp's level, white range and color", () => {
        expect(matter.lightSettingsOf(LAMP, 1)).toEqual({
            brightness: { level: 50 },
            temperature: { kelvin: 2703, min: 2000, max: 6536 },
            color: { hue: 180, saturation: 50 }
        });
    });

    it("gives no level for a lamp that is off, and no settings for a plain relay", () => {
        const off = { ...LAMP, "1/6/0": false };
        expect(matter.lightSettingsOf(off, 1)?.brightness).toEqual({ level: null });
        expect(matter.lightSettingsOf(PLUG, 1)).toBeNull();
    });

    it("reads identity and a battery", () => {
        expect(matter.identityOf(LAMP)).toEqual({
            name: null,
            model: "Test Lamp",
            vendor: "Test Vendor",
            firmware: "1.2.3"
        });
        expect(matter.batteryOf(REMOTE)).toEqual({ percent: 75, critical: false });
        expect(matter.batteryOf({ "3/47/14": 2 })).toEqual({ percent: null, critical: true });
        expect(matter.batteryOf(LAMP)).toEqual({ percent: null, critical: false });
    });
});

describe("Matter commands", () => {
    it("turns on and off", () => {
        expect(matter.onOffCommand(true)).toMatchObject({ cluster: 6, command: "On" });
        expect(matter.onOffCommand(false)).toMatchObject({ cluster: 6, command: "Off" });
    });

    it("scales a level, a white and a color onto the wire", () => {
        expect(matter.lightCommand({ action: "set-brightness", level: 50 })).toMatchObject({
            cluster: 8,
            command: "MoveToLevelWithOnOff",
            payload: { level: 127 }
        });
        expect(matter.lightCommand({ action: "set-color-temp", kelvin: 2500 })).toMatchObject({
            cluster: 0x300,
            payload: { colorTemperatureMireds: 400 }
        });
        expect(
            matter.lightCommand({ action: "set-color", hue: 180, saturation: 50 })
        ).toMatchObject({
            command: "MoveToHueAndSaturation",
            payload: { hue: 127, saturation: 127 }
        });
        expect(
            matter.lightCommand({ action: "set-color", hue: 360, saturation: 100 }).payload
        ).toMatchObject({ hue: 254, saturation: 254 });
    });
});

describe("Matter remotes", () => {
    const buttons = matter.buttonsOf(REMOTE);
    const press = (endpointId: number, event: number, count = 1): matter.MatterPress => ({
        number: 1,
        endpointId,
        event,
        count,
        at: 1_000
    });

    it("numbers the buttons by endpoint and reads what each supports", () => {
        expect(buttons).toEqual([
            { endpointId: 1, number: 1, longPress: true, multiPress: true },
            { endpointId: 2, number: 2, longPress: false, multiPress: false }
        ]);
    });

    it("words a press, counting presses where the button does", () => {
        expect(matter.pressWord(buttons, press(1, 6, 1))).toBe("button-1-short");
        expect(matter.pressWord(buttons, press(1, 6, 2))).toBe("button-1-double");
        expect(matter.pressWord(buttons, press(1, 6, 3))).toBe("button-1-triple");
        expect(matter.pressWord(buttons, press(1, 2))).toBe("button-1-long");
        expect(matter.pressWord(buttons, press(2, 1))).toBe("button-2-short");
    });

    it("ignores the initial press of a counting button, and a button it does not have", () => {
        expect(matter.pressWord(buttons, press(1, 1))).toBeNull();
        expect(matter.pressWord(buttons, press(9, 1))).toBeNull();
    });

    it("keeps a node's id and an endpoint's apart", () => {
        expect(matter.externalIdOf(7, 1)).toBe("7:1");
        expect(matter.externalIdOf(7, null)).toBe("7");
        expect(matter.parseExternalId("7:1")).toEqual({ nodeId: 7, endpointId: 1 });
        expect(matter.parseExternalId("7")).toEqual({ nodeId: 7, endpointId: null });
        expect(matter.parseExternalId("7:x")).toBeNull();
    });

    it("reads a press word in the reader's language and offers its siblings to an automation", () => {
        expect(readingLine({ value: "button-2-double", unit: "" })).toBe("Button 2 pressed twice");
        expect(automation.readingWordsFor("button-2-double")).toEqual([
            "button-2-short",
            "button-2-double",
            "button-2-triple",
            "button-2-long"
        ]);
        expect(automation.attributesFor("remote")).toContain("reading");
    });

    it("reads a press word back the one way it is written", () => {
        expect(matter.parsePressWord("button-12-long")).toEqual({ button: 12, how: "long" });
        expect(matter.parsePressWord("button-1-quadruple")).toBeNull();
        expect(matter.parsePressWord("button-x-short")).toBeNull();
        expect(matter.parsePressWord("open")).toBeNull();
    });
});

describe("the bridge's door for devices", () => {
    it("keeps only the clusters Polaris reads, and the basics from the root only", () => {
        expect(
            signaling.nodeAttributes({
                "0/40/3": "kept",
                "1/40/3": "dropped",
                "1/6/0": true,
                "1/6/65528": [],
                "1/4/0": 1,
                "1/59/1": 0
            })
        ).toEqual({ "0/40/3": "kept", "1/6/0": true, "1/6/65528": [], "1/59/1": 0 });
    });

    it("names a node path and nothing wider", () => {
        expect(signaling.nodePath("/nodes/12")).toEqual({ nodeId: 12, rest: "" });
        expect(signaling.nodePath("/nodes/12/events")).toEqual({ nodeId: 12, rest: "/events" });
        expect(signaling.nodePath("/nodes/x")).toBeNull();
        expect(signaling.nodePath("/nodes/12/../1")).toBeNull();
    });

    it("sends only on/off, level and color, with numbers", () => {
        const ok = signaling.deviceCommandArgs(5, {
            endpointId: 1,
            cluster: 8,
            command: "MoveToLevelWithOnOff",
            payload: { level: 100, transitionTime: 0 }
        });
        expect(ok).toMatchObject({ node_id: 5, endpoint_id: 1, cluster_id: 8 });
        const bad = (body: unknown) => signaling.deviceCommandArgs(5, body);
        expect(bad({ endpointId: 1, cluster: 6, command: "OnWithTimedOff" })).toBeNull();
        expect(bad({ endpointId: 1, cluster: 0x101, command: "LockDoor" })).toBeNull();
        expect(
            bad({
                endpointId: 1,
                cluster: 8,
                command: "MoveToLevelWithOnOff",
                payload: { level: "1" }
            })
        ).toBeNull();
        expect(bad({ endpointId: -1, cluster: 6, command: "On" })).toBeNull();
        expect(bad(null)).toBeNull();
    });

    it("keeps a remote's presses and drops every other event", () => {
        const frame = (cluster: number, event: number) => ({
            event: "node_event",
            data: {
                node_id: 4,
                endpoint_id: 1,
                cluster_id: cluster,
                event_id: event,
                event_number: 9,
                data: { totalNumberOfPressesCounted: 2 }
            }
        });
        expect(signaling.switchPress(frame(0x3b, 6))?.press).toMatchObject({
            number: 9,
            endpointId: 1,
            event: 6,
            count: 2
        });
        expect(signaling.switchPress(frame(0x3b, 3))).toBeNull();
        expect(signaling.switchPress(frame(0x06, 1))).toBeNull();
        expect(signaling.switchPress({ event: "attribute_updated" })).toBeNull();
    });

    it("dates a press by the device's clock only when it is the epoch one", () => {
        const now = Date.UTC(2026, 11, 18);
        expect(signaling.pressTime({ timestamp: now - 500, timestamp_type: 1 }, now)).toBe(
            now - 500
        );
        expect(signaling.pressTime({ timestamp: 86_400_000, timestamp_type: 0 }, now)).toBe(now);
        expect(signaling.pressTime({ timestamp: 86_400_000, timestamp_type: 1 }, now)).toBe(now);
        expect(signaling.pressTime({ timestamp: now }, now)).toBe(now);
    });

    it("tells a code that says the device is off the network", () => {
        expect(signaling.threadOnly({ discovery_capabilities: 2 })).toBe(true);
        expect(signaling.threadOnly({ discovery_capabilities: 6 })).toBe(false);
        expect(signaling.threadOnly({ discovery_capabilities: ["BLE"] })).toBe(true);
        expect(signaling.threadOnly({ discovery_capabilities: ["BLE", "OnNetwork"] })).toBe(false);
        expect(signaling.threadOnly({})).toBe(false);
        expect(signaling.commissionRefusal("thread-only")).toBe("thread-only");
    });
});

describe("what a person is told when a device cannot be added", () => {
    const reasons = [
        "invalid-payload",
        "passcode-mismatch",
        "thread-only",
        "not-discovered",
        "attestation-rejected",
        "failed"
    ];

    it("names a Thread border router where the device was not found", () => {
        expect(deviceCommissionSentence("thread-only")).toMatch(/Thread border router/);
        expect(deviceCommissionSentence("not-discovered")).toMatch(/Thread border router/);
    });

    it("has every sentence in each language, none of them the English", () => {
        for (const locale of ["en-US", "es-ES"] as const) {
            const t = placesCatalogs.translator(locale, "places");
            for (const reason of reasons) {
                const english = deviceCommissionSentence(reason);
                const said = placesRefusalText(t, english);
                if (locale === "es-ES") expect(said).not.toBe(english);
                expect(said.length).toBeGreaterThan(10);
            }
        }
    });
});

describe("the Matter connection", () => {
    const entry = connections.deviceConnection("matter")!;
    const code = entry.fields.find((field) => field.key === "code")!;

    it("brings every kind a Matter device can be", () => {
        expect(entry.kinds).toEqual(["light", "outlet", "switch", "remote", "sensor"]);
    });

    it("writes a pasted code in one form and refuses a wrong one", () => {
        expect(connections.normalizeField(code, " 3497-0112-332 ")).toBe("34970112332");
        expect(connections.normalizeField(code, "mt:y.k90 sy00kaa0648g00")).toBe(
            "MT:Y.K90SY00KAA0648G00"
        );
        expect(connections.fieldIssue(code, "34970112333")).toBeTruthy();
        expect(connections.fieldIssue(code, "3497-0112-332")).toBeNull();
    });

    it("is not complete on a half-typed code", () => {
        expect(connections.fieldsComplete(entry, { code: "3497" })).toBe(false);
        expect(connections.fieldsComplete(entry, { code: "34970112332" })).toBe(true);
        expect(connections.fieldsComplete(entry, {})).toBe(false);
    });
});
