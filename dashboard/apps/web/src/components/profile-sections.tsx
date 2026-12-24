"use client";

/**
 * The sections a profile is read in, drawn once.
 *
 * Two screens show a person: the profile in chat (`ProfileDetails` and the
 * larger view's `ProfileActivityPane`) and their own page, `/u/<username>`.
 * They used to draw these pieces each in their own way, which is how the page
 * came to show less than the card. Both draw from here now, so a section added
 * to one is a section the other has too. Each takes its heading already worded,
 * because the two screens read their words from different tables.
 */

import { cn } from "@polaris/ui";
import * as core from "@polaris/core";
import { useState, type ReactNode } from "react";
import { Gamepad2, Pickaxe } from "lucide-react";
import { GameLogo } from "@/components/game-logo";
import { RelativeTime } from "@/components/relative-time";
import { useLocale, useTranslations } from "@/components/i18n/i18n-provider";
import { usePresence } from "@/components/presence-store";
import type { RecentActivityView } from "@/lib/presence-activity/recent";
import { formatPlayed } from "@/lib/presence-activity/played";

/** The small heading over a section of a profile. */
export function ProfileSectionHeading({ children }: { children: ReactNode }) {
    return (
        <h3 className="text-[0.6875rem] font-medium uppercase tracking-[0.04em] text-foreground-subtle">
            {children}
        </h3>
    );
}

/** A date under a small heading: when they joined, when you became friends. In
 *  the reader's language. */
export function SinceRow({ label, iso, large }: { label: string; iso: string; large: boolean }) {
    const locale = useLocale();
    return (
        <div className="w-full text-start">
            <ProfileSectionHeading>{label}</ProfileSectionHeading>
            <p className={cn("mt-1 text-muted-foreground", large ? "text-sm" : "text-xs")}>
                {new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(new Date(iso))}
            </p>
        </div>
    );
}

/**
 * What they did lately, under its heading. Nothing at all when there is none.
 *
 * A game they are playing right now is already on the card of what they are
 * doing, live, so it is left out here while it is - and comes back the moment it
 * stops, without the profile being read again.
 */
export function RecentActivityList({
    personId,
    heading,
    recent
}: {
    personId: string;
    heading: string;
    recent: readonly RecentActivityView[];
}) {
    const live = usePresence(personId)?.activity ?? [];
    const shown = withoutLive(recent, live);
    if (shown.length === 0) return null;
    return (
        <section className="flex min-w-0 flex-col gap-2">
            <ProfileSectionHeading>{heading}</ProfileSectionHeading>
            <ul className="flex min-w-0 flex-col gap-2">
                {shown.map((entry) => (
                    <RecentRow key={entry.key} entry={entry} />
                ))}
            </ul>
        </section>
    );
}

/** The entries of a recent list that are not a game being played right now,
 *  matched by the game's name as the cards of what they are doing are. */
export function withoutLive(
    recent: readonly RecentActivityView[],
    live: readonly core.ActivityView[]
): readonly RecentActivityView[] {
    const playing = new Set(
        live.filter((view) => view.source !== "spotify").map((view) => view.name.toLowerCase())
    );
    if (playing.size === 0) return recent;
    return recent.filter(
        (entry) => entry.source !== "game" || !playing.has(entry.name.toLowerCase())
    );
}

/** One thing they did lately: the game's mark or the server's picture, what it
 *  was, where, and how long ago it ended. */
function RecentRow({ entry }: { entry: RecentActivityView }) {
    const game = entry.gameId ? (core.findGame(entry.gameId) ?? null) : null;
    const Icon = entry.source === "minecraft" ? Pickaxe : Gamepad2;
    // A picture that did not load - a server with no icon, one since removed -
    // falls back to the game's mark rather than a broken image.
    const [broken, setBroken] = useState(false);
    const [open, setOpen] = useState(false);
    const t = useTranslations("components");
    const locale = useLocale();
    const servers = entry.servers ?? [];
    const picture = entry.imageUrl && !broken ? entry.imageUrl : null;
    return (
        <li className="flex min-w-0 items-center gap-3 rounded-lg bg-muted/40 p-3">
            <span className="flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-md bg-muted">
                {picture ? (
                    // eslint-disable-next-line @next/next/no-img-element -- a small icon the dashboard serves itself
                    <img
                        src={picture}
                        alt=""
                        aria-hidden
                        className={cn(
                            "size-full object-cover",
                            // A server's icon is pixel art; a game's store picture is not.
                            entry.source === "minecraft" && "[image-rendering:pixelated]"
                        )}
                        onError={() => setBroken(true)}
                    />
                ) : game ? (
                    <GameLogo game={game} className="size-9" />
                ) : (
                    <Icon aria-hidden className="size-6 shrink-0 text-muted-foreground" />
                )}
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-sm font-medium" title={entry.name}>
                    {entry.name}
                </span>
                {entry.details ? (
                    <span className="truncate text-xs text-muted-foreground" title={entry.details}>
                        {entry.details}
                    </span>
                ) : null}
                <span className="flex items-center gap-1 text-xs text-muted-foreground">
                    <Gamepad2 aria-hidden className="size-3 shrink-0" />
                    <RelativeTime iso={entry.endedAt} formatStyle="narrow" />
                </span>
                {entry.playedSeconds ? (
                    <span className="truncate text-xs text-muted-foreground">
                        {t("recentPlayed", { time: formatPlayed(entry.playedSeconds, locale) })}
                    </span>
                ) : null}
                {servers.length > 0 ? (
                    <button
                        type="button"
                        aria-expanded={open}
                        onClick={() => setOpen((value) => !value)}
                        className="mt-1 w-fit text-xs text-foreground-subtle underline-offset-2 hover:underline"
                    >
                        {open ? t("recentServers.hide") : t("recentServers.seeAll")}
                    </button>
                ) : null}
                {open ? (
                    <ul className="mt-1 flex min-w-0 flex-col gap-1">
                        {servers.map((server) => (
                            <li
                                key={`${server.name}:${server.endedAt}`}
                                className="flex min-w-0 items-baseline justify-between gap-2 text-xs text-muted-foreground"
                            >
                                <span className="min-w-0 truncate" title={server.name || undefined}>
                                    {server.name || t("recentServers.local")}
                                </span>
                                <span className="shrink-0">
                                    <RelativeTime iso={server.endedAt} formatStyle="narrow" />
                                </span>
                            </li>
                        ))}
                    </ul>
                ) : null}
            </span>
        </li>
    );
}
