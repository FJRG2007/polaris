/**
 * Client for the polaris-hostd daemon. The daemon listens on a Unix socket and
 * authenticates each call with a per-run bearer token it writes to a file that
 * is mounted read-only into this container. We read that token per request (it
 * rotates when the daemon restarts) and speak plain HTTP/1.1 over node:http,
 * which supports Unix sockets natively via socketPath - no extra dependency.
 *
 * Every response is treated as untrusted input: the daemon is privileged, but a
 * compromised or buggy daemon must not be able to corrupt the dashboard, so
 * shapes are validated before use and failures degrade to "daemon absent".
 */

import { loadEnv } from "@polaris/config";
import { access, readFile } from "node:fs/promises";
import type { HostdHealth } from "@polaris/config";
import { connect as netConnect, type Socket } from "node:net";
import { request as httpRequest, type IncomingMessage, type RequestOptions } from "node:http";

export interface MountSpec {
    readonly id: string;
    readonly kind: "smb" | "nfs";
    readonly source: string;
    readonly target: string;
    readonly options?: string;
    // CIFS credentials; the daemon writes them to a 0600 credentials file.
    readonly username?: string;
    readonly password?: string;
}

export interface MountResult {
    readonly id: string;
    readonly mountPath: string;
    /** True when this call created a new mount; false when it was already mounted
     *  (idempotent no-op). Lets a boot reconcile tell a fresh mount apart from a
     *  live one and restart only the apps whose mount had to be re-established. */
    readonly created: boolean;
}

/**
 * The longest a call may sit with no byte moving either way before it is given
 * up. A backstop, not a deadline: the daemon answers a call when the work behind
 * it is done, and the slowest of those - an archive written inside a container -
 * is minutes. Without it a daemon that accepted a request and never answered left
 * the caller waiting for the life of the process.
 */
const CALL_IDLE_MS = 30 * 60 * 1000;

/** How long an interactive exec may take to be created or attached. Both are
 *  answered at once by a daemon that is working. */
const EXEC_OPEN_MS = 30_000;

/** Per-call options: `signal` ends the call, and the connection with it. */
export interface CallOptions {
    readonly signal?: AbortSignal;
    readonly idleMs?: number;
}

interface RawResponse {
    readonly status: number;
    readonly body: string;
}

/**
 * A daemon rejection, phrased for whoever reads the deploy log. The daemon
 * already answers with the reason the kernel or the mount helper gave, so that
 * text is the message; the status code only appears when there is no body to
 * show, which would otherwise leave nothing to act on. A failure on the host
 * side of the daemon (an io error, a path it could not create) reads as a
 * generic line instead - the detail stays in the daemon's own log, so that is
 * where to look when the message alone does not explain it.
 */
function daemonMessage(operation: string, response: RawResponse): string {
    const reason = response.body.trim();
    return reason ? reason : `${operation} was refused by the host daemon (${response.status})`;
}

export class HostdClient {
    private readonly socketPath?: string;
    private readonly tcpUrl?: string;
    private readonly tokenFile: string;
    private readonly signal?: AbortSignal;

    /**
     * `signal` aborts every streaming call this client makes, and it is how a deploy
     * is stopped rather than merely marked stopped: the daemon streams a command's
     * output straight from the child process, so the connection going away is what
     * ends the command. It kills the child on its side when the write fails.
     */
    public constructor(options?: {
        socketPath?: string;
        tcpUrl?: string;
        tokenFile?: string;
        signal?: AbortSignal;
    }) {
        const env = loadEnv();
        this.socketPath = options?.socketPath ?? env.POLARIS_HOSTD_SOCKET;
        this.tcpUrl = options?.tcpUrl ?? env.POLARIS_HOSTD_URL;
        this.tokenFile = options?.tokenFile ?? env.POLARIS_HOSTD_TOKEN_FILE;
        this.signal = options?.signal;
    }

    /**
     * Probe the daemon's health. Returns the parsed capability report, or null if
     * the daemon is absent, unreachable, unauthorized, or replies with anything
     * unexpected. Null is the signal that keeps the dashboard in the limited
     * edition - the safe default.
     */
    public async health(): Promise<HostdHealth | null> {
        try {
            const response = await this.call("GET", "/v1/health");
            if (response.status !== 200) return null;
            const parsed = JSON.parse(response.body) as unknown;
            return isHealth(parsed) ? parsed : null;
        } catch {
            return null;
        }
    }

    /**
     * Whether this Polaris has a daemon at all: a TCP address, or the token file
     * the daemon writes when it starts. False is the limited edition; true with a
     * null `health()` is a daemon that is down for now.
     */
    public async configured(): Promise<boolean> {
        if (this.tcpUrl) return true;
        return access(this.tokenFile).then(
            () => true,
            () => false
        );
    }

    /** Request a native mount. Throws if the daemon rejects or is unreachable. */
    public async createMount(spec: MountSpec): Promise<MountResult> {
        const response = await this.call("POST", "/v1/mounts", JSON.stringify(spec));
        if (response.status !== 201) {
            throw new Error(daemonMessage("mount", response));
        }
        const parsed = JSON.parse(response.body) as {
            id: string;
            mountpoint?: string;
            created?: boolean;
        };
        return {
            id: parsed.id,
            mountPath: parsed.mountpoint ?? "",
            created: parsed.created ?? false
        };
    }

    /** Release a mount previously created through createMount. */
    public async deleteMount(id: string): Promise<void> {
        const response = await this.call("DELETE", `/v1/mounts/${encodeURIComponent(id)}`);
        if (response.status !== 200 && response.status !== 204) {
            throw new Error(daemonMessage("unmount", response));
        }
    }

