/**
 * One throwaway virtual machine per job, on Incus - the engine the Virtual
 * machines app drives. Every script here runs as root on the server, over the
 * login Polaris already has, and takes its secrets on stdin.
 *
 * The isolation is set from outside the machine: a bridge of its own, an nftables
 * table that lets it reach the internet and nothing private (not the server, not
 * the LAN, not cloud metadata), and port isolation between the machines. A job is
 * root inside its machine, so nothing that matters is configured in there.
 */

import { runnerMemoryBudget, type MachineResources, type RunnerLimitChoice, type RunnerPriority } from "./runners.js";

export const VM_NETWORK = "polarisci0";
export const VM_PROFILE = "polaris-ci";
/** Stamped on every job's machine; the sweep removes only what carries it. */
export const VM_LABEL_KEY = "user.polaris.runner";
/** The label a new virtual-machine pool registers with, apart from the container
 *  pools' so a job that needs a machine never lands in a container. */
export const VM_DEFAULT_LABEL = "polaris-vm";
export const VM_BASE_IMAGE = "images:ubuntu/24.04/cloud";
/** Bumped when what goes into the image changes. */
const VM_IMAGE_RECIPE = 2;
/** The image is rebuilt behind the jobs once it is this old, for OS updates. */
const VM_IMAGE_MAX_DAYS = 7;
/** A machine that outlives this switches itself off and is deleted, whatever
 *  happened to Polaris. The reconciler stops a job long before. */
const VM_DEADMAN_MINUTES = 24 * 60;
const STATE = "/var/lib/polaris-ci";
/** The control group low priority machines are moved into. */
const VM_CGROUP = "polaris-ci-low";

/** Whether a server can run these machines, or the one thing that stops it. */
export const VM_SUPPORT = ["ready", "noKvm", "noRoot", "unsupportedOs", "local"] as const;
export type VmSupport = (typeof VM_SUPPORT)[number];

/** The sentence for each refusal, said in the reader's words by the screen. */
export const VM_REFUSALS: Readonly<Record<Exclude<VmSupport, "ready">, string>> = {
    noKvm: "This server cannot run virtual machines: its processor virtualization (KVM) is off or not available. A rented virtual server needs nested virtualization turned on by the provider.",
    noRoot: "The Polaris login on this server cannot administer it, which virtual machines need. Add the server again with a login that can.",
    unsupportedOs: "Polaris cannot set up virtual machines on this system. It can on Ubuntu 24.04 or later, Debian 13 or later, Fedora and Arch.",
    local: "Virtual machines are not available on the machine Polaris itself runs on. Add a server under Servers and pick it here."
};

export const VM_PREPARING = "Polaris is preparing the virtual machine image on this server. Jobs start once it is ready, usually within fifteen minutes.";
export const VM_SETUP_FAILED = "Polaris could not set up virtual machines on this server. It tries again in half an hour.";
export const VM_NO_MEMORY = "This server does not have enough free memory for another virtual machine right now.";

export interface RunnerVmLimits {
    readonly cpus: number;
    readonly memoryMb: number;
    readonly diskGb: number;
}

const GB = 1024 ** 3;

/** What each machine of a pool gets. Unless fixed, the pool takes at most half
 *  the processors and memory, down to the least a virtual machine boots a job
 *  with. The disk is thin: only what a job writes is used. */
export function runnerVmLimits(
    resources: MachineResources,
    maxConcurrent: number,
    chosen: RunnerLimitChoice = {}
): RunnerVmLimits {
    const slots = Math.max(1, maxConcurrent);
    const autoCpus = resources.cpus > 0 ? Math.min(4, Math.max(1, Math.floor(resources.cpus / 2 / slots))) : 2;
    const share = Math.floor(runnerMemoryBudget(resources) / slots / (1024 * 1024));
    const autoMemory = resources.memoryBytes > 0 ? Math.min(16384, Math.max(4096, share)) : 4096;
    const cpus = chosen.cpus ? Math.min(chosen.cpus, resources.cpus || chosen.cpus) : autoCpus;
    const memoryMb = chosen.memoryMb ? Math.max(2048, chosen.memoryMb) : autoMemory;
    return { cpus, memoryMb, diskGb: 80 };
}

