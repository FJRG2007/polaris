/**
 * The sensors a Zigbee house brings: what Zigbee2MQTT announces for a Sonoff
 * SNZB-02D thermometer and an Aqara smoke detector, what a Matter hub says of
 * the same kind of thing, and which readings are an alarm.
 *
 * The broker is replaced. Nothing here is about MQTT.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ readRetained: vi.fn(), publish: vi.fn(), watchTopics: vi.fn() }));

vi.mock("@polaris-app/places/src/lib/integrations/mqtt-broker", () => ({
    BrokerError: class extends Error {
        kind = "unreachable";
    },
    readRetained: mocks.readRetained,
    publish: mocks.publish,
    watchTopics: mocks.watchTopics
}));

const { mqttDiscoveryDriver, forgetHeard } = await import(
    "@polaris-app/places/src/lib/drivers/mqtt-discovery"
);
const matter = await import("@polaris-app/places/src/lib/matter-devices");
const { hazardOf } = await import("@polaris-app/places/src/lib/device-kinds");

const BROKER = { host: "10.0.1.20", port: "1883", prefix: "homeassistant" };

/** A description as Zigbee2MQTT writes it: an availability list, a bracketed
 *  template and a null name on a device's main entity. */
function z2m(
    unit: string,
    name: string,
    component: string,
    object: string,
    extra: Record<string, unknown> = {}
): [string, Record<string, unknown>] {
    return [
        `homeassistant/${component}/${unit}/${object}/config`,
        {
            unique_id: `${unit}_${object}_zigbee2mqtt`,
            name: null,
            state_topic: `zigbee2mqtt/${name}`,
            value_template: `{{ value_json["${object}"] }}`,
            availability: [
                { topic: "zigbee2mqtt/bridge/state", value_template: "{{ value_json.state }}" },
                {
                    topic: `zigbee2mqtt/${name}/availability`,
                    value_template: "{{ value_json.state }}"
                }
            ],
            availability_mode: "all",
            device: { identifiers: [`zigbee2mqtt_${unit}`], name, manufacturer: "Maker" },
            ...extra
        }
    ];
}

const THERMOMETER = [
    z2m("0x01", "Office", "sensor", "temperature", {
        device_class: "temperature",
        unit_of_measurement: "°C"
    }),
    z2m("0x01", "Office", "sensor", "humidity", {
        device_class: "humidity",
        unit_of_measurement: "%"
    }),
    z2m("0x01", "Office", "sensor", "battery", {
        device_class: "battery",
        unit_of_measurement: "%"
    }),
    z2m("0x01", "Office", "sensor", "linkquality", { enabled_by_default: false })
];

const SMOKE = [
    z2m("0x02", "Hall", "binary_sensor", "smoke", {
        device_class: "smoke",
        payload_on: true,
        payload_off: false
    }),
    z2m("0x02", "Hall", "button", "selftest", {
        name: "Self test",
        state_topic: undefined,
        command_topic: "zigbee2mqtt/Hall/set/selftest",
        payload_press: "selftest"
    }),
    z2m("0x02", "Hall", "select", "buzzer", {
        name: "Buzzer",
        state_topic: undefined,
        command_topic: "zigbee2mqtt/Hall/set/buzzer",
        options: ["mute", "alarm"]
    })
];

function broker(entries: [string, unknown][], states: Record<string, string> = {}): void {
    mocks.readRetained.mockReset();
    mocks.readRetained.mockImplementation(async (_address: unknown, filters: string[]) =>
        filters.some((filter) => filter.endsWith("/config"))
            ? new Map(entries.map(([topic, body]) => [topic, JSON.stringify(body)]))
            : new Map(Object.entries(states))
    );
}

beforeEach(() => {
    mocks.publish.mockReset();
    mocks.publish.mockResolvedValue(undefined);
    mocks.watchTopics.mockReset();
    forgetHeard();
});

