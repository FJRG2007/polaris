/**
 * RuntimePorts is the single execution seam every runtime driver is written
 * against, so a feature is implemented once and works on both backends:
 *   - HostdPorts (local): each method maps to a validated polaris-hostd endpoint,
 *     never a generic shell, so the local host stays least-privilege.
 *   - SshPorts (remote): each method runs over the shared SSH client (the user's
 *     own server, where running bash is expected).
 * The concrete implementations live in later phases; this is the contract they
 * satisfy and the driver depends on.
 */

import type { Duplex } from "node:stream";
import type { ComposeSpec } from "./compose-spec.js";
import type { ReleaseContainer } from "./release-containers.js";
import type { MountTarget } from "./runtime/driver.js";

export type OutputSink = (chunk: Buffer) => void;

/** The most a service's builds may take from the machine they run on. */
export interface BuildLimits {
    /** Names the service's own group of builds: lowercase letters, digits and dashes. */
    readonly group: string;
    /** Cores, in hundredths. */
    readonly cpus?: number;
    readonly memoryMb?: number;
}

export interface BuildRequest {
    /** Image tag to produce. */
    readonly tag: string;
    /** Dockerfile path within the context (default "Dockerfile"). */
    readonly dockerfile?: string;
    /** A tar stream of the build context. */
    readonly contextTar: NodeJS.ReadableStream;
    /** Subdirectory of the context the build is rooted at, for a monorepo. Only the
     *  auto-detecting builder needs it - a Dockerfile build states its own path and
     *  keeps the whole context, which is what a shared package is built from. */
    readonly root?: string;
    readonly buildArgs?: Readonly<Record<string, string>>;
    /** The Dockerfile stage to stop at (`docker build --target`). */
    readonly target?: string;
    /** Build every step again and fetch the base images anew. */
    readonly noCache?: boolean;
    readonly limits?: BuildLimits;
    /** Build strategy: "docker" uses the Dockerfile, "nixpacks" auto-detects the
     *  framework and builds without one. Defaults to "docker". */
    readonly builder?: "docker" | "nixpacks";
}

export interface ExecSpec {
    /** Container id or name to exec into. */
    readonly container: string;
    /** Command argv; defaults to an interactive login shell. */
    readonly cmd?: readonly string[];
    readonly tty?: boolean;
    readonly cols?: number;
    readonly rows?: number;
}

export interface ExecStream {
    /** Bidirectional raw byte stream (PTY when tty). */
    readonly stream: Duplex;
    resize(cols: number, rows: number): Promise<void>;
    close(): Promise<void>;
}

export interface ExecResult {
    /** Process exit status; 0 is success, everything else is the engine refusing. */
    readonly code: number;
    /** stdout and stderr together, bounded - the reason a statement was refused
     *  lands on either one depending on the client. */
    readonly output: string;
}

/** What the world optimizer is being asked for. */
export interface WorldTrimOptions {
    /** The world folder inside the container, e.g. `/data/world`. */
    readonly world: string;
    /** Keep a chunk with more than this many ticks of inhabited time. Nought
     *  keeps every chunk anybody has ever stood in. */
    readonly keepTicks: number;
    /** Chunks to keep around spawn and around where each player was. */
    readonly keepRadius: number;
    /** Measure without changing anything. */
    readonly dryRun: boolean;
}

export interface LogOptions {
    readonly tail?: number;
    readonly follow?: boolean;
    readonly timestamps?: boolean;
}

