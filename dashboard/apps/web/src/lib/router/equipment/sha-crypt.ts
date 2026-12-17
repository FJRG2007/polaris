/**
 * SHA-512 crypt(3), the `$6$` password hash the UniFi Network Application keeps
 * in `admin.x_shadow`. Implemented from Ulrich Drepper's published specification
 * ("Unix crypt using SHA-256 and SHA-512", https://www.akkadia.org/drepper/SHA-crypt.txt)
 * and checked against its test vectors. Server-only.
 */

import { createHash, randomInt } from "node:crypto";

const ALPHABET = "./0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const DEFAULT_ROUNDS = 5000;
const MIN_ROUNDS = 1000;
const MAX_ROUNDS = 999_999_999;
const SALT_MAX = 16;

/** The order the digest's bytes are folded into the output, three at a time. */
const ORDER: readonly (readonly [number, number, number])[] = [
    [0, 21, 42],
    [22, 43, 1],
    [44, 2, 23],
    [3, 24, 45],
    [25, 46, 4],
    [47, 5, 26],
    [6, 27, 48],
    [28, 49, 7],
    [50, 8, 29],
    [9, 30, 51],
    [31, 52, 10],
    [53, 11, 32],
    [12, 33, 54],
    [34, 55, 13],
    [56, 14, 35],
    [15, 36, 57],
    [37, 58, 16],
    [59, 17, 38],
    [18, 39, 60],
    [40, 61, 19],
    [62, 20, 41]
];

const digest = (...parts: Buffer[]): Buffer => {
    const hash = createHash("sha512");
    for (const part of parts) hash.update(part);
    return hash.digest();
};

/** `bytes` repeated and cut to exactly `length` bytes. */
function stretched(bytes: Buffer, length: number): Buffer {
    const out = Buffer.alloc(length);
    for (let at = 0; at < length; at += bytes.length) bytes.copy(out, at, 0, length - at);
    return out;
}

function encode(value: number, chars: number): string {
    let out = "";
    for (let i = 0, rest = value; i < chars; i += 1, rest >>>= 6) out += ALPHABET[rest & 63];
    return out;
}

/**
 * The `$6$` hash of `password` under `salt` (cut to 16 characters). The default
 * 5000 rounds are left out of the string, as the specification has it.
 */
export function sha512Crypt(password: string, salt: string, rounds = DEFAULT_ROUNDS): string {
    const pw = Buffer.from(password, "utf8");
    const slt = Buffer.from(salt.slice(0, SALT_MAX), "utf8");
    const count = Math.min(MAX_ROUNDS, Math.max(MIN_ROUNDS, rounds));
    const b = digest(pw, slt, pw);
    const mix: Buffer[] = [pw, slt, stretched(b, pw.length)];
    for (let n = pw.length; n > 0; n >>= 1) mix.push(n & 1 ? b : pw);
    let a = digest(...mix);
    const p = stretched(digest(...Array.from({ length: pw.length }, () => pw)), pw.length);
    const s = stretched(
        digest(...Array.from({ length: 16 + a[0]! }, () => slt)),
        slt.length
    );
    for (let i = 0; i < count; i += 1) {
        const parts: Buffer[] = [i & 1 ? p : a];
        if (i % 3) parts.push(s);
        if (i % 7) parts.push(p);
        parts.push(i & 1 ? a : p);
        a = digest(...parts);
    }
    let out = "";
    for (const [x, y, z] of ORDER) out += encode((a[x]! << 16) | (a[y]! << 8) | a[z]!, 4);
    out += encode(a[63]!, 2);
    const head = count === DEFAULT_ROUNDS ? "$6$" : `$6$rounds=${count}$`;
    return `${head}${slt.toString("utf8")}$${out}`;
}

/** A fresh 16-character salt from the alphabet crypt(3) allows. */
export function newSalt(): string {
    return Array.from({ length: SALT_MAX }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
}
