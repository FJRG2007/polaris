/**
 * RuntimePorts backed by SSH for a remote server. Running Docker/compose over an
 * authenticated, host-key-pinned SSH connection is expected on the user's own
 * box, so these methods build safe `docker ...` command lines (every interpolated
 * value is shell-quoted) and stream their output. The compose file is written
 * base64-encoded to avoid any quoting hazard.
 */

import type { Client } from "ssh2";
import { PassThrough } from "node:stream";
import { parseDuKilobytes } from "./ports-hostd";
import { roomLines, shimLines } from "./build-room";
import { execCommand, openShell, openSshClient, type SshAuth } from "@polaris/ssh";
import { DF_ROOT, freeBytesFromDf, isSharedHost, pruneCommandFor } from "@/lib/deploy/server-space";
import {
    ImageStoreBusy,
    sshMachine,
    withImagePrune,
    withImageUse
} from "@/lib/deploy/image-store-lock";
import {
    CONTAINER_ID,
    cutLinkNetworkScript,
    ensurePrivateNetworksScript,
    forCompose,
    isReleaseImage,
    parseReclaimedBytes,
    quoteArg,
    releaseContainersFromPs,
    renderComposeYaml,
    serviceFilesDir,
    writeFilesScript,
    usesDefaultNetwork,
    defaultNetworkScript,
    RELEASE_PS_FORMAT,
    type BuildRequest,
    type ComposeSpec,
    type ExecResult,
    type ExecSpec,
    type ExecStream,
    type LogOptions,
    type MountTarget,
    type OutputSink,
    type ReleaseContainer,
    type RuntimePorts,
    type WorldTrimOptions
} from "@polaris/deploy";

/** Where compose files and volume data live on a managed remote server. */
const REMOTE_DEPLOY_ROOT = "/var/lib/polaris/deploy";
const REMOTE_VOLUME_ROOT = "/var/lib/polaris/volumes";
/** Where storage connections (NAS/UNAS) are mounted on the host; nas-backed binds
 *  resolve under it. Matches the local daemon's mount root. */
const REMOTE_MOUNT_ROOT = "/mnt/polaris";

export interface SshTarget {
    readonly address: string;
    readonly port: number;
    readonly username: string;
    readonly auth: SshAuth;
    readonly hostKey?: string;
    /** The server's record, which says whether it is shared (see `isSharedHost`).
     *  Absent means it cannot be known, and the careful clean-up is used. */
    readonly hostId?: string;
}

export class SshPorts implements RuntimePorts {
    private client?: Client;

    /**
     * `signal` belongs to the deployment these ports serve. Ending the connection is
     * how a remote command is stopped: the server kills what it was running when the
     * channel it was writing to closes, the same way an interrupted ssh session does.
     */
    public constructor(
        private readonly target: SshTarget,
        signal?: AbortSignal
    ) {
        signal?.addEventListener("abort", () => void this.dispose().catch(() => undefined), {
            once: true
        });
    }

    /** Hold this machine's image store open while `work` brings an image onto
     *  it, so no prune runs underneath - see `image-store-lock`. */
    public holdImages<T>(work: () => Promise<T>): Promise<T> {
        return withImageUse(sshMachine(this.target.address, this.target.port), work);
    }

    private async connect(): Promise<Client> {
        if (this.client) return this.client;
        this.client = await openSshClient({
            host: this.target.address,
            port: this.target.port,
            username: this.target.username,
            auth: this.target.auth,
            pinnedHostKey: this.target.hostKey
        });
        return this.client;
    }

    /** Write the files a spec's services mount, before anything starts on them. */
    private async writeServiceFiles(spec: ComposeSpec): Promise<void> {
        const written = writeFilesScript(
            serviceFilesDir(REMOTE_MOUNT_ROOT, spec.project),
            `${REMOTE_DEPLOY_ROOT}/${spec.project}/compose.yml`,
            spec.services.flatMap((service) => service.files ?? []),
            quoteArg
        );
        if (!written) return;
        const result = await execCommand(await this.connect(), written.script, {
            input: written.input
        });
        if (result.code !== 0) throw new Error("the service's files could not be written");
    }

