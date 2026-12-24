/**
 * Every notification group wears a mark: an app's real logo, or one of the
 * explicit non-app marks. A group added to the catalog without one fails
 * here, rather than reaching Account > Notifications as a bare name.
 */

import * as core from "@polaris/core";
import { hasAppLogo } from "@polaris/ui";
import { POLARIS_APPS } from "@/lib/apps";
import { describe, expect, it } from "vitest";
import { APP_ALIASES, aliasedAppId } from "@/lib/app-aliases";
import { appMuteTargets } from "@/lib/app-mutes";
import {
    NON_APP_GROUPS,
    notificationGroupGate,
    notificationGroupMark,
    visibleNotificationGroups
} from "@/lib/notifications/group-apps";

describe("notification group marks", () => {
    it.each(core.NOTIFICATION_GROUPS)("%s resolves to an app logo or an explicit mark", (group) => {
        const mark = notificationGroupMark(group);
        if (mark.kind === "app")
            expect(hasAppLogo(mark.appId), `${group} -> ${mark.appId}`).toBe(true);
        else expect(Object.values(NON_APP_GROUPS)).toContain(mark.kind);
    });

    it("draws each group as the app the registry says owns its alerts", () => {
        for (const app of POLARIS_APPS) {
            for (const group of app.notificationGroups ?? []) {
                expect(notificationGroupMark(group), group).toEqual({ kind: "app", appId: app.id });
            }
        }
    });

    it("names only real apps in the alias table", () => {
        for (const [name, appId] of Object.entries(APP_ALIASES)) {
            expect(hasAppLogo(appId), `${name} -> ${appId}`).toBe(true);
        }
        expect(aliasedAppId("mail")).toBe("mail");
    });

    it("files Chat's alerts under Chat, Polar's agents under Polar, and People under no app", () => {
        expect(notificationGroupMark("chat")).toEqual({ kind: "app", appId: "chat" });
        expect(notificationGroupMark("polar")).toEqual({ kind: "app", appId: "polar" });
        expect(notificationGroupMark("people")).toEqual({ kind: "polaris" });
        expect(core.notificationEvent("chat.callMissed")?.group).toBe("chat");
        expect(core.notificationEvent("account.friend")?.group).toBe("people");
        expect(core.NOTIFICATION_GROUPS).not.toContain("agents");
        for (const id of ["agent.run", "agent.approval", "agent.pr.ready", "polar.chatReady"]) {
            expect(core.notificationEvent(id)?.group, id).toBe("polar");
        }
    });

    it("keeps no event in a group core does not list", () => {
        const known = new Set<string>(core.NOTIFICATION_GROUPS);
        for (const event of core.NOTIFICATION_EVENTS)
            expect(known.has(event.group), event.id).toBe(true);
    });

    it("aliases an app to its switcher id from its own manifest's nav.id", () => {
        expect(aliasedAppId("game-servers")).toBe("games");
        expect(aliasedAppId("places")).toBe("home");
    });

    it("gates, draws and mutes a group an app registered by its switcher id", () => {
        const kind = {
            id: "game-servers.down",
            label: "Down",
            description: "A server went down.",
            level: "info",
            target: "/games",
            group: "game-servers"
        } as const;
        core.registerAppNotificationKinds("game-servers", "Game servers", [kind], {
            own: { namespaces: [], groups: [{ id: "game-servers", label: "Game servers" }] }
        });
        try {
            expect(core.notificationGroupApp("game-servers")).toBe("game-servers");
            expect(notificationGroupMark("game-servers")).toEqual({ kind: "app", appId: "games" });
            expect(visibleNotificationGroups(new Set(["games"]))).toContain("game-servers");
            expect(appMuteTargets("games")).toContainEqual({ kind: "group", id: "game-servers" });
        } finally {
            core.retainAppNotificationKinds([]);
        }
    });
});

describe("which groups an account sees", () => {
    it("hides an app's groups from an account that cannot open it", () => {
        const visible = visibleNotificationGroups(new Set(["mail", "tasks"]));
        expect(visible).toContain("mail");
        expect(visible).toContain("tasks");
        expect(visible).not.toContain("deploy");
        expect(visible).not.toContain("network");
        expect(visible).not.toContain("chat");
        expect(visible).not.toContain("polar");
    });

    it("always shows Polaris, security, people and alerts, which reach people outside any app", () => {
        const visible = visibleNotificationGroups(new Set());
        expect(visible).toEqual(["security", "people", "alerts", "apps", "system"]);
        expect(notificationGroupGate("alerts")).toBeNull();
    });

    it("shows every group to an account that opens every app", () => {
        const all = new Set(POLARIS_APPS.map((app) => app.id));
        expect(visibleNotificationGroups(all)).toEqual([...core.NOTIFICATION_GROUPS]);
    });
});
