"use client";

/**
 * The pictures at the foot of each downloads card: miniatures of what each thing
 * looks like in use, true to the product they show. The TV and the phone are
 * drawn from their apps' own layouts, colors and wording (`tv/launcher`,
 * `mobile/android`) and are always dark, as those are; the rest follow the
 * theme's tokens where the product does. Every one is decoration - the card
 * hides it from screen readers.
 */

import { cn } from "../../index";
import { publicAsset } from "../../lib/public-asset";
import { useLocale, useTranslations } from "../../i18n";
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import {
    Bell,
    Cable,
    Grid3x3,
    KeyRound,
    Lightbulb,
    Lock,
    MessageSquare,
    Moon,
    Play,
    Plug,
    RotateCw,
    Search,
    Settings,
    Sparkles,
    Volume2,
    Wifi
} from "lucide-react";

/** A bar standing in for a line of text. */
function Line({ className }: { className?: string }) {
    return <span className={cn("block h-1.5 rounded-full bg-foreground-subtle/25", className)} />;
}

/** A window rising from the bottom edge of the card, cut off by it. */
function Frame({ children, className }: { children: ReactNode; className?: string }) {
    return (
        <div
            className={cn(
                "mx-auto h-full w-full max-w-md overflow-hidden rounded-t-lg border border-b-0 border-border bg-background",
                className
            )}
        >
            {children}
        </div>
    );
}

/** The three dots and a title bar. */
function TitleBar({ children }: { children?: ReactNode }) {
    return (
        <div className="flex items-center gap-1.5 border-b border-border px-3 py-2">
            <span className="size-2 shrink-0 rounded-full bg-rose-400" />
            <span className="size-2 shrink-0 rounded-full bg-amber-400" />
            <span className="size-2 shrink-0 rounded-full bg-emerald-400" />
            <div className="ms-2 min-w-0 flex-1">{children}</div>
        </div>
    );
}

/** A sign-in form with the extension's offer to fill it. */
export function ExtensionPreview() {
    const t = useTranslations("account");
    return (
        <Frame>
            <TitleBar>
                <span className="flex h-4 items-center gap-1 rounded-full bg-muted px-2">
                    <Lock className="size-2.5 shrink-0 text-foreground-subtle" />
                    <Line className="w-20" />
                </span>
            </TitleBar>
            <div className="flex gap-3 p-3">
                <div className="flex w-1/2 min-w-0 flex-col gap-2">
                    <Line className="w-16 bg-foreground/30" />
                    <span className="flex h-5 items-center justify-end rounded border border-primary/60 bg-field pe-0.5">
                        <span className="grid size-3.5 place-items-center rounded bg-[hsl(258_82%_62%)] text-[9px] font-semibold text-white">
                            {/* i18n-ignore the extension's mark */}
                            P
                        </span>
                    </span>
                    <span className="h-5 rounded border border-border bg-field" />
                    <span className="h-5 w-20 max-w-full rounded bg-primary/70" />
                </div>
                <div className="flex min-w-0 flex-1 flex-col gap-1.5 rounded-lg border border-[hsl(225_10%_16%)] bg-[hsl(225_11%_9%)] p-2">
                    <span className="flex min-w-0 items-center gap-1.5 text-[10px] font-medium text-[hsl(220_14%_96%)]">
                        <KeyRound className="size-3 shrink-0 text-primary" />
                        {/* i18n-ignore the product's name */}
                        <span className="truncate">Polaris</span>
                    </span>
                    {[0, 1].map((key) => (
                        <span
                            key={key}
                            className="flex items-center gap-1.5 rounded bg-white/5 px-1.5 py-1"
                        >
                            <span className="size-3 shrink-0 rounded-full bg-sky-400/60" />
                            <Line className="w-3/4" />
                        </span>
                    ))}
                    <span className="mt-0.5 truncate rounded bg-primary/80 px-1.5 py-0.5 text-center text-[10px] font-medium text-primary-foreground">
                        {t("downloads.preview.fill")}
                    </span>
                </div>
            </div>
        </Frame>
    );
}

