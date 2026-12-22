/**
 * A self-signed certificate, made from what node:crypto already has.
 *
 * Android TV's remote protocol identifies a paired client by the certificate it
 * presents, and accepts any: the TV never checks who signed it. So a client is a
 * fresh RSA key and a certificate of one name, made once per TV and stored with
 * the connection. Building the DER by hand is a page and avoids a dependency.
 *
 * Pure (apart from key generation).
 */

import { createSign, generateKeyPairSync, randomBytes } from "node:crypto";

function der(tag: number, ...parts: Array<Buffer | number[]>): Buffer {
    const body = Buffer.concat(parts.map((part) => Buffer.from(part)));
    const length =
        body.length < 0x80
            ? [body.length]
            : body.length < 0x100
              ? [0x81, body.length]
              : [0x82, body.length >> 8, body.length & 0xff];
    return Buffer.concat([Buffer.from([tag, ...length]), body]);
}

const SHA256_WITH_RSA = der(0x30, der(0x06, [0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x0b]), der(0x05));

function name(common: string): Buffer {
    const commonName = der(0x06, [0x55, 0x04, 0x03]);
    return der(0x30, der(0x31, der(0x30, commonName, der(0x0c, Buffer.from(common, "utf8")))));
}

function utc(date: Date): Buffer {
    const two = (value: number): string => String(value).padStart(2, "0");
    const text = `${two(date.getUTCFullYear() % 100)}${two(date.getUTCMonth() + 1)}${two(date.getUTCDate())}${two(date.getUTCHours())}${two(date.getUTCMinutes())}${two(date.getUTCSeconds())}Z`;
    return der(0x17, Buffer.from(text, "ascii"));
}

function pem(label: string, body: Buffer): string {
    const lines = body.toString("base64").match(/.{1,64}/g) ?? [];
    return `-----BEGIN ${label}-----\n${lines.join("\n")}\n-----END ${label}-----\n`;
}

export interface ClientCertificate {
    readonly certPem: string;
    readonly keyPem: string;
}

export function selfSignedCertificate(common: string, now = new Date()): ClientCertificate {
    const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const spki = publicKey.export({ type: "spki", format: "der" });
    // A positive, minimal serial: the high bit clear and the first byte never zero.
    const serial = randomBytes(16);
    serial[0] = (serial[0]! & 0x7f) | 0x40;
    const ends = new Date(now.getTime() + 10 * 365 * 24 * 3600 * 1000);
    const tbs = der(
        0x30,
        der(0xa0, der(0x02, [0x02])),
        der(0x02, serial),
        SHA256_WITH_RSA,
        name(common),
        der(0x30, utc(now), utc(ends)),
        name(common),
        spki
    );
    const signature = createSign("sha256").update(tbs).sign(privateKey);
    const certificate = der(0x30, tbs, SHA256_WITH_RSA, der(0x03, [0x00], signature));
    return {
        certPem: pem("CERTIFICATE", certificate),
        keyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString()
    };
}