    /**
     * Trigger a host-side update + redeploy. "started" when the daemon kicked it
     * off, "unavailable" when the host has no update command configured, "disabled"
     * when auto-update is turned off; throws on a transport error.
     */
    public async update(): Promise<"started" | "unavailable" | "disabled"> {
        const response = await this.call("POST", "/v1/update");
        if (response.status === 202) return "started";
        if (response.status === 501) return "unavailable";
        if (response.status === 403) return "disabled";
        throw new Error(`hostd update failed (${response.status}): ${response.body}`);
    }

    /**
     * Forward one allowlisted Docker Engine API call through the daemon and
     * return the Docker status and raw response body. The daemon enforces the
     * allowlist and never mounts the socket into this container; the reply is
     * untrusted and returned verbatim for the caller to parse.
     */
    public async dockerRequest(method: string, path: string): Promise<RawResponse> {
        const response = await this.call("POST", "/v1/docker", JSON.stringify({ method, path }));
        if (response.status !== 200) {
            throw new Error(`hostd docker proxy failed (${response.status}): ${response.body}`);
        }
        const parsed = JSON.parse(response.body) as unknown;
        if (!isDockerEnvelope(parsed)) {
            throw new Error("hostd docker proxy returned an unexpected shape");
        }
        return { status: parsed.status, body: parsed.body };
    }

    /**
     * Deploy a validated compose project on the local host. The spec is
     * structured (never raw YAML) - the daemon validates and renders it - and the
     * response streams `docker compose up` output line by line.
     */
    public async deployUp(spec: unknown): Promise<IncomingMessage> {
        return this.callStream("POST", "/v1/deploy/up", JSON.stringify(spec));
    }

    /** Tear a project down, streaming output. */
    public async deployDown(project: string): Promise<IncomingMessage> {
        return this.callStream("POST", "/v1/deploy/down", JSON.stringify({ project }));
    }

    /** Deploy a spec onto a swarm (`docker stack deploy`), streaming output. */
    public async stackUp(spec: unknown): Promise<IncomingMessage> {
        return this.callStream("POST", "/v1/deploy/stack/up", JSON.stringify(spec));
    }

    /** Remove a swarm stack, streaming output. */
    public async stackDown(project: string): Promise<IncomingMessage> {
        return this.callStream("POST", "/v1/deploy/stack/down", JSON.stringify({ project }));
    }

    /** Pull an image, streaming progress. */
    public async deployPull(image: string): Promise<IncomingMessage> {
        return this.callStream("POST", "/v1/deploy/pull", JSON.stringify({ image }));
    }

    /** A locally present image's declared exposed TCP ports, ascending. Empty when
     *  the image declares none; throws only on a transport/daemon error. Used to
     *  default an app's container port to what the image actually listens on. */
    public async inspectImage(image: string): Promise<number[]> {
        const response = await this.call("POST", "/v1/deploy/inspect", JSON.stringify({ image }));
        if (response.status !== 200) {
            throw new Error(`hostd image inspect failed (${response.status}): ${response.body}`);
        }
        const parsed = JSON.parse(response.body) as { exposedPorts?: unknown };
        if (!Array.isArray(parsed.exposedPorts)) return [];
        return parsed.exposedPorts.filter((port): port is number => typeof port === "number");
    }

    /** The user a locally present image runs as, empty when it names none (root).
     *  Null from a daemon that does not say. */
    public async imageUser(image: string): Promise<string | null> {
        const response = await this.call("POST", "/v1/deploy/inspect", JSON.stringify({ image }));
        if (response.status !== 200) {
            throw new Error(`hostd image inspect failed (${response.status}): ${response.body}`);
        }
        const { user } = JSON.parse(response.body) as { user?: unknown };
        return typeof user === "string" ? user : null;
    }

    /**
     * Settle the private networks on this host against the set still wanted:
     * Polaris's own containers are attached to each one kept (a recreated edge
     * comes back without them), and any the set no longer names is removed.
     */
    public async reconcilePrivateNetworks(
        keep: readonly string[]
    ): Promise<{ kept: number; removed: number; ipv6: string[] | null }> {
        const response = await this.call(
            "POST",
            "/v1/deploy/networks/reconcile",
            JSON.stringify({ keep })
        );
        if (response.status !== 200) {
            throw new Error(
                `hostd network reconcile failed (${response.status}): ${response.body}`
            );
        }
        const parsed = JSON.parse(response.body) as {
            kept?: unknown;
            removed?: unknown;
            ipv6?: unknown;
        };
        return {
            kept: typeof parsed.kept === "number" ? parsed.kept : 0,
            removed: typeof parsed.removed === "number" ? parsed.removed : 0,
            // Null from a daemon that predates it: which networks are dual stack is
            // then unknown, not "none".
            ipv6: Array.isArray(parsed.ipv6)
                ? parsed.ipv6.filter((name): name is string => typeof name === "string")
                : null
        };
    }

