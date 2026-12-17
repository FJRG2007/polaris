/**
 * Which events an account wants told about, and where each one goes.
 *
 * The rules are one JSON blob on the user's row, the same way display
 * preferences are: they are read together, written together, and never queried
 * across accounts, so a table of them would buy nothing. Reads are memoized per
 * request, so a page resolving several events costs one query; the background
 * pollers call the same function outside any request, where the memo degrades to
 * a plain read - which is what they want anyway, since a poller running for days
 * must see a rule changed an hour ago.
 */

import { cache } from "react";
import { prisma } from "@polaris/db";
import {
    parseQuietHours,
    pruneHolds,
    notificationEvents,
    parseNotificationHolds,
    stringifyNotificationHolds,
    type NotificationHolds,
    type QuietHours,
    parseNotificationPreferences,
    resolveRule,
    stringifyNotificationPreferences,
    type NotificationPreferences,
    type NotificationRule
} from "@polaris/core";

/** One account's saved rules. Events it never touched are absent. */
export const getNotificationPreferences = cache(
    async (userId: string): Promise<NotificationPreferences> => {
        const row = await prisma.user.findUnique({
            where: { id: userId },
            select: { notifyPrefs: true }
        });
        return parseNotificationPreferences(row?.notifyPrefs);
    }
);

/** The rule in force for one event, defaults filled in. */
export async function ruleFor(userId: string, eventId: string): Promise<NotificationRule> {
    return resolveRule(await getNotificationPreferences(userId), eventId);
}

/** Every event with its effective rule, for the settings page. */
export async function describeNotificationRules(
    userId: string
): Promise<Array<{ event: string; rule: NotificationRule }>> {
    const preferences = await getNotificationPreferences(userId);
    return notificationEvents().map((event) => ({
        event: event.id,
        rule: resolveRule(preferences, event.id)
    }));
}

export async function saveNotificationPreferences(
    userId: string,
    preferences: NotificationPreferences
): Promise<void> {
    await prisma.user.update({
        where: { id: userId },
        data: { notifyPrefs: stringifyNotificationPreferences(preferences) }
    });
}

/**
 * Drop a destination from every rule that names it. Called when the destination
 * is deleted, so a rule can never point at a row that is gone - which would
 * otherwise read as "this event is routed somewhere" while going nowhere.
 */
export async function forgetDestination(userId: string, destinationId: string): Promise<void> {
    const preferences = await getNotificationPreferences(userId);
    let changed = false;
    const next: NotificationPreferences = {};
    for (const [event, rule] of Object.entries(preferences)) {
        const destinations = rule.destinations.filter((id) => id !== destinationId);
        if (destinations.length !== rule.destinations.length) changed = true;
        next[event] = { ...rule, destinations };
    }
    if (changed) await saveNotificationPreferences(userId, next);
}

/** The hours this account's mail, webhooks and texts hold off. */
export async function getQuietHours(userId: string): Promise<QuietHours> {
    const row = await prisma.user.findUnique({
        where: { id: userId },
        select: { notifyQuietHours: true }
    });
    return parseQuietHours(row?.notifyQuietHours);
}

export async function saveQuietHours(userId: string, quiet: QuietHours): Promise<void> {
    await prisma.user.update({
        where: { id: userId },
        data: { notifyQuietHours: JSON.stringify(quiet) }
    });
}

/** This account's mutes and schedules. Mutes that have run out are left out. */
export async function getNotificationHolds(userId: string): Promise<NotificationHolds> {
    return pruneHolds(parseNotificationHolds(await storedHolds(userId)), new Date());
}

async function storedHolds(userId: string): Promise<string | null> {
    const row = await prisma.user.findUnique({
        where: { id: userId },
        select: { notifyHolds: true }
    });
    return row?.notifyHolds ?? null;
}

/** Change this account's mutes and schedules, dropping any that ran out. */
export async function updateNotificationHolds(
    userId: string,
    change: (holds: NotificationHolds) => NotificationHolds
): Promise<NotificationHolds> {
    const stored = await storedHolds(userId);
    const next = pruneHolds(
        change(pruneHolds(parseNotificationHolds(stored), new Date())),
        new Date()
    );
    await prisma.user.update({
        where: { id: userId },
        data: { notifyHolds: stringifyNotificationHolds(next, stored) }
    });
    return next;
}
