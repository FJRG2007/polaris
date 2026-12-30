"use client";

/** The trivia wheel and what it is played for: the spinning wheel, the tokens
 *  a side holds and the sides' standings. */

import { cn } from "@polaris/ui";
import { useArcadeT } from "../i18n";
import { playSound } from "../kit/audio";
import { useEffect, useState } from "react";
import { SPIN_MS, type Category } from "../../lib/party/trivia/options";
import type { SideView, TriviaView } from "../../lib/party/trivia/play";
import { Clapperboard, FlaskConical, Globe2, Landmark, Lightbulb, PenLine, Trophy } from "lucide-react";

/** Each category has a color and a drawing, so none is told by color alone. */
export const CATEGORY_STYLES: Readonly<Record<Category, { color: string; icon: typeof Globe2 }>> = {
    geography: { color: "#0369a1", icon: Globe2 },
    history: { color: "#a16207", icon: Landmark },
    science: { color: "#15803d", icon: FlaskConical },
    sports: { color: "#c2410c", icon: Trophy },
    entertainment: { color: "#be185d", icon: Clapperboard },
    general: { color: "#6d28d9", icon: Lightbulb },
    custom: { color: "#0f766e", icon: PenLine }
};

/** A slice of a circle of radius `r` around the origin, clockwise from the top. */
function slice(index: number, count: number, r: number): string {
    if (count === 1) return `M0 ${-r}A${r} ${r} 0 1 1 0 ${r}A${r} ${r} 0 1 1 0 ${-r}Z`;
    const point = (at: number) => {
        const angle = (at / count) * 2 * Math.PI;
        return `${(r * Math.sin(angle)).toFixed(2)} ${(-r * Math.cos(angle)).toFixed(2)}`;
    };
    return `M0 0L${point(index)}A${r} ${r} 0 0 1 ${point(index + 1)}Z`;
}

/** The turn that leaves slice `index` under the pointer, after `turns` whole ones. */
export const restingAngle = (index: number, count: number, turns: number): number =>
    turns * 360 + 360 - ((index + 0.5) * 360) / count;

/** Ticks as the slices go by, further apart as the wheel slows. */
const TICKS_AT = [0, 90, 180, 280, 390, 510, 650, 810, 1000, 1230, 1520, 1900];

export function TriviaWheel({
    categories,
    category,
    round
}: {
    categories: readonly Category[];
    category: Category;
    round: number;
}) {
    const t = useArcadeT();
    const [angle, setAngle] = useState(0);
    const landed = Math.max(0, categories.indexOf(category));
    useEffect(() => {
        // The next frame, so the wheel is drawn before it is set turning
        const frame = requestAnimationFrame(() =>
            setAngle(restingAngle(landed, categories.length, 4 * (round + 1)))
        );
        const ticks = TICKS_AT.map((at) => setTimeout(() => playSound("tick"), at));
        return () => {
            cancelAnimationFrame(frame);
            ticks.forEach(clearTimeout);
        };
    }, [landed, categories.length, round]);
    return (
        <div className="flex w-full flex-col items-center gap-3">
            <svg
                viewBox="-110 -118 220 228"
                role="img"
                aria-label={t("party.trivia.spinning")}
                className="h-auto w-full max-w-xs"
            >
                <g
                    className="motion-reduce:!transition-none"
                    style={{
                        transform: `rotate(${angle}deg)`,
                        transition: `transform ${SPIN_MS - 500}ms cubic-bezier(0.15, 0.6, 0.1, 1)`
                    }}
                >
                    {categories.map((each, index) => {
                        const { color, icon: Icon } = CATEGORY_STYLES[each];
                        const turn = ((index + 0.5) * 360) / categories.length;
                        return (
                            <g key={each} data-category={each}>
                                <path
                                    d={slice(index, categories.length, 100)}
                                    fill={color}
                                    stroke="#ffffff"
                                    strokeWidth="2"
                                />
                                <Icon
                                    x={-13}
                                    y={-82}
                                    width={26}
                                    height={26}
                                    color="#ffffff"
                                    transform={`rotate(${turn})`}
                                    aria-hidden
                                />
                            </g>
                        );
                    })}
                    <circle r="18" fill="#ffffff" />
                    <circle r="9" fill="#1f2937" />
                </g>
                <path
                    d="M-11 -114h22l-11 24z"
                    fill="#facc15"
                    stroke="#1f2937"
                    strokeWidth="2.5"
                    strokeLinejoin="round"
                />
            </svg>
            <p className="text-sm text-muted-foreground">{t("party.trivia.spinning")}</p>
        </div>
    );
}

