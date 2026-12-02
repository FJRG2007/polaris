/**
 * The llama.cpp release Polaris installs on a person's computer to run a GGUF
 * model with `llama-server` (`local-runtime`), pinned like Ollama: the
 * project's own prebuilt archive from its GitHub release (built by its CI in
 * ggml-org/llama.cpp), checked against the SHA-256 GitHub records for the
 * asset before it is unpacked. Hashes are GitHub's asset digests for b12927
 * (`gh api repos/ggml-org/llama.cpp/releases/tags/b12927`).
 *
 * One build per kind of card, the fastest each machine can use: CUDA for
 * NVIDIA (with the CUDA runtime pack beside it, so no CUDA install is needed),
 * Vulkan for AMD and Intel cards, Metal (built in) on a Mac, the CPU build
 * otherwise. Each build has a version directory of its own, so a computer
 * that gains a card gets the right build next to the old one.
 */

import type { GpuVendor } from "../local-models/index.js";
import type { ToolchainDownload, ToolchainTool } from "./index.js";

export const LLAMA_BUILD = "b12927";
const BASE = `https://github.com/ggml-org/llama.cpp/releases/download/${LLAMA_BUILD}/`;

export type LlamaFlavor = "cpu" | "cuda" | "vulkan" | "metal";
type Pin = { file: string; sha256: string };
type Builds = Partial<Record<LlamaFlavor, Pin & { extra?: Pin }>>;

const FILES: Record<string, Builds> = {
    "win32-x64": {
        cpu: { file: `llama-${LLAMA_BUILD}-bin-win-cpu-x64.zip`, sha256: "b69818710c098cb5bc8ea523916e9ea655d7247c1bd16a37853af6f81d5e018d" },
        vulkan: { file: `llama-${LLAMA_BUILD}-bin-win-vulkan-x64.zip`, sha256: "c46118e5519f1b5f3718f6326cf3fb68bfc1b7e0dfd103ee70ace4a95f086ad8" },
        cuda: {
            file: `llama-${LLAMA_BUILD}-bin-win-cuda-12.4-x64.zip`,
            sha256: "bad5f0ebf0f6fd9001dc61514dc7136289e0542d2b64c9acae6c76720ba48c0a",
            extra: { file: "cudart-llama-bin-win-cuda-12.4-x64.zip", sha256: "8c79a9b226de4b3cacfd1f83d24f962d0773be79f1e7b75c6af4ded7e32ae1d6" }
        }
    },
    "win32-arm64": {
        cpu: { file: `llama-${LLAMA_BUILD}-bin-win-cpu-arm64.zip`, sha256: "697f40e5176c9473041ba7fc942ab7414909fba6764c13ac2127c6b0dd86dcec" }
    },
    "darwin-arm64": {
        metal: { file: `llama-${LLAMA_BUILD}-bin-macos-arm64.tar.gz`, sha256: "6a1ddb4b73d89569138a81ac04e4646621cc12fb4484753f78f6b7069be965ab" }
    },
    "darwin-x64": {
        cpu: { file: `llama-${LLAMA_BUILD}-bin-macos-x64.tar.gz`, sha256: "9b0909fcc6bd82867dad2e351d76d5bf2a01e9c8a0161c5a5f312c8ce64931f9" }
    },
    "linux-x64": {
        cpu: { file: `llama-${LLAMA_BUILD}-bin-ubuntu-x64.tar.gz`, sha256: "fcd6eb9f13aec787d1e506a8e6425abd08c97f38096faec8c537fdcee06146a0" },
        vulkan: { file: `llama-${LLAMA_BUILD}-bin-ubuntu-vulkan-x64.tar.gz`, sha256: "7959777443f8832b4975dcebcec267599b1bfbbf9b23aaa7ff3cbd69f5078107" },
        cuda: {
            file: `llama-${LLAMA_BUILD}-bin-ubuntu-cuda-12.8-x64.tar.gz`,
            sha256: "b03d9d0cb931a462c0c73a4dc994e213c9b2914bffee912fd5e7b33a6c983d7a",
            extra: { file: `cudart-llama-${LLAMA_BUILD}-bin-ubuntu-cuda-12.8-x64.tar.gz`, sha256: "df450cd839ebe2608d0c0a3d60bc4c0e5dc467272d9e1248544f4b7f23f093c6" }
        }
    },
    "linux-arm64": {
        cpu: { file: `llama-${LLAMA_BUILD}-bin-ubuntu-arm64.tar.gz`, sha256: "39c6fb238b92aba5976bc45dd99b75805c2f80a0b16998bdac2407fbb15a43ab" }
    }
};

/** The fastest build this machine's cards can use, of those published for it. Pure. */
export function llamaFlavor(platform: string, arch: string, vendors: readonly GpuVendor[]): LlamaFlavor | null {
    const builds = FILES[`${platform}-${arch}`];
    if (!builds) return null;
    if (builds.metal) return "metal";
    if (vendors.includes("nvidia") && builds.cuda) return "cuda";
    if ((vendors.includes("amd") || vendors.includes("intel") || vendors.includes("nvidia")) && builds.vulkan) return "vulkan";
    return builds.cpu ? "cpu" : null;
}

/** The download for this machine and flavor, or null where none is published.
 *  Unpacked by the system `tar`, which reads zip and gzip. */
export function resolveLlamaDownload(platform: string, arch: string, flavor: LlamaFlavor): ToolchainDownload | null {
    const pin = FILES[`${platform}-${arch}`]?.[flavor];
    if (!pin) return null;
    return {
        tool: "llama-server" as ToolchainTool,
        version: `${LLAMA_BUILD}-${flavor}`,
        url: `${BASE}${pin.file}`,
        archive: "tar",
        sha256: pin.sha256,
        binDirs: [],
        command: llamaCommandCandidates(platform)[0]!,
        ...(pin.extra ? { extras: [{ url: `${BASE}${pin.extra.file}`, sha256: pin.extra.sha256 }] } : {})
    };
}

/** Where the binary sits once unpacked: at the top (the Windows zips keep it
 *  there, and the toolchain lifts the macOS and Linux archives' single
 *  `llama-<build>/` folder), else in that folder. */
export function llamaCommandCandidates(platform: string): string[] {
    return platform === "win32" ? ["llama-server.exe", `llama-${LLAMA_BUILD}/llama-server.exe`] : ["llama-server", `llama-${LLAMA_BUILD}/llama-server`];
}

/** The directories its libraries may sit in, for the loader path: the CUDA
 *  runtime pack unpacks beside the binary or under its own `llama-<build>/`. */
export function llamaLibraryDirs(): string[] {
    return [".", `llama-${LLAMA_BUILD}`];
}
