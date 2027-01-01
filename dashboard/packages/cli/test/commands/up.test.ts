/** `plr service up`: what is sent, what is left out, and once however often it is sent. */

import { join } from "node:path";
import { run } from "../../src/cli.js";
import { expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { folderFiles, zipFolder } from "../../src/folder.js";
import { clean, env, ID, SERVICE } from "../helpers/deploy-server.js";
import { scriptedFetch, tempDir, testContext } from "../helpers/context.js";

async function folder(files: Record<string, string>): Promise<string> {
    const dir = await tempDir();
    for (const [path, text] of Object.entries(files)) {
        await mkdir(join(dir, path, ".."), { recursive: true });
        await writeFile(join(dir, path), text);
    }
    return dir;
}

it("leaves out dependencies and .env files, and says which", async () => {
    const dir = await folder({
        "index.js": "1",
        "src/a.js": "2",
        ".env": "KEY=1",
        ".env.example": "KEY=",
        "node_modules/x/index.js": "3"
    });
    const { files, secrets } = await folderFiles(dir);
    expect([...files].sort()).toEqual([".env.example", "index.js", "src/a.js"]);
    expect(secrets).toEqual([".env"]);
});

it("sends what git keeps, without what it ignores or no longer has", async () => {
    const dir = await folder({ ".gitignore": "dist\n.env\n", "a.js": "1", "dist/b.js": "2", ".env": "KEY=1" });
    execFileSync("git", ["init", "-q"], { cwd: dir });
    const { files } = await folderFiles(dir);
    expect([...files].sort()).toEqual([".gitignore", "a.js"]);
    expect((await zipFolder(dir, [...files, "gone.js"])).files).toBe(2);
});

it("makes the same zip of the same folder", async () => {
    const dir = await folder({ "b.js": "2", "a.js": "1" });
    const one = await zipFolder(dir, ["a.js", "b.js"]);
    expect(Buffer.compare(one.zip, (await zipFolder(dir, ["b.js", "a.js"])).zip)).toBe(0);
});

it("sends it again under the same key when the connection drops", async () => {
    const dir = await folder({ "index.js": "1" });
    const keys: (string | null)[] = [];
    const scripted = scriptedFetch({ "GET /api/v1/deploy/services": () => Response.json({ service: SERVICE }) });
    const fetch: typeof globalThis.fetch = async (input, init) => {
        if (init?.method !== "POST") return scripted.fetch(input, init);
        keys.push(new Headers(init.headers).get("idempotency-key"));
        if (keys.length === 1) throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } });
        return Response.json({ deploymentId: "d2", files: 1, bytes: 1 }, { status: 202 });
    };
    const recorded = await testContext({ fetch, env });
    await run(["service", "up", ID, dir], recorded.context, clean);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
    expect(recorded.stdout()).toContain("Deploying 1 files to shop/production/web: deployment d2.");
});
