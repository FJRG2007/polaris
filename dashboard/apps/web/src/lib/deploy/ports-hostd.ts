/**
 * RuntimePorts backed by polaris-hostd for the local host. Every method maps to a
 * validated daemon endpoint - never a generic shell - so the local host keeps its
 * least-privilege posture: the daemon renders and validates the compose spec, and
 * only ever runs Polaris-shaped containers.
 */

import { Readable } from "node:stream";
import { HostdClient } from "@polaris/hostd-client";
import { getCapabilities } from "@polaris/config";
import { NO_ROOM, roomWords } from "@/lib/deploy/build-room";
import { reclaimHostSpace } from "@/lib/deploy/host-space";
import { CONTAINER_ID, forCompose, forDaemon, isReleaseImage, releaseContainersIn } from "@polaris/deploy";
import { ImageStoreBusy, LOCAL_MACHINE, withImageUse } from "@/lib/deploy/image-store-lock";
import { passSignal } from "@/lib/cron/job-context";
import type {
    BuildRequest,
    ComposeSpec,
    ExecResult,
    ExecSpec,
    ExecStream,
    LogOptions,
    MountTarget,
    OutputSink,
    ReleaseContainer,
    RuntimePorts,
    WorldTrimOptions
} from "@polaris/deploy";

/** Where the optimizer is put inside the container. The daemon runs this one
 *  path and no other, so the two have to agree on it. */
const WORLD_TOOL_PATH = "/data/.polaris-world-trim.py";

/** Why a build with a target stage or build arguments did not start here. */
export const BUILD_OPTIONS_UNSUPPORTED =
    "this machine's Polaris service cannot pass a target stage or build arguments yet - update Polaris from Settings, then deploy again";

/** The same, for one asked to build without its cache. */
export const BUILD_NO_CACHE_UNSUPPORTED =
    "this machine's Polaris service cannot build without its cache yet - update Polaris from Settings, then deploy again";

/** Why a service with files of its own did not start here. */
export const SERVICE_FILES_UNSUPPORTED =
    "this machine's Polaris service cannot give a service files yet - update Polaris from Settings, then deploy again";

function refuseFilesHere(spec: ComposeSpec): void {
    if (getCapabilities().serviceFiles) return;
    if (spec.services.some((service) => (service.files ?? []).length > 0))
        throw new Error(SERVICE_FILES_UNSUPPORTED);
}

/** Why a service with a read-only filesystem did not start here. */
export const HARDENING_UNSUPPORTED =
    "this machine's Polaris service cannot keep a service's files read-only yet - update Polaris from Settings, then deploy again";

function refuseReadOnlyHere(spec: ComposeSpec): void {
    if (getCapabilities().hardening) return;
    if (spec.services.some((service) => service.readOnly)) throw new Error(HARDENING_UNSUPPORTED);
}

/** How long a command known to be long may stay silent: a large database, over a
 *  slow line, takes most of a day. */
const LONG_RUN_MS = 24 * 3_600_000;

export class HostdPorts implements RuntimePorts {
    private readonly client: HostdClient;

    /**
     * `signal` belongs to the deployment these ports serve, and aborting it is what
     * actually stops the work rather than only recording that it stopped: the daemon
     * streams each command's output straight from the child process it spawned, and
     * kills that child when the connection it was writing to goes away.
     */
    public constructor(signal?: AbortSignal) {
        this.client = new HostdClient({ signal });
    }

    public holdImages<T>(work: () => Promise<T>): Promise<T> {
        return withImageUse(LOCAL_MACHINE, work);
    }

    public async composeUp(spec: ComposeSpec, onOutput?: OutputSink): Promise<void> {
        refuseFilesHere(spec);
        refuseReadOnlyHere(spec);
        // The daemon writes values into the compose file as they are, so a `$` in any
        // of them is escaped here - see `forCompose`. Held open against a prune:
        // compose fetches any image it does not have yet - see `image-store-lock`.
        await withImageUse(LOCAL_MACHINE, async () => {
            const res = await this.client.deployUp(forDaemon(forCompose(spec), { countedRestart: getCapabilities().countedRestart }));
            await drain(res, onOutput);
        });
    }

