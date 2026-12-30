/**
 * A visitor types the subscriber webhook address: it never reaches anything
 * inside the network, by address, by name or by redirect.
 */

import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const names = vi.hoisted(() => new Map<string, string>());
const wire = vi.hoisted(() => ({ answer: null as null | (() => Response), calls: [] as string[] }));

vi.mock("node:dns/promises", () => ({
    lookup: async (name: string) => {
        const address = names.get(name) ?? (name === "localhost" ? "127.0.0.1" : null);
        if (!address) throw new Error("ENOTFOUND");
        return [{ address, family: 4 }];
    }
}));
vi.mock("undici", async (original) => {
    const actual = await original<typeof import("undici")>();
    return {
        ...actual,
        fetch: (url: URL, init: Parameters<typeof actual.fetch>[1]) => {
            wire.calls.push(`${url.href} ${init?.redirect}`);
            return wire.answer ? Promise.resolve(wire.answer()) : actual.fetch(url, init);
        }
    };
});
vi.mock("@polaris/app-host", async () => ({
    host: { safeFetch: await import("@/lib/safe-fetch") }
}));

import { sendTo } from "@polaris-app/status-pages/src/lib/deliver";

const MESSAGE = { subject: "Down", text: "Down", fields: {} };
const send = (destination: string) => sendTo({ channel: "webhook", destination }, MESSAGE);

let server: Server;
let port = 0;
let hits = 0;

beforeAll(async () => {
    server = createServer((_req, res) => {
        hits += 1;
        res.writeHead(204).end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    port = typeof address === "object" && address ? address.port : 0;
});

afterAll(() => {
    server.close();
});

beforeEach(() => {
    names.clear();
    wire.answer = null;
    wire.calls.length = 0;
    vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("a subscriber webhook pointed inside the network", () => {
    it.each([
        "http://127.0.0.1:PORT/hook",
        "http://localhost:PORT/hook",
        "http://[::1]:PORT/hook",
        "https://10.0.0.5/hook",
        "http://169.254.169.254/latest/meta-data/"
    ])("refuses %s", async (address) => {
        expect(await send(address.replace("PORT", String(port)))).toBe(false);
        expect(wire.calls).toEqual([]);
        expect(hits).toBe(0);
    });

    it("refuses a name that resolves to a private address", async () => {
        names.set("hooks.example.com", "192.168.1.10");
        expect(await send("https://hooks.example.com/hook")).toBe(false);
        expect(wire.calls).toEqual([]);
    });

    it("does not follow a redirect to a private address", async () => {
        names.set("hooks.example.com", "93.184.215.14");
        wire.answer = () =>
            new Response(null, {
                status: 307,
                headers: { location: `http://127.0.0.1:${port}/hook` }
            });
        expect(await send("https://hooks.example.com/hook")).toBe(false);
        expect(wire.calls).toEqual(["https://hooks.example.com/hook manual"]);
        expect(hits).toBe(0);
    });
});
