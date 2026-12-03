/**
 * `plr share <port>`: put a port of this computer on a public address, the way
 * ngrok or bore do, through your own Polaris (docs/port-sharing.md).
 *
 * This end makes its own WireGuard key pair and sends Polaris only the public
 * half; Polaris starts the public end on one of your servers and answers with
 * where to dial. The tunnel engine (polaris-tunnel) then runs here in the
 * foreground until Ctrl+C, and a heartbeat every half minute keeps the share
 * alive - a share that stops hearing from this end is taken down by Polaris,
 * so a closed laptop never leaves a port open on the internet.
 *
 * HTTP is never public by accident: it takes --password, --org-only or an
 * explicit --public.
 */

import { z } from "zod";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { call } from "../api.js";
import type { Flags } from "../args.js";
import { spawn } from "node:child_process";
import { CliError, usage } from "../errors.js";
import { line, printJson } from "../output.js";
import { generateKeyPairSync } from "node:crypto";
import { ensureEngine } from "../tunnel-engine.js";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { requireSession, type Context } from "../context.js";
import {
    renderShareLocalConfig,
    shareExpirySchema,
    shareHeartbeatSchema,
    shareNameSchema,
    shareOpenedSchema,
    sharePortSchema,
    type ShareOpened,
    type ShareProtocol
} from "../../../core/src/port-share.js";

const SHARES = "/api/v1/tunnels/shares";

/** A running engine: how it ends, and how to end it. */
export interface Engine {
    readonly exited: Promise<number | null>;
    stop(): void;
}

/** What `share` needs from the machine, so a test can stand in for all of it. */
export interface ShareRuntime {
    keyPair(): { privateKey: string; publicKey: string };
    ensureEngine(context: Context): Promise<string>;
    start(bin: string, config: string): Promise<Engine>;
    /** Resolves on Ctrl+C or a termination signal. */
    interrupted(): Promise<void>;
}

function fromBase64Url(value: string): string {
    return Buffer.from(value, "base64url").toString("base64");
}

/** The engine as a child process: its config in a private temporary directory
 *  that goes with it, spawned with an argument array and no shell. */
export function processRuntime(): ShareRuntime {
    return {
        keyPair() {
            const { privateKey, publicKey } = generateKeyPairSync("x25519");
            return {
                privateKey: fromBase64Url(privateKey.export({ format: "jwk" }).d ?? ""),
                publicKey: fromBase64Url(publicKey.export({ format: "jwk" }).x ?? "")
            };
        },
        ensureEngine: (context) =>
            ensureEngine({
                platform: process.platform,
                arch: process.arch,
                env: context.host.env,
                configDir: context.configDir,
                fetch: context.fetch
            }),
        async start(bin, config) {
            const dir = await mkdtemp(join(tmpdir(), "polaris-share-"));
            const file = join(dir, "tunnel.conf");
            await writeFile(file, config, { mode: 0o600 });
            const child = spawn(bin, ["--config", file], { stdio: ["ignore", "ignore", "inherit"] });
            const exited = new Promise<number | null>((resolve) => {
                child.once("exit", (code) => resolve(code));
                child.once("error", () => resolve(-1));
            }).finally(() => rm(dir, { recursive: true, force: true }).catch(() => undefined));
            return { exited, stop: () => void child.kill() };
        },
        interrupted: () =>
            new Promise<void>((resolve) => {
                process.once("SIGINT", () => resolve());
                process.once("SIGTERM", () => resolve());
            })
    };
}

interface Request {
    port: number;
    protocol: ShareProtocol;
    name?: string;
    access: "public" | "password" | "org";
    orgId?: string;
    expiresIn?: number;
    keep: boolean;
    serverId?: string;
}

/** The flags, checked before anything is asked of Polaris. Pure. */
export function shareRequest(flags: Flags, args: readonly string[]): Request {
    const port = sharePortSchema.safeParse(args[0]);
    if (!args[0] || !port.success) throw usage("Name the port to share, from 1 to 65535: plr share 3000");
    if (args.length > 1) throw usage("plr share takes one port.");
    if (flags.tcp && flags.udp) throw usage("Choose --tcp or --udp, not both.");
    const protocol: ShareProtocol = flags.udp ? "udp" : flags.tcp ? "tcp" : "http";
    const chosen = [flags.password, flags.orgOnly, flags.public].filter(Boolean).length;
    if (chosen > 1) throw usage("Choose one of --password, --org-only and --public.");
    if (protocol !== "http" && (flags.password || flags.orgOnly))
        throw usage("A password or a sign-in only protects HTTP. TCP and UDP answer anyone with the address.");
    if (protocol === "http" && chosen === 0)
        throw usage(
            "Say who may open it: --password (visitors type one), --org-only (your organization, signed in) or --public (anybody with the address)."
        );
    if (flags.org && !flags.orgOnly) throw usage("--org goes with --org-only.");
    const name = flags.name === undefined ? undefined : shareNameSchema.safeParse(flags.name);
    if (name && !name.success) throw usage(`--name: ${name.error.issues[0]?.message ?? "not a valid name"}.`);
    const expires = flags.expires === undefined ? undefined : shareExpirySchema.safeParse(flags.expires);
    if (expires && !expires.success)
        throw usage(`--expires: ${expires.error.issues[0]?.message ?? "use 30m, 2h or 7d"}.`);
    const org = flags.org === undefined ? undefined : z.string().uuid().safeParse(flags.org);
    if (org && !org.success) throw usage("--org takes the organization's id.");
    const server = flags.server === undefined ? undefined : z.string().uuid().safeParse(flags.server);
    if (server && !server.success) throw usage("--server takes the server's id.");
    return {
        port: port.data,
        protocol,
        name: name?.data,
        access: flags.password ? "password" : flags.orgOnly ? "org" : "public",
        orgId: org?.data,
        expiresIn: expires?.data,
        keep: flags.keep,
        serverId: server?.data
    };
}