export function CategoryBadge({ category }: { category: Category }) {
    const t = useArcadeT();
    const { color, icon: Icon } = CATEGORY_STYLES[category];
    return (
        <span
            className="kit-pop flex max-w-full items-center gap-2 rounded-full px-4 py-1.5 font-semibold"
            style={{ background: color, color: "#ffffff" }}
        >
            <Icon className="h-5 w-5 shrink-0" aria-hidden />
            <span className="min-w-0 truncate">{t(`party.trivia.categories.${category}`)}</span>
        </span>
    );
}

/** One wedge a category, filled where the side holds its token. */
function Tokens({
    categories,
    held
}: {
    categories: readonly Category[];
    held: readonly Category[];
}) {
    const t = useArcadeT();
    const label = t("party.trivia.tokens", { count: held.length, total: categories.length });
    return (
        <svg viewBox="-11 -11 22 22" role="img" aria-label={label} className="h-8 w-8 shrink-0">
            <title>{label}</title>
            {categories.map((category, index) => (
                <path
                    key={category}
                    d={slice(index, categories.length, 10)}
                    fill={held.includes(category) ? CATEGORY_STYLES[category].color : "transparent"}
                    stroke="currentColor"
                    strokeOpacity="0.4"
                />
            ))}
        </svg>
    );
}

export function useSideName(): (side: SideView) => string {
    const t = useArcadeT();
    return (side) =>
        side.team === null ? side.name : t("party.trivia.team", { number: side.team });
}

export function TriviaStandings({
    trivia,
    tokens,
    final
}: {
    trivia: TriviaView;
    /** Whether tokens are what is played for. */
    tokens: boolean;
    final: boolean;
}) {
    const t = useArcadeT();
    const name = useSideName();
    const [first] = trivia.sides;
    const tied = first
        ? trivia.sides.filter(
              (side) =>
                  side.score === first.score &&
                  (!tokens || side.tokens.length === first.tokens.length)
          )
        : [];
    return (
        <div className="flex w-full max-w-md shrink-0 flex-col gap-2">
            <h2 className="kit-slide text-center text-2xl font-bold">
                {final ? t("party.finalResults") : t("party.leaderboard")}
            </h2>
            {final && first && (
                <p className="kit-pop break-words text-center text-lg font-semibold">
                    {tied.length > 1
                        ? t("party.draw")
                        : t("party.wins", { name: name(first) })}
                </p>
            )}
            <ol className="flex flex-col gap-1">
                {trivia.sides.slice(0, 10).map((side, index) => (
                    <li
                        key={side.id}
                        className={cn(
                            "kit-rise flex min-w-0 items-center gap-3 rounded-md border border-border bg-background px-3 py-2",
                            side.id === trivia.yourSide && "bg-muted",
                            side.id === trivia.turnSide && !final && "border-primary"
                        )}
                        style={{ animationDelay: `${index * 60}ms` }}
                    >
                        <span className="w-6 shrink-0 tabular-nums">{index + 1}</span>
                        <span className="flex min-w-0 flex-1 flex-col">
                            <span className="truncate" title={name(side)}>
                                {name(side)}
                            </span>
                            {side.team !== null && (
                                <span
                                    className="truncate text-xs text-muted-foreground"
                                    title={side.name}
                                >
                                    {side.name}
                                </span>
                            )}
                        </span>
                        {tokens && <Tokens categories={trivia.categories} held={side.tokens} />}
                        <span className="shrink-0 tabular-nums">{side.score}</span>
                    </li>
                ))}
            </ol>
        </div>
    );
}
