/**
 * The other half of the edge seam: a server that is not this one.
 *
 * Every connected server runs its own Traefik, and a domain on a remote server
 * resolves to that server. That is the whole point - an app on a data-centre box
 * must go on answering when the control plane at the end of somebody's home
 * broadband is switched off, unreachable, or being updated. Polaris pushes
 * configuration to that edge and is never in the request path.
 *
 * Most of what a service needs is already there without this: the container
 * carries Traefik labels, so the route and the firewall exist the moment it
 * starts, read by the server's own docker provider. This is for what a label
 * cannot say - a route that has to dial somewhere other than the container it
 * describes - and for being able to state a route at all when there is no
 * container to hang a label on.
 *
 * **The write is atomic, for exactly the reason the local one is.** One file is
 * how every domain on that server is reached; written in place, an interrupted
 * write leaves it empty, and an empty routing file is an edge answering `404 page
 * not found` for services that are all running perfectly. So it is written beside
 * the target and renamed over it, which a file watcher never observes half-done.
 *
 * Server-only.
 */

import type { GEO_ASN_FILE, GEO_COUNTRY_FILE } from "@polaris/core";
import { randomBytes } from "node:crypto";
import { execCommand, openSshClient, type SshAuth } from "@polaris/ssh";
import { clientCaFor, renderDynamicConfig, type AppRoute, type Router } from "@/lib/deploy/router";
import { quoteArg, DYNAMIC_DIR, EDGE_INTEL_DIR, EDGE_INTEL_FILE } from "@polaris/deploy";

/**
 * How a pushed route ranks against the one a container declares in its own labels.
 *
 * Traefik ranks by the length of the rule unless a number says otherwise, and both
 * routes carry the same `Host(...)` rule - so without this they tie, and a tie is
 * resolved by a line in a log nobody reads. High enough to be unambiguous, and it
 * has nothing to compete with: the only other ranks on this edge are whatever a
 * deployed container's labels ask for.
 */
const PUSHED_ROUTE_PRIORITY = 100;

/** The file Polaris owns on a remote edge. Every other file in that directory is
 *  somebody else's and is never touched. */
const FILE = "polaris-apps.yml";

/** How a remote server is reached. The same shape the deploy pipeline resolves for
 *  a target, passed in rather than looked up: this module does no database work. */
export interface RemoteEdge {
    readonly address: string;
    readonly port: number;
    readonly username: string;
    readonly auth: SshAuth;
    readonly hostKey?: string;
}

/**
 * The script that puts one rendered config on a server.
 *
 * Pure, and separate from the connection, because this is the part with the
 * failure worth testing: it has to create the directory if the server was
 * prepared before the directory existed, land the bytes exactly as rendered
 * whatever the shell would otherwise do to them, and never leave a half-written
 * file where the edge is looking.
 *
 * Base64 rather than a heredoc: the payload is YAML with quotes, backticks and
 * dollars in it - Traefik rules are full of backticks - and every one of those is
 * a way for a shell to change what lands on disk.
 */
export function remoteWriteScript(
    yaml: string,
    nonce = randomBytes(6).toString("hex"),
    file = FILE
): string {
    const payload = Buffer.from(yaml, "utf8").toString("base64");
    const target = `${DYNAMIC_DIR}/${file}`;
    const temporary = `${DYNAMIC_DIR}/.${file}.${nonce}`;
    return [
        "set -e",
        `mkdir -p ${quoteArg(DYNAMIC_DIR)}`,
        `printf %s ${quoteArg(payload)} | base64 -d > ${quoteArg(temporary)}`,
        // Renamed over the target rather than written into it. The file watcher
        // never sees a partial file, and a failed write leaves the last good one.
        `mv -f ${quoteArg(temporary)} ${quoteArg(target)}`
    ].join("\n");
}

/** Every certificate file Polaris puts on a server's edge starts with this, so a
 *  push can take away the ones it no longer holds and nothing else. */
export const REMOTE_CERT_PREFIX = "polaris-managed-";

/** Where a server's edge sees its dynamic directory (see `onboardingScript`). */
const REMOTE_EDGE_DYNAMIC = "/dynamic";

