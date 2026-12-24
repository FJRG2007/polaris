/**
 * BUG-0229 part 2: Calendar, Places and Hospitality bring their own
 * notification kinds and groups (`polaris.integrations.notificationKinds`)
 * instead of core listing them. Accounts on live installs - a bar running
 * Hospitality among them - have rules and mutes stored under the old ids, so
 * this holds the move to: every stored row keeps parsing and keeps muting, and
 * what Account > Notifications shows is what it showed before, in both
 * languages, in the same order.
 */

import * as core from "@polaris/core";
import { appMuteTargets } from "@/lib/app-mutes";
import { translatorFor } from "@/lib/i18n/translate";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { registerAppIntegrations } from "@/lib/apps/app-integrations";
import { registerPackageIntegrations } from "../helpers/app-integrations";
import {
    eventDescription,
    eventLabel,
    groupLabel
} from "@/app/(app)/account/notifications/event-names";
import {
    notificationGroupGate,
    notificationGroupMark,
    visibleNotificationGroups
} from "@/lib/notifications/group-apps";

const NOW = new Date("2026-12-01T21:00:00.000Z");

/** What each moved kind was in core before: id, group, level, page, defaults, and its names in en-US and es-ES. */
const BEFORE: readonly [
    string,
    string,
    string,
    string,
    boolean,
    boolean,
    boolean,
    string,
    string
][] = [
    [
        "calendar.reminder",
        "calendar",
        "info",
        "/calendar/e/[id]",
        true,
        false,
        false,
        "Event reminder",
        "Recordatorio"
    ],
    [
        "calendar.clock",
        "calendar",
        "warning",
        "/calendar/time",
        true,
        false,
        false,
        "Alarm or timer went off",
        "Alarma o temporizador"
    ],
    [
        "calendar.invitation",
        "calendar",
        "info",
        "/calendar/e/[id]",
        true,
        true,
        false,
        "Invitation",
        "Invitación"
    ],
    [
        "calendar.reply",
        "calendar",
        "info",
        "/calendar/e/[id]",
        true,
        false,
        false,
        "Invitation answered",
        "Invitación respondida"
    ],
    [
        "calendar.shared",
        "calendar",
        "info",
        "/calendar",
        true,
        false,
        false,
        "Calendar shared with you",
        "Calendario compartido"
    ],
    [
        "calendar.booking",
        "calendar",
        "info",
        "/calendar/booking/[id]",
        true,
        true,
        false,
        "New booking",
        "Nueva reserva"
    ],
    [
        "calendar.proposal",
        "calendar",
        "info",
        "/calendar/proposals/[id]",
        true,
        false,
        false,
        "Proposal answered",
        "Propuesta votada"
    ],
    [
        "calendar.syncFailed",
        "calendar",
        "warning",
        "/calendar/settings/accounts",
        true,
        false,
        false,
        "A linked calendar stopped syncing",
        "Un calendario dejó de sincronizar"
    ],
    [
        "places.sighting",
        "places",
        "info",
        "/places/events",
        false,
        false,
        false,
        "A camera saw something",
        "Una cámara ha visto algo"
    ],
    [
        "places.alert",
        "places",
        "warning",
        "/places/events",
        true,
        false,
        false,
        "An alert you wrote went off",
        "Ha saltado una alerta tuya"
    ],
    [
        "places.tamper",
        "places",
        "warning",
        "/places/events",
        true,
        false,
        false,
        "A camera was interfered with",
        "Han manipulado una cámara"
    ],
    [
        "places.offline",
        "places",
        "warning",
        "/places/events",
        true,
        false,
        false,
        "A camera stopped answering",
        "Una cámara ha dejado de responder"
    ],
    [
        "places.connection",
        "places",
        "warning",
        "/places/devices/accounts",
        true,
        false,
        false,
        "A device connection needs attention",
        "Una conexión de dispositivos necesita atención"
    ],
    [
        "places.litter-bin",
        "places",
        "warning",
        "/places/devices",
        true,
        false,
        false,
        "A litter box bin is full",
        "El cubo de un arenero está lleno"
    ],
    [
        "places.litter-low",
        "places",
        "info",
        "/places/devices",
        true,
        false,
        false,
        "A litter box is low on litter",
        "A un arenero le queda poca arena"
    ],
    [
        "places.litter-fault",
        "places",
        "warning",
        "/places/devices",
        true,
        false,
        false,
        "A litter box stopped on a fault",
        "Un arenero se ha parado por un fallo"
    ],
    [
        "places.automation",
        "places",
        "info",
        "/places/devices/automations/[id]",
        true,
        false,
        true,
        "An automation told you something",
        "Aviso de una automatización"
    ],
    [
        "hospitality.offlineStep",
        "hospitality",
        "warning",
        "/hospitality/till",
        true,
        false,
        false,
        "A refund or reopen needs a manager",
        "Un reembolso o reapertura necesita a un encargado"
    ]
];

