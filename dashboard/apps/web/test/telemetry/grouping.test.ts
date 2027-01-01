/** A project's own grouping and ownership rules, and what the ingest does with
 *  a fingerprint that was merged into another issue. */

import * as core from "@polaris/core";
import * as rules from "@/lib/telemetry/grouping-rules";
import { beforeEach, describe, expect, it, vi } from "vitest";

const prisma = vi.hoisted(() => ({
    telemetryIssue: { findUnique: vi.fn(), update: vi.fn(), upsert: vi.fn() },
    telemetryIssueAlias: { findUnique: vi.fn(), update: vi.fn() },
    telemetryEvent: { create: vi.fn() },
    telemetryDay: { upsert: vi.fn() },
    telemetryIssueUser: { createMany: vi.fn(async () => ({ count: 0 })) },
    telemetryProject: { updateMany: vi.fn() }
}));
vi.mock("@polaris/db", () => ({ prisma }));
vi.mock("@/lib/telemetry/alerts", () => ({ evaluateAlerts: vi.fn(async () => undefined) }));
vi.mock("@/lib/telemetry/source-maps", () => ({
    symbolicate: vi.fn(),
    pruneSourceMaps: vi.fn(),
    sweepChunks: vi.fn()
}));

const { captureEvent } = await import("@/lib/telemetry/store");

const event = core.readEvent(
    {
        exception: {
            values: [
                {
                    type: "TimeoutError",
                    value: "Gateway took 3000 ms",
                    stacktrace: { frames: [{ filename: "src/billing/charge.ts", in_app: true }] }
                }
            ]
        }
    },
    new Date()
)!;

describe("rules", () => {
    it("matches by type, message and path, with * for anything and no regular expression", () => {
        expect(rules.matchesPattern("Gateway took 3000 ms", "gateway*ms")).toBe(true);
        expect(rules.matchesPattern("Gateway took 3000 ms", "(a+)+$")).toBe(false);
        for (const [field, pattern] of [
            ["type", "timeout"],
            ["message", "took * ms"],
            ["path", "billing/*"]
        ] as const) {
            expect(rules.matchFingerprintRule([{ id: "r", field, pattern }], event)?.id).toBe("r");
        }
    });

    it("gives an issue to the last matching owner", () => {
        const owners = [
            { id: "a", pattern: "src/", userId: "one" },
            { id: "b", pattern: "src/billing", userId: "two" }
        ];
        expect(rules.ownerFor(owners, event)).toBe("two");
        expect(rules.ownerFor([], event)).toBeNull();
    });

    it("drops stored rules that no longer read", () => {
        const stored = JSON.stringify([
            { id: "a", field: "nope", pattern: "x" },
            { id: "b", field: "type", pattern: "x" }
        ]);
        expect(rules.readRules(stored, rules.fingerprintRuleSchema).map((rule) => rule.id)).toEqual(["b"]);
        expect(rules.readRules("{", rules.fingerprintRuleSchema)).toEqual([]);
    });
});

describe("ingest", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        prisma.telemetryIssue.upsert.mockResolvedValue({ id: "new", timesSeen: 2 });
    });

    it("counts a merged fingerprint on the issue it went into, keeping that issue's title", async () => {
        prisma.telemetryIssue.findUnique.mockResolvedValue(null);
        prisma.telemetryIssueAlias.findUnique.mockResolvedValue({
            issue: { id: "target", status: "unresolved", resolvedInRelease: null, lastSeen: new Date(0), timesSeen: 4 }
        });
        await captureEvent({ id: "p", platform: "node" }, event);
        expect(prisma.telemetryIssue.upsert).not.toHaveBeenCalled();
        expect(prisma.telemetryIssue.update.mock.calls[0]![0].data).not.toHaveProperty("title");
        expect(prisma.telemetryEvent.create.mock.calls[0]![0].data).toMatchObject({
            issueId: "target",
            fingerprint: event.fingerprint
        });
    });

    it("files what a rule matches under the rule's fingerprint", async () => {
        prisma.telemetryIssue.findUnique.mockResolvedValue(null);
        prisma.telemetryIssueAlias.findUnique.mockResolvedValue(null);
        await captureEvent(
            { id: "p", platform: "node", fingerprintRules: [{ id: "r1", field: "type", pattern: "Timeout" }] },
            event
        );
        const used = prisma.telemetryIssue.upsert.mock.calls[0]![0].create.fingerprint;
        expect(used).toBe(core.fingerprintOf(event, ["polaris-rule", "r1"]));
        expect(used).not.toBe(event.fingerprint);
    });
});
