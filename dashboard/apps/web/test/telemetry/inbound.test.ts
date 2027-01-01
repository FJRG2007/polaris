/** What a project turns away, and the ingest counting it by reason. */

import * as core from "@polaris/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    used: 0,
    tallies: {} as Record<string, number>,
    captured: [] as string[],
    project: {} as Record<string, unknown>
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        telemetryTally: {
            aggregate: async () => ({ _sum: { count: state.used } }),
            upsert: async ({ create }: any) => {
                state.tallies[create.kind] = (state.tallies[create.kind] ?? 0) + create.count;
            }
        }
    }
}));
vi.mock("@/lib/rate-limit-service", () => ({ rateLimit: async () => ({ ok: true }) }));
vi.mock("@/lib/telemetry/store", () => ({
    captureEvent: async (_project: unknown, event: core.CapturedEvent) => void state.captured.push(event.value)
}));
vi.mock("@/lib/telemetry/performance-store", () => ({ recordInteraction: vi.fn(), recordTransaction: vi.fn() }));
vi.mock("@/lib/telemetry/project-service", () => ({
    projectForIngest: async () => state.project,
    recordRefusal: vi.fn(),
    secretAccepted: () => true
}));

const rules = { reporters: "anywhere", allowedCidrs: [], allowedUserAgents: [], deniedUserAgents: [] };
const inbound = await import("@/lib/telemetry/inbound");
const { POST } = await import("@/app/api/telemetry/api/[projectId]/[kind]/route");

const event = (value: string, extra: Record<string, unknown> = {}) =>
    core.readEvent({ exception: { values: [{ type: "Error", value }] }, ...extra }, new Date())!;

const filters = inbound.filtersSchema.parse({
    messages: ["script error*"],
    releases: ["1.*"],
    browsers: ["chrome 8*"],
    extensionNoise: true
});

describe("filters", () => {
    it("drops by message, release, browser and extension noise, and nothing else", () => {
        const chrome = { contexts: { browser: { name: "Chrome", version: "81.0" } } };
        const fromExtension = {
            exception: {
                values: [{ type: "Error", value: "x", stacktrace: { frames: [{ filename: "moz-extension://a/c.js" }] } }]
            }
        };
        expect(inbound.filteredAs(filters, event("x", { release: "1.2" }), null)).toBe("release");
        expect(inbound.filteredAs(filters, event("x", chrome), null)).toBe("browser");
        expect(inbound.filteredAs(filters, core.readEvent(fromExtension, new Date())!, null)).toBe("extension");
        expect(inbound.filteredAs(filters, event("Extension context invalidated."), null)).toBe("extension");
        expect(inbound.filteredAs(filters, event("real failure"), "Mozilla/5.0")).toBeNull();
        expect(inbound.filteredAs(inbound.readFilters("{"), event("Extension context invalidated."), null)).toBeNull();
    });

    it("matches a message pattern against the class and the message", () => {
        const only = inbound.filtersSchema.parse({ messages: ["Error: script error"] });
        expect(inbound.filteredAs(only, event("Script error."), null)).toBe("message");
    });
});

describe("the ingest", () => {
    const send = (value: string) =>
        POST(
            new Request("https://polaris.example.com/api/telemetry/api/7/store/?sentry_key=abcdefgh12345678", {
                method: "POST",
                body: JSON.stringify({ exception: { values: [{ type: "Error", value }] } })
            }),
            { params: Promise.resolve({ projectId: "7", kind: "store" }) }
        );

    beforeEach(() => {
        state.tallies = {};
        state.captured = [];
    });

    it("counts what it stores and what it drops, by reason", async () => {
        state.project = { id: "filtered", rules, filters, monthlyQuota: null };
        await send("Extension context invalidated.");
        await send("kept");
        expect(state.captured).toEqual(["kept"]);
        expect(state.tallies).toEqual({ extension: 1, accepted: 1 });
    });

    it("stops at the monthly quota and says so", async () => {
        state.used = 1;
        state.project = { id: "quota", rules, monthlyQuota: 2 };
        await send("second");
        await send("third");
        expect(state.captured).toEqual(["second"]);
        expect(state.tallies).toEqual({ accepted: 1, quota: 1 });
    });
});