    public async composeDown(project: string, onOutput?: OutputSink): Promise<void> {
        const res = await this.client.deployDown(project);
        await drain(res, onOutput);
    }

    public async stackUp(spec: ComposeSpec, onOutput?: OutputSink): Promise<void> {
        refuseFilesHere(spec);
        refuseReadOnlyHere(spec);
        await withImageUse(LOCAL_MACHINE, async () => {
            const res = await this.client.stackUp(forDaemon(forCompose(spec), { countedRestart: getCapabilities().countedRestart }));
            await drain(res, onOutput);
        });
    }

    public async stackDown(project: string, onOutput?: OutputSink): Promise<void> {
        const res = await this.client.stackDown(project);
        await drain(res, onOutput);
    }

    public async build(request: BuildRequest, onOutput?: OutputSink): Promise<string> {
        const options = {
            ...(request.target ? { target: request.target } : {}),
            ...(request.buildArgs && Object.keys(request.buildArgs).length > 0 ? { buildArgs: request.buildArgs } : {})
        };
        // A daemon from before build options ignores both headers and would build
        // something other than what was asked; better a deploy that says why.
        if (Object.keys(options).length > 0 && !getCapabilities().buildOptions) throw new Error(BUILD_OPTIONS_UNSUPPORTED);
        if (request.noCache && !getCapabilities().buildNoCache) throw new Error(BUILD_NO_CACHE_UNSUPPORTED);
        const limited = request.limits && getCapabilities().buildLimits;
        // A limit is no part of what gets built: a daemon that cannot set one builds all the same.
        if (request.limits && !limited) onOutput?.(Buffer.from(`${NO_ROOM}\n`));
        const tar = await bufferStream(request.contextTar);
        await withImageUse(LOCAL_MACHINE, async () => {
            const res = await this.client.deployBuild(
                request.tag,
                request.dockerfile ?? "Dockerfile",
                tar,
                request.builder ?? "docker",
                request.root ?? "",
                {
                    ...options,
                    ...(request.noCache ? { noCache: true } : {}),
                    ...(limited ? { limits: roomWords(request.limits).join(":") } : {})
                }
            );
            await drain(res, onOutput);
        });
        return request.tag;
    }

    public async pull(image: string, onOutput?: OutputSink): Promise<void> {
        await withImageUse(LOCAL_MACHINE, async () => {
            const res = await this.client.deployPull(image);
            await drain(res, onOutput);
        });
    }

    /**
     * Hand back build cache and layers no tag points at, so a pull that had no
     * room can be tried once more. Volumes are never in it: the daemon's own
     * allowlist refuses a volume prune, so this cannot cross that line even by
     * asking differently.
     */
    public async reclaimSpace(options: { whenIdle?: boolean } = {}): Promise<number> {
        try {
            return (await reclaimHostSpace(options)) ?? 0;
        } catch (error) {
            if (error instanceof ImageStoreBusy) return 0;
            throw error;
        }
    }

    public async cutNetwork(name: string): Promise<void> {
        await this.client.cutPrivateNetwork(name);
    }

    public async inspectImage(image: string): Promise<number[]> {
        return this.client.inspectImage(image);
    }

    public async imageUser(image: string): Promise<string | null> {
        return this.client.imageUser(image);
    }

    /** The daemon answers an inspect of an image it does not have with an error,
     *  which is the whole of the question a rollback needs asked. */
    public async hasImage(image: string): Promise<boolean> {
        return this.client.inspectImage(image).then(
            () => true,
            () => false
        );
    }

