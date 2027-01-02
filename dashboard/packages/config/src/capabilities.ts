/**
 * Edition and capability model. The dashboard renders and authorizes against a
 * Capabilities object rather than branching on the edition directly, so a single
 * code path serves both editions and features simply appear, disappear, or badge
 * themselves. The edition is "full" only when the host daemon actually answered -
 * possession of a real, reachable daemon is the proof, never an env var.
 */

export type Edition = "limited" | "full";

/** What the host daemon reports it can actually do on this machine. */
export interface HostdCapabilityReport {
    readonly hostFilesystem: boolean;
    readonly nativeMounts: boolean;
    readonly docker: boolean;
    /** Whether the daemon can build/deploy containers (its deploy endpoints).
     *  Optional so an older daemon that predates it still parses; it then falls
     *  back to the docker flag. */
    readonly deploy?: boolean;
    /** Whether the daemon creates the private networks a deploy names and
     *  attaches Polaris's own containers to them. Absent on a daemon that
     *  predates it, which means every service stays on the proxy network. */
    readonly privateNetworks?: boolean;
    /** Whether the daemon gives each service its private names on a names
     *  network and runs the port-80 forwarder. Absent on a daemon that predates
     *  it, which keeps every service reached by its container name alone. */
    readonly privateNames?: boolean;
    /** Whether the daemon makes the two networks of an environment that limits its
     *  outgoing connections. Absent on a daemon that predates them, and such an
     *  environment is refused there rather than left open. */
    readonly limitedNetworks?: boolean;
    /** Whether the daemon creates `polaris-net-i...` networks `--internal`, with
     *  no route off the machine, for a Code session whose environment limits
     *  its network. Absent on a daemon that predates it, and such a session is
     *  then refused rather than started open. */
    readonly sealedNetworks?: boolean;
    /** Whether the daemon takes `on-failure:N` as a restart policy. Absent on a
     *  daemon that predates it, which is sent plain `on-failure` instead. */
    readonly countedRestart?: boolean;
    /** Whether the daemon hands a service `/dev/dri`/`/dev/kfd` and its groups.
     *  Absent on a daemon that predates it, where an AMD or Intel card is left
     *  unused and llama.cpp runs on the processor. */
    readonly gpuDevices?: boolean;
    /** Whether the daemon passes a Dockerfile build its target stage and ARG
     *  values. Absent on a daemon that predates it, which ignores both. */
    readonly buildOptions?: boolean;
    readonly buildNoCache?: boolean;
    /** Whether the daemon holds a build to CPU and memory limits. */
    readonly buildLimits?: boolean;
    /** Whether the daemon writes a service's files and mounts them. Absent on a
     *  daemon that predates it, which refuses a service that has any. */
    readonly serviceFiles?: boolean;
    /** Whether the daemon keeps a container's filesystem read-only and says which
     *  user an image runs as. Absent on a daemon that predates it, where a service
     *  that asks for either is not started. */
    readonly hardening?: boolean;
    /** Whether the daemon lets Polaris's own Matter bridge image run on the
     *  host's network. Absent on a daemon that predates it, where the bridge
     *  stays on an isolated network. */
    readonly hostNetwork?: boolean;
    readonly kubernetes: boolean;
    readonly systemd: boolean;
    readonly autoUpdate: boolean;
}

/** Response shape of the daemon's GET /v1/health. */
export interface HostdHealth {
    readonly version: string;
    readonly capabilities: HostdCapabilityReport;
}

export interface Capabilities {
    readonly edition: Edition;
    readonly hostd: { readonly present: boolean; readonly version?: string };
    readonly hostFilesystem: boolean;
    readonly nativeMounts: boolean;
    readonly docker: boolean;
    readonly deploy: boolean;
    readonly privateNetworks: boolean;
    readonly privateNames: boolean;
    readonly limitedNetworks: boolean;
    readonly sealedNetworks: boolean;
    readonly countedRestart: boolean;
    readonly gpuDevices: boolean;
    readonly buildOptions: boolean;
    /** The daemon can build without its cache. */
    readonly buildNoCache: boolean;
    readonly buildLimits: boolean;
    readonly serviceFiles: boolean;
    readonly hardening: boolean;
    readonly hostNetwork: boolean;
    readonly kubernetes: boolean;
    readonly systemd: boolean;
    readonly autoUpdate: boolean;
}

