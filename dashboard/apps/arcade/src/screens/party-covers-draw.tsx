/** The library cover of the drawing game. */

export function DrawCover() {
    return (
        <svg
            viewBox="0 0 320 180"
            aria-hidden
            preserveAspectRatio="xMidYMid slice"
            className="block aspect-video w-full border-b border-border"
        >
            <rect width="320" height="180" fill="#9a3412" />
            <rect x="28" y="16" width="190" height="124" rx="10" fill="#fffbeb" />
            {/* A sun over a house, drawn by hand */}
            <g fill="none" strokeLinecap="round" strokeLinejoin="round" strokeWidth="5">
                <circle cx="62" cy="48" r="13" stroke="#f59e0b" />
                <path
                    d="M62 26v-4M62 74v-4M40 48h-4M88 48h-4M46 32l-3-3M81 67l-3-3"
                    stroke="#f59e0b"
                />
                <path d="M102 120V82l33-28 33 28v38H102Z" stroke="#1d4ed8" />
                <path d="M128 120V98h15v22" stroke="#be123c" />
                <path d="M44 122q12-8 24 0t24 0M178 122q10-7 20 0" stroke="#15803d" />
            </g>
            <g transform="translate(176 92) rotate(40)">
                <rect x="0" y="-48" width="16" height="50" rx="4" fill="#facc15" />
                <path d="M0 2h16L8 18Z" fill="#fde68a" />
                <path d="M5 12h6L8 18Z" fill="#0f172a" />
                <rect x="0" y="-56" width="16" height="10" rx="3" fill="#f472b6" />
            </g>
            <path
                d="M232 28h54a10 10 0 0 1 10 10v24a10 10 0 0 1-10 10h-34l-14 12v-12h-6a10 10 0 0 1-10-10V38a10 10 0 0 1 10-10Z"
                fill="#38bdf8"
            />
            <text
                x="259"
                y="62"
                textAnchor="middle"
                fontFamily="system-ui, sans-serif"
                fontSize="34"
                fontWeight="900"
                fill="#0f172a"
            >
                ?
            </text>
            {[0, 1, 2, 3, 4].map((slot) => (
                <rect key={slot} x={92 + slot * 30} y="160" width="22" height="6" rx="3" fill="#fed7aa" />
            ))}
        </svg>
    );
}
