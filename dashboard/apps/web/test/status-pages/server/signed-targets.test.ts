/**
 * A page's signed webhooks never reach anything inside the network, whoever on
 * the page's team typed the address.
 */

import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const prisma = vi.hoisted(() => ({
    statusHookDelivery: { findMany: vi.fn(), updateMany: vi.fn() },
    statusWebhook: { updateMany: vi.fn() }
}));
const names = vi.hoisted(() => new Map<string, string>());
const wire = vi.hoisted(() => ({ answer: null as null | (() => Response), calls: [] as string[] }));

vi.mock("@polaris/db", () => ({ prisma }));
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
vi.mock("@polaris-app/status-pages/src/lib/public", () => ({ publicStatusPage: vi.fn() }));

import { deliverHooks } from "@polaris-app/status-pages/src/lib/webhooks";

/** Sends one due delivery to `url` and returns the error it recorded. */
async function deliver(url: string): Promise<string> {
    prisma.statusHookDelivery.findMany.mockResolvedValue([
        {
            id: "delivery",
            body: "{}",
            attempts: 0,
            nextAt: new Date(0),
            webhook: { id: "hook", url, secret: "secret" }
        }
    ]);
    prisma.statusWebhook.updateMany.mockClear();
    await deliverHooks();
    return prisma.statusWebhook.updateMany.mock.calls[0]![0].data.lastError;
}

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
    prisma.statusHookDelivery.updateMany.mockResolvedValue({ count: 1 });
});

describe("a signed webhook pointed inside the network", () => {
    it.each([
        "http://127.0.0.1:PORT/hook",
        "http://localhost:PORT/hook",
        "https://10.0.0.5/hook",
        "http://169.254.169.254/latest/meta-data/"
    ])("refuses %s", async (address) => {
        expect(await deliver(address.replace("PORT", String(port)))).not.toBe("");
        expect(wire.calls).toEqual([]);
        expect(hits).toBe(0);
    });

    it("refuses a name that resolves to a private address", async () => {
        names.set("hooks.example.com", "172.16.0.9");
        expect(await deliver("https://hooks.example.com/hook")).not.toBe("");
        expect(wire.calls).toEqual([]);
    });

    it("does not follow a redirect to a private address", async () => {
        names.set("hooks.example.com", "93.184.215.14");
        wire.answer = () =>
            new Response(null, {
                status: 302,
                headers: { location: `http://127.0.0.1:${port}/hook` }
            });
        expect(await deliver("https://hooks.example.com/hook")).toBe("HTTP 302");
        expect(wire.calls).toEqual(["https://hooks.example.com/hook manual"]);
        expect(hits).toBe(0);
    });
});
