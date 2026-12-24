/**
 * The ways of delivery installed apps add to Account > Notifications
 * (`notificationChannels` in the manifest): read for the page, and saved when a
 * toggle is pressed. The app says what the channel is, in its own words; this
 * file is the only place that knows where it is kept.
 *
 * Kept in `Setting` rows of their own scope, one per account, so an app needs no
 * table and an account deletion takes them with it. A choice an account already
 * held before apps could declare one names a `binding` and stays in that account
 * field, where the rest of the host reads it (`NOTIFICATION_CHANNEL_BINDINGS`).
 */

import { prisma } from "@polaris/db";
import {
    appsWithNotificationChannels,
    declaredNotificationChannels,
    wordNotificationChannel,
    type DeclaredNotificationChannel,
    type NotificationChannelWords
} from "@/lib/apps/app-notification-channels";
import { aliasedAppId } from "@/lib/app-aliases";
import { forgetSettingReads, getSettings } from "@/lib/setting-store";
import { messageRowsOf, storedMessageRows, type MessageRow } from "@/lib/chat/in-game-choice";
import { notificationSettingInUse, notificationSettingReady } from "@/lib/app-extensions/registry";

/** The `Setting.scope` every unbound channel is stored under. */
export const APP_NOTIFICATION_SETTING_SCOPE = "app-notification-setting";

/**
 * The account fields a declared channel may live in, by the name a manifest
 * gives it. A closed list owned by the host: a manifest picks one of these, it
 * never names a column.
 */
export const NOTIFICATION_CHANNEL_BINDINGS = {
    // Which Chat messages are shown inside the game somebody is playing on.
    inGameMessages: { field: "inGameMessages", read: messageRowsOf, write: storedMessageRows }
} as const;

type BindingName = keyof typeof NOTIFICATION_CHANNEL_BINDINGS;

function bindingOf(
    channel: DeclaredNotificationChannel
): (typeof NOTIFICATION_CHANNEL_BINDINGS)[BindingName] | null {
    return channel.binding && Object.hasOwn(NOTIFICATION_CHANNEL_BINDINGS, channel.binding)
        ? NOTIFICATION_CHANNEL_BINDINGS[channel.binding as BindingName]
        : null;
}

/** The key one account's unbound channel is kept under. */
export function notificationChannelKey(appId: string, channelId: string, userId: string): string {
    return `${APP_NOTIFICATION_SETTING_SCOPE}:${appId}:${channelId}:${userId}`;
}

/** A channel on the page: the rows this account has it on for, and whether it can be switched. */
export interface AppNotificationChannel extends NotificationChannelWords {
    readonly appId: string;
    readonly on: readonly MessageRow[];
    readonly ready: boolean;
}

/**
 * Whether a channel is offered to this account, and whether it can be switched
 * yet. Offered to whoever can open the app (`reachable` holds switcher ids), and
 * to whoever it already acts on without that: they need a way to turn it off.
 */
async function offerOf(
    userId: string,
    reachable: ReadonlySet<string>,
    appId: string,
    channelId: string
): Promise<{ offered: boolean; ready: boolean }> {
    if (reachable.has(aliasedAppId(appId)))
        return { offered: true, ready: await notificationSettingReady(appId, channelId, userId) };
    const inUse = await notificationSettingInUse(appId, channelId, userId);
    return { offered: inUse, ready: inUse };
}

/** The channels this account is offered, in the reader's language. */
export async function appNotificationChannelsFor(
    userId: string,
    reachable: ReadonlySet<string>,
    locale: string
): Promise<AppNotificationChannel[]> {
    const offers = await Promise.all(
        appsWithNotificationChannels().flatMap((appId) =>
            declaredNotificationChannels(appId).map(async (channel) => ({
                appId,
                channel,
                ...(await offerOf(userId, reachable, appId, channel.id))
            }))
        )
    );
    const declared = offers.filter((one) => one.offered);
    if (declared.length === 0) return [];
    const needsAccount = declared.some(({ channel }) => bindingOf(channel) !== null);
    const [account, rows] = await Promise.all([
        needsAccount
            ? prisma.user.findUnique({ where: { id: userId }, select: { inGameMessages: true } })
            : null,
        getSettings(
            declared
                .filter(({ channel }) => bindingOf(channel) === null)
                .map(({ appId, channel }) => notificationChannelKey(appId, channel.id, userId))
        )
    ]);
    return declared.map(({ appId, channel, ready }) => {
        const binding = bindingOf(channel);
        const stored = binding
            ? null
            : (rows.get(notificationChannelKey(appId, channel.id, userId)) ?? null);
        const on = binding
            ? binding.read(account?.[binding.field] ?? null)
            : (stored?.split(",") ?? channel.default);
        return {
            ...wordNotificationChannel(channel, locale),
            appId,
            on: channel.rows.filter((row) => on.includes(row)),
            ready
        };
    });
}

export type SaveRefusal = "unknown" | "invalid" | "unavailable";

/**
 * Save the rows one channel is on for, for an account it is offered to. Refused
 * when the app declares no such channel, a row is not one of its own, or its
 * bundle says it cannot be switched yet.
 */
export async function saveAppNotificationChannel(
    userId: string,
    reachable: ReadonlySet<string>,
    appId: string,
    channelId: string,
    on: readonly MessageRow[]
): Promise<{ ok: true } | { ok: false; refusal: SaveRefusal }> {
    const channel = declaredNotificationChannels(appId).find((one) => one.id === channelId);
    if (!channel) return { ok: false, refusal: "unknown" };
    const { offered, ready } = await offerOf(userId, reachable, appId, channelId);
    if (!offered) return { ok: false, refusal: "unknown" };
    if (on.some((row) => !channel.rows.includes(row))) return { ok: false, refusal: "invalid" };
    if (!ready) return { ok: false, refusal: "unavailable" };
    const binding = bindingOf(channel);
    if (binding) {
        await prisma.user.update({
            where: { id: userId },
            data: { [binding.field]: binding.write(on) }
        });
        return { ok: true };
    }
    const key = notificationChannelKey(appId, channelId, userId);
    const value = on.join(",");
    await prisma.setting.upsert({
        where: { key },
        create: { key, value, scope: APP_NOTIFICATION_SETTING_SCOPE, userId },
        update: { value }
    });
    forgetSettingReads();
    return { ok: true };
}

/** Forget every declared choice an account holds: part of deleting the account. */
export async function forgetAppNotificationSettings(userId: string): Promise<void> {
    await prisma.setting.deleteMany({ where: { scope: APP_NOTIFICATION_SETTING_SCOPE, userId } });
}
