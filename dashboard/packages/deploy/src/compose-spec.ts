/**
 * The structured deploy spec sent to polaris-hostd (which validates and renders
 * it into a compose file itself), and the equivalent compose YAML rendered here
 * for the remote SSH path. Both come from one `AppDeployPlan`, so a local and a
 * remote deploy describe the same service. The spec shape must match the daemon's
 * `DeploySpec` (serde, deny_unknown_fields) field-for-field.
 */

import { composeFiles, serviceFilesDir, type ComposeSpecFile } from "./service-files.js";
import { isIP } from "node:net";
import { traefikLabels } from "./traefik.js";
import type {
    AppDeployPlan,
    DbDeployPlan,
    DbMemberPlan,
    ResourceLimits,
    RestartPolicy
} from "./runtime/driver.js";

export interface ComposeSpecPort {
    readonly host: number;
    readonly container: number;
    /** Transport to publish. Defaults to TCP; a Bedrock game server is the case
     *  that is UDP, and publishing it as TCP means nothing can reach it. */
    readonly protocol?: "tcp" | "udp";
    /** The one host address to bind. Absent means every interface. A DNS server
     *  binds the LAN address only, so it does not collide with the machine's own
     *  resolver listening on a loopback address of port 53. */
    readonly hostIp?: string;
}

/**
 * The host-address part of a published port: empty for every interface, the
 * address and a colon otherwise, an IPv6 one bracketed so compose does not read
 * its colons as the separators between host and container ports. Anything that is
 * not an address binds every interface rather than reaching the file.
 */
export function publishedBind(hostIp: string | undefined): string {
    if (!hostIp) return "";
    if (isIP(hostIp) === 4) return `${hostIp}:`;
    if (isIP(hostIp) === 6) return `[${hostIp}]:`;
    return "";
}

export interface ComposeSpecVolume {
    readonly source: string;
    readonly target: string;
    // volume: named docker volume. bind: path confined under the volume root.
    // nas: path confined under the mount root (`<connectionId>/<subpath>`), where
    // storage connections are mounted. Never an arbitrary host path.
    readonly kind: "volume" | "bind" | "nas";
}

export interface ComposeSpecHealth {
    readonly test: string[];
    readonly interval?: number;
    readonly retries?: number;
    readonly startPeriod?: number;
}

/**
 * What compose is allowed to do about the image at `up` time.
 *
 * Compose's own default is "missing": a tag already on the host is reused, so a
 * mutable tag (`:latest`, `:stable`, a branch tag) that moved in the registry is
 * never noticed and the deploy silently reruns the old build. Every image that
 * comes from a registry is therefore pinned to "always".
 *
 * "never" is the other half of that: an image built on this host exists nowhere
 * else, so compose must not try to fetch it - with "always" the deploy would fail
 * on a tag no registry has.
 *
 * "missing" is for a database's rolling upgrade (`DbDeployPlan.keepImages`).
 */
export type ComposePullPolicy = "always" | "never" | "missing";

/**
 * The name a container calls the machine it is running on.
 *
 * Docker answers `host-gateway` with the host's address on the container's own
 * network, and without this entry the name resolves to nothing at all. Polaris'
 * own services are given it by the stack's compose file; anything Polaris
 * deploys was not, and the first thing that needed it failed in a way nobody
 * could see - the vision worker's ffmpeg exited immediately, on a loop, because
 * the relay it was told to read is published on the host. Its stderr was
 * discarded, so what the operator saw was a camera that noticed nothing, ever.
 *
 * Given to everything Polaris starts rather than to the one app that needed it:
 * a container talking to something the host publishes is the ordinary case here,
 * and an entry nothing looks up costs nothing.
 */
export const HOST_GATEWAY = "host.docker.internal:host-gateway";

