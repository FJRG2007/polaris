/**
 * Virtual machines' pure parts: its own client certificate, the catalog and
 * input schemas, trust tokens, what setting Incus up runs on a server, and its
 * data migration under the host's rules.
 */

import { join } from "node:path";
import { readFileSync } from "node:fs";
import { X509Certificate } from "node:crypto";
import { describe, expect, it } from "vitest";
import { installSteps, loopbackTarget } from "../../../virtual-machines/src/lib/install-plan";
import { certificateFingerprint, createClientIdentity } from "../../../virtual-machines/src/lib/engine/x509";
import { CATALOG, createSchema, decodeTrustToken, productKey, splitAddress } from "../../../virtual-machines/src/model/catalog";

const CONNECTION = "0190a7d2-6f3e-7c11-9a0b-3c4d5e6f7a8b";

describe("client certificate", () => {
    it("is a self-signed X.509 certificate node:crypto reads and verifies", () => {
        const identity = createClientIdentity("polaris", 20, new Date("2026-12-02T00:00:00Z"));
        const certificate = new X509Certificate(identity.certificatePem);
        expect(certificate.subject).toBe("CN=polaris");
        expect(certificate.issuer).toBe("CN=polaris");
        expect(certificate.verify(certificate.publicKey)).toBe(true);
        expect(certificate.keyUsage).toEqual(["1.3.6.1.5.5.7.3.2"]);
        expect(new Date(certificate.validTo).getUTCFullYear()).toBe(2046);
        expect(certificateFingerprint(identity.certificatePem)).toBe(identity.fingerprint);
        expect(identity.keyPem).toContain("PRIVATE KEY");
    });

    it("is a new key every time", () => {
        expect(createClientIdentity().fingerprint).not.toBe(createClientIdentity().fingerprint);
    });

    it("dates past 2049 as GeneralizedTime", () => {
        const certificate = new X509Certificate(createClientIdentity("polaris", 30, new Date("2030-01-01T00:00:00Z")).certificatePem);
        expect(new Date(certificate.validTo).getUTCFullYear()).toBe(2060);
    });
});

describe("catalog", () => {
    it("lists Linux images by alias, Windows from an ISO, and Apple as needing a Mac", () => {
        expect(CATALOG.filter((one) => one.family === "linux").every((one) => one.alias && !one.unavailable)).toBe(true);
        expect(CATALOG.find((one) => one.id === "windows")).toMatchObject({ family: "windows", container: false });
        expect(CATALOG.filter((one) => one.family === "apple").map((one) => one.unavailable)).toEqual(["needsMac", "needsMac"]);
    });

    const base = { connectionId: CONNECTION, name: "Web-1 ", image: "ubuntu-24.04", kind: "virtual-machine", cpus: 2, memoryMiB: 2048, diskGiB: 20 };

    it("normalizes the name and accepts a Linux machine", () => {
        const parsed = createSchema.parse(base);
        expect(parsed.name).toBe("web-1");
        expect(parsed.start).toBe(true);
    });

    it("refuses Apple systems, a Windows container and Windows without an ISO", () => {
        expect(createSchema.safeParse({ ...base, image: "macos" }).success).toBe(false);
        expect(createSchema.safeParse({ ...base, image: "windows", kind: "container", isoVolume: "win11" }).success).toBe(false);
        expect(createSchema.safeParse({ ...base, image: "windows" }).success).toBe(false);
        expect(createSchema.safeParse({ ...base, image: "windows", isoVolume: "win11" }).success).toBe(true);
    });

    it("refuses names Incus would, and sizes out of range", () => {
        for (const name of ["1web", "web_1", "-web", "web-", "a".repeat(64), "web;reboot"]) expect(createSchema.safeParse({ ...base, name }).success).toBe(false);
        expect(createSchema.safeParse({ ...base, cpus: 0 }).success).toBe(false);
        expect(createSchema.safeParse({ ...base, memoryMiB: 128 }).success).toBe(false);
    });

    it("reads a product key in any case and nothing else", () => {
        expect(productKey.parse(" abcde-12345-fghij-67890-klmno ")).toBe("ABCDE-12345-FGHIJ-67890-KLMNO");
        expect(productKey.safeParse("ABCDE-12345").success).toBe(false);
    });
});

