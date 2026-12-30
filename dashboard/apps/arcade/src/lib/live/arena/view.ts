/**
 * What one viewer of the pool is sent: only what is near them, and only what
 * changed since their last frame. The stream is ordered and reliable, so a
 * frame is a difference from the one before; a new stream starts from nothing.
 */

import * as sim from "./sim";
import { TICK_RATE } from "../types";

export const ENTITY = { pellet: 0, blob: 1, cell: 2, urchin: 3, whirlpool: 4 } as const;

/** New: place, size, kind, and its hue or its owner. Moved: place and size. */
export type Made = readonly [id: number, x: number, y: number, r: number, kind: number, ref: number];
export type Moved = readonly [id: number, x: number, y: number, r: number];
export type Named = readonly [id: number, name: string, hue: number, team: number];
export type Row = readonly [id: number, name: string, mass: number, team: number];

export interface ArenaFrame {
    readonly tick: number;
    /** The first frame of a stream: whatever was held before is dropped. */
    readonly full?: boolean;
    readonly me: number;
    readonly size: number;
    readonly cam: readonly [x: number, y: number, half: number];
    readonly add: readonly (Made | Moved)[];
    readonly gone: readonly number[];
    readonly who: readonly Named[];
    readonly mass: number;
    readonly top?: readonly Row[];
    readonly rank?: number;
    /** Seconds left of the round, or of the rest after it. */
    readonly left?: number;
    readonly winner?: string | null;
}

export interface ViewState {
    /** What the viewer holds: each entity's place and size as last sent. */
    readonly held: Map<number, string>;
    readonly named: Set<number>;
    x: number;
    y: number;
    frames: number;
}

export const newView = (): ViewState => ({
    held: new Map(),
    named: new Set(),
    x: 0,
    y: 0,
    frames: 0
});

export const halfSight = (mass: number): number => Math.min(1_500, 460 + 12 * Math.sqrt(mass));

function heaviest(arena: sim.Arena): sim.Swimmer | undefined {
    let found: sim.Swimmer | undefined;
    let most = 0;
    for (const player of arena.players.values()) {
        const mass = sim.massOf(player);
        if (mass > most) {
            most = mass;
            found = player;
        }
    }
    return found;
}

/** The frame for `playerId`; with 0, for a screen that watches the leader. */
export function arenaFrame(arena: sim.Arena, state: ViewState, playerId: number): ArenaFrame {
    const subject = playerId ? arena.players.get(playerId) : heaviest(arena);
    const mass = subject ? sim.massOf(subject) : 0;
    if (mass > 0) {
        let x = 0;
        let y = 0;
        for (const cell of subject!.cells) {
            x += cell.x * cell.mass;
            y += cell.y * cell.mass;
        }
        state.x = x / mass;
        state.y = y / mass;
    } else if (!state.frames) state.x = state.y = arena.size / 2;
    const half = playerId ? halfSight(mass) : 1_200;
    // A margin, so what drifts in at the edge is already there
    const reach = half + 120;
    const add: (Made | Moved)[] = [];
    const who: sim.Swimmer[] = [];
    const seen = new Set<number>();
    const put = (id: number, x: number, y: number, r: number, kind: number, ref: number) => {
        if (Math.abs(x - state.x) > reach + r || Math.abs(y - state.y) > reach + r) return false;
        seen.add(id);
        const place = [Math.round(x), Math.round(y), Math.round(r)] as const;
        const key = place.join();
        const before = state.held.get(id);
        if (before !== key) {
            state.held.set(id, key);
            add.push(before === undefined ? [id, ...place, kind, ref] : [id, ...place]);
        }
        return true;
    };
    const food = (each: sim.Food) =>
        put(
            each.id,
            each.x,
            each.y,
            each.blob ? sim.BLOB_RADIUS : sim.PELLET_RADIUS,
            each.blob ? ENTITY.blob : ENTITY.pellet,
            each.hue
        );
    arena.foodGrid.near(state.x, state.y, reach, food);
    for (const each of arena.moving) food(each);
    for (const player of arena.players.values())
        for (const cell of player.cells)
            if (
                put(cell.id, cell.x, cell.y, sim.radiusOf(cell.mass), ENTITY.cell, player.id) &&
                !state.named.has(player.id)
            ) {
                state.named.add(player.id);
                who.push(player);
            }
    for (const each of arena.hazards)
        put(
            each.id,
            each.x,
            each.y,
            each.kind === "urchin" ? sim.URCHIN_RADIUS : sim.WHIRLPOOL_RADIUS,
            ENTITY[each.kind],
            0
        );
    const gone: number[] = [];
    for (const id of state.held.keys())
        if (!seen.has(id)) {
            gone.push(id);
            state.held.delete(id);
        }
    const first = state.frames === 0;
    // The table twice a second: it changes no faster than anyone reads it
    let top: Row[] | undefined;
    let rank: number | undefined;
    if (state.frames % (TICK_RATE / 2) === 0) {
        const all = sim.standings(arena);
        top = all.slice(0, 8).map((row) => [row.id, row.name, row.mass, row.team]);
        rank = all.findIndex((row) => row.id === playerId) + 1;
    }
    state.frames++;
    return {
        tick: arena.tick,
        ...(first ? { full: true } : {}),
        me: playerId,
        size: arena.size,
        cam: [Math.round(state.x), Math.round(state.y), Math.round(half)],
        add,
        gone,
        who: who.map((each) => [each.id, each.name, Math.round(each.hue), each.team]),
        mass: Math.round(mass),
        top,
        rank,
        ...(arena.endsAt
            ? {
                  left: Math.max(
                      0,
                      Math.ceil(((arena.restUntil || arena.endsAt) - arena.tick) / TICK_RATE)
                  ),
                  winner: arena.winner
              }
            : {})
    };
}
