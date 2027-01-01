/**
 * The library covers of the race games, drawn like the other party covers: the
 * game's own board set on a table, with its pieces and a die large in front.
 */

import { Pawn } from "./kit/race/pawn";
import { GOOSE, SCENES, SPECIAL } from "./party/race/goose-pictures";
import { parchisArt } from "./party/race/parchis-art";

function Scene({
    id,
    from,
    to,
    children
}: {
    id: string;
    from: string;
    to: string;
    children: React.ReactNode;
}) {
    return (
        <svg
            viewBox="0 0 320 180"
            aria-hidden
            preserveAspectRatio="xMidYMid slice"
            className="block aspect-video w-full border-b border-border"
        >
            <defs>
                <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
                    <stop offset="0" stopColor={from} />
                    <stop offset="1" stopColor={to} />
                </linearGradient>
            </defs>
            <rect width="320" height="180" fill={`url(#${id})`} />
            {children}
        </svg>
    );
}

/** A die lying on the table, showing a five. */
function CoverDie({ x, y, turn }: { x: number; y: number; turn: number }) {
    return (
        <g transform={`translate(${x} ${y}) rotate(${turn})`}>
            <rect x="-21" y="-17" width="44" height="44" rx="11" fill="#000000" opacity="0.3" />
            <rect x="-22" y="-22" width="44" height="44" rx="11" fill="#ffffff" stroke="#0f172a" strokeWidth="2.5" />
            {[
                [-11, -11],
                [11, -11],
                [0, 0],
                [-11, 11],
                [11, 11]
            ].map(([px, py]) => (
                <circle key={`${px}-${py}`} cx={px} cy={py} r="4.5" fill="#0f172a" />
            ))}
        </g>
    );
}

export function ParchisCover() {
    const art = parchisArt(4);
    return (
        <Scene id="parchis-cover" from="#b45309" to="#451a03">
            <g transform="translate(160 90) rotate(-12)">
                <rect x="-78" y="-72" width="164" height="164" rx="10" fill="#000000" opacity="0.3" />
                <g transform={`translate(-82 -82) scale(${164 / art.width})`}>{art.scene}</g>
            </g>
            <Pawn color={2} x={62} y={128} size={52} />
            <Pawn color={0} x={104} y={150} size={44} />
            <Pawn color={1} x={262} y={50} size={48} />
            <Pawn color={3} x={52} y={42} size={38} />
            <CoverDie x={264} y={130} turn={14} />
        </Scene>
    );
}

/** The path along the top and the bottom of the goose's cover. */
const PATH = [
    [8, 10, SCENES[3]],
    [62, 6, SPECIAL.bridge],
    [208, 6, SCENES[0]],
    [262, 10, SPECIAL.inn],
    [8, 118, SPECIAL.well],
    [62, 122, SCENES[1]],
    [208, 122, SPECIAL.death],
    [262, 118, SCENES[11]]
] as const;

export function GooseCover() {
    return (
        <Scene id="goose-cover" from="#4d7c2f" to="#14532d">
            {PATH.map(([x, y, picture]) => (
                <g key={`${x}-${y}`} transform={`translate(${x} ${y}) scale(0.5)`}>
                    <rect width="100" height="100" rx="14" fill="#fdf6e3" stroke="#8b5a2b" strokeWidth="6" />
                    {picture}
                </g>
            ))}
            <ellipse cx="160" cy="146" rx="62" ry="16" fill="#7dd3fc" />
            <g transform="translate(78 -6) scale(1.65)">{GOOSE}</g>
            <Pawn color={2} x={112} y={150} size={36} />
            <Pawn color={1} x={232} y={92} size={34} />
            <CoverDie x={68} y={92} turn={-14} />
        </Scene>
    );
}