/** How many machines at once the server is worth: 4 GB of memory, 2 processors
 *  and 30 GB of free disk each, past what is left to the server. */
export function estimateVmCapacity(resources: MachineResources): number {
    const limits = [8];
    if (resources.cpus > 0) limits.push(Math.floor(resources.cpus / 2));
    if (resources.memoryBytes > 0) limits.push(Math.floor((resources.memoryBytes - 2 * GB) / (4 * GB)));
    if (resources.diskFreeBytes) limits.push(Math.floor((resources.diskFreeBytes - 10 * GB) / (30 * GB)));
    return Math.max(0, Math.min(...limits));
}

/** Lines the probe prints about virtual machines; runs unprivileged. */
export const VM_PROBE_SCRIPT = `if [ -c /dev/kvm ]; then echo kvm=yes; else echo kvm=no; fi
if [ "$(id -u)" = 0 ] || sudo -n true >/dev/null 2>&1; then echo vmroot=yes; else echo vmroot=no; fi
if command -v incus >/dev/null 2>&1; then echo incus=yes; else echo incus=no; fi
( . /etc/os-release 2>/dev/null; echo "os=$ID"; echo "oslike=$ID_LIKE"; echo "osversion=$VERSION_ID" )`;

/** The distributions whose own packages carry Incus. Mirrors the Virtual
 *  machines app's `installCommand`, which core may not import; a test holds the
 *  two to the same answers. */
export function incusPackaged(id: string, like: string, version: string): boolean {
    const number = Number.parseFloat(version);
    const ids = [id.toLowerCase(), ...like.toLowerCase().split(/\s+/)];
    if (ids[0] === "ubuntu" && number >= 24.04) return true;
    if (ids[0] === "debian" && number >= 13) return true;
    return ids.includes("fedora") || ids.includes("arch");
}

/** What the probe's lines amount to. */
export function vmSupport(read: (key: string) => string): VmSupport {
    if (read("platform") !== "linux") return "unsupportedOs";
    if (read("kvm") !== "yes") return "noKvm";
    if (read("vmroot") !== "yes") return "noRoot";
    if (read("incus") === "yes") return "ready";
    return incusPackaged(read("os"), read("oslike"), read("osversion")) ? "ready" : "unsupportedOs";
}

export function vmImageAlias(runnerSha256: string): string {
    return `polaris-runner-${runnerSha256.slice(0, 12)}-r${VM_IMAGE_RECIPE}`;
}

const PRIVATE_NETS = "0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10, 127.0.0.0/8, 169.254.0.0/16, 172.16.0.0/12, 192.168.0.0/16, 198.18.0.0/15, 224.0.0.0/4, 240.0.0.0/4";

/**
 * The fence around the bridge. Replaced whole in one transaction. A `drop` here
 * holds whatever else the server's firewall accepts; the iptables lines after it
 * only let the bridge out past a firewall that refuses forwarding by default
 * (a container engine or ufw), and can never undo a drop above.
 */
export const VM_FIREWALL_SCRIPT = `nft -f - <<'POLARIS_NFT'
table inet polaris_ci
delete table inet polaris_ci
table inet polaris_ci {
    chain forward {
        type filter hook forward priority -10; policy accept;
        iifname "${VM_NETWORK}" meta nfproto ipv6 drop
        iifname "${VM_NETWORK}" ip daddr { ${PRIVATE_NETS} } drop
        oifname "${VM_NETWORK}" ct state new drop
    }
    chain input {
        type filter hook input priority -10; policy accept;
        iifname "${VM_NETWORK}" meta nfproto ipv4 udp dport { 53, 67 } accept
        iifname "${VM_NETWORK}" meta nfproto ipv4 tcp dport 53 accept
        iifname "${VM_NETWORK}" drop
    }
}
POLARIS_NFT
if command -v iptables >/dev/null 2>&1; then
    allow() { chain=$1; shift; iptables -w -C "$chain" "$@" -j ACCEPT 2>/dev/null || iptables -w -I "$chain" "$@" -j ACCEPT 2>/dev/null || true; }
    for chain in FORWARD DOCKER-USER; do
        iptables -w -S "$chain" >/dev/null 2>&1 || continue
        allow "$chain" -i ${VM_NETWORK}
        allow "$chain" -o ${VM_NETWORK} -m conntrack --ctstate RELATED,ESTABLISHED
    done
    allow INPUT -i ${VM_NETWORK} -p udp -m multiport --dports 53,67
fi`;

