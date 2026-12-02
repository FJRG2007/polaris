/**
 * AMD and Intel cards, read from the kernel: what `/sys/class/drm`, KFD's
 * topology and lspci say on real machines, read into vendor, memory, render
 * node and ROCm target; the script that prints them, run against a sysfs tree
 * laid out like a real one; the machine Polaris runs on read from the same
 * files; and what the fit estimate and the server's hardware make of them.
 */

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import * as drm from "@/lib/gpu/drm";
import { machineDrm, recordMachineDrm, resetDrmReadings } from "@/lib/gpu/drm-live";
import { parseProbe, PROBE } from "@/lib/server-probe";
import { serverHardware } from "@/lib/polar/server-models/rows";
import * as fit from "@/lib/polar/local-models/fit";

const GIB = 1024 ** 3;

/** A workstation: an Intel iGPU beside an RX 7900 XTX, both with drivers, as the script prints them. */
const WORKSTATION = [
    "drm=card0,0x8086,0xa780,,i915,renderD128,110,0000:00:02.0",
    "drm=card1,0x1002,0x744c,25753026560,amdgpu,renderD129,110,0000:03:00.0",
    "kfd_dev=1",
    "kfd=110000",
    "pcigpu=0000:00:02.0 VGA compatible controller [0300]: Intel Corporation Raptor Lake-S GT1 [UHD Graphics 770] [8086:a780] (rev 04)",
    "pcigpu=0000:03:00.0 VGA compatible controller [0300]: Advanced Micro Devices, Inc. [AMD/ATI] Navi 31 [Radeon RX 7900 XT/7900 XTX/7900M] [1002:744c] (rev c8)",
    "drm_arch=x86_64"
].join("\n");

