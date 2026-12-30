import { gunzipSync } from "node:zlib";
import { createDecipheriv, pbkdf2Sync } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CiProviderError } from "@/lib/runners/backends/http";
import { buildkiteSteps } from "@/lib/runners/backends/buildkite";
import { renderBootstrap, sealPayload } from "@/lib/runners/backends/payload";
import { chunkPayload, circleciConfigFile, circleciDriver } from "@/lib/runners/backends/circleci";

const release = {
    downloadUrl: "https://github.com/actions/runner/releases/download/v2.0.0/actions-runner-linux-x64-2.0.0.tar.gz",
    sha256: "a".repeat(64)
};

/** What the provider's `openssl enc -d` does. */
function open(sealed: string, key: string): string {
    const raw = Buffer.from(sealed, "base64");
    expect(raw.subarray(0, 8).toString()).toBe("Salted__");
    const derived = pbkdf2Sync(key, raw.subarray(8, 16), 100_000, 48, "sha256");
    const decipher = createDecipheriv("aes-256-cbc", derived.subarray(0, 32), derived.subarray(32));
    return gunzipSync(Buffer.concat([decipher.update(raw.subarray(16)), decipher.final()])).toString();
}

describe("the start script of a provider runner", () => {
    const script = renderBootstrap({ jitConfig: "SklU", guard: "#!/bin/sh\nexit 0\n", release });

    it("drops the key before the runner starts and checks what it downloads", () => {
        expect(script.indexOf("unset POLARIS_RUNNER_KEY")).toBeLessThan(script.indexOf("./run.sh"));
        expect(script).toContain("sha256sum -c -");
        expect(script).toContain("ACTIONS_RUNNER_HOOK_JOB_STARTED");
    });

    it("refuses a value that could leave its quotes", () => {
        expect(() => renderBootstrap({ jitConfig: "a'; id #", guard: "", release })).toThrow();
        expect(() =>
            renderBootstrap({ jitConfig: "a", guard: "", release: { ...release, downloadUrl: "http://x/y" } })
        ).toThrow();
    });

    it("travels as ciphertext that opens with the key and nothing else", () => {
        const sealed = sealPayload(script, "k1");
        expect(sealed).not.toContain("SklU");
        expect(open(sealed, "k1")).toBe(script);
        expect(() => open(sealed, "k2")).toThrow();
    });

    it("fits CircleCI's parameters and comes back whole", () => {
        const sealed = sealPayload(script, "k1");
        const chunks = chunkPayload(sealed);
        expect(Object.values(chunks).every((part) => part.length <= 512)).toBe(true);
        expect(Object.keys(chunks).map((_, index) => chunks[`p${index}`]).join("")).toBe(sealed);
        expect(() => chunkPayload("a".repeat(512 * 40 + 1))).toThrow(CiProviderError);
        const file = circleciConfigFile();
        for (const name of Object.keys(chunks)) expect(file).toContain(`<< pipeline.parameters.${name} >>`);
        expect(file).toContain("when: << pipeline.parameters.p0 >>");
    });

    it("leaves Buildkite's variable to the agent's shell", () => {
        expect(buildkiteSteps("hosted")).toContain('"$$POLARIS_PAYLOAD"');
    });
});

describe("the CircleCI driver", () => {
    const calls: Array<{ url: string; method: string; body: unknown }> = [];
    let answers: Array<[number, unknown]> = [];
    const config = {
        projectSlug: "gh/acme/runner",
        repo: "acme/runner",
        branch: "main",
        resourceClass: "medium" as const,
        definitionId: "11111111-1111-4111-8111-111111111111"
    };

    beforeEach(() => {
        calls.length = 0;
        vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
            calls.push({ url, method: init.method ?? "GET", body: init.body ? JSON.parse(String(init.body)) : null });
            const [status, body] = answers.shift() ?? [200, {}];
            return new Response(JSON.stringify(body), { status });
        });
    });

    it("triggers one pipeline with the sealed script and no token in the body", async () => {
        answers = [[201, { id: "p-1", number: 7 }]];
        const run = await circleciDriver.start({ token: "t0ken", config, sealed: "A".repeat(600) });
        expect(run.externalId).toBe("p-1");
        expect(calls[0]!.url).toBe("https://circleci.com/api/v2/project/gh/acme/runner/pipeline/run");
        expect(JSON.stringify(calls[0]!.body)).not.toContain("t0ken");
    });

    it("reads a refusal as its reason", async () => {
        answers = [[402, { message: "out of credits" }]];
        await expect(circleciDriver.start({ token: "t", config, sealed: "A" })).rejects.toMatchObject({
            failure: "quota"
        });
    });

    it("reads a workflow refused for the plan as failed", async () => {
        answers = [
            [200, { state: "created" }],
            [200, { items: [{ id: "w", status: "unauthorized" }] }]
        ];
        await expect(circleciDriver.state({ token: "t", config, externalId: "p-1" })).resolves.toMatchObject({
            phase: "failed"
        });
    });
});
