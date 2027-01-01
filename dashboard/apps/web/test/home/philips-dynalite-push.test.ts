/**
 * A Dynalite wall panel is pushed, not polled for (BUG-0519): the preset it
 * selects, heard on the gateway's held connection, to an automation trigger.
 * The gateway is a TCP server here.
 */

import { describe, expect, it, vi } from "vitest";
import { listenIntoEngine } from "../helpers/push-engine";
import { createServer, type AddressInfo, type Socket } from "node:net";

vi.mock("@polaris-app/places/src/lib/integrations/lan-address", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    // The fixture gateway is on loopback, which the guard refuses.
    forbiddenAddress: () => false,
    guardedLookup: undefined
}));

const dynet = await import("@polaris-app/places/src/lib/integrations/dynet");
const { philipsDynaliteDriver } = await import(
    "@polaris-app/places/src/lib/drivers/philips-dynalite"
);

describe("a listened-to Dynalite gateway", () => {
    it("fires the trigger from the panel alone, over one connection", async () => {
        const sockets: Socket[] = [];
        const opcodes: number[] = [];
        const server = createServer((socket) => {
            sockets.push(socket);
            socket.on("data", (chunk) => {
                for (const message of dynet.decodeDynet(chunk).messages) {
                    opcodes.push(message.opcode);
                    // Off is preset 4: reported as its index.
                    if (message.opcode === dynet.REQUEST_PRESET)
                        socket.write(
                            dynet.encodeDynet({
                                area: message.area,
                                opcode: dynet.REPORT_PRESET,
                                data: [3, 0, 0]
                            })
                        );
                }
            });
        });
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        const credentials = {
            host: "127.0.0.1",
            port: String((server.address() as AddressInfo).port),
            areas: "2"
        };
        const run = await listenIntoEngine(philipsDynaliteDriver, credentials, {
            deviceId: "area-2"
        });
        await vi.waitFor(() => expect(run.covered).toEqual([true]), 5_000);
        await vi.waitFor(() => expect(run.reads()).toBeGreaterThan(1), 5_000);
        const connections = sockets.length;
        const asked = () => opcodes.filter((code) => code === dynet.REQUEST_PRESET).length;
        const before = asked();

        sockets.at(-1)!.write(dynet.selectPreset(2, 1));
        await vi.waitFor(() => expect(run.fired).toEqual([["off", "on"]]));

        await philipsDynaliteDriver.act(
            credentials,
            { externalId: "area-2" } as never,
            "turn-off",
            undefined
        );
        await vi.waitFor(() => expect(opcodes).toContain(3));
        expect(sockets.length).toBe(connections);
        expect(asked()).toBe(before);

        sockets.at(-1)!.destroy();
        await run.done;
        server.close();
    }, 20_000);
});
