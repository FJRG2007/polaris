/**
 * Cutting a contained runner off from everything private.
 *
 * A job runs code from a repository and its dependencies, on somebody's own
 * machine. It needs the internet and nothing else, so the runner's network
 * namespace loses its routes to the attached networks and every private range is
 * black-holed: not the machine, not the containers beside it, not the LAN, not the
 * cloud metadata address. A short-lived sidecar holding `NET_ADMIN` does it from
 * outside; the runner's container never has that capability, so nothing in the job
 * can undo it, `sudo` included.
 */

/** The image the fence runs from, pinned by digest. */
export const RUNNER_FENCE_IMAGE =
    "busybox:1.37.0@sha256:5b0da975d434fb4475a57a353c505122dffbe8b066b7414a3a4391e20bc41028";

/** Public resolvers for a fenced runner: the machine's own is usually an address
 *  on the LAN, which the fence removes. */
export const RUNNER_FENCE_DNS = ["1.1.1.1", "9.9.9.9"] as const;

/** The most processes a contained runner may have at once. */
export const RUNNER_PIDS_LIMIT = 4096;

/** 10/8 goes last, so its presence means all of it ran. Mirrored by the host
 *  daemon (`FENCE_SCRIPT` in `crates/polaris-hostd/src/deploy.rs`), which writes
 *  the sidecar itself on the machine Polaris runs on. */
export const RUNNER_FENCE_SCRIPT =
    "set -e; for net in $(ip -4 route show scope link | cut -d' ' -f1); do ip route del \"$net\"; done; " +
    "for net in 100.64.0.0/10 169.254.0.0/16 172.16.0.0/12 192.168.0.0/16 10.0.0.0/8; do ip route add blackhole \"$net\"; done";

/** An IPv4 address a fence may let through: private, never link-local (cloud
 *  metadata) and never loopback. */
export function isFenceAllowable(address: string): boolean {
    const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(address);
    if (!match || match.slice(1).some((part) => Number(part) > 255)) return false;
    const first = Number(match[1]);
    const second = Number(match[2]);
    return (
        first === 10 ||
        (first === 172 && second >= 16 && second < 32) ||
        (first === 192 && second === 168) ||
        (first === 100 && second >= 64 && second < 128)
    );
}

/** The fence with its exceptions, which go in before the attached network's route
 *  is dropped, while the gateway they go through is still a valid next hop. */
export function runnerFenceScript(allow: readonly string[] = []): string {
    const passes = allow.filter(isFenceAllowable).map((address) => `ip route add ${address}/32 via "$gw"; `);
    if (passes.length === 0) return RUNNER_FENCE_SCRIPT;
    return `gw=$(ip -4 route show default | cut -d' ' -f3); ${passes.join("")}${RUNNER_FENCE_SCRIPT}`;
}

/**
 * What GitHub's machines have and the runner image does not: without `zstd` a job
 * never finds a cache one of those machines saved, and without a compiler a
 * package with a native part does not build. Node is the one the runner brings, for a
 * step that runs a script before setting up its own. Put in while the runner is starting,
 * so no job waits for it, and a mirror that does not answer never costs the runner.
 */
export const RUNNER_TOOLS = [
    "command -v node >/dev/null || sudo -n ln -sf \"$(ls -d /home/runner/externals/node*/bin/node | grep -v alpine | sort -V | tail -n 1)\" /usr/local/bin/node || true",
    "sudo -n timeout 120 sh -c 'apt-get update -qq && apt-get install -y -qq --no-install-recommends zstd xz-utils make g++' >/dev/null 2>&1 || true"
].join("; ");

/**
 * What the runner's own start command waits on before it runs anything: the last
 * route the fence adds, read from the kernel's table (a black hole has no
 * interface, `*`). It gives up after a minute and the runner exits, so a fence
 * that failed means no job rather than an open one.
 */
export const RUNNER_FENCE_WAIT =
    'n=0; until grep -qE "^\\*[[:space:]]+0000000A" /proc/net/route; do n=$((n+1)); ' +
    '[ "$n" -lt 60 ] || { echo "Polaris: the network fence did not come up, so no job was taken" >&2; exit 1; }; sleep 1; done';
