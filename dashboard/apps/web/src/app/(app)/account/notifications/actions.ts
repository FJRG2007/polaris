"use server";

/**
 * Notification actions. Every action re-resolves the session and scopes to that
 * user, so one user can never read or mutate another's notifications, rules or
 * destinations. Nothing is revalidated for the feed mutations: the feed is
 * client state fed by the live stream, and it has already applied the change
 * optimistically by the time these run.
 */

import { z } from "zod";
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import * as webPush from "@/lib/notifications/web-push";
import { prisma } from "@polaris/db";
import { accessFor, requireUser } from "@/lib/session";
import { getLocale, getTranslations } from "@/lib/i18n/request";
import { applyHoldMute } from "@/lib/app-mutes";
import { rateLimit } from "@/lib/rate-limit-service";
import { testDestination } from "@/lib/notifications/dispatch";
import { soundVolumeSchema } from "@/lib/notifications/sound-volume";
import { saveSoundVolume } from "@/lib/notifications/sound-volume-service";
import {
    alertMinLevelSchema,
    destinationInputSchema,
    holdKey,
    holdTargetSchema,
    NOTIFICATION_MUTE_DURATIONS,
    notificationScheduleSchema,
    type NotificationHolds,
    isNotificationEvent,
    notificationRuleSchema,
    quietHoursSchema
} from "@polaris/core";
import {
    getNotificationPreferences,
    saveNotificationPreferences,
    saveQuietHours,
    updateNotificationHolds
} from "@/lib/notifications/preferences";
import {
    createDestination,
    destinationWithTarget,
    deleteDestination,
    ownsDestinations,
    setDestinationEnabled,
    alertProjects,
    setDestinationMinLevel,
    setDestinationProjects,
    type DestinationView
} from "@/lib/notifications/destinations";
import {
    clearNotifications,
    deleteNotification,
    deleteNotifications,
    listNotificationHistory,
    markAllNotificationsRead,
    markNotificationRead,
    markNotificationsRead,
    type NotificationPage
} from "@/lib/notification-service";
import { openShelfFor } from "@/lib/workspace-scope";
import { reachableApps } from "@/lib/app-access";
import { entryText } from "@/lib/apps/runtime-catalog-schema";
import { MESSAGE_ROWS } from "@/lib/chat/in-game-choice";
import { declaredNotificationChannels } from "@/lib/apps/app-notification-channels";
import { saveAppNotificationChannel } from "@/lib/notifications/app-channels";

/**
 * Save which message rows an installed app's delivery channel is on for. Saved
 * on the account, so it holds on every device.
 */
export async function setAppNotificationChannelAction(
    appId: unknown,
    channelId: unknown,
    rows: unknown
): Promise<{ error?: string }> {
    const user = await requireUser();
    const t = await getTranslations("accountNotifications");
    const parsed = z
        .object({
            appId: z.string().max(48),
            channelId: z.string().max(40),
            rows: z.array(z.enum(MESSAGE_ROWS)).max(MESSAGE_ROWS.length)
        })
        .safeParse({ appId, channelId, rows });
    if (!parsed.success) return { error: t("errors.notSaved") };
    const reachable = new Set((await reachableApps(accessFor(user))).map((app) => app.id));
    const saved = await saveAppNotificationChannel(
        user.id,
        reachable,
        parsed.data.appId,
        parsed.data.channelId,
        parsed.data.rows
    );
    if (saved.ok) return {};
    if (saved.refusal === "unavailable") {
        // Said in the app's own words, the same sentence the row shows in its place.
        const words = declaredNotificationChannels(parsed.data.appId).find(
            (one) => one.id === parsed.data.channelId
        );
        const message = words?.unavailable
            ? entryText(words.unavailable.message, await getLocale())
            : null;
        return { error: message ?? t("errors.notSaved") };
    }
    return { error: t("errors.notSaved") };
}

/**
 * Whether opening the screen a badge points at clears it, until something new
 * arrives. Saved on the account, so it holds on every device.
 */