    public async composeUp(spec: ComposeSpec, onOutput?: OutputSink): Promise<void> {
        await this.writeServiceFiles(spec);
        // Escaped for compose's own interpolation - see `forCompose`.
        const yaml = renderComposeYaml(forCompose(spec), REMOTE_VOLUME_ROOT, REMOTE_MOUNT_ROOT);
        const b64 = Buffer.from(yaml, "utf8").toString("base64");
        const dir = `${REMOTE_DEPLOY_ROOT}/${spec.project}`;
        const file = `${dir}/compose.yml`;
        const command = [
            "set -e",
            `mkdir -p ${quoteArg(dir)} ${quoteArg(REMOTE_VOLUME_ROOT)}`,
            `printf %s ${quoteArg(b64)} | base64 -d > ${quoteArg(file)}`,
            // Compose only joins a network that already exists; a private one is
            // made here the first time a service names it (the daemon does the same
            // on Polaris's own machine).
            ...ensurePrivateNetworksScript(spec.networks, false),
            // A server with no address range left still starts another project.
            ...(usesDefaultNetwork(spec)
                ? defaultNetworkScript(spec.project, `${dir}/network.yml`)
                : ["polaris_net="]),
            `docker compose -p ${quoteArg(spec.project)} -f ${quoteArg(file)} \${polaris_net:+-f "$polaris_net"} up -d --remove-orphans`,
            // The files of a service that no longer has any: nothing mounts them now.
            ...(spec.services.some((service) => (service.files ?? []).length > 0)
                ? []
                : [`rm -rf ${quoteArg(serviceFilesDir(REMOTE_MOUNT_ROOT, spec.project))}`])
        ].join("; ");
        // Compose fetches any image it does not have yet.
        let said = "";
        const keep: OutputSink = (chunk) => {
            said = `${said}${chunk.toString("utf8")}`.slice(-SAID_KEPT);
            onOutput?.(chunk);
        };
        await this.holdImages(() => this.run(command, keep)).catch((error: unknown) => {
            const why = lastWords(said);
            throw why && error instanceof Error ? new Error(`${error.message}: ${why}`) : error;
        });
    }

    public async composeDown(project: string, onOutput?: OutputSink): Promise<void> {
        const file = `${REMOTE_DEPLOY_ROOT}/${project}/compose.yml`;
        // Copies its server added are in no file of ours, so they are orphans to compose.
        // Its files go with it, unless a container of it is somehow still there.
        const files = quoteArg(serviceFilesDir(REMOTE_MOUNT_ROOT, project));
        const left = `docker ps -aq --filter ${quoteArg(`label=com.docker.compose.project=${project}`)}`;
        await this.run(
            `docker compose -p ${quoteArg(project)} -f ${quoteArg(file)} down --remove-orphans || exit $?; if [ -d ${files} ] && left=$(${left}) && [ -z "$left" ]; then rm -rf ${files}; fi`,
            onOutput
        );
    }

    public async stackUp(spec: ComposeSpec, onOutput?: OutputSink): Promise<void> {
        await this.writeServiceFiles(spec);
        const yaml = renderComposeYaml(forCompose(spec), REMOTE_VOLUME_ROOT, REMOTE_MOUNT_ROOT);
        const b64 = Buffer.from(yaml, "utf8").toString("base64");
        const dir = `${REMOTE_DEPLOY_ROOT}/${spec.project}`;
        const file = `${dir}/compose.yml`;
        const command = [
            "set -e",
            `mkdir -p ${quoteArg(dir)} ${quoteArg(REMOTE_VOLUME_ROOT)}`,
            `printf %s ${quoteArg(b64)} | base64 -d > ${quoteArg(file)}`,
            ...ensurePrivateNetworksScript(spec.networks, true),
            `docker stack deploy -c ${quoteArg(file)} --detach=true --with-registry-auth --prune ${quoteArg(spec.project)}`
        ].join("; ");
        await this.holdImages(() => this.run(command, onOutput));
    }

    public async stackDown(project: string, onOutput?: OutputSink): Promise<void> {
        await this.run(`docker stack rm ${quoteArg(project)}`, onOutput);
    }

    /**
     * Build an image on the server from a tar context streamed over the channel.
     *
     * The context rides the encrypted channel's stdin, the same way a registry
     * password does, so nothing is staged on the server for Polaris to clean up:
     * `docker build -` reads it straight in. Nixpacks needs a directory, so for it
     * the tar is unpacked into a private temporary one that goes whatever the
     * build does - and a server without nixpacks says so rather than failing on a
     * command it does not have.
     *
     * The Dockerfile path and the root directory are confined the way the local
     * daemon confines them: a value that climbs out of the context would let a
     * build read whatever else is on that disk.
     */
    public async build(request: BuildRequest, onOutput?: OutputSink): Promise<string> {
        const dockerfile = request.dockerfile ?? "Dockerfile";
        const root = request.root ?? "";
        if (!confinedPath(dockerfile) || (root !== "" && !confinedPath(root))) {
            throw new Error("the build path leaves its context");
        }
        const script =
            request.builder === "nixpacks"
                ? [
                      "set -e",
                      'command -v nixpacks >/dev/null 2>&1 || { echo "nixpacks is not installed on this server" >&2; exit 127; }',
                      "d=$(mktemp -d); b=$(mktemp -d)",
                      "trap 'rm -rf \"$d\" \"$b\"' EXIT",
                      'tar -x -C "$d"',
                      ...roomLines(request.limits),
                      ...shimLines('"$b"'),
                      `nixpacks build "$d"/${quoteArg(root || ".")} --name ${quoteArg(request.tag)}${request.noCache ? " --no-cache" : ""}`
                  ].join("\n")
                : [
                      ...roomLines(request.limits).map((line) => `${line}\n`),
                      // Unquoted on purpose: several words, or none.
                      'docker build ${room:+--cgroup-parent "$room"} $old',
                      `-t ${quoteArg(request.tag)}`,
                      `-f ${quoteArg(dockerfile)}`,
                      ...(request.target ? [`--target ${quoteArg(request.target)}`] : []),
                      ...(request.noCache ? ["--no-cache --pull"] : []),
                      ...Object.entries(request.buildArgs ?? {}).map(
                          ([key, value]) => `--build-arg ${quoteArg(`${key}=${value}`)}`
                      ),
                      "-"
                  ].join(" ");
        const client = await this.connect();
        await this.holdImages(
            () =>
                new Promise<void>((resolve, reject) => {
                    client.exec(script, (error, channel) => {
                        if (error || !channel) {
                            reject(error ?? new Error("could not open the exec channel"));
                            return;
                        }
                        let code: number | null = null;
                        channel.on("data", (chunk: Buffer) => onOutput?.(chunk));
                        channel.stderr.on("data", (chunk: Buffer) => onOutput?.(chunk));
                        channel.on("exit", (exitCode: number) => {
                            code = exitCode;
                        });
                        channel.on("close", () =>
                            code === 0
                                ? resolve()
                                : reject(new Error(`the build exited with code ${code ?? -1}`))
                        );
                        channel.on("error", reject);
                        const tar = request.contextTar;
                        tar.on("error", (tarError: Error) => {
                            channel.close();
                            reject(tarError);
                        });
                        tar.pipe(channel);
                    });
                })
        );
        return request.tag;
    }