    /**
     * The registry digests (`repo@sha256:...`) a local image was pulled by, read
     * from the disk-usage listing - the one image listing the daemon's allowlist
     * opens. Empty when the image was built here or is not known.
     */
    public async imageRepoDigests(imageId: string): Promise<string[]> {
        const response = await this.client.dockerRequest("GET", "/system/df?type=image");
        if (response.status < 200 || response.status >= 300) return [];
        const parsed = JSON.parse(response.body) as {
            Images?: { Id?: unknown; RepoDigests?: unknown }[] | null;
        };
        const image = (parsed.Images ?? []).find((entry) => entry.Id === imageId);
        return Array.isArray(image?.RepoDigests)
            ? image.RepoDigests.filter((digest): digest is string => typeof digest === "string")
            : [];
    }

    /** Through the daemon's allowlist, which reaches only images under the release
     *  repository - checked here as well, so a refusal is ours and says why. A 404
     *  is success: the image the caller wanted gone is gone. */
    public async removeImage(image: string): Promise<void> {
        if (!isReleaseImage(image)) throw new Error("only a kept release image can be removed");
        const response = await this.client.dockerRequest("DELETE", `/images/${image}`);
        if (response.status === 404) return;
        if (response.status < 200 || response.status >= 300) {
            throw new Error(`the image could not be removed (${response.status})`);
        }
    }

    /** A refusal before any bytes arrive is the daemon's sentence, read here so
     *  it is not mistaken for the start of an archive. */
    public async exportImage(image: string): Promise<NodeJS.ReadableStream> {
        if (!isReleaseImage(image))
            throw new Error("only a kept release image can be sent to another machine");
        const response = await this.client.imageExport(image);
        const status = response.statusCode ?? 0;
        if (status < 200 || status >= 300) {
            const said = (await collect(response)).trim();
            throw new Error(said || `the image could not be read (HTTP ${status})`);
        }
        return response;
    }

    public async importImage(
        archive: NodeJS.ReadableStream,
        size: number,
        onOutput?: OutputSink
    ): Promise<void> {
        await withImageUse(LOCAL_MACHINE, async () => {
            const response = await this.client.imageImport(archive, size);
            await drain(response, onOutput);
        });
    }

    public async login(registry: string, username: string, password: string): Promise<void> {
        await this.client.deployLogin(registry, username, password);
    }

    public async inspect(ref: string): Promise<unknown> {
        const response = await this.client.dockerRequest(
            "GET",
            `/containers/${encodeURIComponent(ref)}/json`
        );
        if (response.status < 200 || response.status >= 300) {
            throw new Error(`inspect ${ref} failed (${response.status})`);
        }
        return JSON.parse(response.body);
    }

    /**
     * Whether a container is running, exists but is stopped, or does not exist.
     *
     * Separate from `inspect` because "not there" is an answer here rather than
     * a failure: a session whose container was deleted has nothing to wait for,
     * while one whose daemon is briefly out of reach does. Anything other than a
     * clean answer or a 404 still throws.
     */
    public async containerState(ref: string): Promise<"running" | "stopped" | "gone"> {
        const response = await this.client.dockerRequest(
            "GET",
            `/containers/${encodeURIComponent(ref)}/json`
        );
        if (response.status === 404) return "gone";
        if (response.status < 200 || response.status >= 300) {
            throw new Error(`inspect ${ref} failed (${response.status})`);
        }
        const body = JSON.parse(response.body) as { State?: { Running?: boolean } };
        return body.State?.Running ? "running" : "stopped";
    }

    public async ensureMount(spec: MountTarget): Promise<boolean> {
        // The daemon confines the target under its mount root, so we pass the bare
        // connection id as the subdir. Idempotent: a live mount returns success.
        const result = await this.client.createMount({
            id: spec.id,
            kind: spec.kind,
            source: spec.source,
            target: spec.id,
            options: spec.options,
            username: spec.username,
            password: spec.password
        });
        return result.created;
    }

