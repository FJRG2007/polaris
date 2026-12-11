"use client";

/**
 * What somebody is doing, drawn beside their presence.
 *
 * Two sizes. The card is Discord's: a small heading saying what kind of thing it
 * is, the art on the left, three lines of what it is, and how long it has been
 * going - a bar for a track, which has an end, and a count for a game, which does
 * not. The line is what a row has room for: an icon and "Playing Hollow Knight".
 *
 * Both read the presence store, which already asked about everybody on screen
 * for their dot, so drawing one costs no request. What arrives there has been
 * through the person's privacy settings on the server; nothing here decides who
 * may see what.
 *
 * Elapsed time is counted on this screen's clock from the start the server
 * gave, so a card keeps counting without asking again. It only ticks while a
 * card is mounted, and once a second only on a card that shows seconds.
 */

import Link from "next/link";
import { Button, cn, ProgressBar } from "@polaris/ui";
import * as core from "@polaris/core";
import { useState, type ComponentType, type ReactNode } from "react";
import { useNow } from "@/components/presence";
import { lastSeenLine } from "@/components/last-seen";
import type { NamespaceTranslator } from "@/lib/i18n/types";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useSessionScope } from "@/components/session-scope";
import { ListenAlongButton } from "@/components/listen-along-button";
import { AppWindow, Gamepad2, Pickaxe } from "lucide-react";
import { SpotifyMark } from "@/components/brand-icons";
import { GameLogo } from "@/components/game-logo";
import { usePresence, type PresenceOf } from "@/components/presence-store";
import { isLastfmKey, isSearchOnlyKey, spotifySearchUrl } from "@/lib/connections/spotify-search";

/** The icon a source is drawn with where there is no art. */
const SOURCE_ICONS: Record<
    core.ActivitySource,
    ComponentType<{ className?: string; "aria-hidden"?: boolean }>
> = {
    spotify: SpotifyMark,
    game: Gamepad2,
    minecraft: Pickaxe
};

/** The glyph for an activity: software from a game library is not a gamepad. */
function iconOf(activity: Pick<core.ActivityView, "source" | "kind">) {
    return activity.kind === "app" ? AppWindow : SOURCE_ICONS[activity.source];
}

/** The game's own mark, when the activity names a game in the catalog. */
function gameOf(activity: Pick<core.ActivityView, "gameId">): core.GameDefinition | null {
    return activity.gameId ? (core.findGame(activity.gameId) ?? null) : null;
}

/**
 * The small mark in front of a one-line activity: the game's picture this server
 * keeps for it, the catalog game's own mark, or the source's glyph - never an
 * empty gap, and never a broken image when a picture fails to load.
 */
export function ActivityMark({
    activity,
    className
}: {
    activity: Pick<core.ActivityView, "source" | "gameId" | "imageUrl" | "kind">;
    className?: string;
}) {
    const [broken, setBroken] = useState(false);
    const Icon = iconOf(activity);
    const game = gameOf(activity);
    // A row draws the game, not a track's album cover or a server's icon.
    const picture = activity.source === "game" && activity.imageUrl && !broken ? activity.imageUrl : null;
    if (picture)
        return (
            // Served by this server at a fixed 128px: nothing to optimize.
            // eslint-disable-next-line @next/next/no-img-element
            <img
                src={picture}
                alt=""
                aria-hidden
                loading="lazy"
                className={cn("size-3.5 shrink-0 rounded-[3px] object-cover", className)}
                onError={() => setBroken(true)}
            />
        );
    if (game) return <GameLogo game={game} className={cn("size-3", className)} />;
    return <Icon className={cn("size-3 shrink-0", className)} aria-hidden />;
}

/** The activity a row's line is about, when the line is one (`presenceLine`):
 *  nothing when they said something themselves, so the mark never sits in
 *  front of a status somebody typed. */
export function presenceActivity(
    where: PresenceOf | null | undefined
): core.ActivityView | null {
    if (where?.note?.trim()) return null;
    return where?.activity?.[0] ?? null;
}

/** "Playing Minecraft", "Using Wallpaper Engine", "Listening to <track>", in
 *  the reader's language. */
export function activityLine(
    activity: Pick<core.ActivityView, "source" | "name" | "kind">,
    t: NamespaceTranslator<"components">
): string {
    if (activity.source === "spotify") return t("activity.short.listening", { name: activity.name });
    if (activity.kind === "app") return t("activity.short.using", { name: activity.name });
    return t("activity.short.playing", { name: activity.name });
}

/** The small heading over a card. */
function heading(activity: core.ActivityView, t: NamespaceTranslator<"components">): string {
    // A song read from Last.fm may have been played anywhere that scrobbles.
    if (activity.source === "spotify" && isLastfmKey(activity.key))
        return t("activity.heading.music");
    if (activity.source === "spotify") return t("activity.heading.spotify");
    if (activity.source === "minecraft") return t("activity.heading.minecraft");
    if (activity.kind === "app") return t("activity.heading.using");
    return t("activity.heading.playing");
}

