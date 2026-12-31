/**
 * Polaris's own apps as automation event sources: every event has a typed
 * payload the emitter checks, the editor offers its fields, the picker shows an
 * app's events only where the app is, Announce cannot pass for them, and an
 * event reaches only the automations whose runner may see the thing.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const findMany = vi.fn();
const emitted: { type: string; input: Record<string, unknown> }[] = [];
const runners = new Map<string, { id: string; isAdmin: boolean } | null>();
const installed = vi.fn(async () => true);
const can = vi.fn(async () => true);

vi.mock("@polaris/db", () => ({
    prisma: {
        automationTrigger: {
            findMany: (...args: unknown[]) => findMany(...args),
            findFirst: async () => null
        }
    }
}));
vi.mock("@/lib/automations/outbox", () => ({
    AUDIENCE_KEY: "audience",
    emitAutomationEvent: async (type: string, input: Record<string, unknown>) => {
        emitted.push({ type, input });
        return "event-1";
    },
    kickIntake: async () => []
}));
vi.mock("@/lib/automations/runner", () => ({
    automationRunner: async (automation: { runAsId: string }) =>
        runners.get(automation.runAsId) ?? null
}));
vi.mock("@/lib/apps/install-presence", () => ({ isAppInstalled: () => installed() }));
vi.mock("@/lib/session", () => ({ sessionCan: () => can() }));
const queueHooks = vi.fn(async (..._: unknown[]) => 0);
const hookFor = vi.fn(async () => false);
vi.mock("@/lib/notifications/outbound-hooks", () => ({
    queueAppEventHooks: (...args: unknown[]) => queueHooks(...args),
    anyHookFor: () => hookFor()
}));
vi.mock("@/app/(app)/automations/actions", () => ({}));

import * as core from "@polaris/core";
import * as events from "@/lib/automations/app-events";
import * as catalog from "@/app/(app)/automations/[id]/node-catalog";
import { deliverApps, deliverManifests } from "../helpers/app-manifests";

// The nodes Places, CRM and Game servers run come from their manifests, as the dashboard reads them.
beforeAll(() => deliverManifests(["places", "crm", "game-servers"]));
afterAll(() => deliverApps([]));

const deploy = {
    deploymentId: "dep-1",
    deployableType: "application",
    deployableId: "app-1",
    name: "Shop / web",
    commitSha: "abc123",
    trigger: "push",
    error: null
};

function armed(...ids: string[]) {
    findMany.mockResolvedValue(
        ids.map((id) => ({
            id: `t-${id}`,
            automation: { id, enabled: true, orgId: null, userId: `u-${id}`, runAsId: `u-${id}` }
        }))
    );
}

beforeEach(() => {
    emitted.length = 0;
    runners.clear();
    findMany.mockReset();
    installed.mockResolvedValue(true);
    can.mockResolvedValue(true);
});

describe("app event shapes", () => {
    it("lists every event under an app and checks its payload", () => {
        for (const name of core.APP_EVENT_NAMES)
            expect(core.APP_EVENT_APPS).toContain(core.APP_EVENTS[name].app);
        expect(core.parseAppEventPayload("deploy.succeeded", deploy)).toEqual(deploy);
        expect(core.parseAppEventPayload("deploy.succeeded", { ...deploy, extra: 1 })).toBeNull();
        expect(core.appEventFields("task.completed")).toEqual([
            "taskId",
            "name",
            "spaceId",
            "listId",
            "actorId"
        ]);
        expect(core.appEventFields("door.open")).toEqual([]);
    });

    it("keeps app, NAS and network event names away from Announce", () => {
        const announce = core.CORE_NODE_CONFIGS["core.announce"];
        for (const name of [
            "deploy.failed",
            "chat.message",
            "nas.offline",
            core.PUBLIC_IP_CHANGED_EVENT
        ])
            expect(announce.safeParse({ name, payload: [] }).success).toBe(false);
        expect(announce.safeParse({ name: "order.paid", payload: [] }).success).toBe(true);
    });

    it("offers an app event's fields as references before any sample", () => {
        const graph = {
            ...core.emptyGraph(),
            nodes: [
                {
                    id: "t",
                    type: "core.onEvent",
                    config: { name: "deploy.failed" },
                    position: { x: 0, y: 0 }
                },
                { id: "n", type: "core.stop", config: {}, position: { x: 0, y: 100 } }
            ],
            edges: [{ from: { node: "t", port: "out" }, to: { node: "n" } }]
        } as unknown as core.AutomationGraph;
        const paths = core
            .referenceOptions(graph, "n", {})
            .flatMap((group) => group.options.map((option) => option.path));
        expect(paths).toContain("trigger.payload.error");
        expect(paths).toContain("trigger.payload.deploymentId");
    });
});

describe("picker", () => {
    it("shows an app's events only when the app is passed in", () => {
        const without = catalog
            .catalogGroups({ triggers: true, apps: [] })
            .map((group) => group.id);
        expect(without).not.toContain("game-servers");
        const all = catalog.catalogGroups({
            triggers: true,
            apps: ["game-servers", "deploy", "chat", "tasks"]
        });
        expect(all.find((group) => group.id === "game-servers")!.items.map((i) => i.value)).toEqual(
            // Its events come from its manifest (appEvents); its extension's steps from its manifest's automationNodes.
            ["game-servers.action.power", "game-servers.action.command"]
        );
        for (const group of all)
            for (const item of group.items)
                if (item.preset) {
                    const picked = catalog.pickedNode(item.value);
                    expect(
                        core.CORE_NODE_CONFIGS["core.onEvent"].safeParse(picked?.config).success
                    ).toBe(true);
                }
        // Steps: an app's actions, and none of its events, where only a step fits.
        const steps = catalog.catalogGroups({ triggers: false, apps: ["deploy"] });
        expect(steps.find((group) => group.id === "deploy")!.items.map((i) => i.value)).toEqual([
            "core.redeploy"
        ]);
        const bare = catalog.catalogGroups({ triggers: false, apps: [] });
        expect(bare.map((group) => group.id)).not.toContain("deploy");
        expect(bare.map((group) => group.id)).not.toContain("game-servers");
    });

    it("lists Polaris's own event sources, each only with its permission, and no installable app", async () => {
        const user = { id: "u", email: "", name: "", isAdmin: false, sessionId: "" };
        // An installable app's events are its manifest's (appEventViews), not here.
        expect(await events.eventApps(user)).toEqual(["deploy", "chat", "tasks", "mail", "drive", "code"]);
        can.mockResolvedValue(false);
        expect(await events.eventApps(user)).toEqual([]);
    });
});

describe("signed webhooks", () => {
    const moved = { serverId: "s1" };

    it("are told of an app's own event, whether or not an automation listens", async () => {
        core.registerAppEvents("fixture", [{ name: "fixture.moved", label: "Moved", fields: { serverId: "id" }, permission: "fixture.use" }]);
        findMany.mockResolvedValue([]);
        queueHooks.mockResolvedValueOnce(1);
        const sent = await events.emitOwnAppEvent({ app: "fixture", name: "fixture.moved", payload: moved, key: "1", permission: "fixture.use" });
        expect(sent).toBe(true);
        expect(queueHooks).toHaveBeenCalledWith("fixture.moved", moved, expect.objectContaining({ key: "1" }));
        queueHooks.mockRejectedValueOnce(new Error("down"));
        vi.spyOn(console, "error").mockImplementationOnce(() => {});
        armed("a");
        runners.set("u-a", { id: "u-a", isAdmin: false });
        expect(await events.emitOwnAppEvent({ app: "fixture", name: "fixture.moved", payload: moved, key: "2", permission: "fixture.use" })).toBe(true);
        core.registerAppEvents("fixture", []);
    });

    it("are not told of Polaris's own, which have an alert each", async () => {
        queueHooks.mockClear();
        findMany.mockResolvedValue([]);
        await events.emitAppEvent("deploy.succeeded", deploy, { key: "1", mayReceive: async () => true });
        expect(queueHooks).not.toHaveBeenCalled();
    });

    it("count as somebody waiting for the event", async () => {
        expect(await events.anyListening("fixture.moved")).toBe(false);
        hookFor.mockResolvedValueOnce(true);
        expect(await events.anyListening("fixture.moved")).toBe(true);
    });
});

describe("emitAppEvent", () => {
    const anyone = { key: "dep-1", mayReceive: async () => true };

    it("sends nothing when no automation listens", async () => {
        armed();
        expect(await events.emitAppEvent("deploy.succeeded", deploy, anyone)).toBe(false);
        expect(emitted).toEqual([]);
    });

    it("names only the automations whose runner may see the thing", async () => {
        armed("a1", "a2", "a3");
        runners.set("u-a1", { id: "u-a1", isAdmin: false });
        runners.set("u-a2", { id: "u-a2", isAdmin: false });
        // a3's runner may no longer run anything; a2's may not see this deploy.
        const sent = await events.emitAppEvent(
            "deploy.failed",
            { ...deploy, error: "boom" },
            { key: "dep-1", mayReceive: async (runner) => runner.id === "u-a1" }
        );
        expect(sent).toBe(true);
        expect(emitted).toEqual([
            {
                type: "core.event",
                input: {
                    subjectKey: "deploy.failed",
                    payload: {
                        name: "deploy.failed",
                        payload: { ...deploy, error: "boom" },
                        audience: ["a1"]
                    },
                    dedupeKey: "deploy.failed:dep-1"
                }
            }
        ]);
    });

    it("reads every listener past one page, and asks each runner once", async () => {
        const page = core.AUTOMATION_LIMITS.perShelf;
        const shelf = { enabled: true, orgId: null, userId: "u-shared", runAsId: "u-shared" };
        const rows = Array.from({ length: page + 1 }, (_, index) => ({
            id: `t-${index}`,
            automation: { id: `a${index}`, ...shelf }
        }));
        findMany.mockImplementation(async (query: { cursor?: { id: string } }) => {
            const from = query.cursor
                ? rows.findIndex((row) => row.id === query.cursor!.id) + 1
                : 0;
            return rows.slice(from, from + page);
        });
        runners.set("u-shared", { id: "u-shared", isAdmin: false });
        const mayReceive = vi.fn(async () => true);
        const audience = await events.audienceFor("deploy.succeeded", mayReceive);
        expect(audience).toHaveLength(page + 1);
        expect(audience).toContain(`a${page}`);
        expect(findMany).toHaveBeenCalledTimes(2);
        expect(mayReceive).toHaveBeenCalledTimes(1);
    });

    it("sends nothing when no runner may see the thing", async () => {
        armed("a1");
        runners.set("u-a1", { id: "u-a1", isAdmin: false });
        const sent = await events.emitAppEvent(
            "chat.message",
            {
                messageId: "m",
                channelId: "c",
                authorId: "u",
                body: "hi",
                threadId: null
            },
            { key: "m", mayReceive: async () => false }
        );
        expect(sent).toBe(false);
        expect(emitted).toEqual([]);
    });

    it("refuses a payload that does not match its shape", async () => {
        armed("a1");
        runners.set("u-a1", { id: "u-a1", isAdmin: true });
        const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
        const bad = { ...deploy, deploymentId: "" };
        expect(await events.emitAppEvent("deploy.succeeded", bad, anyone)).toBe(false);
        expect(emitted).toEqual([]);
        error.mockRestore();
    });

    it("never throws into the caller", async () => {
        findMany.mockRejectedValue(new Error("db down"));
        const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
        const task = { taskId: "t", name: "n", spaceId: "s", listId: "l", actorId: null };
        await expect(events.emitAppEvent("task.created", task, anyone)).resolves.toBe(false);
        error.mockRestore();
    });
});

describe("an app emitting its own declared events (host API 1.3)", () => {
    const sent = { app: "bakery", name: "bakery.loaf-baked", payload: { loafId: "l-1", grams: 500 }, key: "l-1", permission: "bakery.use" };

    beforeEach(() => {
        core.registerAppEvents("bakery", [{ name: "bakery.loaf-baked", label: "Loaf baked", fields: { loafId: "id", grams: "number" } }]);
    });

    it("sends a declared event to the automations whose runner holds the app's permission", async () => {
        armed("a1", "a2");
        runners.set("u-a1", { id: "u-a1", isAdmin: false });
        runners.set("u-a2", { id: "u-a2", isAdmin: false });
        expect(await events.emitOwnAppEvent(sent)).toBe(true);
        expect(emitted).toHaveLength(1);
        expect(emitted[0]?.input).toMatchObject({
            subjectKey: "bakery.loaf-baked",
            payload: { name: "bakery.loaf-baked", payload: { loafId: "l-1", grams: 500 }, audience: ["a1", "a2"] },
            dedupeKey: "bakery.loaf-baked:l-1"
        });
    });

    it("refuses an event that is not the app's, a built-in one, a foreign permission or a payload off its shape", async () => {
        armed("a1");
        runners.set("u-a1", { id: "u-a1", isAdmin: false });
        expect(await events.emitOwnAppEvent({ ...sent, app: "other" })).toBe(false);
        expect(await events.emitOwnAppEvent({ ...sent, name: "deploy.failed" })).toBe(false);
        expect(await events.emitOwnAppEvent({ ...sent, name: "bakery.never-declared" })).toBe(false);
        expect(await events.emitOwnAppEvent({ ...sent, permission: "deploy.read" })).toBe(false);
        expect(await events.emitOwnAppEvent({ ...sent, payload: { loafId: "l-1", grams: "heavy" } })).toBe(false);
        expect(await events.emitOwnAppEvent({ ...sent, payload: { ...sent.payload, extra: 1 } })).toBe(false);
        expect(emitted).toHaveLength(0);
    });

    it("sends nothing while the app is not installed, or to a runner without the permission", async () => {
        armed("a1");
        runners.set("u-a1", { id: "u-a1", isAdmin: false });
        installed.mockResolvedValue(false);
        expect(await events.emitOwnAppEvent(sent)).toBe(false);
        installed.mockResolvedValue(true);
        can.mockResolvedValue(false);
        expect(await events.emitOwnAppEvent(sent)).toBe(false);
        expect(emitted).toHaveLength(0);
    });

    it("stops once the app is withdrawn from the catalog", async () => {
        armed("a1");
        runners.set("u-a1", { id: "u-a1", isAdmin: false });
        core.retainAppEvents([]);
        expect(await events.emitOwnAppEvent(sent)).toBe(false);
    });
});
