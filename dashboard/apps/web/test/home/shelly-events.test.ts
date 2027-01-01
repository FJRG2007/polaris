/**
 * A second-generation Shelly's notifications (BUG-0513), against a fake
 * socket: a press is handed over as the unit says so, with nothing asked after
 * the one request that subscribes.
 */

import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";

const unit = vi.hoisted(() => ({
    socket: null as unknown,
    sent: [] as { method: string; auth?: { response: string } }[]
}));

vi.mock("@polaris-app/places/src/lib/integrations/lan-socket", () => ({
    openLanSocket: async () => unit.socket,
    eachMessage: (ws: EventEmitter, onMessage: (text: string) => void, signal: AbortSignal) =>
        new Promise<void>((resolve) => {
            ws.on("message", onMessage);
            ws.once("close", resolve);
            signal.addEventListener("abort", () => resolve());
        })
}));

const shelly = await import("@polaris-app/places/src/lib/integrations/shelly-api");

describe("a Shelly's notifications", () => {
    it("signs in, then says when a relay moves and not when a meter does", async () => {
        const socket = new EventEmitter() as EventEmitter & {
            send(text: string): void;
            close(): void;
        };
        const say = (frame: unknown) => socket.emit("message", JSON.stringify(frame));
        socket.close = () => socket.emit("close");
        socket.send = (text) => {
            const asked = JSON.parse(text) as { id: number; method: string; auth?: never };
            unit.sent.push(asked);
            queueMicrotask(() =>
                asked.auth
                    ? say({ id: asked.id, result: {} })
                    : say({
                          id: asked.id,
                          error: {
                              code: 401,
                              message: JSON.stringify({ realm: "shelly-fixture", nonce: 1, nc: 1 })
                          }
                      })
            );
        };
        unit.socket = socket;
        const changed = vi.fn();
        const ready = vi.fn();
        const stop = new AbortController();
        const done = shelly.listenShelly(
            { origin: "http://10.0.0.3", username: "admin", password: "fixture-password" },
            changed,
            stop.signal,
            ready
        );
        await vi.waitFor(() => expect(ready).toHaveBeenCalled());
        say({ method: "NotifyStatus", params: { "switch:1": { id: 1, apower: 12 } } });
        expect(changed).not.toHaveBeenCalled();
        say({ method: "NotifyStatus", params: { "switch:1": { id: 1, output: true } } });
        expect(changed).toHaveBeenCalledTimes(1);
        expect(unit.sent.map((each) => each.method)).toEqual([
            "Shelly.GetStatus",
            "Shelly.GetStatus"
        ]);
        expect(unit.sent[1]!.auth!.response).toMatch(/^[0-9a-f]{64}$/);
        stop.abort();
        await done;
    });
});