describe("reading the kernel's cards", () => {
    it("reads each AMD and Intel card: vendor, memory, render node, group and name", () => {
        const report = drm.parseDrmReport(WORKSTATION);
        expect(report.kfd).toBe(true);
        expect(report.gfxTargets).toEqual(["gfx1100"]);
        expect(report.arch).toBe("x86_64");
        expect(report.cards).toEqual([
            {
                vendor: "intel",
                vendorId: "8086",
                deviceId: "a780",
                name: "Intel UHD Graphics 770",
                vramBytes: null,
                integrated: true,
                driver: "i915",
                renderNode: "renderD128",
                renderGid: 110,
                slot: "0000:00:02.0"
            },
            {
                vendor: "amd",
                vendorId: "1002",
                deviceId: "744c",
                name: "AMD Radeon RX 7900 XT/7900 XTX/7900M",
                vramBytes: 25_753_026_560,
                integrated: false,
                driver: "amdgpu",
                renderNode: "renderD129",
                renderGid: 110,
                slot: "0000:03:00.0"
            }
        ]);
        expect(drm.usableCards(report)).toHaveLength(2);
    });

    it("leaves NVIDIA to nvidia-smi, and a server's BMC display, a connector and a stray line out", () => {
        const report = drm.parseDrmReport(
            [
                "drm=card0,0x10de,0x2684,,nvidia,renderD128,44,0000:01:00.0",
                "drm=card1,0x1a03,0x2000,,ast,,,0000:05:00.0",
                "drm=card1-HDMI-A-1,0x1002,0x744c,,amdgpu,,,",
                "drm=card9,0x1002,zzzz,,amdgpu,renderD130,,0000:09:00.0",
                "drm=../../etc,0x1002,0x744c,,amdgpu,renderD130,,",
                "gpu=0, GPU-1, 3, 100, 24564, 40, 30, RTX 4090",
                "pcigpu=0000:05:00.0 VGA compatible controller [0300]: ASPEED Technology, Inc. ASPEED Graphics Family [1a03:2000] (rev 41)"
            ].join("\n")
        );
        expect(report.cards).toEqual([]);
        expect(report.kfd).toBe(false);
    });

    it("tells an APU and an iGPU from a card with memory of its own", () => {
        const report = drm.parseDrmReport(
            [
                // A Ryzen 7840U: 512 MiB carved out of RAM.
                "drm=card0,0x1002,0x15bf,536870912,amdgpu,renderD128,,0000:c4:00.0",
                // An Arc A770 on i915, which reports no memory: discrete by its id.
                "drm=card1,0x8086,0x56a0,,i915,renderD129,,0000:03:00.0",
                // A Battlemage card on xe, which does.
                "drm=card2,0x8086,0xe20b,12884901888,xe,renderD130,,0000:04:00.0"
            ].join("\n")
        );
        expect(report.cards.map((card) => [card.vendor, card.integrated, card.vramBytes])).toEqual([
            ["amd", true, 536_870_912],
            ["intel", false, null],
            ["intel", false, 12 * GIB]
        ]);
        expect(drm.intelDiscrete("56a0")).toBe(true);
        expect(drm.intelDiscrete("a780")).toBe(false);
        expect(drm.intelDiscrete("e20b")).toBe(true);
    });

    it("keeps a card lspci lists that no driver took, with no render node to hand over", () => {
        const report = drm.parseDrmReport(
            "pcigpu=0000:03:00.0 VGA compatible controller [0300]: Advanced Micro Devices, Inc. [AMD/ATI] Navi 21 [Radeon RX 6800/6800 XT / 6900 XT] [1002:73bf] (rev c1)\ndrm_arch=x86_64"
        );
        expect(report.cards).toHaveLength(1);
        expect(report.cards[0]).toMatchObject({ vendor: "amd", name: "AMD Radeon RX 6800/6800 XT / 6900 XT", driver: null, renderNode: null, integrated: true });
        expect(drm.usableCards(report)).toEqual([]);
    });

    it("names ROCm's targets as ROCm does", () => {
        expect(drm.gfxTarget(110000)).toBe("gfx1100");
        expect(drm.gfxTarget(90010)).toBe("gfx90a");
        expect(drm.gfxTarget(90402)).toBe("gfx942");
        expect(drm.gfxTarget(110501)).toBe("gfx1151");
        expect(drm.gfxTarget(120001)).toBe("gfx1201");
        expect(drm.gfxTarget(100300)).toBe("gfx1030");
        expect(drm.gfxTarget(0)).toBeNull();
        expect(drm.gfxTarget(Number.NaN)).toBeNull();
        expect(drm.parseDrmReport("kfd=110000\nkfd=110000\nkfd=0\nkfd=junk").gfxTargets).toEqual(["gfx1100"]);
    });

    it("names a card from lspci's line, without its vendor's legal name", () => {
        expect(drm.parsePciLine("0000:00:02.0 VGA compatible controller [0300]: Intel Corporation DG2 [Arc A770] [8086:56a0] (rev 08)")).toEqual({
            slot: "0000:00:02.0",
            described: "Intel Corporation DG2 [Arc A770]",
            vendorId: "8086",
            deviceId: "56a0"
        });
        expect(drm.cardName("intel", "Intel Corporation DG2 [Arc A770]")).toBe("Intel Arc A770");
        expect(drm.cardName("amd", "Advanced Micro Devices, Inc. [AMD/ATI] Phoenix1")).toBe("AMD Phoenix1");
        expect(drm.parsePciLine("0000:00:1f.3 Audio device [0403]: Intel Corporation [8086:7ad0]")).toBeNull();
    });

    it("is bounded however much a machine prints", () => {
        const many = Array.from({ length: 40 }, (_, index) => `drm=card${index},0x1002,0x744c,25753026560,amdgpu,renderD${128 + index},,0000:${(index + 16).toString(16)}:00.0`).join("\n");
        expect(drm.parseDrmReport(many).cards).toHaveLength(drm.MAX_DRM_CARDS);
    });
});

