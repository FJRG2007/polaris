/**
 * The Hue bridge's event stream (BUG-0512), against a fake bridge: a change is
 * handed over as it arrives, with no request after the one that opens it.
 */

import { createServer } from "node:http";
import { connect, type AddressInfo } from "node:net";
import { describe, expect, it, vi } from "vitest";

const bridge = vi.hoisted(() => ({ port: 0 }));

vi.mock("@polaris-app/places/src/lib/integrations/lan-http", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    // The TLS and certificate checks have their own tests (`lan-http.test.ts`).
    secureSocket: async () => connect({ host: "127.0.0.1", port: bridge.port })
}));

const hue = await import("@polaris-app/places/src/lib/integrations/hue-api");

describe("the Hue event stream", () => {
    it("names the lights that changed as the bridge says so", async () => {
        const asked: string[] = [];
        let send = (_data: unknown) => {};
        const server = createServer((request, response) => {
            asked.push(`${request.url} ${request.headers["hue-application-key"]}`);
            response.writeHead(200, { "content-type": "text/event-stream" });
            response.write(": hi\n\n");
            send = (data) => response.write(`id: 1\ndata: ${JSON.stringify(data)}\n\n`);
        });
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        bridge.port = (server.address() as AddressInfo).port;

        const changed: (readonly string[])[] = [];
        const ready = vi.fn();
        const stop = new AbortController();
        const done = hue.listenBridge(
            { host: "10.0.0.2", bridgeId: "abc", appKey: "fixture-key" },
            (ids) => changed.push(ids),
            stop.signal,
            ready
        );
        await vi.waitFor(() => expect(ready).toHaveBeenCalled());
        send([{ type: "update", data: [{ id: "light-1", type: "light" }] }]);
        send([{ type: "update", data: [{ id: "z-1", type: "zigbee_connectivity" }] }]);
        await vi.waitFor(() => expect(changed).toEqual([["light-1"], []]));
        expect(asked).toEqual(["/eventstream/clip/v2 fixture-key"]);
        stop.abort();
        await done;
        server.closeAllConnections();
        server.close();
    });
});
