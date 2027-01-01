/**
 * The small drawings of the goose board, each in a 100x100 box with its lower
 * part used: what a special square does, and the scenes that fill the others.
 */

import type { ReactNode } from "react";

const LINE = "#5b3716";
const WHITE = "#ffffff";

const flower = (x: number, y: number, petal: string) => (
    <g transform={`translate(${x} ${y})`}>
        <path d="M0 0 V22" stroke="#3f7d20" strokeWidth="4" />
        <path d="M0 16 Q10 6 14 12 Q8 20 0 16" fill="#65a30d" />
        {[0, 72, 144, 216, 288].map((turn) => (
            <circle key={turn} cy="-9" r="7" fill={petal} transform={`rotate(${turn})`} />
        ))}
        <circle r="5" fill="#facc15" />
    </g>
);

export const GOOSE: ReactNode = (
    <g stroke={LINE} strokeWidth="3" strokeLinejoin="round">
        <path d="M36 82 v10 h-6 M50 82 v10 h-6" fill="none" stroke="#ea580c" strokeWidth="4" />
        <path d="M18 62 Q10 56 14 52 Q24 52 30 56 Q44 50 58 58 Q64 50 62 40 Q60 26 72 24 Q84 24 83 36 Q82 42 76 44 Q74 54 76 62 Q78 80 58 84 Q30 88 18 62 Z" fill={WHITE} />
        <path d="M32 64 Q48 60 58 70 Q46 80 34 74 Z" fill="#e2e8f0" />
        <path d="M82 31 L96 36 L81 40 Z" fill="#f97316" />
        <circle cx="74" cy="32" r="2.5" fill="#0f172a" stroke="none" />
    </g>
);

export const SPECIAL: Readonly<Record<string, ReactNode>> = {
    goose: GOOSE,
    bridge: (
        <g stroke={LINE} strokeWidth="3" strokeLinejoin="round">
            <path d="M6 74 Q28 66 50 74 T94 74 V94 H6 Z" fill="#38bdf8" />
            <path d="M8 80 V60 Q50 24 92 60 V80 H76 Q50 44 24 80 Z" fill="#c2855a" />
            <path d="M8 60 V46 Q50 12 92 46 V60 M28 34 V46 M50 28 V42 M72 34 V46" fill="none" />
        </g>
    ),
    inn: (
        <g stroke={LINE} strokeWidth="3" strokeLinejoin="round">
            <rect x="20" y="50" width="56" height="40" fill="#fde68a" />
            <path d="M12 52 L48 26 L84 52 Z" fill="#b91c1c" />
            <rect x="40" y="66" width="16" height="24" rx="7" fill="#92400e" />
            <rect x="26" y="60" width="10" height="10" fill="#7dd3fc" />
            <rect x="60" y="60" width="10" height="10" fill="#7dd3fc" />
            <path d="M78 62 h14 v14 h-14 z M85 56 v6" fill="#fbbf24" />
        </g>
    ),
    well: (
        <g stroke={LINE} strokeWidth="3" strokeLinejoin="round">
            <path d="M28 70 V34 M72 70 V34" />
            <path d="M18 38 L50 18 L82 38 Z" fill="#b45309" />
            <path d="M50 38 V54" fill="none" />
            <rect x="42" y="52" width="16" height="13" fill="#a16207" />
            <path d="M22 68 Q50 80 78 68 V90 Q50 100 22 90 Z" fill="#94a3b8" />
            <ellipse cx="50" cy="68" rx="28" ry="9" fill="#1e3a8a" />
            <path d="M38 80 v11 M62 80 v11 M50 74 v7" />
        </g>
    ),
    maze: (
        <g strokeLinejoin="round" strokeLinecap="round" fill="none">
            <rect x="14" y="32" width="72" height="60" rx="6" fill="#bbf7d0" stroke="#166534" strokeWidth="3" />
            <path d="M22 40 H78 V84 H30 V50 H68 V74 H40 V60 H58" stroke="#166534" strokeWidth="6" />
        </g>
    ),
    prison: (
        <g stroke="#334155" strokeWidth="4" strokeLinejoin="round">
            <path d="M18 90 V42 Q50 14 82 42 V90 Z" fill="#94a3b8" />
            <path d="M30 90 V52 Q50 34 70 52 V90 Z" fill="#1e293b" />
            <path d="M40 46 V90 M50 43 V90 M60 46 V90 M30 68 H70" stroke="#cbd5e1" />
        </g>
    ),
    dice: (
        <g stroke={LINE} strokeWidth="3" fill={WHITE} strokeLinejoin="round">
            <rect x="16" y="42" width="36" height="36" rx="8" transform="rotate(-12 34 60)" />
            <rect x="48" y="54" width="34" height="34" rx="8" transform="rotate(14 65 71)" />
            <g fill="#b91c1c" stroke="none">
                <circle cx="26" cy="54" r="4" />
                <circle cx="34" cy="60" r="4" />
                <circle cx="42" cy="66" r="4" />
                <circle cx="58" cy="66" r="4" />
                <circle cx="72" cy="76" r="4" />
            </g>
        </g>
    ),
    death: (
        <g stroke="#1f2937" strokeWidth="3" fill="#f8fafc" strokeLinejoin="round">
            <path d="M16 90 L84 62 M16 62 L84 90" strokeWidth="8" strokeLinecap="round" />
            <path d="M26 54 a24 22 0 1 1 48 0 q0 11 -10 15 v11 h-28 v-11 q-10 -4 -10 -15 z" />
            <circle cx="40" cy="54" r="6" fill="#1f2937" />
            <circle cx="60" cy="54" r="6" fill="#1f2937" />
            <path d="M50 62 l-4 7 h8 z M44 72 v8 M50 72 v8 M56 72 v8" fill="#1f2937" />
        </g>
    )
};

