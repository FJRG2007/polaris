/**
 * RuntimeDriver is the engine abstraction: one interface, two implementations
 * (ComposeRuntime and SwarmRuntime, in later phases), selected per target. Both
 * are written against RuntimePorts, so the same driver code drives the local host
 * (via the host daemon) and remote servers (via SSH). This file is the contract;
 * the implementations and the deploy pipeline that calls them come in P3/P5.
 */

import type { ServiceFile } from "../service-files.js";
import type { AppEdgeConfig } from "@polaris/core";
import type { BuildInput } from "../builders/types.js";
import type { BuildContext } from "../build-context.js";
import type { RuntimePorts, OutputSink } from "../ports.js";
import type { TraefikDomain, TraefikWaf } from "../traefik.js";

export type RuntimeEngine = "compose" | "swarm";

export interface DeployTargetInfo {
    readonly id: string;
    readonly kind: "local" | "host";
    readonly engine: RuntimeEngine;
    readonly proxyNetwork: string;
    /** Public IP of the target, for building free subdomains (remote only). */
    readonly ip?: string;
}

export interface RuntimeContext {
    readonly ports: RuntimePorts;
    readonly target: DeployTargetInfo;
    /** Append a line to the deployment's streamed log. */
    readonly log: OutputSink;
    /** Produce the build context for a build-from-source deploy. Injected by the
     *  pipeline (which clones the repo), so the runtime and this package stay free
     *  of git/filesystem concerns. Absent for image sources.
     *
     *  It answers with more than the tar because one question can only be settled
     *  once the source is on disk: a workspace has to be built from the repository
     *  root, whatever the service's own root directory says. */
    readonly buildContext?: () => Promise<BuildContext>;
    /**
     * Asked once the release's image is ready and before its containers start:
     * a sentence refuses the release (it fails with it), null lets it go on.
     * `refs` are the image's names - the release tag and, for a pulled image,
     * the reference it was pulled by. Optional: nothing asks by default.
     */
    readonly beforeServe?: (refs: readonly string[]) => Promise<string | null>;
    /**
     * The machine a source build runs on, when it is not the one that runs the
     * service. The image is built and kept there, then carried here (see `ship`).
     * Absent builds where it runs, as every deploy did before.
     */
    readonly builder?: {
        readonly ports: RuntimePorts;
        /** The build machine, as the log names it. */
        readonly name: string;
        /** The machine that runs the service, as the log names it. */
        readonly runsOn: string;
        /** Where the archive waits on its way between the two. */
        readonly stageDir: string;
    };
}

export interface ServiceRef {
    /** Container/service name (also the proxy-network DNS host). */
    readonly name: string;
    /** Compose project the service belongs to. */
    readonly project: string;
}

/** A network filesystem the target must mount before the deploy, so a bind volume
 *  under the mount root (`<mount_root>/<id>/...`) actually resolves onto the NAS.
 *  One mount per storage connection serves every volume/service that binds under it. */
export interface MountTarget {
    /** Storage connection id; also the subdir under the mount root it mounts at. */
    readonly id: string;
    readonly kind: "smb" | "nfs";
    /** `//host/share` for smb, `host:/export` for nfs. */
    readonly source: string;
    readonly options?: string;
    readonly username?: string;
    readonly password?: string;
}

