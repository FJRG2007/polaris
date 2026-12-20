/**
 * Alerts moved between groups (Agents into Polar, Chat out of People, a
 * published app out of the shared "apps" group): what an account stored on the
 * old group keeps holding on the new one, and no stored event rule changes.
 */

import * as core from "@polaris/core";
import { afterEach, describe, expect, it } from "vitest";

const NOW = new Date("2026-12-17T10:00:00.000Z");
const FOREVER = { until: null };

afterEach(() => core.retainAppNotificationKinds([]));

describe("holds stored on a group that moved", () => {
    it("carries a mute on Agents to Polar, where it is shown and lifted", () => {
        const holds = core.parseNotificationHolds(
            JSON.stringify({ mutes: { "group:agents": FOREVER }, schedules: {} })
        );
        expect(holds.mutes).toEqual({ "group:polar": FOREVER });
        expect(core.holdMuted(holds, "agent.run", NOW)).toBe(true);
    });

    it("keeps a mute already on Polar over the one carried from Agents", () => {
        const polar = { until: "2026-12-18T10:00:00.000Z" };
        const holds = core.parseNotificationHolds(
            JSON.stringify({
                mutes: { "group:agents": FOREVER, "group:polar": polar },
                schedules: {}
            })
        );
        expect(holds.mutes).toEqual({ "group:polar": polar });
    });

    it("copies a mute on People to Chat and keeps it on People", () => {
        const holds = core.parseNotificationHolds(
            JSON.stringify({ mutes: { "group:people": FOREVER }, schedules: {} })
        );
        expect(holds.mutes).toEqual({ "group:people": FOREVER, "group:chat": FOREVER });
        expect(core.holdMuted(holds, "chat.callMissed", NOW)).toBe(true);
        expect(core.holdMuted(holds, "account.friend", NOW)).toBe(true);
    });

    it("carries a schedule the same way", () => {
        const schedule = { days: 31, startMinute: 540, endMinute: 1080 };
        const holds = core.parseNotificationHolds(
            JSON.stringify({ mutes: {}, schedules: { "group:agents": schedule } })
        );
        expect(holds.schedules).toEqual({ "group:polar": schedule });
        expect(core.holdSchedule(holds, "agent.waiting")).toEqual(schedule);
    });

    it("leaves a mute on apps until a published app has a group to take it", () => {
        const stored = JSON.stringify({ mutes: { "group:apps": FOREVER }, schedules: {} });
        expect(core.parseNotificationHolds(stored).mutes).toEqual({ "group:apps": FOREVER });
        core.registerAppNotificationKinds(
            "bakery",
            "Bakery",
            [
                {
                    id: "bakery.oven",
                    group: "bakery",
                    label: "Oven",
                    description: "Hot",
                    level: "info",
                    target: "/x/bakery/ovens"
                }
            ],
            {
                own: {
                    namespaces: [],
                    ownsTarget: (target) => target.startsWith("/x/bakery"),
                    groups: [{ id: "bakery", label: "Bakery" }]
                }
            }
        );
        const holds = core.parseNotificationHolds(stored);
        expect(holds.mutes).toEqual({ "group:apps": FOREVER, "group:bakery": FOREVER });
        expect(core.holdMuted(holds, "bakery.oven", NOW)).toBe(true);
    });

    it("carries once, so a carried hold that is lifted stays lifted", () => {
        const stored = JSON.stringify({ mutes: { "group:people": FOREVER }, schedules: {} });
        const { "group:chat": _lifted, ...mutes } = core.parseNotificationHolds(stored).mutes;
        const saved = core.stringifyNotificationHolds({ mutes, schedules: {} }, stored);
        expect(core.parseNotificationHolds(saved).mutes).toEqual({ "group:people": FOREVER });
    });

    it("never copies a hold set on People after the move to Chat", () => {
        const saved = core.stringifyNotificationHolds({ mutes: {}, schedules: {} }, null);
        const muted = core.stringifyNotificationHolds(
            { mutes: { "group:people": FOREVER }, schedules: {} },
            saved
        );
        expect(core.parseNotificationHolds(muted).mutes).toEqual({ "group:people": FOREVER });
    });

    it("keeps a hold set on apps after the move where it was put", () => {
        core.registerAppNotificationKinds(
            "bakery",
            "Bakery",
            [
                {
                    id: "bakery.oven",
                    group: "bakery",
                    label: "Oven",
                    description: "Hot",
                    level: "info",
                    target: "/x/bakery/ovens"
                }
            ],
            { own: { namespaces: [], groups: [{ id: "bakery", label: "Bakery" }] } }
        );
        const saved = core.stringifyNotificationHolds({ mutes: {}, schedules: {} }, null);
        const muted = core.stringifyNotificationHolds(
            { mutes: { "group:apps": FOREVER }, schedules: {} },
            saved
        );
        expect(core.parseNotificationHolds(muted).mutes).toEqual({ "group:apps": FOREVER });
    });

    it("waits to carry a hold on apps until a published app has a group, even across saves", () => {
        const stored = JSON.stringify({ mutes: { "group:apps": FOREVER }, schedules: {} });
        const saved = core.stringifyNotificationHolds(core.parseNotificationHolds(stored), stored);
        core.registerAppNotificationKinds(
            "bakery",
            "Bakery",
            [
                {
                    id: "bakery.oven",
                    group: "bakery",
                    label: "Oven",
                    description: "Hot",
                    level: "info",
                    target: "/x/bakery/ovens"
                }
            ],
            { own: { namespaces: [], groups: [{ id: "bakery", label: "Bakery" }] } }
        );
        expect(core.parseNotificationHolds(saved).mutes).toEqual({
            "group:apps": FOREVER,
            "group:bakery": FOREVER
        });
    });

    it("never touches stored event rules, which are keyed by event id", () => {
        const rules = JSON.stringify({
            "chat.callMissed": { inapp: false, email: true, destinations: [] }
        });
        expect(core.parseNotificationPreferences(rules)).toEqual(JSON.parse(rules));
    });
});
