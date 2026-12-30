/** The library covers of the race games, drawn like the other party covers. */

import { PAWN_COLORS, Pawn } from "./kit/race/pawn";

function Scene({ fill, children }: { fill: string; children: React.ReactNode }) {
    return (
        <svg
            viewBox="0 0 320 180"
            aria-hidden
            preserveAspectRatio="xMidYMid slice"
            className="block aspect-video w-full border-b border-border"
        >
            <rect width="320" height="180" fill={fill} />
            {children}
        </svg>
    );
}

export function ParchisCover() {
    return (
        <Scene fill="#431407">
            <rect x="80" y="10" width="160" height="160" rx="14" fill="#fef9ee" />
            {[
                [142, 122],
                [142, 58],
                [88, 18],
                [88, 118]
            ].map((_, color) => {
                const [x, y] = [
                    [184, 114],
                    [184, 18],
                    [88, 18],
                    [88, 114]
                ][color]!;
                return <rect key={color} x={x} y={y} width="48" height="48" rx="12" fill={PAWN_COLORS[color]} />;
            })}
            <path d="M136 66 H184 L160 90 Z" fill={PAWN_COLORS[2]} />
            <path d="M184 66 V114 L160 90 Z" fill={PAWN_COLORS[1]} />
            <path d="M184 114 H136 L160 90 Z" fill={PAWN_COLORS[0]} />
            <path d="M136 114 V66 L160 90 Z" fill={PAWN_COLORS[3]} />
            <Pawn color={0} x={208} y={138} size={26} />
            <Pawn color={2} x={112} y={42} size={26} />
            <Pawn color={1} x={160} y={38} size={26} />
            <Pawn color={3} x={112} y={138} size={26} />
        </Scene>
    );
}

export function GooseCover() {
    return (
        <Scene fill="#14532d">
            {Array.from({ length: 16 }, (_, index) => {
                const column = index % 8;
                return (
                    <rect
                        key={index}
                        x={14 + column * 37}
                        y={index < 8 ? 18 : 128}
                        width="33"
                        height="33"
                        rx="7"
                        fill={index % 4 === 1 ? "#fdba74" : "#fef9ee"}
                    />
                );
            })}
            <g fill="#ffffff" stroke="#7c2d12" strokeWidth="3">
                <ellipse cx="148" cy="100" rx="42" ry="24" />
                <path d="M172 94 C200 82 172 66 180 52 C186 42 204 44 204 58 C204 68 192 72 196 84 C200 102 188 112 172 112" />
                <path d="M202 52 l22 8 l-21 7 z" fill="#f97316" />
            </g>
            <circle cx="192" cy="55" r="3" fill="#0f172a" />
            <Pawn color={2} x={52} y={146} size={28} />
            <Pawn color={1} x={274} y={34} size={28} />
        </Scene>
    );
}