/** What the deck's keys show, one icon and color each. */
const DECK_KEYS = [
    { icon: MessageSquare, tone: "text-sky-400" },
    { icon: Bell, tone: "text-amber-400" },
    { icon: Moon, tone: "text-violet-400" },
    { icon: RotateCw, tone: "text-emerald-400" },
    { icon: Lightbulb, tone: "text-yellow-400" },
    { icon: Play, tone: "text-pink-400" },
    { icon: Volume2, tone: "text-sky-400" },
    { icon: Grid3x3, tone: "text-neutral-400" },
    { icon: Sparkles, tone: "text-violet-400" },
    { icon: Plug, tone: "text-emerald-400" }
];

/** A deck of fifteen keys with something on each. Hardware is dark in either theme. */
export function DeckPreview() {
    return (
        <div className="mx-auto h-full w-full max-w-xs rounded-t-2xl border border-b-0 border-border bg-neutral-900 p-3">
            <div className="grid grid-cols-5 gap-2">
                {[...DECK_KEYS, ...DECK_KEYS.slice(0, 5)].map(({ icon: Icon, tone }, index) => (
                    <span
                        key={index}
                        className="grid aspect-square place-items-center rounded-md border border-white/10 bg-neutral-800"
                    >
                        <Icon className={cn("size-4", tone)} />
                    </span>
                ))}
            </div>
        </div>
    );
}

/** A terminal that has just signed in and listed its projects. Dark in either theme. */
export function TerminalPreview() {
    const t = useTranslations("account");
    return (
        <Frame className="bg-neutral-950">
            <div className="flex flex-col gap-1 p-3 font-mono text-[11px] leading-relaxed text-neutral-300">
                <p className="truncate">
                    <span className="text-emerald-400">$</span>
                    {/* i18n-ignore commands, typed as they are */}
                    {" plr login"}
                </p>
                <p className="truncate text-neutral-500">{t("downloads.preview.signedIn")}</p>
                <p className="truncate">
                    <span className="text-emerald-400">$</span>
                    {/* i18n-ignore commands, typed as they are */}
                    {" plr projects"}
                </p>
                {/* i18n-ignore sample project names */}
                {["shop", "blog", "api"].map((name) => (
                    <p key={name} className="flex min-w-0 items-center gap-2">
                        <span className="size-1.5 shrink-0 rounded-full bg-emerald-400" />
                        <span className="w-12 shrink-0">{name}</span>
                        <span className="truncate text-neutral-500">
                            {t("downloads.preview.running")}
                        </span>
                    </p>
                ))}
            </div>
        </Frame>
    );
}

/** Polaris Terminal: a window of its own with two tabs, a command run and its
 *  output drawn as blocks. Dark in either theme, as the CLI's drawing is. */
export function TerminalAppPreview() {
    const output = ["w-2/3", "w-1/2", "w-3/5"];
    return (
        <Frame className="border-neutral-800 bg-neutral-950">
            <div className="flex items-center gap-1.5 border-b border-neutral-800 px-3 py-2">
                <span className="size-2 shrink-0 rounded-full bg-rose-400" />
                <span className="size-2 shrink-0 rounded-full bg-amber-400" />
                <span className="size-2 shrink-0 rounded-full bg-emerald-400" />
                <span className="ms-2 h-3 w-16 rounded bg-neutral-800" />
                <span className="h-3 w-12 rounded bg-neutral-900" />
            </div>
            <div className="flex flex-col gap-2 p-3 font-mono text-[11px] text-neutral-300">
                <div className="flex flex-col gap-1.5 rounded-md border border-neutral-800 px-2.5 py-2">
                    <span className="flex min-w-0 items-center gap-2">
                        <span className="text-emerald-400">$</span>
                        <span className="block h-1.5 w-24 rounded-full bg-neutral-500/60" />
                    </span>
                    {output.map((width) => (
                        <span
                            key={width}
                            className={cn("block h-1.5 rounded-full bg-neutral-600/40", width)}
                        />
                    ))}
                </div>
                <span className="flex min-w-0 items-center gap-2 px-2.5">
                    <span className="text-emerald-400">$</span>
                    <span className="h-3 w-1.5 animate-pulse bg-neutral-400" />
                </span>
            </div>
        </Frame>
    );
}

