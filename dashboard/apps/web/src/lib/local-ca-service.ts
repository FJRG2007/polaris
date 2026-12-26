/**
 * Local trust anchor for the LAN hostnames the dashboard serves (polaris.local and
 * friends), which cannot get a public certificate because the name never resolves
 * on the internet. On first start Polaris mints a small internal CA and a leaf
 * certificate for those names, hands the leaf to Traefik as its default
 * certificate (via the file provider's dynamic directory), and exposes the CA root
 * for the operator to install once on their devices - after which polaris.local is
 * a normal trusted-HTTPS origin instead of a click-through warning.
 *
 * Everything here is best-effort and non-destructive: if OpenSSL is missing or a
 * step fails, no dynamic TLS file is written and Traefik keeps serving its built-in
 * self-signed default, so the dashboard is never taken offline by this.
 */

import { join } from "node:path";
import { prisma } from "@polaris/db";
import { promisify } from "node:util";
import { loadEnv } from "@polaris/config";
import { networkInterfaces } from "node:os";
import { X509Certificate } from "node:crypto";
import { execFile } from "node:child_process";
import { getHostLanIps } from "@/lib/host-address";
import { configuredLocalName, getLocalName } from "@/lib/local-name";
import { dynamicDir, writeDynamicFile } from "@/lib/traefik-dynamic";
import { mkdir, readFile, writeFile, access } from "node:fs/promises";

const run = promisify(execFile);

/** Where the CA key/cert and the leaf live durably (survives container restarts). */
function caDir(): string {
    return join(loadEnv().POLARIS_DATA_DIR, "ca");
}

/** The Traefik file-provider directory, shared with the edge container. Both mount
 *  the same volume at this path, so a file written here is readable there verbatim. */
const CA_KEY = "ca.key";
const CA_CRT = "ca.crt";
const LEAF_KEY = "leaf.key";
const LEAF_CRT = "leaf.crt";
/** Names Traefik serves the dashboard on, published as the leaf's default cert. */
const DYNAMIC_CRT = "polaris-local.crt";
const DYNAMIC_KEY = "polaris-local.key";
const DYNAMIC_TLS = "polaris-tls.yml";

async function exists(path: string): Promise<boolean> {
    try {
        await access(path);
        return true;
    } catch {
        return false;
    }
}

/**
 * The DNS + IP names the leaf should be valid for: the mDNS hostname and its
 * `.local` form, an optional configured public domain, every LAN/internal hostname
 * Polaris serves (so free sslip.io subdomains and *.plr.local app names are
 * trusted-HTTPS too, like polaris.local), and the addresses a browser can actually
 * reach this server on.
 *
 * The set is sorted, and deliberately excludes the addresses of the container's own
 * docker networks. Those change every time the container is recreated, and the leaf
 * is re-issued whenever this set changes - so including them meant a brand new
 * certificate on every single deploy. A trust decision the operator already made
 * (installing the CA is fine, but an accepted browser exception is per certificate)
 * died with it, and the first thing to break is the one connection with nowhere to
 * show a warning: the terminal's WebSocket, which browsers refuse outright rather
 * than offering to continue. The address a browser really uses is the host's, which
 * the mDNS responder publishes and the edge is configured with.
 *
 * Exported for its test: what has to hold is a property of the list itself - stable
 * across restarts, and free of addresses that exist only inside docker - which is
 * worth pinning without generating a certificate to read it back out of.
 */