export interface ComposeSpecService {
    readonly name: string;
    readonly image: string;
    readonly pullPolicy?: ComposePullPolicy;
    readonly env: Record<string, string>;
    readonly ports: ComposeSpecPort[];
    readonly volumes: ComposeSpecVolume[];
    readonly labels: Record<string, string>;
    readonly command?: string[];
    /** Replaces the image's own entrypoint - a maintenance container running a
     *  script beside the program its image is built around. */
    readonly entrypoint?: string[];
    readonly networks: string[];
    /** Other names the container answers to on every network it joins (see
     *  `AppDeployPlan.alias`). */
    readonly aliases?: string[];
    /** Further names it answers to on one network only, keyed by that network: the
     *  names an operator's own services call it by on a network of theirs. */
    readonly networkAliases?: Readonly<Record<string, readonly string[]>>;
    /** Names this container can reach that DNS cannot answer, as `name:address`.
     *  One of them is always here - see `HOST_GATEWAY`. */
    readonly extraHosts?: string[];
    readonly dependsOn?: string[];
    readonly restart?: string;
    /** Swarm only: how many times a task that exits is started again - 0 never,
     *  absent without limit. Plain compose carries the same in `restart`. */
    readonly restartMaxAttempts?: number;
    readonly healthcheck?: ComposeSpecHealth;
    /** `service:<name>` to share another service's network namespace - the port-80
     *  forwarder (see `private-names.ts`), which then has no networks, ports or
     *  names of its own. */
    readonly networkMode?: string;
    /** Replica count for swarm deploys; ignored by plain compose. */
    readonly replicas?: number;
    /**
     * Swarm only: replace a running service start-first - the new task comes up,
     * passes its healthcheck, and only then does the old one stop - and roll back
     * by itself when the new one fails within the monitor window. Never set for a
     * service with a volume, where two tasks at once would share its files.
     */
    readonly rollingUpdate?: boolean;
    /** The most CPU, in cores, and memory, in MB, the container may use. Absent is
     *  no limit. */
    readonly cpus?: number;
    readonly memoryMb?: number;
    /** A CI job runner cut off from the private network. Read by the host daemon
     *  only, which adds the sidecar that does it (`crates/polaris-hostd`). */
    readonly fenced?: boolean;
    /** Scheduling weights of a container that yields to the rest of the machine.
     *  Read by the host daemon only. */
    readonly cpuShares?: number;
    readonly blkioWeight?: number;
    readonly oomScoreAdj?: number;
    /** Private addresses a fenced service may still reach. */
    readonly fenceAllow?: string[];
    /** NVIDIA cards handed to the container, every one or a count. Absent is
     *  none. */
    readonly gpus?: GpuCount;
    /** AMD and Intel cards handed to the container, as the host's device nodes
     *  (`/dev/dri`, a render node under it, `/dev/kfd` for ROCm). Nothing else
     *  is accepted - see `validDevicePath`. Absent is none. */
    readonly devices?: readonly string[];
    /** Supplementary groups, by number, that own those nodes on the host: what
     *  a process that is not root inside needs to open them. Only beside
     *  `devices`. */
    readonly groupAdd?: readonly number[];
    /** Files written on the machine and mounted read-only (see
     *  `service-files.ts`). */
    readonly files?: readonly ComposeSpecFile[];
    /** Whether the container's own filesystem is read-only. */
    readonly readOnly?: boolean;
    /** Folders kept in memory and emptied on every start, which it may still write
     *  to. */
    readonly tmpfs?: readonly string[];
}

/** How many NVIDIA cards a container asks for. */
export type GpuCount = "all" | number;

/** The most device nodes, and groups, one container may be given - the host
 *  daemon's own ceilings (`crates/polaris-hostd/src/deploy.rs`). */
export const MAX_DEVICES = 16;
export const MAX_GROUPS = 8;

/**
 * Whether `path` is a device node a container may be handed: `/dev/dri` whole,
 * one of its render nodes (`renderD128`-`renderD255`: compute, nothing that
 * drives a display), or `/dev/kfd`, ROCm's compute node. Exact shapes only, so
 * no `..` and no other node under `/dev` - a disk, the host's memory - gets
 * through. The host daemon holds the same list (`valid_device`). Pure.
 */
export function validDevicePath(path: string): boolean {
    if (path === "/dev/dri" || path === "/dev/kfd") return true;
    const render = /^\/dev\/dri\/renderD(\d{3})$/.exec(path);
    if (!render) return false;
    const number = Number(render[1]);
    return number >= 128 && number <= 255;
}

/**
 * A service's `devices:` and `group_add:` lines, or none. Throws, naming the
 * service, on a node outside the list, a repeated one, a group without a
 * device or a group that is not 1-65535 - what the host daemon refuses too,
 * so a server reached over SSH is held to the same list. Pure.
 */
export function deviceLines(service: Pick<ComposeSpecService, "name" | "devices" | "groupAdd">): string[] {
    const devices = service.devices ?? [];
    const groups = service.groupAdd ?? [];
    if (devices.length > MAX_DEVICES) throw new Error(`too many devices for ${service.name}`);
    if (new Set(devices).size !== devices.length) throw new Error(`duplicate device for ${service.name}`);
    for (const device of devices) {
        if (!validDevicePath(device)) {
            throw new Error(`device for ${service.name} must be /dev/dri, a render node under it, or /dev/kfd`);
        }
    }
    if (groups.length > 0 && devices.length === 0) throw new Error(`groups for ${service.name} are only given beside a device`);
    if (groups.length > MAX_GROUPS) throw new Error(`too many groups for ${service.name}`);
    for (const group of groups) {
        if (!Number.isInteger(group) || group < 1 || group > 65_535) {
            throw new Error(`group for ${service.name} must be between 1 and 65535`);
        }
    }
    const lines: string[] = [];
    if (devices.length > 0) {
        lines.push("    devices:");
        // The node keeps its own path inside, where the Vulkan and ROCm loaders look.
        for (const device of devices) lines.push(`      - ${yamlQuote(`${device}:${device}`)}`);
    }
    if (groups.length > 0) {
        lines.push("    group_add:");
        for (const group of groups) lines.push(`      - "${group}"`);
    }
    return lines;
}

export interface ComposeSpec {
    readonly project: string;
    readonly services: ComposeSpecService[];
    readonly volumes: string[];
    readonly networks: string[];
    /** Volumes that already exist, by their exact names, mounted but never owned:
     *  a maintenance container reaching a stopped service's data. */
    readonly externalVolumes?: string[];
}

/**
 * A value as compose must be given it: every `$` doubled.
 *
 * Compose interpolates `$NAME` and `${NAME}` in everything it reads - environment,
 * labels, the command, a healthcheck - and a `$` it cannot resolve becomes nothing. So
 * a password with a dollar in it arrived in the container without the dollar and the
 * word after it, and a redirect replacement written `${1}` would have been swallowed
 * whole. `$$` is compose's own escape and reaches the container as one `$`.
 */