/** An assistant asked to do something in Polaris, and doing it. */
export function AssistantPreview() {
    const t = useTranslations("account");
    return (
        <Frame>
            <div className="flex flex-col gap-2 p-3 text-[11px]">
                <p className="ms-auto max-w-[80%] rounded-lg rounded-ee-sm bg-primary/80 px-2.5 py-1.5 text-primary-foreground">
                    {t("downloads.preview.ask")}
                </p>
                <span className="flex w-fit max-w-full items-center gap-1.5 rounded-md border border-border bg-card px-2 py-1 text-foreground-subtle">
                    <Plug className="size-3 shrink-0" />
                    {/* i18n-ignore the product's name */}
                    <span className="truncate">Polaris</span>
                </span>
                <p className="max-w-[85%] rounded-lg rounded-es-sm bg-muted px-2.5 py-1.5 text-foreground">
                    {t("downloads.preview.answer")}
                </p>
            </div>
        </Frame>
    );
}

/** The desktop app following a service's logs. */
export function DesktopPreview() {
    const widths = ["w-3/4", "w-1/2", "w-2/3", "w-5/6", "w-2/5", "w-3/5"];
    return (
        <Frame>
            <TitleBar>
                <Line className="w-16" />
            </TitleBar>
            <div className="flex flex-col gap-2 p-3">
                <div className="flex items-center gap-2">
                    <Search className="size-3 shrink-0 text-foreground-subtle" />
                    <span className="h-4 flex-1 rounded bg-field" />
                </div>
                {widths.map((width, index) => (
                    <span key={width} className="flex items-center gap-2">
                        <span
                            className={cn(
                                "size-1.5 shrink-0 rounded-full",
                                index === 3 ? "bg-amber-400" : "bg-emerald-400"
                            )}
                        />
                        <Line className={width} />
                    </span>
                ))}
            </div>
        </Frame>
    );
}

/** A size on a drawn screen, in the units of the real one (dp). */
function dp(value: number): string {
    return `calc(${value} * var(--dp))`;
}

/** A screen whose `dp` is its own width divided by the real screen's width. */
function Screen({
    width,
    children,
    style
}: {
    width: number;
    children: ReactNode;
    style?: CSSProperties;
}) {
    return (
        <div dir="ltr" className="size-full overflow-hidden [container-type:inline-size]">
            <div
                className="relative size-full text-white"
                style={{ "--dp": `calc(100cqw / ${width})`, ...style } as CSSProperties}
            >
                {children}
            </div>
        </div>
    );
}

/** The Android and iOS apps' first screen: connecting to a Polaris. */
export function PhonePreview() {
    const t = useTranslations("account");
    // The apps' own colors (`mobile/android` colors.xml), the same in either theme.
    const muted = "#A0A5B1";
    const text = { marginTop: dp(8), fontSize: dp(14), lineHeight: 1.4, color: muted };
    return (
        <div className="mx-auto h-full w-40 overflow-hidden rounded-t-[1.75rem] border-[5px] border-b-0 border-neutral-800 bg-[#0B0C0E] dark:border-neutral-700">
            <Screen width={360}>
                <span
                    className="absolute left-1/2 -translate-x-1/2 rounded-full bg-neutral-800"
                    style={{ top: dp(10), width: dp(96), height: dp(18) }}
                />
                <div className="flex flex-col" style={{ padding: dp(24), paddingTop: dp(52) }}>
                    <img
                        src={publicAsset("/icon.svg")}
                        alt=""
                        style={{ width: dp(64), height: dp(64) }}
                    />
                    <p
                        className="font-semibold"
                        style={{
                            marginTop: dp(24),
                            fontSize: dp(22),
                            lineHeight: 1.3,
                            color: "#F3F4F6"
                        }}
                    >
                        {t("downloads.preview.phoneTitle")}
                    </p>
                    <p style={text}>{t("downloads.preview.phoneHint")}</p>
                    <span
                        className="truncate"
                        style={{
                            marginTop: dp(24),
                            padding: dp(12),
                            fontSize: dp(16),
                            borderRadius: dp(8),
                            border: `${dp(1)} solid #25272D`,
                            background: "#101114",
                            color: muted
                        }}
                    >
                        {/* i18n-ignore the apps' example address */}
                        polaris.example.com
                    </span>
                    <span
                        className="text-center font-medium"
                        style={{
                            marginTop: dp(16),
                            padding: `${dp(12)} 0`,
                            fontSize: dp(15),
                            borderRadius: dp(8),
                            background: "#7E4FEE"
                        }}
                    >
                        {t("downloads.preview.phoneConnect")}
                    </span>
                    <p style={{ ...text, marginTop: dp(16) }}>{t("downloads.preview.phoneScan")}</p>
                </div>
            </Screen>
        </div>
    );
}