/**
 * The script that gives a server's edge exactly these certificates.
 *
 * Each file lands the way the routes do - written beside its target and renamed
 * over it - and the list the edge reads is written last, so it never names a file
 * that is not there yet. Then every earlier file of ours that is not in this set
 * goes, which is how a certificate for a domain that left the server stops being
 * served. With nothing to hold, that removes the list too: an empty `tls` block is
 * a file the edge refuses, and refusing one file freezes all the others.
 */
export function remoteCertificatesScript(
    certificates: readonly {
        readonly id: string;
        readonly certPem: string;
        readonly keyPem: string;
    }[],
    nonce = randomBytes(6).toString("hex")
): string {
    const lines = ["set -e", `mkdir -p ${quoteArg(DYNAMIC_DIR)}`];
    const kept: string[] = [];
    const put = (name: string, content: string, secret: boolean) => {
        const target = `${DYNAMIC_DIR}/${name}`;
        const temporary = `${DYNAMIC_DIR}/.${name}.${nonce}`;
        lines.push(
            `printf %s ${quoteArg(Buffer.from(content, "utf8").toString("base64"))} | base64 -d > ${quoteArg(temporary)}`
        );
        if (secret) lines.push(`chmod 600 ${quoteArg(temporary)}`);
        lines.push(`mv -f ${quoteArg(temporary)} ${quoteArg(target)}`);
        kept.push(name);
    };
    const entries: string[] = [];
    for (const certificate of certificates) {
        const crt = `${REMOTE_CERT_PREFIX}${certificate.id}.crt`;
        const key = `${REMOTE_CERT_PREFIX}${certificate.id}.key`;
        put(crt, certificate.certPem, false);
        put(key, certificate.keyPem, true);
        entries.push(
            `    - certFile: ${REMOTE_EDGE_DYNAMIC}/${crt}`,
            `      keyFile: ${REMOTE_EDGE_DYNAMIC}/${key}`
        );
    }
    if (entries.length > 0)
        put(
            `${REMOTE_CERT_PREFIX}certs.yml`,
            ["tls:", "  certificates:", ...entries, ""].join("\n"),
            false
        );
    const keep = kept.length > 0 ? kept.map((name) => quoteArg(name)).join("|") : "''";
    lines.push(
        `for f in ${quoteArg(DYNAMIC_DIR)}/${REMOTE_CERT_PREFIX}*; do case "$(basename "$f")" in ${keep}) ;; *) rm -f "$f" ;; esac; done`
    );
    return lines.join("\n");
}

/**
 * The script that gives a server's guard the firewall's current address list and the
 * accounts Polaris has re-decided.
 *
 * Written beside the target and renamed over it like everything else here: the guard
 * re-reads the file whenever it changes, and one it caught half-written would parse as
 * nothing - it keeps its last good list in that case, but there is no reason to make it.
 */
export function remoteIntelScript(nonce = randomBytes(6).toString("hex")): string {
    const target = `${EDGE_INTEL_DIR}/${EDGE_INTEL_FILE}`;
    const temporary = `${EDGE_INTEL_DIR}/.${EDGE_INTEL_FILE}.${nonce}`;
    return [
        "set -e",
        `mkdir -p ${quoteArg(EDGE_INTEL_DIR)}`,
        // From stdin rather than the command line: the list grows with every ban and
        // feed, and a command line is capped at a size a large one passes.
        `cat > ${quoteArg(temporary)}`,
        // Readable by the guard, which runs as an unprivileged user inside its
        // container; nothing in it is a secret, only addresses and opaque account ids.
        `chmod 644 ${quoteArg(temporary)}`,
        `mv -f ${quoteArg(temporary)} ${quoteArg(target)}`
    ].join("\n");
}

/**
 * The script that gives a server's guard one location database, beside its address list.
 * Packed on the way because it is megabytes, and in text because the session's input is.
 */
export function remotePlacesScript(
    file: typeof GEO_COUNTRY_FILE | typeof GEO_ASN_FILE,
    nonce = randomBytes(6).toString("hex")
): string {
    const target = `${EDGE_INTEL_DIR}/${file}`;
    const temporary = `${EDGE_INTEL_DIR}/.${file}.${nonce}`;
    return [
        // A pipeline answers with its last command, so a cut-off transfer is caught by
        // gzip refusing the incomplete file rather than by the decoding before it.
        "set -e",
        `mkdir -p ${quoteArg(EDGE_INTEL_DIR)}`,
        `base64 -d | gzip -dc > ${quoteArg(temporary)} || { rm -f ${quoteArg(temporary)}; exit 1; }`,
        `chmod 644 ${quoteArg(temporary)}`,
        `mv -f ${quoteArg(temporary)} ${quoteArg(target)}`
    ].join("\n");
}

