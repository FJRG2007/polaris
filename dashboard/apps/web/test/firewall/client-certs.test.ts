/**
 * Client certificates end to end short of the edge itself: a real authority, a real
 * certificate, and a real TLS handshake with what a device would install.
 */

import { join } from "node:path";
import { tmpdir } from "node:os";
import type { TLSSocket } from "node:tls";
import type { AddressInfo } from "node:net";
import { execFileSync } from "node:child_process";
import { createServer, request } from "node:https";
import { createHash, X509Certificate } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const { settings, rows } = vi.hoisted(() => ({
    settings: new Map<string, string>(),
    rows: [] as Record<string, unknown>[]
}));
vi.mock("@/lib/setting-store", () => ({
    getSetting: async (key: string) => settings.get(key) ?? null,
    swapSetting: async (key: string, expected: string | null, value: string) => {
        if ((settings.get(key) ?? null) !== expected) return false;
        settings.set(key, value);
        return true;
    }
}));
vi.mock("@/lib/tls/managed-certificates", () => ({
    sealText: (value: string) => `sealed:${value}`,
    openText: (value: string) => (value.startsWith("sealed:") ? value.slice(7) : null)
}));
vi.mock("@polaris/db", () => ({
    prisma: {
        wafClientCert: {
            count: async () => rows.length,
            create: async ({ data }: { data: Record<string, unknown> }) => void rows.push(data)
        }
    }
}));

const { clientAuthority, issueClientCert } = await import("@/lib/firewall/client-certs");
const SCOPE = { scopeType: "project", scopeId: "p1" } as const;

interface Seen {
    readonly authorized: boolean;
    readonly fingerprint: string | null;
}

beforeEach(() => {
    settings.clear();
    rows.length = 0;
});

async function issue(name: string, days: number) {
    const issued = await issueClientCert(SCOPE, { name, days, request: "" });
    if (!("bundle" in issued) || !issued.bundle) throw new Error("no bundle");
    return { certificate: issued.certificate, bundle: issued.bundle };
}

/** What a server that trusts the authority makes of a device that connects. */
async function shake(device: { pfx?: Buffer; passphrase?: string }): Promise<Seen | undefined> {
    const own = await issue("server", 30);
    const { cert: ca } = await clientAuthority();
    const seen: Seen[] = [];
    const server = createServer(
        { cert: own.certificate, key: own.bundle.key, ca, requestCert: true, rejectUnauthorized: false },
        (req, res) => {
            const socket = req.socket as TLSSocket;
            const raw = socket.getPeerCertificate(true).raw as Buffer | undefined;
            seen.push({
                authorized: socket.authorized,
                fingerprint: raw ? createHash("sha256").update(raw).digest("hex") : null
            });
            res.end();
        }
    );
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const { port } = server.address() as AddressInfo;
    await new Promise<void>((done, fail) => {
        // The server's own certificate is not what is under test.
        const options = { host: "127.0.0.1", port, rejectUnauthorized: false, agent: false as const };
        request({ ...options, ...device }, (res) => {
            res.resume();
            res.on("end", done);
        })
            .on("error", fail)
            .end();
    });
    server.close();
    return seen[0];
}

describe("client certificates", () => {
    it("makes one a device can install and be let in with", async () => {
        const { certificate, bundle } = await issue("Sara's phone", 365);
        const { fingerprint, expiresAt } = rows[0] as { fingerprint: string; expiresAt: Date };
        expect(rows[0]).toMatchObject({ ...SCOPE, name: "Sara's phone" });
        const days = (expiresAt.getTime() - Date.now()) / 86_400_000;
        expect(days).toBeGreaterThan(364);
        expect(days).toBeLessThan(366);
        expect(new X509Certificate(certificate).subject).not.toContain("Sara");

        const pfx = Buffer.from(bundle.pkcs12, "base64");
        expect(await shake({ pfx, passphrase: bundle.password })).toEqual({
            authorized: true,
            fingerprint
        });
        expect(await shake({})).toMatchObject({ authorized: false });
    });

    it("keeps one authority, and never replaces one it cannot read", async () => {
        const [one, other] = await Promise.all([clientAuthority(), clientAuthority()]);
        expect(one.cert).toBe(other.cert);
        expect(new X509Certificate(one.cert).ca).toBe(true);

        settings.set("firewall.clientAuthority", "unreadable");
        await expect(clientAuthority()).rejects.toThrow();
        expect(settings.get("firewall.clientAuthority")).toBe("unreadable");
    });

    it("refuses a signing request it cannot check", async () => {
        const asked =
            "-----BEGIN CERTIFICATE REQUEST-----\nAAAA\n-----END CERTIFICATE REQUEST-----";
        const answer = await issueClientCert(SCOPE, { name: "x", days: 30, request: asked });
        expect(answer).toEqual({ refused: "request" });
        expect(rows).toHaveLength(0);
    });

    it("signs a key made elsewhere as a device's and nothing more", async () => {
        const cwd = mkdtempSync(join(tmpdir(), "csr-"));
        // Asks to be an authority itself, which is not for it to say.
        writeFileSync(
            join(cwd, "c.cnf"),
            "[req]\ndistinguished_name=dn\nprompt=no\nreq_extensions=v3\n[dn]\nCN=theirs\n[v3]\nbasicConstraints=critical,CA:TRUE\n"
        );
        execFileSync(
            "openssl",
            [
                ...["req", "-new", "-newkey", "rsa:2048", "-nodes"],
                ...["-keyout", "k", "-out", "r", "-config", "c.cnf"]
            ],
            { windowsHide: true, cwd, stdio: "ignore" }
        );
        const asked = readFileSync(join(cwd, "r"), "utf8").trim();
        rmSync(cwd, { recursive: true });
        const issued = await issueClientCert(SCOPE, { name: "x", days: 30, request: asked });
        if (!("certificate" in issued)) throw new Error("refused");
        expect(issued.bundle).toBeNull();
        const cert = new X509Certificate(issued.certificate);
        expect(cert.ca).toBe(false);
        expect(cert.checkIssued(new X509Certificate((await clientAuthority()).cert))).toBe(true);
    });
});