    /** Take a pinned release image off the server once it has fallen out of the
     *  kept window. Nothing else is ever handed here: the name is checked against
     *  the release naming before it reaches a shell. Not forced, so an image a
     *  container still runs is refused by the engine rather than pulled out from
     *  under it. */
    public async removeImage(image: string): Promise<void> {
        if (!isReleaseImage(image)) throw new Error("only a kept release image can be removed");
        await this.run(`docker image rm ${quoteArg(image)}`);
    }

    /** A deleted app's emptied volume, once its containers are down. Only a name
     *  in the app volume shape reaches the shell, quoted; not forced, so a volume
     *  something still uses is refused by the engine. */
    public async removeVolume(name: string): Promise<void> {
        if (!APP_VOLUME.test(name)) throw new Error("only an app's own volume can be removed");
        await this.run(`docker volume rm ${quoteArg(name)}`);
    }

    /** `docker image inspect` exits non-zero for an image the machine lacks. */
    public async hasImage(image: string): Promise<boolean> {
        return this.run(`docker image inspect --format '{{.Id}}' ${quoteArg(image)}`).then(
            () => true,
            () => false
        );
    }

    public async pull(image: string, onOutput?: OutputSink): Promise<void> {
        await this.holdImages(() => this.run(`docker pull ${quoteArg(image)}`, onOutput));
    }

    /**
     * `docker save | gzip` on the server, as a stream. A save that fails writes
     * to stderr and leaves gzip with nothing to compress; either ends the stream
     * with an error rather than a valid, empty archive.
     */
    public async exportImage(image: string): Promise<NodeJS.ReadableStream> {
        if (!isReleaseImage(image))
            throw new Error("only a kept release image can be sent to another machine");
        const client = await this.connect();
        return new Promise<NodeJS.ReadableStream>((resolve, reject) => {
            client.exec(`docker save ${quoteArg(image)} | gzip -1`, (error, channel) => {
                if (error || !channel) {
                    reject(error ?? new Error("could not open the exec channel"));
                    return;
                }
                const out = new PassThrough();
                let said = "";
                channel.stderr.on("data", (chunk: Buffer) => {
                    if (said.length < 2000) said += chunk.toString("utf8");
                });
                channel.on("close", (code: number) => {
                    if (code === 0 && !said.trim()) out.end();
                    else
                        out.destroy(
                            new Error(
                                `reading ${image} exited with code ${code}${said ? `: ${said.trim()}` : ""}`
                            )
                        );
                });
                channel.on("error", (channelError: Error) => out.destroy(channelError));
                channel.pipe(out, { end: false });
                resolve(out);
            });
        });
    }

    /** `docker load` on the server, fed the archive on stdin. */
    public async importImage(
        archive: NodeJS.ReadableStream,
        _size: number,
        onOutput?: OutputSink
    ): Promise<void> {
        const client = await this.connect();
        await this.holdImages(
            () =>
                new Promise<void>((resolve, reject) => {
                    client.exec("docker load", (error, channel) => {
                        if (error || !channel) {
                            reject(error ?? new Error("could not open the exec channel"));
                            return;
                        }
                        let code: number | null = null;
                        channel.on("data", (chunk: Buffer) => onOutput?.(chunk));
                        channel.stderr.on("data", (chunk: Buffer) => onOutput?.(chunk));
                        channel.on("exit", (exitCode: number) => {
                            code = exitCode;
                        });
                        channel.on("close", () =>
                            code === 0
                                ? resolve()
                                : reject(
                                      new Error(`loading the image exited with code ${code ?? -1}`)
                                  )
                        );
                        channel.on("error", reject);
                        archive.on("error", (archiveError: Error) => {
                            channel.close();
                            reject(archiveError);
                        });
                        archive.pipe(channel);
                    });
                })
        );
    }

    /** The daemon's `cut`, as an SSH session runs it: fails unless the link's
     *  network is left with nothing on it. */
    public async cutNetwork(name: string): Promise<void> {
        await this.run(cutLinkNetworkScript(name).join("; "));
    }