/** A scene for every square that does nothing, taken in turn. */
export const SCENES: readonly ReactNode[] = [
    // Flowers
    <g key="flowers">
        {flower(30, 62, "#f472b6")}
        {flower(56, 52, "#ef4444")}
        {flower(76, 68, "#a855f7")}
    </g>,
    // A tree
    <g key="tree" stroke={LINE} strokeWidth="3">
        <rect x="44" y="62" width="12" height="28" fill="#a16207" />
        <path d="M50 24 C20 24 18 52 32 56 C24 74 52 76 56 66 C80 74 90 48 72 44 C74 30 62 24 50 24 Z" fill="#4d9a2a" />
        <circle cx="40" cy="46" r="4" fill="#ef4444" stroke="none" />
        <circle cx="62" cy="54" r="4" fill="#ef4444" stroke="none" />
    </g>,
    // A cart
    <g key="cart" stroke={LINE} strokeWidth="3">
        <path d="M20 50 H72 L66 72 H26 Z" fill="#c2855a" />
        <path d="M72 54 L92 46" />
        <path d="M24 50 Q46 26 68 50" fill="#fde68a" />
        <circle cx="36" cy="78" r="12" fill="#fdf6e3" />
        <path d="M36 66 V90 M24 78 H48" />
        <circle cx="64" cy="78" r="12" fill="#fdf6e3" />
        <path d="M64 66 V90 M52 78 H76" />
    </g>,
    // A windmill
    <g key="windmill" stroke={LINE} strokeWidth="3" strokeLinejoin="round">
        <path d="M36 92 L42 46 H60 L66 92 Z" fill="#fdf6e3" />
        <path d="M40 48 L51 34 L62 48 Z" fill="#b91c1c" />
        <rect x="46" y="74" width="10" height="18" fill="#92400e" />
        <path d="M51 46 L24 24 L30 18 Z M51 46 L78 24 L84 30 Z M51 46 L76 70 L70 76 Z M51 46 L26 70 L20 64 Z" fill="#fbbf24" />
    </g>,
    // A cat
    <g key="cat" stroke={LINE} strokeWidth="3" strokeLinejoin="round">
        <path d="M66 82 Q88 82 82 58" fill="none" stroke="#f59e0b" strokeWidth="8" strokeLinecap="round" />
        <path d="M32 90 Q28 62 46 58 Q66 60 68 90 Z" fill="#f59e0b" />
        <path d="M28 46 L30 24 L40 34 H54 L64 24 L66 46 Q62 62 47 62 Q32 62 28 46 Z" fill="#fbbf24" />
        <circle cx="39" cy="45" r="2.5" fill="#0f172a" stroke="none" />
        <circle cx="55" cy="45" r="2.5" fill="#0f172a" stroke="none" />
        <path d="M47 50 v4 M41 57 L24 54 M53 57 L70 54" fill="none" strokeWidth="2" />
    </g>,
    // A house
    <g key="house" stroke={LINE} strokeWidth="3" strokeLinejoin="round">
        <path d="M66 36 h9 v20 h-9 z" fill="#92400e" />
        <rect x="24" y="54" width="52" height="36" fill="#fdf6e3" />
        <path d="M18 56 L50 30 L82 56 Z" fill="#ea580c" />
        <rect x="44" y="68" width="14" height="22" fill="#a16207" />
        <rect x="30" y="64" width="10" height="10" fill="#7dd3fc" />
    </g>,
    // The sun over hills
    <g key="sun">
        <g stroke="#f59e0b" strokeWidth="5" strokeLinecap="round">
            <path d="M50 24 V32 M24 34 L31 41 M76 34 L69 41 M20 56 H28 M72 56 H80" />
        </g>
        <circle cx="50" cy="56" r="17" fill="#fbbf24" stroke={LINE} strokeWidth="3" />
        <path d="M8 90 Q30 54 58 78 Q76 62 92 90 Z" fill="#65a30d" stroke={LINE} strokeWidth="3" />
    </g>,
    // Mushrooms
    <g key="mushroom" stroke={LINE} strokeWidth="3" strokeLinejoin="round">
        <path d="M34 66 V88 H52 V66 Z M66 76 V90 H76 V76 Z" fill="#fdf6e3" />
        <path d="M18 66 Q20 36 43 36 Q66 36 68 66 Z" fill="#dc2626" />
        <path d="M58 76 Q60 60 71 60 Q82 60 84 76 Z" fill="#f97316" />
        <g fill={WHITE} stroke="none">
            <circle cx="33" cy="55" r="5" />
            <circle cx="50" cy="48" r="4" />
            <circle cx="57" cy="60" r="3" />
        </g>
    </g>,
    // A boat
    <g key="boat" stroke={LINE} strokeWidth="3" strokeLinejoin="round">
        <path d="M50 24 V70" />
        <path d="M52 28 L78 62 H52 Z" fill={WHITE} />
        <path d="M46 36 L26 62 H46 Z" fill="#fca5a5" />
        <path d="M18 68 H82 L70 84 H30 Z" fill="#b45309" />
        <path d="M8 86 q10 -8 21 0 t21 0 t21 0 t21 0" fill="none" stroke="#0284c7" strokeWidth="5" />
    </g>,
    // A butterfly
    <g key="butterfly" stroke={LINE} strokeWidth="3">
        <path d="M50 58 C28 24 8 46 26 62 C10 78 36 92 50 66 Z" fill="#60a5fa" />
        <path d="M50 58 C72 24 92 46 74 62 C90 78 64 92 50 66 Z" fill="#60a5fa" />
        <circle cx="30" cy="52" r="5" fill="#fde047" />
        <circle cx="70" cy="52" r="5" fill="#fde047" />
        <path d="M50 46 V80" strokeWidth="7" strokeLinecap="round" />
        <path d="M50 46 Q44 32 38 32 M50 46 Q56 32 62 32" fill="none" />
    </g>,
    // Apples
    <g key="apple" stroke={LINE} strokeWidth="3">
        <path d="M46 46 C24 36 20 66 30 80 C36 90 44 88 48 84 C52 88 62 90 68 80 C80 62 70 38 50 46 Z" fill="#ef4444" />
        <path d="M49 46 Q48 34 56 28" fill="none" />
        <path d="M54 34 Q68 24 74 34 Q64 42 54 34 Z" fill="#65a30d" />
        <ellipse cx="34" cy="60" rx="4" ry="7" fill={WHITE} opacity="0.6" stroke="none" />
    </g>,
    // A balloon
    <g key="balloon" stroke={LINE} strokeWidth="3" strokeLinejoin="round">
        <path d="M50 22 C20 22 22 54 42 70 H58 C78 54 80 22 50 22 Z" fill="#f472b6" />
        <path d="M50 22 C38 28 38 56 46 70 H54 C62 56 62 28 50 22 Z" fill="#fde047" />
        <path d="M43 70 L44 80 M57 70 L56 80" fill="none" />
        <rect x="40" y="79" width="20" height="13" rx="3" fill="#a16207" />
    </g>,
    // A snail
    <g key="snail" stroke={LINE} strokeWidth="3" strokeLinejoin="round">
        <path d="M14 86 H70 Q84 86 82 70 L86 52 M82 70 L74 54" fill="#bef264" />
        <circle cx="46" cy="64" r="22" fill="#d97706" />
        <path d="M46 64 q10 0 6 -9 q-9 -8 -16 2 q-6 14 10 19 q18 3 18 -14" fill="none" />
        <circle cx="86" cy="50" r="3" fill="#0f172a" />
        <circle cx="74" cy="52" r="3" fill="#0f172a" />
    </g>,
    // A fish in a pond
    <g key="fish" stroke={LINE} strokeWidth="3" strokeLinejoin="round">
        <ellipse cx="50" cy="66" rx="40" ry="24" fill="#7dd3fc" />
        <path d="M24 66 Q42 48 62 66 Q42 84 24 66 Z M60 66 L76 54 V78 Z" fill="#fb923c" />
        <circle cx="35" cy="63" r="3" fill="#0f172a" stroke="none" />
    </g>,
    // A church tower
    <g key="church" stroke={LINE} strokeWidth="3" strokeLinejoin="round">
        <path d="M51 16 V30 M45 21 H57" />
        <path d="M38 48 L51 30 L64 48 Z" fill="#475569" />
        <rect x="40" y="48" width="22" height="42" fill="#fde68a" />
        <rect x="62" y="64" width="24" height="26" fill="#fdf6e3" />
        <path d="M60 66 L74 54 L88 66 Z" fill="#b91c1c" />
        <path d="M46 90 V76 Q51 68 56 76 V90 Z" fill="#92400e" />
        <circle cx="51" cy="58" r="5" fill="#7dd3fc" />
    </g>,
    // A duck
    <g key="duck" stroke={LINE} strokeWidth="3" strokeLinejoin="round">
        <path d="M22 62 Q14 84 44 86 Q76 86 80 64 Q68 72 58 66 Q70 54 62 44 Q50 34 40 46 Q36 56 44 64 Q32 68 22 62 Z" fill="#fde047" />
        <path d="M41 50 L26 52 L40 59 Z" fill="#f97316" />
        <circle cx="50" cy="48" r="2.5" fill="#0f172a" stroke="none" />
        <path d="M8 90 q10 -7 21 0 t21 0 t21 0 t21 0" fill="none" stroke="#0284c7" strokeWidth="4" />
    </g>
];