export async function subjectAltNames(): Promise<string[]> {
    const configured = configuredLocalName();
    // The name the responder won on the network (`polaris-2.local` when another box
    // had the first), beside the configured one an older responder still advertises.
    const local = await getLocalName().catch(() => configured);
    const dns = new Set<string>([
        configured.host,
        configured.fqdn,
        local.host,
        local.fqdn,
        "polaris",
        "polaris.local",
        "plr.local",
        "*.plr.local",
        local.appDomain,
        `*.${local.appDomain}`,
        "localhost"
    ]);
    const publicDomain = process.env.POLARIS_PUBLIC_DOMAIN;
    if (publicDomain && publicDomain !== "polaris.internal") dns.add(publicDomain);

    // Every internal-cert domain (free sslip.io LAN subdomains, .plr.local app names)
    // so Traefik's default cert actually matches them instead of throwing a warning.
    // Ordered by the database rather than by insertion, so the same set of domains
    // never reads as a changed one.
    try {
        const internal = await prisma.domain.findMany({
            where: { certResolver: "internal" },
            select: { hostname: true },
            orderBy: { hostname: "asc" }
        });
        for (const domain of internal) {
            const hostname = domain.hostname.trim().toLowerCase();
            if (hostname && dns.size < 200) dns.add(hostname);
        }
    } catch {
        // The DB may not be reachable at first-boot CA generation; static names still apply.
    }

    const ips = new Set<string>(["127.0.0.1"]);
    // The addresses this machine holds now. The one written at install is only a
    // hint for when none is known: a server that moved network no longer has it,
    // and a certificate naming it does nothing for the address it is reached on.
    const lanIps = await getHostLanIps().catch(() => []);
    for (const ip of lanIps) ips.add(ip);
    const configuredIp = process.env.POLARIS_PUBLIC_IP;
    if (lanIps.length === 0 && configuredIp && /^\d{1,3}(\.\d{1,3}){3}$/.test(configuredIp))
        ips.add(configuredIp);
    // Its addresses on the isolated networks, which devices there reach it on.
    const legIps = await import("@/lib/router/equipment/leg-service")
        .then((legs) => legs.edgeLegAddresses())
        .catch((): string[] => []);
    for (const ip of legIps) ips.add(ip);
    // Only when Polaris runs on the machine directly: there its own interfaces are
    // the ones a browser connects to. In a container they are docker bridges, whose
    // addresses no client can use and which change on every recreate.
    if (!(await inContainer())) {
        for (const list of Object.values(networkInterfaces())) {
            for (const info of list ?? []) {
                if (info.family === "IPv4" && !info.internal) ips.add(info.address);
            }
        }
    }
    return [
        ...[...dns].sort().map((name) => `DNS:${name}`),
        ...[...ips].sort().map((ip) => `IP:${ip}`)
    ];
}

/** Whether this process runs inside a container (the marker Docker writes). */
async function inContainer(): Promise<boolean> {
    return exists("/.dockerenv");
}

/** Generate the CA (once) and a leaf for the current names, if not already present.
 *  Returns the paths, or null when OpenSSL is unavailable or generation failed. */