    /** The registry digests (`repo@sha256:...`) a local image was pulled by. */
    public async imageRepoDigests(imageId: string): Promise<string[]> {
        let out = "";
        try {
            await this.run(
                `docker image inspect ${quoteArg(imageId)} --format ${quoteArg("{{json .RepoDigests}}")}`,
                (chunk) => {
                    out += chunk.toString("utf8");
                }
            );
            const parsed = JSON.parse(out.trim() || "[]") as unknown;
            return Array.isArray(parsed)
                ? parsed.filter((digest): digest is string => typeof digest === "string")
                : [];
        } catch {
            return [];
        }
    }

    public async imageUser(image: string): Promise<string | null> {
        let out = "";
        await this.run(
            `docker image inspect ${quoteArg(image)} --format ${quoteArg("{{json .Config.User}}")}`,
            (chunk) => {
                out += chunk.toString("utf8");
            }
        );
        // An image that names no user answers "" or, on some engines, nothing at all.
        const user = JSON.parse(out.trim() || "null") as unknown;
        return typeof user === "string" ? user : user === null ? "" : null;
    }

    public async inspectImage(image: string): Promise<number[]> {
        let out = "";
        try {
            await this.run(
                `docker image inspect ${quoteArg(image)} --format ${quoteArg("{{json .Config.ExposedPorts}}")}`,
                (chunk) => {
                    out += chunk.toString("utf8");
                }
            );
        } catch {
            // The image may not be present / inspectable; the caller falls back to a
            // default port, so a failure here is not fatal.
            return [];
        }
        return parseExposedTcpPorts(out);
    }

    /**
     * Hand back the room nothing is using on this machine.
     *
     * The reason this exists at all: without it, a deploy to an enrolled server
     * that runs out of disk is simply refused. The runtime asks the ports to free
     * space before giving up, the local daemon answers, and a server had no such
     * method - so `!ctx.ports.reclaimSpace` was true and the failure was rethrown
     * with a message telling the operator to go and tidy the machine themselves.
     * Every time. On the one kind of machine Polaris never prunes on a timer.
     *
     * Build cache and untagged images only, exactly like the local sweep, and for
     * the same reason: both come back on the next build or pull at the cost of
     * time, and everything else on that disk is somebody's data. `-a` on the image
     * prune is deliberate - it takes images no container is on, which is what a
     * machine full of superseded `:latest` layers is holding.
     *
     * Both prunes run even if the first frees nothing: they hold different things.
     * A prune that fails contributes nothing rather than failing the reclaim -
     * this is already the recovery path, and a machine that cannot prune is a
     * machine the caller should hear "nothing freed" about, not an exception.
     */
    /**
     * How full the machine is, for the caller deciding whether to make room
     * before asking it for several gigabytes.
     *
     * At the filesystem root rather than at the container store's own path: which
     * path that is depends on the engine, and on almost every machine they are
     * the same filesystem anyway. `-P` for the POSIX format, without which a long
     * device name wraps onto its own line and the columns move.
     */
    public async diskFullness(): Promise<number | null> {
        let said = "";
        await this.run(DF_ROOT, (chunk) => {
            said += chunk.toString("utf8");
        }).catch(() => undefined);
        const line = said
            .split("\n")
            .map((row) => row.trim())
            .filter((row) => row !== "")
            .at(-1);
        if (!line) return null;
        // device, 1024-blocks, used, available, capacity%, mount
        const columns = line.split(/\s+/);
        const used = Number(columns[2]);
        const available = Number(columns[3]);
        if (!Number.isFinite(used) || !Number.isFinite(available)) return null;
        const total = used + available;
        return total > 0 ? used / total : null;
    }

    public async reclaimSpace(options: { whenIdle?: boolean } = {}): Promise<number> {
        try {
            return await withImagePrune(
                sshMachine(this.target.address, this.target.port),
                () => this.prune(),
                options
            );
        } catch (error) {
            if (error instanceof ImageStoreBusy) return 0;
            throw error;
        }
    }

    private async prune(): Promise<number> {
        // Measured on the disk rather than read off what a prune printed, and
        // asked of every engine rather than of Docker alone. Both for the same
        // reason: a machine Polaris deploys to is not necessarily a Docker
        // machine, and the one that refused a deploy for want of room was being
        // swept with a command it does not have and asked for a total it never
        // prints. The commands and the reading are shared with the housekeeping
        // sweep - see `deploy/server-space` - so what a failed deploy frees and
        // what the timer frees can never drift apart.
        const before = await this.freeBytes();
        let said = "";
        const keep = (chunk: Buffer): void => {
            said += chunk.toString("utf8");
        };
        // Images and build cache only on a server shared with containers Polaris did
        // not start - their stopped containers and networks are not Polaris's to take.
        const shared = this.target.hostId
            ? await isSharedHost(this.target.hostId).catch(() => true)
            : true;
        await this.run(pruneCommandFor(shared), keep).catch(() => undefined);
        const after = await this.freeBytes();
        if (before !== null && after !== null && after > before) return after - before;
        return parseReclaimedBytes(said);
    }

