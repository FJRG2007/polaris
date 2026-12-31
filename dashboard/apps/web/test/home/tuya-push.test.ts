/**
 * A press at a Tuya switch is pushed, not polled for (BUG-0511): over the
 * connection held to the device, or over the cloud's push channel.
 */

import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as protocol from "@polaris-app/places/src/lib/integrations/tuya-protocol";

vi.mock("@polaris-app/places/src/lib/integrations/tuya-lan", async (importOriginal) => {
    const actual =
        await importOriginal<typeof import("@polaris-app/places/src/lib/integrations/tuya-lan")>();
    return {
        ...actual,
        listenForTuya: async () => [{ id: ID, address: "192.168.1.40", version: "3.3" }],
        probeTuyaPorts: async () => []
    };
});
vi.mock("@polaris-app/places/src/lib/integrations/lan-unit", () => ({
    subnetTargets: async () => []
}));

const lan = await import("@polaris-app/places/src/lib/integrations/tuya-lan");
const local = await import("@polaris-app/places/src/lib/drivers/tuya-local");
const { tuyaReportOf } = await import("@polaris-app/places/src/lib/integrations/tuya-mqtt");
const { tuyaSnapshots } = await import("@polaris-app/places/src/lib/drivers/tuya-vocabulary");
const { createEngine } = await import("@polaris-app/places/src/lib/automation-engine");

type Store = import("@polaris-app/places/src/lib/automation-engine").AutomationStore;
type Observation = import("@polaris-app/places/src/lib/automation-engine").Observation;

const KEY = "0123456789abcdef";
const ID = "bf2gangsocket000001";

/** A two-gang switch on the other end of however many sockets are opened. */
class FakeSwitch {
    dps: Record<string, unknown> = { "1": false, "2": false };
    readonly sent: number[] = [];
    connections = 0;
    private socket_: EventEmitter | null = null;

    socket(): never {
        this.connections += 1;
        const socket = new EventEmitter() as EventEmitter & {
            write(data: Buffer): boolean;
            destroy(): void;
        };
        this.socket_ = socket;
        const session = protocol.newSession("3.3", Buffer.from(KEY));
        socket.write = (data: Buffer) => {
            const frame = protocol.parseFrame(data, { key: null, retcode: false })!.frame;
            this.sent.push(frame.cmd);
            if (frame.cmd === protocol.TUYA_CMD.DP_QUERY) this.say(frame.cmd, { dps: this.dps });
            else if (frame.cmd === protocol.TUYA_CMD.HEART_BEAT) this.say(frame.cmd);
            else {
                Object.assign(
                    this.dps,
                    protocol.dpsOf(protocol.decodePayload(session, frame)) ?? {}
                );
                this.say(protocol.TUYA_CMD.STATUS, { dps: this.dps });
            }
            return true;
        };
        socket.destroy = () => undefined;
        setImmediate(() => socket.emit("connect"));
        return socket as never;
    }

    /** What the device sends on the connection held to it. */
    say(cmd: number, body?: unknown): void {
        const sealed = body
            ? protocol.ecbEncrypt(Buffer.from(KEY), Buffer.from(JSON.stringify(body)))
            : Buffer.alloc(0);
        const frame = protocol.pack55aa(1, cmd, Buffer.concat([Buffer.alloc(4), sealed]));
        const socket = this.socket_!;
        setImmediate(() => socket.emit("data", frame));
    }

    /** Somebody at the wall: only the point that moved is pushed. */
    press(dp: string, on: boolean): void {
        this.dps[dp] = on;
        this.say(protocol.TUYA_CMD.STATUS, { dps: { [dp]: on } });
    }

    drop(): void {
        this.socket_!.emit("close");
    }
}

const credentials = {
    [local.LAN_KEYS_FIELD]: JSON.stringify({ [ID]: { k: KEY, d: { switch_1: 1, switch_2: 2 } } })
};
const listed = [
    {
        id: ID,
        name: "Fixture mirror",
        category: "kg",
        online: true,
        local_key: KEY,
        status: [
            { code: "switch_1", value: false },
            { code: "switch_2", value: false }
        ]
    }
];
const source = { dpMap: async () => ({ switch_1: 1, switch_2: 2 }) };

afterEach(() => {
    lan.setTuyaConnector();
    local.forgetTuyaLocal();
});