/** The script that takes Polaris's file off a server - for a server that no longer
 *  runs anything of ours, so its edge stops holding routes to nothing. */
export function remoteClearScript(file = FILE): string {
    return `rm -f ${quoteArg(`${DYNAMIC_DIR}/${file}`)}`;
}

function assertOwnFile(file: string): void {
    if (!/^polaris-[a-z0-9-]+\.yml$/.test(file) || file === FILE) {
        throw new Error(`Not a file Polaris may write on an edge: ${file}`);
    }
}

export class RemoteRouter implements Router {
    public constructor(private readonly edge: RemoteEdge) {}

    /**
     * Replace this server's Polaris routes with exactly these.
     *
     * The guard's two extra listeners are declared unreachable, and that is a
     * decision rather than an omission: they are not published outside the
     * server's own proxy network, so Polaris cannot ask whether they answer, and
     * the cost of guessing wrong is every rewritten route becoming a 502 with a
     * healthy application behind it. A route is therefore pointed straight at its
     * service. The firewall itself is unaffected - it rides the container's own
     * labels and is enforced by that server whether or not this ever runs.
     */
    public async sync(routes: readonly AppRoute[]): Promise<void> {
        const clientCa = await clientCaFor(routes);
        const yaml = renderDynamicConfig(routes, {
            ...(clientCa ? { clientCa } : {}),
            proxyAvailable: false,
            vacantAvailable: false,
            vacantZones: [],
            // Above the route the container declares for itself. Both exist and
            // both are correct; this is the one Polaris keeps current, so it is
            // the one that has to win a tie rather than leaving Traefik to pick.
            routePriority: PUSHED_ROUTE_PRIORITY
        });
        await this.run(routes.length === 0 ? remoteClearScript() : remoteWriteScript(yaml));
    }

    /** Give this server's guard the firewall's current address list. */
    public async pushIntel(json: string): Promise<void> {
        await this.run(remoteIntelScript(), "its address list", json);
    }

    /** Give this server's guard one location database. */
    public async pushPlaces(
        file: typeof GEO_COUNTRY_FILE | typeof GEO_ASN_FILE,
        packed: Buffer
    ): Promise<void> {
        await this.run(remotePlacesScript(file), "its location data", packed.toString("base64"));
    }

    /** Replace the certificates Polaris gave this server's edge with exactly these. */
    public async pushCertificates(
        certificates: readonly {
            readonly id: string;
            readonly certPem: string;
            readonly keyPem: string;
        }[]
    ): Promise<void> {
        await this.run(remoteCertificatesScript(certificates));
    }

    /**
     * Put one more Polaris-owned file in this server's dynamic directory, written
     * the same way as the app routes: renamed into place, never truncated. For a
     * feature that renders its own routes (WireGuard tunnels) and must not share
     * the app routes' file. The name is the caller's constant, never input.
     */
    public async pushFile(file: string, yaml: string): Promise<void> {
        assertOwnFile(file);
        await this.run(remoteWriteScript(yaml, undefined, file));
    }

    /** Take a file `pushFile` put there off the server's edge. */
    public async clearFile(file: string): Promise<void> {
        assertOwnFile(file);
        await this.run(remoteClearScript(file));
    }

    private async run(script: string, what = "its routes", input?: string): Promise<void> {
        const client = await openSshClient({
            host: this.edge.address,
            port: this.edge.port,
            username: this.edge.username,
            auth: this.edge.auth,
            pinnedHostKey: this.edge.hostKey
        });
        try {
            let complaint = "";
            const result = await execCommand(client, script, {
                input,
                onStderr: (chunk) => {
                    complaint += chunk.toString("utf8");
                }
            });
            if (result.code !== 0) {
                throw new Error(
                    `That server would not take ${what}${complaint.trim() ? `: ${complaint.trim().slice(0, 200)}` : ""}`
                );
            }
        } finally {
            client.end();
        }
    }
}