export async function setBadgesClearOnVisitAction(enabled: unknown): Promise<{ error?: string }> {
    const user = await requireUser();
    const parsed = z.boolean().safeParse(enabled);
    if (!parsed.success)
        return { error: (await getTranslations("accountNotifications"))("errors.notSaved") };
    await prisma.user.update({
        where: { id: user.id },
        data: { badgesClearOnVisit: parsed.data }
    });
    return {};
}

/** How many test alerts one account may send, and over what span. */
const TEST_LIMIT = 10;
const TEST_WINDOW_MS = 5 * 60 * 1000;

export async function markNotificationReadAction(id: string): Promise<void> {
    const user = await requireUser();
    await markNotificationRead(user.id, id);
}

/** Every one on the open shelf: the ones the bell shows. See `lib/shelf`. */
export async function markAllNotificationsReadAction(): Promise<void> {
    const user = await requireUser();
    await markAllNotificationsRead(user.id, await openShelfFor(user.id));
}

export async function deleteNotificationAction(id: string): Promise<void> {
    const user = await requireUser();
    await deleteNotification(user.id, id);
}

export async function clearNotificationsAction(): Promise<void> {
    const user = await requireUser();
    await clearNotifications(user.id, await openShelfFor(user.id));
}

/**
 * A selection, from the history's checkboxes.
 *
 * The ids arrive from a browser like any other list, so nothing is trusted about
 * them: they are validated as ids, capped, and matched against this account's
 * own rows. An id belonging to somebody else simply matches nothing.
 */
const selectionSchema = z.object({ ids: z.array(z.string().uuid()).min(1).max(500) });

export async function markNotificationsReadAction(input: unknown): Promise<void> {
    const user = await requireUser();
    const parsed = selectionSchema.safeParse(input);
    if (!parsed.success) return;
    await markNotificationsRead(user.id, parsed.data.ids);
}

export async function deleteNotificationsAction(input: unknown): Promise<void> {
    const user = await requireUser();
    const parsed = selectionSchema.safeParse(input);
    if (!parsed.success) return;
    await deleteNotifications(user.id, parsed.data.ids);
}

const historyQuerySchema = z.object({
    before: z.string().datetime().nullable().optional(),
    event: z.string().refine(isNotificationEvent, "Unknown event").nullable().optional(),
    unreadOnly: z.boolean().optional()
});

/** Older notifications, for the history's "load more". */
export async function loadNotificationHistoryAction(input: unknown): Promise<NotificationPage> {
    const user = await requireUser();
    const parsed = historyQuerySchema.safeParse(input);
    if (!parsed.success) return { items: [], cursor: null };
    return listNotificationHistory(user.id, await openShelfFor(user.id), {
        before: parsed.data.before ?? null,
        event: parsed.data.event ?? null,
        unreadOnly: parsed.data.unreadOnly ?? false
    });
}

/** How loud Polaris' sounds are for this account, as a percentage. */
export async function saveSoundVolumeAction(input: unknown): Promise<{ error?: string }> {
    const user = await requireUser();
    const parsed = z.object({ volume: soundVolumeSchema }).safeParse(input);
    if (!parsed.success)
        return { error: (await getTranslations("accountNotifications"))("errors.volume") };
    await saveSoundVolume(user.id, parsed.data.volume);
    return {};
}

const saveRuleSchema = z.object({
    event: z.string().refine(isNotificationEvent, "Unknown event"),
    rule: notificationRuleSchema
});

/**
 * Change where one event goes. Saving a rule that names a destination the
 * account does not own is refused rather than silently dropped, so a tampered
 * payload cannot point somebody else's webhook at your alerts.
 */
