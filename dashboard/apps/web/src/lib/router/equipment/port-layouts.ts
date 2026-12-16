/**
 * Where each port physically sits on a router's front panel.
 *
 * A layout is a list of groups left to right (a cage block, a block of RJ-45
 * jacks); a group is a list of rows top to bottom; a row is interface names left
 * to right. A layout is only ever applied when it names exactly the ports the
 * router reports, so a model it was not written for, or a board with a port
 * added or removed, keeps the plain grid instead of a wrong picture.
 *
 * Every entry here comes from the vendor's own product photo and hardware
 * manual, with the faceplate numbering read off the printed labels. Do not add a
 * model from memory.
 */

export type PortGroup = readonly (readonly string[])[];

export interface PortLayout {
    /** Board names (`/system resource` `board-name`) this faceplate belongs to, lower case. */
    readonly boards: readonly string[];
    readonly groups: readonly PortGroup[];
}

const numbered = (from: number, to: number, step: number) =>
    Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => `ether${from + i * step}`);

/**
 * CCR2004-16G-2S+ and CCR2004-16G-2S+PC: SFP+ 1 and 2 side by side at the left,
 * then two blocks of 4 columns by 2 rows; the top row of each block is even
 * (2 4 6 8 | 10 12 14 16), the bottom row odd (1 3 5 7 | 9 11 13 15/BOOT).
 * https://manual.mikrotik.com/hardware/ccr2004-16g-2s-plus
 * https://manual.mikrotik.com/hardware/ccr2004-16g-2s-plus-pc
 * (front photos: the printed labels above and below each jack)
 */
const CCR2004_16G_2S: PortLayout = {
    boards: ["ccr2004-16g-2s+", "ccr2004-16g-2s+pc"],
    groups: [
        [["sfp-sfpplus1", "sfp-sfpplus2"]],
        [numbered(2, 8, 2), numbered(1, 7, 2)],
        [numbered(10, 16, 2), numbered(9, 15, 2)]
    ]
};

export const PORT_LAYOUTS: readonly PortLayout[] = [CCR2004_16G_2S];

const namesOf = (layout: PortLayout) => layout.groups.flat(2);

/** The layout for these ports (and board, when known), or null for the plain grid. */
export function layoutFor(board: string | undefined, names: readonly string[]): PortLayout | null {
    const key = (board ?? "").trim().toLowerCase();
    for (const layout of PORT_LAYOUTS) {
        if (key && !layout.boards.includes(key)) continue;
        const own = namesOf(layout);
        if (own.length === names.length && own.every((name) => names.includes(name))) return layout;
    }
    return null;
}

export interface PlacedPort {
    readonly name: string;
    /** 1-based CSS grid line. */
    readonly row: number;
    readonly column: number;
}

/**
 * Grid cells for a layout: groups sit side by side with a one-column gap, and a
 * group with fewer rows than the tallest rests on the bottom edge. Returned in
 * reading order (row, then column) so Tab walks the panel the way it looks.
 */
export function placePorts(layout: PortLayout): { ports: PlacedPort[]; columns: number } {
    const height = Math.max(...layout.groups.map((group) => group.length));
    const ports: PlacedPort[] = [];
    let column = 1;
    layout.groups.forEach((group, index) => {
        if (index > 0) column += 1;
        group.forEach((row, r) =>
            row.forEach((name, c) =>
                ports.push({ name, row: height - group.length + r + 1, column: column + c })
            )
        );
        column += Math.max(...group.map((row) => row.length));
    });
    ports.sort((a, b) => a.row - b.row || a.column - b.column);
    return { ports, columns: column - 1 };
}

/** Which grid columns are the gap between groups. */
export function gapColumns(layout: PortLayout): number[] {
    const gaps: number[] = [];
    let column = 1;
    layout.groups.forEach((group, index) => {
        if (index > 0) gaps.push(column++);
        column += Math.max(...group.map((row) => row.length));
    });
    return gaps;
}