/** The viewer's time, read only in the browser so the server's clock never shows. */
function useNow(): Date | null {
    const [minute, setMinute] = useState<number | null>(null);
    useEffect(() => {
        const tick = () => setMinute(Math.floor(Date.now() / 60_000));
        tick();
        const timer = setInterval(tick, 5_000);
        return () => clearInterval(timer);
    }, []);
    return minute === null ? null : new Date(minute * 60_000);
}

/** The launcher's day parts, which run later in Spain. */
function greetingKey(hour: number, locale: string) {
    const [morning, evening, night] = locale === "es-ES" ? [6, 21, 21] : [5, 17, 22];
    if (hour < morning || hour >= night) return "downloads.preview.tvNight";
    if (hour < 12) return "downloads.preview.tvMorning";
    return hour < evening ? "downloads.preview.tvAfternoon" : "downloads.preview.tvEvening";
}

/** The clock, its day period and the date as the launcher's header writes them. */
function headerTime(now: Date, locale: string) {
    const parts = new Intl.DateTimeFormat(locale, {
        hour: "numeric",
        minute: "2-digit"
    }).formatToParts(now);
    const period = parts.find((part) => part.type === "dayPeriod")?.value ?? "";
    const from = parts.findIndex((part) => part.type === "hour");
    const to = parts.findIndex((part) => part.type === "minute");
    const time = parts
        .slice(from, to + 1)
        .map((part) => part.value)
        .join("");
    const dated = new Intl.DateTimeFormat(locale, {
        weekday: "long",
        day: "numeric",
        month: "long"
    });
    const named = Object.fromEntries(
        dated.formatToParts(now).map((part) => [part.type, part.value])
    );
    // The launcher's English pattern is "EEEE  d MMMM", whatever the region's order.
    const date = locale.startsWith("en")
        ? `${named.weekday}\u00a0\u00a0${named.day} ${named.month}`
        : dated.format(now).replace(",", "");
    return { time, period, date };
}

/** The dock's four apps: the banner's color and the official mark on it. */
const TV_DOCK = [
    { logo: "netflix", background: "#ffffff", width: 132, white: false },
    { logo: "primevideo", background: "#0a55ff", width: 120, white: true },
    { logo: "youtube", background: "#ffffff", width: 128, white: false },
    { logo: "spotify", background: "#121212", width: 60, white: false }
];

/** The tops of the row below, peeking over the screen's edge. */
const TV_NEXT_ROW = ["#f47521", "#3d33e6", "#ffffff", "#b3153a"];

/** Where the launcher's four columns start on its 960 dp wide screen. */
function tvColumn(index: number): number {
    return 79.5 + index * 207;
}

/** One app tile's box, in the launcher's sizes. */
function tvTile(index: number, top: number): CSSProperties {
    return {
        left: dp(tvColumn(index)),
        top: dp(top),
        width: dp(180),
        height: dp(101),
        borderRadius: dp(16)
    };
}

