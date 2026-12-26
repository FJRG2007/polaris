/**
 * A WireGuard key pair for a device that dials the router: made here, handed over
 * once and never kept. The router's own private key is a different matter - it is
 * made on the router and never read. Server-only.
 */

import { generateKeyPairSync } from "node:crypto";

/** Raw X25519 keys are the last 32 bytes of their DER encodings. */
export function newKeyPair(): { privateKey: string; publicKey: string } {
    const pair = generateKeyPairSync("x25519");
    const raw = (der: Buffer) => der.subarray(der.length - 32).toString("base64");
    return {
        privateKey: raw(pair.privateKey.export({ format: "der", type: "pkcs8" })),
        publicKey: raw(pair.publicKey.export({ format: "der", type: "spki" }))
    };
}
