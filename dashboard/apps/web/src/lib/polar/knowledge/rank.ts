/**
 * The arithmetic of a search: the words asked for as a query, vectors as bytes
 * and sign bits, and two rankings merged into one. Pure.
 */

export const RRF_K = 60;
export const PER_SOURCE_MOST = 3;

const ACCENTS = /[̀-ͯ]/g;

/** A `to_tsquery('simple', ...)` input: any of the words, the last one also as
 *  the start of a longer one. Empty when there is no word. */
export function tsQueryOf(query: string): string {
    const words = query.toLowerCase().normalize("NFD").replace(ACCENTS, "").match(/[\p{L}\p{N}]+/gu) ?? [];
    const kept = words.slice(0, 24);
    return kept.map((word, index) => (index === kept.length - 1 ? `${word}:*` : word)).join(" | ");
}

export function packVector(vector: readonly number[]): Uint8Array<ArrayBuffer> {
    const out = new Uint8Array(vector.length * 4);
    const view = new DataView(out.buffer);
    vector.forEach((value, index) => view.setFloat32(index * 4, value, true));
    return out;
}

export function unpackVector(bytes: Uint8Array): Float32Array {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const out = new Float32Array(Math.floor(bytes.byteLength / 4));
    for (let index = 0; index < out.length; index++) out[index] = view.getFloat32(index * 4, true);
    return out;
}

/** One bit a dimension, set where the value is above zero, first dimension
 *  first. A last byte not filled is padded with zeros. */
export function signBytes(vector: readonly number[]): Uint8Array<ArrayBuffer> {
    const out = new Uint8Array(Math.ceil(vector.length / 8));
    vector.forEach((value, index) => {
        if (value > 0) out[index >> 3]! |= 128 >> (index & 7);
    });
    return out;
}

/** The same bits as the `bit varying` literal the database compares with. */
export function bitString(signs: Uint8Array): string {
    let out = "";
    for (const byte of signs) out += byte.toString(2).padStart(8, "0");
    return out;
}

export function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
    if (a.length !== b.length || a.length === 0) return 0;
    let dot = 0;
    let left = 0;
    let right = 0;
    for (let index = 0; index < a.length; index++) {
        dot += a[index]! * b[index]!;
        left += a[index]! * a[index]!;
        right += b[index]! * b[index]!;
    }
    return left && right ? dot / Math.sqrt(left * right) : 0;
}

export interface Ranked {
    id: string;
    sourceId: string;
}

/** Reciprocal rank fusion of rankings already in order, then the best `limit`
 *  with at most `perSource` from one source. */
export function fuse<Row extends Ranked>(
    rankings: readonly (readonly Row[])[],
    limit: number,
    perSource = PER_SOURCE_MOST
): (Row & { score: number })[] {
    const scores = new Map<string, Row & { score: number }>();
    for (const ranking of rankings) {
        ranking.forEach((row, index) => {
            const known = scores.get(row.id) ?? { ...row, score: 0 };
            known.score += 1 / (RRF_K + index + 1);
            scores.set(row.id, known);
        });
    }
    const taken = new Map<string, number>();
    const out: (Row & { score: number })[] = [];
    for (const row of [...scores.values()].sort((a, b) => b.score - a.score)) {
        const count = taken.get(row.sourceId) ?? 0;
        if (count >= perSource) continue;
        taken.set(row.sourceId, count + 1);
        out.push(row);
        if (out.length >= limit) break;
    }
    return out;
}

/** A fused score in words: near the top of both lists, of one, or neither. */
export function strengthOf(score: number): "strong" | "good" | "weak" {
    if (score > 1.5 / (RRF_K + 1)) return "strong";
    return score > 1 / (RRF_K + 10) ? "good" : "weak";
}
