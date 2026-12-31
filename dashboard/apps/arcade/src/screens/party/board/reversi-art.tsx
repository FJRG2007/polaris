/** Reversi: discs on green felt, which turn over when trapped. */

import { REVERSI_COLORS } from "../../kit/palette";
import { useTone } from "../../kit/tones";
import { ON_ITSELF, type BoardArt } from "./scene";
import { discs } from "../../../lib/party/boards/reversi";
import { EMPTY, otherSeat, type Seat } from "../../../lib/party/boards/types";

const UNIT = 100;
const SIZE = 8 * UNIT;
const x = (cell: number) => (cell % 8) * UNIT + UNIT / 2;
const y = (cell: number) => Math.floor(cell / 8) * UNIT + UNIT / 2;

/** The first seat's disc wears a ring, the second a diamond. */
export function Disc({ seat, x, y }: { seat: Seat; x: number; y: number }) {
    const tone = useTone()(seat);
    return (
        <g>
            <circle cx={x} cy={y + 5} r="40" fill="#00000055" />
            <circle cx={x} cy={y} r="40" fill={REVERSI_COLORS.seats[tone]} />
            <circle cx={x} cy={y} r="31" fill="none" stroke="#ffffff66" strokeWidth="4" />
            {seat === 0 ? (
                <circle cx={x} cy={y} r="14" fill="none" stroke="#78350f" strokeWidth="7" />
            ) : (
                <rect
                    x={x - 11}
                    y={y - 11}
                    width="22"
                    height="22"
                    rx="3"
                    fill="#075985"
                    transform={`rotate(45 ${x} ${y})`}
                />
            )}
        </g>
    );
}

export const reversiArt: BoardArt = {
    mark: (seat) => <Disc seat={seat} x={50} y={50} />,
    count: (position, seat) => discs(position.cells, seat),
    scene({ position, moves, names, tone, t }) {
        const open = new Set(moves);
        const [placed, ...turned] = position.changed;
        const flipped = new Set(turned);
        const art = (
            <>
                <rect width={SIZE} height={SIZE} rx="20" fill={REVERSI_COLORS.felt} />
                <g stroke={REVERSI_COLORS.line} strokeWidth="4">
                    {Array.from({ length: 7 }, (_, line) => (
                        <path
                            key={line}
                            d={`M${(line + 1) * UNIT} 8V${SIZE - 8}M8 ${(line + 1) * UNIT}H${SIZE - 8}`}
                        />
                    ))}
                </g>
                {position.cells.map((owner, cell) => {
                    if (owner === EMPTY) return null;
                    const seat = owner as Seat;
                    if (flipped.has(cell))
                        return (
                            // Keyed by the move, so a disc turned twice turns again
                            <g key={`${cell}-${position.ply}`} data-piece={seat} data-flipped>
                                <g className="kit-turn-away" style={ON_ITSELF}>
                                    <Disc seat={otherSeat(seat)} x={x(cell)} y={y(cell)} />
                                </g>
                                <g className="kit-turn-in" style={ON_ITSELF}>
                                    <Disc seat={seat} x={x(cell)} y={y(cell)} />
                                </g>
                            </g>
                        );
                    return (
                        <g
                            key={cell}
                            data-piece={seat}
                            className={cell === placed ? "kit-place" : undefined}
                            style={ON_ITSELF}
                        >
                            <Disc seat={seat} x={x(cell)} y={y(cell)} />
                        </g>
                    );
                })}
                {moves.map((cell) => (
                    <circle
                        key={cell}
                        data-hint
                        className="kit-glow"
                        cx={x(cell)}
                        cy={y(cell)}
                        r="13"
                        fill={REVERSI_COLORS.seats[tone(position.turn)]}
                    />
                ))}
            </>
        );
        return {
            width: SIZE,
            height: SIZE,
            art,
            targets: position.cells.map((owner, cell) => ({
                id: cell,
                x: x(cell) - UNIT / 2,
                y: y(cell) - UNIT / 2,
                width: UNIT,
                height: UNIT,
                label: t("party.cell", {
                    row: Math.floor(cell / 8) + 1,
                    column: (cell % 8) + 1,
                    content: owner === EMPTY ? t("party.empty") : (names[owner] ?? "")
                }),
                move: open.has(cell) ? cell : undefined,
                cursor: cell === 27
            }))
        };
    }
};