export function composeValue(value: string): string {
    return value.replace(/\$/g, "$$$$");
}

/** Every value in a map, escaped for compose. */
function composeValues(values: Readonly<Record<string, string>>): Record<string, string> {
    return Object.fromEntries(
        Object.entries(values).map(([key, value]) => [key, composeValue(value)])
    );
}

/**
 * A spec as it is handed to compose, with every interpolated value escaped.
 *
 * Applied at the one boundary every spec crosses on its way to a compose file - the
 * ports' `composeUp` and `stackUp`, local daemon and remote renderer alike - rather than
 * by each thing that builds a spec: an application, a tunnel connector, an agent
 * session and a runner all build their own, and escaping in some of them is the bug
 * this exists to end. Everything else about the spec is names and numbers compose does
 * not interpolate.
 *
 * And refused, naming the service, when a command, an entrypoint or a healthcheck
 * holds a control character. The host daemon rejects any such argument outright, and
 * the remote renderer's YAML folds a line break inside a quoted value into a space,
 * so a script written over several lines ran on neither - it failed on one in the
 * daemon's words and silently became a different script on the other.
 */
export function forCompose(spec: ComposeSpec): ComposeSpec {
    for (const service of spec.services) {
        const args = [
            ...(service.command ?? []),
            ...(service.entrypoint ?? []),
            ...(service.healthcheck?.test ?? [])
        ];
        if (args.some((arg) => /[\x00-\x1f\x7f]/.test(arg))) {
            throw new Error(
                `${service.name}'s command holds a line break or another control character, which a container cannot be started with.`
            );
        }
    }
    return {
        ...spec,
        services: spec.services.map((service) => ({
            ...service,
            env: composeValues(service.env),
            labels: composeValues(service.labels),
            command: service.command?.map(composeValue),
            entrypoint: service.entrypoint?.map(composeValue),
            healthcheck: service.healthcheck
                ? { ...service.healthcheck, test: service.healthcheck.test.map(composeValue) }
                : undefined
        }))
    };
}

/**
 * The per-network names a plan asks for, kept to the networks the service really
 * joins - a name for a network it is not on would be refused by the daemon - and
 * left out entirely when there are none, so a spec for every other service is the
 * same bytes it always was.
 */
function networkAliasesFor(
    asked: AppDeployPlan["networkAliases"],
    networks: readonly string[]
): Pick<ComposeSpecService, "networkAliases"> {
    if (!asked) return {};
    const kept = Object.fromEntries(
        Object.entries(asked).filter(([net, names]) => networks.includes(net) && names.length > 0)
    );
    return Object.keys(kept).length > 0 ? { networkAliases: kept } : {};
}

/**
 * The spec for a service that runs on the host's own network (see
 * `AppDeployPlan.hostNetwork`): the shape the host daemon accepts for it and no
 * other - named volumes only, nothing published, no network, name or host entry.
 * The image is always asked of the registry again.
 */
function hostNetworkComposeSpec(plan: AppDeployPlan, imageTag: string): ComposeSpec {
    const shared = plan.sharedVolumesFrom;
    const volumeName = (source: string) => (shared ? `${shared}_${source}` : source);
    const namedVolumes = plan.volumes
        .filter((volume) => volume.kind === "volume")
        .map((volume) => volume.source);
    return {
        project: plan.ref.project,
        services: [
            {
                name: plan.ref.name,
                image: imageTag,
                pullPolicy: "always",
                env: { ...plan.env },
                ports: [],
                volumes: plan.volumes
                    .filter((volume) => volume.kind === "volume")
                    .map((volume) => ({
                        source: volumeName(volume.source),
                        target: volume.mountPath,
                        kind: volume.kind
                    })),
                labels: {},
                networks: [],
                networkMode: "host",
                restart: composeRestart(plan.restart),
                // No card: the daemon refuses one beside the host's network.
                ...limitFields({ cpus: plan.limits?.cpus, memoryMb: plan.limits?.memoryMb }),
                healthcheck: plan.healthcheck
                    ? {
                          test: [...plan.healthcheck.test],
                          interval: plan.healthcheck.intervalSeconds,
                          retries: plan.healthcheck.retries,
                          startPeriod: plan.healthcheck.startPeriodSeconds
                      }
                    : undefined
            }
        ],
        volumes: shared ? [] : namedVolumes,
        ...(shared && namedVolumes.length > 0
            ? { externalVolumes: namedVolumes.map(volumeName) }
            : {}),
        networks: []
    };
}

/** The fields that close a container's own filesystem. A folder that is already a
 *  volume, or a file of the service's own, is left to that. */
function readOnlyFields(plan: AppDeployPlan): Pick<ComposeSpecService, "readOnly" | "tmpfs"> {
    if (!plan.readOnly) return {};
    const taken = new Set([
        ...plan.volumes.map((volume) => volume.mountPath.replace(/\/+$/, "")),
        ...(plan.files ?? []).map((file) => file.path)
    ]);
    return {
        readOnly: true,
        tmpfs: [...new Set(plan.readOnly.tmpfs)].filter((path) => !taken.has(path))
    };
}

