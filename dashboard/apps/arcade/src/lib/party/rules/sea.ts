/** Sea battle, as pure rules: a 10x10 sea, five ships, one shot a turn. */

export const SEA_SIZE = 10;
export const FLEET: readonly number[] = [5, 4, 3, 3, 2];

export interface Ship {
    /** Its top-left cell. */
    readonly cell: number;
    readonly length: number;
    readonly horizontal: boolean;
}

export interface Shot {
    readonly cell: number;
    readonly hit: boolean;
}

/** The cells a ship covers, or null where it leaves the sea. */
export function shipCells(ship: Ship): number[] | null {
    const column = ship.cell % SEA_SIZE;
    const row = Math.floor(ship.cell / SEA_SIZE);
    const end = (ship.horizontal ? column : row) + ship.length;
    if (ship.cell < 0 || ship.cell >= SEA_SIZE * SEA_SIZE || end > SEA_SIZE) return null;
    const step = ship.horizontal ? 1 : SEA_SIZE;
    return Array.from({ length: ship.length }, (_, index) => ship.cell + index * step);
}

/** Whether these ships are all inside the sea and none covers another. */
export function fits(ships: readonly Ship[]): boolean {
    const taken = new Set<number>();
    for (const ship of ships) {
        const cells = shipCells(ship);
        if (!cells || cells.some((cell) => taken.has(cell))) return false;
        for (const cell of cells) taken.add(cell);
    }
    return true;
}

/** A whole fleet: exactly the ships of `FLEET`, placed so they fit. */
export function validFleet(ships: readonly Ship[]): boolean {
    const lengths = ships.map((ship) => ship.length).sort((a, b) => b - a);
    return lengths.join() === FLEET.join() && fits(ships);
}

export function randomFleet(random: () => number = Math.random): Ship[] {
    for (;;) {
        const ships: Ship[] = [];
        for (const length of FLEET) {
            for (let tries = 0; tries < 100; tries++) {
                const ship: Ship = {
                    cell: Math.floor(random() * SEA_SIZE * SEA_SIZE),
                    length,
                    horizontal: random() < 0.5
                };
                if (fits([...ships, ship])) {
                    ships.push(ship);
                    break;
                }
            }
        }
        if (ships.length === FLEET.length) return ships;
    }
}

/** What shooting at `fleet` has shown so far: every shot, and the sunk ships. */
export function seaReport(
    fleet: readonly Ship[],
    shots: readonly number[]
): { shots: Shot[]; sunk: number[][]; allSunk: boolean } {
    const fired = new Set(shots);
    const ships = fleet.map((ship) => shipCells(ship) ?? []);
    const occupied = new Set(ships.flat());
    const sunk = ships.filter((cells) => cells.every((cell) => fired.has(cell)));
    return {
        shots: shots.map((cell) => ({ cell, hit: occupied.has(cell) })),
        sunk,
        allSunk: ships.length > 0 && sunk.length === ships.length
    };
}