function describe(opened: ShareOpened, port: number, keep: boolean): string[] {
    const ends = opened.expiresAt
        ? `until ${opened.expiresAt}${keep ? "" : ", or until you press Ctrl+C"}`
        : keep
          ? "until you stop it in Network > Tunnels"
          : "until you press Ctrl+C";
    return [
        `Sharing port ${port} (${opened.protocol.toUpperCase()}) as ${opened.name}`,
        `  ${opened.address}`,
        `Open ${ends}.`
    ];
}

export async function share(
    context: Context,
    flags: Flags,
    args: readonly string[],
    runtime: ShareRuntime = processRuntime()
): Promise<void> {
    const request = shareRequest(flags, args);
    let password: string | undefined;
    if (request.access === "password") {
        const typed = await context.readSecret("Password visitors type: ");
        if (!typed || typed.trim().length < 8) throw usage("The password needs at least 8 characters.");
        password = typed.replace(/\r?\n$/, "");
    }
    const session = await requireSession(context, flags);
    // The engine first: a download that fails must not leave a share open.
    const bin = await runtime.ensureEngine(context);
    const keys = runtime.keyPair();
    const opened = await call(session.connection, "POST", SHARES, shareOpenedSchema, {
        fetch: context.fetch,
        timeoutMs: 120_000,
        body: {
            ...request,
            password,
            confirmPublic: request.access === "public",
            origin: "cli",
            originLabel: (context.machineName() || "Unknown computer").slice(0, 80),
            publicKey: keys.publicKey
        }
    });

    const configFor = (endpoint: string) =>
        renderShareLocalConfig({
            privateKey: keys.privateKey,
            serverPublicKey: opened.serverPublicKey,
            endpoint,
            protocol: opened.protocol,
            localPort: request.port
        });

    let endpoint = opened.endpoint;
    let engine: Engine | null = null;
    let reason = "Stopped.";
    try {
        engine = await runtime.start(bin, configFor(endpoint));
        if (flags.json) printJson(context.io, opened);
        else for (const text of describe(opened, request.port, request.keep)) line(context.io, text);

        const interrupted = runtime.interrupted().then(() => "interrupted" as const);
        for (;;) {
            const tick = context.sleep(opened.heartbeatSeconds * 1000).then(() => "tick" as const);
            const exited = engine.exited.then(() => "exited" as const);
            const next = await Promise.race([interrupted, tick, exited]);
            if (next === "interrupted") break;
            if (next === "exited") {
                reason = "The tunnel engine stopped. The share was taken down.";
                engine = null;
                break;
            }
            const beat = await call(
                session.connection,
                "POST",
                `${SHARES}/${opened.id}/heartbeat`,
                shareHeartbeatSchema,
                { fetch: context.fetch, timeoutMs: 15_000 }
            ).catch(() => null);
            // A missed heartbeat is a network blip; Polaris waits minutes before
            // it gives up on this end, so the next one simply tries again.
            if (!beat) continue;
            if (!beat.alive) {
                reason = "Polaris ended this share (it expired or was stopped).";
                break;
            }
            if (beat.endpoint && beat.endpoint !== endpoint) {
                // The public end moved (behind the backup relay, or back): dial there.
                endpoint = beat.endpoint;
                engine.stop();
                await engine.exited;
                engine = await runtime.start(bin, configFor(endpoint));
            }
        }
    } finally {
        engine?.stop();
        if (!request.keep) {
            await call(session.connection, "DELETE", `${SHARES}/${opened.id}`, z.unknown(), {
                fetch: context.fetch,
                timeoutMs: 30_000
            }).catch(() =>
                context.io.err(
                    "Polaris could not be told to stop the share; it ends on its own within two minutes.\n"
                )
            );
        }
    }
    if (reason !== "Stopped.") throw new CliError(reason);
    line(context.io, request.keep ? "Stopped here; the share stays open." : reason);
}

const listSchema = z.object({
    shares: z.array(
        z.object({
            id: z.string(),
            name: z.string(),
            protocol: z.string(),
            address: z.string().nullable(),
            localPort: z.number(),
            originLabel: z.string(),
            expiresAt: z.string().nullable()
        })
    )
});

export async function list(context: Context, flags: Flags): Promise<void> {
    const session = await requireSession(context, flags);
    const { shares } = await call(session.connection, "GET", SHARES, listSchema, { fetch: context.fetch });
    if (flags.json) return printJson(context.io, shares);
    if (shares.length === 0) return line(context.io, "No shared ports. Start one with: plr share 3000");
    for (const one of shares)
        line(
            context.io,
            `${one.id}  ${one.name}  ${one.protocol.toUpperCase()}  ${one.address ?? "-"}  port ${one.localPort} on ${one.originLabel}`
        );
}

export async function stop(context: Context, flags: Flags, args: readonly string[]): Promise<void> {
    const id = z.string().uuid().safeParse(args[0]);
    if (!id.success) throw usage("Name the share's id: plr tunnel stop ID (plr tunnel list shows them).");
    const session = await requireSession(context, flags);
    await call(session.connection, "DELETE", `${SHARES}/${id.data}`, z.unknown(), { fetch: context.fetch });
    line(context.io, "Stopped.");
}