    /**
     * Run one of the daemon's fixed host security actions to the end: the
     * hardening audit or the automatic security updates switch. Null from a
     * daemon that predates the call, "busy" while another is running, "timeout"
     * when it ran too long and the daemon stopped it. A daemon from before the
     * restart and package actions refuses their name as a bad request, which is
     * the same "predates the call". A package action names its package (and a
     * rollback its version); the daemon checks both before they reach a script.
     */
    public async hostSecurity(
        action:
            | "audit"
            | "updates-status"
            | "updates-on"
            | "updates-off"
            | "reboot-schedule"
            | "reboot-now"
            | "reboot-cancel"
            | "packages-fix"
            | "package-versions"
            | "package-hold"
            | "package-unhold"
            | "package-rollback"
            | "firewall-status"
            | "firewall-apply"
            | "firewall-confirm"
            | "firewall-off"
            | "ssh-status"
            | "ssh-apply"
            | "ssh-confirm"
            | "ssh-off"
            | "reserve-on"
            | "reserve-off"
            | "watchdog-on"
            | "watchdog-off"
            | "disk-repair"
            | "mirror-set",
        target: {
            package?: string;
            version?: string;
            apply?: string;
            ports?: string[];
            mirror?: string;
        } = {}
    ): Promise<{ exitCode: number; output: string } | "busy" | "timeout" | null> {
        const response = await this.call(
            "POST",
            "/v1/host/security",
            JSON.stringify({ action, ...target })
        );
        if (response.status === 404) return null;
        if (
            response.status === 400 &&
            (action.startsWith("reboot-") ||
                action.startsWith("package") ||
                action.startsWith("firewall-") ||
                action.startsWith("ssh-") ||
                action.startsWith("reserve-") ||
                action.startsWith("mirror-"))
        )
            return null;
        if (response.status === 409) return "busy";
        if (response.status === 504) return "timeout";
        if (response.status !== 200) {
            throw new Error(`hostd host security failed (${response.status}): ${response.body}`);
        }
        const parsed = JSON.parse(response.body) as { exitCode?: unknown; output?: unknown };
        return {
            exitCode: typeof parsed.exitCode === "number" ? parsed.exitCode : -1,
            output: typeof parsed.output === "string" ? parsed.output : ""
        };
    }

    /**
     * What the host's NVIDIA cards are doing, as the reading script's own lines.
     * `present: false` on a host without the NVIDIA driver; null from a daemon
     * that predates the call or is busy with the previous reading.
     */
    public async hostGpu(): Promise<{ present: boolean; output: string } | null> {
        const response = await this.call("GET", "/v1/host/gpu");
        if (response.status === 404 || response.status === 409) return null;
        if (response.status !== 200) {
            throw new Error(`hostd gpu reading failed (${response.status})`);
        }
        const parsed = JSON.parse(response.body) as { present?: unknown; output?: unknown };
        return {
            present: parsed.present === true,
            output: typeof parsed.output === "string" ? parsed.output : ""
        };
    }

    /**
     * One of the Starlink dish's reads, asked from the host's network, for when
     * a private network covers the dish's address inside the dashboard. `reply`
     * is null when the dish did not answer; the whole answer is null from a
     * daemon that predates the call.
     */
    public async starlinkDish(request: "status" | "history"): Promise<{
        shadowed: boolean;
        reply: Uint8Array | null;
        grpcStatus: number | null;
    } | null> {
        const response = await this.call("POST", "/v1/host/dish", JSON.stringify({ request }));
        if (response.status === 404) return null;
        if (response.status !== 200) {
            throw new Error(`hostd dish reading failed (${response.status})`);
        }
        const parsed = JSON.parse(response.body) as {
            shadowed?: unknown;
            reply?: unknown;
            grpcStatus?: unknown;
        };
        return {
            shadowed: parsed.shadowed === true,
            reply: typeof parsed.reply === "string" ? Buffer.from(parsed.reply, "hex") : null,
            grpcStatus: typeof parsed.grpcStatus === "number" ? parsed.grpcStatus : null
        };
    }

    /**
     * How the disks of the host are doing, as the daemon read them: NVMe health
     * logs, kernel I/O errors, filesystem error counts. The report is returned as
     * parsed JSON for `lib/disk-health` to validate; null from a daemon that
     * predates the call, or whose reading did not finish.
     */
    public async hostDiskHealth(): Promise<unknown | null> {
        const response = await this.call("GET", "/v1/host/disk-health");
        if (response.status === 404 || response.status === 504) return null;
        if (response.status !== 200) {
            throw new Error(`hostd disk health reading failed (${response.status})`);
        }
        const parsed = JSON.parse(response.body) as { report?: unknown };
        return parsed.report ?? null;
    }

    /**
     * What the overload guard on this host last saw and did, for
     * `lib/overload-guard` to validate. Null from a daemon that predates it.
     */
    public async hostGuard(): Promise<{ status: unknown } | null> {
        const response = await this.call("GET", "/v1/host/guard");
        if (response.status === 404) return null;
        if (response.status !== 200) {
            throw new Error(`hostd guard reading failed (${response.status})`);
        }
        const parsed = JSON.parse(response.body) as { status?: unknown };
        return { status: parsed.status ?? null };
    }

    /** Replace the overload guard's policy. False when the daemon did not take it. */
    public async setHostGuard(policy: {
        readonly enabled: boolean;
        readonly restart: boolean;
        readonly protect: readonly string[];
        readonly expendable: readonly string[];
    }): Promise<boolean> {
        const response = await this.call("POST", "/v1/host/guard", JSON.stringify(policy));
        return response.status === 200;
    }

    /**
     * The addresses on the host's own interfaces (the dashboard only sees its
     * docker bridge). Null from a daemon that predates the call.
     */
    public async hostAddresses(): Promise<string[] | null> {
        const response = await this.call("GET", "/v1/host/addresses");
        if (response.status === 404) return null;
        if (response.status !== 200) {
            throw new Error(`hostd address reading failed (${response.status})`);
        }
        const parsed = JSON.parse(response.body) as { addresses?: unknown };
        if (!Array.isArray(parsed.addresses)) return null;
        return parsed.addresses.filter((entry): entry is string => typeof entry === "string");
    }

    /**
     * Bring the host to exactly these legs: VLAN subinterfaces on its LAN
     * interface so Polaris sits on the isolated networks the router serves.
     * `{ update: true }` from a daemon that predates the call; a refusal throws
     * with the daemon's sentence.
     */
    public async setNetworkLegs(
        legs: ReadonlyArray<{ vlan: number; address: string; prefix: number; portal?: boolean; edge?: boolean }>
    ): Promise<HostdLegsReport | { update: true }> {
        const response = await this.call("POST", "/v1/host/legs", JSON.stringify({ legs }));
        if (response.status === 404 || response.status === 501) return { update: true };
        if (response.status !== 200) throw new Error(response.body.trim() || `hostd legs failed (${response.status})`);
        return JSON.parse(response.body) as HostdLegsReport;
    }