/** A sysfs and /dev laid out like a real machine's, under one root. */
function fakeMachine(root: string): void {
    const write = (path: string, text: string) => {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), text);
    };
    const pci = "sys/devices/pci0000:00/0000:00:01.0/0000:03:00.0";
    write(`${pci}/vendor`, "0x1002\n");
    write(`${pci}/device`, "0x744c\n");
    write(`${pci}/class`, "0x030000\n");
    write(`${pci}/mem_info_vram_total`, "25753026560\n");
    mkdirSync(join(root, `${pci}/drm/renderD128`), { recursive: true });
    mkdirSync(join(root, `${pci}/drm/card0`), { recursive: true });
    mkdirSync(join(root, "sys/bus/pci/drivers/amdgpu"), { recursive: true });
    symlinkSync(join(root, "sys/bus/pci/drivers/amdgpu"), join(root, `${pci}/driver`));
    mkdirSync(join(root, "sys/class/drm/card0"), { recursive: true });
    symlinkSync(join(root, pci), join(root, "sys/class/drm/card0/device"));
    // A connector, which is not a card.
    mkdirSync(join(root, "sys/class/drm/card0-DP-1"), { recursive: true });
    write("sys/class/kfd/kfd/topology/nodes/0/properties", "cpu_cores_count 16\ngfx_target_version 0\n");
    write("sys/class/kfd/kfd/topology/nodes/1/properties", "simd_count 192\ngfx_target_version 110000\n");
    mkdirSync(join(root, "sys/bus/pci/devices"), { recursive: true });
    symlinkSync(join(root, pci), join(root, "sys/bus/pci/devices/0000:03:00.0"));
    // An undriven Intel card, only on the bus.
    const lone = "sys/devices/pci0000:00/0000:00:02.0";
    write(`${lone}/vendor`, "0x8086\n");
    write(`${lone}/device`, "0x56a0\n");
    write(`${lone}/class`, "0x030000\n");
    symlinkSync(join(root, lone), join(root, "sys/bus/pci/devices/0000:00:02.0"));
    write("dev/dri/renderD128", "");
    write("dev/kfd", "");
}

describe("the machine's own cards", () => {
    let root = "";
    afterEach(() => {
        if (root) rmSync(root, { recursive: true, force: true });
        root = "";
    });

    it.skipIf(process.platform === "win32")("are printed by the probe's script from a real-shaped sysfs", () => {
        root = mkdtempSync(join(tmpdir(), "polaris-drm-"));
        fakeMachine(root);
        // The same script, pointed at the fake tree instead of the real one.
        const script = drm.DRM_SCRIPT.replaceAll("/sys/", `${root}/sys/`).replaceAll("/dev/", `${root}/dev/`);
        const output = execFileSync("sh", ["-c", script], { encoding: "utf8" });
        const report = drm.parseDrmReport(output);
        expect(report.cards).toHaveLength(1);
        expect(report.cards[0]).toMatchObject({ vendor: "amd", deviceId: "744c", vramBytes: 25_753_026_560, driver: "amdgpu", renderNode: "renderD128", slot: "0000:03:00.0", integrated: false });
        // The render node's group as stat read it; group 0 (root's, as here) is never handed over.
        expect(output).toMatch(/^drm=card0,0x1002,0x744c,25753026560,amdgpu,renderD128,\d+,0000:03:00\.0$/m);
        expect(output).not.toContain("card0-DP-1");
        expect(report.kfd).toBe(true);
        expect(report.gfxTargets).toEqual(["gfx1100"]);
        expect(report.arch).toMatch(/^[a-z0-9_]+$/);
    });

    it.skipIf(process.platform === "win32")("are read from /sys directly on the machine Polaris runs on", async () => {
        root = mkdtempSync(join(tmpdir(), "polaris-drm-"));
        fakeMachine(root);
        const report = await drm.readLocalDrm(join(root, "sys"));
        expect(report).not.toBeNull();
        expect(report!.cards.map((card) => [card.vendor, card.driver, card.renderNode, card.renderGid, card.slot])).toEqual([
            ["amd", "amdgpu", "renderD128", null, "0000:03:00.0"],
            ["intel", null, null, null, "0000:00:02.0"]
        ]);
        expect(report!.cards[1]!.name).toBe("Intel [8086:56a0]");
        expect(report!.kfd).toBe(true);
        expect(report!.gfxTargets).toEqual(["gfx1100"]);
        expect(drm.usableCards(report)).toHaveLength(1);
    });

    it("are nothing where there is no /sys", async () => {
        expect(await drm.readLocalDrm(join(tmpdir(), "polaris-no-such-root"))).toBeNull();
    });
});

