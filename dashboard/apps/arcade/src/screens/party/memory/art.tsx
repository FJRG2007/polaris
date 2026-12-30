/** The pictures of the four decks of Twin cards, drawn for the game in a 100 by
 *  100 box. A card's face is its index in its deck. */

import type { ReactNode } from "react";
import type { MemoryTheme } from "../../../lib/party/memory/rules";

type Ears = "point" | "round" | "long" | "floppy" | "tuft" | "none";
type Nose = "snout" | "beak" | "nose" | "frog";

/** head color, ear kind, inner color, nose, and what else marks the animal */
type Animal = readonly [string, Ears, string, Nose, ("mask" | "stripes" | "mane" | "patch")?];

const ANIMALS: readonly Animal[] = [
    ["#ea580c", "point", "#fff7ed", "nose"], // fox
    ["#9ca3af", "point", "#f9a8d4", "nose"], // cat
    ["#b45309", "floppy", "#78350f", "nose"], // dog
    ["#92400e", "round", "#fcd34d", "snout"], // bear
    ["#f8fafc", "round", "#111827", "nose", "patch"], // panda
    ["#d1d5db", "long", "#f9a8d4", "nose"], // rabbit
    ["#f59e0b", "round", "#b45309", "nose", "mane"], // lion
    ["#f97316", "round", "#fde68a", "nose", "stripes"], // tiger
    ["#4ade80", "none", "#166534", "frog"], // frog
    ["#a16207", "tuft", "#fde68a", "beak"], // owl
    ["#1f2937", "none", "#f8fafc", "beak", "patch"], // penguin
    ["#facc15", "none", "#f97316", "beak"], // chick
    ["#f9a8d4", "point", "#db2777", "snout"], // pig
    ["#f8fafc", "floppy", "#111827", "snout", "patch"], // cow
    ["#64748b", "round", "#e2e8f0", "nose"], // koala
    ["#78716c", "round", "#d6d3d1", "nose", "mask"], // raccoon
    ["#a8a29e", "round", "#f9a8d4", "nose"], // mouse
    ["#a16207", "round", "#fcd34d", "nose", "mask"] // monkey
];

function animal(index: number): ReactNode {
    const [head, ears, inner, nose, mark] = ANIMALS[index]!;
    const pair = (draw: (side: 1 | -1) => ReactNode) => [draw(-1), draw(1)];
    const at = (side: number, x: number) => 50 + side * x;
    const big = index === 16;
    return (
        <g>
            {mark === "mane" && <circle cx="50" cy="54" r="42" fill="#c2410c" />}
            {pair((side) => (
                <g key={side}>
                    {ears === "point" && (
                        <>
                            <path
                                d={`M${at(side, 36)} 46 L${at(side, 33)} 8 L${at(side, 8)} 26 Z`}
                                fill={head}
                            />
                            <path
                                d={`M${at(side, 30)} 36 L${at(side, 29)} 18 L${at(side, 16)} 27 Z`}
                                fill={inner}
                            />
                        </>
                    )}
                    {ears === "round" && (
                        <>
                            <circle cx={at(side, 28)} cy="26" r={big ? 20 : 14} fill={head} />
                            <circle cx={at(side, 28)} cy="26" r={big ? 12 : 7} fill={inner} />
                        </>
                    )}
                    {ears === "long" && (
                        <>
                            <ellipse cx={at(side, 16)} cy="22" rx="10" ry="22" fill={head} />
                            <ellipse cx={at(side, 16)} cy="22" rx="4" ry="15" fill={inner} />
                        </>
                    )}
                    {ears === "tuft" && (
                        <path d={`M${at(side, 32)} 40 L${at(side, 36)} 12 L${at(side, 10)} 28 Z`} fill={head} />
                    )}
                </g>
            ))}
            <ellipse cx="50" cy="56" rx="34" ry="32" fill={head} />
            {ears === "floppy" &&
                pair((side) => (
                    <ellipse
                        key={side}
                        cx={at(side, 34)}
                        cy="48"
                        rx="10"
                        ry="20"
                        fill={inner}
                        transform={`rotate(${-side * 20} ${at(side, 34)} 48)`}
                    />
                ))}
            {mark === "stripes" && (
                <path d="M50 26 v12 M38 28 l4 10 M62 28 l-4 10 M18 56 h10 M82 56 h-10" stroke="#431407" strokeWidth="4" strokeLinecap="round" />
            )}
            {mark === "mask" &&
                pair((side) => <ellipse key={side} cx={at(side, 13)} cy="50" rx="13" ry="11" fill={inner} />)}
            {mark === "patch" &&
                pair((side) => (
                    <ellipse key={side} cx={at(side, 14)} cy="50" rx="11" ry="13" fill={inner} />
                ))}
            {nose === "frog" &&
                pair((side) => <circle key={side} cx={at(side, 18)} cy="28" r="12" fill={head} />)}
            {pair((side) => (
                <g key={side}>
                    <circle cx={at(side, 14)} cy={nose === "frog" ? 28 : 50} r="6" fill="#f8fafc" />
                    <circle cx={at(side, 14)} cy={nose === "frog" ? 28 : 50} r="3.5" fill="#0f172a" />
                </g>
            ))}
            {nose === "snout" && (
                <>
                    <ellipse cx="50" cy="70" rx="17" ry="12" fill="#fda4af" />
                    <circle cx="44" cy="70" r="3" fill="#881337" />
                    <circle cx="56" cy="70" r="3" fill="#881337" />
                </>
            )}
            {nose === "beak" && <path d="M40 62 h20 L50 76 Z" fill="#f97316" />}
            {nose === "nose" && (
                <>
                    <ellipse cx="50" cy="64" rx="6" ry="4.5" fill="#0f172a" />
                    <path d="M50 68 q-4 9 -11 6 M50 68 q4 9 11 6" fill="none" stroke="#0f172a" strokeWidth="2.5" strokeLinecap="round" />
                </>
            )}
            {nose === "frog" && (
                <path d="M30 66 q20 16 40 0" fill="none" stroke="#14532d" strokeWidth="4" strokeLinecap="round" />
            )}
        </g>
    );
}

