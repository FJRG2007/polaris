import { describe, expect, it } from "vitest";
import * as hardware from "@/main/runner/hardware";

const GIB = 1024 ** 3;

describe("hardware", () => {
    it("reads nvidia-smi's CSV", () => {
        expect(hardware.readNvidiaSmi("NVIDIA GeForce RTX 4070, 12282\r\nbad line\n")).toEqual([
            { vendor: "nvidia", name: "NVIDIA GeForce RTX 4070", vramBytes: 12282 * 1024 * 1024, unified: false }
        ]);
    });

    it("reads the real VRAM from the display-adapter registry keys", () => {
        const out = [
            "HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0000",
            "    DriverDesc    REG_SZ    AMD Radeon RX 7900 XTX",
            "    HardwareInformation.qwMemorySize    REG_QWORD    0x600000000",
            "",
            "HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0000\\Settings",
            "    Foo    REG_SZ    bar"
        ].join("\r\n");
        expect(hardware.readWindowsAdapters(out)).toEqual([{ vendor: "amd", name: "AMD Radeon RX 7900 XTX", vramBytes: 24 * GIB, unified: false }]);
    });

    it("counts an Apple-silicon Mac as one unified GPU", async () => {
        const found = await hardware.detectHardware({
            platform: "darwin",
            arch: "arm64",
            read: async () => "Apple M3 Pro\n",
            modelsDir: "/tmp/models",
            freeDisk: async () => 100 * GIB,
            ramBytes: 36 * GIB,
            cpu: { model: "Apple M3 Pro", cores: 12 }
        });
        expect(found).toEqual({
            cpu: { model: "Apple M3 Pro", cores: 12 },
            ramBytes: 36 * GIB,
            gpus: [{ vendor: "apple", name: "Apple M3 Pro", vramBytes: 36 * GIB, unified: true }],
            freeDiskBytes: 100 * GIB
        });
    });

    it("adds an AMD card from sysfs on Linux and nothing when tools are missing", async () => {
        const files: Record<string, string> = {
            "/sys/class/drm/card0/device/vendor": "0x1002\n",
            "/sys/class/drm/card0/device/mem_info_vram_total": `${16 * GIB}\n`
        };
        const found = await hardware.detectHardware({
            platform: "linux",
            arch: "x64",
            read: async () => null,
            list: async () => ["card0", "card0-DP-1", "renderD128"],
            readText: async (file) => files[file.replace(/\\/g, "/")] ?? null,
            modelsDir: "/tmp/models",
            freeDisk: async () => null,
            ramBytes: 32 * GIB,
            cpu: { model: "Ryzen", cores: 16 }
        });
        expect(found.gpus).toEqual([{ vendor: "amd", name: "AMD Radeon", vramBytes: 16 * GIB, unified: false }]);
        expect(found.freeDiskBytes).toBeUndefined();
    });
});