/** Polaris TV's Home screen, laid out on the launcher's own 960x540 dp. */
export function TvPreview() {
    const t = useTranslations("account");
    const locale = useLocale();
    const now = useNow();
    const header = now ? headerTime(now, locale) : null;
    const pills = [
        { icon: Cable, label: t("downloads.preview.tvInputs") },
        // i18n-ignore the network pill's default name
        { icon: Wifi, label: "Wi-Fi" },
        { icon: Settings, label: t("downloads.preview.tvSettings") }
    ];
    // The launcher's typeface, fetched only where this is drawn.
    const face = `@font-face{font-family:"Polaris TV Outfit";src:url("${publicAsset("/fonts/tv/outfit.ttf")}") format("truetype");font-weight:100 900;font-display:swap}`;
    return (
        <div className="mx-auto aspect-video w-full max-w-[17rem] overflow-hidden rounded-lg border-4 border-neutral-800 bg-black dark:border-neutral-700">
            <style>{face}</style>
            <Screen
                width={960}
                style={{
                    fontFamily: '"Polaris TV Outfit", ui-sans-serif, system-ui, sans-serif',
                    // The focused app's color, as the launcher's radial glow.
                    backgroundImage: `radial-gradient(circle ${dp(595)} at 32% 42%, rgb(216 31 38 / 0.36), rgb(216 31 38 / 0.15) 45%, transparent)`
                }}
            >
                <p
                    className="absolute font-medium uppercase"
                    style={{
                        left: dp(60),
                        top: dp(26),
                        fontSize: dp(12),
                        lineHeight: 1.25,
                        letterSpacing: "0.22em",
                        color: "rgb(255 255 255 / 0.55)"
                    }}
                >
                    {now ? t(greetingKey(now.getHours(), locale)) : null}
                </p>
                <div
                    className="absolute flex items-end whitespace-nowrap"
                    style={{ left: dp(56), top: dp(42), height: dp(62) }}
                >
                    <span
                        className="font-light tabular-nums"
                        style={{ fontSize: dp(52), lineHeight: 1.15, letterSpacing: "-0.04em" }}
                    >
                        {header?.time}
                    </span>
                    {header?.period ? (
                        <span
                            className="font-medium uppercase"
                            style={{
                                marginLeft: dp(6),
                                marginBottom: dp(8),
                                fontSize: dp(15),
                                letterSpacing: "0.08em",
                                color: "rgb(255 255 255 / 0.7)"
                            }}
                        >
                            {header.period}
                        </span>
                    ) : null}
                    <span
                        className="bg-white/20"
                        style={{ width: dp(1), height: dp(26), margin: `0 ${dp(16)} ${dp(8)}` }}
                    />
                    <span
                        className="uppercase"
                        style={{
                            marginBottom: dp(9),
                            fontSize: dp(14),
                            letterSpacing: "0.14em",
                            color: "rgb(255 255 255 / 0.65)"
                        }}
                    >
                        {header?.date}
                    </span>
                </div>
                <div
                    className="absolute flex"
                    style={{ right: dp(56), top: dp(56), gap: dp(10) }}
                >
                    {pills.map(({ icon: Icon, label }) => (
                        <span
                            key={label}
                            className="flex items-center whitespace-nowrap font-medium"
                            style={{
                                height: dp(42),
                                gap: dp(9),
                                padding: `0 ${dp(20)} 0 ${dp(16)}`,
                                borderRadius: dp(21),
                                border: `${dp(1)} solid rgb(255 255 255 / 0.22)`,
                                backgroundImage:
                                    "linear-gradient(rgb(255 255 255 / 0.18), rgb(255 255 255 / 0.08))",
                                fontSize: dp(15)
                            }}
                        >
                            <Icon className="shrink-0" style={{ width: dp(20), height: dp(20) }} />
                            {label}
                        </span>
                    ))}
                </div>
                <p
                    className="absolute font-light"
                    style={{
                        left: dp(68),
                        top: dp(258),
                        fontSize: dp(48),
                        lineHeight: 1.15,
                        letterSpacing: "-0.02em"
                    }}
                >
                    {/* i18n-ignore an app's name */}
                    Netflix
                </p>
                <span
                    className="absolute"
                    style={{
                        left: dp(57.5),
                        top: dp(340),
                        width: dp(845),
                        height: dp(129),
                        borderRadius: dp(26),
                        background: "rgb(20 20 22 / 0.55)",
                        border: `${dp(1)} solid rgb(255 255 255 / 0.12)`
                    }}
                />
                {TV_DOCK.map(({ logo, background, width, white }, index) => (
                    <span
                        key={logo}
                        className="absolute grid place-items-center"
                        style={{
                            ...tvTile(index, 354),
                            background,
                            // The focused tile grows and wears a light ring.
                            ...(index === 0
                                ? {
                                      transform: "scale(1.1)",
                                      boxShadow: `0 0 0 ${dp(2.5)} rgb(255 255 255 / 0.85), 0 0 ${dp(14)} rgb(255 255 255 / 0.45)`
                                  }
                                : null)
                        }}
                    >
                        <img
                            src={publicAsset(`/logos/tv-apps/${logo}.svg`)}
                            alt=""
                            loading="lazy"
                            className={cn("object-contain", white && "brightness-0 invert")}
                            style={{ width: dp(width), height: dp(60) }}
                        />
                    </span>
                ))}
                {TV_NEXT_ROW.map((background, index) => (
                    <span
                        key={background}
                        className="absolute"
                        style={{ ...tvTile(index, 515), background }}
                    />
                ))}
            </Screen>
        </div>
    );
}
