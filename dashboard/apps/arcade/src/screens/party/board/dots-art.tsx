/** Dots and boxes on chalkboard paper. */

import { DOTS_COLORS } from "../../kit/palette";
import { useTone } from "../../kit/tones";
import { ON_ITSELF, type BoardArt } from "./scene";
import { EMPTY, type Seat } from "../../../lib/party/boards/types";
import { BORDER, claimed, dotsSide, lineAt } from "../../../lib/party/boards/dots";

const UNIT = 100;
const EDGE = 40;
const at = (index: number) => EDGE + index * UNIT;

/** A claimed box: the first seat's holds a ring, the second's a cross. */
function Box({ seat, x, y }: { seat: Seat; x: number; y: number }) {
    const tone = useTone()(seat);
    return (
        <g>
            <rect x={x} y={y} width={UNIT - 16} height={UNIT - 16} rx="12" fill={DOTS_COLORS.seats[tone]} />
            {seat === 0 ? (
                <circle cx={x + 42} cy={y + 42} r="20" fill="none" stroke="#0c4a6e" strokeWidth="10" />
            ) : (
                <path
                    d={`M${x + 24} ${y + 24}l36 36m0 -36l-36 36`}
                    stroke="#7c2d12"
                    strokeWidth="10"
                    strokeLinecap="round"
                />
            )}
        </g>
    );
}

function ends(line: number, side: number) {
    const { row, column, across } = lineAt(line, side);
    const x1 = at(column);
    const y1 = at(row);
    return { x1, y1, x2: across ? x1 + UNIT : x1, y2: across ? y1 : y1 + UNIT, row, column, across };
}

export const dotsArt: BoardArt = {
    mark: (seat) => <Box seat={seat} x={8} y={8} />,
    count: (position, seat) => claimed(position.boxes, seat),
    scene({ position, aimed, moves, names, tone, t }) {
        const open = new Set(moves);
        const last = position.changed[0];
        const side = dotsSide(position.cells);
        const SIZE = side * UNIT + EDGE * 2;
        const stroke = (line: number, color: string, extra: object = {}) => {
            const { x1, y1, x2, y2 } = ends(line, side);
            return (
                <line
                    key={line}
                    x1={x1}
                    y1={y1}
                    x2={x2}
                    y2={y2}
                    stroke={color}
                    strokeWidth="14"
                    strokeLinecap="round"
                    {...extra}
                />
            );
        };
        const art = (
            <>
                <rect width={SIZE} height={SIZE} rx="28" fill={DOTS_COLORS.paper} />
                {position.boxes.map((owner, box) => {
                    if (owner === EMPTY) return null;
                    return (
                        <g
                            key={box}
                            data-box={owner}
                            className={position.removed.includes(box) ? "kit-pop" : undefined}
                            style={ON_ITSELF}
                        >
                            <Box
                                seat={owner as Seat}
                                x={at(box % side) + 8}
                                y={at(Math.floor(box / side)) + 8}
                            />
                        </g>
                    );
                })}
                {position.cells.map((owner, line) =>
                    owner === EMPTY
                        ? stroke(line, "#ffffff14")
                        : stroke(line, owner === BORDER ? DOTS_COLORS.dot : DOTS_COLORS.seats[tone(owner as Seat)]!, {
                              "data-piece": owner,
                              ...(line === last ? { className: "kit-draw", pathLength: 1 } : {})
                          })
                )}
                {aimed !== null && open.has(aimed) && (
                    <g data-preview={aimed} opacity="0.55">
                        {stroke(aimed, DOTS_COLORS.seats[tone(position.turn)]!)}
                    </g>
                )}
                {Array.from({ length: (side + 1) ** 2 }, (_, dot) => (
                    <circle
                        key={dot}
                        cx={at(dot % (side + 1))}
                        cy={at(Math.floor(dot / (side + 1)))}
                        r="14"
                        fill={DOTS_COLORS.dot}
                    />
                ))}
            </>
        );
        return {
            width: SIZE,
            height: SIZE,
            art,
            targets: position.cells.map((owner, line) => {
                const { x1, y1, row, column, across } = ends(line, side);
                return {
                    id: line,
                    x: across ? x1 + 20 : x1 - 20,
                    y: across ? y1 - 20 : y1 + 20,
                    width: across ? 60 : 40,
                    height: across ? 40 : 60,
                    label: t(across ? "party.lineAcross" : "party.lineDown", {
                        row: row + 1,
                        column: column + 1,
                        content:
                            owner === EMPTY
                                ? t("party.empty")
                                : owner === BORDER
                                  ? t("party.borderLine")
                                  : (names[owner] ?? "")
                    }),
                    move: open.has(line) ? line : undefined,
                    cursor: line === moves[Math.floor(moves.length / 2)]
                };
            })
        };
    }
};
