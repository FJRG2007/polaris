/** A seeded generator (mulberry32) held in the world, so a game replays exactly
 *  from its seed and the inputs it was given. */
export interface Random {
    seed: number;
}

export function next(random: Random): number {
    random.seed = (random.seed + 0x6d2b79f5) | 0;
    let value = Math.imul(random.seed ^ (random.seed >>> 15), 1 | random.seed);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
}

export const between = (random: Random, min: number, max: number): number =>
    min + next(random) * (max - min);