/** What goes into the image every job boots from. */
const PROVISION = `set -eu
export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y --no-install-recommends docker.io docker-buildx docker-compose-v2 git git-lfs gh curl wget jq unzip zip zstd xz-utils rsync python3 build-essential ca-certificates sudo
id runner >/dev/null 2>&1 || useradd -m -s /bin/bash runner
usermod -aG docker runner
printf 'runner ALL=(ALL) NOPASSWD:ALL\\n' > /etc/sudoers.d/runner
chmod 440 /etc/sudoers.d/runner
curl -fsSL --retry 3 -o /tmp/runner.tgz "$RUNNER_URL"
printf '%s  %s\\n' "$RUNNER_SHA" /tmp/runner.tgz | sha256sum -c -
mkdir -p /opt/actions-runner
tar xzf /tmp/runner.tgz -C /opt/actions-runner
rm /tmp/runner.tgz
/opt/actions-runner/bin/installdependencies.sh
chown -R runner:runner /opt/actions-runner
apt-get clean
cloud-init clean --logs
truncate -s 0 /etc/machine-id`;

export interface VmImageInput {
    readonly alias: string;
    /** From GitHub's release, checked before use. */
    readonly url: string;
    readonly sha256: string;
}

const quote = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`;

/** Install Incus when missing, make the bridge and profile, and build the image.
 *  Long, so it runs in the background and leaves its outcome in the state folder. */
export function vmSetupScript(input: VmImageInput): string {
    return `set -eu
if ! command -v incus >/dev/null 2>&1; then
    . /etc/os-release
    case "$ID $ID_LIKE" in
        *fedora*) dnf install -y incus ;;
        *arch*) pacman -S --noconfirm --needed incus ;;
        *) DEBIAN_FRONTEND=noninteractive apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y incus nftables ;;
    esac
    systemctl enable --now incus.socket >/dev/null 2>&1 || true
fi
[ -n "$(incus storage list -f csv)" ] || incus admin init --auto
POOL=$(incus storage list -f csv | cut -d, -f1 | grep -x default || incus storage list -f csv | head -n 1 | cut -d, -f1)
incus network show ${VM_NETWORK} >/dev/null 2>&1 || incus network create ${VM_NETWORK} ipv4.address=auto ipv4.nat=true ipv6.address=none
incus profile show ${VM_PROFILE} >/dev/null 2>&1 || incus profile create ${VM_PROFILE}
# Added only when missing: removing a device would unplug it from running jobs.
incus profile device get ${VM_PROFILE} eth0 network >/dev/null 2>&1 || incus profile device add ${VM_PROFILE} eth0 nic network=${VM_NETWORK} name=eth0 security.port_isolation=true security.mac_filtering=true security.ipv4_filtering=true
incus profile device get ${VM_PROFILE} root pool >/dev/null 2>&1 || incus profile device add ${VM_PROFILE} root disk path=/ pool="$POOL"
${VM_FIREWALL_SCRIPT}
BUILD=polaris-ci-build
incus delete -f "$BUILD" >/dev/null 2>&1 || true
trap 'incus delete -f "$BUILD" >/dev/null 2>&1 || true' EXIT
incus launch ${VM_BASE_IMAGE} "$BUILD" --vm -p ${VM_PROFILE} -c limits.cpu=2 -c limits.memory=4GiB -c boot.autostart=false -d root,size=20GiB
n=0; until incus exec "$BUILD" -- true >/dev/null 2>&1; do n=$((n+1)); [ "$n" -lt 150 ] || exit 1; sleep 2; done
incus exec "$BUILD" -- cloud-init status --wait >/dev/null 2>&1 || true
incus exec "$BUILD" --env RUNNER_URL=${quote(input.url)} --env RUNNER_SHA=${quote(input.sha256)} -- sh -c ${quote(PROVISION)}
incus stop "$BUILD"
incus publish "$BUILD" --alias ${input.alias} --reuse
incus image list -f csv -c l | grep '^polaris-runner-' | cut -d, -f1 | grep -vx ${input.alias} | while read -r old; do incus image delete "$old" || true; done
touch ${STATE}/${input.alias}`;
}

/**
 * Run on every pass before a machine is started. Puts the fence up, starts the
 * background setup when the image is missing or old, and answers one word:
 * `ready`, `preparing` or `failed`.
 */
export function vmPrepareScript(input: VmImageInput): string {
    return `set -u
