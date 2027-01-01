/**
 * Client certificates: what a device holds to be let into a service that asks for one.
 *
 * One authority signs them all, made the first time one is needed and kept with its key
 * sealed. The edge checks that signature; which certificates are still good, and what
 * each opens, is told to the edge with the rest of the firewall's lists, so taking one
 * away works without waiting for it to expire.
 *
 * A device's private key is made in a private folder that is removed at once, handed over
 * once, and never stored.
 */

import { tmpdir } from "node:os";
import { join } from "node:path";
import { prisma } from "@polaris/db";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { getSetting, swapSetting } from "@/lib/setting-store";
import { openText, sealText } from "@/lib/tls/managed-certificates";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { randomBytes, randomUUID, X509Certificate } from "node:crypto";
import type { CertScope, ClientCertRow, IssuedCert } from "@/lib/firewall/client-certs-schema";

const run = promisify(execFile);

const KEY = "firewall.clientAuthority";
const AUTHORITY_DAYS = 7300;
/** The most one scope holds, revoked ones included. */
const PER_SCOPE_MAX = 1000;
const TIMEOUT_MS = 20_000;

interface Authority {
    /** PEM. */
    readonly cert: string;
    /** PEM. */
    readonly key: string;
}

async function openssl(dir: string, args: readonly string[]): Promise<void> {
    await run("openssl", [...args], { cwd: dir, timeout: TIMEOUT_MS });
}