/** Build the structured spec for an application deployment. */
export function appComposeSpec(
    plan: AppDeployPlan,
    imageTag: string,
    network: string
): ComposeSpec {
    if (plan.hostNetwork) return hostNetworkComposeSpec(plan, imageTag);
    const joined = joinedNetworks(plan.networks, network);
    const labels = traefikLabels({
        serviceName: plan.ref.name,
        // The network the edge finds the container on: the proxy network whenever
        // the service is on it, else the private one the edge was attached to.
        network: joined[0] ?? network,
        domains: plan.domains,
        waf: plan.waf,
        edge: plan.edge,
        replicas: plan.replicas
    });
    // A release changing over beside the one it replaces mounts the named volumes
    // the service has always had - created by its own project, so named after it -
    // by their exact names, declared external: its own project would otherwise be
    // handed a fresh, empty volume of the same name. Binds and shares are paths on
    // the machine and are the same files from any project.
    const shared = plan.sharedVolumesFrom;
    const volumeName = (source: string) => (shared ? `${shared}_${source}` : source);
    const namedVolumes = plan.volumes
        .filter((volume) => volume.kind === "volume")
        .map((volume) => volume.source);
    // The planned networks plus any extra networks the plan requests (deduped, in
    // order, so the proxy network stays first where the service is on it). Both the
    // daemon and the remote YAML renderer emit every top-level network as external,
    // so each must already exist on the target: the shared ones are made when the
    // target is set up, the private ones just before compose runs.
    const networks = [...new Set([...joined, ...(plan.extraNetworks ?? [])].filter(Boolean))];
    return {
        project: plan.ref.project,
        services: [
            {
                name: plan.ref.name,
                image: imageTag,
                // Only the registry's own reference is worth asking the registry
                // for. A release kept under `polaris-release/...` - every image
                // deploy pins one, and a rollback runs one - exists on this
                // machine alone, so asking for it again fails the deploy.
                pullPolicy:
                    plan.build.method === "image" && imageTag === plan.build.imageRef
                        ? "always"
                        : "never",
                env: { ...plan.env },
                // Publish a host port so the app is reachable over the host's IP
                // (LAN/intranet) with no reverse proxy - bound on all interfaces,
                // so it is only internet-facing if the operator forwards the port.
                // A private service publishes nothing: the edge reaches it by name.
                ports: [
                    ...(plan.expose && !plan.private
                        ? [
                              {
                                  host: plan.expose.host,
                                  container: plan.expose.container,
                                  ...(plan.expose.protocol
                                      ? { protocol: plan.expose.protocol }
                                      : {}),
                                  ...(plan.expose.hostIp ? { hostIp: plan.expose.hostIp } : {})
                              }
                          ]
                        : []),
                    ...(plan.extraPorts ?? []).map((port) => ({
                        host: port.host,
                        container: port.container,
                        ...(port.protocol ? { protocol: port.protocol } : {}),
                        ...(port.hostIp ? { hostIp: port.hostIp } : {})
                    }))
                ],
                volumes: plan.volumes.map((volume) => ({
                    source: volume.kind === "volume" ? volumeName(volume.source) : volume.source,
                    target: volume.mountPath,
                    kind: volume.kind
                })),
                ...(plan.files && plan.files.length > 0 ? { files: composeFiles(plan.files) } : {}),
                ...readOnlyFields(plan),
                labels,
                ...(plan.entrypoint && plan.entrypoint.length > 0
                    ? { entrypoint: [...plan.entrypoint] }
                    : {}),
                ...(plan.command && plan.command.length > 0 ? { command: [...plan.command] } : {}),
                networks,
                ...(plan.alias && plan.alias !== plan.ref.name ? { aliases: [plan.alias] } : {}),
                ...networkAliasesFor(plan.networkAliases, networks),
                extraHosts: [HOST_GATEWAY],
                restart: composeRestart(plan.restart),
                replicas: plan.replicas > 1 ? plan.replicas : undefined,
                ...limitFields(plan.limits),
                healthcheck: plan.healthcheck
                    ? {
                          test: [...plan.healthcheck.test],
                          interval: plan.healthcheck.intervalSeconds,
                          retries: plan.healthcheck.retries,
                          startPeriod: plan.healthcheck.startPeriodSeconds
                      }
                    : undefined
            }
        ],
        volumes: shared ? [] : namedVolumes,
        ...(shared && namedVolumes.length > 0
            ? { externalVolumes: namedVolumes.map(volumeName) }
            : {}),
        networks
    };
}

/**
 * The same spec with the pull policy dropped, for a swarm stack.
 *
 * `docker stack deploy` has no use for it - it resolves every tag to a digest on
 * the manager at deploy time, so a moved tag is picked up regardless - and warns
 * ("Ignoring unsupported options: pull_policy") on every deploy, which reads like
 * something went wrong in a log an operator is watching for exactly that.
 *
 * And with the replacement made start-first wherever it is safe: a stateless
 * service is updated with no gap and rolled back by the engine if the new version
 * does not come up. A service with a volume keeps swarm's stop-first default,
 * because two tasks writing one volume is how data gets corrupted.
 */
/**
 * The compose `restart` value for a service's restart policy: `no`, `on-failure:N`
 * or `unless-stopped`. No policy is `unless-stopped`, which is what every service
 * ran with before the setting existed.
 */
