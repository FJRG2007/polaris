"use client";

/** The slides of one year: each is built only when there is something to put on it. */

import * as core from "@polaris/core";
import { useHoldSlide, useStorySound, type Slide } from "./story-player";
import type { CardContent } from "./share-card";
import { chatAvatarUrl } from "@/lib/avatar-url";
import { CountUp, Emblem, Ranked, Totals, type RankedRow, type Total } from "./visuals";
import { Bot, CalendarDays, Gamepad2, Globe, MessagesSquare, Phone, Rocket, ShieldCheck, Users } from "lucide-react";
import type { Recap } from "@/lib/recap/service";
import { ARCHETYPE_COLORS, Mascot } from "./mascot";
import type { NamespaceTranslator } from "@/lib/i18n/types";
import { useEffect, useRef, useState, type ReactNode } from "react";

export interface SlideContext {
    readonly t: NamespaceTranslator<"year">;
    readonly locale: string;
    /** Null while nobody's own numbers are shown (ineligible). */
    readonly recap: Recap | null;
    readonly instance: core.RecapInstanceStats | null;
    readonly year: number;
    readonly worn: boolean;
    readonly onOptOut: () => void;
    readonly onWear: () => void;
    readonly onShare: (card: CardContent) => void;
    readonly onReplay: () => void;
}

const DARK = "#120f24";
const PALETTE: readonly (readonly [string, string])[] = [
    ["#3b1d8f", DARK],
    ["#0f5e6e", DARK],
    ["#8a1c55", DARK],
    ["#1d3f99", DARK],
    ["#7a3b0c", DARK],
    ["#14623f", DARK]
];

const BUTTON =
    "min-h-11 rounded-full bg-white px-5 py-2.5 text-sm font-semibold text-[#120f24] outline-none hover:bg-white/90 focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-black";
const QUIET =
    "inline-flex min-h-11 items-center justify-center rounded-full bg-white/15 px-4 py-2 text-sm text-white outline-none hover:bg-white/25 focus-visible:ring-2 focus-visible:ring-white";

function Heading({ children }: { children: ReactNode }) {
    return <h2 className="text-balance text-xl font-semibold text-white/85">{children}</h2>;
}

function Big({ children }: { children: ReactNode }) {
    return (
        <p className="max-w-full break-words text-6xl font-extrabold leading-none tracking-tight sm:text-7xl">
            {children}
        </p>
    );
}

function Note({ children }: { children: ReactNode }) {
    return <p className="max-w-xs text-balance text-sm text-white/75">{children}</p>;
}

/** The day as a page torn off a calendar. */
function CalendarLeaf({ date, locale }: { date: string; locale: string }) {
    const at = new Date(`${date}T00:00:00Z`);
    const month = new Intl.DateTimeFormat(locale, { month: "short", timeZone: "UTC" });
    return (
        <span
            aria-hidden
            className="recap-flip flex w-28 flex-col overflow-hidden rounded-2xl bg-white text-[#120f24] shadow-2xl shadow-black/40"
        >
            <span className="bg-black/10 py-1 text-sm font-semibold uppercase">
                {month.format(at)}
            </span>
            <span className="py-2 text-5xl font-extrabold">{at.getUTCDate()}</span>
        </span>
    );
}

/** The month-by-month numbers behind the message total, behind a press. */
function Receipt({ context, months }: { context: SlideContext; months: readonly number[] }) {
    const [open, setOpen] = useState(false);
    useHoldSlide(open);
    const top = Math.max(...months, 1);
    const month = new Intl.DateTimeFormat(context.locale, { month: "narrow", timeZone: "UTC" });
    const long = new Intl.DateTimeFormat(context.locale, { month: "long", timeZone: "UTC" });
    if (!open)
        return (
            <button type="button" className={QUIET} onClick={() => setOpen(true)}>
                {context.t("messages.receipt")}
            </button>
        );
    return (
        <ul data-interactive className="flex h-32 w-full cursor-default items-end gap-1">
            {months.map((count, index) => {
                const date = new Date(Date.UTC(context.year, index, 1));
                const label = context.t("messages.month", { month: long.format(date), count });
                return (
                    <li
                        key={index}
                        className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1"
                        title={label}
                    >
                        <span
                            className="w-full rounded-t bg-white/80"
                            style={{ height: `${(count / top) * 100}%` }}
                        />
                        <span aria-hidden className="max-w-full truncate text-xs text-white/60">
                            {month.format(date)}
                        </span>
                        <span className="sr-only">{label}</span>
                    </li>
                );
            })}
        </ul>
    );
}

