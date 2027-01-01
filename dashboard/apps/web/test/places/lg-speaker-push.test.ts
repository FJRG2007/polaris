/**
 * An LG speaker's own controls are pushed, not polled for (BUG-0520): what it
 * writes on the held connection, to an automation trigger. The speaker is a TCP
 * server here, speaking the real framing.
 */

import { describe, expect, it, vi } from "vitest";
import { listenIntoEngine } from "../helpers/push-engine";
import { createServer, type AddressInfo, type Socket } from "node:net";

const speaker = vi.hoisted(() => ({ port: 0 }));

vi.mock("@polaris-app/places/src/lib/integrations/lan-address", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    // The fixture speaker is on loopback, which the guard refuses.
    forbiddenAddress: () => false,
    guardedLookup: undefined
}));
vi.mock("@polaris-app/places/src/lib/integrations/lg-speaker", async (importOriginal) => {
    const actual =
        await importOriginal<typeof import("@polaris-app/places/src/lib/integrations/lg-speaker")>();
    return {
        ...actual,
        // The speaker's port is fixed; the fixture's is not.
        holdLg: (address: string, heard: never, closed: () => void) =>
            actual.holdLg(address, heard, closed, speaker.port),
        lgExchange: (address: string, messages: never, needed: string) =>
            actual.lgExchange(address, messages, needed, speaker.port)
    };
});
vi.mock("@polaris/app-host", () => ({ host: { tvControl: {} } }));

const lg = await import("@polaris-app/places/src/lib/integrations/lg-speaker");
const { lgSpeakerDriver } = await import("@polaris-app/places/src/lib/drivers/lg-speaker");

describe("a listened-to LG speaker", () => {
    it("fires the trigger from the speaker alone, over one connection", async () => {
        const sockets: Socket[] = [];
        const asked: string[] = [];
        const say = (socket: Socket, power: boolean) =>
            socket.write(
                lg.encodeLgFrame({
                    msg: lg.SPEAKER_INFO,
                    data: { b_powerstatus: power, i_vol: 5 }
                })
            );
        const server = createServer((socket) => {
            sockets.push(socket);
            socket.on("data", (chunk) => {
                for (const message of lg.readLgFrames(chunk).messages) {
                    asked.push(`${message.cmd} ${message.msg}`);
                    if (message.msg === lg.SPEAKER_INFO && message.cmd === "get")
                        say(socket, false);
                }
            });
        });
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        speaker.port = (server.address() as AddressInfo).port;

        const run = await listenIntoEngine(
            lgSpeakerDriver,
            { host: "127.0.0.1" },
            { deviceId: "speaker" }
        );
        await vi.waitFor(() => expect(run.covered).toEqual([true]), 10_000);
        await vi.waitFor(() => expect(run.reads()).toBeGreaterThan(1), 10_000);
        const connections = sockets.length;
        const before = asked.length;

        // Somebody at the speaker: nothing was asked.
        say(sockets.at(-1)!, true);
        await vi.waitFor(() => expect(run.fired).toEqual([["off", "on"]]));
        expect(sockets.length).toBe(connections);
        expect(asked.length).toBe(before);

        sockets.at(-1)!.destroy();
        await run.done;
        server.close();
    }, 30_000);
});
