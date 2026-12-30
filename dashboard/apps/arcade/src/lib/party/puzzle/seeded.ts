/** The chance a puzzle is dealt by: a seed only the server holds, and the same
 *  numbers from it every time, so a board can be dealt again and tested. */

export type Random = () => number;

/** A seed nobody can guess. */
export function freshSeed(): string {
    return [...crypto.getRandomValues(new Uint32Array(4))].join("-");
}

/** The calendar day in UTC, so everybody's daily board changes together. */
export const dayOf = (now: number): string => new Date(now).toISOString().slice(0, 10);

/** Numbers in [0, 1) from a seed (cyrb128 into sfc32). */
export function seeded(seed: string): Random {
    let [a, b, c, d] = [1779033703, 3144134277, 1013904242, 2773480762];
    for (let index = 0; index < seed.length; index++) {
        const code = seed.charCodeAt(index);
        a = b ^ Math.imul(a ^ code, 597399067);
        b = c ^ Math.imul(b ^ code, 2869860233);
        c = d ^ Math.imul(c ^ code, 951274213);
        d = a ^ Math.imul(d ^ code, 2716044179);
    }
    return () => {
        const t = (((a + b) | 0) + d) | 0;
        d = (d + 1) | 0;
        a = b ^ (b >>> 9);
        b = (c + (c << 3)) | 0;
        c = (((c << 21) | (c >>> 11)) + t) | 0;
        return (t >>> 0) / 2 ** 32;
    };
}

export function shuffled<T>(items: readonly T[], random: Random): T[] {
    const next = [...items];
    for (let index = next.length - 1; index > 0; index--) {
        const other = Math.floor(random() * (index + 1));
        [next[index], next[other]] = [next[other]!, next[index]!];
    }
    return next;
}

export const pickOne = <T>(items: readonly T[], random: Random): T =>
    items[Math.floor(random() * items.length)]!;
