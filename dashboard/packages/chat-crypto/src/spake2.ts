/**
 * SPAKE2 over Ed25519, byte for byte the exchange Polaris desktop already
 * speaks for wireless debugging pairing (`clients/desktop/src/main/adb-spake2.ts`),
 * here without `node:crypto` so a browser can run it too.
 *
 * Only the group arithmetic and the hash come from an audited library; the
 * steps and the transcript order are the same as the desktop's, and the test
 * suite holds this port to the desktop's own known answers. Nothing new is invented here: the names each side uses are
 * the caller's, so a remote-support exchange can never be confused with a
 * pairing one.
 */

import { sha512 } from "@noble/hashes/sha2.js";
import { ed25519 } from "@noble/curves/ed25519.js";

const Point = ed25519.Point;
type Point = InstanceType<typeof Point>;

/** The order of the prime-order subgroup. */
const ORDER = Point.Fn.ORDER;

function fromHex(hex: string): Uint8Array {
    const out = new Uint8Array(hex.length / 2);
    for (let index = 0; index < out.length; index++)
        out[index] = parseInt(hex.slice(index * 2, index * 2 + 2), 16);
    return out;
}

/** The fixed points M and N, the same ones the desktop's exchange uses. */
const M = Point.fromBytes(
    fromHex("5ada7e4bf6ddd9adb6626d32131c6b5c51a1e347a3478f53cfcf441b88eed12e")
);
const N = Point.fromBytes(
    fromHex("10e3df0ae37d8e7a99b5fe74b44672103dbddcbd06af680d71329a11693bc778")
);

export type Spake2Role = "alice" | "bob";

export class Spake2Error extends Error {
    constructor(message: string) {
        super(message);
        this.name = "Spake2Error";
    }
}

function littleEndian(bytes: Uint8Array): bigint {
    let value = 0n;
    for (let index = bytes.length - 1; index >= 0; index -= 1)
        value = (value << 8n) | BigInt(bytes[index] ?? 0);
    return value;
}

/** `scalar` times `point`, for a scalar that is a multiple of eight below eight times the order. */
function timesMultipleOfEight(point: Point, scalar: bigint): Point {
    const eighth = scalar >> 3n;
    return eighth === 0n ? Point.ZERO : point.clearCofactor().multiply(eighth);
}

/** SHA-512 of the password and the password scalar, moved to a multiple of eight by adding multiples of the order. */
export function passwordScalar(password: Uint8Array): {
    readonly hash: Uint8Array;
    readonly scalar: bigint;
} {
    const hash = sha512(password);
    let scalar = littleEndian(hash) % ORDER;
    if (scalar & 1n) scalar += ORDER;
    if (scalar & 2n) scalar += 2n * ORDER;
    if (scalar & 4n) scalar += 4n * ORDER;
    return { hash, scalar };
}

function lengthPrefixed(parts: ReadonlyArray<Uint8Array>): Uint8Array {
    const total = parts.reduce((sum, part) => sum + 8 + part.length, 0);
    const out = new Uint8Array(total);
    const view = new DataView(out.buffer);
    let offset = 0;
    for (const part of parts) {
        view.setBigUint64(offset, BigInt(part.length), true);
        out.set(part, offset + 8);
        offset += 8 + part.length;
    }
    return out;
}

/** One side of one exchange. `random` (64 bytes) is drawn from the platform CSPRNG unless a test passes it. */
export class Spake2 {
    /** Our 32-byte message for the peer. */
    readonly message: Uint8Array;
    private readonly secret: bigint;
    private readonly password: { readonly hash: Uint8Array; readonly scalar: bigint };
    private done = false;

    constructor(
        private readonly role: Spake2Role,
        private readonly myName: Uint8Array,
        private readonly theirName: Uint8Array,
        password: Uint8Array,
        random: Uint8Array = crypto.getRandomValues(new Uint8Array(64))
    ) {
        if (random.length !== 64) throw new Spake2Error("SPAKE2 needs 64 random bytes.");
        const reduced = littleEndian(random) % ORDER;
        if (reduced === 0n) throw new Spake2Error("SPAKE2 drew a zero scalar.");
        // The private scalar is kept multiplied by the cofactor.
        this.secret = reduced << 3n;
        this.password = passwordScalar(password);
        const mask = timesMultipleOfEight(role === "alice" ? M : N, this.password.scalar);
        this.message = Point.BASE.multiply(reduced).clearCofactor().add(mask).toBytes();
    }

    /** The 64-byte shared key from the peer's message. Both sides get the same one only with the same password. */
    finish(theirMessage: Uint8Array): Uint8Array {
        if (this.done) throw new Spake2Error("This SPAKE2 exchange is already finished.");
        if (theirMessage.length !== 32)
            throw new Spake2Error("The SPAKE2 message is not 32 bytes.");
        let theirs: Point;
        try {
            theirs = Point.fromBytes(theirMessage, true);
        } catch {
            throw new Spake2Error("The SPAKE2 message is not a point on the curve.");
        }
        this.done = true;
        const unmasked = theirs.subtract(
            timesMultipleOfEight(this.role === "alice" ? N : M, this.password.scalar)
        );
        const shared = timesMultipleOfEight(unmasked, this.secret).toBytes();
        const [first, second] =
            this.role === "alice" ? [this.myName, this.theirName] : [this.theirName, this.myName];
        const [firstMessage, secondMessage] =
            this.role === "alice" ? [this.message, theirMessage] : [theirMessage, this.message];
        return sha512(
            lengthPrefixed([first, second, firstMessage, secondMessage, shared, this.password.hash])
        );
    }
}
