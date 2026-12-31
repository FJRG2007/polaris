/** Checkers: red against ivory on a slate-and-sand board. */

import { useTone } from "../../kit/tones";
import { ON_ITSELF, type BoardArt } from "./scene";
import { CHECKERS_COLORS } from "../../kit/palette";
import { EMPTY, type Seat } from "../../../lib/party/boards/types";
import { isKing, moveFrom, moveTo, ownerOf } from "../../../lib/party/boards/checkers";

const UNIT = 100;
const SIZE = 8 * UNIT;

export function Man({ seat, x, y, king }: { seat: Seat; x: number; y: number; king?: boolean }) {
    const tone = useTone()(seat);
    return (
        <g>
            <ellipse cx={x} cy={y + 8} rx="40" ry="39" fill="#00000060" />
            <circle cx={x} cy={y} r="39" fill={CHECKERS_COLORS.seats[tone]} />
            <circle cx={x} cy={y} r="29" fill="none" stroke={CHECKERS_COLORS.ridge[tone]} strokeWidth="6" />
            {king ? (
                <path
                    data-king
                    d={`M${x - 20} ${y + 13}L${x - 23} ${y - 14}l12 10 11 -16 11 16 12 -10 -3 27z`}
                    fill="#facc15"
                    stroke="#713f12"
                    strokeWidth="3"
                    strokeLinejoin="round"
                />
            ) : seat === 0 ? (
                <circle cx={x} cy={y} r="11" fill={CHECKERS_COLORS.ridge[tone]} />
            ) : (
                <path d={`M${x} ${y - 14}l14 14 -14 14 -14 -14z`} fill={CHECKERS_COLORS.ridge[tone]} />
            )}
        </g>
    );
}

export const checkersArt: BoardArt = {
    mark: (seat) => <Man seat={seat} x={50} y={50} />,
    count: (position, seat) => position.cells.filter((piece) => ownerOf(piece) === seat).length,
    scene({ position, flip, selected, moves, names, t }) {
        const shown = (cell: number) => (flip ? 63 - cell : cell);
        const x = (cell: number) => (shown(cell) % 8) * UNIT + UNIT / 2;
        const y = (cell: number) => Math.floor(shown(cell) / 8) * UNIT + UNIT / 2;
        const movers = new Set(moves.map(moveFrom));
        const reach = new Map(
            moves.filter((move) => moveFrom(move) === selected).map((move) => [moveTo(move), move])
        );
        const moved = position.changed[0];
        const art = (
            <>
                <rect width={SIZE} height={SIZE} rx="16" fill={CHECKERS_COLORS.light} />
                {position.cells.map((_, cell) => {
                    const dark = (Math.floor(cell / 8) + (cell % 8)) % 2 === 1;
                    return (
                        dark && (
                            <rect
                                key={cell}
                                x={x(cell) - UNIT / 2}
                                y={y(cell) - UNIT / 2}
                                width={UNIT}
                                height={UNIT}
                                fill={CHECKERS_COLORS.dark}
                            />
                        )
                    );
                })}
                {position.removed.map((cell) => (
                    <g key={`${cell}-${position.ply}`} data-captured className="kit-vanish" style={ON_ITSELF}>
                        {/* The taken piece was the other side of whoever jumped */}
                        <Man
                            seat={ownerOf(position.cells[moved!]!) === 0 ? 1 : 0}
                            x={x(cell)}
                            y={y(cell)}
                        />
                    </g>
                ))}
                {position.cells.map((piece, cell) => {
                    if (piece === EMPTY) return null;
                    const slid = cell === moved && position.from !== null;
                    return (
                        <g
                            key={slid ? `${cell}-${position.ply}` : cell}
                            data-piece={ownerOf(piece)}
                            className={slid ? "kit-glide" : undefined}
                            style={
                                slid
                                    ? ({
                                          "--kit-dx": `${x(position.from!) - x(cell)}px`,
                                          "--kit-dy": `${y(position.from!) - y(cell)}px`
                                      } as React.CSSProperties)
                                    : undefined
                            }
                        >
                            <Man seat={ownerOf(piece)!} x={x(cell)} y={y(cell)} king={isKing(piece)} />
                        </g>
                    );
                })}
                {[...movers].map((cell) => (
                    <circle
                        key={cell}
                        className={cell === selected ? undefined : "kit-glow"}
                        cx={x(cell)}
                        cy={y(cell)}
                        r="46"
                        fill="none"
                        stroke={cell === selected ? "#ffffff" : "#fde047"}
                        strokeWidth={cell === selected ? 9 : 5}
                    />
                ))}
                {[...reach.keys()].map((cell) => (
                    <circle
                        key={cell}
                        data-hint
                        className="kit-glow"
                        cx={x(cell)}
                        cy={y(cell)}
                        r="17"
                        fill="#fde047"
                    />
                ))}
            </>
        );
        const first = Math.min(...movers);
        return {
            width: SIZE,
            height: SIZE,
            art,
            targets: position.cells.map((piece, cell) => {
                const owner = ownerOf(piece);
                const content =
                    owner === null
                        ? t("party.empty")
                        : isKing(piece)
                          ? t("party.king", { name: names[owner] ?? "" })
                          : (names[owner] ?? "");
                return {
                    id: cell,
                    x: x(cell) - UNIT / 2,
                    y: y(cell) - UNIT / 2,
                    width: UNIT,
                    height: UNIT,
                    label: t("party.cell", {
                        row: Math.floor(shown(cell) / 8) + 1,
                        column: (shown(cell) % 8) + 1,
                        content
                    }),
                    move: reach.get(cell),
                    select: movers.has(cell) ? cell : undefined,
                    selected: cell === selected,
                    cursor: cell === (movers.size ? first : 35)
                };
            })
                // Drawn and focused in the order they are seen
                .sort((a, b) => a.y - b.y || a.x - b.x)
        };
    }
};
