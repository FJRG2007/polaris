"use client";

/**
 * The cards for places, a recipe, matches, a price and a timeline
 * (`lib/polar/visual-extras.ts`). Each fits the message column at any width.
 * The map of a list of places is drawn only in a live chat: a shared
 * transcript makes no calls.
 */

import { scaled } from "@/lib/polar/visual-extras";
import { Button, Checkbox, cn } from "@polaris/ui";
import { TileMap } from "@/components/map/tile-map";
import { useDisplayFormat } from "@/components/display-format";
import { useContext, useEffect, useId, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { VisualInteractive } from "@/components/polar/visuals/visual-cards";
import { ExternalLink, MapPin, Minus, Plus, Square, Star, Timer } from "lucide-react";
import type {
    MatchView,
    PlacesView,
    QuoteView,
    RecipeView,
    TimelineView
} from "@/lib/polar/visual-extras";

function Sourced({ source, asOf }: { source: string; asOf: string }) {
    const t = useTranslations("polar");
    return (
        <p className="truncate text-xs text-foreground-subtle" title={`${source}, ${asOf}`}>
            {t("visual.conversion.source", { source })}, {asOf}
        </p>
    );
}

export function PlacesCard({ view }: { view: PlacesView }) {
    const t = useTranslations("polar");
    const numberLocale = useDisplayFormat().numberLocale;
    const live = useContext(VisualInteractive);
    const located = view.items.flatMap((item, index) =>
        item.lat !== undefined && item.lon !== undefined
            ? [{ latitude: item.lat, longitude: item.lon, label: String(index + 1) }]
            : []
    );
    return (
        <div className="flex min-w-0 flex-col gap-3">
            {live && located.length > 0 ? (
                <TileMap
                    points={located}
                    height={220}
                    controls
                    inline
                    className="overflow-hidden rounded-md"
                />
            ) : null}
            <ol className="flex min-w-0 flex-col">
                {view.items.map((item, index) => {
                    const facts = [...(item.facts ?? []), item.address].filter(Boolean).join(" · ");
                    const map =
                        item.lat !== undefined && item.lon !== undefined
                            ? `https://www.openstreetmap.org/?mlat=${item.lat}&mlon=${item.lon}#map=17/${item.lat}/${item.lon}`
                            : null;
                    return (
                        <li
                            key={index}
                            className="flex min-w-0 gap-3 border-b border-border py-2.5 first:pt-0 last:border-b-0 last:pb-0"
                        >
                            <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-primary/15 text-xs font-medium tabular-nums text-primary">
                                {index + 1}
                            </span>
                            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                                <span className="flex min-w-0 items-center gap-2">
                                    <span
                                        className="min-w-0 truncate text-sm font-medium text-foreground"
                                        title={item.name}
                                    >
                                        {item.name}
                                    </span>
                                    {item.rating !== undefined ? (
                                        <span className="flex shrink-0 items-center gap-1 text-xs tabular-nums text-muted-foreground">
                                            <Star
                                                className="size-3 fill-current text-warning-ink"
                                                aria-hidden
                                            />
                                            {new Intl.NumberFormat(numberLocale, {
                                                maximumFractionDigits: 1
                                            }).format(item.rating)}
                                        </span>
                                    ) : null}
                                </span>
                                {facts ? (
                                    <span className="break-words text-xs text-muted-foreground">
                                        {facts}
                                    </span>
                                ) : null}
                                {item.detail ? (
                                    <span className="break-words text-sm text-muted-foreground">
                                        {item.detail}
                                    </span>
                                ) : null}
                            </div>
                            <span className="flex shrink-0 items-start gap-1">
                                {map ? (
                                    <OutLink
                                        href={map}
                                        label={t("visual.places.map")}
                                        icon={MapPin}
                                    />
                                ) : null}
                                {item.url ? (
                                    <OutLink
                                        href={item.url}
                                        label={t("visual.places.site")}
                                        icon={ExternalLink}
                                    />
                                ) : null}
                            </span>
                        </li>
                    );
                })}
            </ol>
        </div>
    );
}

function OutLink({
    href,
    label,
    icon: Icon
}: {
    href: string;
    label: string;
    icon: typeof MapPin;
}) {
    return (
        <a
            href={href}
            target="_blank"
            rel="noreferrer noopener"
            title={label}
            aria-label={label}
            className="grid size-7 place-items-center rounded text-muted-foreground hover:bg-card-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
            <Icon className="size-3.5" />
        </a>
    );
}

export function RecipeCard({ view }: { view: RecipeView }) {
    const t = useTranslations("polar");
    const numberLocale = useDisplayFormat().numberLocale;
    const [servings, setServings] = useState(view.servings);
    const [have, setHave] = useState<ReadonlySet<number>>(new Set());
    const base = useId();
    const number = new Intl.NumberFormat(numberLocale, { maximumFractionDigits: 2 });
    return (
        <div className="flex min-w-0 flex-col gap-4">
            <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2 text-sm">
                <span className="flex items-center gap-1.5">
                    <Button
                        size="icon"
                        variant="outline"
                        className="size-7"
                        aria-label={t("visual.recipe.fewer")}
                        title={t("visual.recipe.fewer")}
                        disabled={servings <= 1}
                        onClick={() => setServings((count) => count - 1)}
                    >
                        <Minus className="size-3.5" />
                    </Button>
                    <span
                        className="min-w-20 text-center tabular-nums text-foreground"
                        aria-live="polite"
                    >
                        {t("visual.recipe.servings", { count: servings })}
                    </span>
                    <Button
                        size="icon"
                        variant="outline"
                        className="size-7"
                        aria-label={t("visual.recipe.more")}
                        title={t("visual.recipe.more")}
                        disabled={servings >= 100}
                        onClick={() => setServings((count) => count + 1)}
                    >
                        <Plus className="size-3.5" />
                    </Button>
                </span>
                {view.minutes ? (
                    <span className="flex items-center gap-1 text-muted-foreground">
                        <Timer className="size-3.5 shrink-0" aria-hidden />
                        {t("visual.recipe.minutes", { count: view.minutes })}
                    </span>
                ) : null}
            </div>
            <ul
                className="grid min-w-0 grid-cols-[repeat(auto-fill,minmax(min(100%,14rem),1fr))] gap-x-4 gap-y-1.5"
                aria-label={t("visual.recipe.ingredients")}
            >
                {view.ingredients.map((item, index) => (
                    <li key={index} className="flex min-w-0 items-start gap-2 text-sm">
                        <Checkbox
                            id={`${base}-${index}`}
                            className="mt-0.5"
                            checked={have.has(index)}
                            onChange={(event) => {
                                const on = event.target.checked;
                                setHave((current) => {
                                    const next = new Set(current);
                                    if (on) next.add(index);
                                    else next.delete(index);
                                    return next;
                                });
                            }}
                        />
                        <label
                            htmlFor={`${base}-${index}`}
                            className={cn(
                                "min-w-0 break-words text-foreground",
                                have.has(index) && "text-muted-foreground line-through"
                            )}
                        >
                            {item.amount !== undefined ? (
                                <span className="font-medium tabular-nums">
                                    {number.format(scaled(item.amount, view.servings, servings))}
                                    {item.unit ? ` ${item.unit}` : ""}{" "}
                                </span>
                            ) : null}
                            {item.name}
                        </label>
                    </li>
                ))}
            </ul>
            <ol className="flex min-w-0 flex-col gap-3 border-t border-border pt-3">
                {view.steps.map((step, index) => (
                    <li key={index} className="flex min-w-0 gap-3">
                        <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-primary/15 text-xs font-medium tabular-nums text-primary">
                            {index + 1}
                        </span>
                        <div className="flex min-w-0 flex-col items-start gap-1.5 pt-0.5">
                            <span className="break-words text-sm text-foreground">{step.text}</span>
                            {step.minutes ? <StepTimer minutes={step.minutes} /> : null}
                        </div>
                    </li>
                ))}
            </ol>
        </div>
    );
}

/** A countdown for one step, against the clock so a tab in the background does
 *  not run late. */
function StepTimer({ minutes }: { minutes: number }) {
    const t = useTranslations("polar");
    const [until, setUntil] = useState<number | null>(null);
    const [now, setNow] = useState(0);
    const left = until === null ? null : Math.max(0, Math.ceil((until - now) / 1_000));
    useEffect(() => {
        if (until === null) return;
        const tick = () => setNow(Date.now());
        const timer = window.setInterval(tick, 500);
        return () => window.clearInterval(timer);
    }, [until]);
    const running = left !== null && left > 0;
    return (
        <Button
            size="sm"
            variant="outline"
            className={cn("h-7 gap-1.5 text-xs tabular-nums", left === 0 && "text-success-ink")}
            aria-label={running ? t("visual.recipe.stop") : undefined}
            onClick={() => {
                setNow(Date.now());
                setUntil(running ? null : Date.now() + minutes * 60_000);
            }}
        >
            {running ? <Square className="size-3" /> : <Timer className="size-3.5" />}
            {left === null ? (
                t("visual.recipe.minutes", { count: minutes })
            ) : left === 0 ? (
                <span role="status">{t("visual.recipe.ready")}</span>
            ) : (
                `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`
            )}
        </Button>
    );
}

export function MatchCard({ view }: { view: MatchView }) {
    return (
        <div className="flex min-w-0 flex-col gap-3">
            <ul className="flex min-w-0 flex-col">
                {view.games.map((game, index) => (
                    <li
                        key={index}
                        className="flex min-w-0 flex-col gap-1 border-b border-border py-2.5 first:pt-0 last:border-b-0 last:pb-0"
                    >
                        <span className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3">
                            <span
                                className="truncate text-end text-sm font-medium text-foreground"
                                title={game.home.name}
                            >
                                {game.home.name}
                            </span>
                            <span className="shrink-0 text-lg font-semibold tabular-nums text-foreground">
                                {game.home.score || game.away.score
                                    ? `${game.home.score ?? ""} - ${game.away.score ?? ""}`
                                    : "-"}
                            </span>
                            <span
                                className="truncate text-sm font-medium text-foreground"
                                title={game.away.name}
                            >
                                {game.away.name}
                            </span>
                        </span>
                        <span className="flex min-w-0 items-center justify-center gap-1.5 text-xs text-muted-foreground">
                            {game.live ? (
                                <span
                                    className="size-1.5 shrink-0 rounded-full bg-danger"
                                    aria-hidden
                                />
                            ) : null}
                            <span className={cn("shrink-0", game.live && "text-danger-ink")}>
                                {game.status}
                            </span>
                            {game.detail ? (
                                <span className="min-w-0 truncate" title={game.detail}>
                                    {game.detail}
                                </span>
                            ) : null}
                        </span>
                    </li>
                ))}
            </ul>
            <Sourced source={view.source} asOf={view.asOf} />
        </div>
    );
}

export function QuoteCard({ view }: { view: QuoteView }) {
    const numberLocale = useDisplayFormat().numberLocale;
    const number = new Intl.NumberFormat(numberLocale, {
        maximumFractionDigits: Math.abs(view.price) < 1 ? 6 : 2
    });
    const signed = new Intl.NumberFormat(numberLocale, {
        maximumFractionDigits: 2,
        signDisplay: "exceptZero"
    });
    const moved = view.percent ?? view.change ?? 0;
    const tone =
        moved > 0 ? "text-success-ink" : moved < 0 ? "text-danger-ink" : "text-muted-foreground";
    return (
        <div className="flex min-w-0 flex-col gap-3">
            <div className="flex min-w-0 flex-wrap items-end justify-between gap-x-6 gap-y-3">
                <div className="flex min-w-0 flex-col">
                    <span className="truncate text-sm text-muted-foreground" title={view.name}>
                        <span className="font-medium text-foreground">{view.symbol}</span>{" "}
                        {view.name}
                    </span>
                    <span className="text-3xl font-semibold tabular-nums text-foreground">
                        {number.format(view.price)}{" "}
                        <span className="text-base font-normal text-muted-foreground">
                            {view.currency}
                        </span>
                    </span>
                    {view.change !== undefined || view.percent !== undefined ? (
                        <span className={cn("text-sm tabular-nums", tone)}>
                            {[
                                view.change !== undefined && signed.format(view.change),
                                view.percent !== undefined && `${signed.format(view.percent)}%`
                            ]
                                .filter(Boolean)
                                .join(" · ")}
                        </span>
                    ) : null}
                </div>
                {view.points ? <Spark points={view.points} className={tone} /> : null}
            </div>
            {view.facts?.length ? (
                <dl className="grid min-w-0 grid-cols-[repeat(auto-fill,minmax(min(100%,9rem),1fr))] gap-x-4 gap-y-2 border-t border-border pt-3">
                    {view.facts.map((fact, index) => (
                        <div key={index} className="flex min-w-0 flex-col">
                            <dt
                                className="truncate text-xs text-muted-foreground"
                                title={fact.label}
                            >
                                {fact.label}
                            </dt>
                            <dd
                                className="truncate text-sm tabular-nums text-foreground"
                                title={fact.value}
                            >
                                {fact.value}
                            </dd>
                        </div>
                    ))}
                </dl>
            ) : null}
            <Sourced source={view.source} asOf={view.asOf} />
        </div>
    );
}

function Spark({ points, className }: { points: readonly number[]; className: string }) {
    const low = Math.min(...points);
    const span = Math.max(...points) - low || 1;
    const path = points
        .map(
            (value, index) =>
                `${index ? "L" : "M"}${index} ${(100 - ((value - low) / span) * 100).toFixed(2)}`
        )
        .join(" ");
    return (
        <svg
            viewBox={`0 0 ${points.length - 1} 100`}
            preserveAspectRatio="none"
            className={cn("h-16 min-w-40 flex-1 basis-40 overflow-visible", className)}
            aria-hidden
        >
            <path
                d={`${path} L${points.length - 1} 100 L0 100 Z`}
                fill="currentColor"
                opacity={0.1}
            />
            <path
                d={path}
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                vectorEffect="non-scaling-stroke"
                strokeLinejoin="round"
            />
        </svg>
    );
}

export function TimelineCard({ view }: { view: TimelineView }) {
    return (
        <ol className="flex min-w-0 flex-col">
            {view.events.map((event, index) => (
                <li key={index} className="flex min-w-0 gap-3">
                    <span className="flex shrink-0 flex-col items-center" aria-hidden>
                        <span className="mt-1.5 size-2 rounded-full bg-primary" />
                        {index < view.events.length - 1 ? (
                            <span className="mt-1 w-px flex-1 bg-border" />
                        ) : null}
                    </span>
                    <div
                        className={cn(
                            "flex min-w-0 flex-col gap-0.5",
                            index < view.events.length - 1 && "pb-4"
                        )}
                    >
                        <span className="text-xs tabular-nums text-muted-foreground">
                            {event.when}
                        </span>
                        <span className="break-words text-sm font-medium text-foreground">
                            {event.title}
                        </span>
                        {event.detail ? (
                            <span className="break-words text-sm text-muted-foreground">
                                {event.detail}
                            </span>
                        ) : null}
                    </div>
                </li>
            ))}
        </ol>
    );
}
