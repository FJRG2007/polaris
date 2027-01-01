/**
 * A button pressed on a Philips unit is pushed, not polled for (BUG-0515): the
 * observation held on its status, to an automation trigger. The transport is a
 * unit that answers sealed messages as a real one does.
 */

import { listenIntoEngine } from "../helpers/push-engine";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CoapMessage } from "@polaris-app/places/src/lib/integrations/coap";

const unit = vi.hoisted(() => ({
    status: {} as Record<string, unknown>,
    /** Every path asked, in order. */
    asked: [] as string[],
    links: 0,
    notify: (() => undefined) as () => void
}));

vi.mock("@polaris-app/places/src/lib/integrations/philips-udp", async () => {
    const coap = await import("@polaris-app/places/src/lib/integrations/coap");
    const crypto = await import("@polaris-app/places/src/lib/integrations/philips-crypto");
    return {
        async openCoapLink() {
            unit.links += 1;
            const queue: CoapMessage[] = [];
            let unclaimed: ((message: CoapMessage) => void) | null = null;
            const reply = (to: CoapMessage, payload: string): CoapMessage => ({
                type: coap.CoapType.NON,
                code: coap.CoapCode.CONTENT,
                messageId: 1,
                token: to.token,
                payload: Buffer.from(payload)
            });
            const sealed = () =>
                crypto.sealPhilips(
                    "12AB34CE",
                    crypto.pythonJson({ state: { reported: unit.status } })
                );
            const deliver = (message: CoapMessage) =>
                unclaimed ? unclaimed(message) : queue.push(message);
            return {
                send(message: CoapMessage) {
                    const path = (message.path ?? []).join("/");
                    unit.asked.push(path);
                    if (path === "sys/dev/sync") queue.push(reply(message, "12AB34CD"));
                    if (path === "sys/dev/status") {
                        unit.notify = () => deliver(reply(message, sealed()));
                        deliver(reply(message, sealed()));
                    }
                    if (path === "sys/dev/control") {
                        const open = crypto.openPhilips(message.payload!.toString("ascii"));
                        Object.assign(unit.status, JSON.parse(open).state.desired);
                        queue.push(reply(message, '{"status":"success"}'));
                        unit.notify();
                    }
                },
                async next(match: (message: CoapMessage) => boolean) {
                    const index = queue.findIndex(match);
                    return index >= 0 ? queue.splice(index, 1)[0]! : null;
                },
                refused: false,
                onUnclaimed(listener: typeof unclaimed) {
                    unclaimed = listener;
                    if (listener) for (const message of queue.splice(0)) listener(message);
                },
                close() {}
            };
        },
        async coapScan() {
            return [];
        }
    };
});

const driver = await import("@polaris-app/places/src/lib/drivers/philips-coap");

const credentials = {
    units: JSON.stringify([
        {
            address: "192.168.1.60",
            deviceId: "fixture-unit",
            infoId: "",
            model: "AC3829/10",
            wifi: "",
            name: "Bedroom"
        }
    ])
};

beforeEach(() => {
    unit.status = { pwr: "0", modelid: "AC3829/10", DeviceId: "fixture-unit" };
    unit.asked.length = 0;
    unit.links = 0;
    driver.resetPhilipsState();
});

describe("a listened-to Philips unit", () => {
    it("fires the trigger from the push alone, over one link, commands included", async () => {
        const run = await listenIntoEngine(driver.philipsCoapDriver, credentials, {
            deviceId: "fixture-unit"
        });
        await vi.waitFor(() => expect(run.covered).toEqual([true]));
        // The first read was a one-off; the observation is the second link.
        expect(unit.links).toBe(2);
        const reads = () => unit.asked.filter((path) => path === "sys/dev/status").length;
        const asked = reads();

        unit.status.pwr = "1";
        unit.notify();
        await vi.waitFor(() => expect(run.fired).toEqual([["off", "on"]]));

        await driver.philipsCoapDriver.act(
            credentials,
            { externalId: "fixture-unit" } as never,
            "turn-off",
            undefined
        );
        await vi.waitFor(() => expect(run.fired).toHaveLength(2));
        expect(unit.links).toBe(2);
        expect(reads()).toBe(asked);

        run.stop.abort();
        await run.done;
    });
});