    /**
     * Send a WS-Discovery probe out of every leg and return what answered:
     * the dashboard sits behind docker's bridge, where multicast cannot leave.
     * Null from a daemon that predates the call.
     */
    public async probeNetworkLegs(
        message: string,
        windowMs?: number
    ): Promise<Array<{ from: string; leg: string; body: string }> | null> {
        const response = await this.call(
            "POST",
            "/v1/host/legs/probe",
            JSON.stringify({ message, window_ms: windowMs })
        );
        if (response.status === 404 || response.status === 501) return null;
        if (response.status !== 200) throw new Error(`hostd leg probe failed (${response.status})`);
        const parsed = JSON.parse(response.body) as { answers?: unknown };
        return Array.isArray(parsed.answers)
            ? (parsed.answers as Array<{ from: string; leg: string; body: string }>)
            : [];
    }

    /**
     * Give the legs the hardware address of devices that sleep through
     * broadcast ARP, as a router knows it. Null from a daemon that predates it.
     */
    public async setLegNeighbors(
        neighbors: ReadonlyArray<{ address: string; mac: string }>
    ): Promise<{ set: number } | null> {
        const response = await this.call(
            "POST",
            "/v1/host/legs/neighbors",
            JSON.stringify({ neighbors })
        );
        if (response.status === 404 || response.status === 501) return null;
        if (response.status !== 200)
            throw new Error(`hostd leg neighbors failed (${response.status})`);
        return JSON.parse(response.body) as { set: number };
    }

    /** The legs the host holds, its LAN interface and that interface's MAC. Null from an older daemon. */
    public async networkLegs(): Promise<HostdLegsReport | null> {
        const response = await this.call("GET", "/v1/host/legs");
        if (response.status === 404 || response.status === 501) return null;
        if (response.status !== 200) throw new Error(`hostd legs reading failed (${response.status})`);
        return JSON.parse(response.body) as HostdLegsReport;
    }

    /**
     * Every UPS on this host's USB bus with its NUT variables. Null from a
     * daemon that predates the call; `available: false` from one whose image
     * has no NUT yet.
     */
    public async ups(): Promise<HostdUpsList | null> {
        const response = await this.call("GET", "/v1/ups");
        if (response.status === 404) return null;
        if (response.status !== 200)
            throw new Error(`hostd ups listing failed (${response.status})`);
        return JSON.parse(response.body) as HostdUpsList;
    }

    /** The reading of an SNMP UPS, its driver started by the daemon on first ask. */
    public async upsSnmp(source: HostdSnmpSource): Promise<HostdUpsReading | null> {
        const response = await this.call("POST", "/v1/ups/snmp", JSON.stringify(source));
        if (response.status === 404) return null;
        if (response.status !== 200) {
            throw new Error(`hostd snmp ups reading failed (${response.status})`);
        }
        return JSON.parse(response.body) as HostdUpsReading;
    }

    /**
     * Every SNMP UPS the daemon should drive; it stops and forgets any other.
     * Null from a daemon that predates the call.
     */
    public async upsSnmpSet(
        sources: readonly HostdSnmpSource[]
    ): Promise<{ available: boolean } | null> {
        const response = await this.call("POST", "/v1/ups/snmp/set", JSON.stringify({ sources }));
        if (response.status === 404) return null;
        if (response.status !== 200)
            throw new Error(`hostd snmp ups set failed (${response.status})`);
        return JSON.parse(response.body) as { available: boolean };
    }

    /** Run one allow-listed instant command (beeper, battery test) on a UPS. */
    public async upsCommand(
        id: string,
        command: string
    ): Promise<{ ok: boolean; error?: string } | null> {
        const response = await this.call(
            "POST",
            "/v1/ups/command",
            JSON.stringify({ id, command })
        );
        if (response.status === 404) return null;
        if (response.status !== 200)
            throw new Error(`hostd ups command failed (${response.status})`);
        return JSON.parse(response.body) as { ok: boolean; error?: string };
    }

    /** Set one variable the UPS lists as writable. Null from an older daemon. */
    public async upsSet(
        id: string,
        variable: string,
        value: string
    ): Promise<{ ok: boolean; error?: string } | null> {
        const response = await this.call(
            "POST",
            "/v1/ups/set",
            JSON.stringify({ id, var: variable, value })
        );
        if (response.status === 404) return null;
        if (response.status !== 200) throw new Error(`hostd ups set failed (${response.status})`);
        return JSON.parse(response.body) as { ok: boolean; error?: string };
    }

    /**
     * Offer this daemon's UPSes to other machines' upsmon (NUT netserver), or
     * stop with null. Idempotent: the daemon restarts upsd only on a change.
     */
    public async upsNetserver(
        netserver: HostdUpsNetserver | null
    ): Promise<{ available: boolean; ok?: boolean; changed?: boolean; error?: string } | null> {
        const response = await this.call(
            "POST",
            "/v1/ups/netserver",
            JSON.stringify({ netserver })
        );
        if (response.status === 404) return null;
        if (response.status !== 200)
            throw new Error(`hostd ups netserver failed (${response.status})`);
        return JSON.parse(response.body) as {
            available: boolean;
            ok?: boolean;
            changed?: boolean;
            error?: string;
        };
    }

    /** Power this host off cleanly. True once started; null from an older daemon. */
    public async hostPowerOff(): Promise<boolean | null> {
        const response = await this.call(
            "POST",
            "/v1/host/poweroff",
            JSON.stringify({ confirm: true })
        );
        if (response.status === 404) return null;
        return response.status === 202;
    }

