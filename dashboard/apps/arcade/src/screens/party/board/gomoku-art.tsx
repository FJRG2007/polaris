/** Gomoku: stones on the crossings of a wooden board. */

import { GOMOKU_COLORS } from "../../kit/palette";
import { useTone } from "../../kit/tones";
import { ON_ITSELF, type BoardArt } from "./scene";
import { gomokuSide } from "../../../lib/party/boards/gomoku";
import { EMPTY, type Seat } from "../../../lib/party/boards/types";
import { WinLine } from "../../kit/win-line";

const UNIT = 100;
const at = (index: number) => index * UNIT + UNIT / 2;

/** The marked crossings of a board of this side. */
function stars(side: number): number[] {
    const far = side - 4;
    const middle = (side - 1) / 2;
    return [
        [3, 3],
        [3, far],
        [middle, middle],
        [far, 3],
        [far, far]
    ].map(([row, column]) => row! * side + column!);
}

/** The first seat's stone wears a ring, the second a dot. */
export function Stone({ seat, x, y }: { seat: Seat; x: number; y: number }) {
    const tone = useTone()(seat);
    return (
        <g>
            <circle cx={x + 3} cy={y + 6} r="43" fill="#00000050" />
            <circle cx={x} cy={y} r="43" fill={GOMOKU_COLORS.seats[tone]} />
            <ellipse cx={x - 14} cy={y - 18} rx="17" ry="11" fill="#ffffff" opacity="0.45" />
            {seat === 0 ? (
                <circle cx={x} cy={y} r="17" fill="none" stroke="#1e1b4b" strokeWidth="7" />
            ) : (
                <circle cx={x} cy={y} r="11" fill="#78350f" />
            )}
        </g>
    );
}

export const gomokuArt: BoardArt = {
    mark: (seat) => <Stone seat={seat} x={50} y={50} />,
    scene({ position, aimed, moves, names, t }) {
        const open = new Set(moves);
        const side = gomokuSide(position.cells);
        const SIZE = side * UNIT;
        const x = (cell: number) => at(cell % side);
        const y = (cell: number) => at(Math.floor(cell / side));
        const art = (
            <>
                <defs>
                    <linearGradient id="gomoku-wood" x1="0" y1="0" x2="1" y2="1">
                        <stop offset="0" stopColor={GOMOKU_COLORS.wood[0]} />
                        <stop offset="1" stopColor={GOMOKU_COLORS.wood[1]} />
                    </linearGradient>
                </defs>
                <rect width={SIZE} height={SIZE} rx="36" fill="url(#gomoku-wood)" />
                <g stroke={GOMOKU_COLORS.line} strokeWidth="4" strokeLinecap="round">
                    {Array.from({ length: side }, (_, line) => (
                        <path
                            key={line}
                            d={`M${at(line)} ${at(0)}V${at(side - 1)}M${at(0)} ${at(line)}H${at(side - 1)}`}
                        />
                    ))}
                </g>
                {stars(side).map((cell) => (
                    <circle key={cell} cx={x(cell)} cy={y(cell)} r="11" fill={GOMOKU_COLORS.line} />
                ))}
                {position.cells.map(
                    (owner, cell) =>
                        owner !== EMPTY && (
                            <g
                                key={cell}
                                data-piece={owner}
                                className={position.changed.includes(cell) ? "kit-place" : undefined}
                                style={ON_ITSELF}
                            >
                                <Stone seat={owner as Seat} x={x(cell)} y={y(cell)} />
                            </g>
                        )
                )}
                {aimed !== null && open.has(aimed) && (
                    <g data-preview={aimed} opacity="0.45">
                        <Stone seat={position.turn} x={x(aimed)} y={y(aimed)} />
                    </g>
                )}
                {position.line.length === 0 &&
                    position.changed.map((cell) => (
                        <circle
                            key={cell}
                            className="kit-glow"
                            cx={x(cell)}
                            cy={y(cell)}
                            r="50"
                            fill="none"
                            stroke="#fef08a"
                            strokeWidth="6"
                        />
                    ))}
                {position.line.map((cell, step) => (
                    <circle
                        key={cell}
                        data-win
                        className="kit-glow"
                        cx={x(cell)}
                        cy={y(cell)}
                        r="49"
                        fill="none"
                        stroke="#ffffff"
                        strokeWidth="10"
                        style={{ animationDelay: `${0.3 + step * 0.1}s` }}
                    />
                ))}
                <WinLine cells={position.line} at={(cell) => ({ x: x(cell), y: y(cell) })} />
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
                    row: Math.floor(cell / side) + 1,
                    column: (cell % side) + 1,
                    content: owner === EMPTY ? t("party.empty") : (names[owner] ?? "")
                }),
                move: open.has(cell) ? cell : undefined,
                cursor: cell === Math.floor(position.cells.length / 2)
            }))
        };
    }
};
