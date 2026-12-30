/**
 * What Polaris asks a server about itself, and how it reads the answer.
 *
 * Kept apart from the SSH and database work in `server-metrics-service` for one
 * practical reason: this half has no dependencies, so the script can be printed
 * and run against a real machine, and the parser can be exercised against real
 * output, without standing up Prisma or a connection.
 *
 * Everything here is best effort. A machine without `docker`, without `/proc`, or
 * with a `ps` that refuses the flags still answers with the fields it could fill
 * in - a server is not unreachable because one number is missing, and a panel that
 * says "unknown" for one value beats one that says nothing for all of them.
 */

import { MEMINFO_KEYS, memoryBreakdown, memoryUsed, type MemoryBreakdown, type MemoryFigures } from "@/lib/memory-breakdown";
import { GPU_SCRIPT, parseGpuReport, type GpuReport } from "./gpu/nvidia";
import { DRM_SCRIPT, parseDrmReport, type DrmReport } from "./gpu/drm";

/** Consumers are ranked and cut here rather than in the UI, so the session carries
 *  a screenful instead of every process on a busy machine. */
const CONSUMER_LIMIT = 8;

/** One counted network interface's counters since it came up. */
export interface NetInterfaceReading {
    readonly name: string;
    readonly rx: number;
    readonly tx: number;
}

/** One thing running on the server, and what it is costing. */
export interface ServerConsumer {
    readonly name: string;
    /** A container the engine knows about, or an ordinary process. */
    readonly kind: "container" | "process";
    readonly cpuPercent: number | null;
    readonly memoryBytes: number | null;
}

export interface ServerMetrics {
    /** As the machine words it: "Ubuntu 24.04.1 LTS", "macOS 15.3". */
    readonly os: string | null;
    readonly kernel: string | null;
    readonly cpuCount: number | null;
    /** One-minute load average. Divided by `cpuCount` it is the number a person
     *  actually wants, which the UI does rather than the probe. */
    readonly loadAverage: number | null;
    readonly memoryTotalBytes: number | null;
    readonly memoryUsedBytes: number | null;
    readonly diskTotalBytes: number | null;
    readonly diskUsedBytes: number | null;
    /**
     * What every real interface on the machine has moved since it booted, added
     * up. A counter, not a rate: the reader turns it into one by differencing two
     * readings, which is the only way a single command can answer "how much
     * traffic" without sitting on the connection for a second.
     *
     * Loopback is left out - a container talking to the database beside it is not
     * the machine's traffic, and on a busy box it dwarfs what actually crossed the
     * network.
     */
    /** What holds the memory. Null off Linux, absent from a reading taken before
     *  it was read. */
    readonly memory?: MemoryBreakdown | null;
    readonly netRxBytes: number | null;
    readonly netTxBytes: number | null;
    /** The same counters per interface, for a reader that follows each one on its
     *  own. Absent from a reading taken before interfaces were listed. */
    readonly netInterfaces?: readonly NetInterfaceReading[];
    /** Heaviest first. Containers and processes ranked together, because the
     *  question is what is eating the machine, not what kind of thing it is. */
    readonly consumers: readonly ServerConsumer[];
    /** The machine's NVIDIA cards and the processes on them. Absent from a
     *  reading taken before cards were read, empty on a machine without one. */
    readonly gpu?: GpuReport;
    /** The machine's AMD and Intel cards, and whether a container can be handed
     *  them. Absent from a reading taken before they were read. */
    readonly drm?: DrmReport;
    /** The machine's default gateway (IPv4) and its MAC, when it could see them.
     *  Absent from a reading taken before gateways were read. */
    readonly gateway?: string | null;
    readonly gatewayMac?: string | null;
    readonly probedAt: string;
}

/**
 * The probe. Written as one script rather than a series of commands so the whole
 * report costs a single exec, and emitting `key=value` lines rather than JSON
 * because a shell that has to quote JSON correctly on both Linux and macOS is a
 * shell that will eventually emit something unparseable.
 */