/**
 * The line a row shows under a name: what they said, if they said anything, and
 * otherwise what they are doing. A status is a sentence somebody chose to put
 * there, so it wins over a fact a machine observed.
 */
export function presenceLine(
    where: PresenceOf | null | undefined,
    t: NamespaceTranslator<"components">,
    format?: core.DisplayFormat
): string {
    const said = where?.note?.trim();
    if (said) return said;
    const first = where?.activity?.[0];
    if (first) return activityLine(first, t);
    // Offline: when they were last here, if they and the reader allow it.
    return format ? lastSeenLine(where, t, format) : "";
}

/** What one person is doing, as one short line with its icon. Nothing when
 *  they are doing nothing that this reader may be told. */
export function ActivityLine({
    personId,
    className
}: {
    personId: string | null | undefined;
    className?: string;
}) {
    const t = useTranslations("components");
    const first = usePresence(personId)?.activity?.[0];
    if (!first) return null;
    const line = activityLine(first, t);
    return (
        <span
            className={cn(
                "flex min-w-0 items-center gap-1 text-xs text-muted-foreground",
                className
            )}
            title={line}
        >
            <ActivityMark activity={first} />
            <span className="min-w-0 truncate">{line}</span>
        </span>
    );
}

/**
 * Every activity one person has, as cards. Nothing at all when there are none,
 * so a profile never grows an empty box.
 *
 * A track somebody else is playing gets "Listen along" under it, here rather than
 * at each screen, so no screen that shows a song can forget it. `actions` draws
 * anything else a caller wants under a card.
 */
export function ActivityCards({
    personId,
    className,
    actions
}: {
    personId: string | null | undefined;
    className?: string;
    actions?: (activity: core.ActivityView) => ReactNode;
}) {
    const activity = usePresence(personId)?.activity ?? [];
    const viewer = useSessionScope();
    if (activity.length === 0) return null;
    return (
        <div className={cn("flex w-full flex-col gap-2", className)}>
            {activity.map((one) => (
                <ActivityCard
                    key={`${one.source}:${one.key}`}
                    activity={one}
                    actions={
                        one.source === "spotify" && personId && personId !== viewer ? (
                            isSearchOnlyKey(one.key) ? (
                                <OpenInSpotify activity={one} />
                            ) : (
                                <ListenAlongButton hostId={personId} />
                            )
                        ) : one.joinUrl && personId !== viewer ? (
                            <JoinGameButton href={one.joinUrl} />
                        ) : (
                            actions?.(one)
                        )
                    }
                />
            ))}
        </div>
    );
}

/** A friend's "Join game", the launcher's: straight into their game, with no
 *  call. Only drawn when the server said this reader may join it. */
function JoinGameButton({ href }: { href: string }) {
    const t = useTranslations("components");
    return (
        <Button asChild size="sm">
            <Link href={href}>
                <Gamepad2 className="size-3.5" aria-hidden />
                {t("activity.joinGame")}
            </Link>
        </Button>
    );
}

/**
 * Listen along for a song Last.fm reported: Last.fm names the song but not the
 * Spotify track, so this is a Spotify search for it, and it starts from the
 * beginning rather than where they are - which the line beside it says.
 */
function OpenInSpotify({ activity }: { activity: core.ActivityView }) {
    const t = useTranslations("components");
    return (
        <span className="flex min-w-0 flex-wrap items-center gap-2">
            <Button asChild size="sm" variant="secondary">
                <a
                    href={spotifySearchUrl(activity.name, activity.details)}
                    target="_blank"
                    rel="noopener noreferrer"
                >
                    <SpotifyMark className="size-3.5" aria-hidden />
                    {t("activity.openInSpotify")}
                </a>
            </Button>
            <span className="text-xs text-muted-foreground">{t("activity.fromStart")}</span>
        </span>
    );
}