/** The safe default: a plain container with no host privileges. */
export const LIMITED_CAPABILITIES: Capabilities = {
    edition: "limited",
    hostd: { present: false },
    hostFilesystem: false,
    nativeMounts: false,
    docker: false,
    deploy: false,
    privateNetworks: false,
    privateNames: false,
    limitedNetworks: false,
    sealedNetworks: false,
    countedRestart: false,
    gpuDevices: false,
    buildOptions: false,
    buildNoCache: false,
    buildLimits: false,
    serviceFiles: false,
    hardening: false,
    hostNetwork: false,
    kubernetes: false,
    systemd: false,
    autoUpdate: false
};

export interface DeriveOptions {
    /** Operator kill-switch: even a capable daemon cannot enable auto-update if false. */
    readonly autoUpdateAllowed?: boolean;
}

/**
 * Fold a daemon health probe into the capability set. A null probe (daemon
 * absent, unreachable, or unauthorized) yields the limited edition; every host
 * capability is the AND of what the daemon reports and any local policy gate.
 */
export function deriveCapabilities(
    health: HostdHealth | null,
    options: DeriveOptions = {}
): Capabilities {
    if (!health) return LIMITED_CAPABILITIES;
    const autoUpdateAllowed = options.autoUpdateAllowed ?? true;
    const reported = health.capabilities;
    return {
        edition: "full",
        hostd: { present: true, version: health.version },
        hostFilesystem: reported.hostFilesystem,
        nativeMounts: reported.nativeMounts,
        docker: reported.docker,
        // Older daemons omit `deploy`; fall back to the docker flag they do send.
        deploy: reported.deploy ?? reported.docker,
        privateNetworks: reported.privateNetworks ?? false,
        privateNames: reported.privateNames ?? false,
        limitedNetworks: reported.limitedNetworks ?? false,
        sealedNetworks: reported.sealedNetworks ?? false,
        countedRestart: reported.countedRestart ?? false,
        gpuDevices: reported.gpuDevices ?? false,
        buildOptions: reported.buildOptions ?? false,
        buildNoCache: reported.buildNoCache ?? false,
        buildLimits: reported.buildLimits ?? false,
        serviceFiles: reported.serviceFiles ?? false,
        hardening: reported.hardening ?? false,
        hostNetwork: reported.hostNetwork ?? false,
        kubernetes: reported.kubernetes,
        systemd: reported.systemd,
        autoUpdate: reported.autoUpdate && autoUpdateAllowed
    };
}

/**
 * Server-side capability holder. The health probe (in @polaris/hostd-client)
 * refreshes it on an interval; server code reads the current snapshot and the
 * client receives it through a context provider. Never trust the client copy for
 * authorization - always re-check server-side.
 *
 * Held on the process rather than in this module, and that is not a detail. The
 * bundler gives this file to whoever imports it, and the built server ends up
 * with four separate copies of it: the probe that runs at startup fills in the
 * one in the instrumentation bundle, while a route handler reads a different one
 * that still says there is no daemon and never will. Everything gated on the
 * snapshot then quietly takes the limited path on a machine where the daemon is
 * running perfectly - which is how camera stills spent a day being read over a
 * userspace SMB client instead of the kernel mount sitting right there.
 *
 * A symbol from the global registry is shared by every copy, so there is one
 * answer per process however many times this module is instantiated.
 */
const HOLDER = Symbol.for("polaris.capabilities.current");

interface Holder {
    [HOLDER]?: Capabilities;
}

export function getCapabilities(): Capabilities {
    return (globalThis as Holder)[HOLDER] ?? LIMITED_CAPABILITIES;
}

export function setCapabilities(next: Capabilities): Capabilities {
    (globalThis as Holder)[HOLDER] = next;
    return next;
}
