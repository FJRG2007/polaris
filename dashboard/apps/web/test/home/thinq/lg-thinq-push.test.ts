/**
 * A change at an LG appliance is pushed, not polled for (BUG-0517): LG's event
 * on the certificate's topic, to an automation trigger. LG's API and broker are
 * fakes.
 */

import { EventEmitter } from "node:events";
import { listenIntoEngine } from "../../helpers/push-engine";
import { afterEach, describe, expect, it, vi } from "vitest";
import { verify, createPublicKey } from "node:crypto";

const broker = vi.hoisted(() => ({
    client: null as unknown,
    url: "",
    topic: ""
}));

vi.mock("mqtt", () => ({
    default: {
        connect: (url: string) => {
            broker.url = url;
            const client = Object.assign(new EventEmitter(), {
                subscribe(topic: string, _options: unknown, done: Function) {
                    broker.topic = topic;
                    setImmediate(() => done(null, [{ topic, qos: 1 }]));
                },
                end() {}
            });
            broker.client = client;
            setImmediate(() => client.emit("connect"));
            return client;
        }
    }
}));

const { lgThinqDriver, forgetThinq } = await import(
    "@polaris-app/places/src/lib/drivers/lg-thinq"
);
const { thinqCertificateRequest } = await import(
    "@polaris-app/places/src/lib/integrations/thinq-mqtt"
);

let running = "POWER_OFF";
const asked: string[] = [];

const answers: Record<string, () => unknown> = {
    "GET route": () => ({ mqttServer: "mqtts://broker.example:8883" }),
    "POST client": () => ({}),
    "POST client/certificate": () => ({
        result: { certificatePem: "certificate", subscriptions: ["app/clients/fixture/push"] }
    }),
    "GET devices": () => [
        {
            deviceId: "washer-1",
            deviceInfo: { deviceType: "DEVICE_WASHER", alias: "Washer" }
        }
    ],
    "POST event/washer-1/subscribe": () => ({}),
    "GET devices/washer-1/profile": () => ({
        property: {
            operation: {
                washerOperationMode: {
                    type: "enum",
                    mode: ["r", "w"],
                    value: { r: ["POWER_ON", "POWER_OFF"], w: ["POWER_ON", "POWER_OFF"] }
                }
            }
        }
    }),
    "GET devices/washer-1/state": () => ({ operation: { washerOperationMode: running } })
};

vi.stubGlobal("fetch", async (url: string, init: { method: string }) => {
    const key = `${init.method} ${new URL(url).pathname.slice(1)}`;
    asked.push(key);
    return new Response(JSON.stringify({ response: answers[key]!() }));
});

afterEach(() => forgetThinq());

describe("a listened-to LG appliance", () => {
    it("fires the trigger from its event alone", async () => {
        const run = await listenIntoEngine(
            lgThinqDriver,
            { token: "fixture-token", country: "ES" },
            { deviceId: "washer-1" }
        );
        await vi.waitFor(() => expect(run.covered).toEqual([true]), 10_000);
        await vi.waitFor(() => expect(run.reads()).toBe(2));
        expect(broker.url).toBe("mqtts://broker.example:8883");
        expect(broker.topic).toBe("app/clients/fixture/push");
        const reads = () => asked.filter((key) => key === "GET devices/washer-1/state").length;
        const before = reads();

        running = "POWER_ON";
        (broker.client as EventEmitter).emit(
            "message",
            broker.topic,
            Buffer.from(
                JSON.stringify({ pushType: "DEVICE_STATUS", deviceId: "washer-1", report: {} })
            )
        );
        await vi.waitFor(() => expect(run.fired).toEqual([["off", "on"]]));
        // Only because it reported: one read, of that appliance.
        expect(reads()).toBe(before + 1);

        (broker.client as EventEmitter).emit("close");
        await run.done;
    }, 30_000);
});

describe("the certificate request", () => {
    it("is signed by the key it carries", async () => {
        const { key, csr } = await thinqCertificateRequest();
        const der = Buffer.from(csr, "base64");
        // SEQUENCE { info, algorithm, signature }: each with a two-byte length
        // but the algorithm.
        const info = der.subarray(4, 8 + der.readUInt16BE(6));
        const signature = der.subarray(der.length - 256);
        expect(verify("sha512", info, createPublicKey(key), signature)).toBe(true);
    });
});
