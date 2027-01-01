/** A job's `strategy.matrix` into the combinations that run, by GitHub's rules
 *  for `include` and `exclude`. */

import type { Value } from "./expressions";

export type Combination = Record<string, Value>;

/** GitHub's own ceiling on one matrix. */
export const MAX_COMBINATIONS = 256;

export class MatrixError extends Error {}

const record = (value: unknown): value is Combination =>
    value !== null && typeof value === "object" && !Array.isArray(value);

const same = (a: Value, b: Value): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Every key of `part` is in `whole` with the same value, objects partially. */
const matches = (part: Value, whole: Value): boolean =>
    record(part)
        ? record(whole) && Object.entries(part).every(([key, value]) => matches(value, whole[key] ?? null))
        : same(part, whole);

const entries = (value: Value | undefined, name: string): Combination[] => {
    if (value === undefined) return [];
    if (!Array.isArray(value) || !value.every(record)) throw new MatrixError(`matrix.${name} must be a list of maps`);
    return value;
};

/** `matrix` with its expressions already filled in. */
export function expandMatrix(matrix: Record<string, Value>): Combination[] {
    const { include, exclude, ...axes } = matrix;
    let combos: Combination[] = [];
    const names = Object.keys(axes);
    if (names.length > 0) combos = [{}];
    for (const name of names) {
        const values = axes[name];
        if (!Array.isArray(values)) throw new MatrixError(`matrix.${name} must be a list`);
        if (combos.length * values.length > MAX_COMBINATIONS * 4) throw new MatrixError("The matrix is too large");
        combos = combos.flatMap((combo) => values.map((value) => ({ ...combo, [name]: value })));
    }
    const excluded = entries(exclude, "exclude");
    combos = combos.filter((combo) => !excluded.some((entry) => matches(entry, combo)));

    // An include extends the original combinations it agrees with, never
    // overwriting an original value; one that fits none runs on its own.
    const added: Combination[] = [];
    const original = combos.map((combo) => ({ ...combo }));
    for (const entry of entries(include, "include")) {
        let fitted = false;
        original.forEach((base, at) => {
            const fits = Object.entries(entry).every(([key, value]) => !(key in base) || same(base[key] ?? null, value));
            if (!fits) return;
            combos[at] = { ...combos[at], ...entry };
            fitted = true;
        });
        if (!fitted) added.push({ ...entry });
    }
    const all = [...combos, ...added];
    if (all.length > MAX_COMBINATIONS) throw new MatrixError("The matrix is too large");
    return all;
}
