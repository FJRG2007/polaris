"use client";

/**
 * The tiles an air conditioner's panel is made of, as in its maker's app: the
 * wind direction, each position with an arrow that points where it blows, and
 * the extras, each an icon that reads as pressed while it is on.
 *
 * Both are grids that take as many columns as there is room for, so nothing
 * runs off a narrow panel and a long label wraps inside its tile.
 */

import { cn } from "@polaris/ui";
import type { LucideIcon } from "lucide-react";
import * as kinds from "../../lib/device-kinds";
import {
    ArrowDown,
    ArrowLeftRight,
    ArrowRight,
    ArrowUpDown,
    CircleOff,
    HeartPulse,
    Leaf,
    Lightbulb,
    Moon,
    ThermometerSnowflake,
    ThermometerSun,
    Fan,
    VolumeX,
    Wind,
    Zap
} from "lucide-react";

export const OPTION_ICONS: Readonly<Record<kinds.ClimateOption, LucideIcon>> = {
    swing: ArrowUpDown,
    turbo: Zap,
    quiet: VolumeX,
    eco: Leaf,
    light: Lightbulb,
    xfan: Fan,
    health: HeartPulse,
    sleep: Moon,
    frost: ThermometerSnowflake,
    air: Wind,
    fahrenheit: ThermometerSun
};

/** How far the arrow of a held position turns: from pointing sideways for the
 *  vertical axis, from pointing down for the horizontal one. A sweep around one
 *  place takes that place's angle. */
const TURN: Readonly<Partial<Record<kinds.ClimatePosition, number>>> = {
    top: -40,
    upper: -20,
    middle: 0,
    lower: 25,
    bottom: 50,
    "swing-top": -40,
    "swing-upper": -20,
    "swing-middle": 0,
    "swing-lower": 25,
    "swing-bottom": 50,
    left: 45,
    "center-left": 22,
    center: 0,
    "center-right": -22,
    right: -45
};

function PositionIcon({
    axis,
    position
}: {
    axis: kinds.ClimateAxis;
    position: kinds.ClimatePosition;
}) {
    const vertical = axis === "vertical";
    const size = "size-5 shrink-0";
    if (position === "off") return <CircleOff className={size} aria-hidden="true" />;
    if (position === "swing") {
        const Sweep = vertical ? ArrowUpDown : ArrowLeftRight;
        return <Sweep className={size} aria-hidden="true" />;
    }
    const Arrow = vertical ? ArrowRight : ArrowDown;
    return (
        <span className="relative inline-flex shrink-0" aria-hidden="true">
            <Arrow className={size} style={{ transform: `rotate(${TURN[position] ?? 0}deg)` }} />
            {/* Sweeping around a place rather than holding it. */}
            {kinds.sweeping(position) && <span className="absolute -end-2 text-xs">~</span>}
        </span>
    );
}

export function Tile({
    pressed,
    disabled,
    label,
    name,
    icon,
    onPress
}: {
    pressed: boolean;
    disabled: boolean;
    label: string;
    /** What it is called aloud, where the label alone does not say enough. */
    name: string;
    icon: React.ReactNode;
    onPress: () => void;
}) {
    return (
        <button
            type="button"
            aria-pressed={pressed}
            aria-label={name}
            disabled={disabled}
            onClick={onPress}
            className={cn(
                "flex min-h-16 min-w-0 flex-col items-center justify-center gap-1 rounded-xl border px-1 py-2 text-center text-xs font-medium leading-tight transition-colors duration-fast disabled:pointer-events-none disabled:opacity-50",
                pressed
                    ? "border-border-strong bg-card-hover text-foreground"
                    : "border-border text-muted-foreground hover:text-foreground"
            )}
        >
            {icon}
            <span className="max-w-full break-words">{label}</span>
        </button>
    );
}

export const TILE_GRID = "grid grid-cols-[repeat(auto-fill,minmax(5rem,1fr))] gap-2";

/** One axis of wind direction: every position the unit takes, one chosen. */
export function DirectionPicker({
    axis,
    value,
    disabled,
    legend,
    name,
    positionText,
    onPick
}: {
    axis: kinds.ClimateAxis;
    value: kinds.ClimatePosition | null;
    disabled: boolean;
    legend: string;
    name: string;
    positionText: (position: kinds.ClimatePosition) => string;
    onPick: (position: kinds.ClimatePosition) => void;
}) {
    return (
        <fieldset className="flex min-w-0 flex-col" aria-label={name}>
            <legend className="mb-1 text-xs text-muted-foreground">{legend}</legend>
            <div className={TILE_GRID}>
                {kinds.climatePositions(axis).map((position) => (
                    <Tile
                        key={position}
                        pressed={value === position}
                        disabled={disabled}
                        label={positionText(position)}
                        name={positionText(position)}
                        icon={<PositionIcon axis={axis} position={position} />}
                        onPress={() => {
                            if (position !== value) onPick(position);
                        }}
                    />
                ))}
            </div>
        </fieldset>
    );
}

/** The speed's strength as bars, so five speeds read apart at a glance. */
export function SpeedBars({ level }: { level: number }) {
    return (
        <svg viewBox="0 0 20 20" className="size-5 shrink-0" aria-hidden="true">
            {[1, 2, 3, 4, 5].map((bar) => (
                <rect
                    key={bar}
                    x={(bar - 1) * 4 + 0.5}
                    y={17 - bar * 3}
                    width="3"
                    height={bar * 3}
                    rx="1"
                    className="fill-current"
                    opacity={bar <= level ? 1 : 0.25}
                />
            ))}
        </svg>
    );
}