export interface AppDeployPlan {
    readonly ref: ServiceRef;
    readonly build: BuildInput;
    /** NAS mounts to establish on the target before bringing the service up. */
    readonly mounts?: readonly MountTarget[];
    /** Runtime environment (already merged from EnvVars, secrets decrypted). */
    readonly env: Readonly<Record<string, string>>;
    readonly replicas: number;
    /** The networks this service joins in place of the proxy network alone, from
     *  `serviceNetworks`. Absent or empty means the proxy network, which is what
     *  every service joined before an environment could keep its own. */
    readonly networks?: readonly string[];
    /** External networks this service joins beyond the proxy network. The messaging
     *  hub uses it to join the dedicated web<->hub network; empty for a normal app.
     *  Each must already exist on the target (compose declares them external). */
    readonly extraNetworks?: readonly string[];
    /** Names the service answers to on one network only, keyed by network: on a
     *  network of the operator's own it was asked to join, the names their other
     *  services already call it by. Never on the shared proxy network. */
    readonly networkAliases?: Readonly<Record<string, readonly string[]>>;
    readonly domains: readonly TraefikDomain[];
    /** Resolved WAF rules to materialize into this service's edge labels (allowlist
     *  + denylist + require-login). Omitted when the service has no WAF rules. */
    readonly waf?: TraefikWaf;
    /** Host port to publish so the app is reachable directly over the host's IP
     *  (LAN/intranet), independent of any reverse proxy. `container` is the port
     *  the app listens on inside the container. */
    readonly expose?: {
        readonly host: number;
        readonly container: number;
        readonly protocol?: "tcp" | "udp";
        /** The one host address to publish on; absent means every interface. */
        readonly hostIp?: string;
    };
    /**
     * Keep the service off every interface of the host: its port is not published at
     * all, and the edge reaches it by name on the proxy network instead. `expose` still
     * says which port the app listens on inside the container - that is what the edge
     * dials - but nothing outside Docker can open it.
     */
    readonly private?: boolean;
    /**
     * Run on the host's own network: nothing published, no route, no network of
     * Polaris's and no names, and the registry's image as it is rather than a kept
     * release of it (the host daemon vouches for that image by what the registry
     * served, which a retag would lose). Only the Matter bridge ever gets this,
     * on a daemon that reports `hostNetwork`.
     */
    readonly hostNetwork?: boolean;
    /**
     * A second name the container answers to on the proxy network: the service's
     * own, carried by a release that runs beside the one it replaces. Whatever reaches
     * the service by that name - a tunnel connector, another service - goes on
     * reaching it while the container behind it changes. The edge does not: it dials
     * the serving release by its own name, switched once the new one serves.
     */
    readonly alias?: string;
    /** How many copies the release it replaces runs, when that is more than this
     *  one does: the route goes on naming that many of the alias's copies until
     *  the edge takes a new file, so this release answers to all of them (see
     *  `expandReplicas`). */
    readonly aliasCopies?: number;
    /** The port `http://<name>.polaris.internal` is sent on to, when the service
     *  does not listen on port 80 itself: a forwarder beside it answers there
     *  (see `private-names.ts`). Absent where the target cannot run one. */
    readonly forwardPort?: number;
    /** Rate limits, concurrency, security headers, redirects and rewrites, written into
     *  the edge labels beside the WAF so a remote server's own edge applies them. */
    readonly edge?: AppEdgeConfig;
    /** Further ports to publish beside the main one. A Java Minecraft server that
     *  Bedrock clients can also join answers on a second, UDP port - one service,
     *  two doors, so it cannot be modeled as the single exposed port. */
    readonly extraPorts?: readonly {
        readonly host: number;
        readonly container: number;
        readonly protocol?: "tcp" | "udp";
        /** The one host address to publish on; absent means every interface. */
        readonly hostIp?: string;
    }[];
    /** True when `expose.container` is a fallback guess (the user did not pin a
     *  port), so the runtime may refine it from the image's own exposed port. */
    readonly autoContainerPort?: boolean;
    /**
     * Count the release as up only once something in it accepts connections on
     * `expose.container` from outside the container. Set for a service the edge or a
     * tunnel sends traffic to: a container that is running but not yet listening -
     * or listening on localhost only - would be put in front of visitors and answer
     * nothing. Left off for a worker, which has no port to wait for.
     */
    readonly awaitPort?: boolean;
    /**
     * A path that has to answer before the edge is moved onto this release, asked
     * for as `host`. Only set for a release starting beside the one it replaces:
     * there, waiting costs nothing.
     */
    readonly awaitPath?: { readonly path: string; readonly host?: string };
    /** How long it may take to be ready, where the service says; 3 minutes otherwise. */
    readonly awaitMs?: number;
    /** A shell command run once before the release starts (see `pre-deploy.ts`). */
    readonly preDeploy?: string;
    /**
     * The compose project whose named volumes this release mounts, by their exact
     * names and declared external, instead of owning volumes of its own: a release
     * changing over beside the one it replaces, allowed to share the service's
     * volumes for those seconds (see `overlapVolumes` on the service).
     */
    readonly sharedVolumesFrom?: string;
    /** Named volumes / binds to attach: mountPath -> source. `nas` is a bind
     *  confined under the storage mount root (`<connectionId>/<subpath>`). */
    readonly volumes: readonly {
        readonly mountPath: string;
        readonly source: string;
        readonly kind: "volume" | "bind" | "nas";
    }[];
    /** Files the container finds at a path of their own, read-only. */
    readonly files?: readonly ServiceFile[];
    /** JSON healthcheck spec (or null for none). */
    readonly healthcheck?: HealthcheckSpec;
    /** The most CPU (cores) and memory (MB) the container may use. Absent is no
     *  limit. */
    readonly limits?: ResourceLimits;
    /** Keep the container's own filesystem read-only: it writes to its volumes and
     *  to these folders, kept in memory and emptied on every start. */
    readonly readOnly?: { readonly tmpfs: readonly string[] };
    /** Refuse a new release whose image runs as root. */
    readonly refuseRoot?: boolean;
    /** What happens when the container exits. Absent restarts it unless it was
     *  stopped on purpose. */
    readonly restart?: RestartPolicy;
    /** Arguments that replace the image's own command, handed over as they are
     *  rather than through a shell. Absent runs what the image says. */
    readonly command?: readonly string[];
    /** Replaces the image's own entrypoint, for a service that says which. */
    readonly entrypoint?: readonly string[];
}

/** Railway's restart policy: never start an exited container again, start it
 *  again only after it fails - at most `maxRetries` times - or always. */
export interface RestartPolicy {
    readonly policy: "never" | "on-failure" | "always";
    readonly maxRetries: number;
}

/** Resource ceilings for one container. */
export interface ResourceLimits {
    readonly cpus?: number;
    readonly memoryMb?: number;
    /** NVIDIA cards handed to the container: every one, or a count. Not a
     *  ceiling like the two above, but carried with them because it is the
     *  same part of the container's definition. */
    readonly gpus?: "all" | number;
}