/** The groups Account > Notifications listed before, in order, for an account that opens every app. */
const GROUP_ORDER_BEFORE = [
    "deploy",
    "watch",
    "tasks",
    "calendar",
    "security",
    "drive",
    "places",
    "hospitality",
    "mail",
    "network",
    "chat",
    "people",
    "polar",
    "alerts",
    "apps",
    "system"
];

/** A bar manager's holds as the database has them: Hospitality muted for a week while closed, Calendar
 *  quiet outside office hours, Places muted for good, and two single kinds muted. */
const STORED_HOLDS = JSON.stringify({
    mutes: {
        "group:hospitality": { until: "2026-12-08T09:00:00.000Z" },
        "group:places": { until: null },
        "event:calendar.syncFailed": { until: null },
        "event:hospitality.offlineStep": { until: "2026-12-02T09:00:00.000Z" },
        "event:deploy.failed": { until: null }
    },
    schedules: {
        "group:calendar": { days: 31, startMinute: 540, endMinute: 1080 },
        "event:places.sighting": { days: 127, startMinute: 420, endMinute: 1320 }
    }
});

/** Their rules: invitations by mail off, sightings on the bell, the manager's step by mail too. */
const STORED_RULES = JSON.stringify({
    "calendar.invitation": { inapp: true, email: false, destinations: [] },
    "places.sighting": { inapp: true, email: false, destinations: [] },
    "hospitality.offlineStep": {
        inapp: true,
        email: true,
        destinations: ["5b0c1f8e-3a51-4f2a-9d1c-0b7f2e6a9c11"]
    },
    "deploy.failed": { inapp: true, email: true, destinations: [] }
});

const ALL_APPS = new Set([
    "apps",
    "watch",
    "tasks",
    "calendar",
    "drive",
    "home",
    "hospitality",
    "mail",
    "router",
    "chat",
    "polar"
]);

describe("Calendar, Places and Hospitality notifications carried over to the apps", () => {
    beforeEach(() => registerPackageIntegrations());
    afterAll(() => registerAppIntegrations([]));

    it("keeps every moved kind's id, group, level, page and defaults", () => {
        for (const [id, group, level, target, inapp, email, unread] of BEFORE) {
            const event = core.notificationEvent(id);
            expect(event, id).not.toBeNull();
            expect(
                core.NOTIFICATION_EVENTS.some((entry) => entry.id === id),
                `${id} is no longer core's`
            ).toBe(false);
            expect(
                {
                    group: event!.group,
                    level: event!.level,
                    target: event!.target,
                    defaults: event!.defaults
                },
                id
            ).toEqual({
                group,
                level,
                target,
                defaults: { inapp, email }
            });
            expect(event!.unreadWhenViewing === true, id).toBe(unread);
            expect(event!.critical, id).toBeUndefined();
        }
    });

    it("shows each kind under the name it had, in English and in Spanish", () => {
        const english = translatorFor("en-US", "accountNotifications");
        const spanish = translatorFor("es-ES", "accountNotifications");
        for (const [id, , , , , , , en, es] of BEFORE) {
            expect(eventLabel(english, id), id).toBe(en);
            expect(eventLabel(spanish, id), id).toBe(es);
            expect(eventDescription(spanish, id), id).not.toBe(eventDescription(english, id));
        }
        // The till's own alert: its group and its words, unprefixed.
        expect(core.notificationEvent("hospitality.offlineStep")?.group).toBe("hospitality");
        expect(eventLabel(english, "hospitality.offlineStep")).toBe(
            "A refund or reopen needs a manager"
        );
    });

    it("lists the groups in the order and under the names they had", () => {
        const all = visibleNotificationGroups(ALL_APPS);
        expect(all).toEqual(GROUP_ORDER_BEFORE);
        const english = translatorFor("en-US", "accountNotifications");
        const spanish = translatorFor("es-ES", "accountNotifications");
        expect([
            groupLabel(english, "calendar"),
            groupLabel(english, "places"),
            groupLabel(english, "hospitality")
        ]).toEqual(["Calendar", "Places", "Hospitality"]);
        expect([
            groupLabel(spanish, "calendar"),
            groupLabel(spanish, "places"),
            groupLabel(spanish, "hospitality")
        ]).toEqual(["Calendario", "Lugares", "Hostelería"]);
    });

    it("wears each app's mark, and shows its group only to who can open it", () => {
        expect(notificationGroupMark("calendar")).toEqual({ kind: "app", appId: "calendar" });
        expect(notificationGroupMark("hospitality")).toEqual({ kind: "app", appId: "hospitality" });
        expect(notificationGroupMark("places")).toEqual({ kind: "app", appId: "home" });
        expect(notificationGroupGate("hospitality")).toBe("hospitality");
        expect(visibleNotificationGroups(new Set(["mail"]))).not.toContain("hospitality");
        expect(visibleNotificationGroups(new Set(["hospitality"]))).toContain("hospitality");
    });

    it("keeps muting and holding what the stored holds name", () => {
        const holds = core.parseNotificationHolds(STORED_HOLDS);
        expect(holds).toEqual(JSON.parse(STORED_HOLDS));
        expect(core.holdMuted(holds, "hospitality.offlineStep", NOW)).toBe(true);
        expect(core.holdMuted(holds, "places.connection", NOW)).toBe(true);
        expect(core.holdMuted(holds, "calendar.syncFailed", NOW)).toBe(true);
        expect(core.holdMuted(holds, "calendar.reminder", NOW)).toBe(false);
        expect(core.holdSchedule(holds, "calendar.invitation")).toEqual({
            days: 31,
            startMinute: 540,
            endMinute: 1080
        });
        expect(core.holdSchedule(holds, "places.sighting")).toEqual({
            days: 127,
            startMinute: 420,
            endMinute: 1320
        });
        for (const id of ["calendar", "places", "hospitality"]) {
            expect(core.holdTargetSchema.safeParse({ kind: "group", id }).success, id).toBe(true);
        }
    });

    it("keeps applying the stored rules", () => {
        const rules = core.parseNotificationPreferences(STORED_RULES);
        expect(rules).toEqual(JSON.parse(STORED_RULES));
        expect(core.resolveRule(rules, "calendar.invitation").email).toBe(false);
        expect(core.resolveRule(rules, "hospitality.offlineStep")).toEqual(
            JSON.parse(STORED_RULES)["hospitality.offlineStep"]
        );
        // One nobody touched still starts where it did.
        expect(core.resolveRule(rules, "places.tamper")).toEqual({
            inapp: true,
            email: false,
            destinations: []
        });
    });

    it("keeps the stored rows while the apps have not registered yet, and applies them once they do", () => {
        registerAppIntegrations([]);
        expect(core.notificationEvent("calendar.reminder")).toBeNull();
        const holds = core.parseNotificationHolds(STORED_HOLDS);
        const rules = core.parseNotificationPreferences(STORED_RULES);
        expect(holds).toEqual(JSON.parse(STORED_HOLDS));
        expect(rules).toEqual(JSON.parse(STORED_RULES));
        // Written back as they are, they come back the same once the apps are here.
        registerPackageIntegrations();
        const again = core.parseNotificationHolds(JSON.stringify(holds));
        expect(core.holdMuted(again, "hospitality.offlineStep", NOW)).toBe(true);
        expect(
            core.parseNotificationPreferences(core.stringifyNotificationPreferences(rules))
        ).toEqual(rules);
    });

    it("is not wiped by the published catalog's registration", () => {
        core.retainAppNotificationKinds([]);
        expect(core.notificationEvent("hospitality.offlineStep")?.group).toBe("hospitality");
        expect(core.isNotificationGroup("calendar")).toBe(true);
    });

    it("mutes the app's own group from its right click", () => {
        expect(appMuteTargets("calendar")).toContainEqual({ kind: "group", id: "calendar" });
        expect(appMuteTargets("hospitality")).toContainEqual({ kind: "group", id: "hospitality" });
        expect(appMuteTargets("home")).toEqual([{ kind: "group", id: "places" }]);
    });

    it("leaves no Calendar, Places or Hospitality kind in core's own catalog", () => {
        expect(
            core.NOTIFICATION_EVENTS.filter((event) =>
                /^(calendar|places|hospitality)\./.test(event.id)
            )
        ).toEqual([]);
        expect(core.NOTIFICATION_GROUPS).not.toContain("calendar");
        expect(core.NOTIFICATION_GROUPS).not.toContain("hospitality");
    });
});