    /** How much room the machine has, or null where it could not be asked. */
    private async freeBytes(): Promise<number | null> {
        let said = "";
        await this.run(DF_ROOT, (chunk) => {
            said += chunk.toString("utf8");
        }).catch(() => undefined);
        return said ? freeBytesFromDf(said) : null;
    }

    public async login(registry: string, username: string, password: string): Promise<void> {
        const client = await this.connect();
        const parts = ["docker", "login"];
        if (registry) parts.push(quoteArg(registry));
        parts.push("-u", quoteArg(username), "--password-stdin");
        const command = parts.join(" ");
        // The password rides the encrypted channel's stdin, never the command line.
        await new Promise<void>((resolve, reject) => {
            client.exec(command, (error, channel) => {
                if (error) return reject(error);
                let code: number | null = null;
                channel.on("data", () => undefined);
                channel.stderr.on("data", () => undefined);
                channel.on("exit", (exitCode: number) => {
                    code = exitCode;
                });
                channel.on("close", () =>
                    code === 0 ? resolve() : reject(new Error("registry login failed"))
                );
                channel.on("error", reject);
                channel.write(password);
                channel.end();
            });
        });
    }

    public async inspect(ref: string): Promise<unknown> {
        let out = "";
        await this.run(`docker inspect ${quoteArg(ref)}`, (chunk) => {
            out += chunk.toString("utf8");
        });
        const parsed = JSON.parse(out) as unknown;
        return Array.isArray(parsed) ? parsed[0] : parsed;
    }

    /** Whether a container is running, stopped or gone - the host daemon's
     *  `containerState`, over SSH. One command that answers all three, so a
     *  container that is not there is told apart from a server that is not. */
    public async containerState(ref: string): Promise<"running" | "stopped" | "gone"> {
        let out = "";
        await this.run(
            `docker inspect --format '{{.State.Running}}' ${quoteArg(ref)} 2>/dev/null || echo gone`,
            (chunk) => {
                out += chunk.toString("utf8");
            }
        );
        const said = out.trim().split("\n").at(-1) ?? "";
        if (said === "true") return "running";
        if (said === "false") return "stopped";
        return "gone";
    }

    public async container(
        ref: string,
        action: "restart" | "stop" | "start",
        graceSeconds?: number
    ): Promise<void> {
        const grace =
            action === "stop" && graceSeconds ? `-t ${Math.trunc(graceSeconds)} ` : "";
        await this.run(`docker ${action} ${grace}${quoteArg(ref)}`);
    }

    public async ensureMount(spec: MountTarget): Promise<boolean> {
        const target = `${REMOTE_MOUNT_ROOT}/${spec.id}`;
        const fstype = spec.kind === "smb" ? "cifs" : "nfs";
        const staticOpts = spec.options ?? "";
        // The script prints a sentinel so we can tell a fresh mount from a live one:
        // `polaris:already` when the target was mounted, `polaris:created` otherwise.
        //
        // A mount point whose server has gone away stays in the mount table but
        // cannot be read or even stat'ed, so it is recognized from the table and
        // detached - otherwise `mkdir -p` fails on it and every later deploy of
        // the service dies on a path nobody can touch.
        //
        // A live mount missing a flag it is asked for now (`mfsymlinks`: a share
        // mounted without it refuses every link) is remounted in place, once per
        // option set - the marker keeps a flag the kernel never lists from
        // remounting on every call. A refused remount leaves the mount as it was.
        const flags = staticOpts
            .split(",")
            .map((option) => option.trim())
            .filter((option) => option && !option.includes("="));
        const lines = [
            "set -e",
            `t=${quoteArg(target)}`,
            `m=${quoteArg(`${REMOTE_MOUNT_ROOT}/.remount-${spec.id}`)}`,
            "remount=",
            "if awk -v t=\"$t\" '$5 == t { found = 1 } END { exit !found }' /proc/self/mountinfo 2>/dev/null; then",
            '    if ls "$t" >/dev/null 2>&1; then',
            '        have=$(awk -v t="$t" \'$5 == t { for (i = 7; i <= NF; i++) if ($i == "-") o = $6 "," $(i + 3) } END { print o }\' /proc/self/mountinfo)',
            ...(flags.length > 0
                ? [
                      `        for f in ${flags.map(quoteArg).join(" ")}; do case ",$have," in *",$f,"*) ;; *) remount=1 ;; esac; done`
                  ]
                : []),
            `        if [ -z "$remount" ] || [ "$(cat "$m" 2>/dev/null)" = ${quoteArg(staticOpts)} ]; then echo polaris:already; exit 0; fi`,
            `        printf '%s' ${quoteArg(staticOpts)} > "$m" 2>/dev/null || true`,
            "    else",
            '        umount -f "$t" 2>/dev/null || umount -l "$t"',
            "    fi",
            "fi",
            'mkdir -p "$t"',
            // Nothing can be written to the folder itself, only to the share over it. A
            // server that starts again without its share then keeps the service down
            // rather than letting it begin anew on an empty folder of its own disk.
            '[ -n "$remount" ] || chattr +i "$t" 2>/dev/null || true'
        ];
        // For CIFS credentials, write a 0600 credentials file so the password never
        // reaches the mount argv; $creds expands in the mount `-o` value below.
        let optionValue = staticOpts;
        const useCreds = spec.kind === "smb" && spec.username && spec.password;
        if (useCreds) {
            lines.push("creds=$(mktemp)", 'chmod 600 "$creds"');
            lines.push(
                `printf 'username=%s\\npassword=%s\\n' ${quoteArg(spec.username as string)} ${quoteArg(spec.password as string)} > "$creds"`
            );
            optionValue = staticOpts ? `credentials=$creds,${staticOpts}` : "credentials=$creds";
        }
        // The source is quoted; the option value is our own controlled string plus the
        // $creds shell var, so it is embedded in double quotes to let $creds expand.
        const mount = `mount -t ${fstype} ${quoteArg(spec.source)} ${quoteArg(target)}`;
        const cleanup = useCreds ? ['    rm -f "$creds"'] : [];
        lines.push(
            'if [ -n "$remount" ]; then',
            `    ${mount} -o "remount,${optionValue}" || true`,
            ...cleanup,
            "    echo polaris:already",
            "    exit 0",
            "fi",
            `${mount}${optionValue ? ` -o "${optionValue}"` : ""}`
        );
        if (useCreds) lines.push('rm -f "$creds"');
        lines.push("echo polaris:created");
        let out = "";
        await this.run(lines.join("\n"), (chunk) => {
            out += chunk.toString("utf8");
        });
        return out.includes("polaris:created");
    }