    /**
     * Save an image on this host into a short-lived `polaris-secscan-image-*`
     * volume as `/in/image.tar`, for a scan to read. Null from a daemon that
     * predates the call; otherwise the archive's size or why it was not made.
     */
    public async hostImageExport(
        image: string,
        volume: string
    ): Promise<{ size: number } | "busy" | "imageMissing" | "noRoom" | "timeout" | null> {
        const response = await this.call(
            "POST",
            "/v1/host/security/image",
            JSON.stringify({ action: "export", volume, image })
        );
        if (response.status === 404 && !response.body.includes("no such image")) return null;
        if (response.status === 404) return "imageMissing";
        if (response.status === 409) return "busy";
        if (response.status === 507) return "noRoom";
        if (response.status === 504) return "timeout";
        if (response.status !== 200) {
            throw new Error(`hostd image export failed (${response.status}): ${response.body}`);
        }
        const parsed = JSON.parse(response.body) as { size?: unknown };
        return { size: typeof parsed.size === "number" ? parsed.size : 0 };
    }

    /**
     * Copy the host's package database into an export volume. Null from a
     * daemon that predates it, which refuses the action as a bad request.
     */
    public async hostPackagesExport(volume: string): Promise<"copied" | "busy" | "timeout" | null> {
        const response = await this.call(
            "POST",
            "/v1/host/security/image",
            JSON.stringify({ action: "packages", volume })
        );
        if (response.status === 404 || response.status === 400) return null;
        if (response.status === 409) return "busy";
        if (response.status === 504) return "timeout";
        if (response.status !== 200) {
            throw new Error(`hostd package copy failed (${response.status}): ${response.body}`);
        }
        return "copied";
    }

    /** The export volumes on this host. Null from a daemon that predates it. */
    public async hostImageExports(): Promise<string[] | null> {
        const response = await this.call(
            "POST",
            "/v1/host/security/image",
            JSON.stringify({ action: "list" })
        );
        if (response.status !== 200) return null;
        const parsed = JSON.parse(response.body) as { volumes?: unknown };
        if (!Array.isArray(parsed.volumes)) return null;
        return parsed.volumes.filter((name): name is string => typeof name === "string");
    }

    /** Remove an export volume made by `hostImageExport`. Throws unless gone. */
    public async hostImageRemove(volume: string): Promise<void> {
        const response = await this.call(
            "POST",
            "/v1/host/security/image",
            JSON.stringify({ action: "remove", volume })
        );
        if (response.status !== 200) {
            throw new Error(`hostd export removal failed (${response.status}): ${response.body}`);
        }
    }

    /** Take every container off a link network between two projects, now. Throws
     *  unless the daemon says nothing is left on it. */
    public async cutPrivateNetwork(name: string): Promise<void> {
        const response = await this.call(
            "POST",
            "/v1/deploy/networks/cut",
            JSON.stringify({ name })
        );
        if (response.status !== 200) {
            throw new Error(`hostd network cut failed (${response.status}): ${response.body}`);
        }
    }

    /**
     * The application compose directories under the daemon's deploy root
     * (`polaris-<8 hex>[-marker]`). Null from a daemon that predates the call, so
     * "none" and "would not say" stay different answers.
     */
    public async deployDirs(): Promise<string[] | null> {
        const response = await this.call("POST", "/v1/deploy/dirs");
        if (response.status !== 200) return null;
        const parsed = JSON.parse(response.body) as { projects?: unknown };
        if (!Array.isArray(parsed.projects)) return null;
        return parsed.projects.filter((name): name is string => typeof name === "string");
    }

    /** Remove one application compose directory under the deploy root. Throws
     *  unless the daemon says it is gone. */
    public async removeDeployDir(project: string): Promise<void> {
        const response = await this.call(
            "POST",
            "/v1/deploy/dirs/remove",
            JSON.stringify({ project })
        );
        if (response.status !== 200) {
            throw new Error(
                `hostd directory removal failed (${response.status}): ${response.body}`
            );
        }
    }

    /** Authenticate to a private registry (`docker login`). Resolves on success and
     *  throws on failure; the password rides in the JSON body, never in argv. */
    public async deployLogin(registry: string, username: string, password: string): Promise<void> {
        const res = await this.callStream(
            "POST",
            "/v1/deploy/login",
            JSON.stringify({ registry, username, password })
        );
        const status = res.statusCode ?? 0;
        await new Promise<void>((resolve) => {
            res.on("end", resolve);
            res.on("error", () => resolve());
            res.resume();
        });
        if (status < 200 || status >= 300) throw new Error("registry login failed");
    }

    /** Stream a container's logs, optionally following. */
    public async deployLogs(options: {
        container: string;
        follow?: boolean;
        tail?: number;
    }): Promise<IncomingMessage> {
        return this.callStream("POST", "/v1/deploy/logs", JSON.stringify(options));
    }

    /**
     * Build an image from a tar context, streaming build output. The tag and
     * dockerfile ride in headers because the daemon strips query strings; the
     * body is the raw tar (its length is known, so no chunked framing).
     */
    public async deployBuild(
        tag: string,
        dockerfile: string,
        contextTar: Buffer,
        builder: "docker" | "nixpacks" = "docker",
        root = "",
        options: {
            readonly target?: string;
            readonly buildArgs?: Readonly<Record<string, string>>;
            readonly noCache?: boolean;
            /** `<group>:<hundredths of a core>:<megabytes>`, 0 for no limit. */
            readonly limits?: string;
        } = {}
    ): Promise<IncomingMessage> {
        const args =
            options.buildArgs && Object.keys(options.buildArgs).length > 0
                ? options.buildArgs
                : null;
        return this.callStream("POST", "/v1/deploy/build", contextTar, {
            // Only sent when set: a daemon too old to read them ignores them, and the
            // caller checks its capability before asking for either.
            ...(options.target ? { "x-polaris-target": options.target } : {}),
            ...(args ? { "x-polaris-build-args": asciiJson(args) } : {}),
            ...(options.noCache ? { "x-polaris-no-cache": "1" } : {}),
            ...(options.limits ? { "x-polaris-build-limits": options.limits } : {}),
            "content-type": "application/x-tar",
            "x-polaris-tag": tag,
            "x-polaris-dockerfile": dockerfile,
            "x-polaris-builder": builder,
            // The subdirectory of the context to build (a monorepo's one app). The
            // context itself stays the whole checkout, so a build can still reach the
            // shared packages and the lockfile that live above it.
            "x-polaris-root": root
        });
    }