export const PROBE = `
emit() { [ -n "$2" ] && printf '%s=%s\\n' "$1" "$2"; }

if [ -r /etc/os-release ]; then
    . /etc/os-release 2>/dev/null || true
    emit os "\${PRETTY_NAME:-\${NAME:-}}"
elif command -v sw_vers >/dev/null 2>&1; then
    emit os "$(sw_vers -productName 2>/dev/null) $(sw_vers -productVersion 2>/dev/null)"
else
    emit os "$(uname -s 2>/dev/null)"
fi

emit kernel "$(uname -r 2>/dev/null)"

if command -v nproc >/dev/null 2>&1; then
    emit cpus "$(nproc 2>/dev/null)"
elif command -v sysctl >/dev/null 2>&1; then
    emit cpus "$(sysctl -n hw.ncpu 2>/dev/null)"
fi

if [ -r /proc/loadavg ]; then
    emit load "$(cut -d' ' -f1 /proc/loadavg 2>/dev/null)"
elif command -v sysctl >/dev/null 2>&1; then
    # "{ 1.20 1.30 1.40 }" - the first number is the one-minute average.
    emit load "$(sysctl -n vm.loadavg 2>/dev/null | awk '{ print \$2 }')"
fi

if [ -r /proc/meminfo ]; then
    # Available, not free: free counts the page cache as gone, which reports a
    # healthy machine as nearly out of memory. The other lines say what holds the
    # rest (lib/memory-breakdown).
    awk '/^(MemTotal|MemAvailable|MemFree|Buffers|Cached|SReclaimable|SUnreclaim|Shmem|AnonPages|KernelStack|PageTables|HugePages_Total|Hugepagesize):/ {
        sub(":", "", \$1)
        printf "mem_%s=%.0f\\n", \$1, (\$1 == "HugePages_Total" ? \$2 : \$2 * 1024) }' /proc/meminfo
    # ZFS keeps its cache outside the page cache, and MemAvailable does not
    # count what of it would be given back.
    awk '\$1 == "size" || \$1 == "c_min" { printf "arc_%s=%.0f\\n", \$1, \$3 }' /proc/spl/kstat/zfs/arcstats 2>/dev/null
    ps -e -o rss=,comm= 2>/dev/null \\
        | awk '\$2 ~ /^(qemu|kvm$|VBoxHeadless|firecracker|cloud-hyperv)/ { sum += \$1 } END { if (sum) printf "vm_rss=%.0f\\n", sum * 1024 }'
elif command -v sysctl >/dev/null 2>&1; then
    emit mem_MemTotal "$(sysctl -n hw.memsize 2>/dev/null)"
    emit mem_MemAvailable "$(vm_stat 2>/dev/null | awk '
        /page size of/ { size = \$8 }
        /Pages free/ { free = \$3 }
        /Pages inactive/ { inactive = \$3 }
        END { if (size) printf "%.0f", (free + inactive) * size }')"
fi

DISK=$(df -k / 2>/dev/null | awk 'NR == 2 { print \$2 " " \$3 }')
emit disk_total "$(echo "\$DISK" | awk '{ print \$1 * 1024 }')"
emit disk_used "$(echo "\$DISK" | awk '{ print \$2 * 1024 }')"

# Columns are: <name>: rx_bytes ...7 more... tx_bytes. Printed as integers
# because awk writes a large sum in scientific notation, which parses to a
# number nobody can difference against the next reading.
#
# Only interfaces that carry the machine's own traffic are counted. A container's
# veth pair and the bridge it hangs off repeat bytes that also cross the uplink,
# and a tunnel (WireGuard, tun) repeats them once more inside the uplink's
# packets. Worse, a veth vanishes with its container, so a total that includes
# them falls on every deploy - and a fall in a counter reads as a restart. Each
# counted interface is also printed on its own line, so the reader can follow
# each one and a disappearing interface takes nothing with it.
if [ -r /proc/net/dev ]; then
    awk 'NR > 2 { sub(":", " "); name = \$1
            if (name == "lo" || name ~ /^(veth|docker|br-|virbr|cni|flannel|cali|vxlan|kube-|tunl|weave|podman|lxc|wg|tailscale|tun|tap|zt)/) next
            rx += \$2; tx += \$10; counted = 1
            printf "netif=%s\\t%.0f\\t%.0f\\n", name, \$2, \$10 }
        END { if (counted) printf "net_rx=%.0f\\nnet_tx=%.0f\\n", rx, tx }' /proc/net/dev
fi

# The default gateway and its hardware address, for the Router app's sites: a
# server's way out is a router, and the MAC tells one router from another at the
# same address in another house. Linux first, then the BSD spelling (macOS).
GW=$(ip -4 route show default 2>/dev/null | awk '\$1 == "default" && \$2 == "via" { print \$3; exit }')
[ -n "\$GW" ] || GW=$(route -n get default 2>/dev/null | awk '\$1 == "gateway:" { print \$2; exit }')
case "\$GW" in
    ""|*[!0-9.]*) ;;
    *)
        emit gateway "\$GW"
        emit gateway_mac "$({ ip neigh show "\$GW" 2>/dev/null; arp -n "\$GW" 2>/dev/null; } \\
            | awk '{ for (i = 1; i <= NF; i++) if (\$i ~ /^[0-9a-fA-F]+:[0-9a-fA-F]+:[0-9a-fA-F]+:[0-9a-fA-F]+:[0-9a-fA-F]+:[0-9a-fA-F]+\$/) { print tolower(\$i); exit } }')"
        ;;
esac

if command -v docker >/dev/null 2>&1; then
    docker stats --no-stream --format '{{.Name}}\\t{{.CPUPerc}}\\t{{.MemUsage}}' 2>/dev/null \\
        | head -${CONSUMER_LIMIT} \\
        | while IFS= read -r line; do printf 'container=%s\\n' "\$line"; done
fi

# Two spellings: GNU ps takes --sort, BSD ps (macOS) takes -r for the same thing.
{ ps -eo pcpu,rss,comm --sort=-pcpu 2>/dev/null || ps -A -o pcpu,rss,comm -r 2>/dev/null; } \\
    | awk 'NR > 1 && NR <= ${CONSUMER_LIMIT} + 1 { printf "process=%s\\t%s\\t%s\\n", \$1, \$2, \$3 }'

${GPU_SCRIPT}
${DRM_SCRIPT}`;

