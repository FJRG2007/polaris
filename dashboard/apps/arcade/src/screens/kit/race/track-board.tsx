"use client";

/**
 * The board of any race game: the game brings its drawing and where each place
 * of the track is, and this puts the pawns on it, walks the one that moved and
 * lays a control over those that can be pressed.
 */

import { PAWN_COLORS, Pawn } from "./pawn";
import { BoardBox } from "../board-box";
import { useEffect, useState, type ReactNode } from "react";

const HOP_MS = 110;

export interface Spot {
    readonly x: number;
    readonly y: number;
    /** The way the square's long side runs, in radians; level where left out. */
    readonly angle?: number;
}

/** What a race game's board is, in its own units. */
export interface RaceArt {
    readonly width: number;
    readonly height: number;
    readonly pawnSize: number;
    readonly scene: ReactNode;
    /** Where `progress` of a color's pawn is drawn. */
    readonly spot: (color: number, pawn: number, progress: number) => Spot;
}

export interface TrackPawn {
    readonly seat: number;
    readonly pawn: number;
    readonly color: number;
    readonly progress: number;
    /** Said by the control over it, where it can be pressed. */
    readonly label?: string;
    readonly onPress?: () => void;
}

type Placed = TrackPawn & Spot & { readonly moving?: boolean };

/** Those sharing a place are drawn side by side, along their square. One still on
 *  its way passes through without pushing anyone aside. */
export function spread(art: Pick<RaceArt, "pawnSize">, pawns: readonly Placed[]): Placed[] {
    const key = (each: Spot) => `${Math.round(each.x)}:${Math.round(each.y)}`;
    return pawns.map((each) => {
        if (each.moving) return each;
        const here = pawns.filter((other) => !other.moving && key(other) === key(each));
        if (here.length < 2) return each;
        const far = (here.indexOf(each) - (here.length - 1) / 2) * art.pawnSize * 0.7;
        const angle = each.angle ?? 0;
        return { ...each, x: each.x + far * Math.cos(angle), y: each.y + far * Math.sin(angle) };
    });
}

/** How far along its trail the moving pawn has got. */
function useWalk(stamp: string, length: number): number {
    const [walk, setWalk] = useState({ stamp, at: length });
    if (walk.stamp !== stamp) {
        const still = Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
        setWalk({ stamp, at: still ? length : 0 });
    }
    useEffect(() => {
        if (walk.at >= length - 1) return;
        const timer = setTimeout(() => setWalk({ stamp: walk.stamp, at: walk.at + 1 }), HOP_MS);
        return () => clearTimeout(timer);
    }, [walk, length]);
    return Math.min(walk.at, length - 1);
}

export function TrackBoard({
    art,
    pawns,
    moved,
    targets = [],
    label
}: {
    art: RaceArt;
    pawns: readonly TrackPawn[];
    /** The pawn moved last and the progresses it stepped through. */
    moved: {
        seat: number;
        pawn: number;
        trail: readonly number[];
        stamp: string;
        /** The pawn it captured, which stays on the square until it is reached. */
        captured?: { seat: number; pawn: number } | null;
    } | null;
    /** Where each pawn that may be moved would end up. */
    targets?: readonly (Spot & { readonly color: number })[];
    label: string;
}) {
    const trail = moved?.trail ?? [];
    const at = useWalk(moved?.stamp ?? "", trail.length);
    const arriving = trail.length > 0 && at < trail.length - 1;
    const mover = moved && pawns.find((each) => each.seat === moved.seat && each.pawn === moved.pawn);
    const placed = spread(
        art,
        pawns.map((each) => {
            const walking = moved?.seat === each.seat && moved.pawn === each.pawn && trail.length > 0;
            const progress = walking ? trail[at]! : each.progress;
            // A captured pawn waits on the square until the capturer lands on it
            const victim =
                arriving &&
                mover &&
                moved?.captured?.seat === each.seat &&
                moved.captured.pawn === each.pawn;
            if (victim)
                return { ...each, ...art.spot(mover.color, mover.pawn, trail.at(-1)!), moving: true };
            const moving = walking && arriving;
            return { ...each, ...art.spot(each.color, each.pawn, progress), moving };
        })
    );
    const first = placed.find((each) => each.onPress);
    const percent = (part: number, whole: number) => `${(part / whole) * 100}%`;
    // Big enough for a thumb even where the squares are not
    const size = art.pawnSize * 1.5;
    return (
        <BoardBox ratio={art.width / art.height}>
            <svg viewBox={`0 0 ${art.width} ${art.height}`} aria-hidden className="block h-full w-full">
                {art.scene}
                {targets.map((to, index) => (
                    <circle
                        key={index}
                        data-target-square
                        cx={to.x}
                        cy={to.y}
                        r={art.pawnSize * 0.55}
                        fill={PAWN_COLORS[to.color]}
                        fillOpacity="0.25"
                        stroke="#0f172a"
                        strokeWidth="4"
                        strokeDasharray="9 7"
                    />
                ))}
                {placed.map((each) => (
                    <Pawn
                        key={`${each.seat}-${each.pawn}`}
                        color={each.color}
                        x={each.x}
                        y={each.y}
                        size={art.pawnSize}
                        glow={Boolean(each.onPress)}
                        walking={moved?.seat === each.seat && moved.pawn === each.pawn}
                    />
                ))}
            </svg>
            <div role="group" aria-label={label} className="absolute inset-0">
                {placed
                    .filter((each) => each.onPress)
                    .map((each) => (
                        <button
                            key={`${each.seat}-${each.pawn}`}
                            type="button"
                            data-quiet
                            data-pawn={`${each.seat}-${each.pawn}`}
                            data-cursor={each === first || undefined}
                            aria-label={each.label}
                            onClick={each.onPress}
                            className="absolute min-w-0 cursor-pointer rounded-full bg-transparent p-0 outline-none hover:bg-white/20 focus-visible:ring-4 focus-visible:ring-white"
                            style={{
                                left: percent(each.x - size / 2, art.width),
                                top: percent(each.y - size / 2, art.height),
                                width: percent(size, art.width),
                                height: percent(size, art.height)
                            }}
                        />
                    ))}
            </div>
        </BoardBox>
    );
}