describe("the server's probe", () => {
    it("carries the script and reads its lines apart from the rest", () => {
        expect(PROBE).toContain(drm.DRM_SCRIPT);
        const metrics = parseProbe(`os=Ubuntu 24.04 LTS\nmem_total=68719476736\n${WORKSTATION}\n`);
        expect(metrics.os).toBe("Ubuntu 24.04 LTS");
        expect(metrics.drm?.cards).toHaveLength(2);
        expect(metrics.drm?.gfxTargets).toEqual(["gfx1100"]);
    });

    it("is held per machine until it stops answering", () => {
        resetDrmReadings();
        const report = drm.parseDrmReport(WORKSTATION);
        recordMachineDrm("host-1", report, 1_000);
        expect(machineDrm("host-1", 2_000)).toBe(report);
        expect(machineDrm("host-1", 1_000 + 11 * 60_000)).toBeNull();
        recordMachineDrm("host-1", report, 1_000);
        recordMachineDrm("host-1", drm.EMPTY_DRM_REPORT, 2_000);
        expect(machineDrm("host-1", 2_000)).toBeNull();
    });
});

describe("the server's hardware and its fit", () => {
    const sample = { memTotalBytes: 64 * GIB, diskTotalBytes: 1000 * GIB, diskUsedBytes: 100 * GIB };
    const hardware = serverHardware(sample, [], drm.parseDrmReport(WORKSTATION))!;

    it("lists the AMD and Intel cards beside NVIDIA's, an iGPU with no memory of its own", () => {
        expect(hardware.gpus).toEqual([
            { vendor: "intel", name: "Intel UHD Graphics 770", vramBytes: 0, unified: true },
            { vendor: "amd", name: "AMD Radeon RX 7900 XT/7900 XTX/7900M", vramBytes: 25_753_026_560, unified: false }
        ]);
        expect(serverHardware(sample, [])!.gpus).toEqual([]);
    });

    it("counts the AMD card for llama.cpp, and not for Ollama, whose container never gets it", () => {
        expect(fit.gpuBudgetFor(hardware, "llamacpp")).toEqual({ bytes: Math.round(25_753_026_560 * 0.9), bandwidth: 250 });
        expect(fit.gpuBudgetFor(hardware, "ollama")).toEqual({ bytes: 0, bandwidth: 0 });
        expect(fit.engineHardware(hardware, "ollama").gpus).toEqual([]);
        const model = { weightsBytes: 8 * GIB, paramsB: 14, context: 8192 };
        expect(fit.estimateLoad(model, hardware, "llamacpp").placement).toBe("gpu");
        expect(fit.estimateLoad(model, hardware, "ollama").placement).toBe("cpu");
        expect(fit.estimateLoad(model, hardware).placement).toBe("cpu");
        expect(fit.memoryCeiling(hardware, "llamacpp")).toBeGreaterThan(fit.memoryCeiling(hardware, "ollama"));
    });

    it("counts a discrete Intel card for llama.cpp, an iGPU as the processor", () => {
        const arc = { ...hardware, gpus: [{ vendor: "intel" as const, name: "Intel Arc B580", vramBytes: 12 * GIB, unified: false }] };
        expect(fit.gpuBudgetFor(arc, "llamacpp").bytes).toBe(Math.round(12 * GIB * 0.9));
        const igpu = { ...hardware, gpus: [{ vendor: "intel" as const, name: "Intel UHD Graphics 770", vramBytes: 0, unified: true }] };
        expect(fit.gpuBudgetFor(igpu, "llamacpp")).toEqual({ bytes: 0, bandwidth: 0 });
        // ...but leaves its layers alone: llama.cpp still gets the card.
        expect(fit.clampLoadParams({ gpuLayers: 20 }, { hardware: igpu, trainedContext: null, layers: 40, fit: null, engine: "llamacpp" }).notes).not.toContain("no-gpu");
        expect(fit.clampLoadParams({ gpuLayers: 20 }, { hardware: igpu, trainedContext: null, layers: 40, fit: null }).notes).toContain("no-gpu");
    });

    it("keeps NVIDIA's cards counted for both engines as before", () => {
        const nvidia = { ...hardware, gpus: [{ vendor: "nvidia" as const, name: "RTX 4090", vramBytes: 24 * GIB, unified: false }] };
        expect(fit.gpuBudgetFor(nvidia, "ollama")).toEqual({ bytes: Math.round(24 * GIB * 0.9), bandwidth: 250 });
        expect(fit.gpuBudgetFor(nvidia, "llamacpp")).toEqual(fit.gpuBudgetFor(nvidia, "ollama"));
    });
});