export function composeRestart(restart: RestartPolicy | undefined): string {
    if (!restart) return "unless-stopped";
    if (restart.policy === "never") return "no";
    if (restart.policy === "on-failure") return `on-failure:${restart.maxRetries}`;
    return "unless-stopped";
}

/**
 * The same spec as this machine's daemon takes it. A daemon that reports
 * `countedRestart` takes `on-failure:N` as it is; an older one accepts the plain
 * restart policy names only, so there `on-failure:N` goes over as `on-failure`:
 * it still stops a service that exits cleanly, and retries one that fails
 * without a count until the daemon updates.
 */
export function forDaemon(spec: ComposeSpec, options: { readonly countedRestart?: boolean } = {}): ComposeSpec {
    if (options.countedRestart) return spec;
    return {
        ...spec,
        services: spec.services.map((service) =>
            service.restart?.startsWith("on-failure:")
                ? { ...service, restart: "on-failure" }
                : service
        )
    };
}

/** Swarm's `max_attempts` for a compose restart value: 0 for `no`, N for
 *  `on-failure:N`, and nothing - no limit - for the rest. */
function swarmRestartAttempts(restart: string | undefined): number | undefined {
    if (restart === "no") return 0;
    const counted = /^on-failure:(\d+)$/.exec(restart ?? "");
    return counted ? Number(counted[1]) : undefined;
}

export function forSwarm(spec: ComposeSpec): ComposeSpec {
    return {
        ...spec,
        services: spec.services.map(({ pullPolicy: _dropped, ...service }) => {
            const attempts = swarmRestartAttempts(service.restart);
            const counted = attempts === undefined ? service : { ...service, restartMaxAttempts: attempts };
            return service.volumes.length === 0 ? { ...counted, rollingUpdate: true } : counted;
        })
    };
}

/**
 * How much of its output a container may keep on the server's disk: 100 MB, the
 * oldest going first. Without a limit one service that repeats an error fills the
 * disk, and everything else on the server stops with it. The driver is named
 * because its options are refused under another one. The host daemon renders the
 * same lines (`crates/polaris-hostd/src/deploy.rs`).
 */
export const LOGGING_LINES: readonly string[] = [
    "    logging:",
    '      driver: "json-file"',
    "      options:",
    '        max-size: "20m"',
    '        max-file: "5"'
];

/** Longest container name DNS (and docker) will take. */
const MAX_NAME = 63;

/**
 * The names a service's copies run under: its own first, then `-r2`, `-r3`... each
 * cut to fit a DNS label. The first keeps the service's own name, so the terminal,
 * the logs and the status - which all ask for that name - keep answering.
 */
export function replicaNames(name: string, count: number): string[] {
    return numberedNames(name, count, "r");
}

/**
 * The names a clustered database's nodes run under, and their volumes: the
 * database's own first, then `-n2`, `-n3`... cut to fit. Node, not replica: which
 * node is a master is the cluster's to decide, and changes when one fails over.
 */
export function clusterNodeNames(name: string, count: number): string[] {
    return numberedNames(name, count, "n");
}

/** `name`, then `name-<tag>2`, `name-<tag>3`... each cut to fit a DNS label. */
function numberedNames(name: string, count: number, tag: string): string[] {
    return Array.from({ length: Math.max(1, count) }, (_, index) => {
        if (index === 0) return name;
        const suffix = `-${tag}${index + 1}`;
        return `${name.slice(0, MAX_NAME - suffix.length)}${suffix}`;
    });
}

/**
 * The spec plain compose runs for a replicated service: one service per copy.
 *
 * Compose cannot scale a service that has a container name, and every service
 * Polaris runs has one - it is what everything reaching into the container asks
 * for. So each copy is a service of its own: the first unchanged, the others under
 * `replicaNames`, publishing nothing on the host (the port is the first one's) and
 * answering to the service's own name as well, so anything that reaches the service
 * by name is spread over all of them. They carry the same labels, which the edge
 * merges into one service it balances over. Swarm scales natively and never comes
 * through here.
 *
 * A release that stands beside the one it replaces runs under names of its own and
 * answers to the service's names by alias. Each of its copies also answers to the
 * matching copy name of every alias - its second copy to the service's own second
 * copy name - so whatever reaches the service's copies by those names (another
 * service, an edge that still holds an older file) finds the new copies beside the
 * old ones and only the new ones once the old are gone. The edge itself dials the
 * serving release's own copy names, switched when the release is promoted.
 *
 * When it runs fewer copies than the route still dials (`dialled`: the release it
 * replaces ran more), the copy names past its own count are answered as well, by
 * its copies in turn. The edge drops those names only once it takes the file that
 * names fewer, which an edge frozen on its last good one never does, so the old
 * copy behind such a name can go without its share of the requests going to a
 * name nothing answers.
 */
export function expandReplicas(spec: ComposeSpec, dialled = 1): ComposeSpec {
    return {
        ...spec,
        services: spec.services.flatMap(({ replicas, ...service }) => {
            const count = replicas && replicas > 1 ? replicas : 1;
            const shared = service.aliases ?? [];
            const numbered = shared.map((alias) => replicaNames(alias, Math.max(count, dialled)));
            const answered = (index: number) =>
                numbered.flatMap((names) =>
                    names.filter((_, at) => at > 0 && at % count === index)
                );
            return replicaNames(service.name, count).map((name, index) => {
                const extra = answered(index);
                if (index === 0) {
                    return extra.length > 0
                        ? { ...service, aliases: [...new Set([...shared, ...extra])] }
                        : service;
                }
                return {
                    ...service,
                    name,
                    ports: [],
                    aliases: [...new Set([...shared, service.name, ...extra])]
                };
            });
        })
    };
}

