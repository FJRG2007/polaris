/**
 * `/api/openapi.json` names every installed app's routes to a reader who is
 * either signed in or holds a valid API key, and holds that list back from
 * anybody else (VULN-0064). This exercises the route handler itself, not just
 * `buildOpenApi`, since that is where the gate lives.
 */

import { describe, expect, it, vi } from "vitest";

const apps = [
    {
        app: "crm",
        routes: [
            {
                method: "GET" as const,
                path: "/api/apps/crm/deals",
                summary: "List deals",
                scope: "crm.read"
            }
        ]
    }
];

vi.mock("@/lib/domain-service", () => ({
    appBaseUrl: async () => "https://polaris.example.test/"
}));
vi.mock("@/lib/api-host-status", () => ({ workingApiUrl: async () => "https://api.polaris.example.test" }));
vi.mock("@/lib/app-extensions/registry", () => ({ appApiRoutes: async () => apps }));

describe("GET /api/openapi.json", () => {
    it("lists no installed app to a caller with neither a session nor a key", async () => {
        vi.resetModules();
        vi.doMock("@/lib/session", () => ({ backgroundUser: async () => null }));
        vi.doMock("@/lib/api-key-auth", () => ({ authenticateApiKey: async () => null }));
        const { GET } = await import("@/app/api/openapi.json/route");
        const response = await GET(new Request("https://polaris.example.test/api/openapi.json"));
        const body = await response.json();
        const paths = Object.keys(body.paths).filter((p) => p.startsWith("/api/apps/crm"));
        expect(paths).toEqual([]);
        expect(response.headers.get("cache-control")).toBe("private, max-age=300");
        expect(response.headers.get("vary")).toBe("cookie, authorization");
    });

    it("lists the installed app's routes to a signed-in reader", async () => {
        vi.resetModules();
        vi.doMock("@/lib/session", () => ({ backgroundUser: async () => ({ id: "u1" }) }));
        vi.doMock("@/lib/api-key-auth", () => ({ authenticateApiKey: async () => null }));
        const { GET } = await import("@/app/api/openapi.json/route");
        const response = await GET(new Request("https://polaris.example.test/api/openapi.json"));
        const body = await response.json();
        expect(body.paths["/api/apps/crm/deals"]?.get?.tags).toEqual(["crm"]);
    });

    it("lists the installed app's routes to a valid API key, with no session", async () => {
        vi.resetModules();
        vi.doMock("@/lib/session", () => ({ backgroundUser: async () => null }));
        vi.doMock("@/lib/api-key-auth", () => ({
            authenticateApiKey: async () => ({ keyId: "k1" })
        }));
        const { GET } = await import("@/app/api/openapi.json/route");
        const response = await GET(
            new Request("https://polaris.example.test/api/openapi.json", {
                headers: { authorization: "Bearer pk_test" }
            })
        );
        const body = await response.json();
        expect(body.paths["/api/apps/crm/deals"]?.get?.tags).toEqual(["crm"]);
    });
});