export function ActivityCard({
    activity,
    actions
}: {
    activity: core.ActivityView;
    actions?: ReactNode;
}) {
    const t = useTranslations("components");
    const Icon = iconOf(activity);
    const game = gameOf(activity);
    // A picture that did not load - a server with no icon, a stopped one - is
    // replaced by the game's mark rather than left as a broken image.
    // Remembered per address, so the next song's cover is tried afresh, and a
    // skeleton stands in until the one being fetched has arrived.
    const [broken, setBroken] = useState<string | null>(null);
    const [loaded, setLoaded] = useState<string | null>(null);
    const picture = activity.imageUrl && activity.imageUrl !== broken ? activity.imageUrl : null;
    return (
        <section
            aria-label={activityLine(activity, t)}
            className="w-full rounded-md bg-muted/40 px-3 py-2.5 text-start"
        >
            <p className="text-[0.6875rem] font-medium uppercase tracking-[0.04em] text-foreground-subtle">
                {heading(activity, t)}
            </p>
            <div className="mt-2 flex items-center gap-3">
                <span className="relative size-14 shrink-0">
                    <span
                        className={cn(
                            "flex size-full items-center justify-center overflow-hidden rounded-md bg-muted",
                            picture && loaded !== picture && "animate-pulse"
                        )}
                    >
                        {picture ? (
                            // A picture from the music service's CDN, the
                            // server's own icon, or the game's store art this
                            // server keeps: no second copy to optimize.
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                                src={picture}
                                alt=""
                                className={cn(
                                    "size-full object-cover",
                                    loaded !== picture && "opacity-0",
                                    // A server's 64px icon is pixel art; box art is not.
                                    activity.source === "minecraft" && "[image-rendering:pixelated]"
                                )}
                                referrerPolicy="no-referrer"
                                // A cached image can finish before React listens.
                                ref={(el) => {
                                    if (el?.complete && el.naturalWidth > 0) setLoaded(picture);
                                }}
                                onLoad={() => setLoaded(picture)}
                                onError={() => setBroken(picture)}
                            />
                        ) : game ? (
                            <GameLogo game={game} className="size-10" />
                        ) : (
                            <Icon className="size-6 text-muted-foreground" aria-hidden />
                        )}
                    </span>
                    {/* The game, small in the corner, when the big picture is
                        the server's own rather than the game's. */}
                    {picture && game ? (
                        <span className="absolute -bottom-1 -end-1 flex size-6 items-center justify-center rounded-md bg-card p-0.5 shadow-sm ring-1 ring-border">
                            <GameLogo game={game} className="size-full" />
                        </span>
                    ) : null}
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-0.5 text-xs">
                    {activity.linkUrl ? (
                        <a
                            href={activity.linkUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="truncate font-semibold text-foreground hover:underline"
                            title={activity.name}
                        >
                            {activity.name}
                        </a>
                    ) : (
                        <span
                            className="truncate font-semibold text-foreground"
                            title={activity.name}
                        >
                            {activity.name}
                        </span>
                    )}
                    {activity.details ? (
                        <span className="truncate text-muted-foreground" title={activity.details}>
                            {activity.source === "spotify"
                                ? t("activity.by", { artist: activity.details })
                                : activity.details}
                        </span>
                    ) : null}
                    {activity.state ? (
                        <span className="truncate text-muted-foreground" title={activity.state}>
                            {activity.source === "spotify"
                                ? t("activity.on", { album: activity.state })
                                : activity.state}
                        </span>
                    ) : null}
                    {activity.endsAt ? null : activity.idle ? (
                        <span className="text-muted-foreground">{t("activity.idle")}</span>
                    ) : (
                        <Elapsed startedAt={activity.startedAt} />
                    )}
                </span>
            </div>
            {activity.endsAt ? <TrackBar activity={activity} /> : null}
            {actions ? <div className="mt-2 flex flex-wrap gap-2">{actions}</div> : null}
        </section>
    );
}

/** How long a game has been going, counted here. Once a second, because it
 *  shows seconds; a card is only ever a few of these on a screen. */
function Elapsed({ startedAt }: { startedAt: string }) {
    const t = useTranslations("components");
    const now = useNow(1_000);
    const start = Date.parse(startedAt);
    if (!Number.isFinite(start)) return null;
    return (
        <span className="tabular-nums text-muted-foreground">
            {t("activity.elapsed", { time: core.formatElapsed(now - start) })}
        </span>
    );
}

/** A track's position, as a bar with the two times under it. */
function TrackBar({ activity }: { activity: core.ActivityView }) {
    const t = useTranslations("components");
    const now = useNow(1_000);
    const progress = core.trackProgress(activity, now);
    if (!progress) return null;
    const share = progress.totalMs > 0 ? (progress.elapsedMs / progress.totalMs) * 100 : 0;
    return (
        <div className="mt-2">
            <ProgressBar
                className="h-1 bg-border"
                aria-label={t("activity.trackPosition")}
                aria-valuemin={0}
                aria-valuemax={Math.round(progress.totalMs / 1000)}
                aria-valuenow={Math.round(progress.elapsedMs / 1000)}
                value={share}
                tone="foreground"
                animated={false}
            />
            <div className="mt-1 flex justify-between text-[0.6875rem] tabular-nums text-muted-foreground">
                <span>{core.formatElapsed(progress.elapsedMs)}</span>
                <span>{core.formatElapsed(progress.totalMs)}</span>
            </div>
        </div>
    );
}
