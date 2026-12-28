/**
 * What keeps a tab opened before an update working on the server side of it: the
 * earlier builds' files served beside the new one's, and a server action key
 * that is the deployment's own rather than the image's public build key.
 */

import { tmpdir } from "node:os";
import { join } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { actionKey } from "../../boot/action-key.mjs";
import { planRetention, retainStatic } from "../../boot/retain-static.mjs";
import { servedFiles } from "@/lib/integrity/self-check";

let root: string;
beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "polaris-skew-"));
});
afterEach(async () => {
    await rm(root, { recursive: true, force: true });
});

/** A container's web folder holding one build's chunk, booted against the history. */
async function boot(name: string, at: number): Promise<string> {
    const web = join(root, name);
    await mkdir(join(web, ".next", "static", "chunks"), { recursive: true });
    await writeFile(join(web, ".next", "static", "chunks", `${name}.js`), name);
    await retainStatic({ next: join(web, ".next"), history: join(root, "history"), now: at, keep: 3 });
    return web;
}

const chunk = (web: string, name: string): string =>
    join(web, ".next", "static", "chunks", `${name}.js`);

describe("earlier builds' files", () => {
    it("serves the previous builds' chunks and drops the ones past the limit", async () => {
        await boot("one", 1);
        const two = await boot("two", 2);
        expect(readFileSync(chunk(two, "one"), "utf8")).toBe("one");
        await boot("three", 3);
        const four = await boot("four", 4);
        expect(existsSync(chunk(four, "two"))).toBe(true);
        expect(existsSync(chunk(four, "one"))).toBe(false);
        expect(existsSync(join(root, "history", "files", "chunks", "one.js"))).toBe(false);
    });

    it("does not count carried files as this build's on a restart", async () => {
        await boot("one", 1);
        const two = await boot("two", 2);
        const again = await retainStatic({
            next: join(two, ".next"),
            history: join(root, "history"),
            now: 3
        });
        expect(again).toEqual({ own: 1, carried: 1 });
    });

    it("leaves carried files out of the integrity self check", async () => {
        await boot("one", 1);
        const two = await boot("two", 2);
        const paths = (await servedFiles(two)).map((file) => file.path);
        expect(paths).toEqual(["/_next/static/chunks/two.js"]);
    });

    it("keeps a file that a newer build still names", () => {
        const plan = planRetention(
            [
                { at: 1, files: ["shared", "old"] },
                { at: 2, files: ["shared", "new"] }
            ],
            1
        );
        expect(plan.orphans).toEqual(["old"]);
    });
});

describe("the server action key", () => {
    it("is made once and read by every later boot", () => {
        const path = join(root, "data", "server-action.key");
        const first = actionKey(path);
        expect(Buffer.from(first, "base64")).toHaveLength(32);
        expect(actionKey(path)).toBe(first);
    });

    it("replaces a damaged file", async () => {
        const path = join(root, "server-action.key");
        await writeFile(path, "half");
        const key = actionKey(path);
        expect(Buffer.from(key, "base64")).toHaveLength(32);
        expect(readFileSync(path, "utf8")).toBe(key);
    });

    it("has a build key of the right size in the image, replaced at run time", () => {
        const docker = join(process.cwd(), "..", "..", "docker");
        const built = /NEXT_SERVER_ACTIONS_ENCRYPTION_KEY="([^"]+)"/.exec(
            readFileSync(join(docker, "Dockerfile"), "utf8")
        );
        expect(Buffer.from(built![1]!, "base64")).toHaveLength(32);
        expect(readFileSync(join(docker, "entrypoint.sh"), "utf8")).toContain(
            "node apps/web/boot/action-key.mjs"
        );
    });
});
