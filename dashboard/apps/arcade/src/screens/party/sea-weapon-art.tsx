/**
 * The sea battle's weapons, drawn for the game: a small illustration each, lit
 * from the top left like the board's ships, readable at 32 px and on a TV.
 * Gradient ids are made per drawing, so many on one page never share one.
 */

import { useId } from "react";
import type * as sea from "../../lib/party/rules/sea";

type Art = (id: string) => React.ReactNode;

const SHOT: Art = (id) => (
    <>
        <defs>
            <radialGradient id={`${id}b`} cx="0.35" cy="0.3" r="0.75">
                <stop offset="0" stopColor="#94a3b8" />
                <stop offset="0.55" stopColor="#334155" />
                <stop offset="1" stopColor="#0f172a" />
            </radialGradient>
        </defs>
        <path d="M4 27c5-1 9-3 13-6" stroke="#fde68a" strokeWidth="3" strokeLinecap="round" opacity="0.7" />
        <path d="M5 33c6-2 11-5 15-9" stroke="#fdba74" strokeWidth="2.5" strokeLinecap="round" opacity="0.55" />
        <circle cx="25" cy="17" r="11" fill={`url(#${id}b)`} />
        <ellipse cx="21.5" cy="12.5" rx="3.6" ry="2.4" fill="#fff" opacity="0.55" />
    </>
);

const SONAR: Art = (id) => (
    <>
        <defs>
            <radialGradient id={`${id}s`} cx="0.5" cy="0.5" r="0.5">
                <stop offset="0" stopColor="#065f46" />
                <stop offset="1" stopColor="#022c22" />
            </radialGradient>
            <linearGradient id={`${id}w`} x1="0" y1="0" x2="1" y2="0">
                <stop offset="0" stopColor="#6ee7b7" stopOpacity="0" />
                <stop offset="1" stopColor="#6ee7b7" stopOpacity="0.85" />
            </linearGradient>
        </defs>
        <circle cx="20" cy="20" r="17" fill={`url(#${id}s)`} stroke="#10b981" strokeWidth="2" />
        <circle cx="20" cy="20" r="11" fill="none" stroke="#34d399" strokeWidth="1.2" opacity="0.6" />
        <circle cx="20" cy="20" r="5" fill="none" stroke="#34d399" strokeWidth="1.2" opacity="0.6" />
        <path d="M20 20 L20 3 A17 17 0 0 1 35 13 Z" fill={`url(#${id}w)`} />
        <circle cx="27" cy="11" r="2.4" fill="#bbf7d0" />
        <circle cx="27" cy="11" r="4.5" fill="none" stroke="#bbf7d0" strokeWidth="1" opacity="0.6" />
    </>
);

const TORPEDO: Art = (id) => (
    <>
        <defs>
            <linearGradient id={`${id}t`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stopColor="#cbd5e1" />
                <stop offset="0.5" stopColor="#64748b" />
                <stop offset="1" stopColor="#334155" />
            </linearGradient>
        </defs>
        <circle cx="5" cy="13" r="1.8" fill="#bae6fd" opacity="0.8" />
        <circle cx="3.5" cy="27" r="1.3" fill="#bae6fd" opacity="0.7" />
        <circle cx="8" cy="30" r="2.2" fill="#bae6fd" opacity="0.6" />
        <path d="M9 14l-3-4v20l3-4z" fill="#475569" />
        <rect x="8" y="14" width="24" height="12" rx="6" fill={`url(#${id}t)`} />
        <path d="M30 14h1a6 6 0 0 1 0 12h-1z" fill="#ef4444" />
        <rect x="14" y="14" width="2" height="12" fill="#facc15" opacity="0.85" />
        <path d="M12 16.5h16" stroke="#fff" strokeWidth="1.5" strokeLinecap="round" opacity="0.5" />
    </>
);

const CLUSTER: Art = (id) => (
    <>
        <defs>
            <radialGradient id={`${id}c`} cx="0.35" cy="0.3" r="0.75">
                <stop offset="0" stopColor="#fdba74" />
                <stop offset="0.6" stopColor="#ea580c" />
                <stop offset="1" stopColor="#7c2d12" />
            </radialGradient>
        </defs>
        <path d="M20 21 L9 12 M20 21 L31 12 M20 21 L20 35" stroke="#fde68a" strokeWidth="1.6" strokeDasharray="2 2.5" strokeLinecap="round" opacity="0.8" />
        <circle cx="9" cy="11" r="5.5" fill={`url(#${id}c)`} />
        <circle cx="31" cy="11" r="5.5" fill={`url(#${id}c)`} />
        <circle cx="20" cy="31" r="5.5" fill={`url(#${id}c)`} />
        <circle cx="7.3" cy="9" r="1.6" fill="#fff" opacity="0.6" />
        <circle cx="29.3" cy="9" r="1.6" fill="#fff" opacity="0.6" />
        <circle cx="18.3" cy="29" r="1.6" fill="#fff" opacity="0.6" />
        <path d="M20 16.5l1.4 3.1 3.1 1.4-3.1 1.4-1.4 3.1-1.4-3.1-3.1-1.4 3.1-1.4z" fill="#fef08a" />
    </>
);

const BOMB: Art = (id) => (
    <>
        <defs>
            <radialGradient id={`${id}m`} cx="0.35" cy="0.35" r="0.8">
                <stop offset="0" stopColor="#64748b" />
                <stop offset="0.55" stopColor="#1e293b" />
                <stop offset="1" stopColor="#020617" />
            </radialGradient>
        </defs>
        <circle cx="18" cy="23" r="13" fill={`url(#${id}m)`} />
        <path d="M6.5 20a13 13 0 0 0 23 0" stroke="#dc2626" strokeWidth="3" fill="none" />
        <ellipse cx="13.5" cy="17.5" rx="4" ry="2.6" fill="#fff" opacity="0.45" transform="rotate(-30 13.5 17.5)" />
        <rect x="23" y="8" width="7" height="6" rx="1.5" fill="#475569" transform="rotate(35 26.5 11)" />
        <path d="M29 8c2-3 4-3 6-5" stroke="#a16207" strokeWidth="2" fill="none" strokeLinecap="round" />
        <path d="M35 3l1.3 2.3 2.4.4-1.8 1.6.4 2.5-2.3-1.2-2.3 1.2.4-2.5-1.8-1.6 2.4-.4z" fill="#facc15" />
        <circle cx="35.2" cy="5.8" r="1.2" fill="#fff7ed" />
    </>
);

const ART: Record<sea.Weapon, Art> = {
    shot: SHOT,
    sonar: SONAR,
    torpedo: TORPEDO,
    cluster: CLUSTER,
    bomb: BOMB
};

export function WeaponArt({ weapon, className }: { weapon: sea.Weapon; className?: string }) {
    const id = useId().replace(/:/g, "");
    return (
        <svg viewBox="0 0 40 40" className={className} aria-hidden fill="none">
            {ART[weapon](`w${id}`)}
        </svg>
    );
}