    public async container(
        ref: string,
        action: "restart" | "stop" | "start",
        graceSeconds?: number
    ): Promise<void> {
        const grace =
            action === "stop" && graceSeconds ? `?t=${Math.trunc(graceSeconds)}` : "";
        const response = await this.client.dockerRequest(
            "POST",
            `/containers/${encodeURIComponent(ref)}/${action}${grace}`
        );
        // 204 = done, 304 = already in that state (start/stop a no-op) - both fine.
        if (response.status !== 204 && response.status !== 304) {
            throw new Error(`${action} ${ref} failed (${response.status})`);
        }
    }

    public async logs(ref: string, onData: OutputSink, options?: LogOptions): Promise<void> {
        const res = await this.client.deployLogs({
            container: ref,
            follow: options?.follow,
            tail: options?.tail
        });
        await drain(res, onData);
    }

    /**
     * Through the daemon's read-only container listing, filtered by the labels
     * compose and swarm put on what they start. Two questions rather than one
     * filter: label filters combine with AND, and a container carries one of the
     * two labels, never both.
     */
    public async listContainers(project: string): Promise<string[]> {
        const names = new Set<string>();
        for (const label of [
            `com.docker.compose.project=${project}`,
            `com.docker.stack.namespace=${project}`
        ]) {
            const filters = encodeURIComponent(
                JSON.stringify({ label: [label], status: ["running"] })
            );
            const response = await this.client.dockerRequest(
                "GET",
                `/containers/json?filters=${filters}`
            );
            if (response.status < 200 || response.status >= 300) continue;
            for (const name of containerNames(response.body)) names.add(name);
        }
        return [...names].sort();
    }

    public async releaseContainers(): Promise<ReleaseContainer[]> {
        const response = await this.client.dockerRequest("GET", "/containers/json?all=1");
        if (response.status < 200 || response.status >= 300) {
            throw new Error(`the containers could not be listed (${response.status})`);
        }
        const listing: unknown = JSON.parse(response.body);
        if (!Array.isArray(listing)) throw new Error("the container listing was not a list");
        return releaseContainersIn(listing);
    }

    /** Forced so a running one is stopped first; `v=0` so no volume goes with it. */
    public async removeContainer(id: string): Promise<void> {
        if (!CONTAINER_ID.test(id)) throw new Error("not a container id");
        const response = await this.client.dockerRequest("DELETE", `/containers/${id}?force=1&v=0`);
        if (response.status === 404) return;
        if (response.status < 200 || response.status >= 300) {
            throw new Error(`the container could not be removed (${response.status})`);
        }
    }

    public async diskUsage(ref: string, path: string): Promise<number | null> {
        try {
            // `du -sk` is in every busybox and coreutils, and reports kilobytes -
            // the one unit both agree on without a flag that one of them lacks.
            const res = await this.client.fsRead(ref, ["du", "-sk", "--", path]);
            return parseDuKilobytes(await collect(res));
        } catch {
            return null;
        }
    }

    public async wipePath(ref: string, path: string): Promise<void> {
        const res = await this.client.volumeWipe(ref, path);
        await drain(res);
    }

    /** The daemon creates the exec with the terminal asked for, and none when declined. */
    public readonly execPipes = true;

    public async exec(spec: ExecSpec): Promise<ExecStream> {
        // A scheduled pass's abort reaches the attach, not the stream it returns:
        // an exec opened inside a pass can outlive it on purpose - a game
        // server's kept console connection is shared by every caller after.
        const signal = passSignal();
        const execId = await this.client.execCreate(
            {
                container: spec.container,
                cmd: [...(spec.cmd ?? ["/bin/sh"])],
                tty: spec.tty ?? true
            },
            { signal }
        );
        const socket = await this.client.execStart(execId, { signal });
        return {
            stream: socket,
            resize: async (cols, rows) => this.client.execResize(execId, cols, rows),
            close: async () => {
                socket.destroy();
            }
        };
    }

    /** Ended with the scheduled pass it runs inside, when it runs inside one:
     *  closing the connection is what ends the command on the daemon's side. */
    public async runIn(
        container: string,
        argv: readonly string[],
        options?: { readonly long?: boolean }
    ): Promise<ExecResult> {
        return this.client.execRun(container, [...argv], {
            signal: passSignal(),
            ...(options?.long ? { idleMs: LONG_RUN_MS } : {})
        });
    }