/** A CPU limit as compose writes it: a quoted decimal, never an exponent. */
function cpusValue(cpus: number): string {
    return String(Math.round(cpus * 100) / 100);
}

/**
 * The device reservation that hands a container NVIDIA cards, under
 * `deploy.resources`. Compose turns it into a device request for the `nvidia`
 * driver on plain compose; a swarm stack has no device requests, so the setting
 * is refused there (`lib/deploy/gpu-service.ts`). The host daemon renders the same
 * lines (`crates/polaris-hostd/src/deploy.rs`).
 */
export function gpuReservationLines(gpus: GpuCount): string[] {
    return [
        "        reservations:",
        "          devices:",
        "            - driver: nvidia",
        `              count: ${gpus === "all" ? "all" : Math.max(1, Math.floor(gpus))}`,
        '              capabilities: ["gpu"]'
    ];
}

/**
 * A service's `deploy:` block, or none when it needs nothing there: swarm's
 * replicas and start-first update, and the resource limits - which plain compose
 * reads from the same place, so one block serves both engines.
 */
export function deployBlockLines(
    service: Pick<
        ComposeSpecService,
        "replicas" | "rollingUpdate" | "cpus" | "memoryMb" | "gpus" | "restartMaxAttempts"
    >
): string[] {
    const replicated = service.replicas !== undefined && service.replicas > 1;
    const limited = service.cpus !== undefined || service.memoryMb !== undefined;
    // Swarm reads the restart policy from here and ignores `restart:`; plain
    // compose ignores this one, so writing it is harmless there.
    const counted = service.restartMaxAttempts !== undefined;
    if (!replicated && !service.rollingUpdate && !limited && service.gpus === undefined && !counted)
        return [];
    const lines = ["    deploy:"];
    if (replicated || service.rollingUpdate) {
        lines.push(
            "      mode: replicated",
            `      replicas: ${replicated ? service.replicas : 1}`
        );
    }
    if (limited) {
        lines.push("      resources:", "        limits:");
        if (service.cpus !== undefined) lines.push(`          cpus: "${cpusValue(service.cpus)}"`);
        if (service.memoryMb !== undefined) lines.push(`          memory: ${service.memoryMb}M`);
    }
    if (service.gpus !== undefined) {
        if (!limited) lines.push("      resources:");
        lines.push(...gpuReservationLines(service.gpus));
    }
    if (service.rollingUpdate) {
        lines.push(
            "      update_config:",
            "        order: start-first",
            "        failure_action: rollback",
            "        monitor: 30s",
            "      rollback_config:",
            "        order: start-first"
        );
    }
    if (counted) {
        lines.push(
            "      restart_policy:",
            service.restartMaxAttempts === 0
                ? "        condition: none"
                : "        condition: on-failure",
            ...((service.restartMaxAttempts ?? 0) > 0
                ? [`        max_attempts: ${service.restartMaxAttempts}`]
                : [])
        );
    }
    return lines;
}

/**
 * A service's `networks:` block: a plain list, or - when it carries aliases - the
 * mapping form, with the aliases on every network it joins. Every one, because
 * whoever reaches the service by name may be on any of them: the edge on the proxy
 * network, the services beside it on their environment's own. The daemon renders
 * the same.
 */
export function serviceNetworkLines(
    service: Pick<ComposeSpecService, "networks" | "aliases" | "networkAliases">
): string[] {
    if (service.networks.length === 0) return [];
    const aliases = service.aliases ?? [];
    const own = service.networkAliases ?? {};
    if (aliases.length === 0 && Object.keys(own).length === 0) {
        return ["    networks:", ...service.networks.map((net) => `      - ${net}`)];
    }
    return [
        "    networks:",
        ...service.networks.flatMap((net) => {
            const names = [...aliases, ...(own[net] ?? [])];
            if (names.length === 0) return [`      ${net}: {}`];
            return [
                `      ${net}:`,
                "        aliases:",
                ...names.map((alias) => `          - ${yamlQuote(alias)}`)
            ];
        })
    ];
}

