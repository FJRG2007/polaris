/**
 * A change at a Matter device is pushed, not polled for (BUG-0514): the server's
 * events, through the bridge's stream, to an automation trigger.
 */

import type { AddressInfo } from "node:net";
import { listenIntoEngine } from "../helpers/push-engine";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createServer, type Server, type ServerResponse } from "node:http";
import * as signaling from "../../../../services/matter-bridge/src/signaling.mjs";

const bridge = vi.hoisted(() => ({ baseUrl: "", on: false }));

vi.mock("@polaris-app/places/src/lib/matter-bridge", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    matterBridge: async () => ({ baseUrl: bridge.baseUrl, username: "polaris", password: "fixture" }),
    readMatterNode: async () => ({
        available: true,
        attributes: { "1/29/0": [{ "0": 0x100, "1": 1 }], "1/6/0": bridge.on }
    }),
    readMatterPresses: async () => []
}));

const { matterDriver } = await import("@polaris-app/places/src/lib/drivers/matter");
const { watchMatterNode } = await import("@polaris-app/places/src/lib/matter-bridge");

let server: Server | null = null;

async function serve(status = 200) {
    const asked: string[] = [];
    let stream: ServerResponse | null = null;
    server = createServer((request, response) => {
        asked.push(request.url!);
        response.writeHead(status);
        if (status !== 200) return void response.end();
        stream = response;
        response.write('{"ready":true}\n\n');
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    bridge.baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return {
        asked,
        /** What the bridge writes for an event of the Matter server. */
        event: (frame: unknown) => {
            if (signaling.changedNode(frame) === 7) stream!.write('{"changed":true}\n');
        },
        end: () => stream!.end()
    };
}

afterEach(() => {
    server?.closeAllConnections();
    server?.close();
});

describe("a change at a listened-to Matter device", () => {
    it("fires the trigger from the push alone, over one request", async () => {
        const fake = await serve();
        bridge.on = false;
        const run = await listenIntoEngine(matterDriver, { nodeId: "7" }, { deviceId: "7:1" });
        await vi.waitFor(() => expect(run.covered).toEqual([true]));
        await vi.waitFor(() => expect(run.reads()).toBe(2));

        bridge.on = true;
        fake.event({ event: "attribute_updated", data: [7, "1/6/0", true] });
        await vi.waitFor(() => expect(run.fired).toEqual([["off", "on"]]));
        expect(fake.asked).toEqual(["/nodes/7/changes"]);

        fake.end();
        await run.done;
    });

    it("resolves when stopped, and when the line goes quiet", async () => {
        await serve();
        const heard = { ready: vi.fn(), changed: vi.fn() };
        const endpoint = { baseUrl: bridge.baseUrl, username: "polaris", password: "fixture" };
        await watchMatterNode(endpoint as never, 7, heard, new AbortController().signal, 200);
        expect(heard.ready).toHaveBeenCalled();
        const stop = new AbortController();
        const done = watchMatterNode(endpoint as never, 7, heard, stop.signal);
        stop.abort();
        await done;
    });

    it("says so when the bridge is from before it could pass changes on", async () => {
        await serve(404);
        await expect(
            matterDriver.listen!({ nodeId: "7" }, () => {}, new AbortController().signal, () => {})
        ).rejects.toThrow(/not passing changes/);
    });

    it("only says a node changed for what Polaris reads", () => {
        const changed = (event: string, data: unknown) => signaling.changedNode({ event, data });
        expect(changed("attribute_updated", [7, "1/6/0", true])).toBe(7);
        expect(changed("attribute_updated", [7, "0/53/1", 4])).toBeNull();
        expect(changed("node_event", { node_id: 7, cluster_id: 0x3b })).toBe(7);
        expect(changed("node_updated", { node_id: 7 })).toBe(7);
        expect(changed("node_removed", 7)).toBe(7);
        expect(changed("server_shutdown", {})).toBeNull();
    });
});
