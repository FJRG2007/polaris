/**
 * An installable app brings its automations from its manifest (BUG-0231 part
 * 3): Game servers and Calendar declare the events, and the ready-made
 * automations on them, that core used to list by name. The names stay exactly
 * what saved automations store, so nothing is migrated; an app that goes away
 * keeps its names reserved and its automations stored; and an update to a
 * manifest reaches every list that is derived from it at once, Polar's and an
 * MCP client's included.
 */

import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/app-bundles/store", () => ({ bundleRoot: () => "/nonexistent-polaris-test" }));

import * as core from "@polaris/core";
import { HOST_API } from "@polaris/app-host/version";
import { onAppSetChanged } from "@/lib/apps/app-set-changes";
import { registerRuntimeApps } from "@/lib/apps/runtime-apps";
import { KNOWN_PERMISSIONS } from "@/lib/apps/runtime-catalog";
import { announceListsChanged, LIST_CHANGED } from "@/lib/mcp/sse-sessions";
import { readAppCatalog, runtimeViews } from "@/lib/apps/runtime-catalog-schema";
import { readAppPackage } from "../../../../scripts/app-package.mjs";

const APPS = resolve(__dirname, "../../..");
const ISSUED = "2026-12-02T00:00:00.000Z";
const bundle = { file: "app.zip", digest: `sha256:${"e".repeat(64)}`, size: 1024 };

/** An app's catalog entry as the image's bundle index carries it: its package.json manifest. */
function manifestEntry(folder: string): Record<string, unknown> {
    const pkg = readAppPackage(join(APPS, folder, "package.json")) as {
        version: string;
        polaris: { id: string; catalog: Record<string, unknown> };
    };
    return {
        id: pkg.polaris.id,
        version: pkg.version,
        hostApi: HOST_API,
        ...pkg.polaris.catalog,
        bundle,
        published: ISSUED
    };
}

function deliver(apps: readonly Record<string, unknown>[], locale = "en-US"): void {
    const catalog = readAppCatalog({ schema: 1, kind: "apps", issued: ISSUED, apps });
    expect(catalog?.apps.length).toBe(apps.length);
    registerRuntimeApps(
        runtimeViews(catalog, KNOWN_PERMISSIONS, locale, new Set(apps.map((app) => String(app.id))))
    );
}

afterEach(() => deliver([]));

const STORED = [
    "game-server.started",
    "game-server.stopped",
    "game-server.crashed",
    "game-server.player-joined",
    "calendar.event-starting"
];

describe("Game servers and Calendar bring their automations from their manifests", () => {
    it("names no installable app among Polaris's own event sources", () => {
        expect(core.APP_EVENT_APPS).not.toContain("game-servers");
        expect(core.APP_EVENT_APPS).not.toContain("calendar");
        for (const name of STORED) expect(Object.hasOwn(core.APP_EVENTS, name)).toBe(false);
        expect(core.AUTOMATION_TEMPLATES).toEqual([
            "internetBack",
            "deployFailed",
            "forwardAlerts"
        ]);
    });

    it("registers the real manifests under the names saved automations store", () => {
        deliver([manifestEntry("game-servers"), manifestEntry("calendar")]);
        for (const name of STORED) expect(core.isAppEventName(name)).toBe(true);
        expect(core.appEventOwner("game-server.crashed")).toBe("game-servers");
        expect(core.appEventOwner("calendar.event-starting")).toBe("calendar");
        const events = core.registeredAppEvents();
        expect(events.find((event) => event.name === "game-server.player-joined")).toMatchObject({
            app: "game-servers",
            permission: "games.read",
            fields: ["installId", "name", "game", "player"]
        });
        expect(events.find((event) => event.name === "calendar.event-starting")?.permission).toBe(
            "calendar.use"
        );
    });

    it("words them in every language the manifest has", () => {
        deliver([manifestEntry("game-servers")], "es-ES");
        expect(core.registeredAppEventLabel("game-server.started")).toBe("Servidor iniciado");
        deliver([manifestEntry("game-servers")], "en-US");
        expect(core.registeredAppEventLabel("game-server.started")).toBe("Game server started");
    });

    it("checks a payload exactly as the core shape did: a null cause, a real start time", () => {
        deliver([manifestEntry("game-servers"), manifestEntry("calendar")]);
        const server = {
            installId: "11111111-1111-4111-8111-111111111111",
            name: "Survival",
            game: "minecraft"
        };
        expect(
            core.parseAppEventPayload("game-server.crashed" as core.AppEventName, {
                ...server,
                restarts: 3,
                cause: null
            })
        ).not.toBeNull();
        expect(
            core.parseAppEventPayload("game-server.crashed" as core.AppEventName, {
                ...server,
                restarts: 3
            })
        ).toBeNull();
        expect(
            core.parseAppEventPayload("game-server.started" as core.AppEventName, {
                ...server,
                extra: 1
            })
        ).toBeNull();
        const event = {
            eventId: "e",
            calendarId: "c",
            calendar: "Work",
            title: "Standup",
            allDay: false
        };
        expect(
            core.parseAppEventPayload("calendar.event-starting" as core.AppEventName, {
                ...event,
                startsAt: "2026-12-02T09:00:00.000Z"
            })
        ).not.toBeNull();
        expect(
            core.parseAppEventPayload("calendar.event-starting" as core.AppEventName, {
                ...event,
                startsAt: "tomorrow"
            })
        ).toBeNull();
    });

    it("builds a stored-style automation from a template: the trigger listens for the old name", () => {
        deliver([manifestEntry("game-servers"), manifestEntry("calendar")]);
        const offered = core.availableTemplates(
            ["chat"],
            ["game-server.crashed", "calendar.event-starting"]
        );
        expect(offered).toEqual(
            expect.arrayContaining(["game-servers.gameServerCrashed", "calendar.calendarStarting"])
        );
        // Its event not offered to this reader (app not installed, or no permission): not offered either.
        expect(offered).not.toContain("game-servers.playerJoined");
        // Needs chat for the message step.
        expect(core.availableTemplates([], ["game-server.crashed"])).not.toContain(
            "game-servers.gameServerCrashed"
        );
        const graph = core.templateGraph("game-servers.gameServerCrashed", "UTC", {
            title: "t",
            body: "b"
        });
        const trigger = graph.nodes.find((node) => node.type === "core.onEvent");
        expect(trigger?.config).toMatchObject({ name: "game-server.crashed" });
        expect(graph.nodes.some((node) => node.type === "core.message")).toBe(true);
        expect(core.templateParams("calendar.calendarStarting")).toEqual({
            event: "{{trigger.payload.title}}",
            calendar: "{{trigger.payload.calendar}}"
        });
        expect(core.appTemplateView("game-servers.playerJoined", "es-ES")?.noticeTitle).toBe(
            "{player} ha entrado"
        );
    });

    it("keeps a gone app's names reserved, so nothing else fires its stored automations", () => {
        deliver([manifestEntry("game-servers")]);
        deliver([]);
        expect(core.isAppEventName("game-server.started")).toBe(false);
        // Still the app's: an Announce step cannot send it, and no other app may claim the prefix.
        expect(core.isReservedEventName("game-server.started")).toBe(true);
        core.registerAppEvents(
            "intruder",
            [{ name: "game-server.started", label: "x", fields: {} }],
            "Intruder",
            { namespaces: ["game-server"] }
        );
        expect(core.appEventOwner("game-server.started")).toBeNull();
        // Back on reinstall, under the same names.
        deliver([manifestEntry("game-servers")]);
        expect(core.appEventOwner("game-server.started")).toBe("game-servers");
    });

    it("lets no app claim a prefix Polaris's own events use", () => {
        core.registerAppEvents(
            "rogue",
            [{ name: "deploy.exploded", label: "x", fields: {} }],
            "Rogue",
            { namespaces: ["deploy"] }
        );
        expect(core.isAppEventName("deploy.exploded")).toBe(false);
        core.retainAppEvents([]);
    });
});