umask 077
mkdir -p ${STATE}
have=no
if command -v incus >/dev/null 2>&1 && incus image alias list -f csv 2>/dev/null | grep -q '^${input.alias},' && incus profile show ${VM_PROFILE} >/dev/null 2>&1; then
    have=yes
    { ${VM_FIREWALL_SCRIPT}
    } >/dev/null 2>&1 || { echo failed; exit 0; }
fi
building=no
if [ -f ${STATE}/build.pid ] && kill -0 "$(cat ${STATE}/build.pid)" 2>/dev/null; then building=yes; fi
stale=no
if [ "$have" = no ] || [ -n "$(find ${STATE}/${input.alias} -mtime +${VM_IMAGE_MAX_DAYS} 2>/dev/null)" ]; then stale=yes; fi
recent=$(find ${STATE}/failed -mmin -30 2>/dev/null)
if [ "$stale" = yes ] && [ "$building" = no ] && [ -z "$recent" ]; then
    rm -f ${STATE}/failed
    printf '%s\\n' ${quote(vmSetupScript(input))} > ${STATE}/setup.sh
    nohup sh -c 'sh ${STATE}/setup.sh > ${STATE}/setup.log 2>&1 || touch ${STATE}/failed' >/dev/null 2>&1 </dev/null &
    printf '%s' "$!" > ${STATE}/build.pid
    building=yes
fi
if [ "$have" = yes ]; then echo ready; elif [ "$building" = yes ]; then echo preparing; else echo failed; fi`;
}

/**
 * Put a booted machine's process behind everything else on the server. Nice alone
 * only weighs threads inside one control group, so it also gets a group of its
 * own with the smallest weight. Each step is best effort: a kernel without one of
 * them still runs the job.
 */
export function vmYieldScript(): string {
    return `pid=$(incus info "$N" 2>/dev/null </dev/null | awk '$1 == "PID:" {print $2}')
if [ -n "$pid" ]; then
    CG=/sys/fs/cgroup/${VM_CGROUP}
    mkdir -p "$CG" 2>/dev/null || true
    { echo 1 > "$CG"/cpu.weight; } 2>/dev/null || true
    { echo "default 1" > "$CG"/io.weight; } 2>/dev/null || true
    { echo "$pid" > "$CG"/cgroup.procs; } 2>/dev/null || true
    { echo 500 > /proc/"$pid"/oom_score_adj; } 2>/dev/null || true
    for task in /proc/"$pid"/task/*; do
        renice -n 19 -p "\${task##*/}" >/dev/null 2>&1 || true
        ionice -c3 -p "\${task##*/}" >/dev/null 2>&1 || true
    done
fi`;
}

export interface VmStartInput {
    readonly name: string;
    readonly priority: RunnerPriority;
    readonly alias: string;
    readonly limits: RunnerVmLimits;
}

/** Boot a fresh machine and hand it the runner. Stdin carries three lines: the
 *  registration, the guard and the environment, the last two base64. */
export function vmStartScript(input: VmStartInput): string {
    const { name, alias, limits, priority } = input;
    const boot = `set -eu
