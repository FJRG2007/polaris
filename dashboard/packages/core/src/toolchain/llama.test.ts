import { describe, expect, it } from "vitest";
import { LLAMA_BUILD, llamaFlavor, resolveLlamaDownload } from "./llama.js";

describe("llama-server pins", () => {
    it("picks the fastest build each machine's cards can use", () => {
        expect(llamaFlavor("win32", "x64", ["nvidia"])).toBe("cuda");
        expect(llamaFlavor("win32", "x64", ["amd"])).toBe("vulkan");
        expect(llamaFlavor("linux", "x64", ["intel"])).toBe("vulkan");
        expect(llamaFlavor("linux", "x64", [])).toBe("cpu");
        expect(llamaFlavor("darwin", "arm64", ["apple"])).toBe("metal");
        expect(llamaFlavor("linux", "arm64", ["nvidia"])).toBe("cpu");
        expect(llamaFlavor("freebsd", "x64", [])).toBeNull();
    });

    it("pins every archive to the release and a SHA-256, the CUDA runtime beside the CUDA build", () => {
        for (const [platform, arch, flavor] of [
            ["win32", "x64", "cuda"],
            ["win32", "x64", "vulkan"],
            ["win32", "x64", "cpu"],
            ["win32", "arm64", "cpu"],
            ["darwin", "arm64", "metal"],
            ["darwin", "x64", "cpu"],
            ["linux", "x64", "cuda"],
            ["linux", "x64", "vulkan"],
            ["linux", "x64", "cpu"],
            ["linux", "arm64", "cpu"]
        ] as const) {
            const download = resolveLlamaDownload(platform, arch, flavor)!;
            expect(download.url.startsWith(`https://github.com/ggml-org/llama.cpp/releases/download/${LLAMA_BUILD}/`)).toBe(true);
            expect(download.sha256).toMatch(/^[a-f0-9]{64}$/);
            expect(download.version).toBe(`${LLAMA_BUILD}-${flavor}`);
            expect((download.extras ?? []).length).toBe(flavor === "cuda" ? 1 : 0);
            for (const extra of download.extras ?? []) expect(extra.sha256).toMatch(/^[a-f0-9]{64}$/);
        }
        expect(resolveLlamaDownload("darwin", "arm64", "cuda")).toBeNull();
    });
});