/** Build the structured spec for a managed-database deployment. */
export function dbComposeSpec(plan: DbDeployPlan, network: string): ComposeSpec {
    const ports: ComposeSpecPort[] =
        plan.exposePort !== undefined
            ? [
                  {
                      host: plan.exposePort,
                      container: plan.containerPort ?? defaultDbPort(plan.image)
                  }
              ]
            : [];
    const networks = joinedNetworks(plan.networks, network);
    // Its private names go on the container that carries the database's own name.
    const named = <T extends ComposeSpecService>(service: T): T =>
        service.name === plan.ref.name
            ? { ...service, ...networkAliasesFor(plan.networkAliases, networks) }
            : service;
    // A cluster is one project of equal nodes, reaching each other by name on
    // the networks they share. Nothing is published: a client is redirected
    // between nodes by name, which only the network can resolve.
    if (plan.nodes && plan.nodes.length > 0) {
        return {
            project: plan.ref.project,
            services: plan.nodes.map((node) =>
                named({
                    name: node.name,
                    image: plan.image,
                    pullPolicy: dbPullPolicy(plan),
                    env: { ...plan.env },
                    command: [...node.command],
                    ports: [],
                    volumes: [
                        { source: node.volumeName, target: plan.dataPath, kind: "volume" as const }
                    ],
                    labels: {},
                    networks,
                    extraHosts: [HOST_GATEWAY],
                    restart: "unless-stopped",
                    ...limitFields(plan.limits)
                })
            ),
            volumes: plan.nodes.map((node) => node.volumeName),
            networks
        };
    }
    if (plan.members && plan.members.length > 0) {
        const spec = dbMembersSpec(plan, plan.members, networks);
        return { ...spec, services: spec.services.map(named) };
    }
    return {
        project: plan.ref.project,
        services: [
            {
                ...networkAliasesFor(plan.networkAliases, networks),
                name: plan.ref.name,
                image: plan.image,
                pullPolicy: dbPullPolicy(plan),
                env: { ...plan.env },
                command: plan.command ? [...plan.command] : undefined,
                ports,
                volumes: [
                    { source: plan.volumeName, target: plan.dataPath, kind: "volume" },
                    ...(plan.extraVolumes ?? []).map((volume) => ({ ...volume }))
                ],
                labels: {},
                networks,
                extraHosts: [HOST_GATEWAY],
                restart: "unless-stopped",
                ...limitFields(plan.limits),
                ...(plan.healthcheck
                    ? {
                          healthcheck: {
                              test: [...plan.healthcheck.test],
                              interval: plan.healthcheck.intervalSeconds,
                              retries: plan.healthcheck.retries,
                              startPeriod: plan.healthcheck.startPeriodSeconds
                          }
                      }
                    : {})
            }
        ],
        volumes: [
            plan.volumeName,
            ...(plan.extraVolumes ?? [])
                .filter((volume) => volume.kind === "volume")
                .map((volume) => volume.source)
        ],
        networks
    };
}

/**
 * The spec for a database laid out over several containers: one service per
 * member, all in the database's one project - so it is started, stopped and
 * removed as one database - on the same networks, where each reaches the others
 * by its container name. Every member with data has a volume of its own.
 *
 * No `depends_on`: the members of a replica set start in any order and are
 * joined once all of them answer, which is Polaris' step after the deploy, not
 * compose's. The point-in-time archive mounts of `extraVolumes` are a
 * PostgreSQL single instance's and are not carried here.
 */
function dbMembersSpec(
    plan: DbDeployPlan,
    members: readonly DbMemberPlan[],
    networks: string[]
): ComposeSpec {
    const names = new Set(members.map((member) => member.name));
    if (names.size !== members.length)
        throw new Error("Two members of one database cannot share a name");
    if (!names.has(plan.ref.name))
        throw new Error("A database's own name must be one of its members");
    return {
        project: plan.ref.project,
        services: members.map((member) => {
            const image = member.image ?? plan.image;
            return {
                name: member.name,
                image,
                pullPolicy: dbPullPolicy(plan),
                env: { ...member.env },
                command: member.command ? [...member.command] : undefined,
                ports:
                    member.exposePort !== undefined
                        ? [{ host: member.exposePort, container: defaultDbPort(image) }]
                        : [],
                volumes: member.volumeName
                    ? [{ source: member.volumeName, target: plan.dataPath, kind: "volume" }]
                    : [],
                labels: {},
                networks,
                ...(member.aliases && member.aliases.length > 0
                    ? { aliases: [...member.aliases] }
                    : {}),
                extraHosts: [HOST_GATEWAY],
                restart: "unless-stopped",
                ...limitFields(plan.limits)
            };
        }),
        volumes: members.flatMap((member) => (member.volumeName ? [member.volumeName] : [])),
        networks
    };
}

/** Every image a database plan runs, once each: a rolling upgrade has members
 *  on two at a time, and each has to be on the host before compose starts. */
export function dbPlanImages(plan: DbDeployPlan): string[] {
    return [
        ...new Set(
            [
                plan.image,
                ...(plan.members ?? []).map((member) => member.image ?? plan.image)
            ].filter(Boolean)
        )
    ];
}

function dbPullPolicy(plan: DbDeployPlan): ComposePullPolicy {
    return plan.keepImages ? "missing" : "always";
}

/** A plan's limits as spec fields, leaving out the ones it does not set. */
function limitFields(
    limits: ResourceLimits | undefined
): Pick<ComposeSpecService, "cpus" | "memoryMb" | "gpus"> {
    return {
        ...(limits?.cpus !== undefined ? { cpus: limits.cpus } : {}),
        ...(limits?.memoryMb !== undefined ? { memoryMb: limits.memoryMb } : {}),
        ...(limits?.gpus !== undefined ? { gpus: limits.gpus } : {})
    };
}

/** The networks a plan names, or the proxy network when it names none. */
function joinedNetworks(planned: readonly string[] | undefined, proxy: string): string[] {
    const named = [...new Set((planned ?? []).filter(Boolean))];
    return named.length > 0 ? named : [proxy];
}

