/**
 * The choices an installed app declares for its card in Account > Notifications
 * (`notificationSettings` in its manifest), kept in every language so a reader
 * gets theirs. Registered with the rest of an app's manifest
 * (`registerRuntimeApps`) and dropped with it when the app is withdrawn.
 *
 * Plain data and no server import, like the other registries fed from a manifest.
 */

import { entryText, type RuntimeAppEntry } from "./runtime-catalog-schema";

export type DeclaredNotificationSetting = RuntimeAppEntry["notificationSettings"][number];

/** One declared choice, worded for a reader. */
export interface NotificationSettingWords {
    readonly id: string;
    readonly label: string;
    readonly description: string;
    readonly options: readonly { value: string; label: string; hint?: string }[];
    readonly default: string;
    readonly unavailable?: { message: string; action?: { label: string; path: string } };
}

interface Registered {
    readonly appName: Readonly<Record<string, string>>;
    readonly settings: readonly DeclaredNotificationSetting[];
}

const registered = new Map<string, Registered>();

/** Replace the settings of the apps listed; an app not listed loses its own. */
export function replaceAppNotificationSettings(
    apps: readonly {
        id: string;
        name: Readonly<Record<string, string>>;
        settings: readonly DeclaredNotificationSetting[];
    }[]
): void {
    registered.clear();
    for (const app of apps) {
        if (app.settings.length > 0)
            registered.set(app.id, { appName: app.name, settings: app.settings });
    }
}

/** The ids of the apps that declare any, in the order they registered. */
export function appsWithNotificationSettings(): string[] {
    return [...registered.keys()];
}

/** What an app declared, as the host validates a value against. Empty for an app with none. */
export function declaredNotificationSettings(
    appId: string
): readonly DeclaredNotificationSetting[] {
    return registered.get(appId)?.settings ?? [];
}

/** The app's name in `locale`, or null for one that declares none. */
export function notificationSettingsAppName(appId: string, locale: string): string | null {
    const name = registered.get(appId)?.appName;
    return name ? entryText(name, locale) : null;
}

/** The declaration worded in `locale`. */
export function wordNotificationSetting(
    setting: DeclaredNotificationSetting,
    locale: string
): NotificationSettingWords {
    return {
        id: setting.id,
        label: entryText(setting.label, locale),
        description: entryText(setting.description, locale),
        options: setting.options.map((option) => ({
            value: option.value,
            label: entryText(option.label, locale),
            ...(option.hint ? { hint: entryText(option.hint, locale) } : {})
        })),
        default: setting.default,
        ...(setting.unavailable
            ? {
                  unavailable: {
                      message: entryText(setting.unavailable.message, locale),
                      ...(setting.unavailable.action
                          ? {
                                action: {
                                    label: entryText(setting.unavailable.action.label, locale),
                                    path: setting.unavailable.action.path
                                }
                            }
                          : {})
                  }
              }
            : {})
    };
}