/** The lines `DRM_SCRIPT` prints, read by `parseDrmReport` rather than as fields. */
const DRM_KEYS = new Set(["drm", "kfd", "kfd_dev", "pcigpu", "drm_arch"]);

/** Turn the probe's lines into the report, ignoring anything it did not recognize. */
export function parseProbe(output: string): ServerMetrics {
    const fields = new Map<string, string>();
    const consumers: ServerConsumer[] = [];
    const netInterfaces: NetInterfaceReading[] = [];

    for (const line of output.split("\n")) {
        const separator = line.indexOf("=");
        if (separator < 1) continue;
        const key = line.slice(0, separator).trim();
        const value = line.slice(separator + 1).trim();
        if (!value) continue;
        if (key === "gpu" || key === "gpuproc") continue;
        if (DRM_KEYS.has(key)) continue;
        if (key === "netif") {
            const reading = netInterface(value);
            if (reading) netInterfaces.push(reading);
            continue;
        }
        if (key === "container" || key === "process") {
            const consumer =
                key === "container" ? containerConsumer(value) : processConsumer(value);
            if (consumer) consumers.push(consumer);
            continue;
        }
        fields.set(key, value);
    }

    const memory: MemoryFigures = {
        ...Object.fromEntries(MEMINFO_KEYS.map((key) => [key, numberOf(fields.get(`mem_${key}`))])),
        arcSize: numberOf(fields.get("arc_size")),
        arcMin: numberOf(fields.get("arc_c_min")),
        vmRss: numberOf(fields.get("vm_rss"))
    };
    return {
        os: fields.get("os") ?? null,
        kernel: fields.get("kernel") ?? null,
        cpuCount: numberOf(fields.get("cpus")),
        loadAverage: numberOf(fields.get("load")),
        memoryTotalBytes: memory.MemTotal ?? null,
        memoryUsedBytes: memoryUsed(memory),
        memory: memoryBreakdown(memory),
        diskTotalBytes: numberOf(fields.get("disk_total")),
        diskUsedBytes: numberOf(fields.get("disk_used")),
        netRxBytes: numberOf(fields.get("net_rx")),
        netTxBytes: numberOf(fields.get("net_tx")),
        netInterfaces,
        consumers: rank(consumers),
        gpu: parseGpuReport(output),
        drm: parseDrmReport(output),
        gateway: ipv4Of(fields.get("gateway")),
        gatewayMac: macOf(fields.get("gateway_mac")),
        probedAt: new Date().toISOString()
    };
}