const line = (color: string, width = 6) => ({
    fill: "none",
    stroke: color,
    strokeWidth: width,
    strokeLinecap: "round" as const
});

const FOOD: readonly ReactNode[] = [
    // apple
    <g key="0">
        <path d="M50 30 C20 14 8 52 24 76 C34 92 44 88 50 84 C56 88 66 92 76 76 C92 52 80 14 50 30Z" fill="#ef4444" />
        <path d="M50 30 q0-14 8-18" {...line("#78350f")} />
        <ellipse cx="66" cy="18" rx="11" ry="6" fill="#22c55e" />
    </g>,
    // banana
    <g key="1">
        <path d="M18 30 C24 74 58 92 88 68 C62 72 40 60 34 24 Z" fill="#facc15" />
        <path d="M34 24 l-6-10 -10 16" fill="#a16207" />
    </g>,
    // cherries
    <g key="2">
        <path d="M32 66 Q40 30 68 14 M68 66 Q70 40 68 14" {...line("#15803d", 5)} />
        <circle cx="30" cy="72" r="17" fill="#dc2626" />
        <circle cx="70" cy="72" r="17" fill="#b91c1c" />
    </g>,
    // carrot
    <g key="3">
        <path d="M70 34 C76 50 40 80 14 90 C22 64 50 24 66 30Z" fill="#f97316" />
        <path d="M68 32 l6-22 M70 34 l20-12 M70 36 l22 4" {...line("#22c55e", 8)} />
    </g>,
    // watermelon
    <g key="4">
        <path d="M8 36 H92 A42 42 0 0 1 8 36Z" fill="#16a34a" />
        <path d="M16 36 H84 A34 34 0 0 1 16 36Z" fill="#f43f5e" />
        <path d="M34 46 v5 M50 54 v5 M66 46 v5" {...line("#111827", 5)} />
    </g>,
    // grapes
    <g key="5" fill="#8b5cf6">
        {[
            [32, 34],
            [50, 34],
            [68, 34],
            [41, 50],
            [59, 50],
            [50, 66]
        ].map(([cx, cy]) => (
            <circle key={`${cx}-${cy}`} cx={cx} cy={cy} r="11" />
        ))}
        <path d="M50 24 v-12 h14" {...line("#15803d")} />
    </g>,
    // strawberry
    <g key="6">
        <path d="M50 90 C20 72 8 40 28 30 C40 24 60 24 72 30 C92 40 80 72 50 90Z" fill="#e11d48" />
        <path d="M28 30 l14-2 8-16 8 16 14 2 -14 8 h-16Z" fill="#22c55e" />
        <path d="M36 48 v3 M50 60 v3 M64 48 v3 M44 72 v3 M58 72 v3" {...line("#fde68a", 4)} />
    </g>,
    // bread
    <g key="7">
        <path d="M16 44 C10 22 36 16 50 20 C64 16 90 22 84 44 V82 H16Z" fill="#d97706" />
        <path d="M24 46 C20 30 40 26 50 30 C60 26 80 30 76 46 V74 H24Z" fill="#fde68a" />
    </g>,
    // cheese
    <g key="8">
        <path d="M10 58 L84 24 L90 58 V82 H10Z" fill="#fbbf24" />
        <path d="M10 58 H90" {...line("#d97706", 3)} />
        <circle cx="34" cy="70" r="7" fill="#d97706" />
        <circle cx="66" cy="68" r="5" fill="#d97706" />
    </g>,
    // egg
    <g key="9">
        <path d="M20 40 C30 12 70 18 82 40 C98 66 70 92 46 84 C16 86 8 62 20 40Z" fill="#f8fafc" stroke="#cbd5e1" strokeWidth="3" />
        <circle cx="50" cy="52" r="18" fill="#f59e0b" />
    </g>,
    // ice cream
    <g key="10">
        <path d="M30 50 L50 92 L70 50Z" fill="#d97706" />
        <circle cx="38" cy="44" r="17" fill="#f9a8d4" />
        <circle cx="62" cy="44" r="17" fill="#a7f3d0" />
        <circle cx="50" cy="26" r="17" fill="#fde68a" />
    </g>,
    // cupcake
    <g key="11">
        <path d="M24 54 H76 L68 90 H32Z" fill="#60a5fa" />
        <path d="M18 56 C12 36 34 36 34 36 C30 14 70 14 66 36 C90 34 88 56 82 56Z" fill="#f472b6" />
        <circle cx="50" cy="18" r="7" fill="#dc2626" />
    </g>,
    // pizza
    <g key="12">
        <path d="M14 26 Q50 8 86 26 L50 92Z" fill="#fbbf24" />
        <path d="M14 26 Q50 8 86 26" {...line("#b45309", 10)} />
        <circle cx="40" cy="38" r="7" fill="#dc2626" />
        <circle cx="62" cy="40" r="7" fill="#dc2626" />
        <circle cx="50" cy="62" r="7" fill="#dc2626" />
    </g>,
    // lemon
    <g key="13">
        <path d="M10 52 C22 16 70 14 90 46 C80 86 30 90 10 52Z" fill="#fde047" />
        <path d="M88 44 l8-8" {...line("#65a30d", 7)} />
        <path d="M28 46 q10-14 28-14" {...line("#fefce8", 5)} />
    </g>,
    // mushroom
    <g key="14">
        <path d="M38 52 H62 L66 84 Q50 94 34 84Z" fill="#fef3c7" />
        <path d="M12 56 C12 6 88 6 88 56Z" fill="#dc2626" />
        <circle cx="34" cy="36" r="7" fill="#f8fafc" />
        <circle cx="62" cy="28" r="6" fill="#f8fafc" />
        <circle cx="70" cy="46" r="5" fill="#f8fafc" />
    </g>,
    // fish dish
    <g key="15">
        <path d="M12 50 C30 24 60 24 74 50 C60 76 30 76 12 50Z" fill="#38bdf8" />
        <path d="M70 50 L92 30 V70Z" fill="#0284c7" />
        <circle cx="30" cy="44" r="5" fill="#0f172a" />
    </g>,
    // avocado
    <g key="16">
        <path d="M50 8 C68 8 66 34 76 50 C92 76 72 94 50 94 C28 94 8 76 24 50 C34 34 32 8 50 8Z" fill="#3f6212" />
        <path d="M50 18 C62 18 60 40 68 54 C80 74 66 86 50 86 C34 86 20 74 32 54 C40 40 38 18 50 18Z" fill="#d9f99d" />
        <circle cx="50" cy="64" r="14" fill="#92400e" />
    </g>,
    // donut
    <g key="17">
        <circle cx="50" cy="52" r="30" {...line("#d97706", 24)} />
        <circle cx="50" cy="52" r="32" {...line("#f472b6", 15)} />
        <path d="M32 26 l6 4 M62 22 l-2 8 M78 46 l-8 2 M28 70 l8-4 M62 80 l4-6" {...line("#fef9c3", 4)} />
    </g>
];

