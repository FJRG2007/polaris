/**
 * The AMD and Intel cards in a machine: what they are, how much memory they
 * have, and whether a container can be handed them - what llama.cpp's Vulkan
 * and ROCm builds need to run a model on one instead of on the processor.
 *
 * NVIDIA is read by `nvidia-smi` (`nvidia.ts`) and left out here, so a card is
 * never counted twice. Everything else is read from the kernel rather than a
 * vendor tool, because neither AMD's nor Intel's is installed on most servers:
 *
 * - `/sys/class/drm/card<N>/device/{vendor,device}` - the PCI ids of each card
 *   a kernel driver has taken, and `drm/renderD<N>` beside them: the render
 *   node a container is handed. A card with no driver has neither, and cannot
 *   be used from a container at all, whatever it is.
 * - `mem_info_vram_total` - amdgpu's own figure for the card's memory. Intel's
 *   `xe` driver reports a discrete card's under `tile0/vram0`; `i915` reports
 *   none, so an Arc card on it is known to be discrete but not how large.
 * - `/sys/class/kfd/kfd/topology/nodes/<N>/properties` - each AMD card's
 *   `gfx_target_version`, which says whether the ROCm build was compiled for it.
 * - `lspci -D -nn` - the cards' names, and the cards no driver has taken, so a
 *   server whose card is there but unusable says so instead of saying nothing.
 *
 * One script answers all of it over SSH, as part of a server's probe
 * (`server-probe.ts`), and prints nothing on a machine without `/sys`. The
 * machine Polaris runs on is read from the same files directly
 * (`readLocalDrm`), whose `/sys` is the host's, and turned into the same lines,
 * so one parser reads both.
 *
 * Lines rather than JSON, as the rest of the probe:
 *   drm=<card>,<vendor>,<device>,<vram bytes>,<driver>,<render node>,<render gid>,<pci slot>
 *   kfd=<gfx_target_version>       kfd_dev=1
 *   pcigpu=<lspci -D -nn line>     drm_arch=<uname -m>
 */

/** Most cards a reading keeps, so a strange machine cannot produce an unbounded report. */
export const MAX_DRM_CARDS = 8;

export const DRM_SCRIPT = `if [ -d /sys/class/drm ]; then
for d in /sys/class/drm/card[0-9]*; do
case "\${d##*/}" in *-*) continue ;; esac
[ -r "$d/device/vendor" ] || continue
v=$(cat "$d/device/vendor" 2>/dev/null); i=$(cat "$d/device/device" 2>/dev/null)
m=$(cat "$d/device/mem_info_vram_total" 2>/dev/null || cat "$d/device/tile0/vram0/physical_vram_size_bytes" 2>/dev/null)
k=$(readlink "$d/device/driver" 2>/dev/null); k=\${k##*/}
s=$(readlink -f "$d/device" 2>/dev/null); s=\${s##*/}
r=$(ls "$d/device/drm" 2>/dev/null | grep -m 1 '^renderD')
g=; [ -n "$r" ] && g=$(stat -c %g "/dev/dri/$r" 2>/dev/null)
printf 'drm=%s,%s,%s,%s,%s,%s,%s,%s\\n' "\${d##*/}" "$v" "$i" "$m" "$k" "$r" "$g" "$s"
done | head -n 16
[ -e /dev/kfd ] && printf 'kfd_dev=1\\n'
for n in /sys/class/kfd/kfd/topology/nodes/*/properties; do [ -r "$n" ] && awk '$1 == "gfx_target_version" && $2 != 0 { printf "kfd=%s\\n", $2 }' "$n" 2>/dev/null; done | head -n 16
command -v lspci >/dev/null 2>&1 && lspci -D -nn 2>/dev/null | grep -E '\\[03(00|02|80)\\]' | head -n 16 | while IFS= read -r line; do printf 'pcigpu=%s\\n' "$line"; done
printf 'drm_arch=%s\\n' "$(uname -m 2>/dev/null)"
fi
`;

export type DrmVendor = "amd" | "intel";