describe("an app's own notification section", () => {
    afterAll(() => registerAppIntegrations([]));

    it("refuses a kind outside the app's namespaces, a reserved group, and another app's page", () => {
        core.registerAppNotificationKinds(
            "demo",
            "Demo",
            [
                {
                    id: "demo.ok",
                    group: "demo",
                    label: "Fine",
                    description: "Fine.",
                    level: "info",
                    target: "/demo/a"
                },
                {
                    id: "other.no",
                    group: "demo",
                    label: "No",
                    description: "No.",
                    level: "info",
                    target: "/demo/a"
                },
                {
                    id: "demo.reserved",
                    group: "security",
                    label: "No",
                    description: "No.",
                    level: "info",
                    target: "/demo/a"
                },
                {
                    id: "demo.page",
                    group: "demo",
                    label: "No",
                    description: "No.",
                    level: "info",
                    target: "/mail"
                }
            ],
            {
                source: "test",
                own: {
                    namespaces: ["demo"],
                    ownsTarget: (target) => target.startsWith("/demo/"),
                    groups: [{ id: "demo", label: "Demo" }]
                }
            }
        );
        expect(core.notificationEvent("demo.ok")).toMatchObject({ group: "demo", label: "Fine" });
        expect(core.notificationEvent("other.no")).toBeNull();
        expect(core.notificationEvent("demo.reserved")).toMatchObject({
            group: "apps",
            label: "Demo: No"
        });
        expect(core.notificationEvent("demo.page")).toBeNull();
        expect(core.notificationGroups().indexOf("demo")).toBe(
            core.notificationGroups().indexOf("apps") - 1
        );
        core.retainAppNotificationKinds([], "test");
        expect(core.notificationEvent("demo.ok")).toBeNull();
        expect(core.isNotificationGroup("demo")).toBe(false);
    });
});