const planet = (body: string, extra: ReactNode) => (
    <g>
        <circle cx="50" cy="50" r="32" fill={body} />
        {extra}
    </g>
);

const star = (cx: number, cy: number, r: number, fill: string) => (
    <path
        d={`M${cx} ${cy - r} L${cx + r * 0.29} ${cy - r * 0.29} L${cx + r} ${cy} L${cx + r * 0.29} ${cy + r * 0.29} L${cx} ${cy + r} L${cx - r * 0.29} ${cy + r * 0.29} L${cx - r} ${cy} L${cx - r * 0.29} ${cy - r * 0.29} Z`}
        fill={fill}
    />
);

const SPACE: readonly ReactNode[] = [
    // rocket
    <g key="0">
        <path d="M50 6 C70 24 68 52 62 72 H38 C32 52 30 24 50 6Z" fill="#e2e8f0" />
        <path d="M38 56 L22 80 L40 72Z M62 56 L78 80 L60 72Z" fill="#ef4444" />
        <circle cx="50" cy="36" r="9" fill="#38bdf8" />
        <path d="M42 76 Q50 98 58 76Z" fill="#f59e0b" />
    </g>,
    // ringed planet
    <g key="1">
        {planet("#f59e0b", null)}
        <ellipse cx="50" cy="52" rx="46" ry="12" transform="rotate(-18 50 52)" {...line("#fde68a", 6)} />
    </g>,
    // blue world
    <g key="2">
        {planet(
            "#2563eb",
            <path d="M28 34 q16-10 24 4 t-6 18 q-16 2-18-22Z M60 60 q14-8 18 2 -6 16-18 18Z" fill="#22c55e" />
        )}
    </g>,
    // red planet
    <g key="3">
        {planet(
            "#dc2626",
            <g fill="#7f1d1d">
                <circle cx="38" cy="40" r="8" />
                <circle cx="62" cy="62" r="11" />
                <circle cx="64" cy="34" r="4" />
            </g>
        )}
    </g>,
    // crescent moon
    <path key="4" d="M64 10 C34 14 18 42 30 68 C40 88 66 96 86 80 C46 82 36 40 64 10Z" fill="#fde68a" />,
    // sun
    <g key="5">
        <circle cx="50" cy="50" r="24" fill="#facc15" />
        <path d="M50 6 v12 M50 82 v12 M6 50 h12 M82 50 h12 M19 19 l9 9 M72 72 l9 9 M81 19 l-9 9 M28 72 l-9 9" {...line("#f97316", 7)} />
    </g>,
    // comet
    <g key="6">
        <path d="M10 14 L70 54 M22 8 L76 44 M8 32 L56 66" {...line("#7dd3fc", 5)} />
        <circle cx="70" cy="68" r="19" fill="#e0f2fe" />
    </g>,
    // saucer
    <g key="7">
        <path d="M32 46 C32 18 68 18 68 46Z" fill="#a5f3fc" />
        <ellipse cx="50" cy="54" rx="42" ry="16" fill="#a78bfa" />
        <circle cx="28" cy="56" r="4" fill="#fde047" />
        <circle cx="50" cy="60" r="4" fill="#fde047" />
        <circle cx="72" cy="56" r="4" fill="#fde047" />
        <path d="M36 74 L28 90 M64 74 L72 90" {...line("#a78bfa", 4)} />
    </g>,
    // alien
    <g key="8">
        <path d="M50 92 C22 74 10 46 22 28 C34 8 66 8 78 28 C90 46 78 74 50 92Z" fill="#84cc16" />
        <ellipse cx="36" cy="46" rx="8" ry="14" fill="#0f172a" transform="rotate(-35 36 46)" />
        <ellipse cx="64" cy="46" rx="8" ry="14" fill="#0f172a" transform="rotate(35 64 46)" />
        <path d="M42 70 q8 6 16 0" {...line("#365314", 3)} />
    </g>,
    // helmet
    <g key="9">
        <circle cx="50" cy="46" r="36" fill="#f1f5f9" />
        <ellipse cx="50" cy="48" rx="26" ry="21" fill="#1e3a8a" />
        <path d="M34 42 q6-10 18-10" {...line("#93c5fd", 5)} />
        <rect x="30" y="78" width="40" height="14" rx="6" fill="#94a3b8" />
    </g>,
    // satellite
    <g key="10">
        <rect x="6" y="38" width="28" height="24" fill="#3b82f6" />
        <rect x="66" y="38" width="28" height="24" fill="#3b82f6" />
        <path d="M20 38 v24 M80 38 v24 M34 50 h32" {...line("#cbd5e1", 3)} />
        <rect x="38" y="32" width="24" height="36" rx="5" fill="#94a3b8" />
        <path d="M50 32 v-16 M38 14 q12 10 24 0" {...line("#cbd5e1", 4)} />
    </g>,
    // stars
    <g key="11">
        {star(40, 44, 34, "#fde047")}
        {star(76, 70, 18, "#f9a8d4")}
        {star(76, 20, 12, "#a5f3fc")}
    </g>,
    // galaxy
    <g key="12">
        <path d="M50 50 m-4 0 a4 4 0 1 1 8 0 a12 12 0 1 1 -24 0 a20 20 0 1 1 40 0 a28 28 0 1 1 -56 0 a36 36 0 1 1 72 0" {...line("#c084fc", 6)} />
        <circle cx="50" cy="50" r="6" fill="#fef9c3" />
    </g>,
    // telescope
    <g key="13">
        <path d="M14 46 L72 14 L86 40 L28 68Z" fill="#0ea5e9" />
        <path d="M72 14 L86 40" {...line("#e0f2fe", 8)} />
        <path d="M46 58 L32 92 M46 58 L64 92 M46 58 V90" {...line("#94a3b8", 5)} />
    </g>,
    // meteor
    <g key="14">
        <path d="M24 38 L46 18 L74 24 L90 52 L74 82 L42 86 L18 66Z" fill="#78716c" />
        <circle cx="44" cy="42" r="9" fill="#44403c" />
        <circle cx="66" cy="60" r="12" fill="#44403c" />
        <circle cx="38" cy="68" r="5" fill="#44403c" />
    </g>,
    // rover
    <g key="15">
        <rect x="18" y="46" width="64" height="22" rx="6" fill="#e2e8f0" />
        <path d="M62 46 V22 h14" {...line("#94a3b8", 5)} />
        <rect x="70" y="14" width="18" height="14" rx="3" fill="#475569" />
        <rect x="20" y="32" width="32" height="10" fill="#3b82f6" />
        {[24, 50, 76].map((cx) => (
            <circle key={cx} cx={cx} cy="76" r="11" fill="#334155" />
        ))}
    </g>,
    // black hole
    <g key="16">
        <ellipse cx="50" cy="50" rx="46" ry="16" {...line("#f97316", 8)} />
        <circle cx="50" cy="50" r="24" fill="#020617" stroke="#fdba74" strokeWidth="5" />
        <path d="M12 56 Q50 76 88 56" {...line("#fbbf24", 6)} />
    </g>,
    // flag on the moon
    <g key="17">
        <path d="M6 90 C24 68 76 68 94 90Z" fill="#94a3b8" />
        <path d="M36 76 V12" {...line("#e2e8f0", 5)} />
        <path d="M38 14 H80 L68 27 L80 40 H38Z" fill="#14b8a6" />
        <circle cx="62" cy="82" r="5" fill="#64748b" />
    </g>
];

/** Shapes: six figures in three colors, told apart by both. */
const FIGURES: readonly string[] = [
    "M50 12 A38 38 0 1 1 49.9 12Z",
    "M16 16 H84 V84 H16Z",
    "M50 10 L90 84 H10Z",
    "M50 8 L88 50 L50 92 L12 50Z",
    "M50 8 L61 37 L92 39 L68 59 L76 90 L50 73 L24 90 L32 59 L8 39 L39 37Z",
    "M36 10 H64 V36 H90 V64 H64 V90 H36 V64 H10 V36 H36Z"
];
const PAINTS = ["#f43f5e", "#22c55e", "#3b82f6"] as const;

export function Face({ theme, face }: { theme: MemoryTheme; face: number }) {
    return (
        <svg viewBox="0 0 100 100" aria-hidden className="block h-full w-full">
            {theme === "animals" ? (
                animal(face)
            ) : theme === "food" ? (
                FOOD[face]
            ) : theme === "space" ? (
                SPACE[face]
            ) : (
                <path d={FIGURES[face % 6]} fill={PAINTS[Math.floor(face / 6)]} />
            )}
        </svg>
    );
}
