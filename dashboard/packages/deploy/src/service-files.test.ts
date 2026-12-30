import path from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    rmSync,
    writeFileSync
} from "node:fs";
import { preDeploySpec } from "./runtime/pre-deploy.js";
import type { AppDeployPlan } from "./runtime/driver.js";
import { composeFiles, writeFilesScript } from "./service-files.js";
import { appComposeSpec, forCompose, renderComposeYaml } from "./compose-spec.js";

const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;

const plan = (content: string): AppDeployPlan => ({
    ref: { name: "web", project: "polaris-1" },
    build: { method: "image", name: "web", imageRef: "nginx", contextPath: "" },
    env: {},
    replicas: 1,
    domains: [],
    volumes: [],
    preDeploy: "true",
    files: [{ path: "/etc/app.yml", content }]
});

describe("a service's files", () => {
    it("are mounted read-only, under a name that changes with what they hold", () => {
        const yaml = (content: string) =>
            renderComposeYaml(
                forCompose(appComposeSpec(plan(content), "nginx", "proxy")),
                "/vol",
                "/mnt"
            );
        const [first] = composeFiles(plan("a: $HOME").files!);
        expect(yaml("a: $HOME")).toContain(
            `- "/mnt/.service-files/polaris-1/${first!.id}:/etc/app.yml:ro"`
        );
        expect(yaml("a: 2")).not.toEqual(yaml("a: 1"));
        expect(yaml("a: $HOME")).not.toContain("HOME");
    });

    it("are there for the command that runs before the deploy", () => {
        expect(preDeploySpec(plan("x"), "nginx", "proxy").services[0]?.files).toHaveLength(1);
    });

    it("leave a service without any as it was", () => {
        const { files: _none, ...bare } = plan("x");
        expect(appComposeSpec(bare, "nginx", "proxy").services[0]).not.toHaveProperty("files");
    });

    it("are written by the server's own shell, exactly, keeping what still runs", () => {
        const root = mkdtempSync(path.join(tmpdir(), "polaris-files-")).replace(/\\/g, "/");
        try {
            const dir = `${root}/files`;
            const compose = `${root}/compose.yml`;
            mkdirSync(dir);
            const [old, wanted, large] = composeFiles([
                { path: "/x", content: "old" },
                { path: "/x", content: "it's $HOME `id`\nñ\n\n" },
                { path: "/large", content: "y".repeat(200_000) }
            ]);
            writeFileSync(`${dir}/${old!.id}`, "old");
            writeFileSync(`${dir}/${"0".repeat(32)}`, "stale");
            writeFileSync(compose, `- "${dir}/${old!.id}:/x:ro"`);
            const { script, input } = writeFilesScript(dir, compose, [wanted!, large!], quote)!;
            const ran = spawnSync("sh", ["-c", script], { input, encoding: "utf8" });
            expect(ran.stderr).toBe("");
            expect(ran.status).toBe(0);
            expect(readFileSync(`${dir}/${wanted!.id}`, "utf8")).toBe(wanted!.content);
            expect(readFileSync(`${dir}/${large!.id}`, "utf8")).toBe(large!.content);
            expect(existsSync(`${dir}/${old!.id}`)).toBe(true);
            expect(readdirSync(dir)).toHaveLength(3);
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });
});