/** Run `work` in a folder only this process can read, gone when it ends. */
async function inPrivateDir<T>(work: (dir: string) => Promise<T>): Promise<T> {
    const dir = await mkdtemp(join(tmpdir(), "polaris-cert-"));
    try {
        return await work(dir);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}

const newKey = (dir: string, file: string) =>
    openssl(dir, [
        ...["genpkey", "-algorithm", "EC", "-pkeyopt", "ec_paramgen_curve:P-256"],
        ...["-out", file]
    ]);

/** An OpenSSL configuration of our own, so nothing the system's adds ends up inside. */
const requestConfig = (name: string, extensions: readonly string[] = []) =>
    [
        "[req]",
        "distinguished_name=dn",
        "prompt=no",
        "string_mask=utf8only",
        ...(extensions.length > 0 ? ["x509_extensions=v3"] : []),
        "[dn]",
        "O=Polaris",
        `CN=${name}`,
        ...(extensions.length > 0 ? ["[v3]", ...extensions] : []),
        ""
    ].join("\n");

function makeAuthority(): Promise<Authority> {
    return inPrivateDir(async (dir) => {
        await newKey(dir, "ca.key");
        await writeFile(
            join(dir, "ca.cnf"),
            requestConfig(`Polaris devices ${randomBytes(4).toString("hex")}`, [
                "basicConstraints=critical,CA:TRUE,pathlen:0",
                "keyUsage=critical,keyCertSign,cRLSign",
                "subjectKeyIdentifier=hash"
            ])
        );
        await openssl(dir, [
            ...["req", "-x509", "-new", "-sha256", "-config", "ca.cnf"],
            ...["-key", "ca.key", "-days", String(AUTHORITY_DAYS), "-out", "ca.crt"]
        ]);
        const [cert, key] = await Promise.all([
            readFile(join(dir, "ca.crt"), "utf8"),
            readFile(join(dir, "ca.key"), "utf8")
        ]);
        return { cert, key };
    });
}

function readAuthority(stored: string): Authority {
    const opened = openText(stored);
    // Never replaced by a new one: that would turn away every device already set up.
    if (!opened) throw new Error("the authority for client certificates cannot be read");
    return JSON.parse(opened) as Authority;
}

/** The authority, made the first time it is asked for. */
export async function clientAuthority(): Promise<Authority> {
    const stored = await getSetting(KEY);
    if (stored) return readAuthority(stored);
    const made = await makeAuthority();
    if (await swapSetting(KEY, null, sealText(JSON.stringify(made)))) return made;
    // Another process made one first, and that is the one the edge was given.
    const theirs = await getSetting(KEY);
    if (!theirs) throw new Error("the authority for client certificates was not kept");
    return readAuthority(theirs);
}

export type IssueRefusal = "limit" | "request";

/** Issue one for a scope the caller was already found to manage. */
export async function issueClientCert(
    scope: CertScope,
    input: { readonly name: string; readonly days: number; readonly request: string }
): Promise<IssuedCert | { readonly refused: IssueRefusal }> {
    const where = scopeWhere(scope);
    if ((await prisma.wafClientCert.count({ where })) >= PER_SCOPE_MAX) return { refused: "limit" };
    const authority = await clientAuthority();
    return inPrivateDir(async (dir) => {
        const own = input.request === "";
        await Promise.all([
            writeFile(join(dir, "ca.crt"), authority.cert),
            writeFile(join(dir, "ca.key"), authority.key, { mode: 0o600 }),
            writeFile(
                join(dir, "device.ext"),
                "basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=clientAuth\n"
            ),
            // The name people gave it stays out of the certificate: every service the
            // device visits can read what is in there.
            writeFile(join(dir, "device.cnf"), requestConfig(randomUUID()))
        ]);
        if (own) {
            await newKey(dir, "device.key");
            await openssl(dir, [
                ...["req", "-new", "-sha256", "-config", "device.cnf"],
                ...["-key", "device.key", "-out", "device.csr"]
            ]);
        } else {
            await writeFile(join(dir, "device.csr"), `${input.request}\n`);
            const signed = await openssl(dir, [
                ...["req", "-in", "device.csr", "-config", "device.cnf", "-noout", "-verify"]
            ]).then(
                () => true,
                () => false
            );
            if (!signed) return { refused: "request" as const };
        }
        await openssl(dir, [
            ...["x509", "-req", "-sha256", "-in", "device.csr", "-CA", "ca.crt", "-CAkey", "ca.key"],
            ...["-set_serial", `0x4${randomBytes(15).toString("hex")}`, "-days", String(input.days)],
            ...["-extfile", "device.ext", "-out", "device.crt"]
        ]);
        const certificate = await readFile(join(dir, "device.crt"), "utf8");
        const bundle = own ? await bundled(dir) : null;
        const read = new X509Certificate(certificate);
        await prisma.wafClientCert.create({
            data: {
                ...where,
                name: input.name,
                fingerprint: read.fingerprint256.replaceAll(":", "").toLowerCase(),
                expiresAt: new Date(read.validTo)
            }
        });
        return { certificate, bundle };
    });
}

/** The key and the certificate as the one file phones and computers install. */
async function bundled(dir: string): Promise<IssuedCert["bundle"]> {
    const password = randomBytes(9).toString("base64url");
    // Through a file, never the command line, where any process could read it.
    await writeFile(join(dir, "password"), password, { mode: 0o600 });
    // The older ciphers on purpose: many iPhones and Macs refuse the ones OpenSSL picks
    // now. The file is made on request, handed over once and never kept.
    await openssl(dir, [
        ...["pkcs12", "-export", "-in", "device.crt", "-inkey", "device.key", "-name", "Polaris"],
        ...["-keypbe", "PBE-SHA1-3DES", "-certpbe", "PBE-SHA1-3DES", "-macalg", "sha1"],
        ...["-passout", "file:password", "-out", "device.p12"]
    ]);
    const [key, pkcs12] = await Promise.all([
        readFile(join(dir, "device.key"), "utf8"),
        readFile(join(dir, "device.p12"))
    ]);
    return { key, pkcs12: pkcs12.toString("base64"), password };
}

function scopeWhere({ scopeType, scopeId }: CertScope): CertScope {
    return { scopeType, scopeId: scopeType === "global" ? "" : scopeId };
}

/** A scope's certificates, newest first. */
export async function listClientCerts(scope: CertScope): Promise<ClientCertRow[]> {
    const rows = await prisma.wafClientCert.findMany({
        where: scopeWhere(scope),
        orderBy: { createdAt: "desc" },
        take: PER_SCOPE_MAX,
        select: { id: true, name: true, createdAt: true, expiresAt: true, revokedAt: true }
    });
    return rows.map((row) => ({
        id: row.id,
        name: row.name,
        createdAt: row.createdAt.toISOString(),
        expiresAt: row.expiresAt.toISOString(),
        revokedAt: row.revokedAt?.toISOString() ?? null
    }));
}

/** Stop a certificate from opening anything. False when the scope has no such one. */
export async function revokeClientCert(scope: CertScope, id: string): Promise<boolean> {
    const revoked = await prisma.wafClientCert.updateMany({
        where: { ...scopeWhere(scope), id, revokedAt: null },
        data: { revokedAt: new Date() }
    });
    return revoked.count > 0;
}
