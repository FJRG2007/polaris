"use client";

/**
 * How a picture is looked at: brightness, contrast, exposure, color and
 * sharpness, and pushing into it.
 *
 * Purely what this browser draws - a CSS and SVG filter over the element - so
 * nothing is ever sent to a camera or written into a file.
 */

import { Slider } from "@polaris/ui";
import { useCallback, useState, type ReactNode } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { RotateCcw, SlidersHorizontal, ZoomIn, ZoomOut } from "lucide-react";

export interface Adjustments {
    /** Added to every pixel, -0.5 to 0.5. */
    readonly brightness: number;
    /** 1 is as recorded. */
    readonly contrast: number;
    /** A multiplier on the light, the way exposure works. */
    readonly gain: number;
    readonly saturation: number;
    /** 0 is as recorded, 1 the strongest. */
    readonly sharpness: number;
}

export const NO_ADJUSTMENTS: Adjustments = {
    brightness: 0,
    contrast: 1,
    gain: 1,
    saturation: 1,
    sharpness: 0
};

const RANGES = {
    brightness: [-0.5, 0.5],
    contrast: [0.5, 2],
    gain: [0.5, 3],
    saturation: [0, 2],
    sharpness: [0, 1]
} as const satisfies Record<keyof Adjustments, readonly [number, number]>;

const KEYS = Object.keys(RANGES) as (keyof Adjustments)[];

/** A stored value, or nothing changed for anything that does not read back. */
export function parseAdjustments(raw: string | null): Adjustments {
    if (!raw) return NO_ADJUSTMENTS;
    try {
        const stored = JSON.parse(raw) as Partial<Record<keyof Adjustments, unknown>> | null;
        const next: Record<keyof Adjustments, number> = { ...NO_ADJUSTMENTS };
        for (const key of KEYS) {
            const value = stored?.[key];
            const [low, high] = RANGES[key];
            if (typeof value === "number" && Number.isFinite(value))
                next[key] = Math.min(high, Math.max(low, value));
        }
        return next;
    } catch {
        return NO_ADJUSTMENTS;
    }
}

const storageKey = (key: string) => `polaris:view:${key}`;

function read(key: string | undefined): Adjustments {
    if (!key || typeof window === "undefined") return NO_ADJUSTMENTS;
    try {
        return parseAdjustments(window.sessionStorage.getItem(storageKey(key)));
    } catch {
        return NO_ADJUSTMENTS;
    }
}

/** The adjustments of one picture, kept under `key` for as long as the tab is. */
export function useAdjustments(key: string | undefined) {
    const [held, setHeld] = useState(() => ({ key, value: read(key) }));
    if (held.key !== key) setHeld({ key, value: read(key) });
    const set = useCallback(
        (next: Adjustments) => {
            setHeld({ key, value: next });
            if (!key) return;
            try {
                window.sessionStorage.setItem(storageKey(key), JSON.stringify(next));
            } catch {
                // A browser refusing storage still adjusts, for as long as this is open.
            }
        },
        [key]
    );
    return [held.value, set] as const;
}

/** The CSS filter for these adjustments; `svgId` names the filter below. */
export function cssFilter(value: Adjustments, svgId: string): string | undefined {
    const parts: string[] = [];
    if (value.brightness !== 0 || value.sharpness !== 0) parts.push(`url(#${svgId})`);
    if (value.gain !== 1) parts.push(`brightness(${value.gain})`);
    if (value.contrast !== 1) parts.push(`contrast(${value.contrast})`);
    if (value.saturation !== 1) parts.push(`saturate(${value.saturation})`);
    return parts.length > 0 ? parts.join(" ") : undefined;
}