    public async readFile(container: string, path: string): Promise<ReadableStream<Uint8Array>> {
        // `--` so a path that begins with a dash is a path and not a flag.
        const response = await this.client.fsRead(container, ["cat", "--", path]);
        return Readable.toWeb(response) as ReadableStream<Uint8Array>;
    }

    /** The daemon's read route, which answers for a stopped container as well by
     *  borrowing its volumes - and holds `argv[0]` to its own read-only list. */
    public async readCommand(
        container: string,
        argv: readonly string[]
    ): Promise<ReadableStream<Uint8Array>> {
        const response = await this.client.fsRead(container, [...argv]);
        return Readable.toWeb(response) as ReadableStream<Uint8Array>;
    }

    /** Streamed through the daemon's write route. The daemon streams back what
     *  the write printed; that is drained so a refusal surfaces as an error. */
    public async writeFile(
        container: string,
        path: string,
        body: NodeJS.ReadableStream,
        size: number
    ): Promise<void> {
        const response = await this.client.fsWriteStream(container, path, body, size);
        await drain(response);
    }

    /**
     * The world optimizer, through the daemon.
     *
     * Two steps: the script is written into the volume - which the daemon allows
     * on a stopped container, since editing a config while a server is off is the
     * ordinary reason to be in those files - and then the daemon is asked to run
     * it. The daemon runs one fixed path and refuses while the container is up,
     * so neither of those is this side of the wire to get right.
     */
    public async trimWorld(
        container: string,
        script: string,
        options: WorldTrimOptions
    ): Promise<ExecResult> {
        const bytes = Buffer.from(script, "utf8");
        await drain(
            await this.client.fsWriteStream(
                container,
                WORLD_TOOL_PATH,
                Readable.from(bytes),
                bytes.length
            )
        );
        const result = await this.client.worldTrim(container, options.world, {
            keepTicks: options.keepTicks,
            keepRadius: options.keepRadius,
            dryRun: options.dryRun
        });
        if (!result.supported)
            throw new Error("This machine needs a newer Polaris to optimize a world");
        if (result.running)
            throw new Error("The server has to be stopped before its world can be optimized");
        return { code: result.code, output: result.output };
    }

    public async dispose(): Promise<void> {
        return undefined;
    }
}

/** How much of a streamed command's output is kept for its error message. Two
 *  thousand characters is several lines of a pull's progress and the line after
 *  them, which is where the reason lives. */
const RECENT_OUTPUT = 2000;

/** How long the line put on an error may be. The image store's own errors run to
 *  four hundred characters - two absolute paths, each with a digest in it - and
 *  cutting one of those in half loses the end, which is where "no such file or
 *  directory" is. */
const LONGEST_LINE = 500;

/**
 * The line a failed command ended on, for an error whose own message is a number.
 *
 * Progress lines are dropped - a pull writes one per layer and they are all
 * "Pull complete" by the time it goes wrong - so what is left is the sentence
 * the runtime finished with. Carriage returns count as line breaks: that is how
 * a pull redraws its progress, and treating it as one line would return the
 * whole screen of it.
 */
export function lastMeaningfulLine(output: string): string | null {
    const lines = output
        .split(/[\r\n]+/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0 && !/^\[polaris:exit:-?\d+\]$/.test(line));
    // "3db4007d5a31: Pull complete", "latest: Pulling from fjrg2007/polaris-vision".
    const said = lines.filter(
        (line) => !/^[0-9a-f]{8,}: |^[a-z0-9._-]+: (Pulling|Waiting|Already)/i.test(line)
    );
    const line = (said.length > 0 ? said : lines).pop();
    if (!line) return null;
    if (line.length <= LONGEST_LINE) return line;
    // Cut where a word ends, and say that it was cut. The store's own errors
    // name two absolute paths with a digest in each, so this is a real length
    // rather than a defensive one - and stopping mid-word reads as a bug in the
    // message rather than as a message that was too long.
    const cut = line.slice(0, LONGEST_LINE);
    const space = cut.lastIndexOf(" ");
    return `${(space > LONGEST_LINE / 2 ? cut.slice(0, space) : cut).trimEnd()}...`;
}