umask 077
IFS= read -r JIT < /run/polaris.in
GUARD=$(sed -n 2p /run/polaris.in)
ENVB=$(sed -n 3p /run/polaris.in)
rm -f /run/polaris.in
cd /opt/actions-runner
printf '%s' "$GUARD" | base64 -d > polaris-guard.sh
printf 'ACTIONS_RUNNER_HOOK_JOB_STARTED=/opt/actions-runner/polaris-guard.sh\\n' > .env
printf '%s' "$ENVB" | base64 -d >> .env
chown runner:runner polaris-guard.sh .env
chmod 700 polaris-guard.sh
printf 'ACTIONS_RUNNER_INPUT_JITCONFIG=%s\\n' "$JIT" > /run/polaris.env
: > /var/log/polaris-runner.log
chown runner /var/log/polaris-runner.log
shutdown -P +${VM_DEADMAN_MINUTES} >/dev/null 2>&1
systemd-run --collect --unit=polaris-runner --uid=runner --gid=runner --working-directory=/opt/actions-runner -p EnvironmentFile=/run/polaris.env -p StandardOutput=append:/var/log/polaris-runner.log -p StandardError=append:/var/log/polaris-runner.log /opt/actions-runner/run.sh >/dev/null 2>&1`;
    return `set -eu
N=${quote(name)}
fail() { incus delete -f "$N" >/dev/null 2>&1 || true; echo "$1" >&2; exit 1; }
free=$(awk '/^MemAvailable:/ {print int($2 / 1024)}' /proc/meminfo)
[ "$free" -ge ${limits.memoryMb + 1024} ] || { echo ${quote(VM_NO_MEMORY)} >&2; exit 1; }
nft list table inet polaris_ci >/dev/null 2>&1 || { echo "the network fence is not up, so no machine was started" >&2; exit 1; }
incus delete -f "$N" >/dev/null 2>&1 || true
incus launch ${alias} "$N" --vm --ephemeral -p ${VM_PROFILE} -c limits.cpu=${limits.cpus} -c limits.memory=${limits.memoryMb}MiB -c boot.autostart=false -c ${VM_LABEL_KEY}=1 -d root,size=${limits.diskGb}GiB >/dev/null 2>&1 </dev/null || fail "the virtual machine would not start"
n=0; until incus exec "$N" -- true >/dev/null 2>&1 </dev/null; do n=$((n+1)); [ "$n" -lt 90 ] || fail "the virtual machine did not finish booting"; sleep 2; done
incus exec "$N" -- sh -c 'umask 077; cat > /run/polaris.in' || fail "the machine would not take the runner's configuration"
incus exec "$N" -- sh -c ${quote(boot)} </dev/null || fail "the runner would not start in the machine"
${priority === "low" ? vmYieldScript() : ":"}
printf '%s' "$N"`;
}

/** Prints `alive` while the machine runs its runner. An engine that will not
 *  answer is read as alive: a job is never killed on a guess. */
export function vmAliveScript(name: string): string {
    return `s=$(incus list -f csv -c ns) || { echo alive; exit 0; }
printf '%s\\n' "$s" | grep -qx ${quote(`${name},RUNNING`)} || exit 0
u=$(incus exec ${quote(name)} -- systemctl is-active polaris-runner 2>/dev/null </dev/null)
case "$u" in inactive|failed) ;; *) echo alive ;; esac`;
}

/** The job's record between two boundary lines, the log's tail, then the machine is destroyed. */
export function vmReapScript(name: string, factsFile: string, boundary: string): string {
    return `N=${quote(name)}
facts=$(incus exec "$N" -- cat /opt/actions-runner/${quote(factsFile)} 2>/dev/null </dev/null || true)
[ -z "$facts" ] || printf '%s\\n%s\\n%s\\n' ${quote(boundary)} "$facts" ${quote(boundary)}
incus exec "$N" -- tail -c 2000 /var/log/polaris-runner.log 2>/dev/null </dev/null || true
incus delete -f "$N" >/dev/null 2>&1 || true`;
}

/** Destroy every job machine no live runner accounts for. */
export function vmSweepScript(live: readonly string[]): string {
    const keep = live.filter((name) => /^polaris-[a-z0-9-]+$/.test(name)).join(" ");
    return `command -v incus >/dev/null 2>&1 || exit 0
incus list ${VM_LABEL_KEY}=1 -f csv -c n 2>/dev/null | while read -r n; do
    case " ${keep} " in *" $n "*) ;; *) incus delete -f "$n" >/dev/null 2>&1 </dev/null || true ;; esac
done`;
}
