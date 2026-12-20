/**
 * The choices installed apps declare for their card in Account > Notifications
 * (`notificationSettings` in the manifest): read for the page, and saved when
 * one is changed. The app says what the choice is, in its own words; this file
 * is the only place that knows where it is kept.
 *
 * Kept in `Setting` rows of their own scope, one per account, so an app needs no
 * table and an account deletion takes them with it. A choice an account already
 * held before apps could declare one names a `binding` and stays in that account
 * field, where the rest of the host reads it (`NOTIFICATION_SETTING_BINDINGS`).
 */

import { prisma } from "@polaris/db";
import {
    appsWithNotificationSettings,
    declaredNotificationSettings,
    notificationSettingsAppName,
    wordNotificationSetting,
    type DeclaredNotificationSetting,
    type NotificationSettingWords
} from "@/lib/apps/app-notification-settings";
import { aliasedAppId } from "@/lib/app-aliases";
import { notificationSettingInUse, notificationSettingReady } from "@/lib/app-extensions/registry";
import { IN_GAME_CHOICES } from "@/lib/chat/in-game-choice";
import { forgetSettingReads, getSettings } from "@/lib/setting-store";

/** The `Setting.scope` every declared choice is stored under. */
export const APP_NOTIFICATION_SETTING_SCOPE = "app-notification-setting";

/**
 * The account fields a declared choice may live in, by the name a manifest gives
 * it. A closed list owned by the host: a manifest picks one of these, it never
 * names a column, and only the values listed are ever written to it.
 */
export const NOTIFICATION_SETTING_BINDINGS = {
    // Which Chat messages are shown inside the game somebody is playing on.
    inGameMessages: { field: "inGameMessages", allowed: IN_GAME_CHOICES as readonly string[] }
} as const;

type BindingName = keyof typeof NOTIFICATION_SETTING_BINDINGS;

function bindingOf(
    setting: DeclaredNotificationSetting
): (typeof NOTIFICATION_SETTING_BINDINGS)[BindingName] | null {
    return setting.binding && Object.hasOwn(NOTIFICATION_SETTING_BINDINGS, setting.binding)
        ? NOTIFICATION_SETTING_BINDINGS[setting.binding as BindingName]
        : null;
}

/** The key one account's choice is kept under. */
export function notificationSettingKey(appId: string, settingId: string, userId: string): string {
    return `${APP_NOTIFICATION_SETTING_SCOPE}:${appId}:${settingId}:${userId}`;
}

/** An app's card on the page: its name and each choice, with the value this account holds. */
export interface AppNotificationSettingsCard {
    readonly appId: string;
    readonly appName: string;
    readonly settings: readonly (NotificationSettingWords & {
        readonly value: string;
        readonly ready: boolean;
    })[];
}

/** `stored` when it is one of the options, else the declared default. */
function chosen(setting: DeclaredNotificationSetting, stored: string | null | undefined): string {
    return setting.options.some((option) => option.value === stored)
        ? (stored as string)
        : setting.default;
}

/**
 * Whether a choice is offered to this account, and whether it can be made yet.
 * Offered to whoever can open the app (`reachable` holds switcher ids), and to
 * whoever it already acts on without that: they need a way to turn it off.
 */
async function offerOf(
    userId: string,
    reachable: ReadonlySet<string>,
    appId: string,
    settingId: string
): Promise<{ offered: boolean; ready: boolean }> {
    if (reachable.has(aliasedAppId(appId)))
        return { offered: true, ready: await notificationSettingReady(appId, settingId, userId) };
    const inUse = await notificationSettingInUse(appId, settingId, userId);
    return { offered: inUse, ready: inUse };
}

/**
 * The cards of the apps that declare choices this account is offered, in the
 * reader's language. An app with none has no card; one whose bundle cannot say
 * whether a choice is available yet shows it as not yet available.
 */
export async function appNotificationSettingsFor(
    userId: string,
    reachable: ReadonlySet<string>,
    locale: string
): Promise<AppNotificationSettingsCard[]> {
    const offers = await Promise.all(
        appsWithNotificationSettings().flatMap((appId) =>
            declaredNotificationSettings(appId).map(async (setting) => ({
                appId,
                setting,
                ...(await offerOf(userId, reachable, appId, setting.id))
            }))
        )
    );
    const declared = offers.filter((one) => one.offered);
    if (declared.length === 0) return [];
    const needsAccount = declared.some(({ setting }) => bindingOf(setting) !== null);
    const [account, rows] = await Promise.all([
        needsAccount
            ? prisma.user.findUnique({ where: { id: userId }, select: { inGameMessages: true } })
            : null,
        getSettings(
            declared
                .filter(({ setting }) => bindingOf(setting) === null)
                .map(({ appId, setting }) => notificationSettingKey(appId, setting.id, userId))
        )
    ]);
    return [...new Set(declared.map((one) => one.appId))].map((appId) => ({
        appId,
        appName: notificationSettingsAppName(appId, locale) ?? appId,
        settings: declared
            .filter((one) => one.appId === appId)
            .map(({ setting, ready }) => {
                const binding = bindingOf(setting);
                const stored = binding
                    ? (account?.[binding.field] ?? null)
                    : (rows.get(notificationSettingKey(appId, setting.id, userId)) ?? null);
                return {
                    ...wordNotificationSetting(setting, locale),
                    value: chosen(setting, stored),
                    ready
                };
            })
    }));
}

export type SaveRefusal = "unknown" | "invalid" | "unavailable";

/**
 * Save one choice for an account it is offered to. Refused when the app
 * declares no such choice, the value is not one of its options, or its bundle
 * says the choice cannot be made yet.
 */
export async function saveAppNotificationSetting(
    userId: string,
    reachable: ReadonlySet<string>,
    appId: string,
    settingId: string,
    value: string
): Promise<{ ok: true } | { ok: false; refusal: SaveRefusal }> {
    const setting = declaredNotificationSettings(appId).find((one) => one.id === settingId);
    if (!setting) return { ok: false, refusal: "unknown" };
    const { offered, ready } = await offerOf(userId, reachable, appId, settingId);
    if (!offered) return { ok: false, refusal: "unknown" };
    if (!setting.options.some((option) => option.value === value))
        return { ok: false, refusal: "invalid" };
    if (!ready) return { ok: false, refusal: "unavailable" };
    const binding = bindingOf(setting);
    if (binding) {
        // The host only ever writes a value its own list allows, whatever the app declared.
        if (!binding.allowed.includes(value)) return { ok: false, refusal: "invalid" };
        await prisma.user.update({ where: { id: userId }, data: { [binding.field]: value } });
        return { ok: true };
    }
    const key = notificationSettingKey(appId, settingId, userId);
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
