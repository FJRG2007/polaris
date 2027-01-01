/**
 * A change at a Philips unit reached through the cloud is pushed, not polled
 * for (BUG-0516): the message on the link the app keeps, to an automation
 * trigger.
 */

import { EventEmitter } from "node:events";
import { listenIntoEngine } from "../helpers/push-engine";
import { afterEach, describe, expect, it, vi } from "vitest";

const broker = vi.hoisted(() => ({
    client: null as unknown,
    connections: 0,
    published: [] as string[],
    listings: 0
}));

vi.mock("mqtt", () => ({
    default: {
        connect: () => {
            broker.connections += 1;
            const client = Object.assign(new EventEmitter(), {
                connected: false,
                subscribe(topics: string[], _options: unknown, done: Function) {
                    setImmediate(() =>
                        done(
                            null,
                            topics.map((topic) => ({ topic, qos: 0 }))
                        )
                    );
                },
                publish(topic: string, payload: string, _options: unknown, done: Function) {
                    broker.published.push(topic);
                    setImmediate(() => {
                        done();
                        if (!topic.endsWith("/to_ncp")) return;
                        const sent = JSON.parse(payload);
                        client.emit(
                            "message",
                            "da_ctrl/thing-1/from_ncp",
                            Buffer.from(
                                JSON.stringify({
                                    cid: sent.cid,
                                    type: "response",
                                    status: 0,
                                    data: {
                                        portName: sent.data.portName,
                                        properties:
                                            sent.data.portName === "Config"
                                                ? { ctn: "AC0651/10" }
                                                : {}
                                    }
                                })
                            )
                        );
                    });
                },
                end() {
                    client.connected = false;
                }
            });
            broker.client = client;
            setImmediate(() => {
                client.connected = true;
                client.emit("connect");
            });
            return client;
        }
    }
}));

vi.mock("@polaris-app/places/src/lib/integrations/philips-cloud", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    listPhilipsSource: async () => {
        broker.listings += 1;
        return [{ id: "unit-1", thing: "thing-1", name: "Bedroom", model: "AC0651/10" }];
    },
    philipsSignature: async () => "signature",
    philipsInstanceTag: async () => "tag"
}));

const link = await import("@polaris-app/places/src/lib/integrations/philips-cloud-link");
const driver = await import("@polaris-app/places/src/lib/drivers/philips-cloud");

const credentials = {
    email: "owner@example.test",
    accessToken: "access",
    refreshToken: "refresh",
    expiresAt: String(Date.now() + 3_600_000),
    client: "airplus",
    userId: "user-1"
};

function power(on: boolean) {
    (broker.client as EventEmitter).emit(
        "message",
        "$aws/things/thing-1/shadow/update/accepted",
        Buffer.from(JSON.stringify({ state: { reported: { powerOn: on } } }))
    );
}

afterEach(() => link.resetCloudLinks());

describe("a listened-to Philips cloud unit", () => {
    it("fires the trigger from the push alone, over one link", async () => {
        const run = await listenIntoEngine(driver.philipsCloudDriver, credentials, {
            deviceId: "unit-1"
        });
        await vi.waitFor(() => expect(run.covered).toEqual([true]), 10_000);
        power(false);
        await vi.waitFor(() => expect(run.reads()).toBeGreaterThanOrEqual(3), 10_000);
        const asked = () => broker.published.filter((topic) => topic.endsWith("/to_ncp")).length;
        const before = asked();
        const listings = broker.listings;

        power(true);
        await vi.waitFor(() => expect(run.fired).toContainEqual(["off", "on"]));
        expect(asked()).toBe(before);
        expect(broker.listings).toBe(listings);
        expect(broker.connections).toBe(1);

        run.stop.abort();
        await run.done;
    }, 30_000);

    it("ends when the link drops, to be opened again", async () => {
        const run = await listenIntoEngine(driver.philipsCloudDriver, credentials, {
            deviceId: "unit-1"
        });
        await vi.waitFor(() => expect(run.covered).toEqual([true]), 10_000);
        (broker.client as EventEmitter).emit("close");
        await run.done;
    }, 30_000);
});