export interface RuntimePorts {
    /** Validate/render the spec on the target and `up -d`, streaming output.
     *  Local sends the structured spec to the daemon; remote renders YAML. */
    composeUp(spec: ComposeSpec, onOutput?: OutputSink): Promise<void>;
    composeDown(project: string, onOutput?: OutputSink): Promise<void>;
    /** Deploy/remove the same spec on a swarm (`docker stack deploy`/`rm`). */
    stackUp(spec: ComposeSpec, onOutput?: OutputSink): Promise<void>;
    stackDown(project: string, onOutput?: OutputSink): Promise<void>;
    /** Build an image from a tar context; resolves the produced tag. */
    build(request: BuildRequest, onOutput?: OutputSink): Promise<string>;
    pull(image: string, onOutput?: OutputSink): Promise<void>;
    /**
     * Hand back the room the image store is holding for nothing - build cache
     * and layers no tag points at - and resolve the bytes actually freed.
     *
     * Volumes are never touched: they hold somebody's data and no automatic
     * step gets to decide which are spare. Optional, because a target that
     * cannot be asked (a remote engine, an edition with no daemon) should not
     * force every caller to guard - the runtime falls through to reporting the
     * failure exactly as it did before.
     *
     * `whenIdle` is for tidying rather than rescue: when something else is
     * fetching or building on the machine the prune is skipped (resolving 0)
     * instead of queued, because a prune over a pull deletes the layers it is
     * unpacking. Without it the prune waits for the machine to go quiet.
     */
    reclaimSpace?(options?: { whenIdle?: boolean }): Promise<number>;
    /**
     * Keep a prune off the machine's image store while `work` runs, across
     * every fetch, build and start inside it. A prune asked for from inside it
     * lets it go for as long as the prune takes. Optional: a target with no
     * prune of its own has nothing to hold off.
     */
    holdImages?<T>(work: () => Promise<T>): Promise<T>;
    /**
     * How full the machine's disk is, 0 to 1, or null where it cannot be asked.
     *
     * Asked BEFORE a pull rather than only after one fails, and that ordering is
     * the whole point. A pull that runs out of room part-way leaves the layers it
     * had already written behind - containerd keeps them in its ingest directory
     * and nothing in a prune removes them - so every failed attempt makes the
     * next one likelier to fail. Freeing first is what stops a machine walking
     * itself into a corner it cannot be pulled out of.
     */
    diskFullness?(): Promise<number | null>;
    /** A locally present image's declared exposed TCP ports (ascending), so a deploy
     *  can default the container port to what the image actually listens on. Empty
     *  when the image declares none or inspection is unavailable. */
    inspectImage(image: string): Promise<number[]>;
    /** The user a locally present image runs as, empty when it names none, which is
     *  root. Null when this machine cannot say. */
    imageUser?(image: string): Promise<string | null>;
    /**
     * Close a link between two projects now: take every container off its network
     * (`polaris-net-x...` only). Resolves only once nothing is left on it, so a
     * caller can tell access was really closed.
     */
    cutNetwork(name: string): Promise<void>;
    /**
     * Remove a pinned release image once it has fallen out of the kept window.
     * Only ever handed a name `isReleaseImage` accepts; never forced, so an image
     * a container still runs is refused by the engine. Optional, because an
     * older host daemon has no route for it - the image then simply stays.
     */
    removeImage?(image: string): Promise<void>;
    /**
     * Remove a deleted app's emptied Docker volume (`polaris-<hash>_<source>`).
     * Never forced, so a volume a container still uses is refused by the engine.
     * Optional: the local machine removes its volumes through the daemon's own
     * checked route (`removeHostVolume`), not through these ports.
     */
    removeVolume?(name: string): Promise<void>;
    /** Whether an image is present on the machine, asked before a rollback runs a
     *  kept image so a missing one is refused in words rather than by a failed
     *  pull of a name no registry has. Optional for the same reason as above. */
    hasImage?(image: string): Promise<boolean>;
    /**
     * A kept release image as a gzipped `docker save` archive, for a service built
     * on this machine that runs on another. Streamed, never held whole. Only ever
     * handed a name `isReleaseImage` accepts. Optional: a machine that cannot hand
     * one out is not offered as a place to build.
     */
    exportImage?(image: string): Promise<NodeJS.ReadableStream>;
    /**
     * Load such an archive, `size` bytes long, streaming what the load printed.
     * The local daemon refuses an archive naming anything but release images.
     */
    importImage?(
        archive: NodeJS.ReadableStream,
        size: number,
        onOutput?: OutputSink
    ): Promise<void>;
    /** Authenticate to a private registry (`docker login`) so a following pull can
     *  access it. An empty registry targets Docker Hub. The password is sent out of
     *  band (stdin / request body), never on the command line. */
    login(registry: string, username: string, password: string): Promise<void>;
    /** Inspect a container/service (parsed JSON) - reads `.State.Health` etc. */
    inspect(ref: string): Promise<unknown>;
    /** Lifecycle action on an existing container: restart it, or stop/start it to
     *  disable/enable a deployment without removing it. `graceSeconds` is how long a
     *  stop lets it finish writing before it is killed; without it, the engine's ten. */
    container(
        ref: string,
        action: "restart" | "stop" | "start",
        graceSeconds?: number
    ): Promise<void>;
    /** Ensure a NAS filesystem is mounted at `<mount_root>/<id>` on the target, so a
     *  bind volume under it resolves onto the NAS. Idempotent. Called before bringing
     *  a service with nas volumes up. Resolves `true` when it created a new mount and
     *  `false` when the target was already mounted, so a boot reconcile can restart
     *  only the apps whose mount had to be re-established (e.g. after a host reboot). */
    ensureMount(spec: MountTarget): Promise<boolean>;
    logs(ref: string, onData: OutputSink, options?: LogOptions): Promise<void>;
    /**
     * The running containers a compose project or swarm stack has, by name.
     *
     * A service is one container today and several once it has replicas, and
     * everything that reads its output has to read all of them. Optional: where it
     * is missing, or answers nothing, the service's own container name is used.
     */
    listContainers?(project: string): Promise<string[]>;
    /** Whether a container is running, exists but is stopped, or is not there. A
     *  server that does not answer throws, so it is never taken for "gone". */
    containerState?(ref: string): Promise<"running" | "stopped" | "gone">;
    /**
     * Every container on the machine, running or stopped, whose compose project or
     * swarm stack is the shape of a service release (`release-containers.ts`) - read
     * from the engine's own labels, so a release is found whatever its project was
     * named when it was created. Optional: where it is missing, a teardown falls back
     * to the project names alone.
     */
    releaseContainers?(): Promise<ReleaseContainer[]>;
    /**
     * Remove one release container, stopping it first. Never its volumes, named or
     * anonymous. Only ever handed an id `releaseContainers` answered.
     */
    removeContainer?(id: string): Promise<void>;
    /** Bytes in use under a path inside a running container, for volume usage
     *  history. Resolves null rather than throwing when it cannot be measured -
     *  a stopped container is the ordinary case, not an error worth a stack. */
    diskUsage(ref: string, path: string): Promise<number | null>;
    /** Empty a volume's mount point inside a running container, keeping the
     *  directory itself so the service still has somewhere to write. */
    wipePath(ref: string, path: string): Promise<void>;
    /** Open an interactive exec/attach stream. */
    exec(spec: ExecSpec): Promise<ExecStream>;
    /**
     * Whether `exec` honors `tty: false` with plain pipes and no terminal, so a
     * program that behaves differently on a terminal (a console tool's line
     * editor) speaks its non-terminal protocol. Absent on a runtime that always
     * allocates one; a caller that needs pipes then does without the stream.
     */
    readonly execPipes?: boolean;
    /** Run a command inside a container to completion and report how it went.
     *  The counterpart to `exec` for work whose result decides what happens next -
     *  provisioning a database inside an engine that is already running has to
     *  know whether the statement was accepted.
     *
     *  A command that says nothing for half an hour is given up on, unless it is
     *  `long`: copying a large database is silent for as long as it takes. */
    runIn(
        container: string,
        argv: readonly string[],
        options?: { readonly long?: boolean }
    ): Promise<ExecResult>;
    /**
     * Stream a file out of a container, as bytes.
     *
     * `runIn` collects its output into a string, which is fine for a status line
     * and wrong for a database dump: a multi-gigabyte artifact would be held in
     * memory and mangled by UTF-8 decoding on the way. Backups need the bytes
     * themselves, so they get a stream and never a string.
     */
    readFile(container: string, path: string): Promise<ReadableStream<Uint8Array>>;
    /**
     * A read-only command's output (`ls stat cat tar find test du`), streamed
     * rather than collected - so a listing longer than `runIn` reports arrives
     * whole. The local daemon answers for a stopped container too. Optional: a
     * caller without it falls back to `runIn`.
     */
    readCommand?(container: string, argv: readonly string[]): Promise<ReadableStream<Uint8Array>>;
    /**
     * Stream bytes into a file inside a container - the reverse of `readFile`.
     *
     * A restore puts a dump back, and a dump is exactly the artifact that must
     * not be held in memory or pushed through a command line. `size` is known
     * because the caller staged the file first, and the local daemon needs it up
     * front. Optional so a runtime without the route fails in words rather than
     * pretending.
     */
    writeFile?(
        container: string,
        path: string,
        body: NodeJS.ReadableStream,
        size: number
    ): Promise<void>;
    /**
     * Take the chunks nobody has ever been in out of a Minecraft world, with the
     * container stopped.
     *
     * A port of its own rather than a use of `runIn` because of the one condition
     * that makes it safe: the container has to be down. A running server holds
     * its region files open and remembers where every chunk sits inside them, so
     * rewriting one underneath it is not a race that occasionally loses a chunk -
     * it is a world the server then writes back through a table that no longer
     * describes it. Each implementation checks that itself, close to the engine
     * that knows, rather than trusting its caller to have checked.
     *
     * `script` is the optimizer, which is put into the container first: the two
     * machines reach their files by different routes and neither has anywhere to
     * keep it between runs.
     *
     * Optional: an older host daemon has no route for it, and a caller that finds
     * it missing leaves the world exactly as it is.
     */
    trimWorld?(container: string, script: string, options: WorldTrimOptions): Promise<ExecResult>;
    dispose(): Promise<void>;
}
