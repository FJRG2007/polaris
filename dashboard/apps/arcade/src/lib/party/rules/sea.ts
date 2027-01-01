/**
 * Sea battle, as pure rules: a 10x10 sea, five ships that may not touch, not
 * even at a corner, and one weapon a turn.
 *
 * Weapons, per player and per round. Every one of them ends the turn:
 * - shot: one cell, unlimited.
 * - sonar (2): says whether a 3x3 area still holds a ship cell nobody has fired
 *   at. Fires at nothing, and only the one who scanned is told.
 * - torpedo (1): runs a row from the left, or a column from the top, and stops
 *   at the first ship cell not yet hit; every cell it passes is a miss.
 * - cluster (1): four random cells not yet fired at inside a 5x5 area.
 * - bomb (1): every cell of a 3x3 area. Locked until two ships are sunk.
 */

import { choice, toggle, type HouseRules, type RuleOptions } from "./options";

export const SEA_SIZE = 10;
export const FLEET: readonly number[] = [5, 4, 3, 3, 2];
/** Ten small ships, as played on paper across much of Europe. */
export const PAPER_FLEET: readonly number[] = [4, 3, 3, 2, 2, 2, 1, 1, 1, 1];
export const MAX_SHIPS = PAPER_FLEET.length;

export const SEA_OPTIONS: RuleOptions = {
    // The usual table rule: a hit shoots again, until a miss.
    hitAgain: toggle(true),
    weapons: toggle(true),
    fleet: choice("classic", "paper"),
    touching: toggle(false)
};

export const fleetFor = (rules: HouseRules = {}): readonly number[] =>
    rules.fleet === "paper" ? PAPER_FLEET : FLEET;
export const mayTouch = (rules: HouseRules = {}): boolean => rules.touching === true;

export const WEAPONS = ["shot", "sonar", "torpedo", "cluster", "bomb"] as const;
export type Weapon = (typeof WEAPONS)[number];
export type Special = Exclude<Weapon, "shot">;
export type Arsenal = Readonly<Record<Special, number>>;

export const ARSENAL: Arsenal = { sonar: 2, torpedo: 1, cluster: 1, bomb: 1 };
export const NO_ARSENAL: Arsenal = { sonar: 0, torpedo: 0, cluster: 0, bomb: 0 };
export const BOMB_AFTER_SINKS = 2;
export const CLUSTER_SHOTS = 4;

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

/** The cells within `radius` of `cell`, itself included, that are in the sea. */
export function area(cell: number, radius: number): number[] {
    const column = cell % SEA_SIZE;
    const row = Math.floor(cell / SEA_SIZE);
    const found: number[] = [];
    for (let y = Math.max(0, row - radius); y <= Math.min(SEA_SIZE - 1, row + radius); y++)
        for (
            let x = Math.max(0, column - radius);
            x <= Math.min(SEA_SIZE - 1, column + radius);
            x++
        )
            found.push(y * SEA_SIZE + x);
    return found;
}

/** The row, or column, of `cell`, in the order a torpedo runs it. */
export function lane(cell: number, horizontal: boolean): number[] {
    const first = horizontal ? cell - (cell % SEA_SIZE) : cell % SEA_SIZE;
    const step = horizontal ? 1 : SEA_SIZE;
    return Array.from({ length: SEA_SIZE }, (_, index) => first + index * step);
}

/** Every cell a weapon aimed at `cell` can reach. */
export function reach(weapon: Weapon, cell: number, horizontal = true): number[] {
    if (weapon === "shot") return [cell];
    if (weapon === "torpedo") return lane(cell, horizontal);
    return area(cell, weapon === "cluster" ? 2 : 1);
}

/** The cells one use of a firing weapon shoots, in the order they are hit. None
 *  where it would shoot nothing new, which is not a move. */
export function volley(
    weapon: Exclude<Weapon, "sonar">,
    cell: number,
    horizontal: boolean,
    fleet: readonly Ship[],
    fired: ReadonlySet<number>,
    random: () => number = Math.random
): number[] {
    const open = reach(weapon, cell, horizontal).filter((each) => !fired.has(each));
    if (weapon === "torpedo") {
        const occupied = new Set(fleet.flatMap((ship) => shipCells(ship) ?? []));
        const stop = open.findIndex((each) => occupied.has(each));
        return stop < 0 ? open : open.slice(0, stop + 1);
    }
    if (weapon !== "cluster") return open;
    const picked: number[] = [];
    while (picked.length < CLUSTER_SHOTS && open.length)
        picked.push(...open.splice(Math.floor(random() * open.length), 1));
    return picked;
}

/** Whether these ships are all inside the sea and no two cover each other, or
 *  touch where they may not. */
export function fits(ships: readonly Ship[], touching = false): boolean {
    // Every cell a later ship may not use: the earlier ones and all around them
    const taken = new Set<number>();
    for (const ship of ships) {
        const cells = shipCells(ship);
        if (!cells || cells.some((cell) => taken.has(cell))) return false;
        for (const cell of cells)
            for (const near of area(cell, touching ? 0 : 1)) taken.add(near);
    }
    return true;
}

/** A whole fleet: exactly the ships the rules ask for, placed so they fit. */
export function validFleet(ships: readonly Ship[], rules: HouseRules = {}): boolean {
    const lengths = ships.map((ship) => ship.length).sort((a, b) => b - a);
    return lengths.join() === fleetFor(rules).join() && fits(ships, mayTouch(rules));
}

export function randomFleet(random: () => number = Math.random, rules: HouseRules = {}): Ship[] {
    const fleet = fleetFor(rules);
    for (;;) {
        const ships: Ship[] = [];
        for (const length of fleet) {
            for (let tries = 0; tries < 100; tries++) {
                const ship: Ship = {
                    cell: Math.floor(random() * SEA_SIZE * SEA_SIZE),
                    length,
                    horizontal: random() < 0.5
                };
                if (fits([...ships, ship], mayTouch(rules))) {
                    ships.push(ship);
                    break;
                }
            }
        }
        if (ships.length === fleet.length) return ships;
    }
}

/** What shooting at `fleet` has shown so far: every shot, and the sunk ships. */
export function seaReport(
    fleet: readonly Ship[],
    shots: readonly number[]
): { shots: Shot[]; sunk: number[][]; sunkIds: number[]; allSunk: boolean } {
    const fired = new Set(shots);
    const ships = fleet.map((ship) => shipCells(ship) ?? []);
    const occupied = new Set(ships.flat());
    const sunk = ships.filter((cells) => cells.every((cell) => fired.has(cell)));
    return {
        shots: shots.map((cell) => ({ cell, hit: occupied.has(cell) })),
        sunk,
        // Which ship of the fleet each of `sunk` is
        sunkIds: sunk.map((cells) => ships.indexOf(cells)),
        allSunk: ships.length > 0 && sunk.length === ships.length
    };
}