describe("trust tokens", () => {
    const token = (body: object) => Buffer.from(JSON.stringify(body)).toString("base64");
    const good = { client_name: "polaris", fingerprint: "a".repeat(64), addresses: ["192.0.2.10:8443", "[2001:db8::1]:8443"], secret: "s3cret", expires_at: "0001-01-01T00:00:00Z" };

    it("decodes the token Incus makes", () => {
        expect(decodeTrustToken(token(good))).toMatchObject({ fingerprint: "a".repeat(64), addresses: good.addresses });
    });

    it("refuses anything else", () => {
        expect(decodeTrustToken("not a token")).toBeNull();
        expect(decodeTrustToken(token({ ...good, fingerprint: "xyz" }))).toBeNull();
        expect(decodeTrustToken(token({ ...good, addresses: [] }))).toBeNull();
    });

    it("splits the addresses it names", () => {
        expect(splitAddress("192.0.2.10:8443")).toEqual({ host: "192.0.2.10", port: 8443 });
        expect(splitAddress("[2001:db8::1]:9443")).toEqual({ host: "2001:db8::1", port: 9443 });
        expect(splitAddress("incus.example.test")).toEqual({ host: "incus.example.test", port: 8443 });
        expect(splitAddress("a b:1")).toBeNull();
        expect(splitAddress("host:99999")).toBeNull();
    });
});

describe("setting Incus up on a server", () => {
    it("installs the maintainers' current version where they build it, trusting only their key", () => {
        const steps = installSteps('ID=ubuntu\nVERSION_ID="24.04"\nVERSION_CODENAME=noble\n')!;
        expect(steps.map((step) => step.argv.slice(-2))).toEqual([
            ["-p", "/etc/apt/keyrings"],
            ["tee", "/etc/apt/keyrings/zabbly.asc"],
            ["tee", "/etc/apt/sources.list.d/zabbly-incus-stable.sources"],
            ["apt-get", "update"],
            ["Dpkg::Options::=--force-confold", "incus"]
        ]);
        expect(steps[1]!.input).toMatch(/^-----BEGIN PGP PUBLIC KEY BLOCK-----[\s\S]+-----END PGP PUBLIC KEY BLOCK-----\n$/);
        expect(steps[2]!.input).toContain("Suites: noble\n");
        expect(steps[2]!.input).toContain("Signed-By: /etc/apt/keyrings/zabbly.asc\n");
        for (const release of ["ID=debian\nVERSION_ID=12\nVERSION_CODENAME=bookworm\n", "ID=debian\nVERSION_ID=13\nVERSION_CODENAME=trixie\n"]) expect(installSteps(release)).toHaveLength(5);
    });

    it("installs the distribution's own elsewhere, and says it cannot where there is none", () => {
        expect(installSteps('ID=ubuntu\nVERSION_ID="25.10"\nVERSION_CODENAME=questing\n')?.at(-1)?.argv.at(-1)).toBe("incus");
        expect(installSteps("ID=fedora\nVERSION_ID=43\n")?.[0]?.argv).toEqual(["dnf", "install", "-y", "incus"]);
        expect(installSteps("ID=arch\n")).toHaveLength(1);
        expect(installSteps('ID=debian\nVERSION_ID="11"\nVERSION_CODENAME=bullseye\n')).toBeNull();
        expect(installSteps("ID=alpine\n")).toBeNull();
    });

    it("reaches Incus on the server's loopback whatever it listens on", () => {
        expect(loopbackTarget("")).toEqual({ address: "127.0.0.1", port: 8443 });
        expect(loopbackTarget("[::]:8443")).toEqual({ address: "127.0.0.1", port: 8443 });
        expect(loopbackTarget("0.0.0.0:9443")).toEqual({ address: "127.0.0.1", port: 9443 });
        expect(loopbackTarget("192.0.2.4:8443")).toEqual({ address: "192.0.2.4", port: 8443 });
    });
});

describe("its data migration", () => {
    it("passes the host's rules for an app's own schema", async () => {
        const { migrationRefusal, splitStatements } = await import("@/lib/app-bundles/migrations");
        const sql = readFileSync(join(__dirname, "../../../virtual-machines/migrations/0001_virtual_machines.sql"), "utf8");
        expect(migrationRefusal("virtual-machines", sql)).toBeNull();
        expect(splitStatements(sql)).toHaveLength(5);
        const life = readFileSync(join(__dirname, "../../../virtual-machines/migrations/0002_machine_life.sql"), "utf8");
        expect(migrationRefusal("virtual-machines", life)).toBeNull();
        expect(splitStatements(life)).toHaveLength(5);
    });
});