export async function saveNotificationRuleAction(input: unknown): Promise<{ error?: string }> {
    const user = await requireUser();
    const parsed = saveRuleSchema.safeParse(input);
    if (!parsed.success) {
        return {
            error:
                parsed.error.issues[0]?.message ??
                (await getTranslations("accountNotifications"))("errors.checkChoice")
        };
    }

    if (!(await ownsDestinations(user.id, parsed.data.rule.destinations))) {
        return { error: (await getTranslations("accountNotifications"))("errors.destinationGone") };
    }

    const preferences = await getNotificationPreferences(user.id);
    await saveNotificationPreferences(user.id, {
        ...preferences,
        [parsed.data.event]: parsed.data.rule
    });
    revalidatePath("/account/notifications");
    return {};
}

/**
 * The destination already posting where this form points, asked as it is typed:
 * targets are stored encrypted, so only the server can compare them. Null for a
 * form that is not complete yet, or a target that is new.
 */
export async function destinationTakenAction(
    input: unknown
): Promise<{ id: string; name: string } | null> {
    const user = await requireUser();
    const parsed = destinationInputSchema.safeParse(input);
    return parsed.success ? destinationWithTarget(user.id, parsed.data) : null;
}

export async function createDestinationAction(
    input: unknown
): Promise<{ destination?: DestinationView; error?: string }> {
    const user = await requireUser();
    const parsed = destinationInputSchema.safeParse(input);
    if (!parsed.success) {
        return {
            error:
                parsed.error.issues[0]?.message ??
                (await getTranslations("accountNotifications"))("errors.checkForm")
        };
    }
    const taken = await destinationWithTarget(user.id, parsed.data);
    if (taken !== null)
        return {
            error: (await getTranslations("accountNotifications"))("errors.destinationTaken", {
                name: taken.name
            })
        };
    const result = await createDestination(user.id, parsed.data);
    if (!result.error) revalidatePath("/account/notifications");
    return result;
}

export async function setDestinationEnabledAction(id: string, enabled: boolean): Promise<void> {
    const user = await requireUser();
    await setDestinationEnabled(user.id, id, enabled);
    revalidatePath("/account/notifications");
}

export async function deleteDestinationAction(id: string): Promise<void> {
    const user = await requireUser();
    await deleteDestination(user.id, id);
    revalidatePath("/account/notifications");
}

/**
 * Send a sample alert so a destination is proved before an incident needs it.
 * Throttled because the button is on the other side of somebody else's rate
 * limit: Discord and Slack both punish a webhook that is hammered, and losing
 * the endpoint would be a poor way to find out it worked.
 */
export async function testDestinationAction(id: string): Promise<{ error?: string }> {
    const user = await requireUser();
    const throttle = await rateLimit(`notify-test:${user.id}`, TEST_LIMIT, TEST_WINDOW_MS);
    if (!throttle.ok)
        return { error: (await getTranslations("accountNotifications"))("errors.tooManyTests") };
    const result = await testDestination(user.id, id);
    revalidatePath("/account/notifications");
    return result;
}

/** The lowest severity one of this account's destinations is sent. */
export async function setDestinationMinLevelAction(input: unknown): Promise<{ error?: string }> {
    const user = await requireUser();
    const parsed = z
        .object({ id: z.string().uuid(), minLevel: alertMinLevelSchema })
        .safeParse(input);
    if (!parsed.success)
        return { error: (await getTranslations("accountNotifications"))("errors.notSaved") };
    await setDestinationMinLevel(user.id, parsed.data.id, parsed.data.minLevel);
    revalidatePath("/account/notifications");
    return {};
}

/** The projects one of this account's destinations is sent alerts about. */
export async function setDestinationProjectsAction(input: unknown): Promise<{ error?: string }> {
    const user = await requireUser();
    const parsed = z
        .object({ id: z.string().uuid(), projectIds: z.array(z.string().uuid()).max(200) })
        .safeParse(input);
    if (
        !parsed.success ||
        !(await setDestinationProjects(user.id, parsed.data.id, [
            ...new Set(parsed.data.projectIds)
        ]))
    )
        return { error: (await getTranslations("accountNotifications"))("errors.notSaved") };
    revalidatePath("/account/notifications");
    return {};
}