export interface HealthcheckSpec {
    readonly test: readonly string[];
    readonly intervalSeconds?: number;
    readonly retries?: number;
    readonly startPeriodSeconds?: number;
}

export interface DbDeployPlan {
    readonly ref: ServiceRef;
    readonly image: string;
    readonly env: Readonly<Record<string, string>>;
    /** Entrypoint arguments, for an engine whose image takes its configuration
     *  there rather than from the environment. */
    readonly command?: readonly string[];
    readonly volumeName: string;
    readonly dataPath: string;
    readonly exposePort?: number;
    /** The networks the database joins in place of the proxy network, as for an
     *  application. Absent or empty means the proxy network. */
    readonly networks?: readonly string[];
    /** Its private names, keyed by the names network they go on (see
     *  `AppDeployPlan.networkAliases`). */
    readonly networkAliases?: Readonly<Record<string, readonly string[]>>;
    /** Further mounts beside the data volume. A PostgreSQL instance with
     *  point-in-time recovery mounts its archive folder here - a host folder
     *  confined under the volume root, which a recovered instance can mount too. */
    readonly extraVolumes?: readonly {
        readonly source: string;
        readonly target: string;
        readonly kind: "bind" | "volume";
    }[];
    /** The most CPU (cores) and memory (MB) the container may use. Absent is no
     *  limit. */
    readonly limits?: ResourceLimits;
    /** The port a published `exposePort` maps to, for an engine whose image the
     *  port cannot be told from (see `defaultDbPort`). */
    readonly containerPort?: number;
    /** A healthcheck for the single container, for the engines that ship one. */
    readonly healthcheck?: {
        readonly test: readonly string[];
        readonly intervalSeconds: number;
        readonly retries: number;
        readonly startPeriodSeconds: number;
    };
    /**
     * A Redis Cluster: one container per node in place of the single one, each
     * with its own command and data volume, on the same networks, and none
     * published on the host. The first node carries `ref.name`, so everything
     * that asks for the database's container finds one. `command` and
     * `volumeName` above are then unused.
     */
    readonly nodes?: readonly DbNodePlan[];
    /**
     * The containers of a database laid out over several - a replica set's
     * members, a sharded cluster's config servers, shards and router, a primary
     * and its read replicas - in place of the one container the fields above
     * describe. Each is its own service in the same project, on the same
     * networks, with the same limits; `ref.name` is one of them. Absent is the
     * one container.
     */
    readonly members?: readonly DbMemberPlan[];
    /**
     * Run the images already on the host rather than fetching them again: a
     * rolling upgrade's step, which must recreate only the member it moves.
     * Compose recreates every container whose tag now names another image, so a
     * fresh pull of the tag the other members run would restart all of them.
     */
    readonly keepImages?: boolean;
}

/** One node of a clustered database. */
export interface DbNodePlan {
    readonly name: string;
    readonly command: readonly string[];
    readonly volumeName: string;
}

/** One container of a database laid out over several. */
export interface DbMemberPlan {
    /** Container name, which is also what the others reach it by. */
    readonly name: string;
    readonly env: Readonly<Record<string, string>>;
    readonly command?: readonly string[];
    /** Its own data volume, mounted at the plan's `dataPath`; absent for a
     *  member that keeps nothing, like a sharded cluster's router. */
    readonly volumeName?: string;
    /** The image, where it is not the plan's: a member already moved to the
     *  next version by a rolling upgrade while the others still run the old. */
    readonly image?: string;
    /** Published on the host. */
    readonly exposePort?: number;
    /** Other names it answers to on the database's networks. */
    readonly aliases?: readonly string[];
}

export interface DeployResult {
    readonly ok: boolean;
    readonly imageTag?: string;
    readonly error?: string;
    /**
     * The container port read from the image, when it differed from the one the plan
     * guessed. Handed back so the caller can store it: a service kept off the host's
     * interfaces is dialed by the edge on exactly this port, and a guess left in the
     * route is a 502 with a healthy container behind it.
     */
    readonly detectedPort?: { readonly from: number; readonly to: number };
}

export interface RuntimeStatus {
    readonly state: string;
    readonly health?: string;
    readonly replicas?: { readonly running: number; readonly desired: number };
}

export interface RuntimeDriver {
    readonly engine: RuntimeEngine;
    ensureNetwork(name: string, ctx: RuntimeContext): Promise<void>;
    deployApplication(plan: AppDeployPlan, ctx: RuntimeContext): Promise<DeployResult>;
    deployDatabase(plan: DbDeployPlan, ctx: RuntimeContext): Promise<DeployResult>;
    stop(ref: ServiceRef, ctx: RuntimeContext): Promise<void>;
    remove(ref: ServiceRef, ctx: RuntimeContext): Promise<void>;
    scale(ref: ServiceRef, replicas: number, ctx: RuntimeContext): Promise<void>;
    rollback(ref: ServiceRef, toImageTag: string, ctx: RuntimeContext): Promise<void>;
    status(ref: ServiceRef, ctx: RuntimeContext): Promise<RuntimeStatus>;
}