/** A listened-to account whose every change is read into an automation engine. */
async function listening() {
    const device = new FakeSwitch();
    lan.setTuyaConnector(() => device.socket());
    await local.tuyaLocalRead("fixture", credentials, listed, source);
    await local.settleTuyaLocal("fixture");

    const observations = new Map<string, Observation>();
    const fired: unknown[][] = [];
    const engine = createEngine({
        now: () => new Date(),
        store: {
            enabledAutomations: async () => [
                {
                    id: "central:fixture",
                    installedAppId: "install-1",
                    placeId: "place-1",
                    ownerId: "owner-1",
                    name: "Fixture",
                    enabled: true,
                    armedAt: new Date(0),
                    definition: {
                        timeZone: "UTC",
                        triggers: [
                            {
                                id: "gang-2",
                                kind: "change",
                                deviceId: `${ID}#switch_2`,
                                attribute: "state",
                                from: "",
                                to: ""
                            }
                        ],
                        conditions: { match: "all", groups: [] },
                        actions: []
                    },
                    central: { automationId: "fixture", legacyId: null }
                }
            ],
            observation: async (id: string) => observations.get(id) ?? null,
            swapObservation: async (id: string, _previous: unknown, next: Observation) => {
                observations.set(id, next);
                return true;
            },
            wakeWaiting: async () => {}
        } as unknown as Store,
        central: async (_automation, _key, cause) => {
            fired.push([cause.from, cause.to]);
            return true;
        },
        devices: { read: async () => null, act: async () => {} },
        mayOperate: async () => true,
        notify: async () => {}
    });
    let reading = Promise.resolve();
    const read = async () => {
        const got = await local.tuyaLocalRead("fixture", credentials, listed, source);
        for (const row of tuyaSnapshots(got!.devices))
            await engine.observe("install-1", {
                id: row.externalId,
                kind: row.kind,
                name: row.name,
                state: row.state,
                door: "none",
                reading: "",
                mode: "",
                online: true
            });
    };
    const stop = new AbortController();
    const done = local.tuyaLocalListen(
        "fixture",
        credentials,
        () => (reading = reading.then(read)),
        () => {},
        stop.signal
    );
    return { device, fired, stop, done };
}

describe("a press at a listened-to switch", () => {
    it("fires the trigger from the push alone, over one connection", async () => {
        const { device, fired, stop, done } = await listening();
        await vi.waitFor(() => expect(local.tuyaPushed("fixture")).toBe(true));
        const asked = () => device.sent.filter((cmd) => cmd === protocol.TUYA_CMD.DP_QUERY).length;
        await vi.waitFor(() => expect(asked()).toBe(1));
        const connections = device.connections;

        device.press("2", true);
        await vi.waitFor(() => expect(fired).toEqual([["off", "on"]]));
        device.press("2", false);
        await vi.waitFor(() => expect(fired).toHaveLength(2));
        // A command goes over the same socket.
        await lan.writeTuyaLocal(
            { id: ID, address: "192.168.1.40", version: "3.3", localKey: KEY },
            { "2": true }
        );
        await vi.waitFor(() => expect(fired).toHaveLength(3));

        expect(asked()).toBe(1);
        expect(device.connections).toBe(connections);
        stop.abort();
        await done;
    });

    it("opens the connection again when it drops, and catches up", async () => {
        const { device, fired, stop, done } = await listening();
        await vi.waitFor(() => expect(local.tuyaPushed("fixture")).toBe(true));
        const connections = device.connections;
        device.drop();
        await vi.waitFor(() => expect(local.tuyaPushed("fixture")).toBe(false));
        device.dps["2"] = true;
        await vi.waitFor(() => expect(device.connections).toBeGreaterThan(connections), 5_000);
        await vi.waitFor(() => expect(fired).toContainEqual(["off", "on"]), 5_000);
        stop.abort();
        await done;
    }, 15_000);
});

describe("what Tuya's push channel says", () => {
    const codes = new Map([[ID, new Map([[2, "switch_2"]])]]);
    const report = (protocolNumber: number, data: unknown) =>
        tuyaReportOf(JSON.stringify({ protocol: protocolNumber, data }), codes);

    it("reads points by code or by number, and a device going offline", () => {
        expect(
            report(4, { devId: ID, status: [{ code: "switch_1", value: true }] })
        ).toEqual({ deviceId: ID, status: { switch_1: true } });
        expect(report(4, { devId: ID, status: [{ dpId: 2, value: false }] })).toEqual({
            deviceId: ID,
            status: { switch_2: false }
        });
        expect(report(20, { bizCode: "offline", bizData: { devId: ID } })).toEqual({
            deviceId: ID,
            online: false
        });
        expect(report(4, { devId: ID, status: [{ dpId: 9, value: 1 }] })).toBeNull();
        expect(tuyaReportOf("not json", codes)).toBeNull();
    });

    it("lands over the account's last list", async () => {
        await local.tuyaLocalRead("cloud-only", {}, listed, source);
        local.tuyaCloudPushed("cloud-only", {}, true);
        local.tuyaListed("cloud-only");
        local.tuyaCloudReport("cloud-only", ID, { status: { switch_2: true } });
        expect(local.tuyaRecentList("cloud-only")?.[0]?.status).toContainEqual({
            code: "switch_2",
            value: true
        });
        expect(local.tuyaRecentList("cloud-only", Date.now() + local.RECONCILE_MS)).toBeNull();
    });
});