/** Pipe a streamed daemon response into a sink and resolve when it ends. */
function drain(stream: Readable & { statusCode?: number }, onOutput?: OutputSink): Promise<void> {
    return new Promise((resolve, reject) => {
        // Two failure signals must both surface as a rejected promise, or a failed
        // deploy reads as a silent success:
        //   1. A non-2xx HTTP status - the daemon could not even start the command
        //      (e.g. 502 "could not start docker compose"); the body is the reason.
        //   2. A "[polaris:exit:N]" trailer the daemon appends when a streamed
        //      command (build, compose up, pull, ...) itself exits non-zero.
        const status = stream.statusCode ?? 200;
        const failedStatus = status < 200 || status >= 300;
        let tail = "";
        let body = "";
        let recent = "";
        stream.on("data", (chunk: Buffer) => {
            if (onOutput) onOutput(chunk);
            const text = chunk.toString("utf8");
            tail = (tail + text).slice(-120);
            if (failedStatus) body = (body + text).slice(-500);
            // Kept whether or not this ends badly, because by the time it does
            // the words are already gone. See below.
            recent = (recent + text).slice(-RECENT_OUTPUT);
        });
        stream.on("end", () => {
            if (failedStatus) {
                reject(new Error(body.trim() || `the daemon returned HTTP ${status}`));
                return;
            }
            const match = tail.match(/\[polaris:exit:(-?\d+)\]/);
            if (!match || match[1] === "0") {
                resolve();
                return;
            }
            // What the command said, not only that it failed. An exit code on
            // its own defeats the whole of deploy-failure.ts: the sentence that
            // says the disk filled up is in the output, the error carried a
            // number, and the operator was told "the command failed (exit 1)"
            // about a machine with no room on it.
            const said = lastMeaningfulLine(recent);
            reject(new Error(`the command failed (exit ${match[1]})${said ? `: ${said}` : ""}`));
        });
        stream.on("error", reject);
    });
}

/** Collect a streamed response into a string, ignoring the exit trailer. */
function collect(stream: Readable): Promise<string> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        stream.on("data", (chunk: Buffer) => chunks.push(chunk));
        stream.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
        stream.on("error", reject);
    });
}

/**
 * The names out of a Docker `/containers/json` answer, without the leading slash
 * the engine puts on each. Anything that does not parse, or is not shaped like a
 * container list, is an empty answer rather than an error: the caller falls back
 * to the one name it already knows.
 */
export function containerNames(body: string): string[] {
    let parsed: unknown;
    try {
        parsed = JSON.parse(body);
    } catch {
        return [];
    }
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((entry) => {
        const names = (entry as { Names?: unknown }).Names;
        if (!Array.isArray(names)) return [];
        const first = names.find((name): name is string => typeof name === "string");
        return first ? [first.replace(/^\//, "")] : [];
    });
}

/**
 * Read the byte total out of `du -sk` output. The first field of the last
 * non-empty line is the figure: busybox prints one line, coreutils prints one
 * per argument, and both put the total for the path last.
 */
export function parseDuKilobytes(output: string): number | null {
    const line = output
        .split("\n")
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0 && /^\d/.test(entry))
        .pop();
    if (!line) return null;
    const kilobytes = Number.parseInt(line.split(/\s+/)[0] ?? "", 10);
    return Number.isFinite(kilobytes) ? kilobytes * 1024 : null;
}

/** Collect a readable stream into a single Buffer. */
function bufferStream(stream: NodeJS.ReadableStream): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        stream.on("data", (chunk: Buffer) => chunks.push(chunk));
        stream.on("end", () => resolve(Buffer.concat(chunks)));
        stream.on("error", reject);
    });
}