/** The projects this account can keep a destination to, a page at a time. */
export async function alertProjectsAction(
    input: unknown
): Promise<{ items: { id: string; name: string }[]; next: string | null }> {
    const user = await requireUser();
    const { query, cursor } = z
        .object({ query: z.string().trim().max(100), cursor: z.string().uuid().nullable() })
        .parse(input);
    return alertProjects(user.id, query, cursor);
}

/** When this account's mail, webhooks and texts hold off. */
export async function saveQuietHoursAction(input: unknown): Promise<{ error?: string }> {
    const user = await requireUser();
    const parsed = quietHoursSchema.safeParse(input);
    if (!parsed.success)
        return { error: (await getTranslations("accountNotifications"))("errors.notSaved") };
    await saveQuietHours(user.id, parsed.data);
    revalidatePath("/account/notifications");
    return {};
}

const muteInputSchema = z.object({
    target: holdTargetSchema,
    /** How long for, or null to unmute. */
    duration: z.enum(NOTIFICATION_MUTE_DURATIONS).nullable()
});

/**
 * Mute one event or a whole group for a while, or unmute it. The end is worked
 * out here, on the server's clock, so a browser with the wrong time cannot set
 * a mute that never lifts. Answers with every mute and schedule as saved.
 */
export async function setNotificationMuteAction(
    input: unknown
): Promise<{ holds?: NotificationHolds; error?: string }> {
    const user = await requireUser();
    const parsed = muteInputSchema.safeParse(input);
    if (!parsed.success)
        return { error: (await getTranslations("accountNotifications"))("errors.notSaved") };
    const { target, duration } = parsed.data;
    const holds = await updateNotificationHolds(user.id, (current) =>
        applyHoldMute(current, target, duration, new Date())
    );
    return { holds };
}

const scheduleInputSchema = z.object({
    // A whole app's hold (Chat) is a mute only: nothing reads hours for it.
    target: holdTargetSchema.refine((target) => target.kind !== "app"),
    /** The hours it may ring in, or null to let it ring any time again. */
    schedule: notificationScheduleSchema.nullable()
});

/** Set or clear the hours one event or a whole group may ring in. */
export async function setNotificationScheduleAction(
    input: unknown
): Promise<{ holds?: NotificationHolds; error?: string }> {
    const user = await requireUser();
    const parsed = scheduleInputSchema.safeParse(input);
    if (!parsed.success)
        return { error: (await getTranslations("accountNotifications"))("errors.notSaved") };
    const key = holdKey(parsed.data.target);
    const schedule = parsed.data.schedule;
    const holds = await updateNotificationHolds(user.id, (current) => {
        const schedules = { ...current.schedules };
        if (schedule === null) delete schedules[key];
        else schedules[key] = schedule;
        return { ...current, schedules };
    });
    return { holds };
}

/** The instance's public push key, made on first use, for a device to subscribe with. */
export async function pushKeyAction(): Promise<{ key?: string; error?: string }> {
    await requireUser();
    try {
        return { key: (await webPush.vapidKeys()).publicKey };
    } catch (error) {
        console.error("polaris: push key unavailable:", error);
        return { error: (await getTranslations("accountNotifications"))("push.failed") };
    }
}

/** Keep this device's push subscription for the signed-in account. */
export async function subscribePushAction(input: unknown): Promise<{ error?: string }> {
    const user = await requireUser();
    const t = await getTranslations("accountNotifications");
    const parsed = webPush.pushSubscriptionSchema.safeParse(input);
    if (!parsed.success) return { error: t("push.failed") };
    const agent = (await headers()).get("user-agent") ?? "";
    await webPush.savePushSubscription(user.id, parsed.data, agent);
    return {};
}

/** Forget this device's push subscription. */
export async function unsubscribePushAction(endpoint: unknown): Promise<{ error?: string }> {
    const user = await requireUser();
    const parsed = z.string().trim().url().max(2048).safeParse(endpoint);
    if (!parsed.success) return {};
    await webPush.removePushSubscription(user.id, parsed.data);
    return {};
}
