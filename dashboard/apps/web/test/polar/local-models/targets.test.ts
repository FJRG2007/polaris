/**
 * Where a marketplace download may go: only a target on the person's own
 * list, only once it can take one; and a computer's pulls read as the same
 * download states a server's are.
 */

import { describe, expect, it } from "vitest";
import * as targets from "@/lib/polar/local-models/targets";

const COMPUTER = "6f1d2c3b-4a59-4e6f-8a7b-9c0d1e2f3a4b";
const OTHER = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

const listed: targets.DownloadTarget[] = [
    {
        kind: "computer",
        id: COMPUTER,
        name: "Desk",
        reason: null,
        hardware: null,
        kvCacheType: "f16"
    },
    {
        kind: "server",
        id: "local",
        name: null,
        reason: "engine-off",
        hardware: null,
        kvCacheType: "f16"
    }
];

describe("pickTarget", () => {
    it("hands back a listed target that can take a download", () => {
        expect(targets.pickTarget(listed, { kind: "computer", id: COMPUTER })).toBe(listed[0]);
    });

    it("refuses a target that is not on the person's list, whatever its id looks like", () => {
        expect(targets.pickTarget(listed, { kind: "computer", id: OTHER })).toBe("forbidden");
        // The same id under the other kind is not the same target.
        expect(targets.pickTarget(listed, { kind: "server", id: COMPUTER })).toBe("forbidden");
    });

    it("refuses a listed target with the reason it cannot take one now", () => {
        expect(targets.pickTarget(listed, { kind: "server", id: "local" })).toBe("engine-off");
    });

    it("only parses a target by kind and a well-formed id", () => {
        expect(targets.targetRefSchema.safeParse({ kind: "computer", id: "../etc" }).success).toBe(
            false
        );
        expect(targets.targetRefSchema.safeParse({ kind: "cluster", id: COMPUTER }).success).toBe(
            false
        );
        expect(
            targets.targetRefSchema.safeParse({ kind: "computer", id: COMPUTER, extra: 1 }).success
        ).toBe(false);
        expect(
            targets.targetActionSchema.safeParse({
                kind: "download",
                repo: "owner/Model-GGUF",
                quant: "Q4_K_M"
            }).success
        ).toBe(true);
        expect(
            targets.targetActionSchema.safeParse({
                kind: "delete",
                ref: "hf.co/owner/Model-GGUF:Q4_K_M"
            }).success
        ).toBe(false);
    });
});

describe("computerDownloads", () => {
    const ref = "hf.co/owner/Model-GGUF:Q4_K_M";

    it("reads a pull under way, paused, failed and done as download phases", () => {
        const read = (step: "pull" | "paused" | "failed" | "done", code?: "checksum") =>
            targets.computerDownloads(
                {
                    jobs: [
                        {
                            kind: "pull",
                            tag: ref,
                            step,
                            received: 50,
                            total: 100,
                            ...(code ? { code } : {})
                        }
                    ],
                    installed: []
                },
                "owner/Model-GGUF"
            )[0];
        expect(read("pull")).toMatchObject({
            phase: "downloading",
            receivedBytes: 50,
            sizeBytes: 100,
            quant: "Q4_K_M"
        });
        expect(read("paused")?.phase).toBe("paused");
        expect(read("failed", "checksum")).toMatchObject({ phase: "failed", code: "checksum" });
        expect(read("done")?.phase).toBe("done");
    });

    it("is queued while the runtime installs before the first byte", () => {
        const [entry] = targets.computerDownloads(
            {
                jobs: [
                    { kind: "runtime", step: "download" },
                    { kind: "pull", tag: ref, step: "pull" }
                ],
                installed: []
            },
            "owner/Model-GGUF"
        );
        expect(entry?.phase).toBe("queued");
    });

    it("lists what its Ollama holds as done once the job is gone, matched without case, and nothing of other repositories", () => {
        const found = targets.computerDownloads(
            {
                jobs: [],
                installed: [
                    "hf.co/owner/model-gguf:Q8_0",
                    "qwen3:8b",
                    "hf.co/other/Model-GGUF:Q4_K_M"
                ]
            },
            "owner/Model-GGUF"
        );
        expect(found).toEqual([
            expect.objectContaining({ phase: "done", quant: "Q8_0", checked: false })
        ]);
    });

    it("calls a pull checked only when its runner says it compared the hash", () => {
        const read = (checked?: boolean) =>
            targets.computerDownloads(
                {
                    jobs: [
                        {
                            kind: "pull",
                            tag: ref,
                            step: "done",
                            ...(checked === undefined ? {} : { checked })
                        }
                    ],
                    installed: []
                },
                "owner/Model-GGUF"
            )[0]?.checked;
        expect(read(true)).toBe(true);
        expect(read()).toBe(false);
        expect(read(false)).toBe(false);
    });
});

describe("hubPull", () => {
    const file = (sizeBytes: number) => ({ path: "m.gguf", sizeBytes, sha256: "a".repeat(64) });
    const quant = { quant: "Q4_K_M", blocked: false, files: [file(100)] };

    it("counts a vision projector for the disk and checks the GGUF file alone", () => {
        const pull = targets.hubPull({ id: "owner/Vision-GGUF", projector: file(30) }, quant);
        expect(pull).toEqual({
            kind: "pull-hf",
            ref: "hf.co/owner/Vision-GGUF:Q4_K_M",
            sizeBytes: 130,
            fileBytes: 100,
            sha256: "a".repeat(64)
        });
    });

    it("refuses a blocked or split quantization and one with no size", () => {
        expect(
            targets.hubPull(
                { id: "owner/Model-GGUF", projector: null },
                { ...quant, blocked: true }
            )
        ).toBe("blocked");
        expect(
            targets.hubPull(
                { id: "owner/Model-GGUF", projector: null },
                { ...quant, files: [file(1), file(1)] }
            )
        ).toBe("blocked");
        expect(
            targets.hubPull(
                { id: "owner/Model-GGUF", projector: null },
                { ...quant, files: [file(0)] }
            )
        ).toBe("not-found");
    });
});

describe("serverDownloads", () => {
    it("keeps one repository's downloads and drops canceled ones", () => {
        const view = (repo: string, phase: "downloading" | "canceled") => ({
            ref: `hf.co/${repo}:Q4_K_M`,
            repo,
            quant: "Q4_K_M",
            phase,
            code: null,
            receivedBytes: 1,
            sizeBytes: 2,
            verified: false,
            checked: true
        });
        const found = targets.serverDownloads(
            [
                view("owner/Model-GGUF", "downloading"),
                view("owner/Model-GGUF", "canceled"),
                view("other/Model", "downloading")
            ],
            "owner/model-gguf"
        );
        expect(found).toHaveLength(1);
        expect(found[0]).toMatchObject({ phase: "downloading", checked: true });
    });
});