async function ensureCertificates(): Promise<{
    leafCrt: string;
    leafKey: string;
    caCrt: string;
} | null> {
    const dir = caDir();
    await mkdir(dir, { recursive: true });
    const caKey = join(dir, CA_KEY);
    const caCrt = join(dir, CA_CRT);
    const leafKey = join(dir, LEAF_KEY);
    const leafCrt = join(dir, LEAF_CRT);

    try {
        if (!(await exists(caCrt)) || !(await exists(caKey))) {
            await run("openssl", [
                "req",
                "-x509",
                "-newkey",
                "rsa:2048",
                "-sha256",
                "-nodes",
                "-keyout",
                caKey,
                "-out",
                caCrt,
                "-days",
                "3650",
                "-subj",
                "/O=Polaris/CN=Polaris Local CA",
                "-addext",
                "basicConstraints=critical,CA:TRUE,pathlen:0",
                "-addext",
                "keyUsage=critical,keyCertSign,cRLSign"
            ]);
        }

        // (Re)issue the leaf when missing or when the SAN set changed (e.g. a new IP
        // or a newly added LAN domain).
        const sanLine = `subjectAltName=${(await subjectAltNames()).join(",")}`;
        const sanMarker = join(dir, "leaf.san");
        const priorSan = (await exists(sanMarker)) ? await readFile(sanMarker, "utf8") : "";
        if (!(await exists(leafCrt)) || !(await exists(leafKey)) || priorSan.trim() !== sanLine) {
            const csr = join(dir, "leaf.csr");
            const ext = join(dir, "leaf.ext");
            await writeFile(
                ext,
                [
                    "basicConstraints=CA:FALSE",
                    "keyUsage=digitalSignature,keyEncipherment",
                    "extendedKeyUsage=serverAuth",
                    sanLine
                ].join("\n"),
                "utf8"
            );
            await run("openssl", [
                "req",
                "-newkey",
                "rsa:2048",
                "-nodes",
                "-keyout",
                leafKey,
                "-out",
                csr,
                "-subj",
                "/O=Polaris/CN=polaris.local"
            ]);
            await run("openssl", [
                "x509",
                "-req",
                "-in",
                csr,
                "-CA",
                caCrt,
                "-CAkey",
                caKey,
                "-CAcreateserial",
                "-out",
                leafCrt,
                "-days",
                "825",
                "-sha256",
                "-extfile",
                ext
            ]);
            await writeFile(sanMarker, sanLine, "utf8");
        }
        return { leafCrt, leafKey, caCrt };
    } catch (error) {
        console.error(
            "polaris: local CA generation skipped:",
            error instanceof Error ? error.message : error
        );
        return null;
    }
}

/**
 * Ensure the local CA + leaf exist and publish the leaf as Traefik's default
 * certificate for the LAN hostnames. Idempotent and best-effort; safe to call on
 * every startup. A failure leaves Traefik's self-signed default in place.
 */
export async function ensureLocalCa(): Promise<void> {
    const certs = await ensureCertificates();
    if (!certs) return;

    const dyn = dynamicDir();
    const crtPath = join(dyn, DYNAMIC_CRT);
    const keyPath = join(dyn, DYNAMIC_KEY);
    try {
        // Serve the full chain (leaf + CA) so a client that trusts the root validates.
        const [leaf, ca, key] = await Promise.all([
            readFile(certs.leafCrt, "utf8"),
            readFile(certs.caCrt, "utf8"),
            readFile(certs.leafKey, "utf8")
        ]);
        await writeDynamicFile(DYNAMIC_CRT, `${leaf.trimEnd()}\n${ca.trimEnd()}\n`);
        await writeDynamicFile(DYNAMIC_KEY, key);
        const tls = [
            "tls:",
            "  stores:",
            "    default:",
            "      defaultCertificate:",
            `        certFile: ${crtPath}`,
            `        keyFile: ${keyPath}`,
            "  certificates:",
            `    - certFile: ${crtPath}`,
            `      keyFile: ${keyPath}`,
            ""
        ].join("\n");
        await writeDynamicFile(DYNAMIC_TLS, tls);
    } catch (error) {
        console.error(
            "polaris: publishing local TLS default failed:",
            error instanceof Error ? error.message : error
        );
    }
}

/** The CA root certificate (PEM) for the operator to install as a trust anchor, or
 *  null when it has not been generated yet. Public material - never the CA key. */
export async function readLocalCaRoot(): Promise<string | null> {
    try {
        return await readFile(join(caDir(), CA_CRT), "utf8");
    } catch {
        return null;
    }
}

/**
 * SHA-256 of the CA root (lowercase hex of its DER), for `GET /api/instance`: a
 * client that learns it over the usual, publicly trusted address can then accept
 * this CA's certificates on a proven local address without the operator
 * installing anything. Reads the existing root only - never mints one - so an
 * install with no CA yet (or an unreadable one) publishes nothing.
 */
export async function localCaFingerprints(): Promise<string[]> {
    const pem = await readLocalCaRoot();
    if (!pem) return [];
    try {
        return [new X509Certificate(pem).fingerprint256.replaceAll(":", "").toLowerCase()];
    } catch {
        return [];
    }
}