    /** Run a read-only filesystem command in a container, streaming stdout (stderr
     *  dropped so a binary read is not corrupted). */
    public async fsRead(container: string, argv: string[]): Promise<IncomingMessage> {
        return this.callStream("POST", "/v1/deploy/fs/read", JSON.stringify({ container, argv }));
    }

    /** Write a file inside a container by streaming its content. */
    public async fsWrite(
        container: string,
        path: string,
        content: Buffer
    ): Promise<IncomingMessage> {
        return this.callStream("POST", "/v1/deploy/fs/write", content, {
            "content-type": "application/octet-stream",
            "x-polaris-container": container,
            "x-polaris-path": path
        });
    }

    /**
     * Create a folder, rename an entry, or remove one inside a container.
     *
     * The daemon takes a word and a path, never a command: `op` is one of
     * `mkdir`, `rename` and `remove`, and it builds the argv itself. What comes
     * back is the exit status and whatever the command said, because every caller
     * of this is a screen that has to say why a rename did not happen.
     *
     * A daemon too old to know this route answers 404, and that is not an error
     * to show anybody: it is this deployment not having been updated yet, which
     * the caller reports as the operation not being available here.
     */
    public async fsMutate(
        container: string,
        op: "mkdir" | "rename" | "remove",
        path: string,
        to?: string
    ): Promise<{ code: number; output: string; supported: boolean }> {
        const response = await this.call(
            "POST",
            "/v1/deploy/fs/mutate",
            JSON.stringify({ container, op, path, ...(to === undefined ? {} : { to }) })
        );
        if (response.status === 404 || response.status === 405) {
            return { code: -1, output: "", supported: false };
        }
        if (response.status !== 200) throw new Error(daemonMessage("fs", response));
        const parsed = JSON.parse(response.body) as { code?: unknown; output?: unknown };
        if (typeof parsed.code !== "number")
            throw new Error("the host daemon returned no exit status");
        return {
            code: parsed.code,
            output: typeof parsed.output === "string" ? parsed.output : "",
            supported: true
        };
    }

    /**
     * Take the chunks nobody has ever been in out of a world.
     *
     * Runs the script the caller has already written into the container, against
     * the volumes of a container that is stopped. The daemon refuses while it is
     * running, which is the point: a live server holds its region files open and
     * would write back through a table this had rewritten underneath it.
     *
     * `supported` is false on a daemon too old to know this route, which is an
     * ordinary answer rather than a failure - the world is simply left as it is.
     * `running` is the daemon saying the server is still up.
     */
    public async worldTrim(
        container: string,
        world: string,
        options: { keepTicks?: number; keepRadius?: number; dryRun?: boolean } = {}
    ): Promise<{ code: number; output: string; supported: boolean; running: boolean }> {
        const response = await this.call(
            "POST",
            "/v1/deploy/world/trim",
            JSON.stringify({
                container,
                world,
                keep_ticks: Math.max(0, Math.trunc(options.keepTicks ?? 0)),
                keep_radius: Math.max(0, Math.trunc(options.keepRadius ?? 8)),
                dry_run: options.dryRun === true
            })
        );
        if (response.status === 404 || response.status === 405) {
            return { code: -1, output: "", supported: false, running: false };
        }
        if (response.status === 409) {
            return { code: -1, output: "", supported: true, running: true };
        }
        if (response.status !== 200) throw new Error(daemonMessage("world", response));
        const parsed = JSON.parse(response.body) as { code?: unknown; output?: unknown };
        if (typeof parsed.code !== "number")
            throw new Error("the host daemon returned no exit status");
        return {
            code: parsed.code,
            output: typeof parsed.output === "string" ? parsed.output : "",
            supported: true,
            running: false
        };
    }

    /**
     * Write a file inside a container from a stream of known length.
     *
     * The same route as `fsWrite`, without the whole body held in memory first:
     * a database dump being restored can be gigabytes. The daemon reads exactly
     * `size` bytes, so the length is declared rather than chunked.
     */
    public async fsWriteStream(
        container: string,
        path: string,
        body: NodeJS.ReadableStream,
        size: number
    ): Promise<IncomingMessage> {
        return this.upload("/v1/deploy/fs/write", body, size, {
            "content-type": "application/octet-stream",
            "x-polaris-container": container,
            "x-polaris-path": path
        });
    }

    /**
     * A kept release image as a gzipped `docker save` archive, streamed as the
     * daemon produces it. The daemon hands out release images only.
     */
    public async imageExport(image: string): Promise<IncomingMessage> {
        return this.callStream("POST", "/v1/deploy/image/export", JSON.stringify({ image }));
    }

    /**
     * Load a gzipped archive of kept release images, of known length, streaming
     * what the load printed. The daemon refuses an archive naming anything else.
     */
    public async imageImport(body: NodeJS.ReadableStream, size: number): Promise<IncomingMessage> {
        return this.upload("/v1/deploy/image/import", body, size, {
            "content-type": "application/gzip"
        });
    }