    public async logs(ref: string, onData: OutputSink, options?: LogOptions): Promise<void> {
        const parts = ["docker", "logs", "--timestamps"];
        if (options?.follow) parts.push("--follow");
        if (options?.tail !== undefined) parts.push("--tail", String(options.tail));
        parts.push(quoteArg(ref));
        const client = await this.connect();
        // A PTY so the remote `logs -f` dies when the client disconnects.
        await execCommand(client, parts.join(" "), {
            pty: true,
            onStdout: onData,
            onStderr: onData
        });
    }

    /** Every release-shaped container on the machine, running or not, by its engine labels. */
    public async releaseContainers(): Promise<ReleaseContainer[]> {
        let out = "";
        await this.run(
            `docker ps -a --no-trunc --format ${quoteArg(RELEASE_PS_FORMAT)}`,
            (chunk) => {
                out += chunk.toString("utf8");
            }
        );
        return releaseContainersFromPs(out);
    }

    /** `rm -f` stops a running one first; without `-v`, so no volume goes with it. */
    public async removeContainer(id: string): Promise<void> {
        if (!CONTAINER_ID.test(id)) throw new Error("not a container id");
        await this.run(`docker rm -f ${quoteArg(id)}`);
    }

    /** `docker ps` by the compose and swarm labels, names only. The project name
     *  is quoted like every other value that reaches the remote shell. */
    public async listContainers(project: string): Promise<string[]> {
        const names = new Set<string>();
        for (const label of [
            `com.docker.compose.project=${project}`,
            `com.docker.stack.namespace=${project}`
        ]) {
            let out = "";
            await this.run(
                `docker ps --filter ${quoteArg(`label=${label}`)} --format ${quoteArg("{{.Names}}")}`,
                (chunk) => {
                    out += chunk.toString("utf8");
                }
            ).catch(() => undefined);
            for (const name of out.split("\n").map((line) => line.trim()))
                if (name) names.add(name);
        }
        return [...names].sort();
    }

    public async diskUsage(ref: string, path: string): Promise<number | null> {
        let out = "";
        try {
            await this.run(`docker exec ${quoteArg(ref)} du -sk -- ${quoteArg(path)}`, (chunk) => {
                out += chunk.toString("utf8");
            });
        } catch {
            // A stopped container, or an image without `du`. Not measurable is not
            // an error: the chart says so rather than the sampler throwing.
            return null;
        }
        return parseDuKilobytes(out);
    }

    public async wipePath(ref: string, path: string): Promise<void> {
        // The path is a positional argument, never interpolated into the inner
        // command, so the same guarantee holds here as on the local daemon.
        const script = 'rm -rf -- "$1"/* "$1"/.[!.]* "$1"/..?* 2>/dev/null; exit 0';
        await this.run(
            `docker exec ${quoteArg(ref)} sh -c ${quoteArg(script)} polaris ${quoteArg(path)}`
        );
    }

    /** `tty: false` is honored: plain pipes, no PTY on either side. */
    public readonly execPipes = true;

    public async exec(spec: ExecSpec): Promise<ExecStream> {
        const client = await this.connect();
        const shellCmd = (spec.cmd ?? ["/bin/sh"]).map(quoteArg).join(" ");
        // A terminal unless one was explicitly declined: then plain pipes on both
        // sides (`-i` without `-t`, and no PTY on the channel), so a program that
        // edits lines on a terminal speaks its non-terminal protocol instead.
        const tty = spec.tty !== false;
        const command = `docker exec ${tty ? "-it" : "-i"} ${quoteArg(spec.container)} ${shellCmd}`;
        const channel = await new Promise<import("ssh2").ClientChannel>((resolve, reject) => {
            const done = (error: Error | undefined, ch: import("ssh2").ClientChannel): void =>
                error ? reject(error) : resolve(ch);
            if (tty) {
                client.exec(command, { pty: { cols: spec.cols ?? 80, rows: spec.rows ?? 24 } }, done);
            } else {
                client.exec(command, done);
            }
        });
        return {
            stream: channel,
            resize: async (cols, rows) => {
                channel.setWindow(rows, cols, 0, 0);
            },
            close: async () => {
                channel.end();
            }
        };
    }

