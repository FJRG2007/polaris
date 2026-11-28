/**
 * What this computer can run a model on: RAM, CPU, GPUs with their memory,
 * and the free disk where models are kept (`capabilities.hardware`).
 *
 * The GPUs come from what each vendor's own tools and the operating system
 * report, the sources LM Studio and Ollama's discovery read: `nvidia-smi` for
 * NVIDIA (any OS), the display-adapter registry keys on Windows (whose
 * `HardwareInformation.qwMemorySize` is the real VRAM, unlike WMI's
 * `AdapterRAM`, which stops at 4 GiB), `/sys/class/drm` on Linux, and an
 * Apple-silicon Mac is one unified GPU sharing RAM. Every program is started
 * with an argument array, no shell, and a short timeout; one that is missing
 * or fails simply adds nothing.
 */

import { join } from "node:path";
import { cpus, totalmem } from "node:os";
import { statfs, readdir, readFile } from "node:fs/promises";
import * as models from "../../../../../dashboard/packages/core/src/local-models/index";

type Gpu = models.LocalHardware["gpus"][number];

/** Runs a program with an argument array and answers its stdout, or null. */
export type ReadProgram = (file: string, args: readonly string[]) => Promise<string | null>;

export interface HardwareDeps {
    readonly platform: string;
    readonly arch: string;
    readonly read: ReadProgram;
    readonly readText?: (file: string) => Promise<string | null>;
    readonly list?: (dir: string) => Promise<string[]>;
    readonly freeDisk?: (dir: string) => Promise<number | null>;
    /** Where models are kept, for the free-disk figure. */
    readonly modelsDir: string;
    readonly ramBytes?: number;
    readonly cpu?: { model: string; cores: number; };
}

const MIB = 1024 * 1024;
const PCI_VENDORS: Record<string, Gpu["vendor"]> = { "0x10de": "nvidia", "0x1002": "amd", "0x8086": "intel" };

function vendorOf(name: string): Gpu["vendor"] {
    if (/nvidia|geforce|quadro|tesla|rtx/i.test(name)) return "nvidia";
    if (/\bamd\b|radeon|ati\b/i.test(name)) return "amd";
    if (/intel/i.test(name)) return "intel";
    return "other";
}

const clip = (text: string) => text.trim().slice(0, 120);

/** `nvidia-smi --query-gpu=name,memory.total --format=csv,noheader,nounits`. Pure. */
export function readNvidiaSmi(out: string): Gpu[] {
    return out
        .split(/\r?\n/)
        .map((line) => line.split(",").map((part) => part.trim()))
        .filter((parts) => parts.length >= 2 && parts[0] && /^\d+$/.test(parts[1]!))
        .map(([name, mib]) => ({ vendor: "nvidia" as const, name: clip(name!), vramBytes: Number(mib) * MIB, unified: false }))
        .slice(0, 8);
}

/** `reg query <display class> /s /v HardwareInformation.qwMemorySize` plus
 *  `DriverDesc`: one block per adapter key. Pure. */
export function readWindowsAdapters(out: string): Gpu[] {
    const gpus: Gpu[] = [];
    for (const block of out.split(/\r?\n(?=HKEY_)/)) {
        const name = /DriverDesc\s+REG_SZ\s+(.+)/.exec(block)?.[1];
        const memory = /HardwareInformation\.qwMemorySize\s+REG_QWORD\s+0x([0-9a-f]+)/i.exec(block)?.[1];
        if (!name || !memory) continue;
        gpus.push({ vendor: vendorOf(name), name: clip(name), vramBytes: Number.parseInt(memory, 16), unified: false });
    }
    return gpus.slice(0, 8);
}

const WINDOWS_DISPLAY_CLASS = "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}";

async function linuxGpus(deps: HardwareDeps): Promise<Gpu[]> {
    const list = deps.list ?? (async (dir) => readdir(dir).catch(() => []));
    const text = deps.readText ?? (async (file) => readFile(file, "utf8").catch(() => null));
    const gpus: Gpu[] = [];
    for (const card of (await list("/sys/class/drm")).filter((entry) => /^card\d+$/.test(entry))) {
        const dir = join("/sys/class/drm", card, "device");
        const vendor = PCI_VENDORS[(await text(join(dir, "vendor")))?.trim() ?? ""];
        // NVIDIA's memory comes from nvidia-smi; the kernel reports AMD's.
        if (vendor !== "amd") continue;
        const vram = Number((await text(join(dir, "mem_info_vram_total")))?.trim());
        if (Number.isFinite(vram) && vram > 0) gpus.push({ vendor, name: "AMD Radeon", vramBytes: vram, unified: false });
    }
    return gpus;
}

/** Everything the screen needs to say which models fit. Never throws. */
export async function detectHardware(deps: HardwareDeps): Promise<models.LocalHardware> {
    const ramBytes = deps.ramBytes ?? totalmem();
    const cpuList = cpus();
    const cpu = deps.cpu ?? { model: clip(cpuList[0]?.model ?? "CPU") || "CPU", cores: Math.max(1, cpuList.length) };
    let gpus: Gpu[] = [];
    if (deps.platform === "darwin" && deps.arch === "arm64") {
        const chip = await deps.read("/usr/sbin/sysctl", ["-n", "machdep.cpu.brand_string"]);
        gpus = [{ vendor: "apple", name: clip(chip ?? "Apple silicon") || "Apple silicon", vramBytes: ramBytes, unified: true }];
    } else {
        const smi = await deps.read(deps.platform === "win32" ? "nvidia-smi.exe" : "nvidia-smi", ["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"]);
        gpus = smi ? readNvidiaSmi(smi) : [];
        if (deps.platform === "win32") {
            const reg = await deps.read("reg.exe", ["query", WINDOWS_DISPLAY_CLASS, "/s"]);
            // nvidia-smi is exact for NVIDIA; the registry adds the rest.
            const others = (reg ? readWindowsAdapters(reg) : []).filter((gpu) => gpu.vendor !== "nvidia" || gpus.length === 0);
            gpus = [...gpus, ...others];
        } else if (deps.platform === "linux") gpus = [...gpus, ...(await linuxGpus(deps))];
    }
    const free = await (deps.freeDisk ?? defaultFreeDisk)(deps.modelsDir).catch(() => null);
    const hardware = { cpu, ramBytes, gpus: gpus.slice(0, 8), ...(free !== null ? { freeDiskBytes: free } : {}) };
    const parsed = models.localHardwareSchema.safeParse(hardware);
    return parsed.success ? parsed.data : { cpu: { model: "CPU", cores: 1 }, ramBytes, gpus: [] };
}

/** Free bytes on the volume holding `dir` (or its nearest existing parent). */
export async function defaultFreeDisk(dir: string): Promise<number | null> {
    let at = dir;
    for (let i = 0; i < 20; i++) {
        try {
            const info = await statfs(at);
            return Number(info.bavail) * Number(info.bsize);
        } catch {
            const parent = join(at, "..");
            if (parent === at) return null;
            at = parent;
        }
    }
    return null;
}
