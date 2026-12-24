"use client";

/** What makes a slide more than words: faces, artwork, app logos and big figures. */

import { cn } from "@polaris/ui";
import { Avatar } from "@/components/avatar";
import type { LucideIcon } from "lucide-react";
import { useEffect, useRef } from "react";
import { PolarisAppIcon } from "@/components/polaris-app-icon";

/** A number that counts up to itself; the finished figure where motion is not wanted. */
export function CountUp({ value, format }: { value: number; format: (value: number) => string }) {
    const shown = useRef<HTMLSpanElement>(null);
    const final = format(value);
    useEffect(() => {
        const motion = window.matchMedia?.("(prefers-reduced-motion: no-preference)").matches;
        const text = shown.current?.firstChild;
        if (!motion || !text) return;
        let frame = 0;
        const start = performance.now();
        const draw = (now: number): void => {
            const done = Math.min(1, (now - start) / 1200);
            // The text node React made, so React still knows it on the next render.
            text.nodeValue = done === 1 ? final : format(Math.round(value * (1 - (1 - done) ** 3)));
            if (done < 1) frame = requestAnimationFrame(draw);
        };
        frame = requestAnimationFrame(draw);
        return () => {
            cancelAnimationFrame(frame);
            text.nodeValue = final;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps -- `format` is made anew each render
    }, [value, final]);
    return (
        <span ref={shown} className="tabular-nums">
            {final}
        </span>
    );
}

/** A large mark on a tilted glass tile, for a slide whose figure has no face. */
export function Emblem({ icon: Icon }: { icon: LucideIcon }) {
    return (
        <span
            aria-hidden
            className="recap-flip flex size-24 shrink-0 items-center justify-center rounded-3xl bg-white/15 shadow-2xl shadow-black/40"
        >
            <Icon className="size-12" />
        </span>
    );
}

export interface Face {
    readonly name: string;
    /** An account, whose photo chat draws too. Unset for what has no account. */
    readonly id?: string | null;
    readonly image?: string | null;
    /** A rounded square: artwork and places, not people. */
    readonly square?: boolean;
    /** Drawn instead of a picture, such as an emoji. */
    readonly mark?: string;
}

/** The app's avatar: the photo where there is one, the initials otherwise. */
function Picture({ face, size }: { face: Face; size: number }) {
    if (face.mark !== undefined)
        return (
            <span
                aria-hidden
                className="flex shrink-0 items-center justify-center leading-none"
                style={{ width: size, height: size, fontSize: size * 0.7 }}
            >
                {face.mark}
            </span>
        );
    return (
        <Avatar
            person={{ id: face.id ?? null, name: face.name, image: face.image ?? undefined }}
            size={size}
            square={face.square}
            status={false}
        />
    );
}

export interface RankedRow {
    readonly name: string;
    /** A line of its own under the name, cut off when it is long. */
    readonly detail?: string;
    /** A short figure at the end of the row, never cut off. */
    readonly value?: string;
    readonly face: Face;
}

function Words({ row, large }: { row: RankedRow; large?: boolean }) {
    return (
        <span className={cn("flex min-w-0 flex-col", large ? "w-full items-center" : "flex-1")}>
            <span
                className={
                    row.face.mark === undefined
                        ? cn("max-w-full truncate font-semibold", large ? "text-2xl" : "text-lg")
                        : "sr-only"
                }
                title={row.name}
            >
                {row.name}
            </span>
            {row.detail ? (
                <span className="max-w-full truncate text-sm text-white/70" title={row.detail}>
                    {row.detail}
                </span>
            ) : null}
        </span>
    );
}

/** A ranking: its first entry large and flipping in, the rest arriving one by one. */
export function Ranked({ rows }: { rows: readonly RankedRow[] }) {
    const [first, ...rest] = rows;
    if (!first) return null;
    return (
        <ol className="flex w-full min-w-0 flex-col gap-2 text-start">
            <li className="recap-flip flex min-w-0 flex-col items-center gap-2 rounded-3xl bg-white/15 px-4 py-4 text-center shadow-2xl shadow-black/30">
                <span className="relative inline-flex">
                    <Picture face={first.face} size={112} />
                    <span className="absolute -bottom-2 -end-2 flex size-9 items-center justify-center rounded-full bg-white text-lg font-extrabold text-[#120f24]">
                        1
                    </span>
                </span>
                <Words row={first} large />
                {first.value ? <span className="text-sm text-white/80">{first.value}</span> : null}
            </li>
            {rest.map((row, index) => (
                <li
                    key={`${index}-${row.name}`}
                    className="recap-row flex min-w-0 items-center gap-3 rounded-2xl bg-white/10 px-4 py-2"
                    style={{ animationDelay: `${0.35 + index * 0.1}s` }}
                >
                    <span className="w-6 shrink-0 text-2xl font-extrabold text-white/60">
                        {index + 2}
                    </span>
                    <Picture face={row.face} size={44} />
                    <Words row={row} />
                    {row.value ? (
                        <span className="shrink-0 text-sm text-white/70">{row.value}</span>
                    ) : null}
                </li>
            ))}
        </ol>
    );
}

export interface Total {
    readonly label: string;
    readonly count: number;
    readonly value: string;
    /** The Polaris app the figure came out of, drawn with its logo. */
    readonly app?: string;
    readonly icon?: LucideIcon;
}

export function Totals({
    rows,
    format
}: {
    rows: readonly Total[];
    format: (value: number) => string;
}) {
    return (
        <dl className="grid w-full grid-cols-2 gap-2">
            {rows.map((row, index) => (
                <div
                    key={row.label}
                    className="recap-row flex min-w-0 flex-col-reverse items-center rounded-2xl bg-white/10 px-3 py-4 last:odd:col-span-2"
                    style={{ animationDelay: `${index * 0.1}s` }}
                >
                    <dt className="text-xs text-white/70">{row.label}</dt>
                    <dd className="flex min-w-0 flex-col items-center gap-2 break-words text-3xl font-extrabold">
                        {row.app ? <PolarisAppIcon appId={row.app} size={36} /> : null}
                        {row.icon ? <row.icon className="size-8 text-white/80" aria-hidden /> : null}
                        <CountUp value={row.count} format={format} />
                    </dd>
                </div>
            ))}
        </dl>
    );
}