    public async dispose(): Promise<void> {
        this.client?.end();
        this.client = undefined;
    }

    public async runIn(container: string, argv: readonly string[]): Promise<ExecResult> {
        const command = ["docker", "exec", quoteArg(container), ...argv.map(quoteArg)].join(" ");
        const client = await this.connect();
        let output = "";
        const collect = (chunk: Buffer): void => {
            output += chunk.toString("utf8");
        };
        const result = await execCommand(client, command, { onStdout: collect, onStderr: collect });
        return { code: result.code, output };
    }

    /**
     * Stream a file out of a container on the remote host.
     *
     * The bytes ride the SSH channel untouched: no collecting into a string, no
     * UTF-8 decoding, so a database dump or a world archive arrives as what it
     * is. A non-zero exit closes the stream with an error rather than leaving a
     * truncated file that looks like a complete backup.
     */
    public async readFile(container: string, path: string): Promise<ReadableStream<Uint8Array>> {
        return this.streamOut(container, ["cat", "--", path], path);
    }

    /**
     * A read-only command's output, streamed - the same channel as `readFile`.
     * Inside a running container only: the engine over SSH has no way into a
     * stopped one's files short of starting another container, which this does
     * not do.
     */
    public async readCommand(
        container: string,
        argv: readonly string[]
    ): Promise<ReadableStream<Uint8Array>> {
        return this.streamOut(container, argv, argv[0] ?? "a command");
    }

    private async streamOut(
        container: string,
        argv: readonly string[],
        what: string
    ): Promise<ReadableStream<Uint8Array>> {
        const command = `docker exec ${quoteArg(container)} ${argv.map(quoteArg).join(" ")}`;
        const client = await this.connect();
        return new Promise<ReadableStream<Uint8Array>>((resolve, reject) => {
            client.exec(command, (error, channel) => {
                if (error || !channel) {
                    reject(error ?? new Error("could not open the exec channel"));
                    return;
                }
                let stderr = "";
                channel.stderr.on("data", (chunk: Buffer) => {
                    // Bounded: this is a reason to show, not an output to keep.
                    if (stderr.length < 2000) stderr += chunk.toString("utf8");
                });
                const web = new ReadableStream<Uint8Array>({
                    start(controller) {
                        // Read no faster than whoever asked: a volume sent on to a
                        // slower machine would otherwise pile up in memory here.
                        channel.on("data", (chunk: Buffer) => {
                            controller.enqueue(new Uint8Array(chunk));
                            if ((controller.desiredSize ?? 1) <= 0) channel.pause();
                        });
                        channel.on("close", (code: number) => {
                            if (code === 0) {
                                controller.close();
                                return;
                            }
                            controller.error(
                                new Error(
                                    `reading ${what} exited with code ${code}${stderr ? `: ${stderr.trim()}` : ""}`
                                )
                            );
                        });
                        channel.on("error", (channelError: Error) =>
                            controller.error(channelError)
                        );
                    },
                    pull() {
                        channel.resume();
                    },
                    cancel() {
                        // Paused, it would never read as far as its own close.
                        channel.resume();
                        channel.close();
                    }
                });
                resolve(web);
            });
        });
    }

    /**
     * Stream bytes into a file inside a container on the server.
     *
     * `docker exec -i` with the channel's stdin as the file's contents: the path
     * is a positional argument to the inner shell, never interpolated into it.
     */
    public async writeFile(
        container: string,
        path: string,
        body: NodeJS.ReadableStream,
        _size: number
    ): Promise<void> {
        const command = `docker exec -i ${quoteArg(container)} sh -c ${quoteArg('cat > "$1"')} polaris ${quoteArg(path)}`;
        const client = await this.connect();
        await new Promise<void>((resolve, reject) => {
            client.exec(command, (error, channel) => {
                if (error || !channel) {
                    reject(error ?? new Error("could not open the exec channel"));
                    return;
                }
                let code: number | null = null;
                let said = "";
                channel.on("data", () => undefined);
                channel.stderr.on("data", (chunk: Buffer) => {
                    if (said.length < 2000) said += chunk.toString("utf8");
                });
                channel.on("exit", (exitCode: number) => {
                    code = exitCode;
                });
                channel.on("close", () =>
                    code === 0
                        ? resolve()
                        : reject(
                              new Error(
                                  `writing ${path} exited with code ${code ?? -1}${said ? `: ${said.trim()}` : ""}`
                              )
                          )
                );
                channel.on("error", reject);
                body.on("error", (bodyError: Error) => {
                    channel.close();
                    reject(bodyError);
                });
                body.pipe(channel);
            });
        });
    }