    /** Stream a body of known length to a route: the daemon reads exactly `size`
     *  bytes, so the length is declared rather than chunked. */
    private async upload(
        path: string,
        body: NodeJS.ReadableStream,
        size: number,
        extraHeaders: Record<string, string>
    ): Promise<IncomingMessage> {
        const token = await this.token();
        const headers: Record<string, string> = {
            authorization: `Bearer ${token}`,
            "content-length": String(size),
            ...extraHeaders
        };
        const options: RequestOptions = this.tcpUrl
            ? { ...splitTcp(this.tcpUrl), path, method: "POST", headers, signal: this.signal }
            : { socketPath: this.socketPath, path, method: "POST", headers, signal: this.signal };
        return new Promise<IncomingMessage>((resolve, reject) => {
            const req = httpRequest(options, (res) => resolve(res));
            req.on("error", reject);
            body.on("error", (error: Error) => {
                req.destroy(error);
                reject(error);
            });
            body.pipe(req);
        });
    }

    /** Empty a volume's mount point inside a container, keeping the directory. */
    public async volumeWipe(container: string, path: string): Promise<IncomingMessage> {
        return this.callStream(
            "POST",
            "/v1/deploy/volume/wipe",
            JSON.stringify({ container, path })
        );
    }

    /** Run a command inside a container to completion, resolving its exit code
     *  and combined output. For work whose result the caller has to act on -
     *  unlike the interactive exec below, which only streams. */
    public async execRun(
        container: string,
        argv: string[],
        options?: CallOptions
    ): Promise<{ code: number; output: string }> {
        const response = await this.call(
            "POST",
            "/v1/deploy/exec/run",
            JSON.stringify({ container, argv }),
            options
        );
        if (response.status !== 200) throw new Error(daemonMessage("exec", response));
        const parsed = JSON.parse(response.body) as { code?: unknown; output?: unknown };
        if (typeof parsed.code !== "number")
            throw new Error("the host daemon returned no exit status");
        return {
            code: parsed.code,
            output: typeof parsed.output === "string" ? parsed.output : ""
        };
    }

    /** Create an interactive exec in a container; returns the exec id. */
    public async execCreate(
        spec: {
            container: string;
            cmd: string[];
            tty?: boolean;
        },
        options?: CallOptions
    ): Promise<string> {
        const response = await this.call("POST", "/v1/deploy/exec/create", JSON.stringify(spec), {
            idleMs: EXEC_OPEN_MS,
            ...options
        });
        if (response.status !== 200) {
            throw new Error(`hostd exec create failed (${response.status}): ${response.body}`);
        }
        const parsed = JSON.parse(response.body) as { execId?: unknown };
        if (typeof parsed.execId !== "string") throw new Error("hostd exec create returned no id");
        return parsed.execId;
    }

    /** Resize an exec's TTY. */
    public async execResize(execId: string, width: number, height: number): Promise<void> {
        const response = await this.call(
            "POST",
            "/v1/deploy/exec/resize",
            JSON.stringify({ execId, width, height })
        );
        if (response.status !== 200) {
            throw new Error(`hostd exec resize failed (${response.status})`);
        }
    }

    /**
     * Start an interactive exec and return a raw duplex to the container's PTY.
     * A raw socket is used (not node:http) so the client's keystrokes reach the
     * daemon as plain bytes, never chunk-framed; the daemon's short HTTP response
     * head is consumed here, so the returned stream is purely terminal I/O.
     */
    public async execStart(execId: string, options?: CallOptions): Promise<Socket> {
        const token = await this.token();
        options?.signal?.throwIfAborted();
        const socket = this.tcpUrl
            ? netConnect(splitTcp(this.tcpUrl))
            : netConnect({ path: this.socketPath ?? "" });
        return new Promise<Socket>((resolve, reject) => {
            // Until the daemon's answer is in, a closed socket, a silent one, or
            // an abort ends the attach. Without these a daemon that hung up
            // before answering left this pending forever - and whoever was
            // waiting on it, which was every command to that game server.
            const fail = (error: Error): void => {
                socket.off("close", onClose);
                socket.off("timeout", onTimeout);
                options?.signal?.removeEventListener("abort", onAbort);
                socket.destroy();
                reject(error);
            };
            const onError = (error: Error): void => fail(error);
            const onClose = (): void => fail(new Error("hostd closed the exec before it started"));
            const onTimeout = (): void => fail(new Error("hostd did not start the exec in time"));
            const onAbort = (): void =>
                fail(
                    options?.signal?.reason instanceof Error
                        ? options.signal.reason
                        : new Error("aborted")
                );
            socket.once("error", onError);
            socket.once("close", onClose);
            socket.setTimeout(options?.idleMs ?? EXEC_OPEN_MS);
            socket.once("timeout", onTimeout);
            options?.signal?.addEventListener("abort", onAbort, { once: true });
            socket.on("connect", () => {
                const head = [
                    `POST /v1/deploy/exec/start/${encodeURIComponent(execId)} HTTP/1.1`,
                    "Host: hostd",
                    `Authorization: Bearer ${token}`,
                    "Connection: Upgrade",
                    "Upgrade: tcp",
                    "",
                    ""
                ].join("\r\n");
                socket.write(head);
            });
            // Consume the daemon's response head; unshift the rest as raw output.
            let buffer = Buffer.alloc(0);
            const onData = (chunk: Buffer): void => {
                buffer = Buffer.concat([buffer, chunk]);
                const end = buffer.indexOf("\r\n\r\n");
                if (end === -1) {
                    if (buffer.length > 16 * 1024)
                        fail(new Error("hostd exec start header too large"));
                    return;
                }
                socket.off("data", onData);
                socket.off("error", onError);
                socket.off("close", onClose);
                socket.off("timeout", onTimeout);
                socket.setTimeout(0);
                options?.signal?.removeEventListener("abort", onAbort);
                const rest = buffer.subarray(end + 4);
                if (rest.length > 0) socket.unshift(rest);
                resolve(socket);
            };
            socket.on("data", onData);
        });
    }