/** One AMD or Intel card. */
export interface DrmCard {
    readonly vendor: DrmVendor;
    /** PCI ids, four lowercase hex digits each. */
    readonly vendorId: string;
    readonly deviceId: string;
    readonly name: string;
    /** Its own memory, when the driver reports it. */
    readonly vramBytes: number | null;
    /** Shares the machine's RAM rather than carrying memory of its own. */
    readonly integrated: boolean;
    /** The kernel driver that took it (`amdgpu`, `i915`, `xe`), or null for none. */
    readonly driver: string | null;
    /** `renderD128`..., or null when the card has no render node to hand over. */
    readonly renderNode: string | null;
    /** The group that owns the render node on the host, where it could be read. */
    readonly renderGid: number | null;
    /** `0000:03:00.0`. */
    readonly slot: string | null;
}

export interface DrmReport {
    readonly cards: readonly DrmCard[];
    /** `/dev/kfd` exists: amdgpu's compute interface, which ROCm needs. */
    readonly kfd: boolean;
    /** The AMD cards' ROCm targets, `gfx1100`... */
    readonly gfxTargets: readonly string[];
    /** `x86_64`, `aarch64`..., as `uname -m` says it. */
    readonly arch: string | null;
}

export const EMPTY_DRM_REPORT: DrmReport = { cards: [], kfd: false, gfxTargets: [], arch: null };

const GIB = 1024 ** 3;
/** Below this an AMD card's own memory is the carve-out of an APU, not a card's. */
const APU_VRAM_BYTES = 2 * GIB;

const VENDORS: Record<string, DrmVendor> = { "1002": "amd", "8086": "intel" };

/** `0x1002` or `1002` as four lowercase hex digits, or null. Pure. */
function pciId(value: string | undefined): string | null {
    const match = /^(?:0x)?([0-9a-f]{4})$/i.exec(value?.trim() ?? "");
    return match ? match[1]!.toLowerCase() : null;
}

/**
 * Whether an Intel device id is a discrete card (Arc): DG1, Alchemist (DG2) and
 * Battlemage. Every other Intel display controller is the processor's own. Pure.
 */
export function intelDiscrete(deviceId: string): boolean {
    const id = Number.parseInt(deviceId, 16);
    if (!Number.isFinite(id)) return false;
    return (id >= 0x4905 && id <= 0x4909) || (id >= 0x5690 && id <= 0x56ff) || (id >= 0xe200 && id <= 0xe2ff);
}

/** `gfx_target_version` (major x 10000 + minor x 100 + stepping) as ROCm names it: 90010 is `gfx90a`. Pure. */
export function gfxTarget(version: number): string | null {
    if (!Number.isInteger(version) || version <= 0 || version > 999_999) return null;
    const major = Math.floor(version / 10_000);
    const minor = Math.floor(version / 100) % 100;
    const stepping = version % 100;
    if (minor > 15 || stepping > 15) return null;
    return `gfx${major}${minor.toString(16)}${stepping.toString(16)}`;
}

/** `Advanced Micro Devices, Inc. [AMD/ATI] Navi 31 [Radeon RX 7900 XTX]` as `AMD Radeon RX 7900 XTX`. Pure. */
export function cardName(vendor: DrmVendor, described: string): string {
    const rest = described
        .replace(/^Advanced Micro Devices,? Inc\.?\s*(\[AMD(?:\/ATI)?\])?\s*/i, "")
        .replace(/^Intel Corporation\s*/i, "")
        .trim();
    const product = /\[([^\]]+)\]\s*$/.exec(rest)?.[1]?.trim() ?? rest;
    const brand = vendor === "amd" ? "AMD" : "Intel";
    const name = product.toLowerCase().startsWith(brand.toLowerCase()) ? product : `${brand} ${product}`.trim();
    return name.slice(0, 120);
}

/** A card's name when nothing better is known: its brand and PCI ids. Pure. */
function plainName(vendor: DrmVendor, vendorId: string, deviceId: string): string {
    return `${vendor === "amd" ? "AMD" : "Intel"} [${vendorId}:${deviceId}]`;
}

interface PciGpu {
    readonly slot: string;
    readonly vendorId: string;
    readonly deviceId: string;
    readonly described: string;
}

