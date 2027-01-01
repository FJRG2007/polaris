/** Library covers of Scribble Chain, the party wheel, who is most likely and
 *  higher or lower, each a 16:9 scene on its own background. */

function Frame({ color, children }: { color: string; children: React.ReactNode }) {
    return (
        <svg
            viewBox="0 0 320 180"
            aria-hidden
            preserveAspectRatio="xMidYMid slice"
            className="block aspect-video w-full border-b border-border"
        >
            <rect width="320" height="180" fill={color} />
            {children}
        </svg>
    );
}

export function TelephoneCover() {
    return (
        <Frame color="#831843">
            <rect x="20" y="40" width="82" height="100" rx="10" fill="#fef3c7" />
            <path d="M32 64h58M32 80h46M32 96h52" stroke="#111827" strokeWidth="5" />
            <rect x="119" y="26" width="82" height="100" rx="10" fill="#ffffff" />
            <circle cx="160" cy="70" r="24" fill="#facc15" />
            <path
                d="M148 76q12 12 24 0M150 62h2M168 62h2"
                stroke="#111827"
                strokeWidth="5"
                strokeLinecap="round"
                fill="none"
            />
            <rect x="218" y="54" width="82" height="100" rx="10" fill="#fef3c7" />
            <path d="M230 78h58M230 94h40M230 110h50" stroke="#111827" strokeWidth="5" />
            <path
                d="M66 154q46 30 94-8M166 150q46 26 88 16"
                stroke="#f9a8d4"
                strokeWidth="5"
                strokeDasharray="8 8"
                fill="none"
            />
        </Frame>
    );
}

export function WheelCover() {
    const colors = ["#dc2626", "#2563eb", "#16a34a", "#facc15", "#db2777", "#0891b2"];
    const point = (index: number) => {
        const angle = (index / colors.length) * 2 * Math.PI;
        return `${(160 + 74 * Math.sin(angle)).toFixed(1)} ${(96 - 74 * Math.cos(angle)).toFixed(1)}`;
    };
    return (
        <Frame color="#3b0764">
            <circle cx="160" cy="96" r="80" fill="#ffffff" />
            {colors.map((color, index) => (
                <path
                    key={color}
                    d={`M160 96L${point(index)}A74 74 0 0 1 ${point(index + 1)}Z`}
                    fill={color}
                />
            ))}
            <circle cx="160" cy="96" r="14" fill="#ffffff" />
            <path d="M149 8h22l-11 26z" fill="#facc15" stroke="#111827" />
        </Frame>
    );
}

export function LikelyCover() {
    const heads = [
        [70, "#38bdf8"],
        [160, "#facc15"],
        [250, "#4ade80"]
    ] as const;
    return (
        <Frame color="#7c2d12">
            {heads.map(([x, color]) => (
                <g key={color} fill={color}>
                    <circle cx={x} cy="106" r="24" />
                    <path d={`M${x - 36} 180a36 40 0 0 1 72 0z`} />
                </g>
            ))}
            <path d="M160 66l-22 -30h14v-22h16v22h14z" fill="#ffffff" />
        </Frame>
    );
}

export function HiloCover() {
    return (
        <Frame color="#064e3b">
            <g transform="rotate(-8 110 95)">
                <rect x="70" y="30" width="84" height="120" rx="12" fill="#ffffff" />
                <text x="112" y="108" textAnchor="middle" fontSize="48" fontWeight="800">
                    7
                </text>
            </g>
            <rect x="176" y="34" width="84" height="120" rx="12" fill="#fef3c7" />
            <text x="218" y="112" textAnchor="middle" fontSize="48" fontWeight="800" fill="#dc2626">
                ?
            </text>
            <path d="M286 62l-16 24h32z" fill="#4ade80" />
            <path d="M286 130l-16 -24h32z" fill="#f87171" />
        </Frame>
    );
}
