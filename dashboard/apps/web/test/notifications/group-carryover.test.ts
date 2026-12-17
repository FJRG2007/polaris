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
        const holds = core.parseNotificationHolds(JSON.stringify({ mutes: { "group:agents": FOREVER }, schedules: {} }));
        expect(holds.mutes).toEqual({ "group:polar": FOREVER });
        expect(core.holdMuted(holds, "agent.run", NOW)).toBe(true);
    });

    it("keeps a mute already on Polar over the one carried from Agents", () => {
        const polar = { until: "2026-12-18T10:00:00.000Z" };
        const holds = core.parseNotificationHolds(
            JSON.stringify({ mutes: { "group:agents": FOREVER, "group:polar": polar }, schedules: {} })
        );
        expect(holds.mutes).toEqual({ "group:polar": polar });
    });

    it("copies a mute on People to Chat and keeps it on People", () => {
        const holds = core.parseNotificationHolds(JSON.stringify({ mutes: { "group:people": FOREVER }, schedules: {} }));
        expect(holds.mutes).toEqual({ "group:people": FOREVER, "group:chat": FOREVER });
        expect(core.holdMuted(holds, "chat.callMissed", NOW)).toBe(true);
        expect(core.holdMuted(holds, "account.friend", NOW)).toBe(true);
    });

    it("carries a schedule the same way", () => {
        const schedule = { days: 31, startMinute: 540, endMinute: 1080 };
        const holds = core.parseNotificationHolds(JSON.stringify({ mutes: {}, schedules: { "group:agents": schedule } }));
        expect(holds.schedules).toEqual({ "group:polar": schedule });
        expect(core.holdSchedule(holds, "agent.waiting")).toEqual(schedule);
    });

    it("leaves a mute on apps until a published app has a group to take it", () => {
        const stored = JSON.stringify({ mutes: { "group:apps": FOREVER }, schedules: {} });
        expect(core.parseNotificationHolds(stored).mutes).toEqual({ "group:apps": FOREVER });
        core.registerAppNotificationKinds(
            "bakery",
            "Bakery",
            [{ id: "bakery.oven", group: "bakery", label: "Oven", description: "Hot", level: "info", target: "/x/bakery/ovens" }],
            { own: { namespaces: [], ownsTarget: (target) => target.startsWith("/x/bakery"), groups: [{ id: "bakery", label: "Bakery" }] } }
        );
        const holds = core.parseNotificationHolds(stored);
        expect(holds.mutes).toEqual({ "group:bakery": FOREVER });
        expect(core.holdMuted(holds, "bakery.oven", NOW)).toBe(true);
    });

    it("never touches stored event rules, which are keyed by event id", () => {
        const rules = JSON.stringify({ "chat.callMissed": { inapp: false, email: true, destinations: [] } });
        expect(core.parseNotificationPreferences(rules)).toEqual(JSON.parse(rules));
    });
});