    /**
     * The world optimizer, on the other machine.
     *
     * The container is down, so there is nothing to `docker exec` into: the work
     * happens in a throwaway container built from the server own image, holding
     * the same volumes and with no network at all. That is also how the file gets
     * in - the script is piped into the same throwaway container before the run
     * rather than kept anywhere, since nothing here has a place to keep it.
     *
     * Refused while the server is up, and asked of the engine rather than assumed
     * from what Polaris last recorded: a server somebody started by hand a minute
     * ago is exactly the case where a stale answer costs a world.
     */
    public async trimWorld(
        container: string,
        script: string,
        options: WorldTrimOptions
    ): Promise<ExecResult> {
        const client = await this.connect();
        const ask = async (format: string): Promise<string> => {
            let said = "";
            await execCommand(
                client,
                `docker inspect -f ${quoteArg(format)} ${quoteArg(container)}`,
                {
                    onStdout: (chunk: Buffer) => {
                        said += chunk.toString("utf8");
                    }
                }
            );
            return said.trim();
        };

        if ((await ask("{{.State.Running}}")) === "true")
            throw new Error("The server has to be stopped before its world can be optimized");
        const from = await ask("{{.Config.Image}}");
        if (from.length === 0) throw new Error("That server image is no longer on the machine");

        // The script arrives on stdin rather than in the command. A command line
        // is readable in `ps` by everyone on the machine and is bounded in length;
        // stdin is neither.
        const inside = [
            `cat > ${quoteArg(WORLD_TOOL_PATH)}`,
            [
                "python3",
                quoteArg(WORLD_TOOL_PATH),
                "--world",
                quoteArg(options.world),
                "--keep-ticks",
                String(Math.max(0, Math.trunc(options.keepTicks))),
                "--keep-radius",
                String(Math.max(0, Math.trunc(options.keepRadius))),
                ...(options.dryRun ? ["--dry-run"] : [])
            ].join(" ")
        ].join(" && ");

        const command = [
            "docker run --rm -i --network none",
            `--volumes-from ${quoteArg(container)}`,
            "--entrypoint sh",
            quoteArg(from),
            "-c",
            quoteArg(inside)
        ].join(" ");

        let output = "";
        const collect = (chunk: Buffer): void => {
            output += chunk.toString("utf8");
        };
        const result = await execCommand(client, command, {
            onStdout: collect,
            onStderr: collect,
            input: script
        });
        return { code: result.code, output };
    }

    private async run(command: string, onOutput?: OutputSink): Promise<void> {
        const client = await this.connect();
        const result = await execCommand(client, command, {
            onStdout: onOutput,
            onStderr: onOutput
        });
        if (result.code !== 0) {
            throw new Error(`remote command exited with code ${result.code}`);
        }
    }
}

/** How much of what a command prints is kept to say why it failed. */
const SAID_KEPT = 4_000;

/** The last line a command printed, without the colors and control characters. */
export function lastWords(said: string): string {
    const lines = said
        .replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "")
        .split(/[\r\n]+/)
        .map((line) => line.replace(/[\u0000-\u001f\u007f]/g, " ").trim())
        .filter(Boolean);
    return (lines.at(-1) ?? "").slice(0, 400);
}

/** The shape `appVolumeName` gives an app's Docker volume: `polaris-<hash>_<source>`. */
const APP_VOLUME = /^polaris-[a-z0-9]+_[A-Za-z0-9][A-Za-z0-9_.-]*$/;

/** Where the optimizer is put inside the container, which is the same path the
 *  local daemon runs. */
const WORLD_TOOL_PATH = "/data/.polaris-world-trim.py";

/** A path that stays inside the build context: relative, no parent steps, no
 *  control characters. The same rule the local daemon applies to both values. */
function confinedPath(path: string): boolean {
    return (
        path.length > 0 &&
        !path.startsWith("/") &&
        !path.startsWith("\\") &&
        !path.split(/[\\/]/).includes("..") &&
        !/[\u0000-\u001f\u007f]/.test(path)
    );
}

/** Parse docker's `ExposedPorts` map ({"5601/tcp":{},"53/udp":{}}) into the sorted
 *  set of TCP port numbers; udp and malformed input yield an empty list. */
function parseExposedTcpPorts(raw: string): number[] {
    let value: unknown;
    try {
        value = JSON.parse(raw.trim() || "null");
    } catch {
        return [];
    }
    if (typeof value !== "object" || value === null) return [];
    const ports = Object.keys(value)
        .map((key) => (key.endsWith("/tcp") ? Number(key.slice(0, -"/tcp".length)) : NaN))
        .filter((port) => Number.isInteger(port) && port > 0 && port <= 65535);
    return [...new Set(ports)].sort((a, b) => a - b);
}

/** Open a PTY shell to the server itself (not a container), for the terminal. */
export async function sshServerShell(
    target: SshTarget,
    cols: number,
    rows: number
): Promise<ExecStream> {
    const client = await openSshClient({
        host: target.address,
        port: target.port,
        username: target.username,
        auth: target.auth,
        pinnedHostKey: target.hostKey
    });
    const channel = await openShell(client, { cols, rows });
    return {
        stream: channel,
        resize: async (c, r) => {
            channel.setWindow(r, c, 0, 0);
        },
        close: async () => {
            channel.end();
            client.end();
        }
    };
}