    private async token(): Promise<string> {
        return (await readFile(this.tokenFile, "utf8")).trim();
    }

    /** Perform a request and resolve with the live response stream (unbuffered),
     *  for endpoints that stream output. The caller consumes/closes the stream. */
    private async callStream(
        method: string,
        path: string,
        body?: Buffer | string,
        extraHeaders?: Record<string, string>
    ): Promise<IncomingMessage> {
        const token = await this.token();
        const headers: Record<string, string> = {
            authorization: `Bearer ${token}`,
            ...extraHeaders
        };
        if (body !== undefined) {
            if (!headers["content-type"]) headers["content-type"] = "application/json";
            headers["content-length"] = String(Buffer.byteLength(body));
        }
        // `signal` reaches Node's own request handling, which destroys the socket on
        // abort. That is the point: the daemon is streaming a child process's output
        // down this connection, so losing it is what ends the command.
        const options: RequestOptions = this.tcpUrl
            ? { ...splitTcp(this.tcpUrl), path, method, headers, signal: this.signal }
            : { socketPath: this.socketPath, path, method, headers, signal: this.signal };
        return new Promise<IncomingMessage>((resolve, reject) => {
            const req = httpRequest(options, (res) => resolve(res));
            req.on("error", reject);
            if (body !== undefined) req.write(body);
            req.end();
        });
    }

    private async call(
        method: string,
        path: string,
        body?: string,
        options?: CallOptions
    ): Promise<RawResponse> {
        const token = await this.token();
        const headers: Record<string, string> = { authorization: `Bearer ${token}` };
        if (body !== undefined) {
            headers["content-type"] = "application/json";
            headers["content-length"] = String(Buffer.byteLength(body));
        }
        const request: RequestOptions = this.tcpUrl
            ? { ...splitTcp(this.tcpUrl), path, method, headers, signal: options?.signal }
            : { socketPath: this.socketPath, path, method, headers, signal: options?.signal };
        return new Promise<RawResponse>((resolve, reject) => {
            const req = httpRequest(request, (res) => {
                const chunks: Buffer[] = [];
                res.on("data", (chunk: Buffer) => chunks.push(chunk));
                res.on("end", () =>
                    resolve({
                        status: res.statusCode ?? 0,
                        body: Buffer.concat(chunks).toString("utf8")
                    })
                );
                // A response cut off before its end settles the call too, rather
                // than leaving it pending with nothing left to resolve it.
                res.on("error", reject);
                res.on("close", () => {
                    if (!res.complete)
                        reject(new Error(`hostd ${path} ended before its answer did`));
                });
            });
            req.setTimeout(options?.idleMs ?? CALL_IDLE_MS, () =>
                req.destroy(new Error(`hostd ${path} did not answer in time`))
            );
            req.on("error", reject);
            if (body !== undefined) req.write(body);
            req.end();
        });
    }
}

function splitTcp(url: string): { host: string; port: number } {
    const parsed = new URL(url);
    return { host: parsed.hostname, port: Number(parsed.port) || 80 };
}

/** Structural check on the untrusted docker-proxy envelope `{ status, body }`. */
function isDockerEnvelope(value: unknown): value is { status: number; body: string } {
    if (typeof value !== "object" || value === null) return false;
    const record = value as Record<string, unknown>;
    return typeof record.status === "number" && typeof record.body === "string";
}

/** Structural check on an untrusted health payload. */
function isHealth(value: unknown): value is HostdHealth {
    if (typeof value !== "object" || value === null) return false;
    const record = value as Record<string, unknown>;
    if (typeof record.version !== "string") return false;
    const caps = record.capabilities;
    if (typeof caps !== "object" || caps === null) return false;
    const flags = caps as Record<string, unknown>;
    return [
        "hostFilesystem",
        "nativeMounts",
        "docker",
        "kubernetes",
        "systemd",
        "autoUpdate"
    ].every((key) => typeof flags[key] === "boolean");
}

/** What a daemon reports about its legs. */
export interface HostdLegsReport {
    parent: string;
    mac: string | null;
    /** `ipv6`: link-local IPv6 is on, which Matter needs. Absent from an older daemon. */
    legs: Array<{ vlan: number; name: string; address: string; prefix: number; ipv6?: boolean }>;
}

/** One UPS a host daemon found on its USB bus. */
export interface HostdUpsDevice {
    id: string;
    vendorId: string;
    productId: string;
    manufacturer: string;
    product: string;
    serial: string;
}

/** A UPS's NUT variables and the commands it accepts, or why there are none yet. */
export interface HostdUpsReading {
    available?: boolean;
    id?: string;
    vars?: Record<string, string>;
    commands?: string[];
    /** Writable variables, from a daemon that reads them. */
    rw?: HostdUpsRwVar[];
    error?: string;
}

/** One writable UPS variable, with what it may be set to. */
export interface HostdUpsRwVar {
    name: string;
    value: string;
    kind: "string" | "number" | "enum" | "range";
    maxLen?: number;
    options?: string[];
    ranges?: [string, string][];
}

/** The login other machines' upsmon uses to follow this daemon's UPSes. */
export interface HostdUpsNetserver {
    port: number;
    user: string;
    password: string;
}

export interface HostdUpsList {
    available: boolean;
    devices: (HostdUpsReading & { device: HostdUpsDevice })[];
}

/** An SNMP UPS for the daemon to run `snmp-ups` for. */
export interface HostdSnmpSource {
    address: string;
    version: "v1" | "v2c" | "v3";
    community?: string;
    user?: string;
    authPassword?: string;
    privPassword?: string;
}

/** JSON with everything past ASCII written as `\u` escapes, so a value in any
 *  language fits in a header, which takes Latin-1 at most. */
function asciiJson(value: unknown): string {
    return JSON.stringify(value).replace(
        /[\u007f-\uffff]/g,
        (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`
    );
}
