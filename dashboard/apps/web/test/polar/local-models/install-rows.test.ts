import { describe, expect, it, vi } from "vitest";

vi.mock("@polaris/db", () => ({ prisma: {} }));

import * as core from "@polaris/core";
import { localModelsOf } from "@/lib/computers/computer-service";
import { fetchModelCatalogue, newerCatalogue } from "@/lib/polar/local-models/model-catalogue";
import {
    installRows,
    jobPercent,
    runtimeJob,
    shownByDefault
} from "@/lib/polar/local-models/install-rows";

const GIB = 1024 ** 3;
const catalogue = core.BUNDLED_MODEL_CATALOGUE;
const laptop: core.LocalHardware = {
    cpu: { model: "Test CPU", cores: 8 },
    ramBytes: 16 * GIB,
    gpus: [],
    freeDiskBytes: 200 * GIB
};
const smallest = [...catalogue.models].sort((a, b) => a.params - b.params)[0]!;
const smallestTag = [...smallest.variants].sort((a, b) => a.sizeBytes - b.sizeBytes)[0]!.tag;

describe("installRows", () => {
    it("lists every catalog model once, fitting ones before ones that do not", () => {
        const rows = installRows(catalogue, { hardware: laptop, jobs: [], installed: [] });
        expect(rows).toHaveLength(catalogue.models.length);
        const fits = rows.map((row) => row.estimate!.fit);
        expect(fits.indexOf("no")).toBeGreaterThan(fits.lastIndexOf("fits"));
        expect(rows.filter(shownByDefault).every((row) => row.estimate!.fit !== "no")).toBe(true);
    });

    it("puts a pull under way first, then installed models, with the tag being pulled", () => {
        const installedModel = catalogue.models.find((model) => model.id !== smallest.id)!;
        const rows = installRows(catalogue, {
            hardware: laptop,
            jobs: [{ kind: "pull", tag: smallestTag, step: "pull", received: 25, total: 100 }],
            installed: [installedModel.variants[0]!.tag]
        });
        expect(rows[0]!.model.id).toBe(smallest.id);
        expect(rows[0]!.state).toEqual({ kind: "pulling", tag: smallestTag, percent: 25 });
        expect(rows[0]!.variant.tag).toBe(smallestTag);
        expect(rows[1]!.model.id).toBe(installedModel.id);
        expect(rows[1]!.state).toEqual({ kind: "installed", tag: installedModel.variants[0]!.tag });
        expect(rows[1]!.variant.tag).toBe(installedModel.variants[0]!.tag);
    });

    it("says paused, failed with its code, and installed once a pull is done", () => {
        const at = (step: core.LocalJob["step"], code?: core.LocalJob["code"]) =>
            installRows(catalogue, {
                hardware: laptop,
                jobs: [{ kind: "pull", tag: smallestTag, step, ...(code ? { code } : {}) }],
                installed: []
            }).find((row) => row.model.id === smallest.id)!.state;
        expect(at("paused")).toEqual({ kind: "paused", tag: smallestTag });
        expect(at("failed", "disk")).toEqual({ kind: "failed", tag: smallestTag, code: "disk" });
        expect(at("done")).toEqual({ kind: "installed", tag: smallestTag });
    });

    it("offers the smallest variant without a verdict while the hardware is unknown", () => {
        const rows = installRows(catalogue, { hardware: null, jobs: [], installed: [] });
        expect(rows.every((row) => row.estimate === null && shownByDefault(row))).toBe(true);
        expect(rows[0]!.model.id).toBe(smallest.id);
    });
});

describe("job helpers", () => {
    it("rounds a share down and has none without a size", () => {
        expect(jobPercent({ received: 999, total: 1000 })).toBe(99);
        expect(jobPercent({ received: 5 })).toBeNull();
        expect(jobPercent({ received: 5, total: 0 })).toBeNull();
    });

    it("finds the runtime job unless it is done", () => {
        expect(runtimeJob([{ kind: "runtime", step: "download" }])?.step).toBe("download");
        expect(runtimeJob([{ kind: "runtime", step: "done" }])).toBeNull();
    });
});

describe("localModelsOf install", () => {
    const base = {
        type: "capabilities",
        features: ["local-models", "local-install"],
        localModels: [{ server: "ollama", host: "loopback", models: [{ id: "qwen3:8b" }] }]
    };

    it("reads hardware, runtime, jobs and the models the computer's own Ollama lists", () => {
        const view = localModelsOf({
            ...base,
            hardware: laptop,
            localRuntime: { version: "0.40.16", running: true },
            localJobs: [{ kind: "runtime", step: "done" }]
        });
        expect(view?.install).toEqual({
            hardware: laptop,
            runtime: { version: "0.40.16", running: true },
            jobs: [{ kind: "runtime", step: "done" }],
            installed: ["qwen3:8b"],
            hfPull: false
        });
    });

    it("keeps the rest when one field is malformed, and is null without the feature", () => {
        expect(localModelsOf({ ...base, hardware: { ramBytes: -1 } })?.install?.installed).toEqual([
            "qwen3:8b"
        ]);
        expect(
            localModelsOf({ ...base, hardware: { ramBytes: -1 } })?.install?.hardware
        ).toBeNull();
        expect(localModelsOf({ ...base, features: ["local-models"] })?.install).toBeNull();
    });
});

describe("model catalog", () => {
    it("uses a fetched catalog only when it is not older than the bundled one", () => {
        const older = { ...catalogue, updated: "2000-01-01" };
        const newer = { ...catalogue, updated: "2999-01-01" };
        expect(newerCatalogue(older, catalogue)).toBe(catalogue);
        expect(newerCatalogue(newer, catalogue)).toBe(newer);
        expect(newerCatalogue(null, catalogue)).toBe(catalogue);
    });

    it("reads a valid answer and refuses a broken or oversized one", async () => {
        const answer =
            (body: string, headers: Record<string, string> = {}) =>
            async () =>
                new Response(body, { status: 200, headers });
        expect((await fetchModelCatalogue(answer(JSON.stringify(catalogue))))?.models.length).toBe(
            catalogue.models.length
        );
        expect(await fetchModelCatalogue(answer("not json"))).toBeNull();
        expect(
            await fetchModelCatalogue(
                answer("{}", { "content-length": String(core.LOCAL_MODEL_CATALOGUE_BYTES + 1) })
            )
        ).toBeNull();
        expect(await fetchModelCatalogue(async () => new Response("", { status: 404 }))).toBeNull();
        expect(
            await fetchModelCatalogue(async () => {
                throw new Error("offline");
            })
        ).toBeNull();
    });
});