/** The top song's preview, when the provider gave one: heard over the ducked soundtrack. */
function Preview({ src }: { src: string }) {
    const audio = useRef<HTMLAudioElement>(null);
    const { muted, paused, duck } = useStorySound();
    useEffect(() => {
        const element = audio.current;
        if (!element) return;
        if (muted || paused) return element.pause();
        // A browser may refuse to start sound by itself; a press on the story retries.
        element.play()?.catch(() => undefined);
    }, [muted, paused]);
    useEffect(() => () => duck(false), [duck]);
    return (
        <audio
            ref={audio}
            src={src}
            loop
            muted={muted}
            onPlaying={() => duck(true)}
            onPause={() => duck(false)}
            onError={() => duck(false)}
        />
    );
}

/** Artwork from another site, fetched through Polaris so the site never sees the reader. */
const remote = (url: string | null | undefined): string | null =>
    url ? `/api/media/remote-image?url=${encodeURIComponent(url)}` : null;

export function buildSlides(context: SlideContext): Slide[] {
    const { t, locale, recap, instance, year } = context;
    const number = new Intl.NumberFormat(locale);
    const n = (value: number): string => number.format(value);
    const duration = (seconds: number): string => {
        const hours = seconds / 3600;
        return new Intl.NumberFormat(locale, {
            style: "unit",
            unit: hours >= 1 ? "hour" : "minute",
            unitDisplay: "long",
            maximumFractionDigits: 0
        }).format(hours >= 1 ? hours : Math.max(1, seconds / 60));
    };
    const monthName = (index: number): string =>
        new Intl.DateTimeFormat(locale, { month: "long", timeZone: "UTC" }).format(
            new Date(Date.UTC(year, index, 1))
        );
    const nonZero = (
        rows: readonly (readonly [string, number, Pick<Total, "app" | "icon">?])[]
    ): Total[] =>
        rows
            .filter(([, value]) => value > 0)
            .map(([label, value, mark]) => ({ label, count: value, value: n(value), ...mark }));
    const big = (value: number, format = n) => (
        <Big>
            <CountUp value={value} format={format} />
        </Big>
    );

    const slides: Slide[] = [];
    const add = (
        id: string,
        node: ReactNode,
        options?: Partial<Pick<Slide, "stays" | "reveals" | "colors">>
    ) =>
        slides.push({
            id,
            node,
            stays: options?.stays,
            reveals: options?.reveals,
            colors: options?.colors ?? PALETTE[slides.length % PALETTE.length]!
        });

    add(
        "intro",
        <>
            <p className="text-sm uppercase tracking-[0.3em] text-white/70">{t("story")}</p>
            <div className="recap-float">
                <Mascot archetype="explorer" accessories={[]} label={t("story")} size={132} />
            </div>
            <Big>{t("intro.title", { year })}</Big>
            <p className="text-lg">{recap ? t("intro.body") : t("intro.quiet")}</p>
            <Note>{t("intro.privacy")}</Note>
            <Note>{t("intro.hint")}</Note>
            <button type="button" className={QUIET} onClick={context.onOptOut}>
                {t("optOut")}
            </button>
        </>,
        { stays: true, reveals: true }
    );

    if (recap) {
        const { stats, music } = recap;
        if (music) {
            const source = music.source === "spotify" ? t("music.spotify") : t("music.lastfm");
            const preview = music.tracks.find((track) => track.previewUrl)?.previewUrl;
            add(
                "tracks",
                <>
                    <Heading>{t("music.tracks")}</Heading>
                    <Ranked
                        rows={music.tracks.map((track) => ({
                            name: track.name,
                            detail: track.artists,
                            face: { name: track.name, image: remote(track.imageUrl), square: true }
                        }))}
                    />
                    <Note>{source}</Note>
                    {preview ? <Preview src={preview} /> : null}
                </>
            );
            if (music.artists.length > 0)
                add(
                    "artists",
                    <>
                        <Heading>{t("music.artists")}</Heading>
                        <Ranked
                            rows={music.artists.map((name, index) => ({
                                name,
                                face: { name, image: remote(music.artistImages?.[index]) }
                            }))}
                        />
                        <Note>{source}</Note>
                    </>
                );
        }
        if (stats.messages > 0)
            add(
                "messages",
                <>
                    <Emblem icon={MessagesSquare} />
                    {big(stats.messages)}
                    <Heading>{t("messages.label", { count: stats.messages })}</Heading>
                    <Note>{t("messages.days", { count: stats.activeDays })}</Note>
                    <Receipt context={context} months={stats.messagesByMonth} />
                </>
            );
        if (stats.busiestDay) {
            const day = new Intl.DateTimeFormat(locale, {
                day: "numeric",
                month: "long",
                timeZone: "UTC"
            }).format(new Date(`${stats.busiestDay.date}T00:00:00Z`));
            const hour =
                stats.busiestHour === null
                    ? null
                    : new Intl.DateTimeFormat(locale, { hour: "numeric", timeZone: "UTC" }).format(
                          new Date(Date.UTC(year, 0, 1, stats.busiestHour))
                      );
            add(
                "busiest",
                <>
                    <Heading>{t("busiest.title")}</Heading>
                    <CalendarLeaf date={stats.busiestDay.date} locale={locale} />
                    <Big>{day}</Big>
                    <p className="text-lg">
                        {t("busiest.count", { count: stats.busiestDay.count })}
                    </p>
                    {hour ? <Note>{t("busiest.hour", { hour })}</Note> : null}
                </>
            );
        }
        const ranked = (id: string, title: string, rows: readonly RankedRow[]) => {
            if (rows.length === 0) return;
            add(
                id,
                <>
                    <Heading>{title}</Heading>
                    <Ranked rows={rows} />
                </>
            );
        };
        ranked(
            "people",
            t("people.title"),
            stats.topPeople.map((row) => ({
                name: row.name,
                value: n(row.count),
                face: { name: row.name, id: row.id }
            }))
        );
        ranked(
            "channels",
            t("channels.title"),
            stats.topChannels.map((row) => {
                const name = row.kind === "group" ? row.name : `#${row.name}`;
                const image = row.id ? chatAvatarUrl("channel", row.id) : null;
                return {
                    name,
                    value: n(row.count),
                    face: { name: row.name, image, square: true }
                };
            })
        );
        ranked(
            "reactions",
            t("reactions.title"),
            stats.topReactions.map((row) => ({
                name: row.name,
                value: n(row.count),
                face: { name: row.name, mark: row.name }
            }))
        );
        if (stats.callSeconds > 0)
            add(
                "calls",
                <>
                    <Emblem icon={Phone} />
                    <Heading>{t("calls.title")}</Heading>
                    {big(stats.callSeconds, duration)}
                    <p className="text-lg">{t("calls.count", { count: stats.calls })}</p>
                    <Note>{t("calls.longest", { time: duration(stats.longestCallSeconds) })}</Note>
                </>
            );
        if (stats.gameSeconds > 0 || stats.arcadeGames > 0)
            add(
                "games",
                <>
                    {stats.topGames.length === 0 ? <Emblem icon={Gamepad2} /> : null}
                    <Heading>{t("games.title")}</Heading>
                    {stats.gameSeconds > 0 ? big(stats.gameSeconds, duration) : null}
                    <Ranked
                        rows={stats.topGames.map((game) => ({
                            name: game.name,
                            value: duration(game.count),
                            face: { name: game.name, image: game.image, square: true }
                        }))}
                    />
                    {stats.arcadeGames > 0 ? (
                        <Note>{t("games.arcade", { count: stats.arcadeGames })}</Note>
                    ) : null}
                </>
            );
        const work = nonZero([
            [t("work.tasks"), stats.tasksDone, { app: "tasks" }],
            [t("work.notes"), stats.notes, { app: "notes" }],
            [t("work.documents"), stats.documents, { app: "office" }],
            [t("work.events"), stats.events, { icon: CalendarDays }],
            [t("work.mail"), stats.mailSent, { app: "mail" }]
        ]);
        if (work.length > 0)
            add(
                "work",
                <>
                    <Heading>{t("work.title")}</Heading>
                    <Totals rows={work} format={n} />
                    {stats.busiestTaskMonth === null ? null : (
                        <Note>
                            {t("work.busiestMonth", { month: monthName(stats.busiestTaskMonth) })}
                        </Note>
                    )}
                </>
            );
        const built = nonZero([
            [t("build.deploys"), stats.deploys, { icon: Rocket }],
            [t("build.ai"), stats.aiAnswers, { app: "polar" }],
            [t("build.agents"), stats.agentRuns, { icon: Bot }],
            [t("build.automations"), stats.automationRuns, { app: "automations" }]
        ]);
        if (built.length > 0)
            add(
                "build",
                <>
                    <Heading>{t("build.title")}</Heading>
                    <Totals rows={built} format={n} />
                </>
            );
    }

    if (instance) {
        const rows = nonZero([
            [t("instance.people"), instance.people, { icon: Users }],
            [t("instance.messages"), instance.messages, { icon: MessagesSquare }],
            [t("instance.calls"), instance.callMinutes, { icon: Phone }],
            [t("instance.deploys"), instance.deploys, { icon: Rocket }],
            [t("instance.blocked"), instance.blocked, { icon: ShieldCheck }]
        ]);
        if (rows.length > 0)
            add(
                "instance",
                <>
                    <Emblem icon={Globe} />
                    <Heading>{t("instance.title")}</Heading>
                    <Totals rows={rows} format={n} />
                </>
            );
    }

    if (!recap) return slides;

    const type = recap.archetype;
    const name = t(`type.names.${type}`);
    const accessories = core.recapAccessories(recap.stats);
    const colors = ARCHETYPE_COLORS[type];
    add(
        "type",
        <>
            <Heading>{t("type.title")}</Heading>
            <div className="recap-flip">
                <Mascot archetype={type} accessories={accessories} label={name} />
            </div>
            <Big>{name}</Big>
            <p className="text-lg">{t(`type.blurbs.${type}`)}</p>
            {accessories.length > 0 ? (
                <ul className="flex flex-wrap justify-center gap-2">
                    {accessories.map((item) => (
                        <li key={item} className="rounded-full bg-white/10 px-3 py-1 text-xs">
                            {t(`type.items.${item}`)}
                        </li>
                    ))}
                </ul>
            ) : null}
            {context.worn ? (
                <Note>{t("type.worn")}</Note>
            ) : (
                <button type="button" className={BUTTON} onClick={context.onWear}>
                    {t("type.wear")}
                </button>
            )}
        </>,
        { stays: true, reveals: true, colors: [colors[0], DARK] }
    );

    const totals = [
        ...nonZero([
            [t("messages.label", { count: recap.stats.messages }), recap.stats.messages],
            [t("share.calls"), Math.round(recap.stats.callSeconds / 3600)],
            [t("share.games"), Math.round(recap.stats.gameSeconds / 3600)],
            [t("work.tasks"), recap.stats.tasksDone],
            [t("build.deploys"), recap.stats.deploys],
            [t("build.ai"), recap.stats.aiAnswers],
            [t("work.notes"), recap.stats.notes]
        ])
    ];
    add(
        "end",
        <>
            <div className="recap-float">
                <Mascot archetype={type} accessories={accessories} label={name} size={160} />
            </div>
            <Big>{t("end.title", { year })}</Big>
            {totals.length > 0 ? (
                <button
                    type="button"
                    className={BUTTON}
                    onClick={() =>
                        context.onShare({
                            filename: `polaris-${year}.png`,
                            title: t("title", { year }),
                            colors: PALETTE[0]!,
                            rows: totals
                        })
                    }
                >
                    {t("end.shareStats")}
                </button>
            ) : null}
            <button
                type="button"
                className={BUTTON}
                onClick={() =>
                    context.onShare({
                        filename: `polaris-${year}-${type}.png`,
                        title: t("title", { year }),
                        colors,
                        rows: [],
                        // The hidden drawing below, as markup the canvas can load.
                        art: new XMLSerializer().serializeToString(
                            document.querySelector("[data-recap-art] svg")!
                        ),
                        headline: name,
                        caption: t(`type.blurbs.${type}`)
                    })
                }
            >
                {t("end.shareType")}
            </button>
            <span hidden data-recap-art>
                <Mascot archetype={type} accessories={accessories} label={name} size={680} />
            </span>
            {recap.reconnectSpotify ? (
                <a className={QUIET} href="/account/connections">
                    {t("music.reconnect")}
                </a>
            ) : null}
            <button type="button" className={QUIET} onClick={context.onReplay}>
                {t("end.replay")}
            </button>
        </>,
        { stays: true }
    );
    return slides;
}
