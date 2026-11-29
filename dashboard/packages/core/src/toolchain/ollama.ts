/**
 * The Ollama release Polaris installs on a person's computer for local models
 * (`local-install`), pinned like the rest of the toolchain: the vendor's own
 * portable archive from its GitHub release, checked against the SHA-256
 * GitHub records for the asset before it is unpacked.
 *
 * The portable archive is what the vendor's Linux script and Windows
 * standalone zip ship, and runs from any directory as `ollama serve`, so it
 * needs no admin rights and no installer window on any OS. An AMD GPU gets the
 * vendor's ROCm library pack unpacked over it. Hashes are GitHub's asset
 * digests for v0.40.16 (`gh api repos/ollama/ollama/releases/tags/v0.40.16`).
 */

import type { ToolchainDownload, ToolchainTool } from "./index.js";

export const OLLAMA_VERSION = "0.40.16";
const BASE = `https://github.com/ollama/ollama/releases/download/v${OLLAMA_VERSION}/`;

type Pin = { file: string; sha256: string };

const FILES: Record<string, Pin & { rocm?: Pin }> = {
    "win32-x64": {
        file: "ollama-windows-amd64.zip",
        sha256: "50fcf5ad54277f2fa5d173ebfc93bcb017adbc0c9ef2314daabc96ca9e6aa64e",
        rocm: { file: "ollama-windows-amd64-rocm.zip", sha256: "0daf19f77f678a02264b5fa398d6988dece19832ca1682f1f7b8f81450d1f574" }
    },
    "win32-arm64": { file: "ollama-windows-arm64.zip", sha256: "86d2b329cae3125684ff29b506623710b68e1393f679594f1c6aa267beac31c2" },
    "darwin-x64": { file: "ollama-darwin.tgz", sha256: "a743717494315da7cd352982b805f6b992d4b4452ca117fd5fbf86c4ee46fca0" },
    "darwin-arm64": { file: "ollama-darwin.tgz", sha256: "a743717494315da7cd352982b805f6b992d4b4452ca117fd5fbf86c4ee46fca0" },
    "linux-x64": {
        file: "ollama-linux-amd64.tar.zst",
        sha256: "87bfafb2acbc89b2e6a1be0a9043de6aa75fb450696f86bc426e65fc448f788d",
        rocm: { file: "ollama-linux-amd64-rocm.tar.zst", sha256: "50ba6b7d9f4ae9b143c5c20496bf82be597dab0a06a50276b637e22150226f9b" }
    },
    "linux-arm64": { file: "ollama-linux-arm64.tar.zst", sha256: "e45b8e6dcb86cb9f3057396351655079c9a4879b4ced2678c9350d375dcbc224" }
};

/** The download for this machine, or null where the vendor ships none. Every
 *  archive is unpacked by the system `tar`, which reads zip, gzip and zstd. */
export function resolveOllamaDownload(platform: string, arch: string, amdGpu: boolean): ToolchainDownload | null {
    const pin = FILES[`${platform}-${arch}`];
    if (!pin) return null;
    const win = platform === "win32";
    return {
        tool: "ollama" as ToolchainTool,
        version: OLLAMA_VERSION,
        url: `${BASE}${pin.file}`,
        archive: "tar",
        sha256: pin.sha256,
        binDirs: [],
        command: win ? "ollama.exe" : "bin/ollama",
        ...(amdGpu && pin.rocm ? { extras: [{ url: `${BASE}${pin.rocm.file}`, sha256: pin.rocm.sha256 }] } : {})
    };
}

/** Where the binary may sit in an unpacked archive: the Windows zip and the
 *  macOS archive keep it at the top, the Linux archive under `bin/`. */
export function ollamaCommandCandidates(platform: string): string[] {
    return platform === "win32" ? ["ollama.exe", "bin/ollama.exe"] : ["bin/ollama", "ollama"];
}