/** `eth0<TAB>rx<TAB>tx`, as the probe prints each counted interface. */
function netInterface(value: string): NetInterfaceReading | null {
    const [name, rx, tx] = value.split("\t");
    const received = numberOf(rx);
    const sent = numberOf(tx);
    if (!name || received === null || sent === null) return null;
    return { name, rx: received, tx: sent };
}

/** `name<TAB>12.34%<TAB>128MiB / 1.94GiB`, as `docker stats` formats it. */
function containerConsumer(value: string): ServerConsumer | null {
    const [name, cpu, memory] = value.split("\t");
    if (!name) return null;
    return {
        name,
        kind: "container",
        cpuPercent: numberOf(cpu?.replace("%", "")),
        memoryBytes: memorySize(memory?.split("/")[0]?.trim())
    };
}

/** `pcpu<TAB>rss<TAB>comm`, where rss is in KiB on both `ps` dialects. */
function processConsumer(value: string): ServerConsumer | null {
    const [cpu, rss, name] = value.split("\t");
    if (!name) return null;
    const resident = numberOf(rss);
    return {
        name,
        kind: "process",
        cpuPercent: numberOf(cpu),
        memoryBytes: resident === null ? null : resident * 1024
    };
}

/** Heaviest first, by CPU and then by memory, cut to what a panel can show. */
function rank(consumers: ServerConsumer[]): ServerConsumer[] {
    return consumers
        .sort(
            (a, b) =>
                (b.cpuPercent ?? 0) - (a.cpuPercent ?? 0) ||
                (b.memoryBytes ?? 0) - (a.memoryBytes ?? 0)
        )
        .slice(0, CONSUMER_LIMIT);
}

const UNITS: Record<string, number> = {
    b: 1,
    kb: 1000,
    kib: 1024,
    mb: 1000 ** 2,
    mib: 1024 ** 2,
    gb: 1000 ** 3,
    gib: 1024 ** 3,
    tb: 1000 ** 4,
    tib: 1024 ** 4
};

/** "128MiB" into bytes. Docker writes the unit onto the number, and which unit it
 *  picks depends on the size, so both spellings of every scale are accepted. */
function memorySize(value: string | undefined): number | null {
    if (!value) return null;
    const match = /^([0-9]+(?:\.[0-9]+)?)\s*([a-zA-Z]+)?$/.exec(value);
    if (!match) return null;
    const amount = Number(match[1]);
    if (!Number.isFinite(amount)) return null;
    return Math.round(amount * (UNITS[(match[2] ?? "b").toLowerCase()] ?? 1));
}

/** A number the machine printed, or null - never NaN, which formats as "NaN". */
function numberOf(value: string | undefined): number | null {
    if (value === undefined || value === "") return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
}

const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

/** An IPv4 address the machine printed, or null for anything else. */
function ipv4Of(value: string | undefined): string | null {
    return value !== undefined && IPV4.test(value) ? value : null;
}

/** A MAC the machine printed, zero-padded ("0:1b:..." on macOS), or null. */
function macOf(value: string | undefined): string | null {
    const parts = value?.toLowerCase().split(":") ?? [];
    if (parts.length !== 6 || !parts.every((part) => /^[0-9a-f]{1,2}$/.test(part))) return null;
    const mac = parts.map((part) => part.padStart(2, "0")).join(":");
    return mac === "00:00:00:00:00:00" ? null : mac;
}
