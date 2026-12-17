/**
 * Muting a whole app: which holds it sets, what reads as muted, and that the
 * stored holds keep parsing with the new `app:` kind beside the old ones.
 */

import { describe, expect, it } from "vitest";
import * as core from "@polaris/core";
import { POLARIS_APPS } from "@/lib/apps";
import { applyAppMute, appMuteState, appMuteTargets, mutableApp } from "@/lib/app-mutes";
import { registerPackageIntegrations } from "../helpers/app-integrations";

registerPackageIntegrations();

const NOW = new Date("2026-11-12T10:00:00.000Z");
const EMPTY: core.NotificationHolds = { mutes: {}, schedules: {} };

describe("the app to notification mapping", () => {
    it("maps each app to the groups it owns", () => {
        expect(appMuteTargets("mail")).toEqual([{ kind: "group", id: "mail" }]);
        expect(appMuteTargets("tasks")).toEqual([{ kind: "group", id: "tasks" }]);
        expect(appMuteTargets("home")).toEqual([{ kind: "group", id: "places" }]);
        expect(appMuteTargets("apps")).toEqual([{ kind: "group", id: "deploy" }]);
        expect(appMuteTargets("polar")).toEqual([{ kind: "group", id: "polar" }]);
    });

    it("gives Chat a hold of its own, since its messages are not events", () => {
        expect(appMuteTargets("chat")).toEqual([
            { kind: "app", id: "chat" },
            { kind: "group", id: "chat" }
        ]);
    });

    it("offers nothing for an app with no notifications, or one it does not know", () => {
        expect(mutableApp("vault")).toBe(false);
        expect(mutableApp("account")).toBe(false);
        expect(mutableApp("no-such-app")).toBe(false);
    });

    it("never hands one group to two apps, so muting one never silences another", () => {
        const owners = new Map<string, string>();
        for (const app of POLARIS_APPS) {
            for (const group of app.notificationGroups ?? []) {
                expect(owners.get(group), `${group} is ${owners.get(group)}'s`).toBeUndefined();
                owners.set(group, app.id);
                // Core's own, or one the app registered for its kinds (Calendar's, Hospitality's).
                expect(core.isNotificationGroup(group), group).toBe(true);
            }
        }
    });
});

describe("muting and unmuting an app", () => {
    it("mutes every group the app owns until the same end", () => {
        const holds = applyAppMute(EMPTY, "polar", "8h", NOW);
        const until = "2026-11-12T18:00:00.000Z";
        expect(holds.mutes).toEqual({ "group:polar": { until } });
        expect(appMuteState(holds, "polar", NOW)).toEqual({ muted: true, until });
    });

    it("lasts until turned back on with off", () => {
        const holds = applyAppMute(EMPTY, "chat", "off", NOW);
        expect(holds.mutes).toEqual({ "app:chat": { until: null }, "group:chat": { until: null } });
        expect(appMuteState(holds, "chat", NOW)).toEqual({ muted: true, until: null });
    });

    it("unmutes without touching other mutes or schedules", () => {
        const start: core.NotificationHolds = {
            mutes: { "group:mail": { until: null }, "group:tasks": { until: null } },
            schedules: { "group:mail": { days: 31, startMinute: 540, endMinute: 1080 } }
        };
        const holds = applyAppMute(start, "mail", null, NOW);
        expect(holds.mutes).toEqual({ "group:tasks": { until: null } });
        expect(holds.schedules).toEqual(start.schedules);
    });

    it("reads as unmuted once the mute ran out, or when only its alerts are muted", () => {
        const lapsed = applyAppMute(EMPTY, "mail", "1h", NOW);
        expect(appMuteState(lapsed, "mail", new Date(NOW.getTime() + 61 * 60_000)).muted).toBe(
            false
        );
        const alerts: core.NotificationHolds = {
            mutes: { "group:chat": { until: null } },
            schedules: {}
        };
        expect(appMuteState(alerts, "chat", NOW).muted).toBe(false);
    });

    it("still reads a Chat mute stored before its alerts had a group, and lifts it", () => {
        const before: core.NotificationHolds = {
            mutes: { "app:chat": { until: null } },
            schedules: {}
        };
        expect(appMuteState(before, "chat", NOW)).toEqual({ muted: true, until: null });
        expect(applyAppMute(before, "chat", null, NOW).mutes).toEqual({});
    });
});

describe("stored holds with the app kind", () => {
    it("parses app:chat beside the existing keys and drops an unknown app", () => {
        const raw = JSON.stringify({
            mutes: {
                "app:chat": { until: null },
                "app:nothing": { until: null },
                "group:mail": { until: "2030-01-01T00:00:00.000Z" },
                "weird:key": { until: null }
            },
            schedules: {},
            extra: true
        });
        expect(core.parseNotificationHolds(raw).mutes).toEqual({
            "app:chat": { until: null },
            "group:mail": { until: "2030-01-01T00:00:00.000Z" }
        });
    });

    it("muting Chat holds back its alerts too, and an app hold alone never holds back an event", () => {
        const holds = applyAppMute(EMPTY, "chat", "off", NOW);
        expect(core.holdMuted(holds, "chat.callMissed", NOW)).toBe(true);
        expect(core.appHoldMuted(holds, "chat", NOW)).toBe(true);
        const alone: core.NotificationHolds = {
            mutes: { "app:chat": { until: null } },
            schedules: {}
        };
        expect(core.holdMuted(alone, "chat.callMissed", NOW)).toBe(false);
    });
});
