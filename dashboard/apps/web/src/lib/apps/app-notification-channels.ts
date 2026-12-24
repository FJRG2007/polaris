/**
 * The ways of delivery an installed app adds to Account > Notifications
 * (`notificationChannels` in its manifest), kept in every language so a reader
 * gets theirs. Registered with the rest of an app's manifest
 * (`registerRuntimeApps`) and dropped with it when the app is withdrawn.
 *
 * Plain data and no server import, like the other registries fed from a manifest.
 */

import type { MessageRow } from "@/lib/chat/in-game-choice";
import { entryText, type RuntimeAppEntry } from "./runtime-catalog-schema";

export type DeclaredNotificationChannel = RuntimeAppEntry["notificationChannels"][number];

/** One declared channel, worded for a reader. */
export interface NotificationChannelWords {
    readonly id: string;
    readonly label: string;
    readonly description: string;
    readonly rows: readonly MessageRow[];
    readonly unavailable?: { message: string; action?: { label: string; path: string } };
}

const registered = new Map<string, readonly DeclaredNotificationChannel[]>();

/** Replace the channels of the apps listed; an app not listed loses its own. */
export function replaceAppNotificationChannels(
    apps: readonly { id: string; channels: readonly DeclaredNotificationChannel[] }[]
): void {
    registered.clear();
    for (const app of apps) if (app.channels.length > 0) registered.set(app.id, app.channels);
}

/** The ids of the apps that declare any, in the order they registered. */
export function appsWithNotificationChannels(): string[] {
    return [...registered.keys()];
}

/** What an app declared, as the host validates a change against. Empty for an app with none. */
export function declaredNotificationChannels(
    appId: string
): readonly DeclaredNotificationChannel[] {
    return registered.get(appId) ?? [];
}

/** The declaration worded in `locale`. */
export function wordNotificationChannel(
    channel: DeclaredNotificationChannel,
    locale: string
): NotificationChannelWords {
    return {
        id: channel.id,
        label: entryText(channel.label, locale),
        description: entryText(channel.description, locale),
        rows: channel.rows,
        ...(channel.unavailable
            ? {
                  unavailable: {
                      message: entryText(channel.unavailable.message, locale),
                      ...(channel.unavailable.action
                          ? {
                                action: {
                                    label: entryText(channel.unavailable.action.label, locale),
                                    path: channel.unavailable.action.path
                                }
                            }
                          : {})
                  }
              }
            : {})
    };
}