/** The in-container port a database engine listens on, inferred from its image. */
export function defaultDbPort(image: string): number {
    if (image.includes("postgres")) return 5432;
    if (image.includes("mysql") || image.includes("mariadb")) return 3306;
    if (image.includes("mongo")) return 27017;
    if (image.includes("redis")) return 6379;
    return 0;
}

/** Whether compose will make the project a default network: a service that names
 *  no network joins it, and so does one that asks for it. Pure. */
export function usesDefaultNetwork(spec: ComposeSpec): boolean {
    return spec.services.some(
        (service) =>
            !service.networkMode &&
            (service.networks.length === 0 || service.networks.includes("default"))
    );
}

/**
 * Render a ComposeSpec to a compose file (used by the remote SSH path, where the
 * daemon is not present). Every string is double-quoted so a value can never
 * break its field. The local path never uses this - the daemon renders instead.
 * `bind` sources are confined under `volumeRoot`, `nas` sources under `mountRoot`
 * (where storage connections are mounted) - mirroring the daemon's confinement.
 */
export function renderComposeYaml(
    spec: ComposeSpec,
    volumeRoot: string,
    mountRoot: string
): string {
    const lines: string[] = ["services:"];
    for (const service of spec.services) {
        lines.push(`  ${service.name}:`);
        lines.push(`    image: ${yamlQuote(service.image)}`);
        lines.push(`    container_name: ${yamlQuote(service.name)}`);
        if (service.networkMode) lines.push(`    network_mode: ${yamlQuote(service.networkMode)}`);
        if (service.pullPolicy) lines.push(`    pull_policy: ${yamlQuote(service.pullPolicy)}`);
        if (service.restart) lines.push(`    restart: ${yamlQuote(service.restart)}`);
        if (service.readOnly) lines.push("    read_only: true");
        lines.push(...LOGGING_LINES);
        if (Object.keys(service.env).length > 0) {
            lines.push("    environment:");
            for (const [key, value] of Object.entries(service.env)) {
                lines.push(`      - ${yamlQuote(`${key}=${value}`)}`);
            }
        }
        if (service.ports.length > 0) {
            lines.push("    ports:");
            for (const port of service.ports) {
                const suffix = port.protocol === "udp" ? "/udp" : "";
                lines.push(
                    `      - ${yamlQuote(`${publishedBind(port.hostIp)}${port.host}:${port.container}${suffix}`)}`
                );
            }
        }
        const files = service.files ?? [];
        const tmpfs = service.tmpfs ?? [];
        if (service.volumes.length > 0 || files.length > 0 || tmpfs.length > 0) {
            lines.push("    volumes:");
            // The long form, which swarm takes too: it ignores a `tmpfs:` key.
            for (const path of tmpfs)
                lines.push("      - type: tmpfs", `        target: ${yamlQuote(path)}`);
            for (const volume of service.volumes) {
                const source =
                    volume.kind === "bind"
                        ? `${volumeRoot}/${volume.source}`
                        : volume.kind === "nas"
                          ? `${mountRoot}/${volume.source}`
                          : volume.source;
                lines.push(`      - ${yamlQuote(`${source}:${volume.target}`)}`);
            }
            for (const file of files) {
                const source = `${serviceFilesDir(mountRoot, spec.project)}/${file.id}`;
                lines.push(`      - ${yamlQuote(`${source}:${file.path}:ro`)}`);
            }
        }
        if (Object.keys(service.labels).length > 0) {
            lines.push("    labels:");
            for (const [key, value] of Object.entries(service.labels)) {
                lines.push(`      - ${yamlQuote(`${key}=${value}`)}`);
            }
        }
        lines.push(...serviceNetworkLines(service));
        if (service.extraHosts && service.extraHosts.length > 0) {
            lines.push("    extra_hosts:");
            for (const entry of service.extraHosts) lines.push(`      - ${yamlQuote(entry)}`);
        }
        lines.push(...deviceLines(service));
        if (service.entrypoint && service.entrypoint.length > 0) {
            lines.push(`    entrypoint: [${service.entrypoint.map(yamlQuote).join(", ")}]`);
        }
        if (service.command && service.command.length > 0) {
            lines.push(`    command: [${service.command.map(yamlQuote).join(", ")}]`);
        }
        if (service.healthcheck) {
            lines.push("    healthcheck:");
            lines.push(`      test: [${service.healthcheck.test.map(yamlQuote).join(", ")}]`);
            if (service.healthcheck.interval)
                lines.push(`      interval: ${service.healthcheck.interval}s`);
            if (service.healthcheck.retries)
                lines.push(`      retries: ${service.healthcheck.retries}`);
            if (service.healthcheck.startPeriod)
                lines.push(`      start_period: ${service.healthcheck.startPeriod}s`);
        }
        lines.push(...deployBlockLines(service));
    }
    if (spec.networks.length > 0) {
        lines.push("networks:");
        for (const net of spec.networks) lines.push(`  ${net}:\n    external: true`);
    }
    const external = spec.externalVolumes ?? [];
    if (spec.volumes.length > 0 || external.length > 0) {
        lines.push("volumes:");
        for (const volume of spec.volumes) lines.push(`  ${volume}:`);
        for (const volume of external) lines.push(`  ${volume}:\n    external: true`);
    }
    return `${lines.join("\n")}\n`;
}

function yamlQuote(value: string): string {
    return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}