describe("a Zigbee2MQTT house", () => {
    it("lists a thermometer's readings, with its battery on them", async () => {
        broker(THERMOMETER, {
            "zigbee2mqtt/Office": JSON.stringify({ temperature: 21.4, humidity: 48, battery: 12 })
        });

        const found = await mqttDiscoveryDriver.list(BROKER);

        expect(found.map((row) => [row.name, row.value, row.unit])).toEqual([
            ["Office Temperature", "21.4", "°C"],
            ["Office Humidity", "48", "%"]
        ]);
        expect(found[0]?.batteryPercent).toBe(12);
        expect(found[0]?.batteryCritical).toBe(true);
    });

    it("reads smoke, and offers the test and the buzzer on one row", async () => {
        broker(SMOKE, { "zigbee2mqtt/Hall": JSON.stringify({ smoke: true }) });

        const [sensor, controls] = await mqttDiscoveryDriver.list(BROKER);

        expect(sensor?.value).toBe("Smoke");
        expect(controls?.kind).toBe("equipment");
        expect(controls?.profile?.properties.map((each) => each.choices)).toEqual([
            ["selftest"],
            ["mute", "alarm"]
        ]);
    });

    it("sends the choice made to the topic of that setting", async () => {
        broker(SMOKE);
        const [, controls] = await mqttDiscoveryDriver.list(BROKER);

        await mqttDiscoveryDriver.act(
            BROKER,
            { externalId: controls!.externalId, kind: "equipment" },
            "set-option",
            {
                action: "set-option",
                setting: "profile",
                property: "0x02_buzzer_zigbee2mqtt",
                value: "mute"
            }
        );

        expect(mocks.publish).toHaveBeenCalledWith(
            expect.anything(),
            "zigbee2mqtt/Hall/set/buzzer",
            "mute",
            expect.anything()
        );
    });

    it("is offline when the bridge says either half is", async () => {
        broker(THERMOMETER, {
            "zigbee2mqtt/bridge/state": '{"state":"online"}',
            "zigbee2mqtt/Office/availability": '{"state":"offline"}'
        });

        expect((await mqttDiscoveryDriver.list(BROKER))[0]?.online).toBe(false);
    });

    it("keeps what it heard live, and says when it has heard nothing", async () => {
        broker(THERMOMETER);
        expect((await mqttDiscoveryDriver.list(BROKER))[0]?.unheard).toBe(true);
        const changed: (readonly string[])[] = [];
        mocks.watchTopics.mockImplementation(async (_a, _f, onMessage, _s, hooks) => {
            hooks.onReady();
            onMessage("zigbee2mqtt/Office", '{"temperature":19}');
        });

        await mqttDiscoveryDriver.listen!(
            BROKER,
            (ids) => changed.push(ids),
            new AbortController().signal
        );
        const [first] = await mqttDiscoveryDriver.list(BROKER);

        expect(first?.value).toBe("19");
        expect(first?.unheard).toBeUndefined();
        expect(changed[0]).toContain("0x01_temperature_zigbee2mqtt");
        expect(mocks.publish).toHaveBeenCalledWith(
            expect.anything(),
            "homeassistant/status",
            "online",
            expect.anything()
        );
    });
});

describe("what a Matter hub says of its sensors", () => {
    const attributes = {
        "3/29/0": [{ "0": 0x76, "1": 1 }],
        "3/92/1": 2,
        "3/92/2": 0,
        "3/92/3": 1,
        "3/57/5": "Kitchen alarm",
        "3/57/17": true,
        "4/29/0": [{ "0": 0x302, "1": 1 }],
        "4/1026/0": 2137,
        "5/29/0": [{ "0": 0x15, "1": 1 }],
        "5/69/0": false
    };

    it("reads each endpoint in the words a row draws", () => {
        const read = matter
            .endpointsOf(attributes)
            .map((endpoint) => [
                matter.endpointKind(endpoint),
                matter.sensorOf(attributes, endpoint)?.value
            ]);

        expect(read).toEqual([
            ["sensor", "Smoke"],
            ["sensor", "21.4"],
            ["sensor", "Open"]
        ]);
        expect(matter.bridgedOf(attributes, 3).name).toBe("Kitchen alarm");
        expect(matter.sensorBatteryOf(attributes, 3).critical).toBe(true);
    });
});

describe("which readings are an alarm", () => {
    it("is smoke, carbon monoxide, gas and water, and nothing else", () => {
        expect(["Smoke", "Carbon monoxide", "Gas", "Wet"].map(hazardOf)).toEqual([
            "smoke",
            "co",
            "gas",
            "leak"
        ]);
        expect(["Clear", "Dry", "Open", "21.4", null].map(hazardOf)).toEqual([
            null,
            null,
            null,
            null,
            null
        ]);
    });
});