/** One `lspci -D -nn` line of a display controller, or null. Pure. */
export function parsePciLine(line: string): PciGpu | null {
    const match = /^(\S+)\s+[^[]*\[03(?:00|02|80)\]:\s+(.*?)\s*\[([0-9a-f]{4}):([0-9a-f]{4})\](?:\s+\(rev [0-9a-f]+\))?\s*$/i.exec(line.trim());
    if (!match) return null;
    return { slot: match[1]!.toLowerCase(), described: match[2]!, vendorId: match[3]!.toLowerCase(), deviceId: match[4]!.toLowerCase() };
}

function count(value: string | undefined): number | null {
    const trimmed = value?.trim();
    if (!trimmed || !/^\d{1,16}$/.test(trimmed)) return null;
    const parsed = Number(trimmed);
    return Number.isSafeInteger(parsed) ? parsed : null;
}

function integratedOf(vendor: DrmVendor, deviceId: string, vramBytes: number | null): boolean {
    if (vendor === "amd") return vramBytes === null || vramBytes < APU_VRAM_BYTES;
    return !(vramBytes !== null && vramBytes > 0) && !intelDiscrete(deviceId);
}

/** Read the script's lines out of any output, ignoring every other line. Pure. */
export function parseDrmReport(output: string): DrmReport {
    const cards: DrmCard[] = [];
    const pci: PciGpu[] = [];
    const gfx = new Set<string>();
    let kfd = false;
    let arch: string | null = null;
    for (const raw of output.split("\n")) {
        const line = raw.trim();
        const split = line.indexOf("=");
        if (split < 1) continue;
        const key = line.slice(0, split);
        const value = line.slice(split + 1);
        if (key === "drm" && cards.length < MAX_DRM_CARDS) {
            const [card, vendorRaw, deviceRaw, vram, driver, render, gid, slot] = value.split(",");
            const vendorId = pciId(vendorRaw);
            const deviceId = pciId(deviceRaw);
            const vendor = vendorId ? VENDORS[vendorId] : undefined;
            if (!card || !/^card\d{1,3}$/.test(card) || !vendor || !vendorId || !deviceId) continue;
            const vramBytes = count(vram);
            const node = render?.trim() ?? "";
            const pciSlot = /^[0-9a-f]{4}:[0-9a-f]{2}:[0-9a-f]{2}\.[0-7]$/i.test(slot?.trim() ?? "") ? slot!.trim().toLowerCase() : null;
            if (pciSlot && cards.some((known) => known.slot === pciSlot)) continue;
            const group = count(gid);
            cards.push({
                vendor,
                vendorId,
                deviceId,
                name: plainName(vendor, vendorId, deviceId),
                vramBytes: vramBytes && vramBytes > 0 ? vramBytes : null,
                integrated: integratedOf(vendor, deviceId, vramBytes && vramBytes > 0 ? vramBytes : null),
                driver: /^[a-z0-9_-]{1,32}$/.test(driver?.trim() ?? "") ? driver!.trim() : null,
                renderNode: /^renderD\d{3}$/.test(node) ? node : null,
                renderGid: group !== null && group > 0 && group <= 65_535 ? group : null,
                slot: pciSlot
            });
        } else if (key === "pcigpu" && pci.length < 16) {
            const entry = parsePciLine(value);
            if (entry) pci.push(entry);
        } else if (key === "kfd") {
            const target = gfxTarget(Number(value.trim()));
            if (target && gfx.size < 16) gfx.add(target);
        } else if (key === "kfd_dev") {
            kfd = value.trim() === "1";
        } else if (key === "drm_arch") {
            arch = /^[a-z0-9_]{1,20}$/.test(value.trim()) ? value.trim() : null;
        }
    }
    // Names from lspci, by slot; a card lspci lists that no driver took is kept, unusable.
    const named = cards.map((card) => {
        const entry = card.slot ? pci.find((candidate) => candidate.slot === card.slot) : undefined;
        return entry?.described ? { ...card, name: cardName(card.vendor, entry.described) } : card;
    });
    for (const entry of pci) {
        const vendor = VENDORS[entry.vendorId];
        if (!vendor || named.length >= MAX_DRM_CARDS || named.some((card) => card.slot === entry.slot)) continue;
        named.push({
            vendor,
            vendorId: entry.vendorId,
            deviceId: entry.deviceId,
            name: entry.described ? cardName(vendor, entry.described) : plainName(vendor, entry.vendorId, entry.deviceId),
            vramBytes: null,
            integrated: integratedOf(vendor, entry.deviceId, null),
            driver: null,
            renderNode: null,
            renderGid: null,
            slot: entry.slot
        });
    }
    return { cards: named, kfd, gfxTargets: [...gfx], arch };
}

/** The cards a container can be handed: a driver took them and they have a render node. Pure. */
export function usableCards(report: DrmReport | null | undefined): DrmCard[] {
    return (report?.cards ?? []).filter((card) => card.renderNode !== null && card.driver !== null);
}

/**
 * The machine Polaris runs on, read from `/sys` directly: in a container it is
 * the host's, the same files the script reads over SSH. `/dev` is the
 * container's own, so ROCm's node is known by the KFD directory in `/sys`
 * instead, and the render node's group is not known (null). A card no driver
 * took is found under `/sys/bus/pci` in place of lspci, which a container does
 * not carry. Null where there is no `/sys` (a dev run on macOS or Windows).
 */
export async function readLocalDrm(root = "/sys"): Promise<DrmReport | null> {
    const { readFile, readdir, readlink, access } = await import("node:fs/promises");
    const { basename } = await import("node:path");
    const { arch } = await import("node:os");
    const read = (path: string) => readFile(path, "utf8").then((text) => text.trim()).catch(() => "");
    let entries: string[];
    try {
        entries = await readdir(`${root}/class/drm`);
    } catch {
        return null;
    }
    const lines: string[] = [];
    const slots = new Set<string>();
    for (const card of entries.filter((name) => /^card\d{1,3}$/.test(name)).slice(0, 16)) {
        const device = `${root}/class/drm/${card}/device`;
        const vendor = await read(`${device}/vendor`);
        if (!vendor) continue;
        const [deviceId, vram, xeVram, driver, link, nodes] = await Promise.all([
            read(`${device}/device`),
            read(`${device}/mem_info_vram_total`),
            read(`${device}/tile0/vram0/physical_vram_size_bytes`),
            readlink(`${device}/driver`).catch(() => ""),
            readlink(device).catch(() => ""),
            readdir(`${device}/drm`).catch(() => [] as string[])
        ]);
        const render = nodes.find((name) => /^renderD\d{3}$/.test(name)) ?? "";
        if (link) slots.add(basename(link).toLowerCase());
        lines.push(`drm=${card},${vendor},${deviceId},${vram || xeVram},${driver ? basename(driver) : ""},${render},,${link ? basename(link) : ""}`);
    }
    const kfd = await access(`${root}/class/kfd/kfd`).then(() => true).catch(() => false);
    if (kfd) {
        lines.push("kfd_dev=1");
        const nodes = await readdir(`${root}/class/kfd/kfd/topology/nodes`).catch(() => [] as string[]);
        for (const node of nodes.slice(0, 16)) {
            const properties = await read(`${root}/class/kfd/kfd/topology/nodes/${node}/properties`);
            const version = /^gfx_target_version\s+(\d+)$/m.exec(properties)?.[1];
            if (version && version !== "0") lines.push(`kfd=${version}`);
        }
    }
    // Display controllers no driver took: the same three facts lspci would give, without a name.
    const devices = await readdir(`${root}/bus/pci/devices`).catch(() => [] as string[]);
    for (const slot of devices.slice(0, 512)) {
        if (slots.has(slot.toLowerCase())) continue;
        const klass = await read(`${root}/bus/pci/devices/${slot}/class`);
        if (!/^0x03(00|02|80)/i.test(klass)) continue;
        const [vendor, deviceId] = await Promise.all([read(`${root}/bus/pci/devices/${slot}/vendor`), read(`${root}/bus/pci/devices/${slot}/device`)]);
        const v = pciId(vendor);
        const d = pciId(deviceId);
        if (v && d) lines.push(`pcigpu=${slot} Display controller [${klass.slice(2, 6)}]: [${v}:${d}]`);
    }
    lines.push(`drm_arch=${arch() === "x64" ? "x86_64" : arch() === "arm64" ? "aarch64" : arch()}`);
    return parseDrmReport(lines.join("\n"));
}
