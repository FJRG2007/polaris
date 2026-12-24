import { describe, expect, it, vi } from "vitest";

const connectorOptions: Array<Record<string, unknown>> = [];

vi.mock("undici", () => ({
    buildConnector: (options: Record<string, unknown>) => {
        connectorOptions.push(options);
        return () => undefined;
    },
    Agent: class {
        destroy() {
            return Promise.resolve();
        }
    },
    fetch: async () => new Response("{}", { status: 200 })
}));

describe("the pinned transport", () => {
    it("never resumes a TLS session, since a resumed one presents no certificate to pin", async () => {
        const { httpTransport } = await import("@/lib/router/equipment/transport");
        await httpTransport("AA:BB")({ method: "GET", url: "https://192.0.2.10:8443/status", headers: {} });
        expect(connectorOptions.length).toBeGreaterThan(0);
        for (const options of connectorOptions) expect(options.maxCachedSessions).toBe(0);
    });
});
