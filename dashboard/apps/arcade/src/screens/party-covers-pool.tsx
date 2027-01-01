/** The library cover of Felt Eight. */

const RACK = [
    { x: 196, y: 90, fill: "#facc15" },
    { x: 217, y: 78, fill: "#2563eb" },
    { x: 217, y: 102, fill: "#dc2626" },
    { x: 238, y: 66, fill: "#16a34a" },
    { x: 238, y: 90, fill: "#0f172a" },
    { x: 238, y: 114, fill: "#f97316" }
];

export function PoolCover() {
    return (
        <svg
            viewBox="0 0 320 180"
            aria-hidden
            preserveAspectRatio="xMidYMid slice"
            className="block aspect-video w-full border-b border-border"
        >
            <rect width="320" height="180" fill="#6b3f1d" />
            <rect x="14" y="14" width="292" height="152" rx="10" fill="#15803d" />
            {[14, 160, 306].flatMap((x) =>
                [14, 166].map((y) => <circle key={`${x}-${y}`} cx={x} cy={y} r="11" fill="#052e16" />)
            )}
            <path d="M92 90 H184" stroke="#f8fafc" strokeWidth="2" strokeDasharray="6 7" />
            <path d="M20 128 L72 99" stroke="#fde68a" strokeWidth="7" strokeLinecap="round" />
            <circle cx="86" cy="90" r="12" fill="#f8fafc" />
            {RACK.map((ball) => (
                <g key={`${ball.x}-${ball.y}`}>
                    <circle cx={ball.x} cy={ball.y} r="12" fill={ball.fill} />
                    <circle cx={ball.x} cy={ball.y} r="5" fill="#f8fafc" />
                </g>
            ))}
        </svg>
    );
}
