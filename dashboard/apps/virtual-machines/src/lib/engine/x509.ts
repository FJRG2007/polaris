/**
 * Polaris's own client certificate for an Incus server: a P-256 key and a
 * self-signed X.509 v3 certificate for it, made with node:crypto alone. Incus
 * trusts a client by its certificate's fingerprint, so nothing beyond a valid
 * self-signed certificate is needed, and no dependency is taken for it.
 *
 * DER is written by hand: a handful of fixed structures (RFC 5280), each one
 * length-prefixed. node:crypto parses the result back in the tests.
 *
 * Server-only.
 */

import { createHash, generateKeyPairSync, randomBytes, sign, X509Certificate } from "node:crypto";

function length(size: number): Buffer {
    if (size < 0x80) return Buffer.from([size]);
    const bytes: number[] = [];
    for (let left = size; left > 0; left >>= 8) bytes.unshift(left & 0xff);
    return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function tlv(tag: number, ...parts: Buffer[]): Buffer {
    const body = Buffer.concat(parts);
    return Buffer.concat([Buffer.from([tag]), length(body.length), body]);
}

const sequence = (...parts: Buffer[]) => tlv(0x30, ...parts);
const set = (...parts: Buffer[]) => tlv(0x31, ...parts);

function oid(dotted: string): Buffer {
    const [first = 0, second = 0, ...rest] = dotted.split(".").map(Number);
    const bytes = [first * 40 + second];
    for (const arc of rest) {
        const chunk = [arc & 0x7f];
        for (let left = arc >> 7; left > 0; left >>= 7) chunk.unshift((left & 0x7f) | 0x80);
        bytes.push(...chunk);
    }
    return tlv(0x06, Buffer.from(bytes));
}

/** DER takes the shortest form: a leading zero only in front of a set high bit. */
function positiveInteger(bytes: Buffer): Buffer {
    let start = 0;
    while (start < bytes.length - 1 && bytes[start] === 0 && !(bytes[start + 1]! & 0x80)) start++;
    const minimal = bytes.subarray(start);
    return tlv(0x02, minimal[0]! & 0x80 ? Buffer.concat([Buffer.from([0]), minimal]) : minimal);
}

/** UTCTime up to 2049, GeneralizedTime after, as RFC 5280 asks. */
function time(date: Date): Buffer {
    const iso = date.toISOString().replace(/[-:T]/g, "").slice(0, 14);
    return date.getUTCFullYear() < 2050 ? tlv(0x17, Buffer.from(`${iso.slice(2)}Z`)) : tlv(0x18, Buffer.from(`${iso}Z`));
}

const ECDSA_SHA256 = sequence(oid("1.2.840.10045.4.3.2"));

function name(commonName: string): Buffer {
    return sequence(set(sequence(oid("2.5.4.3"), tlv(0x0c, Buffer.from(commonName, "utf8")))));
}

export interface ClientIdentity {
    readonly certificatePem: string;
    readonly keyPem: string;
    /** SHA-256 of the certificate's DER, lowercase hex: how Incus names it. */
    readonly fingerprint: string;
}

/** A new key and a certificate for it, valid for `years` from now. */
export function createClientIdentity(commonName = "polaris", years = 20, now = new Date()): ClientIdentity {
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const until = new Date(now);
    until.setUTCFullYear(until.getUTCFullYear() + years);
    const serial = randomBytes(16);
    // Client authentication only: extKeyUsage = id-kp-clientAuth.
    const extensions = tlv(
        0xa3,
        sequence(sequence(oid("2.5.29.37"), tlv(0x04, sequence(oid("1.3.6.1.5.5.7.3.2")))))
    );
    const tbs = sequence(
        tlv(0xa0, tlv(0x02, Buffer.from([2]))),
        positiveInteger(serial),
        ECDSA_SHA256,
        name(commonName),
        sequence(time(new Date(now.getTime() - 60_000)), time(until)),
        name(commonName),
        publicKey.export({ type: "spki", format: "der" }),
        extensions
    );
    const signature = sign("sha256", tbs, { key: privateKey, dsaEncoding: "der" });
    const der = sequence(tbs, ECDSA_SHA256, tlv(0x03, Buffer.from([0]), signature));
    const body = der.toString("base64").replace(/(.{64})/g, "$1\n").trimEnd();
    return {
        certificatePem: `-----BEGIN CERTIFICATE-----\n${body}\n-----END CERTIFICATE-----\n`,
        keyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
        fingerprint: createHash("sha256").update(der).digest("hex")
    };
}

/** A PEM certificate's SHA-256 fingerprint, lowercase hex, or null for one that does not parse. */
export function certificateFingerprint(pem: string): string | null {
    try {
        return createHash("sha256").update(new X509Certificate(pem).raw).digest("hex");
    } catch {
        return null;
    }
}
