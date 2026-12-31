import { gunzipSync } from "node:zlib";
import { createDecipheriv, createHash, pbkdf2Sync } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CiProviderError } from "@/lib/runners/backends/http";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { buildkiteDriver, buildkiteSteps } from "@/lib/runners/backends/buildkite";
import { renderBootstrap, sealPayload } from "@/lib/runners/backends/payload";
import * as circle from "@/lib/runners/backends/circleci";
import { circleciConfigPublished } from "@/lib/runners/backends/circleci-published";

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
        const chunks = circle.chunkPayload(sealed);
        expect(Object.values(chunks).every((part) => part.length <= 512)).toBe(true);
        expect(Object.keys(chunks).map((_, index) => chunks[`p${index}`]).join("")).toBe(sealed);
        expect(() => circle.chunkPayload("a".repeat(512 * 40 + 1))).toThrow(CiProviderError);
        const file = circle.circleciConfigFile();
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
        projectSlug: "circleci/org/project",
        resourceClass: "medium" as const,
        definitionId: "11111111-1111-4111-8111-111111111111",
        source: "polaris" as const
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
        const run = await circle.circleciDriver.start({ token: "t0ken", config, sealed: "A".repeat(600) });
        expect(run.externalId).toBe("p-1");
        expect(calls[0]!.url).toBe("https://circleci.com/api/v2/project/circleci/org/project/pipeline/run");
        expect(JSON.stringify(calls[0]!.body)).not.toContain("t0ken");
        // A tag named after the content this build carries, never a branch.
        const digest = createHash("sha256").update(circle.circleciConfigFile()).digest("hex");
        const tag = `circleci-runner-${digest.slice(0, 16)}`;
        expect(calls[0]!.body).toMatchObject({ config: { tag }, checkout: { tag } });
        expect(JSON.stringify(calls[0]!.body)).not.toContain("branch");
    });

    const collaborations = [
        { "vcs-type": "github", slug: "gh/me", name: "me" },
        { "vcs-type": "circleci", slug: "circleci/org", name: "Mine" }
    ];
    const setup = () =>
        circle.circleciDriver.setup({
            token: "t",
            config: { resourceClass: "medium" },
            key: "k",
            taken: [],
            remember: async () => undefined
        });

    it("sets up a project that reads Polaris's file, touching no repository", async () => {
        answers = [
            [200, collaborations],
            [201, { id: "p1", slug: "circleci/org/p1" }],
            [200, { items: [] }],
            [201, { id: "22222222-2222-4222-8222-222222222222" }],
            [201, {}]
        ];
        await expect(setup()).resolves.toMatchObject({
            projectSlug: "circleci/org/p1",
            source: "polaris"
        });
        expect(calls.every((call) => call.url.startsWith("https://circleci.com/"))).toBe(true);
        expect(calls[3]!.body).toMatchObject({
            config_source: { repo: { external_id: "1304430440" }, file_path: "runner/circleci.yml" }
        });
    });

    it("says so when CircleCI will not read it, and sends no key", async () => {
        answers = [
            [200, collaborations],
            [201, { id: "p1", slug: "circleci/org/p1" }],
            [200, { items: [] }],
            [400, { message: "no access" }]
        ];
        await expect(setup()).rejects.toThrow(/cannot run jobs/);
        expect(calls.some((call) => call.url.endsWith("/envvar"))).toBe(false);
    });

    it("keeps the committed file as the one rendered, with no secret in it", () => {
        const committed = readFileSync(
            join(process.cwd(), "../../..", circle.CIRCLECI_CONFIG_SOURCE.path),
            "utf8"
        );
        expect(committed.replace(/\r\n/g, "\n")).toBe(circle.circleciConfigFile());
    });

    it("refuses to start on a project set up against a repository of yours", async () => {
        await expect(
            circle.circleciDriver.start({ token: "t", config: { ...config, source: undefined }, sealed: "A" })
        ).rejects.toMatchObject({ failure: "setup" });
        expect(calls).toEqual([]);
    });

    it("uploads Buildkite's steps with the checkout skipped", async () => {
        answers = [[201, {}], [201, {}]];
        await buildkiteDriver.setup({
            token: "t",
            config: {
                organization: "me",
                clusterId: "33333333-3333-4333-8333-333333333333",
                queue: "hosted",
                arch: "x64"
            },
            key: "k",
            taken: [],
            remember: async () => undefined
        });
        expect(calls.every((call) => call.url.startsWith("https://api.buildkite.com/"))).toBe(true);
        expect((calls[0]!.body as { configuration: string }).configuration).toContain("skip: true");
    });

    it("reads a refusal as its reason", async () => {
        answers = [[402, { message: "out of credits" }]];
        await expect(circle.circleciDriver.start({ token: "t", config, sealed: "A" })).rejects.toMatchObject({
            failure: "quota"
        });
    });

    it("reads a workflow refused for the plan as failed", async () => {
        answers = [
            [200, { state: "created" }],
            [200, { items: [{ id: "w", status: "unauthorized" }] }]
        ];
        await expect(circle.circleciDriver.state({ token: "t", config, externalId: "p-1" })).resolves.toMatchObject({
            phase: "failed"
        });
    });
});

describe("the CircleCI configuration tag", () => {
    it("is waited for while missing, asked again later, and then held", async () => {
        const answers = [new Response("", { status: 404 }), new Response(circle.circleciConfigFile())];
        const asked = vi.fn(async () => answers.shift() ?? new Response("", { status: 500 }));
        vi.stubGlobal("fetch", asked);
        await expect(circleciConfigPublished(0)).resolves.toBe(false);
        await expect(circleciConfigPublished(60_000)).resolves.toBe(false);
        expect(asked).toHaveBeenCalledTimes(1);
        await expect(circleciConfigPublished(6 * 60_000)).resolves.toBe(true);
        expect(String(asked.mock.calls[0])).toContain(circle.CIRCLECI_CONFIG_SOURCE.tag);
        // An outage later does not take it back.
        await expect(circleciConfigPublished(3 * 60 * 60_000)).resolves.toBe(true);
        vi.unstubAllGlobals();
    });
});