/** What CSS has no function for: a lift of every pixel and a sharpen. */
export function AdjustmentFilter({ id, value }: { id: string; value: Adjustments }): ReactNode {
    if (value.brightness === 0 && value.sharpness === 0) return null;
    const edge = -value.sharpness;
    const center = 1 + 4 * value.sharpness;
    return (
        <svg aria-hidden width="0" height="0" className="absolute">
            <filter id={id} colorInterpolationFilters="sRGB">
                <feComponentTransfer>
                    <feFuncR type="linear" slope="1" intercept={value.brightness} />
                    <feFuncG type="linear" slope="1" intercept={value.brightness} />
                    <feFuncB type="linear" slope="1" intercept={value.brightness} />
                </feComponentTransfer>
                {value.sharpness > 0 ? (
                    <feConvolveMatrix
                        order="3"
                        preserveAlpha="true"
                        kernelMatrix={`0 ${edge} 0 ${edge} ${center} ${edge} 0 ${edge} 0`}
                    />
                ) : null}
            </filter>
        </svg>
    );
}

const percent = (value: number) => `${Math.round(value * 100)}%`;
const signed = (value: number) => `${value > 0 ? "+" : ""}${Math.round(value * 100)}`;

const TOOL =
    "relative inline-flex size-8 shrink-0 items-center justify-center rounded-md bg-black/60 text-white hover:bg-black/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary";

/** The button over a picture, and the panel it opens. */
export function AdjustmentPanel({
    value,
    onChange,
    zoomed,
    onZoomIn,
    onZoomOut,
    onReset
}: {
    value: Adjustments;
    onChange: (next: Adjustments) => void;
    zoomed: boolean;
    onZoomIn: () => void;
    onZoomOut: () => void;
    onReset: () => void;
}): ReactNode {
    const t = useTranslations("components");
    const [open, setOpen] = useState(false);
    const changed = zoomed || KEYS.some((key) => value[key] !== NO_ADJUSTMENTS[key]);
    const tool = (label: string, icon: ReactNode, onClick: () => void, className = "") => (
        <button
            type="button"
            className={`${TOOL} ${className}`}
            aria-label={label}
            title={label}
            onClick={onClick}
        >
            {icon}
        </button>
    );

    return (
        // Its own keys and presses: the player around it must not take an arrow
        // meant for a slider, nor a press for play.
        <div
            data-player-tool=""
            className="absolute end-2 top-2 z-10 flex max-h-[calc(100%-1rem)] max-w-[calc(100%-1rem)] flex-col items-end gap-1"
            onClick={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => {
                event.stopPropagation();
                if (event.key === "Escape") setOpen(false);
            }}
        >
            <button
                type="button"
                className={TOOL}
                aria-expanded={open}
                aria-label={t("player.adjust")}
                title={t("player.adjust")}
                onClick={() => setOpen((was) => !was)}
            >
                <SlidersHorizontal className="size-4 shrink-0" />
                {changed ? (
                    <span className="absolute end-1 top-1 size-1.5 rounded-full bg-primary" />
                ) : null}
            </button>
            {open ? (
                <div className="flex min-h-0 w-56 max-w-full flex-col gap-2 overflow-y-auto overscroll-contain rounded-md border border-border bg-background p-3 text-foreground shadow-lg">
                    {KEYS.map((key) => {
                        const [low, high] = RANGES[key];
                        const label = t(`player.${key}`);
                        return (
                            <label key={key} className="flex min-w-0 flex-col gap-1 text-xs">
                                {label}
                                <Slider
                                    value={value[key]}
                                    min={low}
                                    max={high}
                                    step={0.05}
                                    aria-label={label}
                                    format={key === "brightness" ? signed : percent}
                                    onValueChange={(next) => onChange({ ...value, [key]: next })}
                                />
                            </label>
                        );
                    })}
                    <div className="flex items-center gap-1">
                        {tool(t("player.zoomOut"), <ZoomOut className="size-4 shrink-0" />, onZoomOut)}
                        {tool(t("player.zoomIn"), <ZoomIn className="size-4 shrink-0" />, onZoomIn)}
                        {tool(t("player.reset"), <RotateCcw className="size-4 shrink-0" />, onReset, "ms-auto")}
                    </div>
                </div>
            ) : null}
        </div>
    );
}
