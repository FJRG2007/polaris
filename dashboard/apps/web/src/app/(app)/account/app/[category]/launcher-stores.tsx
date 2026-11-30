"use client";

/**
 * What the desktop launcher found in each game store the last time it looked:
 * where it looked, how many games it listed, and how many entries it left out
 * and why. Read-only and made of paths and counts, so somebody missing a game
 * can show it as it is.
 */

import type * as core from "@polaris/core/app-settings";
import { Card, CardBody, cn, settingType } from "@polaris/ui";
import { useDisplayFormat } from "@/components/display-format";
import { useTranslations } from "@/components/i18n/i18n-provider";

const STORES = ["steam", "epic", "gog", "ubisoft"] as const;
const REASONS = ["unreadable", "badId", "notInstalled", "uninstalling", "missingFolder", "tool", "soundtrack", "addon", "notGame", "noLaunch", "limit"] as const;

const known = <T extends string>(list: readonly T[], value: string): value is T => (list as readonly string[]).includes(value);

export function LauncherStores({ snapshot }: { snapshot: core.AppSettingsSnapshot }) {
    const t = useTranslations("appSettings");
    const format = useDisplayFormat();
    if (!snapshot.features.includes("launcherStores")) return null;
    const read = snapshot.launcherStores;
    return (
        <Card>
            <CardBody className="flex flex-col gap-4">
                <div className="flex min-w-0 flex-col gap-0.5">
                    <span className={settingType.body}>{t("stores.title")}</span>
                    <span className={settingType.hint}>
                        {read ? t("stores.hint", { time: format.dateTime(read.at) }) : t("stores.notRead")}
                    </span>
                </div>
                {read?.stores.map((store) => (
                    <div key={store.store} className="flex min-w-0 flex-col gap-2 border-t border-border pt-3">
                        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                            <span className={cn(settingType.title, "min-w-0 truncate")}>
                                {known(STORES, store.store) ? t(`stores.names.${store.store}`) : store.store}
                            </span>
                            <span className={cn(settingType.small, "shrink-0 text-foreground-subtle")}>{t("stores.found", { count: store.found })}</span>
                        </div>
                        <ul className="flex min-w-0 flex-col gap-1">
                            {store.places.length === 0 && <li className={cn(settingType.small, "text-foreground-subtle")}>{t("stores.nowhere")}</li>}
                            {store.places.map((place) => (
                                <li key={place.path} className="flex min-w-0 items-center gap-2">
                                    <span
                                        className={cn(
                                            settingType.small,
                                            "shrink-0 rounded px-1.5 py-0.5",
                                            place.found ? "bg-success-soft text-success" : "bg-muted text-foreground-subtle"
                                        )}
                                    >
                                        {place.found ? t("stores.there") : t("stores.missing")}
                                    </span>
                                    <span className={cn(settingType.small, "min-w-0 select-all truncate font-mono text-foreground")} title={place.path}>
                                        {place.path}
                                    </span>
                                </li>
                            ))}
                        </ul>
                        {store.skipped.length > 0 && (
                            <div className="flex min-w-0 flex-col gap-0.5">
                                <span className={cn(settingType.small, "text-foreground-subtle")}>{t("stores.skipped")}</span>
                                <ul className="flex min-w-0 flex-col gap-0.5">
                                    {store.skipped.map((skip) => (
                                        <li key={skip.reason} className={cn(settingType.small, "break-words text-foreground")}>
                                            {known(REASONS, skip.reason)
                                                ? t(`stores.reasons.${skip.reason}`, { count: skip.count })
                                                : t("stores.reasons.other", { count: skip.count, reason: skip.reason })}
                                        </li>
                                    ))}
                                </ul>
                            </div>
                        )}
                    </div>
                ))}
            </CardBody>
        </Card>
    );
}
