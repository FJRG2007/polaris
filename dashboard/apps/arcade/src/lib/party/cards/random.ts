/**
 * A shuffle nobody can predict and a test can replay: a ChaCha20 stream over a
 * secret seed. The seed comes from the platform's CSPRNG, stays with whoever
 * runs the match and is never part of a view.
 */

export const SEED_WORDS = 8;
export type Seed = readonly number[];

export function freshSeed(): Seed {
    return Array.from(globalThis.crypto.getRandomValues(new Uint32Array(SEED_WORDS)));
}

const rotl = (value: number, by: number) => ((value << by) | (value >>> (32 - by))) >>> 0;

function quarter(s: Uint32Array, a: number, b: number, c: number, d: number) {
    s[a] = s[a]! + s[b]!;
    s[d] = rotl(s[d]! ^ s[a]!, 16);
    s[c] = s[c]! + s[d]!;
    s[b] = rotl(s[b]! ^ s[c]!, 12);
    s[a] = s[a]! + s[b]!;
    s[d] = rotl(s[d]! ^ s[a]!, 8);
    s[c] = s[c]! + s[d]!;
    s[b] = rotl(s[b]! ^ s[c]!, 7);
}

function block(seed: Seed, counter: number, stream: number): Uint32Array {
    const input = new Uint32Array(16);
    input.set([0x61707865, 0x3320646e, 0x79622d32, 0x6b206574]);
    input.set(seed, 4);
    input[12] = counter;
    input[13] = stream;
    const state = input.slice();
    for (let round = 0; round < 10; round++) {
        quarter(state, 0, 4, 8, 12);
        quarter(state, 1, 5, 9, 13);
        quarter(state, 2, 6, 10, 14);
        quarter(state, 3, 7, 11, 15);
        quarter(state, 0, 5, 10, 15);
        quarter(state, 1, 6, 11, 12);
        quarter(state, 2, 7, 8, 13);
        quarter(state, 3, 4, 9, 14);
    }
    for (let i = 0; i < 16; i++) state[i] = state[i]! + input[i]!;
    return state;
}

/** `items` in the order shuffle number `stream` of `seed` puts them: Fisher-Yates,
 *  without the bias of a plain remainder. */
export function shuffled<T>(items: readonly T[], seed: Seed, stream: number): T[] {
    let words = block(seed, 0, stream);
    let used = 0;
    let counter = 0;
    const word = () => {
        if (used === words.length) {
            words = block(seed, ++counter, stream);
            used = 0;
        }
        return words[used++]!;
    };
    const below = (bound: number) => {
        const limit = 2 ** 32 - (2 ** 32 % bound);
        let drawn = word();
        while (drawn >= limit) drawn = word();
        return drawn % bound;
    };
    const out = [...items];
    for (let i = out.length - 1; i > 0; i--) {
        const j = below(i + 1);
        [out[i], out[j]] = [out[j]!, out[i]!];
    }
    return out;
}
