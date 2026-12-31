/**
 * Which files of an official llama.cpp release a computer runs, and where they
 * are. Nothing is pinned here: the build and every SHA-256 come from GitHub's
 * release list, read by the dashboard (`llamaOfferSchema`), and the desktop
 * accepts a file only when it is one of these names.
 */

export type LlamaDevice = "cuda" | "vulkan" | "metal" | "cpu";

export interface LlamaCandidate {
    readonly device: LlamaDevice;
    /** The program's archive first, then the libraries unpacked over it. */
    readonly files: readonly string[];
}

/** Newest first; upstream builds 12.4 for Windows x64 only. */
const CUDA = ["13.5", "12.4"] as const;

/** Every way to run `build` on this computer, best first; empty where upstream publishes none. */
export function llamaCandidates(
    build: string,
    platform: string,
    arch: string,
    gpus: readonly string[]
): LlamaCandidate[] {
    if (arch !== "x64" && arch !== "arm64") return [];
    if (platform === "darwin") {
        const device = arch === "arm64" ? "metal" : "cpu";
        return [{ device, files: [`llama-${build}-bin-macos-${arch}.tar.gz`] }];
    }
    if (platform !== "win32" && platform !== "linux") return [];
    const windows = platform === "win32";
    const nvidia = gpus.includes("nvidia");
    const graphics = nvidia || gpus.includes("amd") || gpus.includes("intel");
    const system = windows ? "win" : "ubuntu";
    const suffix = windows ? "zip" : "tar.gz";
    const out: LlamaCandidate[] = [];
    if (nvidia) {
        const versions = !windows || arch === "arm64" ? CUDA.slice(0, 1) : CUDA;
        for (const cuda of versions) {
            const libraries = windows ? "cudart-llama" : `cudart-llama-${build}`;
            out.push({
                device: "cuda",
                files: [
                    `llama-${build}-bin-${system}-cuda-${cuda}-${arch}.${suffix}`,
                    `${libraries}-bin-${system}-cuda-${cuda}-${arch}.${suffix}`
                ]
            });
        }
    }
    if (graphics)
        out.push({ device: "vulkan", files: [`llama-${build}-bin-${system}-vulkan-${arch}.${suffix}`] });
    const plain = windows ? `${system}-cpu-${arch}` : `${system}-${arch}`;
    out.push({ device: "cpu", files: [`llama-${build}-bin-${plain}.${suffix}`] });
    return out;
}

/** The official address of one release file. */
export function llamaFileUrl(build: string, name: string): string {
    return `https://github.com/ggml-org/llama.cpp/releases/download/${build}/${name}`;
}

/** The memory llama.cpp says it took, from what it wrote while loading. Pure. */
export function bufferBytes(output: string): number | undefined {
    let mib = 0;
    for (const found of output.matchAll(/buffer size\s*=\s*([\d.]+) MiB/g)) mib += Number(found[1]);
    return mib > 0 ? Math.round(mib * 1024 * 1024) : undefined;
}