describe("an app update or uninstall reaches every list derived from its manifest", () => {
    const v1 = {
        id: "kiosk",
        version: "1.0.0",
        hostApi: HOST_API,
        name: { "en-US": "Kiosk" },
        summary: { "en-US": "A kiosk." },
        description: { "en-US": "A kiosk." },
        category: "Productivity",
        nav: { category: "work", permission: "kiosk.use" },
        permissions: ["kiosk.use"],
        permissionDefs: [{ key: "kiosk.use", label: { "en-US": "Use the kiosk" } }],
        events: [
            {
                name: "kiosk.sold",
                label: { "en-US": "Sold" },
                fields: { item: "string" },
                permission: "kiosk.use"
            }
        ],
        mcpTools: [
            {
                name: "kiosk_sales",
                title: { "en-US": "Sales" },
                description: { "en-US": "Today's sales." },
                permission: "kiosk.use",
                readOnly: true,
                fields: []
            }
        ],
        bundle,
        published: ISSUED
    };
    const v2 = {
        ...v1,
        version: "2.0.0",
        events: [
            {
                name: "kiosk.refunded",
                label: { "en-US": "Refunded" },
                fields: { item: "string", amount: "number" },
                permission: "kiosk.use"
            }
        ],
        mcpTools: [{ ...v1.mcpTools[0], name: "kiosk_takings" }]
    };
    const registered = (app: string) =>
        core
            .appMcpToolDefinitions()
            .filter((tool) => tool.app === app)
            .map((tool) => tool.name);

    it("swaps v1's events and tools for v2's, says so, and drops them on uninstall", () => {
        const told = vi.fn();
        const stop = onAppSetChanged(told);
        try {
            deliver([v1]);
            expect(core.isAppEventName("kiosk.sold")).toBe(true);
            expect(registered("kiosk")).toEqual(["kiosk_sales"]);
            told.mockClear();

            deliver([v2]);
            expect(core.isAppEventName("kiosk.sold")).toBe(false);
            expect(core.appEventFields("kiosk.refunded")).toEqual(["item", "amount"]);
            expect(registered("kiosk")).toEqual(["kiosk_takings"]);
            expect(told).toHaveBeenCalled();

            told.mockClear();
            deliver([]);
            expect(core.isAppEventName("kiosk.refunded")).toBe(false);
            expect(registered("kiosk")).toEqual([]);
            expect(told).toHaveBeenCalled();
            // Its names stay reserved for the automations that stored them.
            expect(core.isReservedEventName("kiosk.refunded")).toBe(true);
        } finally {
            stop();
        }
    });

    it("tells open MCP streams to list again, in the protocol's words", async () => {
        expect(LIST_CHANGED.map((message) => (message as { method: string }).method)).toEqual([
            "notifications/tools/list_changed",
            "notifications/resources/list_changed",
            "notifications/prompts/list_changed"
        ]);
        await expect(announceListsChanged()).resolves.toBe(0);
    });
});
