/** Mancala: glass stones in a carved wooden tray. */

import { useTone } from "../../kit/tones";
import { ON_ITSELF, type BoardArt } from "./scene";
import { MANCALA_COLORS } from "../../kit/palette";
import type { Seat } from "../../../lib/party/boards/types";
import { pitsOf, storeOf } from "../../../lib/party/boards/mancala";

const WIDTH = 800;
const HEIGHT = 340;
/** Stones drawn at most; the number beside them says how many there are. */
const DRAWN = 24;

/** Where a hole sits on screen: the viewer's pits along the bottom, running to
 *  their store on the right. */
function place(hole: number): { x: number; y: number; store: boolean } {
    if (hole === 6) return { x: 750, y: HEIGHT / 2, store: true };
    if (hole === 13) return { x: 50, y: HEIGHT / 2, store: true };
    return hole < 6
        ? { x: 150 + hole * 100, y: 245, store: false }
        : { x: 150 + (12 - hole) * 100, y: 95, store: false };
}

/** Stones scattered the same way on every screen. */
function scatter(index: number, store: boolean) {
    const angle = index * 2.4;
    const radius = 8 * Math.sqrt(index);
    return {
        x: Math.cos(angle) * radius * (store ? 0.8 : 1),
        y: Math.sin(angle) * radius * (store ? 2.6 : 1)
    };
}

function Gem({ x, y, tone }: { x: number; y: number; tone: number }) {
    return (
        <g>
            <circle cx={x} cy={y} r="10" fill={MANCALA_COLORS.stones[tone % MANCALA_COLORS.stones.length]} />
            <circle cx={x - 3} cy={y - 3} r="3" fill="#ffffff" opacity="0.7" />
        </g>
    );
}

/** A seat's store, for the line under the players. */
function Store({ seat }: { seat: Seat }) {
    const tone = useTone()(seat);
    return (
        <g>
            <circle cx="50" cy="50" r="44" fill={MANCALA_COLORS.seats[tone]} />
            {seat === 0 ? (
                <circle cx="50" cy="50" r="18" fill="none" stroke="#134e4a" strokeWidth="10" />
            ) : (
                <path d="M50 28l22 22 -22 22 -22 -22z" fill="#831843" />
            )}
        </g>
    );
}

export const mancalaArt: BoardArt = {
    mark: (seat) => <Store seat={seat} />,
    count: (position, seat) => position.cells[storeOf(seat)]!,
    scene({ position, flip, moves, names, tone, t }) {
        const shown = (hole: number) => (flip ? (hole + 7) % 14 : hole);
        const open = new Set(moves);
        const changed = new Set(position.changed);
        const owner = (hole: number): Seat => (hole <= 6 ? 0 : 1);
        const art = (
            <>
                <defs>
                    <linearGradient id="mancala-wood" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0" stopColor={MANCALA_COLORS.wood[0]} />
                        <stop offset="1" stopColor={MANCALA_COLORS.wood[1]} />
                    </linearGradient>
                </defs>
                <rect width={WIDTH} height={HEIGHT} rx="60" fill="url(#mancala-wood)" />
                {position.cells.map((count, hole) => {
                    const { x, y, store } = place(shown(hole));
                    const taken = position.removed.includes(hole);
                    return (
                        <g key={hole} data-hole={hole}>
                            <rect
                                x={x - 42}
                                y={y - (store ? 130 : 56)}
                                width="84"
                                height={store ? 260 : 112}
                                rx="42"
                                fill={MANCALA_COLORS.pit}
                                stroke={MANCALA_COLORS.seats[tone(owner(hole))]}
                                strokeWidth={open.has(hole) ? 7 : 3}
                                strokeOpacity={open.has(hole) ? 1 : 0.55}
                            />
                            <g
                                key={changed.has(hole) ? position.ply : "still"}
                                className={changed.has(hole) ? "kit-pop" : undefined}
                                style={ON_ITSELF}
                            >
                                {Array.from({ length: Math.min(count, DRAWN) }, (_, index) => {
                                    const spot = scatter(index, store);
                                    return (
                                        <Gem key={index} x={x + spot.x} y={y + spot.y} tone={hole + index} />
                                    );
                                })}
                            </g>
                            {taken && (
                                <circle
                                    key={position.ply}
                                    data-captured
                                    className="kit-vanish"
                                    cx={x}
                                    cy={y}
                                    r="40"
                                    fill="#fde047"
                                    style={ON_ITSELF}
                                />
                            )}
                            <text
                                x={x}
                                y={y + (store ? 162 : y > HEIGHT / 2 ? 84 : -66)}
                                textAnchor="middle"
                                fontSize="30"
                                fontWeight="800"
                                fill="#fff7ed"
                            >
                                {count}
                            </text>
                        </g>
                    );
                })}
            </>
        );
        const mine = pitsOf(position.turn);
        return {
            width: WIDTH,
            height: HEIGHT,
            art,
            targets: [...pitsOf(0), ...pitsOf(1)]
                .map((hole) => {
                    const { x, y } = place(shown(hole));
                    return {
                        id: hole,
                        x: x - 45,
                        y: y - 60,
                        width: 90,
                        height: 120,
                        label: t("party.pit", {
                            name: names[owner(hole)] ?? "",
                            number: (hole % 7) + 1,
                            count: position.cells[hole]!
                        }),
                        move: open.has(hole) ? hole : undefined,
                        cursor: hole === (moves[0] ?? mine[0])
                    };
                })
                .sort((a, b) => a.y - b.y || a.x - b.x)
        };
    }
};
